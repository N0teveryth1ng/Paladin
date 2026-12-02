"""Pricing fetcher resilience: strict boto timeout, cached-first refresh."""
from __future__ import annotations

import os
import pytest

from app.services import pricing_fetcher
from app.services.pricing_fetcher import PricingCatalog, ServicePricing


@pytest.fixture(autouse=True)
def _reset_pricing_state(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(pricing_fetcher, "_cache", None)
    monkeypatch.setattr(pricing_fetcher, "_refreshing", False)
    monkeypatch.setattr(pricing_fetcher, "_fetch_deadline", None)
    yield
    monkeypatch.setattr(pricing_fetcher, "_cache", None)
    monkeypatch.setattr(pricing_fetcher, "_refreshing", False)
    monkeypatch.setattr(pricing_fetcher, "_fetch_deadline", None)


def test_boto3_client_uses_strict_5s_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    class FakeConfig:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    class FakeBoto3:
        @staticmethod
        def client(service_name: str, **kwargs):
            captured["service_name"] = service_name
            captured["client_kwargs"] = kwargs
            return object()

    monkeypatch.setitem(__import__("sys").modules, "boto3", FakeBoto3)
    fake_botocore = type("M", (), {"config": type("C", (), {"Config": FakeConfig})})
    monkeypatch.setitem(__import__("sys").modules, "botocore", fake_botocore)
    monkeypatch.setitem(__import__("sys").modules, "botocore.config", fake_botocore.config)

    pricing_fetcher._boto3_client()

    assert captured["service_name"] == "pricing"
    assert captured["connect_timeout"] == 5
    assert captured["read_timeout"] == 5
    assert captured["retries"] == {"max_attempts": 0}


def test_refresh_pricing_force_returns_cached_on_live_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("PALADIN_PRICING_OFFLINE", raising=False)
    monkeypatch.setattr(
        pricing_fetcher,
        "_cache",
        PricingCatalog(
            source="live",
            updated_at=pricing_fetcher._now(),
            services={
                "ec2:m5.large": ServicePricing(
                    basis_code="aws:ec2:m5.large", hourly_rate=0.096, available=True
                )
            },
        ),
    )

    def _boom() -> PricingCatalog:
        raise TimeoutError("aws timeout")

    monkeypatch.setattr(pricing_fetcher, "_fetch_live_catalog", _boom)

    cat = pricing_fetcher.refresh_pricing(force=True)

    assert cat.source == "cached"
    assert any(s.available for s in cat.services.values())


def test_refresh_pricing_stale_cache_schedules_background_refresh(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("PALADIN_PRICING_OFFLINE", raising=False)
    calls: list[bool] = []
    monkeypatch.setattr(pricing_fetcher, "_schedule_background_refresh", lambda: calls.append(True))

    cat = pricing_fetcher.refresh_pricing(force=False)

    assert cat.source == "offline"
    assert calls == [True]
