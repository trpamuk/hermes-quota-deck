# SPEC — Quota Deck v1.1 (correctness & clarity)

> **Status after `1.2.0`:** S1–S6 all shipped in `1.1.0`. `1.2.0` retired the status-bar chip and
> the per-card **pin** that fed it, and made **All profiles** the default view (see `CHANGELOG.md`).
> Everything else below — the worst-window hero above all — still describes the shipped behaviour.
>
> **v1.5 scope (S8–S10, shipped in `1.5.0`):** the page becomes answerable at a glance — a failing
> provider leads the grid instead of hiding at its end, a **Critical only** filter cuts the page down to
> what is running out, and a **runway** line says whether the window will survive until its reset. S1–S10
> stay normative.
>
> **v1.6 scope (S11, added 2027-01-01, not yet shipped):** the urgency order of S8 becomes a **default**
> instead of a cage — cards can be dragged (and moved with the keyboard) into a saved order that survives
> a restart, with one click back to urgency order.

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

### S8 — Grid order: failure first, then the tightest window

- The one grid (`quota` + `attention`) renders in urgency order, not payload order: **attention cards
  first**, then quota cards by their binding (worst) window's `remaining_percent` **ascending**.
- Ties keep payload order (a stable sort, never an arbitrary shuffle).
- Order is computed over the whole provider list and the Hidden toggle only decides visibility, so
  hiding one card never reorders the rest.
- The balance strip, the `No live quota` list and `N tracked` are untouched.

**Acceptance:** JS test with payload `[healthy 90, depleted 5, attention]` → the grid's `data-surface`
order is `['attention', 'quota', 'quota']` and the heroes read `['5%', '90%']`; a two-provider tie keeps
payload order; hiding the depleted card leaves the remaining cards in the same relative order.

### S9 — Critical only filter

- The header gains a **Critical only** toggle beside Hidden. While it is on the page shows only what is
  in trouble: quota cards whose binding window is inside the orange band (`Math.round(remaining) <= 30`,
  the exact `toneFor` boundary the colours use) plus **every** attention card — a failing provider is
  critical by definition. Balance rows and the `No live quota` list are hidden meanwhile.
- `N tracked` still counts every non-hidden tracked provider (S2: a failing provider never shrinks the
  count); the status line gains a trailing ` · critical only`.
- Nothing critical → an empty state (`Nothing is below 30%.`) with a button that turns the filter off,
  never a blank page.
