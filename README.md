# Quota Deck

*Live multi-profile subscription-quota deck for every AI provider Hermes can route to.*

![Quota Deck page](docs/assets/page-default.png)

Quota Deck is a Hermes plugin that shows the live **subscription quota** of every AI provider
Hermes can route to: a page (sidebar → *Quota Deck*) that opens on an **All profiles** multi-pane
view, with a per-profile picker to drill into one profile.

- **Page.** One header line (`<profile> · N tracked · updated HH:MM`, in the profile's timezone)
  with the **Critical only** toggle, the Hidden toggle, profile picker (including **All profiles**),
  and Refresh. Each provider is rendered on exactly one of three surfaces:
  1. **Cards in a responsive grid** — at least one numeric window: a hero percentage for the
     **worst (lowest-remaining)** window, one row per window (remaining %, bar, `Resets in 4h 1m`
     with exact time on hover), and a collapsed *Details* list.
  2. **Attention cards** — quota-capable but the probe failed (auth, HTTP status, timeout,
     unreadable payload). They stay inside the grid, carry the reason class only
     (`HTTP 401`, `TimeoutError`), are never listed under *No live quota*, and still count
     toward `N tracked`.
  3. **Balance strip** — no windows but a real credit line (`deepseek`, `nous`, pay-as-you-go):
     a compact row with the real numbers and **no % bar**.
  Providers with no quota API at all appear compactly under **No live quota** with an explicit
  reason — never a fabricated bar. Every provider object in `/usage` carries a server-computed
  `surface` (`quota` | `attention` | `balance` | `none`); against an older backend without the
  field, the page falls back to deriving it from the payload.
- **Order is urgency, not payload.** The one grid (quota cards plus attention cards) renders
  **attention cards first**, then quota cards by their **worst window's remaining percentage
  ascending** — so the tightest window is the first card you read. Equal readings keep the payload
  order (a stable sort, never a shuffle). The order is computed over the whole provider list and
  the Hidden toggle only decides visibility, so hiding one card never reorders the rest. The
  balance strip, the *No live quota* list and `N tracked` are untouched by it.
- **Critical only.** A header toggle that leaves only what is in trouble: quota cards whose worst
  window is in the orange band (`Math.round(remaining) <= 30`, the same boundary the colours use)
  plus **every** attention card — a failing provider is critical by definition. While it is on, the
  balance strip and the *No live quota* list are hidden and the status line ends with
  ` · critical only`. `N tracked` keeps counting every non-hidden tracked provider, so the filter
  never shrinks the count. With nothing in trouble you get an empty state — `Nothing is below 30%.`
  and a button that turns the filter off — never a blank page. The choice is remembered as the
  fourth plugin-scoped preference (`critical-only-v1`) and is written **only** when you press the
  toggle: the default off page writes nothing.
- **Runway.** A card says whether the window will survive until its reset. The page already
  re-reads `/usage` every 120 s while it is open, so each successful read is also one sample
  `{t, remaining_percent}` per provider window in an in-memory ring (key = profile + provider id +
  window label + `reset_at`; at most 48 samples per key, nothing older than 6 h, and a re-render of
  the same payload inside 30 s adds nothing). The pace is the drop between the oldest and newest
  sample of the **current** window, and the line appears only with real evidence — two samples, a
  span of 5 min or more, a drop above 0.5 pp, a numeric reading and a `reset_at` in the future.
  Runs dry before the reset: `Runway: out in 3h 20m — before it resets (in 4h)`; otherwise
  `Runway: lasts until reset at this pace`. No evidence, no line — never a fabricated forecast and
  never an empty placeholder. The hero keeps its own number; the runway only reads the same window.
- **Cards are yours to arrange.** Urgency order stays the **default**, but you can put the cards
  where your own mental map has them. Every quota/attention card carries a small grip button in its
  header (`aria-label` `Reorder <provider>`) — the **only** draggable element, so text selection,
  `Details` and the hide button keep working. Drop a card onto another card and it takes that card's
  position (the card is the drop zone, not the grid). The same grip answers `←` / `→`: one position
  per press, clamped at the ends, producing exactly the same saved order as a drop. The order is
  remembered per profile as the fifth plugin-scoped preference (`card-order-v1`, shaped
  `{ "<profile key>": ["<provider id>", …] }`) and is written **only** when you drag, move with the
  keyboard or reset — a first render writes nothing. A saved list acts as a prefix: any provider it
  does not name is appended in urgency order, so a newly configured provider appears at the end
  instead of disappearing. When a profile carries a custom order, its header offers **Urgency
  order**, a text button that drops only that profile's entry and returns the grid to urgency
  order; it is not drawn when the order is already urgency order. Hidden and **Critical only** only
  decide visibility — neither reorders and neither rewrites the saved list.
- **Colours** follow the remaining percentage as displayed: **0% red, 1–30% orange, above 30%
  green**, on percentages and bars. The runway line takes the tone of the window it talks about.
- **Default view.** The page opens on **All profiles**; picking a single profile is remembered for
  the next session. The All view closes by itself when fewer than two profiles have the plugin
  enabled, because there is nothing to stack.
- **No status-bar chip.** An earlier release also put a quota chip in the status bar; it has been
  removed, so the page is the only surface (desktop app and webapp alike).

Scope is deliberately narrow: **quota windows only** — provider, plan, window name, % remaining,
reset countdown. No token counting, no cost estimates, no period filters.

## Origin & Attribution

Quota Deck builds on [OrioQuezac/hermes-quota-watch](https://github.com/OrioQuezac/hermes-quota-watch)
and the original [lvabarajithan/hermes-ai-usage-tracker](https://github.com/lvabarajithan/hermes-ai-usage-tracker)
(MIT; all original copyright notices are preserved in `LICENSE`). Compared with `quota-watch`
`v2.0.1`, Quota Deck adds:

- **All profiles** view — inspect every enabled profile side by side on one page without summing
  or averaging across profiles, with per-pane fault isolation.
- **Mistral Vibe (CLI) & Mistral API** — separate monthly budget cards (`vibe_budget` vs
  `api_budget`), never borrowing from payload-level `merged`, and reporting real overage figures
  past 100% while clamping the progress bar.
- **Antigravity ACP (`antigravity-acp`)** — live 5h + weekly windows for Gemini and Claude & GPT
  model pools via Hermes' provider usage hook, with a profile-isolated `agy usage --json` fallback
  (`AGY_CLI_DISABLE_AUTO_UPDATE=true`).
- **Three surfaces, no silent drops** — one server-computed `surface` per provider (`quota`,
  `attention`, `balance`, `none`), so a failing provider shouts in the grid instead of vanishing
  into the no-quota list, and a real balance gets a row without a fabricated bar.
- **Worst-window hero** — the card hero and its label suffix read the window with the lowest
  remaining percent, so a drained pool is visible even when another window on the same account is
  full. Percentages are never summed or averaged.
- **Per-profile singleflight** — concurrent `/usage` refreshes for the same profile share a single
  backend probe instead of spawning duplicate HTTP/CLI calls.
- **30-minute Mistral plan cache** — `plan_name` from `/billing/subscription` is cached in memory
  per profile+provider; the budget rows themselves are never cached and stay isolated.
- **Side-by-side cache isolation** — `queryKey` scoped to `quota-deck`, so Quota Deck can coexist
  with other quota plugins on the shared desktop `QueryClient`.

## Supported Providers

| Provider | Live quota source |
| --- | --- |
| `openai-codex` | `chatgpt.com/backend-api/wham/usage` (session + weekly windows) |
| `anthropic` | `api.anthropic.com/api/oauth/usage` (OAuth accounts only) |
| `nous` | portal account (subscription credits + renewal) |
| `openrouter` | `api/v1/credits` + `/key` (balance / key limit) |
| `copilot` | `api.github.com/copilot_internal/user` (token from the profile's `COPILOT_GITHUB_TOKEN`, falling back to `GH_TOKEN` / `GITHUB_TOKEN`; core's resolver is used when it still exists) |
| `opencode-go` | `opencode.ai/zen/go/v1/usage` (rolling / weekly / monthly) |
| `opencode-zen` | credits endpoint (pay-as-you-go) |
| `zai` | `api.z.ai/api/monitor/usage/quota/limit` |
| `kimi-coding` | `api.kimi.com/coding/v1/usages` |
| `minimax` | `api.minimax.io/v1/api/openplatform/coding_plan/remains` |
| `deepseek` | `api.deepseek.com/user/balance` |
| `claude-subscription-directsdk-experimental` | provider plugin `/usage` hook (Claude Code `get_usage`: session, weekly, per-model) |
| `vibe-cli` (`mistral-acp`) | `api.mistral.ai/v1/billing/budget` → `vibe_budget` + `/billing/subscription` (monthly Vibe Code budget) |
| `mistral` (`mistral-vibe`) | `api.mistral.ai/v1/billing/budget` → `api_budget` + `/billing/subscription` (monthly API budget) |
| *Either Mistral credential* | both rows above, drawn together: one response carries `vibe_budget` and `api_budget` |
| `antigravity-acp` | provider plugin `/usage` hook, with profile-scoped `agy usage --json` fallback (Gemini & Claude/GPT 5h + weekly windows) |
| `antigravity-oauth` | provider plugin `/usage` hook (`agy -p /usage` via `hermes-antigravity-oauth` 0.1.7+) |
| `commandcode-oauth` | provider plugin `/usage` hook (`api.commandcode.ai/alpha/billing/credits` via `hermes-commandcode-oauth`) |
| *Other provider plugins* | discovered automatically when the registered `ProviderProfile` overrides `fetch_account_usage` |

Mistral is **one plan with two separate usage budgets**, so each row gets its own card and the two
are never combined or averaged: `vibe-cli` reads only `vibe_budget` and `mistral` reads only
`api_budget`. **Both cards are drawn whenever a Mistral credential resolves**, whichever local
plugin is installed, because `GET /billing/budget` returns both rows in one response for the same
account — a transport id says which row a plugin is *attributed* to, not which row Mistral bills.
Both community Mistral plugins state their billing target is not guaranteed
(`hermes-mistral-acp`: "Billing is not guaranteed"; `hermes-mistral-vibe`: "subscription coverage
not guaranteed"), so showing one row would hide the other row's spend. Either credential
(`MISTRAL_API_KEY`, `MISTRAL_VIBE_API_KEY`, the `mistral` / `mistral-vibe` pools) can read both,
rejecting external-process placeholders (such as `"mistral-acp"` or `"vibe-cli"`); a missing row
leaves only its own card empty and never borrows the other's number. If a budget exceeds 100%, the
bar clamps at 100% while the window detail and details list still report the true overage
percentage.

Providers with no public quota API are listed with an explicit reason instead of a fabricated bar.

## Install

```bash
hermes plugins install https://github.com/trpamuk/hermes-quota-deck --enable
```

The package has two halves, each enabled in its own place:

- **Python half (backend routes)** — enabled through `plugins.enabled` (`--enable` above does it).
  Restart the gateway (or activate the plugin via the dashboard API) so backend routes mount at
  `/api/plugins/quota-deck/`.
- **Desktop half (page, nav entry)** — enable **Quota Deck** in **Hermes Market → Plugins**
  (or **Capabilities → Plugins**). Works in both the native **Desktop app** and **Webapp**
  (`hermes webapp`).

To enable Quota Deck for additional local profiles:

```bash
for p in <profile-a> <profile-b>; do
  ln -s ~/.hermes/plugins/quota-deck ~/.hermes/profiles/$p/plugins/quota-deck
  hermes --profile $p plugins enable quota-deck
done
```

A profile that has not enabled `quota-deck` is hidden from the picker and refused (`403`) by the
backend.

## Profiles

- **Single profile:** probes the selected profile with its own `HERMES_HOME` and secret scope
  bound (`bind_profile_scope`), using that profile's configured timezone.
- **All profiles:** stacks every enabled profile on one page, each in its own section. Percentages
  are never summed or averaged across profiles, and a failure in one profile only affects its own
  pane. This is the default view; picking a single profile is remembered.
- **Local machine only:** profiles on remote gateways cannot be read across the local plugin REST
  boundary.

## Privacy & Security Disclosure

- **Read-only:** nothing is written except an in-memory 60 s per-profile cache, a 30-minute
  in-memory Mistral plan cache (profile+provider), the in-memory runway sample ring (module-level,
  page lifetime only, never persisted, never sent anywhere — see **Runway** above), and five
  plugin-scoped UI preferences (`hidden-providers-v1`, `selected-profile-v1`, `view-mode-v1`,
  `critical-only-v1`, `card-order-v1`). Only the preferences you actually change are written — a
  default page stores nothing.
- **In-process credentials:** secrets are resolved through Hermes' scoped APIs (`get_secret` /
  Hermes resolvers) and never serialized to the UI. Wire errors expose only class name / HTTP
  status — never exception text or subprocess stderr.
- **Antigravity ACP subprocess fallback:** tries Hermes Core's `fetch_account_usage` hook first.
  When the profile's `antigravity-acp-provider/launch_config.json` pins the unified `agy` binary
  directly, Quota Deck executes `[cli, "usage", "--json"]` with `shell=False`, a minimal
  allowlisted environment, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, a 10 s timeout, and `HOME` /
  `GEMINI_HOME` bound strictly to `<profile>/plugin-data/antigravity-acp/isolated-home`. It spawns
  zero subprocesses if the plugin is disabled or unconfigured, refuses legacy non-`agy` pins, and
  never falls back to ambient `HOME`.
- **No telemetry, background daemons, or self-updates.**

## Layout

```
quota-deck/
├── plugin.yaml              # agent half (no tools/hooks — declares nothing by design)
├── __init__.py              # register(ctx) no-op; lets plugins.enabled gate the package
├── dashboard/
│   ├── manifest.json        # { "name": "quota-deck", "api": "plugin_api.py" }
│   └── plugin_api.py        # FastAPI router → /api/plugins/quota-deck/{usage,profiles,health}
├── desktop/
│   ├── plugin.js            # uncompiled ESM desktop half (page, nav)
│   └── plugin.test.mjs      # Node rendering + QueryClient cache-isolation tests
├── tests/                   # Python backend unit tests (fake payloads only)
└── catalog/                 # Hermes Market catalog submission templates
```

## Tests & Verification

No `npm install` or live provider credentials required:

```bash
node --check desktop/plugin.js
node --experimental-vm-modules --test desktop/plugin.test.mjs
python3 scripts/check_version_sync.py
python3 -m py_compile dashboard/plugin_api.py __init__.py
python3 -m unittest discover -s tests -v
python3 -m json.tool dashboard/manifest.json > /dev/null
hermes plugins validate .
```

Releasing (tag → GitHub Release → catalog pin) is documented in [docs/releasing.md](docs/releasing.md):
`scripts/check_version_sync.py` fails CI when `plugin.yaml`, `dashboard/manifest.json` and
`CHANGELOG.md` disagree, and a `v*` tag push publishes the Release from the CHANGELOG section.

The README and catalog screenshots are rendered from `desktop/plugin.js` itself by
`scripts/render_page_preview.py` (SDK stubs, synthetic fixture), never drawn by hand.

See [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).