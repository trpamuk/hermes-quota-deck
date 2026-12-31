"""Both Mistral budget rows on the page (Issue #2) — fake payloads, no network, no accounts.

``GET /billing/budget`` returns ``vibe_budget`` and ``api_budget`` in **one** response for one
account, and both community Mistral plugins (``hermes-mistral-acp``, ``hermes-mistral-vibe``) state
that their billing target is not guaranteed. Mapping a transport id onto a single row therefore
hides whichever row Mistral actually charges — and flipping the mapping would hide the other one
for the opposite install, so neither direction is a fix.

These tests pin the honest behaviour: draw **both** rows whenever a Mistral credential resolves, and
neither when none does (no phantom card). Row isolation is pinned again here, because "show both"
must never turn into "show one row's number twice".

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
            def __init__(self, message="", *, response=None):
                super().__init__(message)
                self.response = response

        class Client:  # pragma: no cover - these tests never open a socket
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
        "qw_plugin_api_mistral_surfaces", REPO / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


API = _load_api()

BUDGET = {
    "vibe_budget": {
        "usage_percentage": 18.0, "initial_budget": 150.0, "currency": "USD",
        "reset_at": "2027-01-01T00:00:00Z", "payg_enabled": False,
    },
    "api_budget": {
        "usage_percentage": 64.0, "initial_budget": 15.0, "currency": "USD",
        "reset_at": "2027-01-01T00:00:00Z", "payg_enabled": False,
    },
    "merged": False,
    "usage_percentage": 64.0,
}


def _transport(url, headers):
    if url.endswith("/billing/budget"):
        return BUDGET
    if url.endswith("/billing/subscription"):
        return {"plan_name": "INDIVIDUAL"}
    raise AssertionError(f"unexpected url {url}")


class SurfaceSelection(unittest.TestCase):
    """``_mistral_surfaces`` decides which rows are worth probing — nothing else."""

    def test_any_mistral_credential_selects_both_rows(self):
        with mock.patch.object(API, "_mistral_key", return_value="sk-real"):
            self.assertEqual(API._mistral_surfaces(), set(API._MISTRAL_SURFACES))
        self.assertEqual(set(API._MISTRAL_SURFACES), {"mistral", "vibe-cli"})

    def test_no_credential_selects_nothing(self):
        with mock.patch.object(API, "_mistral_key", return_value=None):
            self.assertEqual(API._mistral_surfaces(), set())

    def test_a_credential_hiccup_never_crashes_the_page(self):
        """Neither a phantom card nor a missing one: an exception means "no rows"."""
        with mock.patch.object(API, "_mistral_key", side_effect=RuntimeError("boom")):
            self.assertEqual(API._mistral_surfaces(), set())


class KeyFallback(unittest.TestCase):
    """Either Mistral credential reads both rows, so no install loses a card."""

    def probe(self, *, api_env=None, vibe_env=None, runtime=None):
        runtime = runtime or {}
        with mock.patch.object(API, "_secret_key",
                               side_effect=lambda name: {"MISTRAL_API_KEY": api_env,
                                                         "MISTRAL_VIBE_API_KEY": vibe_env}.get(name)), \
             mock.patch.object(API, "_resolve_runtime_provider",
                               side_effect=lambda provider: runtime.get(provider, {})):
            return API._mistral_key("vibe-cli"), API._mistral_key("mistral")

    def test_the_api_key_alone_reaches_the_vibe_row(self):
        self.assertEqual(self.probe(api_env="sk-api"), ("sk-api", "sk-api"))

    def test_the_vibe_key_alone_reaches_the_api_row(self):
        self.assertEqual(self.probe(vibe_env="sk-vibe"), ("sk-vibe", "sk-vibe"))

    def test_own_credential_still_wins(self):
        self.assertEqual(self.probe(api_env="sk-api", vibe_env="sk-vibe"), ("sk-vibe", "sk-api"))


class BothRowsInThePayload(unittest.TestCase):
    """``_build_payload`` draws both rows for any single-plugin install."""

    def setUp(self):
        # A plan cached by another test would make the plan assertion meaningless.
        API._plan_cache.clear()

    def tearDown(self):
        API._plan_cache.clear()

    def build(self, *, active, configured, key="sk-real"):
        labels = dict(API._FALLBACK_LABELS)
        with mock.patch.object(API, "_provider_labels", return_value=labels), \
             mock.patch.object(API, "_active_providers", return_value=(set(active), {})), \
             mock.patch.object(API, "_configured_providers", return_value=set(configured)), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()), \
             mock.patch.object(API, "_mistral_key", return_value=key), \
             mock.patch.object(API, "_get_json", side_effect=_transport), \
             mock.patch.object(API, "_hermes_home", return_value=Path("/profiles/local")):
            payload = API._build_payload(None, "default")
        return {provider["id"]: provider for provider in payload["providers"]}

    def test_an_acp_only_profile_also_sees_the_api_row(self):
        """Issue #2's exact scenario: only ``mistral-acp`` is installed and in use."""
        rows = self.build(active={"vibe-cli"}, configured=set())
        self.assertIn("mistral", rows)
        self.assertIn("vibe-cli", rows)
        self.assertEqual(rows["mistral"]["surface"], "quota")
        self.assertEqual(rows["vibe-cli"]["surface"], "quota")
        self.assertEqual(rows["mistral"]["quota"]["source"], "mistral_billing_api_budget")
        self.assertEqual(rows["vibe-cli"]["quota"]["source"], "mistral_billing_vibe_budget")

    def test_a_mistral_vibe_only_profile_also_sees_the_vibe_row(self):
        """The mirrored install must not lose the other card either."""
        rows = self.build(active={"mistral"}, configured=set())
        self.assertEqual(rows["mistral"]["surface"], "quota")
        self.assertEqual(rows["vibe-cli"]["surface"], "quota")

    def test_each_row_keeps_its_own_number(self):
        """Showing both must never duplicate one row's percentage onto the other."""
        rows = self.build(active={"vibe-cli", "mistral"}, configured={"mistral"})
        self.assertEqual(rows["mistral"]["quota"]["windows"][0]["used_percent"], 64.0)
        self.assertEqual(rows["vibe-cli"]["quota"]["windows"][0]["used_percent"], 18.0)
        self.assertEqual(rows["mistral"]["quota"]["plan"], rows["vibe-cli"]["quota"]["plan"])

    def test_a_missing_row_leaves_only_that_card_empty(self):
        """No borrowing from the other row, even now that both cards always exist."""
        only_vibe = {"vibe_budget": BUDGET["vibe_budget"], "merged": False}

        def transport(url, headers):
            return only_vibe if url.endswith("/billing/budget") else {"plan_name": "INDIVIDUAL"}

        labels = dict(API._FALLBACK_LABELS)
        with mock.patch.object(API, "_provider_labels", return_value=labels), \
             mock.patch.object(API, "_active_providers", return_value=(set(), {})), \
             mock.patch.object(API, "_configured_providers", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()), \
             mock.patch.object(API, "_mistral_key", return_value="sk-real"), \
             mock.patch.object(API, "_get_json", side_effect=transport), \
             mock.patch.object(API, "_hermes_home", return_value=Path("/profiles/local")):
            payload = API._build_payload(None, "default")
        rows = {provider["id"]: provider for provider in payload["providers"]}
        self.assertEqual(rows["vibe-cli"]["surface"], "quota")
        self.assertEqual(rows["mistral"]["surface"], "attention")
        self.assertIn("api_budget", rows["mistral"]["quota"]["unavailable_reason"])
        self.assertEqual(rows["vibe-cli"]["quota"]["windows"][0]["used_percent"], 18.0)

    def test_no_credential_never_grows_a_phantom_card(self):
        """An unused profile stays empty: the rows are added only when a key resolves."""
        rows = self.build(active=set(), configured=set(), key=None)
        self.assertEqual(rows, {})

    def test_an_unused_profile_with_another_provider_is_untouched(self):
        rows = self.build(active={"deepseek"}, configured=set(), key=None)
        self.assertEqual(set(rows), {"deepseek"})
        self.assertNotIn("mistral", rows)
        self.assertNotIn("vibe-cli", rows)
