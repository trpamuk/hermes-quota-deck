# Add quota-deck to the plugin catalog

Adds one file, `plugin-catalog/quota-deck.yaml`, pinned to the `v1.6.0` release commit of
https://github.com/trpamuk/hermes-quota-deck.

> Every claim below describes the **pinned** commit (`0ace5bc`, tag `v1.6.0`) — a PR body is
> published text, so a retarget to a newer tag must update the `sha`, `version`, image URLs **and**
> these counts together (see `docs/releasing.md`).

## What the plugin does

Shows **live subscription-quota windows** for every AI provider Hermes can route to — including
Codex, Claude, Claude Code subscription, Copilot, OpenCode Go/Zen, Z.AI, Kimi, MiniMax, Nous,
OpenRouter, DeepSeek, **Mistral Vibe (CLI / ACP)**, **Mistral API (`mistral` / `mistral-vibe`)**,
**Antigravity ACP**, **Antigravity OAuth**, **CommandCode OAuth**, and any provider plugin
implementing `ProviderProfile.fetch_account_usage` — as a page (sidebar → *Quota Deck*) that
opens on an **All profiles** multi-pane view, with a per-profile picker. Providers with no quota
API get an explicit reason, never a fabricated bar. Quota windows only: no token counting or cost
estimates.

## Disclosure

- Derived from [quota-watch](https://github.com/OrioQuezac/hermes-quota-watch) and
  [ai-usage-tracker](https://github.com/lvabarajithan/hermes-ai-usage-tracker) (MIT; all original
  copyright notices preserved in `LICENSE`).
- Network: read-only calls to each configured provider's quota endpoint (listed in the README),
  using credentials already configured in Hermes.
- Subprocess (`antigravity-acp` fallback only): tries Hermes Core's `fetch_account_usage` hook
  first; when the profile's `launch_config.json` pins the unified `agy` binary directly, executes
  `[cli, "usage", "--json"]` with `shell=False`, a minimal allowlisted environment,
  `AGY_CLI_DISABLE_AUTO_UPDATE=true`, a 10 s timeout, and `HOME`/`GEMINI_HOME` pinned strictly to
  the profile's own `plugin-data/antigravity-acp/isolated-home` (zero subprocesses when disabled or
  unconfigured; never falls back to ambient `HOME`).
- Credentials: resolved in-process through Hermes (`get_secret` / Hermes resolvers), never read
  from `.env` files directly and never sent to the page. Wire errors carry class name / HTTP status
  only — never exception text or stderr.
- Reads outside its own data: each profile's `config.yaml` (enabled plugins, timezone),
  `plugins/antigravity-acp-provider/launch_config.json` (when enabled), and read-only `state.db`
  (recently active providers).
- Stores: an in-memory 60 s cache with per-profile singleflight coalescing, an in-memory 6 h ring
  of quota samples powering the runway line (never persisted, never sent anywhere), and five
  plugin-scoped UI preferences (`hidden-providers-v1`, `selected-profile-v1`, `view-mode-v1`,
  `critical-only-v1`, `card-order-v1`) — only the ones you actually change are written.
- Coexistence: uses its own plugin id (`quota-deck`), route (`/quota-deck`), and `queryKey[0]`
  (`'quota-deck'`) so it can be installed alongside `quota-watch` without QueryClient cache
  collisions.
- No telemetry, background daemons, or self-updates.

## Why a separate listing (rule 16)

`quota-watch` (`OrioQuezac/hermes-quota-watch`) has had no maintainer response to PRs (including
PR #6) and no commits since 2026-12-18. **Re-measure the day count when the PR is actually opened**
— rule 16 wants 30+, and on 2026-12-31 it was 13. **Quota Deck** builds on that base with
substantial new capabilities and tests:

- **All profiles** multi-pane view on one page (never summing/averaging across profiles, per-pane
  fault isolation, and the default view: the page opens on it);
- **Mistral Vibe (CLI) + Mistral API** separated monthly budget probes (`vibe_budget` vs
  `api_budget`, never cross-falling back to payload-level `merged`, clamping bars at 100% while
  still reporting real overage percentages);
- **Antigravity ACP** live 5h + weekly windows for Gemini and Claude & GPT model pools (Core hook
  first, profile-isolated `agy usage --json` fallback with auto-update disabled);
- **Per-profile singleflight** coalescing in the backend so concurrent refreshes never spawn
  duplicate CLI/HTTP probes;
- **Urgency order** (a failing provider leads the grid, then the tightest window), a **Critical only**
  filter at the same 30% boundary the colours use, and a **runway** line computed only from the
  reads the page already makes — never a fabricated forecast;
- **Drag-or-keyboard card order**, saved per profile (`card-order-v1`) with one click back to
  urgency order; unnamed providers append instead of disappearing;
- **Side-by-side cache isolation** (`queryKey: [ID, ...]`) verified by unit tests;
- Automated CI covering 44 Node rendering/isolation tests + 99 Python backend unit tests (surfaces,
  plan cache, the 403 profile gate, the state.db activity read, Copilot token fallback, local
  provider normalization, placeholder guard, dynamic plugin usage hooks, and both Mistral budget
  rows drawn for either community plugin).

## Checklist

- [x] Owner-submitted (`trpamuk` owns the repository)
- [x] Public repository, released (tag `v1.6.0`), full 40-hex SHA pinned
- [x] Capabilities: none (no tools, hooks or middleware), `requires_env: []`
- [x] `hermes plugins validate` passes
- [x] `python3 scripts/validate_plugin_catalog.py plugin-catalog/quota-deck.yaml` passes (`OK: 1 file(s) valid`)
- [x] Cover image & screenshots added (`docs/assets/`, pinned to the same 40-hex commit)

## Verify locally

```bash
hermes plugins install https://github.com/trpamuk/hermes-quota-deck --enable
hermes plugins validate ~/.hermes/plugins/quota-deck
```
