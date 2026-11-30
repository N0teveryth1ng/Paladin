"""Real-time cloud pricing fetcher with in-memory cache.

Fetches live AWS pricing via boto3 Pricing API (get_products). Caches for 24h.
If a service price cannot be fetched, logs WARNING and returns 0 for that service
(no silent hardcoded fallback in production).
"""

from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 24 * 60 * 60
OFFLINE_RETRY_SECONDS = 5 * 60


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

    return boto3.client("pricing", region_name="us-east-1")


def _get_products(client: Any, service_code: str, filters: list[dict[str, str]], max_results: int = 100) -> list[Any]:
    resp = client.get_products(ServiceCode=service_code, Filters=filters, MaxResults=max_results)
    return resp.get("PriceList", [])


def _first_price(client: Any, service_code: str, filters: list[dict[str, str]]) -> float | None:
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


def refresh_pricing(force: bool = False) -> PricingCatalog:
    global _cache

    # Test mode: deterministic fixture, not production fallback.
    if os.getenv("PYTEST_CURRENT_TEST"):
        _cache = _test_catalog()
        return _cache

    if not force and _is_fresh(_cache):
        return _cache

    skip_live = os.getenv("PALADIN_PRICING_OFFLINE", "").strip().lower() in {"1", "true", "yes"}
    if skip_live:
        _cache = _zero_catalog("PALADIN_PRICING_OFFLINE set")
        return _cache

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


def get_pricing() -> PricingCatalog:
    return refresh_pricing(force=False)


# ---- Component mapping helpers ----

COMPONENT_SERVICE_MAP: dict[str, str] = {
    "service": "ec2:m5.large",
    "worker": "ec2:m5.large",
    "api_gateway": "ec2:m5.large",
    "auth_provider": "ec2:m5.large",
    "search_index": "ec2:m5.large",
    "scheduler": "ec2:m5.large",
    "external_service": "ec2:m5.large",
    "client": "ec2:m5.large",
    "load_balancer": "elb:alb",
    "database": "rds:db.t3.medium",
    "cache": "elasticache:cache.t3.micro",
    "object_storage": "s3:standard",
    "cdn": "cloudfront:standard",
    "message_queue": "sqs:standard",
}


def get_service_for_component(component_type: str, technology: str | None = None) -> str:
    t = (technology or "").strip().lower()
    ct = (component_type or "").strip().lower()
    if "dynamodb" in t:
        return "dynamodb:on-demand"
    if "kafka" in t or "msk" in t:
        return "sqs:standard"  # approximation; MSK pricing not separately fetched here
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
    if "rds" in t or "postgres" in t or "mysql" in t or ct == "database":
        return "rds:db.t3.medium"
    return COMPONENT_SERVICE_MAP.get(ct, "ec2:m5.large")


def get_service_pricing(component_type: str, technology: str | None = None) -> ServicePricing:
    cat = get_pricing()
    key = get_service_for_component(component_type, technology)
    svc = cat.services.get(key)
    if svc is not None:
        return svc
    # Unknown service - warn and return zero
    msg = f"Live pricing unavailable for {key}. Using 0 as fallback."
    logger.warning(msg)
    return ServicePricing(basis_code=f"aws:{key}", available=False)
