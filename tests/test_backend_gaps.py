"""Backend gaps that had no test (SPEC §S5) — fake payloads only, no network, no accounts.

Three things this backend does that nothing covered before:

* ``_resolve_profile`` is the 403 gate: another profile's credentials are never bound
  unless that profile enabled the plugin itself. A regression here leaks credentials
  across profiles, so it is asserted from both sides (refused and allowed).
* ``_active_providers`` reads the profile's ``state.db`` to decide which providers are
  "in play". Its failure modes matter: an absent or locked DB must return an empty
  answer, never raise inside an ``/usage`` request.
* The provider probes other than Mistral and Antigravity: their payload parsing had no
  test at all, so a renamed field would only show up as a silently empty card.

Run:  python3 -m unittest discover -s tests -v
"""

from __future__ import annotations

import importlib.util
import sqlite3
import sys
import time
import types
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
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
        "qw_plugin_api_gaps", REPO / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


API = _load_api()


def _row(name: str, path: str, *, is_default=False, is_server=False, plugin_enabled=True) -> dict:
    return {
        "name": name,
        "path": path,
        "is_default": is_default,
        "is_server": is_server,
        "gateway_running": False,
        "plugin_enabled": plugin_enabled,
    }


class ResolveProfileGate(unittest.TestCase):
    """The 403 gate: never bind another profile's scope without its own opt-in."""

    ROWS = [
        _row("default", "/profiles/default", is_default=True, is_server=True),
        _row("work", "/profiles/work", plugin_enabled=False),
        _row("personal", "/profiles/personal", plugin_enabled=True),
    ]

    def resolve(self, name):
        with mock.patch.object(API, "_profile_rows", return_value=self.ROWS):
            return API._resolve_profile(name)

    def test_a_profile_without_the_plugin_is_refused_with_403(self):
        home, resolved, error, status = self.resolve("work")
        self.assertIsNone(home, "a refused profile must not hand back a home to bind")
        self.assertIsNone(resolved)
        self.assertEqual(status, 403)
        self.assertIn("work", error)
        self.assertIn("not enabled", error)

    def test_an_enabled_profile_resolves_to_its_home(self):
        home, resolved, error, status = self.resolve("personal")
        self.assertEqual(status, 200)
        self.assertIsNone(error)
        self.assertEqual(resolved, "personal")
        self.assertEqual(home, Path("/profiles/personal"))

    def test_an_unknown_profile_is_404_and_names_the_known_ones(self):
        home, resolved, error, status = self.resolve("yok-boyle-bir-profil")
        self.assertIsNone(home)
        self.assertIsNone(resolved)
        self.assertEqual(status, 404)
        self.assertIn("default", error)
        self.assertIn("personal", error)

    def test_an_omitted_profile_resolves_to_the_server_profile(self):
        home, resolved, error, status = self.resolve("")
        self.assertEqual(status, 200)
        self.assertIsNone(error)
        self.assertEqual(resolved, "default")
        self.assertEqual(home, Path("/profiles/default"))

    def test_the_refusal_does_not_depend_on_row_order(self):
        """The gate reads the row's own flag, not "not the server row" or a position."""
        for rows in (self.ROWS, list(reversed(self.ROWS))):
            with mock.patch.object(API, "_profile_rows", return_value=rows):
                self.assertEqual(API._resolve_profile("work")[3], 403)
                self.assertEqual(API._resolve_profile("personal")[3], 200)


