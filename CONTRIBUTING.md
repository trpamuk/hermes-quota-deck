# Contributing to Quota Deck

## Scope

Quota Deck is a Hermes plugin that shows live **subscription quota windows** (provider, plan,
window, % remaining, reset time) across one or all enabled profiles. It deliberately does **not**
track tokens or costs. A provider without a quota API gets an explicit "unavailable" reason, never
a fabricated bar.

## Development setup

1. Use a Hermes host (Desktop app or Webapp).
2. Install from your checkout and restart the gateway after backend changes:

       hermes plugins install file://$PWD --enable
       systemctl --user restart hermes-gateway

3. Enable the **Desktop** half of `quota-deck` in the plugins list.
4. Test in the Webapp (`hermes webapp`) or the Desktop app, not `hermes dashboard`, which does
   not load desktop plugins.

## Checks before a PR

CI runs the same commands (see `AGENTS.md`, `## Verify`):

    node --check desktop/plugin.js
    node --experimental-vm-modules --test desktop/plugin.test.mjs
    python3 -m py_compile dashboard/plugin_api.py __init__.py
    python3 -m unittest discover -s tests -v
    python3 -m json.tool dashboard/manifest.json > /dev/null
    hermes plugins validate .

## Rules that matter here

- `desktop/plugin.js` is uncompiled ESM: only import from `@hermes/plugin-sdk`, `react` and
  `react/jsx-runtime`. No new dependencies.
- Keep all `queryKey` entries prefixed with `ID` (`'quota-deck'`) so the shared `QueryClient`
  never collides with other plugins.
- Use theme variables, never hardcoded colors; only use Tailwind classes already compiled by the
  Hermes desktop app, otherwise inline `style`.
- Credentials come only through Hermes APIs (`get_secret`), never from files or direct env reads.
- Never put exception text or subprocess stderr in a response; use `_describe_error(exc)`.
- Never weaken a test assertion to make it pass.

## Adding a provider

In `dashboard/plugin_api.py`: add it to `_QUOTA_CAPABLE` and `_PROBES`, add its label, add unit
tests under `tests/` using fake payloads only, and add a row to the provider table in `README.md`.
Prefer the core `fetch_account_usage` hook path over a bespoke HTTP or CLI probe.

## License

MIT (see `LICENSE`). Contributions are made under the same license.
