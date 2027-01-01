# Changelog

All notable changes to Quota Deck are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.0] - 2027-01-01

Kartlar artık kullanıcının: aciliyet sırası **varsayılan** olmaya devam ediyor ama tek tek kartları
sürükleyerek (ya da klavyeyle) profil başına kalıcı bir sıraya geçebiliyorsunuz (SPEC S11).

### Added

- **Kartları elle dizme (SPEC S11).** Grid'deki her kota/attention kartının başlığında küçük bir
  tutamak butonu var (`aria-label` `Reorder <provider.label>`, `draggable`). Sürüklenen kart başka
  bir kartın üzerine bırakılınca **hedefin pozisyonuna** girer; drop hedefi grid'in tamamı değil
  kartın kendisidir. `draggable` yalnız tutamakta olduğu için metin seçimi, `Details` ve gizle
  butonu dokunulmadan çalışmaya devam ediyor. Tutamak aynı zamanda `ArrowLeft`/`ArrowRight` ile her
  basışta bir pozisyon oynatıyor ve uçlarda kilitleniyor; klavye yolu sürüklemeyle **aynı** yazmayı
  ve aynı sırayı üretiyor.
- **Profil başına kalıcı sıra.** Tercih beşinci plugin-scoped anahtar `card-order-v1`, şekli
  `{ "<profil anahtarı>": ["<provider id>", …] }`; profil anahtarı sayfanın `/usage` için zaten
  kullandığı `usageKey(profile)` değeri, böylece All profiles görünümünde her pane kendi sırasını
  tutuyor. Yalnız sürükleyince / klavyeyle oynatınca / sıfırlayınca yazılıyor — ilk render hiçbir
  anahtar yazmıyor.
- **Eksik sağlayıcı sona eklenir.** Kayıtlı sıra önek olarak uygulanıyor; kayıtlı listede adı
  geçmeyen her provider aciliyet sırasıyla sona ekleniyor, böylece sonradan gelen sağlayıcı
  kaybolmuyor.
- **Tek tıkla geri.** O profilde özel sıra varsa pane başlık satırında (tek profil görünümünde sayfa
  başlığında) `Urgency order` metin butonu çıkıyor; basınca **yalnız o profilin** kaydını siliyor ve
  grid S8 aciliyet sırasına dönüyor. Sıra zaten aciliyet sırasıysa buton çizilmiyor.
- **Filtreler yalnız filtre.** Hidden ve **Critical only** görünürlüğü belirliyor; hiçbiri sırayı
  değiştirmiyor ve kayıtlı listeyi yeniden yazmıyor.

### Changed

- **README** sayfa davranışı bölümü tutamağı, klavye hareketlerini, `card-order-v1` tercihini ve
  `Urgency order` sıfırlamasını anlatıyor; gizlilik listesi beş tercihi sayıyor.

### Tests