class ActiveProviderRead(unittest.TestCase):
    """``state.db`` recent-activity read: names and last-seen only, never token math."""

    def setUp(self):
        self._tmp = TemporaryDirectory()
        self.home = Path(self._tmp.name)
        self._real_home = API._hermes_home
        API._hermes_home = lambda: self.home

    def tearDown(self):
        API._hermes_home = self._real_home
        self._tmp.cleanup()

    def make_db(self, rows) -> None:
        conn = sqlite3.connect(self.home / "state.db")
        try:
            conn.execute(
                "CREATE TABLE session_model_usage ("
                " billing_provider TEXT, last_seen REAL)"
            )
            conn.executemany("INSERT INTO session_model_usage VALUES (?, ?)", rows)
            conn.commit()
        finally:
            conn.close()

    def test_reads_providers_inside_the_window_with_their_last_seen(self):
        now = time.time()
        self.make_db([
            ("openai-codex", now - 60),
            ("openai-codex", now - 30),   # the newer stamp wins
            ("deepseek", now - 3600),
            ("gemini", now - 90 * 86400),  # outside the 30-day window
        ])
        active, last_seen = API._active_providers()
        self.assertEqual(active, {"openai-codex", "deepseek"})
        self.assertAlmostEqual(last_seen["openai-codex"], now - 30, delta=5)
        self.assertAlmostEqual(last_seen["deepseek"], now - 3600, delta=5)

    def test_provider_aliases_are_normalized_once(self):
        now = time.time()
        self.make_db([("glm", now - 10), ("moonshot", now - 20), ("custom:my-endpoint", now - 30)])
        active, _ = API._active_providers()
        self.assertIn("zai", active)
        self.assertIn("kimi-coding", active)
        self.assertIn("custom", active)

    def test_unattributed_rows_are_dropped(self):
        self.make_db([("", time.time() - 5), ("   ", time.time() - 5)])
        self.assertEqual(API._active_providers(), (set(), {}))

    def test_a_missing_db_is_an_empty_answer_not_an_error(self):
        self.assertEqual(API._active_providers(), (set(), {}))

    def test_an_unreadable_db_is_an_empty_answer(self):
        (self.home / "state.db").write_bytes(b"not a sqlite database at all")
        self.assertEqual(API._active_providers(), (set(), {}))

    def test_a_missing_table_is_an_empty_answer(self):
        conn = sqlite3.connect(self.home / "state.db")
        try:
            conn.execute("CREATE TABLE something_else (x INTEGER)")
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(API._active_providers(), (set(), {}))

    def test_the_window_is_a_parameter(self):
        now = time.time()
        self.make_db([("deepseek", now - 40 * 86400)])
        self.assertEqual(API._active_providers(), (set(), {}))
        self.assertEqual(API._active_providers(days=60)[0], {"deepseek"})


class ZaiProbe(unittest.TestCase):
    """``_probe_zai`` — a quota-capable probe that had no test before (SPEC §S5)."""

    LIMITS = {
        "limits": [
            {"type": "TOKENS_LIMIT", "percentage": 12.5, "remaining": 875},
            {"type": "TIME_LIMIT", "percentage": 40.0},
            {"type": "MODEL_LIMIT", "unit": 6, "total": 100, "currentValue": 25},
        ]
    }

    def probe(self, payload=None, *, key="FAKE-KEY", error=None):
        with mock.patch.object(API, "_runtime_key", return_value=key), \
             mock.patch.object(API, "_get_json",
                               side_effect=error if error else (lambda url, headers: payload)):
            return API._probe_zai()

    def test_a_missing_key_is_not_an_error(self):
        out = self.probe(key=None)
        self.assertFalse(out["available"])
        self.assertFalse(out["probe_error"], "no key is a normal state, not a failure")
        self.assertIn("GLM_API_KEY", out["unavailable_reason"])

    def test_windows_are_labelled_and_ordered_as_the_plan_shows_them(self):
        out = self.probe(self.LIMITS)
        self.assertTrue(out["available"])
        self.assertEqual(out["source"], "zai_quota")
        self.assertEqual([w["label"] for w in out["windows"]],
                         ["Session (5h)", "Tool quota", "Weekly"])
        # The window with no percentage is derived from currentValue/total.
        self.assertAlmostEqual(out["windows"][2]["used_percent"], 25.0)
        self.assertEqual(out["windows"][0]["detail"], "875 left")
        self.assertAlmostEqual(out["windows"][0]["remaining_percent"], 87.5)

    def test_a_rejected_key_is_an_attention_error(self):
        out = self.probe(error=API._ProbeAuthError("HTTP 401 — credential rejected or expired"))
        self.assertFalse(out["available"])
        self.assertTrue(out["probe_error"])
        self.assertIn("401", out["unavailable_reason"])
        self.assertNotIn("Traceback", out["unavailable_reason"])

    def test_an_unsupported_account_is_not_an_error(self):
        out = self.probe(error=API._ProbeUnsupported("endpoint not offered for this account tier"))
        self.assertFalse(out["available"])
        self.assertFalse(out["probe_error"], "a tier without the endpoint has no quota API")

    def test_an_unparseable_payload_is_an_attention_error(self):
        out = self.probe({"limits": [{"type": "TOKENS_LIMIT"}]})
        self.assertFalse(out["available"])
        self.assertTrue(out["probe_error"])
        self.assertIn("no parseable", out["unavailable_reason"])

    def test_a_transport_error_never_leaks_its_text(self):
        out = self.probe(error=RuntimeError("token=sk-live-should-not-leak"))
        self.assertFalse(out["available"])
        self.assertTrue(out["probe_error"])
        self.assertNotIn("sk-live", out["unavailable_reason"])
        self.assertIn("RuntimeError", out["unavailable_reason"])


