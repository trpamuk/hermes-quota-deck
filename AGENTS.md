# Quota Deck — agent notes

## Project purpose

Quota Deck is a Hermes plugin (derived from `OrioQuezac/hermes-quota-watch` and
`lvabarajithan/hermes-ai-usage-tracker`, MIT) that shows live subscription-quota windows for every
AI provider Hermes can route to: a page that opens on an **All profiles** view, and a per-profile
picker. Quota windows only — no token counting, no cost estimates. Credentials are resolved in-process
and never serialized.

## Layout

- `plugin.yaml` + `__init__.py` — agent half; `register(ctx)` is a no-op so `plugins.enabled`
  can gate the package.
- `dashboard/manifest.json` + `dashboard/plugin_api.py` — FastAPI backend mounted at
  `/api/plugins/quota-deck/{usage,profiles,health}`; all provider probes and per-profile
  singleflight live here.
- `desktop/plugin.js` — desktop half (page, sidebar entry), plain ESM loaded uncompiled:
  `jsx()` calls, imports only from `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`.
  Hermes copies it to `desktop-plugins/<id>/`.
- `desktop/plugin.test.mjs` — node rendering & cache-isolation tests against SDK/React stubs.
- `tests/` — Python unit tests, eight files (`test_mistral_budgets.py`, `test_antigravity_acp.py`,
  `test_surfaces.py`, `test_plan_cache.py`, `test_backend_gaps.py`, `test_provider_compat.py`,
  `test_mistral_surfaces.py`, `test_version_sync.py`; 99 tests), stubbing `fastapi`/`httpx` so they
  run without runtime deps or live accounts. `tests/fixtures/preview_usage.json` is a synthetic
  wire-shaped `/usage` payload for the page renderer — never put a real probe payload there (it is
  public and pinned).
- `SPEC.md` — the v1.1 contract (surfaces, worst-window hero, plan cache); amend it before changing
  what the page promises.
- `catalog/` — Hermes plugin-catalog submission template (`quota-deck.yaml`, `PR-body.md`).
- `scripts/` — `check_version_sync.py` (version gate), `changelog_section.py` (release notes),
  `render_page_preview.py` (renders `desktop/plugin.js` to HTML for the README/catalog images).
- `docs/releasing.md` — bump → tag → Release → catalog pin, and the image regeneration steps.
- `docs/assets/` — `cover.png` / `page-default.png` referenced by the README and pinned by the
  catalog entry's `sha`; regenerate with `scripts/render_page_preview.py`, never redraw by hand.
- `.github/workflows/ci.yml` — CI checks. `release.yml` publishes the GitHub Release on a `v*`
  tag push and refuses a tag that disagrees with the tree.

## Conventions

- The plugin id `quota-deck` is identical in `plugin.yaml`, `dashboard/manifest.json`,
  `_PLUGIN_ID` in `dashboard/plugin_api.py`, and `ID` in `desktop/plugin.js`; backend route prefix
  and TanStack `queryKey[0]` derive from it (required for side-by-side coexistence with other
  quota plugins on the shared desktop `QueryClient`).
- Bump the version in `plugin.yaml`, `dashboard/manifest.json` and `CHANGELOG.md` in one commit —
  `scripts/check_version_sync.py` fails CI (and the release workflow) when they disagree.
- Keep all MIT copyright lines in `LICENSE` (`Abarajithan`, `OrioQuezac`, `Taha Pamuk`).
- Never fabricate a bar: a provider without a quota API gets an explicit reason.
- Probe errors go on the wire as `_describe_error(exc)` only (class name, HTTP status), never
  exception text or subprocess stderr.
- Probes run through `_run_in_home`, which binds the profile's secret scope (needed on
  multiplexing gateways); worker threads outside `_run_in_home` must copy the context.
- Subprocess probes (Antigravity ACP `agy usage --json`) MUST disable auto-update
  (`AGY_CLI_DISABLE_AUTO_UPDATE=true`), use `shell=False` with a minimal allowlisted env, and bind
  strictly to the profile's own isolated home (never ambient `HOME`).
- Times use the profile's timezone, never a hardcoded one.
- Desktop UI uses theme variables, never hardcoded colors; only use Tailwind classes present in
  `apps/desktop/src`, otherwise inline `style`.
- No new dependencies; tests need no npm install. Do not weaken test assertions.
- Conventional Commits; README claims must match the code; update `CHANGELOG.md` for user-visible
  changes.

## Verify

Static checks and tests (same as CI):

    node --check desktop/plugin.js
    node --experimental-vm-modules --test desktop/plugin.test.mjs
    python3 scripts/check_version_sync.py
    python3 -m py_compile dashboard/plugin_api.py __init__.py
    python3 -m unittest discover -s tests -v
    python3 -m json.tool dashboard/manifest.json > /dev/null
    hermes plugins validate .   # ends with "Validation passed."

End-to-end on a Hermes host:

    hermes plugins remove quota-deck   # only if already installed
    hermes plugins install file://$PWD --enable
    systemctl --user restart hermes-gateway
