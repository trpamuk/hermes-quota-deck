"""Provider surfaces (SPEC §S3) — fake probes only, no network, no accounts.

Every provider in ``/usage`` carries ``surface``: ``quota`` | ``attention`` |
``balance`` | ``none``. These tests drive ``_build_payload`` end to end with fake
probes so the field is asserted on the real wire object, not on a helper.

The rule that matters most: a quota-capable provider whose probe *failed* must
land on ``attention``, never on ``none`` — the silent drop SPEC §S2 forbids.

Run:  python -m unittest discover -s tests -v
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

        def Query(default=None, **kwargs):
            return default

        fastapi.APIRouter = APIRouter
        fastapi.HTTPException = HTTPException
        fastapi.Query = Query
        sys.modules["fastapi"] = fastapi


def _load_api():
    _stub_runtime_deps()
    spec = importlib.util.spec_from_file_location("qw_plugin_api_surfaces", REPO / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


API = _load_api()


def _windows(*remainings):
    return [
        API._window(label, 100.0 - remaining)
        for label, remaining in zip(
            ["Gemini · 5h", "Gemini · Weekly", "Claude & GPT · 5h", "Claude & GPT · Weekly"], remainings
        )
    ]


def _quota(windows, *, details=None):
    return {
        "available": True, "source": "fake", "title": "Account limits", "plan": None,
        "windows": windows, "details": details or [], "unavailable_reason": None,
        "fetched_at": None,
    }


class SurfaceTests(unittest.TestCase):
    def build(self, probes: dict, *, configured, active):
        """Run the real ``_build_payload`` against fake probes; return ``{id: provider}``."""
        labels = dict(API._FALLBACK_LABELS)
        # ``_mistral_surfaces`` is pinned empty: the developer's own Mistral credential must not
        # add rows to a fake payload.
        with mock.patch.object(API, "_provider_labels", return_value=labels), \
             mock.patch.object(API, "_active_providers", return_value=(set(active), {})), \
             mock.patch.object(API, "_configured_providers", return_value=set(configured)), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()), \
             mock.patch.dict(API._PROBES, probes, clear=False):
            payload = API._build_payload(None, "default")
        return {provider["id"]: provider for provider in payload["providers"]}

    def test_four_window_antigravity_is_quota(self):
        """4 numeric windows → a quota card (the hero then binds to the worst one)."""
        rows = self.build(
            {"antigravity-acp": lambda: _quota(_windows(30.36, 28.82, 100.0, 91.0))},
            configured={"antigravity-acp"}, active=set(),
        )
        antigravity = rows["antigravity-acp"]
        self.assertEqual(antigravity["surface"], "quota")
        self.assertEqual(len(antigravity["quota"]["windows"]), 4)
        # The payload stays per-window: nothing is summed or averaged server-side.
        # Rounded to the wire's 2dp: float subtraction inside _window is not exact.
        remaining = [round(window["remaining_percent"], 2) for window in antigravity["quota"]["windows"]]
        self.assertEqual(remaining, [30.36, 28.82, 100.0, 91.0])
        self.assertEqual(min(remaining), 28.82)

    def test_rejected_credential_is_attention_not_none(self):
        """A 401-class failure must shout on the attention surface, never drop to ``none``."""
        def probe():
            raise API._ProbeAuthError("HTTP 401 — credential rejected or expired")

        rows = self.build({"openai-codex": probe}, configured={"openai-codex"}, active=set())
        codex = rows["openai-codex"]
        self.assertEqual(codex["surface"], "attention")
        self.assertFalse(codex["quota"]["available"])
        self.assertTrue(codex["quota"]["probe_error"])
        reason = codex["quota"]["unavailable_reason"]
        # Only the reason class travels: no exception text, no stderr, no token.
        self.assertIn("401", reason)
        self.assertNotIn("Traceback", reason)
        self.assertNotIn("Bearer", reason)

    def test_probe_timeout_on_an_active_provider_is_attention(self):
        """Failures count even without a credential-pool hit, as long as it is in play."""
        def probe():
            raise TimeoutError("secret-token-should-not-leak")

        rows = self.build({"zai": probe}, configured=set(), active={"zai"})
        self.assertEqual(rows["zai"]["surface"], "attention")
        self.assertNotIn("secret-token", rows["zai"]["quota"]["unavailable_reason"])

    def test_deepseek_balance_payload_is_balance(self):
        """No windows but a real credit line → the balance strip, no fabricated bar."""
        def probe():
            return _quota([], details=["USD 42.50 balance"])

        rows = self.build({"deepseek": probe}, configured={"deepseek"}, active=set())
        deepseek = rows["deepseek"]
        self.assertEqual(deepseek["surface"], "balance")
        self.assertEqual(deepseek["quota"]["windows"], [])
        self.assertEqual(deepseek["quota"]["details"], ["USD 42.50 balance"])

    def test_gemini_api_key_without_quota_api_is_none(self):
        """A provider with no public quota API stays on the collapsible no-quota list."""
        rows = self.build({}, configured={"gemini"}, active=set())
        self.assertEqual(rows["gemini"]["surface"], "none")
        self.assertFalse(rows["gemini"]["quota"]["available"])

    def test_a_provider_that_is_not_configured_stays_none(self):
        """A never-used quota-capable provider is not an attention case."""
        rows = self.build({}, configured=set(), active=set())
        self.assertEqual(rows, {})

    def test_unknown_empty_probe_result_is_attention_only_when_flagged(self):
        """``probe_error`` is what decides attention; a plain empty answer does not."""
        base = {"quota_capable": True, "configured": True, "active": True}
        empty = API._unavailable("no key here")
        self.assertEqual(API._surface_for(quota=empty, **base), "none")
        failed = API._unavailable("Probe failed: HTTP 500", error=True)
        self.assertEqual(API._surface_for(quota=failed, **base), "attention")
        # A non-quota-capable provider never becomes an attention card.
        self.assertEqual(
            API._surface_for(quota=failed, quota_capable=False, configured=True, active=True), "none"
        )

    def test_every_surface_is_one_of_the_four_known_values(self):
        """The wire contract is a closed set (SPEC §S3)."""
        self.assertEqual(set(API._SURFACES), {"quota", "attention", "balance", "none"})
        for window_count in (0, 1, 4):
            rows = self.build(
                {"minimax": lambda n=window_count: _quota(_windows(*([50.0] * n)[:4]))},
                configured={"minimax"}, active=set(),
            )
            self.assertIn(rows["minimax"]["surface"], API._SURFACES)


if __name__ == "__main__":
    unittest.main(verbosity=2)