class DeepseekProbe(unittest.TestCase):
    """``_probe_deepseek`` — balance-only provider (the ``balance`` surface)."""

    def probe(self, payload=None, *, key="FAKE-KEY", error=None):
        with mock.patch.object(API, "_runtime_key", return_value=key), \
             mock.patch.object(API, "_get_json",
                               side_effect=error if error else (lambda url, headers: payload)):
            return API._probe_deepseek()

    def test_balance_rows_become_details_and_no_windows(self):
        out = self.probe({"balance_infos": [{"currency": "USD", "total_balance": "42.50"}]})
        self.assertTrue(out["available"])
        self.assertEqual(out["windows"], [], "a balance is not a percentage window")
        self.assertEqual(out["details"], ["USD 42.50 balance"])

    def test_a_payload_without_balance_rows_is_an_attention_error(self):
        out = self.probe({"balance_infos": []})
        self.assertFalse(out["available"])
        self.assertTrue(out["probe_error"])

    def test_a_missing_key_is_not_an_error(self):
        out = self.probe(key=None)
        self.assertFalse(out["probe_error"])
        self.assertIn("DEEPSEEK_API_KEY", out["unavailable_reason"])


class ProviderLabelCoverage(unittest.TestCase):
    """Every provider id the backend can see keeps a real label *and* a real reason.

    The regression this pins: reading labels from ``providers.list_providers()`` alone
    dropped the catalog ids the registry has no profile for (``moa``, ``openai-api``,
    ``tencent-tokenplan``, ``xai-oauth``). ``_configured_providers()`` walks that map, so
    a provider with credentials but no activity in the window disappeared from the page
    entirely, and the ones that survived were reported as "not in the Hermes catalog"
    with a title-cased label. All four ids are reachable: ``_normalize_provider`` turns
    ``openai`` into ``openai-api``, and the rest appear in ``state.db`` as-is.
    """

    # Ids the registry path cannot label, with the title the catalog gives them.
    # Two groups: (a) catalog ids with no profile in ``providers.list_providers()``,
    # (b) registry ids whose ``display_name`` is empty there. Both must be seeded,
    # otherwise (a) falls out of the map entirely and (b) renders as a raw slug.
    # ``ollama-cloud`` is here even though "Ollama Cloud" happens to equal its
    # title-cased slug *by coincidence* — the point is the title, not the casing.
    EXPECTED_TITLES = {
        "moa": "Mixture of Agents",
        "openai-api": "OpenAI API",
        "tencent-tokenplan": "Tencent TokenPlan",
        "xai-oauth": "xAI Grok OAuth (SuperGrok / Premium+)",
        "ai-gateway": "Vercel AI Gateway",
        "alibaba": "Qwen Cloud",
        "arcee": "Arcee AI",
        "bedrock": "AWS Bedrock",
        "kilocode": "Kilo Code",
        "kimi-coding-cn": "Kimi / Moonshot (China)",
        "minimax-cn": "MiniMax (China)",
        "ollama-cloud": "Ollama Cloud",
        "qwen-oauth": "Qwen OAuth (Portal)",
        "stepfun": "StepFun Step Plan",
        "vertex": "Google Vertex AI",
        "xiaomi": "Xiaomi MiMo",
    }
    CATALOG_ONLY = ("moa", "openai-api", "tencent-tokenplan", "xai-oauth")
    BLANK_DISPLAY_NAME = (
        "ai-gateway", "alibaba", "arcee", "bedrock", "kilocode", "kimi-coding-cn",
        "minimax-cn", "ollama-cloud", "qwen-oauth", "stepfun", "vertex", "xiaomi",
    )
    RAW_INPUTS = (
        "openai", "gemini-code-assist", "glm", "moonshot", "custom:local",
        "anthropic", "openai-codex", "copilot", "gemini", "zai", "minimax",
        "kimi-coding", "deepseek", "xai", "opencode-zen", "opencode-go",
        "lmstudio", "nous", "openrouter", "vibe-cli", "mistral", "antigravity-acp",
        "mistral-acp", "mistral-vibe", "antigravity-oauth", "commandcode-oauth",
        "claude-subscription-directsdk-experimental",
    )

    def build(self, *, configured, active=()):
        with mock.patch.object(API, "_active_providers", return_value=(set(active), {})), \
             mock.patch.object(API, "_configured_providers", return_value=set(configured)), \
             mock.patch.object(API, "_mistral_surfaces", return_value=set()), \
             mock.patch.object(API, "_profile_rows", return_value=[]), \
             mock.patch.object(API, "_timezone_name", return_value="UTC"), \
             mock.patch.object(API, "_run_in_home", side_effect=lambda home, fn: fn()):
            payload = API._build_payload(None, "default")
        return {provider["id"]: provider for provider in payload["providers"]}

    def test_catalog_only_ids_keep_their_readable_label(self):
        labels = API._provider_labels()
        for pid in self.CATALOG_ONLY:
            self.assertIn(pid, labels, f"{pid} fell out of the label map")
            self.assertNotEqual(
                labels[pid], pid.replace("-", " ").title(),
                f"{pid} lost its catalog label and fell back to title-case",
            )

    def test_blank_registry_display_names_keep_their_catalog_title(self):
        """``providers.list_providers()`` ships an empty ``display_name`` for 12 ids.

        The registry path alone leaves nothing for them, so the seed must carry the
        catalog title. The assertion is the *title*, not the casing: ``Ollama Cloud``
        legitimately equals its title-cased slug, ``AWS Bedrock`` does not.
        """
        labels = API._provider_labels()
        for pid in self.BLANK_DISPLAY_NAME:
            self.assertIn(pid, labels, f"{pid} fell out of the label map")
            self.assertEqual(labels[pid], self.EXPECTED_TITLES[pid],
                             f"{pid} lost its catalog title")

    def test_every_seeded_id_keeps_its_catalog_title(self):
        """Whole-group guard: nothing the registry cannot label degrades to a slug."""
        labels = API._provider_labels()
        for pid, title in self.EXPECTED_TITLES.items():
            self.assertIn(pid, labels, f"{pid} fell out of the label map")
            self.assertEqual(labels[pid], title, f"{pid} label drifted from the catalog")

    def test_every_reachable_normalized_id_has_a_label(self):
        labels = API._provider_labels()
        reachable = {API._normalize_provider(raw) for raw in self.RAW_INPUTS}
        reachable |= set(API._FALLBACK_LABELS)
        reachable.discard("unattributed")
        missing = sorted(pid for pid in reachable if pid not in labels)
        self.assertEqual(missing, [], f"ids with no label: {missing}")

    def test_a_configured_catalog_only_provider_stays_on_the_page(self):
        """Credentials without recent activity still get a row — and the right reason."""
        rows = self.build(configured={"openai-api", "xai-oauth"})
        for pid, label in (("openai-api", "OpenAI API"),
                           ("xai-oauth", "xAI Grok OAuth (SuperGrok / Premium+)")):
            self.assertIn(pid, rows, f"{pid} was silently dropped from the page")
            self.assertEqual(rows[pid]["label"], label)
            self.assertEqual(
                rows[pid]["quota"]["unavailable_reason"],
                "No public subscription-quota API for this provider.",
            )

    def test_the_catalog_reason_is_reserved_for_unknown_ids(self):
        """Only an id nobody knows about may claim it is missing from the catalog."""
        rows = self.build(configured={"openai-api"}, active=("openai-api",))
        self.assertEqual(rows["openai-api"]["quota"]["unavailable_reason"],
                         "No public subscription-quota API for this provider.")