- The choice is a fourth plugin-scoped UI preference (`critical-only-v1`), written **only** when the
  user toggles it; the default off state writes nothing (the existing "the default view writes no
  preference" assertions stay green).

**Acceptance:** JS tests — with `[90, 5, attention, balance, none]` the toggle leaves the 5% card and
the attention card only (90% card, balance row and no-quota row absent) and the status reads
`N tracked · critical only`; toggling back restores every surface; a first render adds no new storage
key; with nothing critical the empty state renders and its button restores the full page.

### S10 — Runway: will the window survive until its reset?

- **In memory only.** The page already re-reads `/usage` every 120 s while it is open; each successful
  read appends one sample `{t, remaining_percent}` for every provider window to a module-level ring
  (key = provider id + window label + `reset_at`; at most 48 samples per key, nothing older than 6 h;
  a repeated render of the same payload adds nothing — skip when the last sample is under 30 s old).
  No new network call, no persistence, no daemon, no telemetry.
- **Estimate only with evidence.** The rate is the drop between the oldest and newest sample of the
  current window, and the line renders only when all of these hold: at least two samples, a span of
  **≥ 5 min**, a drop of **> 0.5 pp**, a numeric `remaining_percent`, and a `reset_at` in the future.
  Otherwise there is no line at all — never a fabricated forecast.
- **Copy.** Runs dry before the reset: `Runway: out in 3h 20m — before it resets (in 4h)`; otherwise
  `Runway: lasts until reset at this pace`. The tone follows the S1 colour rules of the binding window.
- The hero is unchanged (S1): the runway reads the same binding window and never replaces its number.
- Disclosure stays true: the README privacy section names this in-memory sample ring as the fourth
  thing the plugin keeps.

**Acceptance:** JS tests with a controllable clock — two samples 40 min apart with a 6 pp drop,
`remaining` 28.82 and a reset 4 h out render the `out in … before it resets` copy; two samples 3 min
apart render no runway line; samples whose `reset_at` changed render no line; a window without
`reset_at` renders no line; a single render (one sample) renders no line and no empty placeholder.

### S11 — Cards are yours to arrange (S8 stays the default, not a cage)

Urgency order answers "what is running out", but a user reading the page every day has their own
mental map ("Claude top-left, Codex next to it"). S11 keeps S8 as the **default** and lets the user
replace it per profile.

- **Drag to reorder.** Each quota/attention card in the grid carries a drag handle (a small grip
  button in its header, `aria-label` `Reorder <label>`, `draggable`). Dropping a card on another card
  inserts the dragged card at the target's position; the drop zone is the card, not the whole grid.
  The handle is the only draggable element so text selection, `Details` and the hide button keep
  working untouched.
- **Keyboard reorder, same result.** The handle is focusable and responds to `ArrowLeft`/`ArrowRight`
  (one position per press, clamped at the ends), so the feature is not mouse-only. While a card is
  being dragged or moved, `aria-grabbed`-style feedback is not required, but the handle keeps its
  accessible name so a screen reader can find it.
- **Saved order, per profile.** The order is one plugin-scoped preference, `card-order-v1`, shaped
  `{ "<profile key>": ["<provider id>", …] }`. It is written **only** when the user drags, moves with
  the keyboard, or resets — a first render writes nothing (the existing "default writes no
  preference" assertions stay green). The key is the same profile key the page already uses for
  `/usage` (`usageKey`), so the All-profiles view keeps one order per pane and two panes never share.
- **Missing providers append, never vanish.** Rendering applies the saved order as a prefix and
  appends every provider the saved list does not name, in urgency order. A provider added after the
  user arranged the grid shows up at the end instead of disappearing.
- **One click back.** When a profile has a custom order, its pane header shows the difference and
  offers `Urgency order` (a text button) that drops that profile's entry and returns to S8. The
  button does not render when the order is already urgency order.
- **Filters still only filter.** Hidden and **Critical only** decide visibility; neither reorders, and
  neither rewrites the saved list.
- **No new dependency.** HTML5 drag events and one `storage` key; no library, no gesture code.
- Disclosure stays true: the README privacy list names `card-order-v1` as the fifth plugin-scoped
  preference.

**Acceptance:** JS tests — (a) with no saved order the grid is exactly S8's urgency order and the
render writes no storage key; (b) a drop of the third card onto the first yields that order in the
DOM and in `card-order-v1`; (c) the handle's `ArrowRight` moves one position and persists; (d) a
saved order is honoured on a fresh mount (storage pre-seeded, no interaction needed); (e) a provider
absent from the saved order renders after the saved ones, in urgency order; (f) two profiles keep
independent orders; (g) `Urgency order` clears only that profile's entry and the grid returns to S8;
(h) hiding a card or turning **Critical only** on leaves the saved order untouched.

## Release hygiene

- Version `1.1.0` in `plugin.yaml` **and** `dashboard/manifest.json`.
- `CHANGELOG.md` `## [1.1.0]` entry with the real test counts.
- README/AGENTS claims match the code: test counts, surfaces, surface field.

For **v1.5.0** the same three places carry `1.5.0` in one commit (`scripts/check_version_sync.py`),
the CHANGELOG entry names S8–S10 with the real test counts, and the README documents the new ordering,
the **Critical only** toggle and the runway line — including the fourth plugin-scoped UI preference.

For **v1.6.0** the same three places carry `1.6.0`, the CHANGELOG entry names S11, and the README
documents the drag handle, the keyboard moves, `card-order-v1` (the fifth preference) and the
`Urgency order` reset.
`catalog/quota-deck.yaml` and `catalog/PR-body.md` are re-pinned to the release commit by the manager
after the tag, never by the card.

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
