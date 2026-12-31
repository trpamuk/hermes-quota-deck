"""Local/community provider ID compatibility, placeholder guard, and plugin hooks.

Covers Issue #1 (``mistral-acp``, ``mistral-vibe``, ``antigravity-oauth``,
``commandcode-oauth``) plus dynamic discovery of plugin-declared
``ProviderProfile.fetch_account_usage`` hooks — fake payloads only, no network,
no live accounts.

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
    if "httpx" not in sys.modules:
        httpx = types.ModuleType("httpx")

        class HTTPStatusError(Exception):
            def __init__(self, message="", *, response=None):
                super().__init__(message)
                self.response = response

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
        "qw_plugin_api_compat", REPO / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


API = _load_api()


class ProviderNormalizationAndMistralKeys(unittest.TestCase):
    """Local plugin ids map to the budget row they are *attributed* to (Issue #1).

    Attribution is not billing: which row Mistral charges is its classifier's call, so the backend
    draws both rows whenever a Mistral credential resolves (Issue #2,
    ``tests/test_mistral_surfaces.py``).
    """

    def test_mistral_acp_maps_to_vibe_cli_and_mistral_vibe_maps_to_mistral(self):
        # mistral-acp runs the local Mistral Vibe CLI over ACP -> attributed to the Vibe surface.
        for alias in ("mistral-acp", "vibe-acp", "mistral-vibe-acp", "mistral-acp-native"):
            self.assertEqual(API._normalize_provider(alias), "vibe-cli", alias)
        # mistral-vibe sends direct HTTP calls to api.mistral.ai/v1 -> attributed to the API surface.
        for alias in ("mistral-vibe", "mistral-ai", "mistral"):
            self.assertEqual(API._normalize_provider(alias), "mistral", alias)

    def test_oauth_community_providers_keep_their_own_canonical_ids(self):
        # antigravity-oauth is a distinct plugin from antigravity-acp and must not collapse into it.
        for alias in ("antigravity-oauth", "agy-oauth", "google-antigravity"):
            self.assertEqual(API._normalize_provider(alias), "antigravity-oauth", alias)
        for alias in ("commandcode-oauth", "commandcode-alpha"):
            self.assertEqual(API._normalize_provider(alias), "commandcode-oauth", alias)
        self.assertEqual(API._normalize_provider("antigravity-acp"), "antigravity-acp")

    def test_runtime_key_rejects_external_process_placeholders(self):
        cases = (
            ("mistral-acp", {"provider": "mistral-acp", "api_key": "mistral-acp", "source": "process"}),
            ("mistral-acp", {"provider": "mistral-acp", "api_key": "mistral-acp", "source": "default"}),
            ("vibe-cli", {"provider": "vibe-cli", "api_key": "vibe-cli", "source": "process"}),
            ("vibe-cli", {"provider": "vibe-cli", "api_key": "some-other-placeholder", "source": "process"}),
            ("mistral", {"provider": "mistral", "api_key": "no-key-required", "source": "default"}),
            ("bedrock", {"provider": "bedrock", "api_key": "aws-sdk", "source": "default"}),
        )
        for provider, runtime in cases:
            with mock.patch.object(API, "_resolve_runtime_provider", return_value=runtime):
                self.assertIsNone(
                    API._runtime_key(provider),
                    f"placeholder runtime {runtime!r} for {provider!r} must not be treated as a Bearer key",
                )

    def test_runtime_key_accepts_real_pool_or_env_key(self):
        runtime = {"provider": "mistral-vibe", "api_key": "sk-real-vibe-key", "source": "pool"}
        with mock.patch.object(API, "_resolve_runtime_provider", return_value=runtime):
            self.assertEqual(API._runtime_key("mistral-vibe"), "sk-real-vibe-key")

    def test_mistral_keys_fall_back_to_mistral_vibe_runtime_without_using_placeholder(self):
        def fake_resolve(provider):
            if provider == "mistral-vibe":
                return {"provider": "mistral-vibe", "api_key": "sk-vibe-pkce-key", "source": "pool"}
            if provider == "mistral-acp":
                return {"provider": "mistral-acp", "api_key": "mistral-acp", "source": "process"}
            raise RuntimeError(f"unknown provider {provider}")

        with mock.patch.object(API, "_resolve_runtime_provider", side_effect=fake_resolve), \
             mock.patch.object(API, "_secret_key", return_value=None):
            self.assertEqual(API._mistral_key("mistral"), "sk-vibe-pkce-key")
            self.assertEqual(API._mistral_key("vibe-cli"), "sk-vibe-pkce-key")

    def test_canonical_mistral_keys_keep_precedence_over_mistral_vibe_fallback(self):
        def fake_resolve(provider):
            if provider == "mistral":
                return {"provider": "mistral", "api_key": "sk-dedicated-api", "source": "pool"}
            if provider == "mistral-vibe":
                return {"provider": "mistral-vibe", "api_key": "sk-vibe-pkce", "source": "pool"}
            return {}

        secrets = {"MISTRAL_VIBE_API_KEY": "sk-vibe-env", "MISTRAL_API_KEY": "sk-api-env"}
        with mock.patch.object(API, "_resolve_runtime_provider", side_effect=fake_resolve), \
             mock.patch.object(API, "_secret_key", side_effect=lambda name: secrets.get(name)):
            self.assertEqual(API._mistral_key("vibe-cli"), "sk-vibe-env")
            self.assertEqual(API._mistral_key("mistral"), "sk-dedicated-api")

    def test_mistral_acp_alone_without_real_key_never_sends_placeholder_bearer(self):
        def fake_resolve(provider):
            if provider == "mistral-acp":
                return {"provider": "mistral-acp", "api_key": "mistral-acp", "source": "process"}
            return {}

        with mock.patch.object(API, "_resolve_runtime_provider", side_effect=fake_resolve), \
             mock.patch.object(API, "_secret_key", return_value=None), \
             mock.patch.object(API, "_get_json", side_effect=AssertionError("must not hit Mistral HTTP")):
            out = API._probe_mistral_billing("vibe-cli")
        self.assertFalse(out["available"])
        self.assertFalse(out["probe_error"])
        self.assertIn("MISTRAL_VIBE_API_KEY", out["unavailable_reason"])

    def test_local_mistral_acp_and_mistral_vibe_produce_two_distinct_budget_cards(self):
        seen_headers: list[str] = []
        budget_payload = {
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

        def fake_get(url, headers):
            seen_headers.append(headers["Authorization"])
            if url.endswith("/billing/budget"):
                return budget_payload
            if url.endswith("/billing/subscription"):
                return {"plan_name": "INDIVIDUAL"}
            raise AssertionError(f"unexpected url {url}")

        def fake_resolve(provider):
            if provider == "mistral-vibe":
                return {"provider": "mistral-vibe", "api_key": "sk-real-pkce", "source": "pool"}
            if provider == "mistral-acp":
                return {"provider": "mistral-acp", "api_key": "mistral-acp", "source": "process"}
            return {}

        API._plan_cache.clear()
        with mock.patch.object(API, "_resolve_runtime_provider", side_effect=fake_resolve), \
             mock.patch.object(API, "_secret_key", return_value=None), \
             mock.patch.object(API, "_get_json", side_effect=fake_get), \
             mock.patch.object(API, "_hermes_home", return_value=Path("/profiles/local")), \
             mock.patch.object(API, "_provider_labels", return_value=dict(API._FALLBACK_LABELS)), \
             mock.patch.object(API, "_active_providers", return_value=({"vibe-cli", "mistral"}, {})), \
             mock.patch.object(API, "_configured_providers", return_value={"mistral"}), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()):
            payload = API._build_payload(None, "default")

        rows = {p["id"]: p for p in payload["providers"]}
        self.assertIn("mistral", rows)
        self.assertIn("vibe-cli", rows)
        self.assertEqual(rows["mistral"]["surface"], "quota")
        self.assertEqual(rows["vibe-cli"]["surface"], "quota")
        self.assertEqual(rows["mistral"]["quota"]["source"], "mistral_billing_api_budget")
        self.assertEqual(rows["vibe-cli"]["quota"]["source"], "mistral_billing_vibe_budget")
        self.assertEqual(rows["mistral"]["quota"]["windows"][0]["used_percent"], 64.0)
        self.assertEqual(rows["vibe-cli"]["quota"]["windows"][0]["used_percent"], 18.0)
        self.assertTrue(seen_headers)
        self.assertTrue(all(h == "Bearer sk-real-pkce" for h in seen_headers), seen_headers)


class OAuthAndPluginHookProbes(unittest.TestCase):
    """``antigravity-oauth``, ``commandcode-oauth``, and generic plugin usage hooks."""

    def _fake_account_usage(self, fn):
        agent_pkg = types.ModuleType("agent")
        agent_pkg.__path__ = []
        usage_mod = types.ModuleType("agent.account_usage")
        usage_mod.fetch_account_usage = fn
        return {"agent": agent_pkg, "agent.account_usage": usage_mod}

    def test_antigravity_oauth_and_commandcode_oauth_have_labels_capability_and_probes(self):
        self.assertEqual(API._FALLBACK_LABELS.get("antigravity-oauth"), "Google Antigravity (OAuth)")
        self.assertEqual(API._FALLBACK_LABELS.get("commandcode-oauth"), "CommandCode (OAuth)")
        self.assertIn("antigravity-oauth", API._QUOTA_CAPABLE)
        self.assertIn("commandcode-oauth", API._QUOTA_CAPABLE)
        self.assertIn("antigravity-oauth", API._PROBES)
        self.assertIn("commandcode-oauth", API._PROBES)
        self.assertEqual(API._ENV_HINTS.get("commandcode-oauth"), "COMMANDCODE_CLI_TOKEN")

    def test_antigravity_oauth_probe_returns_live_quota_surface(self):
        from datetime import datetime, timezone

        win = types.SimpleNamespace(
            label="Gemini · 5h", used_percent=25.0,
            reset_at=datetime(2027, 1, 1, 0, 0, tzinfo=timezone.utc), detail=None,
        )
        snap = types.SimpleNamespace(
            available=True, source="agy_usage", title="Account limits", plan=None,
            windows=(win,), details=(), unavailable_reason=None,
            fetched_at=datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc),
        )
        modules = self._fake_account_usage(lambda provider, on_error=None: snap if provider == "antigravity-oauth" else None)
        with mock.patch.dict(sys.modules, modules):
            out = API._PROBES["antigravity-oauth"]()
        self.assertTrue(out["available"])
        self.assertEqual(out["source"], "agy_usage")
        self.assertEqual(out["windows"][0]["remaining_percent"], 75.0)
        self.assertEqual(
            API._surface_for(quota_capable=True, configured=True, active=True, quota=out),
            "quota",
        )

    def test_commandcode_oauth_probe_returns_live_quota_and_credits(self):
        from datetime import datetime, timezone

        win = types.SimpleNamespace(
            label="5-hour", used_percent=40.0,
            reset_at=datetime(2027, 1, 1, 0, 0, tzinfo=timezone.utc), detail="$4.00 of $10.00 used",
        )
        snap = types.SimpleNamespace(
            available=True, source="billing-api", title="Command Code limits", plan=None,
            windows=(win,), details=("Monthly credits left: $20.00",), unavailable_reason=None,
            fetched_at=datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc),
        )
        modules = self._fake_account_usage(lambda provider, on_error=None: snap if provider == "commandcode-oauth" else None)
        with mock.patch.dict(sys.modules, modules):
            out = API._PROBES["commandcode-oauth"]()
        self.assertTrue(out["available"])
        self.assertEqual(out["source"], "billing-api")
        self.assertEqual(out["windows"][0]["label"], "5-hour")
        self.assertEqual(out["details"], ["Monthly credits left: $20.00"])

    def test_standard_probe_surfaces_fail_open_hook_errors_as_wire_safe_attention(self):
        def failing_fetch(provider, on_error=None):
            if on_error is not None:
                on_error(TimeoutError("secret-token-must-not-leak"))
            return None

        modules = self._fake_account_usage(failing_fetch)
        with mock.patch.dict(sys.modules, modules):
            out = API._PROBES["commandcode-oauth"]()
        self.assertFalse(out["available"])
        self.assertTrue(out["probe_error"])
        self.assertIn("TimeoutError", out["unavailable_reason"])
        self.assertNotIn("secret-token", out["unavailable_reason"])
        self.assertEqual(
            API._surface_for(quota_capable=True, configured=True, active=False, quota=out),
            "attention",
        )

    def test_standard_probe_keeps_missing_credential_exception_non_error(self):
        class UsageCredentialUnavailable(RuntimeError):
            pass

        def missing_cred(provider, on_error=None):
            if on_error is not None:
                on_error(UsageCredentialUnavailable("not signed in"))
            return None

        modules = self._fake_account_usage(missing_cred)
        with mock.patch.dict(sys.modules, modules):
            out = API._PROBES["commandcode-oauth"]()
        self.assertFalse(out["available"])
        self.assertFalse(out["probe_error"])
        self.assertEqual(
            API._surface_for(quota_capable=True, configured=True, active=False, quota=out),
            "none",
        )

    def test_antigravity_oauth_none_snapshot_explains_without_fake_error(self):
        modules = self._fake_account_usage(lambda provider, on_error=None: None)
        with mock.patch.dict(sys.modules, modules):
            out = API._PROBES["antigravity-oauth"]()
        self.assertFalse(out["available"])
        self.assertFalse(out["probe_error"])
        self.assertIn("Antigravity OAuth", out["unavailable_reason"])

    def test_dynamic_plugin_usage_hook_is_discovered_and_probed_in_payload(self):
        from datetime import datetime, timezone

        class FakeBaseProfile:
            def fetch_account_usage(self, *, base_url=None, api_key=None):
                return None

        class HookedPluginProfile(FakeBaseProfile):
            name = "acme-oauth"
            display_name = "Acme (OAuth)"

            def fetch_account_usage(self, *, base_url=None, api_key=None):
                return None

        class PlainPluginProfile(FakeBaseProfile):
            name = "plain-api"
            display_name = "Plain API"

        providers_mod = types.ModuleType("providers")
        providers_mod.list_providers = lambda: [HookedPluginProfile(), PlainPluginProfile()]
        providers_base = types.ModuleType("providers.base")
        providers_base.ProviderProfile = FakeBaseProfile

        win = types.SimpleNamespace(
            label="Daily", used_percent=10.0, reset_at=None, detail=None,
        )
        snap = types.SimpleNamespace(
            available=True, source="plugin:acme-oauth", title="Acme limits", plan="Pro",
            windows=(win,), details=(), unavailable_reason=None,
            fetched_at=datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc),
        )
        modules = {
            **self._fake_account_usage(lambda provider, on_error=None: snap if provider == "acme-oauth" else None),
            "providers": providers_mod,
            "providers.base": providers_base,
        }
        with mock.patch.dict(sys.modules, modules), \
             mock.patch.object(API, "_active_providers", return_value=({"acme-oauth", "plain-api"}, {})), \
             mock.patch.object(API, "_configured_providers", return_value={"acme-oauth", "plain-api"}), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()):
            payload = API._build_payload(None, "default")

        rows = {p["id"]: p for p in payload["providers"]}
        self.assertTrue(rows["acme-oauth"]["quota_capable"])
        self.assertEqual(rows["acme-oauth"]["surface"], "quota")
        self.assertEqual(rows["acme-oauth"]["quota"]["windows"][0]["remaining_percent"], 90.0)
        self.assertFalse(rows["plain-api"]["quota_capable"])
        self.assertEqual(rows["plain-api"]["surface"], "none")


class ConfiguredProviderDiscovery(unittest.TestCase):
    """``_configured_providers`` normalizes local IDs and discovers user-installed plugins."""

    def _run_configured(
        self,
        *,
        profiles=(),
        sources=None,
        pools=None,
        auth_states=None,
        secrets=None,
        config_data=None,
    ):
        from tempfile import TemporaryDirectory

        sources = sources or {}
        pools = pools or {}
        auth_states = auth_states or {}
        secrets = secrets or {}

        class FakeBaseProfile:
            def fetch_account_usage(self, *, base_url=None, api_key=None):
                return None

        providers_mod = types.ModuleType("providers")
        providers_mod.list_providers = lambda: list(profiles)
        providers_mod.provider_source = lambda name: sources.get(name)
        providers_base = types.ModuleType("providers.base")
        providers_base.ProviderProfile = FakeBaseProfile

        auth_mod = types.ModuleType("hermes_cli.auth")
        auth_mod.get_provider_auth_state = lambda provider: auth_states.get(provider)
        hermes_cli_pkg = types.ModuleType("hermes_cli")
        hermes_cli_pkg.__path__ = []
        hermes_cli_pkg.auth = auth_mod

        agent_pkg = types.ModuleType("agent")
        agent_pkg.__path__ = []
        pool_mod = types.ModuleType("agent.credential_pool")
        pool_mod.read_credential_pool = lambda provider: pools.get(provider, [])
        secret_mod = types.ModuleType("agent.secret_scope")
        secret_mod.get_secret = lambda name: secrets.get(name)

        yaml_mod = types.ModuleType("hermes_yaml")
        yaml_mod.safe_load = lambda _text: dict(config_data or {})

        modules = {
            "providers": providers_mod,
            "providers.base": providers_base,
            "hermes_cli": hermes_cli_pkg,
            "hermes_cli.auth": auth_mod,
            "agent": agent_pkg,
            "agent.credential_pool": pool_mod,
            "agent.secret_scope": secret_mod,
            "hermes_yaml": yaml_mod,
        }

        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            if config_data is not None:
                (home / "config.yaml").write_text("# stub config\n", encoding="utf-8")
            with mock.patch.dict(sys.modules, modules), \
                 mock.patch.object(API, "_hermes_home", return_value=home), \
                 mock.patch.object(API, "_antigravity_is_configured", return_value=False):
                return API._configured_providers()

    def test_mistral_vibe_pool_entry_normalizes_to_canonical_mistral(self):
        vibe = types.SimpleNamespace(
            name="mistral-vibe", display_name="Mistral Vibe",
            auth_type="api_key", env_vars=("MISTRAL_VIBE_API_KEY",),
        )
        configured = self._run_configured(
            profiles=[vibe],
            sources={"mistral-vibe": "user"},
            pools={"mistral-vibe": [{"access_token": "sk-pkce"}]},
        )
        self.assertIn("mistral", configured)
        self.assertNotIn("mistral-vibe", configured)

    def test_commandcode_oauth_env_var_configures_provider(self):
        cc = types.SimpleNamespace(
            name="commandcode-oauth", display_name="CommandCode (OAuth)",
            auth_type="oauth_external", env_vars=("COMMANDCODE_CLI_TOKEN",),
        )
        configured = self._run_configured(
            profiles=[cc],
            sources={"commandcode-oauth": "bundled"},
            secrets={"COMMANDCODE_CLI_TOKEN": "cc-tok"},
        )
        self.assertIn("commandcode-oauth", configured)

    def test_profile_env_vars_configure_non_hinted_plugin_and_skip_url_vars(self):
        local = types.SimpleNamespace(
            name="evren", display_name="Evren LLM",
            auth_type="api_key", env_vars=("EVREN_API_KEY", "EVREN_BASE_URL"),
        )
        url_only = self._run_configured(
            profiles=[local],
            sources={"evren": "user"},
            secrets={"EVREN_BASE_URL": "https://example.invalid/v1"},
        )
        self.assertNotIn("evren", url_only)

        with_key = self._run_configured(
            profiles=[local],
            sources={"evren": "user"},
            secrets={"EVREN_API_KEY": "sk-evren"},
        )
        self.assertIn("evren", with_key)

    def test_user_installed_local_plugins_are_discovered_without_polluting_unrelated_oauth(self):
        agy_oauth = types.SimpleNamespace(
            name="antigravity-oauth", display_name="Google Antigravity (OAuth)",
            auth_type="external_process", env_vars=(),
        )
        cc_oauth = types.SimpleNamespace(
            name="commandcode-oauth", display_name="CommandCode (OAuth)",
            auth_type="oauth_external", env_vars=("COMMANDCODE_CLI_TOKEN",),
        )
        mistral_acp = types.SimpleNamespace(
            name="mistral-acp", display_name="Mistral Vibe (ACP)",
            auth_type="external_process", env_vars=(),
        )
        unrelated_oauth = types.SimpleNamespace(
            name="google-ai-ultra", display_name="Google AI Ultra",
            auth_type="oauth_external", env_vars=(),
        )
        agy_acp = types.SimpleNamespace(
            name="antigravity-acp", display_name="Antigravity ACP",
            auth_type="external_process", env_vars=(),
        )
        configured = self._run_configured(
            profiles=[agy_oauth, cc_oauth, mistral_acp, unrelated_oauth, agy_acp],
            sources={
                "antigravity-oauth": "user",
                "commandcode-oauth": "user",
                "mistral-acp": "user",
                "google-ai-ultra": "user",
                "antigravity-acp": "user",
            },
        )
        self.assertIn("antigravity-oauth", configured)
        self.assertIn("commandcode-oauth", configured)
        self.assertIn("vibe-cli", configured)
        self.assertNotIn("mistral-acp", configured)
        # Unconfigured unrelated oauth_external plugin and disabled antigravity-acp must stay out.
        self.assertNotIn("google-ai-ultra", configured)
        self.assertNotIn("antigravity-acp", configured)

    def test_config_yaml_selected_local_providers_are_normalized_and_discovered(self):
        configured = self._run_configured(
            config_data={
                "model": {"provider": "antigravity-oauth"},
                "fallback_providers": [
                    {"provider": "mistral-acp"},
                    {"provider": "auto"},
                    {"provider": "antigravity-acp"},
                ],
                "moa": {
                    "enabled": False,
                    "aggregator": {"provider": "openrouter"},
                    "reference_models": [
                        {"provider": "openrouter", "enabled": False},
                    ],
                },
            },
        )
        self.assertIn("antigravity-oauth", configured)
        self.assertIn("vibe-cli", configured)
        self.assertNotIn("mistral-acp", configured)
        self.assertNotIn("auto", configured)
        self.assertNotIn("antigravity-acp", configured)
        self.assertNotIn("openrouter", configured)


if __name__ == "__main__":
    unittest.main(verbosity=2)
