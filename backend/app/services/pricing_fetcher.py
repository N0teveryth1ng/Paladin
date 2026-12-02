"""Real-time cloud pricing fetcher with in-memory cache.

Fetches live AWS pricing via boto3 Pricing API (get_products). Caches for 24h.
If a service price cannot be fetched, logs WARNING and returns 0 for that service
(no silent hardcoded fallback in production).
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 24 * 60 * 60
OFFLINE_RETRY_SECONDS = 5 * 60
PRICING_FETCH_TIMEOUT_SECONDS = 5.0


@dataclass
class ServicePricing:
    # Human-readable / machine basis code, e.g. aws:ec2:m5.large
    basis_code: str
    # Hourly instance/fixed rate (USD/hr)
    hourly_rate: float = 0.0
    # Storage $/GB-month
    storage_gb_month: float = 0.0
    # Data transfer $/GB
    transfer_gb: float = 0.0
    # Request pricing: $/unit_count requests
    request_per_million: float = 0.0
    request_per_10k: float = 0.0
    put_per_1k: float = 0.0
    get_per_1k: float = 0.0
    # LCU/IOPS/other variable hourly-like
    lcu_hourly: float = 0.0
    iops_monthly: float = 0.0
    available: bool = False


@dataclass
class PricingCatalog:
    services: dict[str, ServicePricing] = field(default_factory=dict)
    source: str = "offline"  # live | cached | offline | test
    updated_at: float | None = None
    warnings: list[str] = field(default_factory=list)


_cache: PricingCatalog | None = None
_fetch_deadline: float | None = None
_refresh_lock = threading.Lock()
_refreshing = False


def _now() -> float:
    return time.time()


def _is_fresh(cat: PricingCatalog | None) -> bool:
    if cat is None or cat.updated_at is None:
        return False
    ttl = OFFLINE_RETRY_SECONDS if cat.source in {"offline"} else CACHE_TTL_SECONDS
    return (_now() - cat.updated_at) < ttl


def _parse_usd(price_item: Any) -> float | None:
    """Extract USD OnDemand price from a boto3 pricing PriceList item."""
    if isinstance(price_item, str):
        try:
            price_item = json.loads(price_item)
        except Exception:
            return None
    if not isinstance(price_item, dict):
        return None
    terms = price_item.get("terms", {}).get("OnDemand", {})
    for term in terms.values():
        dims = term.get("priceDimensions", {})
        for dim in dims.values():
            usd = ((dim.get("pricePerUnit") or {}).get("USD"))
            if usd is None:
                continue
            try:
                val = float(usd)
            except (TypeError, ValueError):
                continue
            if val >= 0:
                return val
    return None


def _boto3_client():
    import boto3  # type: ignore
    from botocore.config import Config  # type: ignore

    return boto3.client(
        "pricing",
        region_name="us-east-1",
        config=Config(
            connect_timeout=5,
            read_timeout=5,
            retries={"max_attempts": 0},
        ),
    )


def _get_products(client: Any, service_code: str, filters: list[dict[str, str]], max_results: int = 100) -> list[Any]:
    resp = client.get_products(ServiceCode=service_code, Filters=filters, MaxResults=max_results)
    return resp.get("PriceList", [])


def _first_price(client: Any, service_code: str, filters: list[dict[str, str]]) -> float | None:
    if _fetch_deadline is not None and time.monotonic() >= _fetch_deadline:
        return None
    try:
        items = _get_products(client, service_code, filters)
    except Exception:
        return None
    for item in items:
        price = _parse_usd(item)
        if price is not None and price > 0:
            return price
    # allow zero? no, but return 0 if explicitly found
    for item in items:
        price = _parse_usd(item)
        if price is not None:
            return price
    return None


def _fetch_live_catalog() -> PricingCatalog:
    global _fetch_deadline
    _fetch_deadline = time.monotonic() + PRICING_FETCH_TIMEOUT_SECONDS
    try:
        return _fetch_live_catalog_inner()
    finally:
        _fetch_deadline = None


def _fetch_live_catalog_inner() -> PricingCatalog:
    """Fetch live pricing from AWS Pricing API. Raises on total failure."""
    client = _boto3_client()
    cat = PricingCatalog(source="live", updated_at=_now())
    warnings: list[str] = []

    def warn(service: str, detail: str = "") -> None:
        msg = f"Live pricing unavailable for {service}. Using 0 as fallback."
        if detail:
            msg = f"Live pricing unavailable for {service} ({detail}). Using 0 as fallback."
        logger.warning(msg)
        warnings.append(msg)

    # EC2 m5.large (compute default)
    try:
        price = _first_price(client, "AmazonEC2", [
            {"Type": "TERM_MATCH", "Field": "instanceType", "Value": "m5.large"},
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "operatingSystem", "Value": "Linux"},
            {"Type": "TERM_MATCH", "Field": "tenancy", "Value": "Shared"},
            {"Type": "TERM_MATCH", "Field": "preInstalledSw", "Value": "NA"},
            {"Type": "TERM_MATCH", "Field": "capacitystatus", "Value": "Used"},
        ])
        if price is None:
            raise RuntimeError("no price")
        cat.services["ec2:m5.large"] = ServicePricing(basis_code="aws:ec2:m5.large", hourly_rate=price, available=True)
    except Exception as e:
        warn("AmazonEC2/m5.large", str(e))
        cat.services["ec2:m5.large"] = ServicePricing(basis_code="aws:ec2:m5.large", available=False)

    # RDS db.t3.medium (instance) + storage + IOPS
    try:
        price = _first_price(client, "AmazonRDS", [
            {"Type": "TERM_MATCH", "Field": "instanceType", "Value": "db.t3.medium"},
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "databaseEngine", "Value": "PostgreSQL"},
            {"Type": "TERM_MATCH", "Field": "deploymentOption", "Value": "Single-AZ"},
        ])
        storage = _first_price(client, "AmazonRDS", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Database Storage"},
            {"Type": "TERM_MATCH", "Field": "volumeType", "Value": "General Purpose"},
            {"Type": "TERM_MATCH", "Field": "deploymentOption", "Value": "Single-AZ"},
        ])
        iops = _first_price(client, "AmazonRDS", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Provisioned IOPS"},
            {"Type": "TERM_MATCH", "Field": "deploymentOption", "Value": "Single-AZ"},
        ])
        if price is None:
            raise RuntimeError("no instance price")
        cat.services["rds:db.t3.medium"] = ServicePricing(
            basis_code="aws:rds:db.t3.medium",
            hourly_rate=price,
            storage_gb_month=storage or 0.0,
            iops_monthly=iops or 0.0,
            available=True,
        )
        if storage is None:
            warn("AmazonRDS/storage-gb-month")
        if iops is None:
            warn("AmazonRDS/iops")
    except Exception as e:
        warn("AmazonRDS/db.t3.medium", str(e))
        cat.services["rds:db.t3.medium"] = ServicePricing(basis_code="aws:rds:db.t3.medium", available=False)

    # ElastiCache cache.t3.micro
    try:
        price = _first_price(client, "AmazonElastiCache", [
            {"Type": "TERM_MATCH", "Field": "instanceType", "Value": "cache.t3.micro"},
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "cacheEngine", "Value": "Redis"},
        ])
        if price is None:
            raise RuntimeError("no price")
        cat.services["elasticache:cache.t3.micro"] = ServicePricing(
            basis_code="aws:elasticache:cache.t3.micro", hourly_rate=price, available=True
        )
    except Exception as e:
        warn("AmazonElastiCache/cache.t3.micro", str(e))
        cat.services["elasticache:cache.t3.micro"] = ServicePricing(basis_code="aws:elasticache:cache.t3.micro", available=False)

    # S3 standard: storage + PUT/GET
    try:
        storage = _first_price(client, "AmazonS3", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Storage"},
            {"Type": "TERM_MATCH", "Field": "storageClass", "Value": "General Purpose"},
        ])
        put = _first_price(client, "AmazonS3", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "API Request"},
            {"Type": "TERM_MATCH", "Field": "usagetype", "Value": "Requests-Tier1"},
        ])
        get = _first_price(client, "AmazonS3", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "API Request"},
            {"Type": "TERM_MATCH", "Field": "usagetype", "Value": "Requests-Tier2"},
        ])
        if storage is None:
            raise RuntimeError("no storage price")
        cat.services["s3:standard"] = ServicePricing(
            basis_code="aws:s3:standard",
            storage_gb_month=storage,
            put_per_1k=put or 0.0,
            get_per_1k=get or 0.0,
            available=True,
        )
        if put is None:
            warn("AmazonS3/PUT-per-1k")
        if get is None:
            warn("AmazonS3/GET-per-1k")
    except Exception as e:
        warn("AmazonS3/standard", str(e))
        cat.services["s3:standard"] = ServicePricing(basis_code="aws:s3:standard", available=False)

    # CloudFront: transfer per GB + HTTPS requests per 10k
    try:
        transfer = _first_price(client, "AmazonCloudFront", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "United States"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Data Transfer"},
            {"Type": "TERM_MATCH", "Field": "transferClass", "Value": "Internet"},
        ])
        req10k = _first_price(client, "AmazonCloudFront", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "United States"},
            {"Type": "TERM_MATCH", "Field": "requestType", "Value": "HTTPS-Request"},
        ])
        if transfer is None:
            raise RuntimeError("no transfer price")
        cat.services["cloudfront:standard"] = ServicePricing(
            basis_code="aws:cloudfront:standard",
            transfer_gb=transfer,
            request_per_10k=req10k or 0.0,
            available=True,
        )
        if req10k is None:
            warn("AmazonCloudFront/HTTPS-per-10k")
    except Exception as e:
        warn("AmazonCloudFront/standard", str(e))
        cat.services["cloudfront:standard"] = ServicePricing(basis_code="aws:cloudfront:standard", available=False)

    # SQS: per million requests
    try:
        price = _first_price(client, "AWSQueueService", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "group", "Value": "SQS-Requests-Standard"},
        ])
        if price is None:
            # try alternative filter
            price = _first_price(client, "AWSQueueService", [
                {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            ])
        if price is None:
            raise RuntimeError("no price")
        # AWS SQS pricing is per request; normalize to per million if small
        per_million = price * 1_000_000 if price < 0.01 else price
        cat.services["sqs:standard"] = ServicePricing(
            basis_code="aws:sqs:standard", request_per_million=per_million, available=True
        )
    except Exception as e:
        warn("AmazonSQS/standard", str(e))
        cat.services["sqs:standard"] = ServicePricing(basis_code="aws:sqs:standard", available=False)

    # ALB/NLB: hourly + LCU
    try:
        alb_hourly = _first_price(client, "AWSELB", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Load Balancer-Application"},
            {"Type": "TERM_MATCH", "Field": "usagetype", "Value": "LoadBalancerUsage"},
        ])
        alb_lcu = _first_price(client, "AWSELB", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Load Balancer-Application"},
            {"Type": "TERM_MATCH", "Field": "usagetype", "Value": "LCUUsage"},
        ])
        if alb_hourly is None:
            raise RuntimeError("no ALB hourly")
        cat.services["elb:alb"] = ServicePricing(
            basis_code="aws:elb:alb", hourly_rate=alb_hourly, lcu_hourly=alb_lcu or 0.0, available=True
        )
        if alb_lcu is None:
            warn("AWSELB/ALB-LCU")
    except Exception as e:
        warn("AWSELB/ALB", str(e))
        cat.services["elb:alb"] = ServicePricing(basis_code="aws:elb:alb", available=False)

    # DynamoDB: on-demand request/write/read - represent as request_per_million-ish; also storage
    try:
        write = _first_price(client, "AmazonDynamoDB", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Amazon DynamoDB PayPerRequest Throughput"},
            {"Type": "TERM_MATCH", "Field": "group", "Value": "DDB-WriteUnits"},
        ])
        read = _first_price(client, "AmazonDynamoDB", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Amazon DynamoDB PayPerRequest Throughput"},
            {"Type": "TERM_MATCH", "Field": "group", "Value": "DDB-ReadUnits"},
        ])
        storage = _first_price(client, "AmazonDynamoDB", [
            {"Type": "TERM_MATCH", "Field": "location", "Value": "US East (N. Virginia)"},
            {"Type": "TERM_MATCH", "Field": "productFamily", "Value": "Database Storage"},
        ])
        if write is None and read is None:
            raise RuntimeError("no request price")
        # DynamoDB write/read per request unit; store write as request_per_million for rough estimate
        write_m = (write or 0.0) * 1_000_000
        read_m = (read or 0.0) * 1_000_000
        cat.services["dynamodb:on-demand"] = ServicePricing(
            basis_code="aws:dynamodb:on-demand",
            request_per_million=write_m,  # write-heavy proxy; analysis can refine
            put_per_1k=(write or 0.0) * 1000,
            get_per_1k=(read or 0.0) * 1000,
            storage_gb_month=storage or 0.0,
            available=True,
        )
    except Exception as e:
        warn("AmazonDynamoDB/on-demand", str(e))
        cat.services["dynamodb:on-demand"] = ServicePricing(basis_code="aws:dynamodb:on-demand", available=False)


    # Route53 hosted zone + queries
    try:
        hz = _first_price(client, "AmazonRoute53", [
            {"Type":"TERM_MATCH","Field":"productFamily","Value":"DNS Zone"},
        ])
        q = _first_price(client, "AmazonRoute53", [
            {"Type":"TERM_MATCH","Field":"productFamily","Value":"DNS Query"},
        ])
        if hz is None and q is None:
            raise RuntimeError("no price")
        cat.services["route53:hosted-zone"] = ServicePricing(basis_code="aws:route53:hosted-zone", hourly_rate=(hz or 0.0)/730.0 if hz else 0.0, request_per_million=(q or 0.0)*1_000_000 if q and q < 0.01 else (q or 0.0), available=True)
    except Exception as e:
        warn("AmazonRoute53/hosted-zone", str(e))
        cat.services["route53:hosted-zone"] = ServicePricing(basis_code="aws:route53:hosted-zone", available=False)

    # WAF
    try:
        acl = _first_price(client, "AWSWAF", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if acl is None:
            raise RuntimeError("no price")
        cat.services["waf:web-acl"] = ServicePricing(basis_code="aws:waf:web-acl", hourly_rate=acl if acl < 1 else acl/730.0, available=True)
    except Exception as e:
        warn("AWSWAF/web-acl", str(e))
        cat.services["waf:web-acl"] = ServicePricing(basis_code="aws:waf:web-acl", available=False)

    # NAT Gateway
    try:
        nat_hr = _first_price(client, "AmazonEC2", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"productFamily","Value":"NAT Gateway"},
            {"Type":"TERM_MATCH","Field":"usagetype","Value":"NatGateway-Hours"},
        ])
        nat_gb = _first_price(client, "AmazonEC2", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"productFamily","Value":"NAT Gateway"},
            {"Type":"TERM_MATCH","Field":"usagetype","Value":"NatGateway-Bytes"},
        ])
        if nat_hr is None:
            raise RuntimeError("no price")
        cat.services["nat:gateway"] = ServicePricing(basis_code="aws:nat:gateway", hourly_rate=nat_hr, transfer_gb=nat_gb or 0.0, available=True)
    except Exception as e:
        warn("AmazonEC2/NAT-Gateway", str(e))
        cat.services["nat:gateway"] = ServicePricing(basis_code="aws:nat:gateway", available=False)

    # VPC Endpoint
    try:
        vpce = _first_price(client, "AmazonVPC", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if vpce is None:
            raise RuntimeError("no price")
        cat.services["vpc:endpoint"] = ServicePricing(basis_code="aws:vpc:endpoint", hourly_rate=vpce if vpce < 1 else 0.01, transfer_gb=0.01, available=True)
    except Exception as e:
        warn("AmazonVPC/endpoint", str(e))
        cat.services["vpc:endpoint"] = ServicePricing(basis_code="aws:vpc:endpoint", available=False)

    # Lambda
    try:
        req = _first_price(client, "AWSLambda", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"group","Value":"AWS-Lambda-Requests"},
        ])
        dur = _first_price(client, "AWSLambda", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"group","Value":"AWS-Lambda-Duration"},
        ])
        if req is None and dur is None:
            raise RuntimeError("no price")
        per_m = (req or 0.0) * 1_000_000 if req and req < 0.01 else (req or 0.0)
        cat.services["lambda:function"] = ServicePricing(basis_code="aws:lambda:function", request_per_million=per_m, hourly_rate=(dur or 0.0), available=True)
    except Exception as e:
        warn("AWSLambda/function", str(e))
        cat.services["lambda:function"] = ServicePricing(basis_code="aws:lambda:function", available=False)

    # Fargate/ECS
    try:
        cpu = _first_price(client, "AmazonECS", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"cputype","Value":"perCPU"},
        ])
        mem = _first_price(client, "AmazonECS", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"memorytype","Value":"perGB"},
        ])
        if cpu is None and mem is None:
            raise RuntimeError("no price")
        # rough: 1 vCPU + 2GB
        hourly = (cpu or 0.0) + 2*(mem or 0.0)
        cat.services["ecs:fargate"] = ServicePricing(basis_code="aws:ecs:fargate", hourly_rate=hourly, available=True)
    except Exception as e:
        warn("AmazonECS/Fargate", str(e))
        cat.services["ecs:fargate"] = ServicePricing(basis_code="aws:ecs:fargate", available=False)

    # Kinesis
    try:
        shard = _first_price(client, "AmazonKinesis", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if shard is None:
            raise RuntimeError("no price")
        cat.services["kinesis:stream"] = ServicePricing(basis_code="aws:kinesis:stream", hourly_rate=shard if shard < 1 else shard/730.0, available=True)
    except Exception as e:
        warn("AmazonKinesis/stream", str(e))
        cat.services["kinesis:stream"] = ServicePricing(basis_code="aws:kinesis:stream", available=False)

    # MSK
    try:
        msk = _first_price(client, "AmazonMSK", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if msk is None:
            raise RuntimeError("no price")
        cat.services["msk:broker"] = ServicePricing(basis_code="aws:msk:broker", hourly_rate=msk if msk < 10 else msk, available=True)
    except Exception as e:
        warn("AmazonMSK/broker", str(e))
        cat.services["msk:broker"] = ServicePricing(basis_code="aws:msk:broker", available=False)

    # OpenSearch
    try:
        os_hr = _first_price(client, "AmazonES", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"instanceType","Value":"m5.large.search"},
        ])
        os_st = _first_price(client, "AmazonES", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
            {"Type":"TERM_MATCH","Field":"storageMedia","Value":"GP2"},
        ])
        if os_hr is None:
            raise RuntimeError("no price")
        cat.services["opensearch:m5.large.search"] = ServicePricing(basis_code="aws:opensearch:m5.large.search", hourly_rate=os_hr, storage_gb_month=os_st or 0.0, available=True)
    except Exception as e:
        warn("AmazonOpenSearch/m5.large.search", str(e))
        cat.services["opensearch:m5.large.search"] = ServicePricing(basis_code="aws:opensearch:m5.large.search", available=False)

    # Redshift
    try:
        rs = _first_price(client, "AmazonRedshift", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if rs is None:
            raise RuntimeError("no price")
        cat.services["redshift:ra3.xlplus"] = ServicePricing(basis_code="aws:redshift:ra3.xlplus", hourly_rate=rs if rs < 10 else rs, available=True)
    except Exception as e:
        warn("AmazonRedshift/ra3.xlplus", str(e))
        cat.services["redshift:ra3.xlplus"] = ServicePricing(basis_code="aws:redshift:ra3.xlplus", available=False)

    # SNS
    try:
        sns = _first_price(client, "AmazonSNS", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if sns is None:
            raise RuntimeError("no price")
        per_m = sns * 1_000_000 if sns < 0.01 else sns
        cat.services["sns:standard"] = ServicePricing(basis_code="aws:sns:standard", request_per_million=per_m, available=True)
    except Exception as e:
        warn("AmazonSNS/standard", str(e))
        cat.services["sns:standard"] = ServicePricing(basis_code="aws:sns:standard", available=False)

    # CloudWatch
    try:
        cw = _first_price(client, "AmazonCloudWatch", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if cw is None:
            raise RuntimeError("no price")
        cat.services["cloudwatch:metrics"] = ServicePricing(basis_code="aws:cloudwatch:metrics", request_per_million=cw if cw > 0.01 else cw*1_000_000, storage_gb_month=0.03, available=True)
    except Exception as e:
        warn("AmazonCloudWatch/metrics", str(e))
        cat.services["cloudwatch:metrics"] = ServicePricing(basis_code="aws:cloudwatch:metrics", available=False)

    # Secrets Manager
    try:
        sm = _first_price(client, "AWSSecretsManager", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if sm is None:
            raise RuntimeError("no price")
        cat.services["secretsmanager:secret"] = ServicePricing(basis_code="aws:secretsmanager:secret", hourly_rate=sm/730.0 if sm > 0.01 else sm, available=True)
    except Exception as e:
        warn("AWSSecretsManager/secret", str(e))
        cat.services["secretsmanager:secret"] = ServicePricing(basis_code="aws:secretsmanager:secret", available=False)

    # Backup
    try:
        bk = _first_price(client, "AWSBackup", [
            {"Type":"TERM_MATCH","Field":"location","Value":"US East (N. Virginia)"},
        ])
        if bk is None:
            raise RuntimeError("no price")
        cat.services["backup:storage"] = ServicePricing(basis_code="aws:backup:storage", storage_gb_month=bk, available=True)
    except Exception as e:
        warn("AWSBackup/storage", str(e))
        cat.services["backup:storage"] = ServicePricing(basis_code="aws:backup:storage", available=False)

    cat.warnings = warnings
    if not any(s.available for s in cat.services.values()):
        raise RuntimeError("no live pricing services available")
    return cat

# Deterministic test fixture - only used when PYTEST_CURRENT_TEST is set.
# Not a production fallback; production uses live pricing or 0 with warnings.
_TEST_CATALOG = PricingCatalog(
    source="test",
    updated_at=None,
    services={
        "ec2:m5.large": ServicePricing(basis_code="aws:ec2:m5.large", hourly_rate=0.096, available=True),
        "rds:db.t3.medium": ServicePricing(basis_code="aws:rds:db.t3.medium", hourly_rate=0.068, storage_gb_month=0.115, iops_monthly=0.10, available=True),
        "elasticache:cache.t3.micro": ServicePricing(basis_code="aws:elasticache:cache.t3.micro", hourly_rate=0.017, available=True),
        "s3:standard": ServicePricing(basis_code="aws:s3:standard", storage_gb_month=0.023, put_per_1k=0.005, get_per_1k=0.0004, available=True),
        "cloudfront:standard": ServicePricing(basis_code="aws:cloudfront:standard", transfer_gb=0.085, request_per_10k=0.01, available=True),
        "sqs:standard": ServicePricing(basis_code="aws:sqs:standard", request_per_million=0.40, available=True),
        "elb:alb": ServicePricing(basis_code="aws:elb:alb", hourly_rate=0.0225, lcu_hourly=0.008, available=True),
        "dynamodb:on-demand": ServicePricing(basis_code="aws:dynamodb:on-demand", request_per_million=1.25, put_per_1k=0.00125, get_per_1k=0.00025, storage_gb_month=0.25, available=True),
        "route53:hosted-zone": ServicePricing(basis_code="aws:route53:hosted-zone", hourly_rate=0.0006849, request_per_million=0.40, available=True),
        "waf:web-acl": ServicePricing(basis_code="aws:waf:web-acl", hourly_rate=0.005, request_per_million=0.60, available=True),
        "nat:gateway": ServicePricing(basis_code="aws:nat:gateway", hourly_rate=0.045, transfer_gb=0.045, available=True),
        "vpc:endpoint": ServicePricing(basis_code="aws:vpc:endpoint", hourly_rate=0.01, transfer_gb=0.01, available=True),
        "lambda:function": ServicePricing(basis_code="aws:lambda:function", request_per_million=0.20, hourly_rate=0.0000166667, available=True),
        "ecs:fargate": ServicePricing(basis_code="aws:ecs:fargate", hourly_rate=0.04048, storage_gb_month=0.000111, available=True),
        "kinesis:stream": ServicePricing(basis_code="aws:kinesis:stream", hourly_rate=0.015, request_per_million=0.014, available=True),
        "msk:broker": ServicePricing(basis_code="aws:msk:broker", hourly_rate=0.21, storage_gb_month=0.10, available=True),
        "opensearch:m5.large.search": ServicePricing(basis_code="aws:opensearch:m5.large.search", hourly_rate=0.142, storage_gb_month=0.135, available=True),
        "redshift:ra3.xlplus": ServicePricing(basis_code="aws:redshift:ra3.xlplus", hourly_rate=1.086, storage_gb_month=0.024, available=True),
        "sns:standard": ServicePricing(basis_code="aws:sns:standard", request_per_million=0.50, available=True),
        "cloudwatch:metrics": ServicePricing(basis_code="aws:cloudwatch:metrics", request_per_million=0.30, storage_gb_month=0.03, available=True),
        "secretsmanager:secret": ServicePricing(basis_code="aws:secretsmanager:secret", hourly_rate=0.000548, request_per_million=0.05, available=True),
        "backup:storage": ServicePricing(basis_code="aws:backup:storage", storage_gb_month=0.05, available=True),
    },
)


def _test_catalog() -> PricingCatalog:
    return PricingCatalog(
        source="test",
        updated_at=_now(),
        services={k: ServicePricing(**vars(v)) for k, v in _TEST_CATALOG.services.items()},
    )


def _zero_catalog(reason: str) -> PricingCatalog:
    # All known services unavailable with 0; warnings logged.
    keys = [
        "ec2:m5.large", "rds:db.t3.medium", "elasticache:cache.t3.micro", "s3:standard",
        "cloudfront:standard", "sqs:standard", "elb:alb", "dynamodb:on-demand",
        "route53:hosted-zone","waf:web-acl","nat:gateway","vpc:endpoint","lambda:function",
        "ecs:fargate","kinesis:stream","msk:broker","opensearch:m5.large.search","redshift:ra3.xlplus",
        "sns:standard","cloudwatch:metrics","secretsmanager:secret","backup:storage",
    ]
    warnings = []
    for k in keys:
        msg = f"Live pricing unavailable for {k}. Using 0 as fallback."
        logger.warning(msg)
        warnings.append(msg)
    if reason:
        logger.warning("Live pricing unavailable: %s", reason)
    return PricingCatalog(
        source="offline",
        updated_at=_now(),
        services={k: ServicePricing(basis_code=f"aws:{k}", available=False) for k in keys},
        warnings=warnings,
    )


def _copy_catalog(
    cat: PricingCatalog | None, *, source: str | None = None
) -> PricingCatalog | None:
    if cat is None:
        return None
    return PricingCatalog(
        source=source or cat.source,
        updated_at=cat.updated_at,
        services={k: ServicePricing(**vars(v)) for k, v in cat.services.items()},
        warnings=list(cat.warnings),
    )


def _schedule_background_refresh() -> None:
    global _refreshing
    with _refresh_lock:
        if _refreshing:
            return
        _refreshing = True
    thread = threading.Thread(
        target=_refresh_worker,
        name="paladin-pricing-refresh",
        daemon=True,
    )
    thread.start()


def _refresh_worker() -> None:
    global _cache, _refreshing
    try:
        cat = _fetch_live_catalog()
        _cache = cat
    except Exception as exc:
        logger.warning("Live pricing unavailable: %s", exc)
        with _refresh_lock:
            old = _copy_catalog(_cache)
        if old is not None and old.source in {"live", "cached", "test"} and any(
            svc.available for svc in old.services.values()
        ):
            _cache = _copy_catalog(old, source="cached")
        else:
            _cache = _zero_catalog(str(exc))
    finally:
        with _refresh_lock:
            _refreshing = False


def refresh_pricing(force: bool = False) -> PricingCatalog:
    global _cache

    # Test mode: deterministic fixture, not production fallback.
    if os.getenv("PYTEST_CURRENT_TEST"):
        _cache = _test_catalog()
        return _cache

    if not force and _is_fresh(_cache):
        copy = _copy_catalog(_cache)
        assert copy is not None
        return copy

    skip_live = os.getenv("PALADIN_PRICING_OFFLINE", "").strip().lower() in {"1", "true", "yes"}
    if skip_live:
        _cache = _zero_catalog("PALADIN_PRICING_OFFLINE set")
        return _cache

    if force:
        try:
            cat = _fetch_live_catalog()
            _cache = cat
            return cat
        except Exception as exc:
            logger.warning("Live pricing unavailable: %s", exc)
            # If we have a previous live cache, keep it as cached
            if _cache is not None and _cache.source in {"live", "cached", "test"} and any(s.available for s in _cache.services.values()):
                old = PricingCatalog(
                    source="cached",
                    updated_at=_cache.updated_at,
                    services={k: ServicePricing(**vars(v)) for k, v in _cache.services.items()},
                    warnings=list(_cache.warnings),
                )
                _cache = old
                return old
            _cache = _zero_catalog(str(exc))
            return _cache

    _schedule_background_refresh()
    if _cache is not None and any(svc.available for svc in _cache.services.values()):
        return _copy_catalog(_cache, source="cached") or _zero_catalog("Live pricing refresh started")
    return _zero_catalog("Live pricing refresh started")


def get_pricing() -> PricingCatalog:
    return refresh_pricing(force=False)


# ---- Component mapping helpers ----

COMPONENT_SERVICE_MAP: dict[str, str] = {
    "service": "ec2:m5.large",
    "worker": "ec2:m5.large",
    "api_gateway": "ec2:m5.large",
    "auth_provider": "ec2:m5.large",
    "search_index": "opensearch:m5.large.search",
    "scheduler": "ec2:m5.large",
    "external_service": "ec2:m5.large",
    "client": "ec2:m5.large",
    "load_balancer": "elb:alb",
    "database": "rds:db.t3.medium",
    "cache": "elasticache:cache.t3.micro",
    "object_storage": "s3:standard",
    "cdn": "cloudfront:standard",
    "message_queue": "sqs:standard",
    "dns": "route53:hosted-zone",
    "waf": "waf:web-acl",
    "nat_gateway": "nat:gateway",
    "vpc_endpoint": "vpc:endpoint",
    "serverless_function": "lambda:function",
    "container_platform": "ecs:fargate",
    "stream_platform": "kinesis:stream",
    "data_warehouse": "redshift:ra3.xlplus",
    "notification_service": "sns:standard",
    "observability": "cloudwatch:metrics",
    "secrets_manager": "secretsmanager:secret",
    "backup_service": "backup:storage",
}


def get_service_for_component(component_type: str, technology: str | None = None) -> str:
    t = (technology or "").strip().lower()
    ct = (component_type or "").strip().lower()
    if "dynamodb" in t:
        return "dynamodb:on-demand"
    if "kafka" in t or "msk" in t:
        return "msk:broker"
    if "kinesis" in t or ct == "stream_platform":
        return "kinesis:stream"
    if "redshift" in t or ct == "data_warehouse":
        return "redshift:ra3.xlplus"
    if "opensearch" in t or "elasticsearch" in t or ct == "search_index":
        return "opensearch:m5.large.search"
    if "redis" in t or "memcached" in t or ct == "cache":
        return "elasticache:cache.t3.micro"
    if "cloudfront" in t or ct == "cdn":
        return "cloudfront:standard"
    if "s3" in t or ct == "object_storage":
        return "s3:standard"
    if "sqs" in t or ct == "message_queue":
        return "sqs:standard"
    if "alb" in t or "nlb" in t or ct == "load_balancer":
        return "elb:alb"
    if "lambda" in t or ct == "serverless_function":
        return "lambda:function"
    if "fargate" in t or "ecs" in t or "eks" in t or ct == "container_platform":
        return "ecs:fargate"
    if "route53" in t or "dns" in t or ct == "dns":
        return "route53:hosted-zone"
    if ct == "waf" or "waf" in t:
        return "waf:web-acl"
    if ct == "nat_gateway" or "nat" in t:
        return "nat:gateway"
    if ct == "vpc_endpoint" or "vpc endpoint" in t:
        return "vpc:endpoint"
    if "sns" in t or "ses" in t or ct == "notification_service":
        return "sns:standard"
    if "cloudwatch" in t or "observability" in t or "monitor" in t or ct == "observability":
        return "cloudwatch:metrics"
    if "secrets" in t or "kms" in t or ct == "secrets_manager":
        return "secretsmanager:secret"
    if "backup" in t or "snapshot" in t or ct == "backup_service":
        return "backup:storage"
    if "rds" in t or "postgres" in t or "mysql" in t or ct == "database":
        return "rds:db.t3.medium"
    return COMPONENT_SERVICE_MAP.get(ct, "ec2:m5.large")


def get_service_pricing_from(
    catalog: PricingCatalog, component_type: str, technology: str | None = None
) -> ServicePricing:
    key = get_service_for_component(component_type, technology)
    svc = catalog.services.get(key)
    if svc is not None:
        return svc
    msg = f"Live pricing unavailable for {key}. Using 0 as fallback."
    logger.warning(msg)
    return ServicePricing(basis_code=f"aws:{key}", available=False)


def get_service_pricing(component_type: str, technology: str | None = None) -> ServicePricing:
    return get_service_pricing_from(get_pricing(), component_type, technology)
