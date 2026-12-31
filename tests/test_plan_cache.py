"""Mistral plan cache (SPEC §S4) — counting fake transport, no network, no accounts.

``/billing/subscription`` only names the plan, so it sits on the latency path of every
quota refresh for no benefit: the answer changes when the *account's plan* changes, not
between polls. It is cached in memory for 30 minutes per profile+provider.

These tests count the calls a fake transport actually receives: two sequential ``/usage``
refreshes must still hit ``/billing/subscription`` exactly once per budget row. The row
isolation of the two budgets is covered separately in ``test_mistral_budgets.py`` and is
asserted here again on the cached path, because a cache keyed on the wrong thing could
hand one row the other row's plan.

Run:  python3 -m unittest discover -s tests -v
"""

from __future__ import annotations

import importlib.util
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def _stub_runtime_deps() -> None:
    """Import-time deps of the backend that CI does not install."""
    if "httpx" not in sys.modules:
        httpx = types.ModuleType("httpx")

        class HTTPStatusError(Exception):
            response = None

        class Client:  # pragma: no cover - never used by these tests
            def __init__(self, *args, **kwargs):
                raise AssertionError("network access attempted in a fake-payload test")

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        httpx.HTTPStatusError = HTTPStatusError
        httpx.Client = Client
        sys.modules["httpx"] = httpx
    if "fastapi" not in sys.modules:
        fastapi = types.ModuleType("fastapi")

        class APIRouter:
            def __init__(self, *args, **kwargs):
                pass

            def get(self, *args, **kwargs):
                return lambda fn: fn

        class HTTPException(Exception):
            def __init__(self, status_code=None, detail=None):
                super().__init__(detail)
                self.status_code = status_code
                self.detail = detail

        def Query(default=None, **kwargs):
            return default

        fastapi.APIRouter = APIRouter
        fastapi.HTTPException = HTTPException
        fastapi.Query = Query
        sys.modules["fastapi"] = fastapi