- `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **44 test** (36 önce: 8 yeni S11
  testi — (a) kayıtlı sıra yokken grid tam S8 ve hiçbir anahtar yazılmıyor, (b) üçüncü kartı
  birinciye bırakma, (c) tutamakta `ArrowRight`/`ArrowLeft` + uçlarda kilit, (d) taze mount'ta
  kayıtlı sıra, (e) kayıtlı listede olmayan sağlayıcı sona, (f) iki profil bağımsız, (g)
  `Urgency order` yalnız o profili siler, (h) gizleme/filtre sırayı bozmuyor). Mevcut assertion'lar
  zayıflatılmadı; S8 sıralama testleri yeşil kaldı.
- `python3 -m unittest discover -s tests` → **99 test**, değişmedi (backend'e dokunulmadı).

## [1.5.0] - 2027-01-01

Sayfa tek bakışta cevap veriyor: en darılan sağlayıcı grid'in başında, **Critical only** filtresi
sayfayı derdi olana indiriyor ve **runway** satırı pencerenin reset'e kadar dayanıp dayanmayacağını
söylüyor (SPEC S8, S9, S10).

### Added

- **Runway (SPEC S10).** Sayfa açıkken `/usage` zaten 120 sn'de bir okunuyor; her **başarılı** okuma
  her provider penceresi için bir `{t, remaining_percent}` örneği olarak modül düzeyinde bellekte bir
  halkaya yazılıyor (anahtar = profil + provider id + pencere etiketi + `reset_at`; anahtar başına en
  fazla 48 örnek, 6 saatten eskisi atılıyor, son örnek 30 sn'den yeniyse aynı payload'ın tekrar
  render'ı örnek eklemiyor). Hız, **mevcut** pencerenin en eski ve en yeni örneği arasındaki düşüş.
  Satır yalnız kanıt tamamsa çiziliyor: ≥2 örnek, ≥5 dk yayılım, >0.5 pp düşüş, sayısal
  `remaining_percent` ve gelecekte `reset_at`. Reset'ten önce tükeniyorsa
  `Runway: out in 3h 20m — before it resets (in 4h)`, yetiyorsa
  `Runway: lasts until reset at this pace`. Kanıt yoksa satır hiç yok — uydurma tahmin ve boş yer
  tutucu yok. Renk `toneFor` ile aynı banttan; hero (S1) değişmiyor, runway aynı binding pencereyi
  okuyup kendi sayısını yazmıyor. Yeni ağ çağrısı yok, `localStorage`'a örnek yazılmıyor, daemon yok.
- **Sıralama (SPEC S8).** Tek grid artık payload sırasında değil aciliyet sırasında çiziliyor:
  önce attention kartları, sonra kota kartları binding (en düşük) penceresinin
  `remaining_percent` değerine göre artan. Eşitlikte payload sırası korunuyor (stabil sort) ve
  sıra tüm provider listesi üzerinden hesaplanıyor — bir kartı gizlemek kalanların göreli
  sırasını değiştirmiyor. Balance şeridi, `No live quota` listesi ve `N tracked` değişmiyor.
- **Critical only (SPEC S9).** Başlığa Hidden'ın yanına filtre toggle'ı eklendi. Açıkken yalnız
  derdi olan görünüyor: binding penceresi turuncu bantta olan kota kartları
  (`Math.round(remaining) <= 30`, `toneFor` ile aynı sınır) ve tüm attention kartları; balance
  satırları ile `No live quota` listesi gizleniyor ve durum satırı ` · critical only` ile bitiyor.
  `N tracked` gizli olmayan tüm tracked provider'ları saymaya devam ediyor. Hiç kritik yoksa boş
  durum (`Nothing is below 30%.` + filtreyi kapatan buton) çiziliyor. Tercih dördüncü
  plugin-scoped anahtar `critical-only-v1`; yalnız toggle'a basıldığında yazılıyor, varsayılan
  kapalı hâl hiçbir şey yazmıyor.
- **Tests.** `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **36 test** (22
  önce: 7 yeni S8 sıralama / S9 filtre testi + 7 yeni S10 runway testi, hepsi yeşil).
  `python3 -m unittest discover -s tests` → **99 test**, değişmedi.

## [1.4.0] - 2027-01-01

