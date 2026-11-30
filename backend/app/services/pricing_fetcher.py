"""Real-time cloud pricing fetcher with in-memory cache and offline fallback."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

FALLBACK_PRICING: dict[str, float] = {
    "db.t3.medium": 0.068,
    "m5.large": 0.096,
    "s3 standard": 0.023,
    "s3_standard": 0.023,
    "gp3": 0.08,
}

# Component-type baseline hourly rates used when no instance mapping is available.
FALLBACK_COMPUTE_BY_TYPE: dict[str, float] = {
    "client": 0.0,
    "api_gateway": 0.08,
    "load_balancer": 0.12,
    "service": 0.10,
    "worker": 0.06,
    "database": 0.068,
    "cache": 0.12,
    "message_queue": 0.09,
    "object_storage": 0.023,
    "cdn": 0.085,  # $/GB transferred flat rate fallback
    "auth_provider": 0.07,
    "search_index": 0.18,
    "scheduler": 0.04,
    "external_service": 0.02,
}

CACHE_TTL_SECONDS = 24 * 60 * 60
OFFLINE_CACHE_TTL_SECONDS = 5 * 60
EC2_SHOP_URL = "https://ec2.shop"


@dataclass
class PricingSnapshot:
    rates: dict[str, float]
    compute_by_type: dict[str, float]
    source: str  # "live" | "cached" | "offline"
    updated_at: float | None


_cache: PricingSnapshot | None = None


def _now() -> float:
    return time.time()


def _is_fresh(snapshot: PricingSnapshot | None) -> bool:
    if snapshot is None or snapshot.updated_at is None:
        return False
    ttl = OFFLINE_CACHE_TTL_SECONDS if snapshot.source == "offline" else CACHE_TTL_SECONDS
    return (_now() - snapshot.updated_at) < ttl


def _normalize_key(value: str) -> str:
    return str(value).strip().lower().replace(" ", "_")


def _merge_rates(target: dict[str, float], key: str, value: Any) -> None:
    try:
        rate = float(value)
    except (TypeError, ValueError):
        return
    if rate < 0:
        return
    norm = _normalize_key(key)
    target[norm] = rate
    target[norm.replace("_", " ")] = rate


def _fetch_from_ec2_shop() -> dict[str, float]:
    """Fetch live pricing from the public ec2.shop JSON endpoint.

    Uses EC2 and RDS filters where supported. Parsing is defensive; any failure
    raises and the caller falls back to cached/hardcoded rates.
    """
    try:
        import httpx  # type: ignore
    except Exception as exc:  # pragma: no cover - depends on runtime env
        raise RuntimeError("httpx unavailable") from exc

    rates: dict[str, float] = {}
    queries = [
        {"region": "us-east-1", "format": "json"},
        {"region": "us-east-1", "format": "json", "service": "rds"},
    ]
    headers = {"Accept": "application/json", "User-Agent": "Paladin-PricingFetcher/1.0"}
    with httpx.Client(timeout=10.0, headers=headers, follow_redirects=True) as client:
        for params in queries:
            resp = client.get(EC2_SHOP_URL, params=params)
            resp.raise_for_status()
            data = resp.json()
            prices = data.get("Prices") if isinstance(data, dict) else None
            if not isinstance(prices, list):
                continue
            for item in prices:
                if not isinstance(item, dict):
                    continue
                instance_type = item.get("InstanceType") or item.get("instanceType") or item.get("name")
                cost = item.get("Cost") or item.get("cost") or item.get("OnDemand") or item.get("price")
                if instance_type and cost is not None:
                    _merge_rates(rates, str(instance_type), cost)

    # Keep only the keys we care about plus anything fetched; caller can look up.
    if not rates:
        raise RuntimeError("no pricing rates parsed")
    return rates


def _fetch_from_boto3() -> dict[str, float]:
    """Optional boto3 Pricing API fetch. Requires boto3 and AWS credentials."""
    try:
        import boto3  # type: ignore
    except Exception as exc:
        raise RuntimeError("boto3 unavailable") from exc

    client = boto3.client("pricing", region_name="us-east-1")
    rates: dict[str, float] = {}

    def _query(service: str, instance_type: str) -> None:
        resp = client.get_products(
            ServiceCode=service,
            Filters=[{"Type": "TERM_MATCH", "Field": "instanceType", "Value": instance_type}],
            MaxResults=100,
        )
        for price_item in resp.get("PriceList", []):
            # PriceList entries can be JSON strings
            if isinstance(price_item, str):
                import json

                price_item = json.loads(price_item)
            if not isinstance(price_item, dict):
                continue
            terms = price_item.get("terms", {}).get("OnDemand", {})
            for term in terms.values():
                dims = term.get("priceDimensions", {})
                for dim in dims.values():
                    price_str = ((dim.get("pricePerUnit") or {}).get("USD"))
                    if price_str is not None:
                        _merge_rates(rates, instance_type, price_str)
                        return

    for itype in ("m5.large",):
        try:
            _query("AmazonEC2", itype)
        except Exception:
            pass
    for itype in ("db.t3.medium",):
        try:
            _query("AmazonRDS", itype)
        except Exception:
            pass

    if not rates:
        raise RuntimeError("no boto3 pricing rates")
    return rates


def refresh_pricing(force: bool = False) -> PricingSnapshot:
    global _cache
    if not force and _is_fresh(_cache):
        return PricingSnapshot(
            rates=dict(_cache.rates),
            compute_by_type=dict(_cache.compute_by_type),
            source="live" if _cache.source == "live" else "cached",
            updated_at=_cache.updated_at,
        )

    import os

    live_rates: dict[str, float] | None = None
    skip_live = os.getenv("PALADIN_PRICING_OFFLINE", "").strip().lower() in {"1", "true", "yes"} or bool(os.getenv("PYTEST_CURRENT_TEST"))
    if not skip_live:
        for fetcher in (_fetch_from_boto3, _fetch_from_ec2_shop):
            try:
                live_rates = fetcher()
                if live_rates:
                    break
            except Exception:
                continue

    if live_rates:
        merged = dict(FALLBACK_PRICING)
        merged.update(live_rates)
        _cache = PricingSnapshot(
            rates=merged,
            compute_by_type=dict(FALLBACK_COMPUTE_BY_TYPE),
            source="live",
            updated_at=_now(),
        )
        return PricingSnapshot(
            rates=dict(_cache.rates),
            compute_by_type=dict(_cache.compute_by_type),
            source="live",
            updated_at=_cache.updated_at,
        )

    if _cache is not None:
        return PricingSnapshot(
            rates=dict(_cache.rates),
            compute_by_type=dict(_cache.compute_by_type),
            source="cached",
            updated_at=_cache.updated_at,
        )

    # Cache offline fallback briefly to avoid repeated slow/failed live fetches.
    _cache = PricingSnapshot(
        rates=dict(FALLBACK_PRICING),
        compute_by_type=dict(FALLBACK_COMPUTE_BY_TYPE),
        source="offline",
        updated_at=_now(),
    )
    return PricingSnapshot(
        rates=dict(_cache.rates),
        compute_by_type=dict(_cache.compute_by_type),
        source="offline",
        updated_at=_cache.updated_at,
    )


def get_pricing() -> PricingSnapshot:
    return refresh_pricing(force=False)
