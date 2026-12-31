# SPEC — Quota Deck v1.1 (correctness & clarity)

> **Status after `1.2.0`:** S1–S6 all shipped in `1.1.0`. `1.2.0` retired the status-bar chip and
> the per-card **pin** that fed it, and made **All profiles** the default view (see `CHANGELOG.md`).
> Everything else below — the worst-window hero above all — still describes the shipped behaviour.

The normative contract for v1.1. An implementation must match it exactly; the tests measure it.
No new dependencies, no `npm install`, no token counting / cost estimates, never fabricate a bar.

## Why

`/api/plugins/quota-deck/usage?profile=default` returns `antigravity-acp` with **four** windows
(`Gemini · 5h`, `Gemini · Weekly`, `Claude & GPT · 5h`, `Claude & GPT · Weekly`). The card hero and
the status-bar chip read `windows[0]`, so a drained Claude pool still paints 100% green while
`Gemini · 5h` happens to be full. Separately, any provider whose probe fails (or that returns no
numeric window) is silently dropped into the grey `No live quota` list: an expired Codex OAuth or a
mistral 401 disappears from the grid instead of shouting, and providers that report a real balance
string (`deepseek`, `nous`) are mislabelled as having no live quota.

## Scope

### S1 — Hero and chip use the worst window

- One helper resolves the provider's binding window: the window with the **lowest**
  `remaining_percent` (ties → the earlier window in payload order).
- The card hero percentage, its label suffix, and the status-bar chip value come from that helper.
  With a single window nothing changes.
- Aggregation stays "worst window": never sum or average windows, never average across providers.

**Acceptance:** new JS test with windows `[30.36, 28.82, 100, 91]` → hero `28.82%` and label suffix
`Gemini · Weekly`; single-window provider unchanged; chip test asserts the same value.

### S2 — Three surfaces, no silent drops

Every provider lands in exactly one surface:

1. **Quota cards** — at least one numeric window. Unchanged visuals; hero per S1.
2. **Attention cards** — quota-capable and configured, but the probe failed (auth, HTTP status,
   timeout) or it produced zero windows because of an error. These stay **inside the grid**, above
   the no-quota list, visually distinct (amber/red accent via theme variables), carrying the reason
   class only (e.g. `HTTP 401`, `TimeoutError`) — never exception text or stderr.
3. **Balance strip** — no windows but a real balance/credit string (`deepseek`, `nous`, PAYG
   style providers). Compact row, real numbers, **no % bar**.
4. **No quota API** — unchanged collapsible bottom list (`custom`, `gemini` API key, `evren` …).

`N tracked` counts surfaces 1 + 2 (a provider that is failing must not shrink the tracked count
silently), and a failing provider is never rendered under `No live quota`.

**Acceptance:** JS tests for (b) an erroring provider stays counted and renders in the attention
section, never in `No live quota`; (c) `deepseek` renders in the balance strip without a bar;
(d) `custom`/`gemini` still collapse into the no-quota list.

### S3 — Backend marks the surface

- Each provider object in `/usage` gains `surface`: one of `quota`, `attention`, `balance`, `none`,
  computed server-side from the probe result.
- Backward compatible: when `surface` is missing (older backend), the UI falls back to today's
  derivation so a stale gateway keeps rendering.

**Acceptance:** Python tests assert `surface` for: 4-window antigravity → `quota`; probe raising a
`401`-class error → `attention`; `deepseek` balance payload → `balance`; `gemini` API key with no
quota API → `none`. JS test asserts the fallback path when `surface` is absent.

### S4 — Mistral plan cache (latency + rate limit)

- `plan_name` (from `/billing/subscription`) is cached in memory per profile+provider for 30 min;
  the per-profile singleflight stays intact.
- Row isolation is untouched: `vibe_budget` and `api_budget` never fall back to each other.

**Acceptance:** two sequential `/usage` calls with a counting fake transport → exactly one
`/billing/subscription` per budget row per 30 min, and the existing budget tests stay green.

### S7 — Mistral: both budget rows, never one (Issue #2)

- `/billing/budget` returns `vibe_budget` and `api_budget` in **one** response for one account.
  A provider transport id (`mistral-acp`, `mistral-vibe`) states which row a plugin is *attributed*
  to, not which row Mistral bills — its classifier owns that, and both community plugins disclaim
  the guarantee. So a single-row mapping hides real spend either way, and flipping it only moves
  the blind spot to the other install.
- Rule: when a Mistral credential resolves, **both** surfaces (`mistral`, `vibe-cli`) are probed
  and drawn. When none resolves, neither is added (no phantom card), and a row already in play
  keeps its explicit "no credential" reason instead of disappearing.
- Row isolation is unchanged: each card reads only its own row and a missing row leaves only that
  card empty.

**Acceptance:** `tests/test_mistral_surfaces.py` → an `mistral-acp`-only profile and a
`mistral-vibe`-only profile both get two quota cards with their own percentages; a credential on
either side reads both rows; no credential adds no row. Every older surface/budget test stays green
without weakening an assertion.

### S5 — Backend coverage for the real gaps

- Add tests for the `403` profile gate (`_resolve_profile`), the `state.db` recent-activity read,
  and at least one provider probe that currently has none (non-mistral, non-antigravity).

**Acceptance:** `python3 -m unittest discover -s tests -v` passes and the test count strictly
grows; tests run with no runtime dependencies and no live accounts.

### S6 — Catalog rule 9 cleanup

- Drop private core imports that have public equivalents (`_PROVIDER_LABELS` → the existing
  `_FALLBACK_LABELS` path); move the unavoidable ones into one adapter block with a comment naming
  the public seam we would need.

**Acceptance:** `hermes plugins validate .` still ends `Validation passed.` and the
`private core imports` warning list is strictly shorter.

## Release hygiene

- Version `1.1.0` in `plugin.yaml` **and** `dashboard/manifest.json`.
- `CHANGELOG.md` `## [1.1.0]` entry with the real test counts.
- README/AGENTS claims match the code: test counts, surfaces, surface field.

## Verify — all must pass before review

```
node --check desktop/plugin.js
node --experimental-vm-modules --test desktop/plugin.test.mjs
python3 -m py_compile dashboard/plugin_api.py __init__.py
python3 -m unittest discover -s tests -v
python3 -m json.tool dashboard/manifest.json > /dev/null
hermes plugins validate .
```

## Non-goals

- No new dependencies, no build step, no `npm install`.
- No credential handling changes, no telemetry, no daemons, no self-update.
- Do not touch `catalog/`, the `v1.0.0` tag, or push anything to `origin`.