Both Mistral budget rows are drawn for any single-plugin install (fixes #2).

### Fixed

- **Mistral: both budget rows, never one (Issue #2).** `GET /billing/budget` returns
  `vibe_budget` **and** `api_budget` in one response for the same account, so a transport id
  (`mistral-acp`, `mistral-vibe`) can only say which row a plugin is *attributed* to — not which
  row Mistral bills. Both community plugins disclaim that guarantee (`hermes-mistral-acp`:
  "Billing is not guaranteed"; `hermes-mistral-vibe`: "subscription coverage not guaranteed"), so
  the old single-row mapping hid real spend on every install: with only `mistral-acp` registered,
  `targets` was `{'vibe-cli'}` and the API row never reached the page. Reversing the mapping moves
  the same blind spot to the other install, which is why neither direction is applied.
  - `_build_payload` now folds `_mistral_surfaces()` into `configured`: when a Mistral credential
    resolves, both `mistral` and `vibe-cli` are probed; when none does, neither is added.
  - `_mistral_key` falls back to the other Mistral credential, so `MISTRAL_API_KEY` alone still
    fills the Vibe card and `MISTRAL_VIBE_API_KEY` alone still fills the API card. The provider's
    own credential keeps precedence; external-process placeholders are still rejected.
  - Row isolation is unchanged: each card reads only its own row, and a missing row leaves only
    that card empty (`Probe failed`/`no <row> row` reason) instead of borrowing the other number.
  - The alias comment and README no longer claim a billing direction they cannot prove.

### Tests

- `python3 -m unittest discover -s tests` → **99 tests** (87 before: 12 new in
  `tests/test_mistral_surfaces.py` covering selection, key fallback, both-rows payloads for an
  `mistral-acp`-only and a `mistral-vibe`-only profile, row isolation, and the no-credential case).
- `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **22 tests**, unchanged.
- Five existing harnesses (`test_surfaces`, `test_backend_gaps`, `test_plan_cache`,
  `test_provider_compat`) now pin `_mistral_surfaces` so a developer's own Mistral credential can
  never add rows to a fake payload — assertions were not weakened.

## [1.3.1] - 2026-12-31

Release automation for the existing 1.3.0 tree — no runtime change to the plugin.

### Added

- **Version-sync gate (CI + release).** `scripts/check_version_sync.py` requires
  `plugin.yaml`, `dashboard/manifest.json` and the newest `CHANGELOG.md` heading to agree, and
  with `--tag` that the pushed tag matches them. The 1.3.0 tree had shipped under the tag
  `v1.2.1`, and nothing caught it because no check compared the three.
- **Tag-driven GitHub Release.** `.github/workflows/release.yml` runs on a `v*` tag push, refuses
  a tag that disagrees with the tree, re-runs the static checks, and publishes the Release with
  `scripts/changelog_section.py`'s output as its notes. `v1.1.0`, `v1.2.0` and `v1.2.1` had been
  tagged with no Release behind them, so "Latest" stayed v1.0.0 for three versions.
- **Page-render preview pipeline.** `scripts/render_page_preview.py` evaluates the real
  `desktop/plugin.js` with SDK stubs and serialises the page to HTML against
  `tests/fixtures/preview_usage.json` (synthetic, wire-shaped), so README/catalog images come
  from the shipping code instead of a hand-made mockup.
- **`docs/releasing.md`** — bump, tag, verify, catalog pin, and the two facts that look wrong and
  are not (`requires_hermes: ">=0.21"` is gated against the running Hermes, not the stale PyPI
  channel; `hermes plugins validate` cannot run on a bare CI runner, so it stays a manual step).

### Changed

- **README** now carries the rendered page screenshot.
- **`catalog/quota-deck.yaml`** declares `version: "1.3.0"`, `image` and `screenshots`, and points
  at `docs/assets/` inside this repo.
- **Tests** — 87 Python (6 new in `tests/test_version_sync.py`), 22 Node unchanged.

## [1.3.0] - 2026-12-31

Local/community provider compatibility and automatic plugin `/usage` hook discovery (fixes #1).

### Added

- **Local/community provider compatibility & dynamic plugin `/usage` discovery (Issue #1):**
  - First-class label, capability, env hint (`COMMANDCODE_CLI_TOKEN`), and `/usage` hook probe
    support for `antigravity-oauth` and `commandcode-oauth`, without collapsing `antigravity-oauth`
    into `antigravity-acp`.
  - Automatic discovery of any registered `ProviderProfile` subclass overriding
    `fetch_account_usage` via the public `providers` / `providers.base` APIs.
  - Provider ID normalization for local Mistral plugins (`mistral-acp` → `vibe-cli` / `vibe_budget`;
    `mistral-vibe` → `mistral` / `api_budget`), keeping both Mistral budget cards separate while
    falling back to `mistral-vibe`'s real runtime credential when dedicated `mistral`/`vibe-cli`
    keys are absent.
  - Profile-scoped discovery of user-installed CLI-backed plugins (`antigravity-oauth`,
    `commandcode-oauth`, `mistral-acp`), plugin `env_vars` (skipping URL-only vars), and active
    `config.yaml` CLI provider selections.

### Fixed

- **Never treat external-process placeholders as Bearer tokens.** `_runtime_key` now rejects
  `source="process"` runtimes, keys matching the provider slug (e.g. `"mistral-acp"`,
  `"vibe-cli"`), and keyless placeholders (`"no-key-required"`, `"aws-sdk"`).
- **Surface fail-open plugin `/usage` hook errors.** `_probe_standard` passes `on_error` to
  `fetch_account_usage` so transport/HTTP failures land on the `attention` surface with wire-safe
  class/status text only, while missing-credential errors (`UsageCredentialUnavailable`) stay
  non-error `none`.
- **Bind profile home for provider labels and plugin hooks.** `_build_payload` now runs
  `_provider_labels` and `_plugin_usage_providers` inside `_run_in_home`, and
  `_configured_providers` normalizes raw ids so local pool entries never create duplicate unmapped
  rows.

### Tests

- `python3 -m unittest discover -s tests` → **81 tests** (61 before: 20 new tests in
  `tests/test_provider_compat.py` covering normalization, placeholder rejection, Mistral fallback,
  `antigravity-oauth`/`commandcode-oauth`, dynamic plugin hooks, and configured-provider discovery).
- `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **22 tests**, unchanged.

## [1.2.1] - 2026-12-27

Compatibility fix for Hermes v1.1.1.

### Fixed

- **GitHub Copilot probe no longer breaks when core drops `hermes_cli.copilot_auth`.** Hermes v1.1.1
  moved Copilot out of core into the separate `github-copilot` plugin, so the private resolver the
  adapter imported could be — and now is — absent. The probe falls back to the profile's own
  `COPILOT_GITHUB_TOKEN` (then `GH_TOKEN` / `GITHUB_TOKEN`) through the bound secret scope, which is
  the same token the old resolver returned. Without it, Copilot dropped to an *attention* card with
  `No GitHub Copilot token available (ModuleNotFoundError)`.
- With no core resolver and no token the probe still reports an explicit reason (`RuntimeError`
  class only), never exception text.

### Tests

- `python3 -m unittest discover -s tests` → **61 tests** (58 before: three cover the fallback, the
  `GH_TOKEN` path and the no-token reason).
- `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **22 tests**, unchanged.

## [1.2.0] - 2026-12-25

Narrowing release: the page keeps only what it is actually used for.

### Removed

- **Status-bar chip (and the per-card pin that fed it).** The chip in the desktop/webapp status
  bar is no longer registered, the pin button and its "Show in the status bar" tooltip are gone,
  and the `chip-provider-v1` preference is no longer read or written. Hiding a provider (`✕`)
  stays. The page itself is the only surface now, in the desktop app and in the webapp alike.
- **`firstWindowOf` / `worstRemaining`** helpers existed only to serve the chip and went with it.

### Changed

- **The page opens on All profiles.** A fresh session stacks every enabled profile with no click;
  a deliberate single-profile choice is remembered in the new `view-mode-v1` preference, and the
  All view still closes automatically when fewer than two profiles have the plugin enabled.

### Tests

- `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **22 tests** (32 before this
  release: the retired chip suite left with the chip, and two tests were added for the new default
  view and for the absence of any status-bar registration).
- `python3 -m unittest discover -s tests` → **58 tests**, unchanged.

## [1.1.0] - 2026-12-24

Correctness release: the hero stops masking a drained pool, a failing provider stops
disappearing, and the backend probes stop being unmeasured.

### Added

- **`surface` field on every provider** in `/usage` — one of `quota`, `attention`,
  `balance`, `none`, computed server-side from the probe result. An older backend without
  the field keeps working: the desktop falls back to the previous derivation.
- **Balance strip** — providers with no windows but a real credit line (`deepseek`,
  `nous`, pay-as-you-go endpoints) get a compact row with the real numbers and **no % bar**.
- **Attention cards** — a quota-capable provider whose probe failed (auth, HTTP status,
  timeout, unreadable payload) stays **inside the grid**, above the no-quota list, carrying
  the reason class only (`HTTP 401`, `TimeoutError`). It is never listed under *No live quota*
  and it still counts toward `N tracked`.
- **Mistral plan cache** — `plan_name` from `/billing/subscription` is cached in memory for
  30 minutes per profile+provider, so a quota refresh no longer pays that round trip. The
  per-profile singleflight and the `vibe_budget` / `api_budget` row isolation are unchanged:
  the two rows never read or fall back to each other.
- **Backend test coverage** for the parts that had none: the `_resolve_profile` 403 gate,
  the `state.db` recent-activity read, and the `zai` / `deepseek` probes.

### Changed

- **Hero and the AUTO status-bar chip read the worst window** instead of `windows[0]`: the card
  shows the window with the lowest remaining percent (ties keep payload order), so a drained
  Claude pool no longer paints 100% green just because `Gemini · 5h` is full. A **pinned** chip
  keeps reading that provider's first window, which is unchanged behaviour. With a single window
  nothing changes; percentages are still never summed or averaged.
- **Catalog rule 9 cleanup** — private core imports with a public equivalent are gone:
  `_PROVIDER_LABELS` is replaced by `providers.list_providers()` and the credential-pool read
  by `agent.credential_pool.read_credential_pool`. The imports that have no public seam yet
  are gathered in one adapter block, each naming the seam it needs. The four catalog ids the
  registry has no profile for (`moa`, `openai-api`, `tencent-tokenplan`, `xai-oauth`) stay
  seeded in the fallback labels: they are reachable (`openai` normalizes to `openai-api`), and
  dropping them silently removed a configured provider from the page and mislabelled the rest.

### Tests

- `python3 -m unittest discover -s tests` → **58 tests** (was 17 in `1.0.0`).
- `node --experimental-vm-modules --test desktop/plugin.test.mjs` → **32 tests** (was 28).

## [1.0.0] - 2026-12-24

Initial standalone release of **Quota Deck** (`id: quota-deck`, route `/quota-deck`, backend
`/api/plugins/quota-deck/`), derived from `OrioQuezac/hermes-quota-watch` (`v2.0.1`) and
`lvabarajithan/hermes-ai-usage-tracker` (MIT).

### Added

- **All profiles view**: stack every local profile with Quota Deck enabled on one page, each in
  its own fault-isolated pane without summing or averaging percentages.
- **Mistral Vibe (CLI) & Mistral API quotas**: separate monthly budget cards (`vibe_budget` vs
  `api_budget`) with strict cross-row isolation and true overage reporting past 100%.
- **Antigravity ACP quotas (`antigravity-acp`)**: live 5h and weekly windows for Gemini and
  Claude & GPT model pools via Hermes' provider usage hook, with a profile-isolated
  `agy usage --json` fallback (`AGY_CLI_DISABLE_AUTO_UPDATE=true`, 5h before Weekly).
- **Per-profile singleflight**: concurrent `/usage` requests for the same profile share a single
  backend probe instead of spawning duplicate HTTP/CLI calls.
- **QueryClient cache isolation**: all desktop `queryKey` arrays are prefixed with `ID`
  (`'quota-deck'`) so Quota Deck can coexist cleanly alongside `quota-watch`, covered by a
  dedicated unit test.
- **Backend unit test suite** (`tests/test_mistral_budgets.py`, `tests/test_antigravity_acp.py`)
  running in CI with fake payloads and no runtime dependencies.

### Fixed

- Page header respects native Linux/Windows window controls.
- Profile picker, error states, and backend 403 gating all consistently use `quota-deck`.

### Lineage

Prior history from `quota-watch` (`v2.0.0`, `v2.0.1`) and `ai-usage-tracker` (`v1.0.2` and
earlier) is preserved in git history and MIT copyright notices in `LICENSE`.