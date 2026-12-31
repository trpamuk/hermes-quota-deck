# Releasing Quota Deck

The three numbers that make a release — `plugin.yaml`, `dashboard/manifest.json` and the newest
`CHANGELOG.md` heading — are bumped **by hand**, in one commit. Everything after that is automatic.

## Why this exists

v1.1.0, v1.2.0 and v1.2.1 were tagged but never turned into GitHub Releases, so the repository's
"Latest" stayed on v1.0.0 for three versions while the code moved on. The 1.3.0 tree then shipped
under the tag `v1.2.1`. Both failures were memory failures, so both are now gates instead:

- `scripts/check_version_sync.py` — the three files must agree, and a `--tag` must match them. It
  runs in CI on every push, and again in the release workflow before anything is published.
- `.github/workflows/release.yml` — a `v*` tag push creates (or updates) the GitHub Release with
  the CHANGELOG section as its notes. Nothing to remember, nothing to copy by hand.

## Cut a release

1. **Bump all three files in one commit.**

   ```bash
   # plugin.yaml  ->  version: "1.4.0"
   # dashboard/manifest.json  ->  "version": "1.4.0"
   # CHANGELOG.md  ->  ## [1.4.0] - YYYY-MM-DD   (under ## [Unreleased])
   python3 scripts/check_version_sync.py
   ```

2. **Update the catalog pin.** In `catalog/quota-deck.yaml`, point `image` and `screenshots` at the
   commit you are about to tag once it exists (see step 4), and set:

   ```bash
   git rev-parse v1.4.0^{commit}      # 40 hex; quote it in the YAML
   ```

3. **Push and let CI go green on `main`.**

4. **Tag and push the tag.**

   ```bash
   git tag -a v1.4.0 -m "Quota Deck 1.4.0"
   git push origin v1.4.0
   ```

   The Release workflow re-runs the checks, refuses a tag that disagrees with the tree, and
   publishes the GitHub Release from `CHANGELOG.md`.

5. **Verify** — `gh release view v1.4.0` and `gh run list --workflow Release`.

## Who decides what — do not ask for the tag

Bumping the three files, tagging and publishing the Release are **one mechanical path**: the tag
push is what runs `release.yml`, so the tag is part of the automation, not a decision to request.
When `check_version_sync.py` and CI are green, cut the tag and let the workflow publish — stopping
to ask "shall I tag v1.4.0?" throws away the whole point of the gate, and the release sits
unpublished exactly like the v1.1.0/v1.2.0/v1.2.1 gap this file exists to prevent.

A human is needed for exactly two things:

- **Publishing outward** — opening the catalog PR in `NousResearch/hermes-agent`, or anything that
  speaks as the maintainer on someone else's repository.
- **Touching the live install** — `hermes plugins update` + gateway reload changes what the running
  gateway serves; Taha may deliberately want the current version to stay put.

Everything inside this repository (version bump, CHANGELOG, tag, GitHub Release, catalog file and
image URLs) is ours to do; only the two items above wait for a yes.

## Regenerate the catalog images

Both images come from the real page, not from a mockup: `scripts/render_page_preview.py` runs
`desktop/plugin.js` with SDK stubs and serialises what it returns.

```bash
# 1. The page (<profile> only retitles the section heading in the harness)
python3 scripts/render_page_preview.py --sample tests/fixtures/preview_usage.json \
  --profile default --out /tmp/page.html

# 2. Screenshot it (any Chromium; the Hermes host ships one under tools/chromium-*)
chrome --headless --disable-gpu --no-sandbox --hide-scrollbars \
  --force-device-scale-factor=2 --window-size=1440,780 \
  --screenshot=docs/assets/page-default.png file:///tmp/page.html
```

The cover (`docs/assets/cover.png`) composes that screenshot over a 1600×900 plate; its HTML lives
next to the page render in the same pipeline. Keep the fixture synthetic — it is public and pinned
by the catalog `sha`, so a real probe payload (labels, plan names, account state) must never be
committed into it.

## Things that are already right — do not "fix" them

- **`requires_hermes: ">=0.21"` is correct.** The loader compares it against
  `running_hermes_version()` (the install stamp, e.g. `1.1.2`), never against the PyPI project,
  which is a stale publication channel (`0.19.0` today). Raw ubuntu runners all satisfy the spec,
  and lowering it would advertise support the plugin does not have.
- **`hermes plugins validate .` is not in CI.** It needs a running Hermes, which the runner does
  not have. Run it by hand before tagging; the workflow covers everything that does not need it.