def _load_api():
    _stub_runtime_deps()
    spec = importlib.util.spec_from_file_location(
        "qw_plugin_api_plan_cache", REPO / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


API = _load_api()

BUDGET = {
    "vibe_budget": {"usage_percentage": 20.0, "initial_budget": 150.0, "currency": "USD",
                    "payg_enabled": False},
    "api_budget": {"usage_percentage": 80.0, "initial_budget": 15.0, "currency": "USD",
                   "payg_enabled": False},
    "merged": False,
    "usage_percentage": 80.0,
}
SUBSCRIPTION = {"plan_name": "INDIVIDUAL"}

SUB_URL = "/billing/subscription"
BUDGET_URL = "/billing/budget"


class CountingTransport:
    """A fake ``_get_json`` that records every URL it was asked for."""

    def __init__(self, budget=None, subscription=None):
        self.budget = BUDGET if budget is None else budget
        self.subscription = SUBSCRIPTION if subscription is None else subscription
        self.calls: list[str] = []

    def __call__(self, url: str, headers: dict) -> dict:
        self.calls.append(url)
        if url.endswith(BUDGET_URL):
            return dict(self.budget)
        if url.endswith(SUB_URL):
            return dict(self.subscription)
        raise AssertionError(f"unexpected url {url}")

    def count(self, suffix: str) -> int:
        return sum(1 for url in self.calls if url.endswith(suffix))


class PlanCacheTests(unittest.TestCase):
    def setUp(self):
        self._real_get = API._get_json
        self._real_key = API._mistral_key
        self._real_home = API._hermes_home
        API._mistral_key = lambda provider: "FAKE-KEY"
        API._hermes_home = lambda: Path("/profiles/default")
        # Each test starts from an empty plan cache and an empty payload cache.
        API._plan_cache.clear()
        API._cache.clear()
        API._inflight.clear()

    def tearDown(self):
        API._get_json = self._real_get
        API._mistral_key = self._real_key
        API._hermes_home = self._real_home
        API._plan_cache.clear()
        API._cache.clear()
        API._inflight.clear()

    def build_usage(self, transport) -> dict:
        """Run the real ``_build_payload`` with both Mistral rows configured."""
        API._get_json = transport
        labels = dict(API._FALLBACK_LABELS)
        with mock.patch.object(API, "_provider_labels", return_value=labels), \
             mock.patch.object(API, "_active_providers", return_value=(set(), {})), \
             mock.patch.object(API, "_configured_providers", return_value={"vibe-cli", "mistral"}), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()):
            return API._build_payload(None, "default")

    def plans(self, payload) -> dict:
        return {p["id"]: p["quota"]["plan"] for p in payload["providers"] if p["id"] in API._MISTRAL_BUDGETS}

    def test_two_refreshes_read_the_subscription_once_per_budget_row(self):
        """Two sequential builds inside 30 min → one ``/billing/subscription`` per row."""
        transport = CountingTransport()
        first = self.build_usage(transport)
        second = self.build_usage(transport)

        self.assertEqual(transport.count(SUB_URL), 2,
                         f"one subscription read per budget row, got {transport.calls}")
        self.assertEqual(transport.count(BUDGET_URL), 4,
                         "the budget row itself is never cached — only the plan is")
        # Both rows still carry the plan, and the cached answer matches the fresh one.
        self.assertEqual(self.plans(first), {"vibe-cli": "Pro", "mistral": "Pro"})
        self.assertEqual(self.plans(second), {"vibe-cli": "Pro", "mistral": "Pro"})

    def test_plan_cache_is_per_provider(self):
        """The two rows never share a cache entry, so a renamed plan cannot leak across rows."""
        transport = CountingTransport(subscription={"plan_name": "TEAM"})
        self.build_usage(transport)
        self.assertEqual(transport.count(SUB_URL), 2)
        self.assertEqual(len(API._plan_cache), 2, f"expected one entry per row, got {API._plan_cache}")

    def test_plan_cache_is_per_profile_home(self):
        """A gateway serving several profiles must not hand one profile another's plan."""
        transport = CountingTransport()
        self.build_usage(transport)
        self.assertEqual(transport.count(SUB_URL), 2)

        API._hermes_home = lambda: Path("/profiles/work")
        self.build_usage(transport)
        self.assertEqual(transport.count(SUB_URL), 4,
                         "a different profile home is a different cache entry")

        # ... and that second profile is cached too.
        self.build_usage(transport)
        self.assertEqual(transport.count(SUB_URL), 4)

    def test_plan_cache_expires_after_thirty_minutes(self):
        """Past the TTL the plan is read again — the cache is a TTL, not a memo for ever."""
        transport = CountingTransport()
        self.build_usage(transport)
        self.assertEqual(transport.count(SUB_URL), 2)

        # Exactly at the TTL boundary the entry is already stale.
        with mock.patch.object(API.time, "time", return_value=API.time.time() + API._PLAN_CACHE_TTL_SECONDS + 1):
            self.build_usage(transport)
        self.assertEqual(transport.count(SUB_URL), 4)

    def test_a_failed_subscription_read_is_not_cached(self):
        """A failed plan read must not pin the card plan-less for 30 minutes."""
        transport = CountingTransport()

        def _failing(url, headers):
            if url.endswith(SUB_URL):
                transport.calls.append(url)
                raise RuntimeError("boom")
            transport.calls.append(url)
            return dict(BUDGET)

        API._get_json = _failing
        labels = dict(API._FALLBACK_LABELS)
        with mock.patch.object(API, "_provider_labels", return_value=labels), \
             mock.patch.object(API, "_active_providers", return_value=(set(), {})), \
             mock.patch.object(API, "_configured_providers", return_value={"vibe-cli", "mistral"}), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()):
            payload = API._build_payload(None, "default")

        self.assertEqual(transport.count(SUB_URL), 2, "each row tried once")
        self.assertEqual(self.plans(payload), {"vibe-cli": None, "mistral": None})
        # The budget row still stands: the plan line is cosmetic (SPEC §S4 row isolation).
        for provider in payload["providers"]:
            if provider["id"] in API._MISTRAL_BUDGETS:
                self.assertTrue(provider["quota"]["available"])
                self.assertTrue(provider["quota"]["windows"])

    def test_two_route_calls_share_one_subscription_read(self):
        """The literal acceptance case: two ``/usage`` calls, one subscription read per row."""
        transport = CountingTransport()
        API._get_json = transport
        labels = dict(API._FALLBACK_LABELS)
        with mock.patch.object(API, "_provider_labels", return_value=labels), \
             mock.patch.object(API, "_active_providers", return_value=(set(), {})), \
             mock.patch.object(API, "_configured_providers", return_value={"vibe-cli", "mistral"}), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_resolve_profile", return_value=(None, "default", None, 200)), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()):
            first = API.get_usage(profile=None, refresh=True)
            second = API.get_usage(profile=None, refresh=True)

        self.assertEqual(transport.count(SUB_URL), 2, f"calls were {transport.calls}")
        self.assertEqual(self.plans(first), {"vibe-cli": "Pro", "mistral": "Pro"})
        self.assertEqual(self.plans(second), {"vibe-cli": "Pro", "mistral": "Pro"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
