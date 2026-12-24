# Changelog

All notable changes to Quota Deck are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