class CopilotTokenFallback(unittest.TestCase):
    """Hermes v1.1.1 deleted ``hermes_cli.copilot_auth`` (Copilot became a plugin)."""

    def _fake_agent(self, secret):
        agent_pkg = types.ModuleType("agent")
        agent_pkg.__path__ = []
        scope = types.ModuleType("agent.secret_scope")
        scope.get_secret = lambda name: secret.get(name)
        return {"agent": agent_pkg, "agent.secret_scope": scope}

    def test_the_removed_core_module_falls_back_to_the_profile_secret(self):
        modules = self._fake_agent({"COPILOT_GITHUB_TOKEN": "tok-from-profile"})
        modules["hermes_cli.copilot_auth"] = None  # a None entry makes the import raise ImportError
        with mock.patch.dict(sys.modules, modules):
            token, source = API._copilot_token()
        self.assertEqual(token, "tok-from-profile")
        self.assertEqual(source, "secret:COPILOT_GITHUB_TOKEN")

    def test_gh_token_is_the_second_fallback(self):
        modules = self._fake_agent({"GH_TOKEN": "tok-gh"})
        modules["hermes_cli.copilot_auth"] = None
        with mock.patch.dict(sys.modules, modules):
            token, source = API._copilot_token()
        self.assertEqual((token, source), ("tok-gh", "secret:GH_TOKEN"))

    def test_no_core_module_and_no_secret_is_a_reason_not_a_crash(self):
        modules = self._fake_agent({})
        modules["hermes_cli.copilot_auth"] = None
        with mock.patch.dict(sys.modules, modules):
            with self.assertRaises(RuntimeError):
                API._copilot_token()
        # ...and the probe turns that into a reason instead of an exception on the wire.
        modules = self._fake_agent({})
        modules["hermes_cli.copilot_auth"] = None
        with mock.patch.dict(sys.modules, modules):
            out = API._probe_copilot()
        self.assertFalse(out["available"])
        self.assertTrue(out["probe_error"])
        self.assertIn("RuntimeError", out["unavailable_reason"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
