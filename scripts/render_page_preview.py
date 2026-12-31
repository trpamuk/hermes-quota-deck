#!/usr/bin/env python3
"""Render the desktop page (``desktop/plugin.js``) to static HTML, for a screenshot or a review.

The page is uncompiled ESM that expects React and the Hermes plugin SDK. This script runs the
real module in a Node ``vm`` context with stubs (the same idea as ``desktop/plugin.test.mjs``)
and serialises the returned JSX tree to HTML, so what gets rendered is the actual page code, not
a hand-written mockup of it.

Every React/SDK component is a pass-through stub: what you see is Quota Deck's own markup,
Tailwind classes and inline styles — not Hermes' real Button/Select chrome. The Tailwind CSS is
compiled at render time from the Hermes Desktop sources plus the utility shorthands the desktop
bundle leaves out (``gap-2.5``), so spacing matches the shipping app.

Usage:
    python3 scripts/render_page_preview.py --sample tests/fixtures/preview_usage.json --out page.html
    python3 scripts/render_page_preview.py --css-from /opt/hermes/apps/desktop/dist-webapp/assets/main--*.css

``--css-from`` skips the compile and reuses an already-built desktop stylesheet.
"""

from __future__ import annotations

import argparse
import html
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Optional

REPO = Path(__file__).resolve().parent.parent
DEFAULT_HERMES = Path("/opt/hermes")

# Hermes Desktop renders plugin pages inside `bg-background text-foreground`; the bridge in
# apps/desktop/src/styles.css derives everything else (--ui-base, --ui-accent, --ui-bg-card…)
# from that palette. These are the light-theme values of --theme-midground / --theme-foreground.
LIGHT_PALETTE = {
    "background": "#f8faff",
    "foreground": "#14161c",
    "primary": "#0053fd",
    "midground": "#0053fd",
    "warm": "#cf806d",
    # Semantic hues the plugin reads straight out of the theme (styles.css, classic theme).
    "red": "#cf2d56",
    "orange": "#db704b",
    "green": "#1f8a65",
}


def _prelude(palette: dict[str, str]) -> str:
    """Theme variables the plugin page reads (mirrors apps/desktop/src/styles.css)."""
    return f"""
:root {{
  --theme-midground: {palette['midground']};
  --theme-foreground: {palette['foreground']};
  --theme-primary: {palette['primary']};
  --theme-warm: {palette['warm']};
  --ui-base: var(--theme-foreground);
  --ui-accent: var(--theme-midground);
  --ui-accent-secondary: var(--theme-primary);
  --ui-warm: var(--theme-warm);
  --ui-red: {palette['red']};
  --ui-orange: {palette['orange']};
  --ui-green: {palette['green']};
  --ui-bg-card: color-mix(in srgb, var(--ui-accent) 4%, color-mix(in srgb, var(--ui-base) 4%, transparent));
  --ui-text-primary: color-mix(in srgb, var(--ui-base) 94%, transparent);
  --ui-text-secondary: color-mix(in srgb, var(--ui-base) 72%, transparent);
  --ui-text-tertiary: color-mix(in srgb, var(--ui-base) 55%, transparent);
  --ui-text-quaternary: color-mix(in srgb, var(--ui-base) 36%, transparent);
  --ui-stroke-secondary: color-mix(in srgb, var(--ui-accent) 16%, transparent);
  --window-native-top: 0px;
  --dt-font-sans: 'Segoe WPC', 'Segoe UI', system-ui, -apple-system, 'Inter', sans-serif;
  --radius: 0.75rem;
}}
body {{ margin: 0; background: {palette['background']}; color: var(--ui-text-primary);
  font-family: var(--dt-font-sans); -webkit-font-smoothing: antialiased; }}
/* Stub chrome: Hermes' own components, drawn the way the page uses them. */
.stub-button {{ display: inline-flex; align-items: center; gap: 0.375rem; font: inherit;
  font-size: 0.75rem; border-radius: calc(var(--radius) - 0.1875rem); padding: 0.25rem 0.6rem;
  border: 1px solid transparent; background: transparent; color: var(--ui-text-secondary); }}
.stub-button[data-variant="secondary"] {{ border-color: var(--ui-stroke-secondary);
  background: color-mix(in srgb, var(--ui-base) 2%, transparent); color: var(--ui-text-primary); }}
.stub-button[data-variant="ghost"], .stub-button[data-variant="text"] {{ padding: 0.15rem 0.3rem; }}
.stub-select {{ display: inline-flex; align-items: center; gap: 0.4rem; border: 1px solid var(--ui-stroke-secondary);
  border-radius: calc(var(--radius) - 0.1875rem); padding: 0 0.5rem;
  color: var(--ui-text-primary); background: color-mix(in srgb, var(--ui-base) 2%, transparent); }}
.codicon {{ width: 1em; height: 1em; display: inline-block; opacity: 0.7; }}
.codicon::before {{ content: '\\25CF'; font-size: 0.7em; }}
.separator {{ height: 1px; background: var(--ui-stroke-secondary); margin: 0.5rem 0; }}
"""


# ── JSX tree → HTML ────────────────────────────────────────────────────────────────────────────
_STUB_ONLY = {"Button", "Badge", "Codicon", "ScrollArea", "Select", "SelectContent", "SelectItem",
              "SelectTrigger", "SelectValue", "Separator", "Skeleton", "EmptyState", "ErrorState"}
_STUB_CLASS = {"Button": "stub-button", "SelectTrigger": "stub-select", "Codicon": "codicon",
               "Separator": "separator", "ScrollArea": "page-scroll", "Select": "select",
               "SelectContent": "select-content", "SelectValue": "select-value"}


def _esc(value: Any) -> str:
    return html.escape(str(value), quote=True)


def _style(value: Any) -> str:
    if isinstance(value, dict):
        parts = []
        for key, item in value.items():
            css_key = "".join("-" + c.lower() if c.isupper() else c for c in str(key))
            parts.append(f"{css_key}:{item}")
        return ";".join(parts)
    return str(value)


def render_node(node: Any) -> str:
    """JSX node → HTML string (text, fragments, pass-through components, plain tags)."""
    if node is None or node is False or node is True:
        return ""
    if isinstance(node, (list, tuple)):
        return "".join(render_node(child) for child in node)
    if isinstance(node, (str, int, float)):
        return _esc(node)
    if not isinstance(node, dict) or "type" not in node:
        return ""
    node_type, props = node["type"], node.get("props") or {}
    children = props.get("children")
    if node_type == "fragment":
        return render_node(children)
    if not isinstance(node_type, str):
        return render_node(children)
    classes = [] if node_type in _STUB_ONLY else [node_type.lower()]
    if _STUB_CLASS.get(node_type):
        classes.append(_STUB_CLASS[node_type])
    if props.get("className"):
        classes.append(str(props["className"]))
    attrs = []
    if classes:
        attrs.append(f'class="{_esc(" ".join(classes))}"')
    if props.get("style"):
        attrs.append(f'style="{_esc(_style(props["style"]))}"')
    if node_type == "Button" and props.get("variant"):
        attrs.append(f'data-variant="{_esc(props["variant"])}"')
    for key in ("title", "aria-label"):
        if props.get(key):
            attrs.append(f'{key}="{_esc(props[key])}"')
    inner = render_node(children)
    if node_type == "SelectTrigger":
        # The picker's value comes from state this renderer stubs; show its default option.
        inner = '<span>All profiles</span><span class="codicon"></span>'
    tag = "div" if node_type in _STUB_ONLY else node_type.lower()
    return f"<{tag} {' '.join(attrs)}>{inner}</{tag}>"


def _tailwind_entry(hermes: Path) -> str:
    """Tailwind v4 entry: the desktop app's real content + the classes it never emits itself."""
    content = ", ".join(f'"{path}"' for path in (hermes / "apps/desktop/src", REPO / "desktop/plugin.js"))
    return (
        '@import "tailwindcss";\n'
        f"@source {content};\n"
        # The desktop bundle leaves fractional spacing steps out; the plugin uses them.
        "@utility gap-2\\.5 { gap: calc(var(--spacing) * 2.5); }\n"
        "@utility gap-3\\.5 { gap: calc(var(--spacing) * 3.5); }\n"
        "@utility h-1\\.5 { height: calc(var(--spacing) * 1.5); }\n"
    )


def build_css(hermes: Path) -> str:
    """Compile utilities with a Tailwind CLI (the desktop tree's own, else one on PATH).

    The entry file has to sit inside the CLI's own package so ``@import "tailwindcss"`` resolves.
    """
    binary = hermes / "apps/desktop/node_modules/.bin/tailwindcss"
    if not binary.exists():
        found = shutil.which("tailwindcss")
        if not found:
            raise SystemExit(
                "No Tailwind CLI found. Install one (`npm i -g @tailwindcss/cli`) or pass "
                "--css-from with a built desktop stylesheet."
            )
        binary = Path(found)
    # <pkg>/node_modules/.bin/tailwindcss → <pkg>; the entry must live in the package root so
    # ``@import "tailwindcss"`` resolves. Fall back to an absolute @import when that root is not
    # writable (a read-only install tree).
    package = binary.resolve().parent.parent.parent
    tw_dir = package / "node_modules" / "tailwindcss"
    entry_css = _tailwind_entry(hermes)
    try:
        tmp = Path(tempfile.mkdtemp(dir=package))
    except PermissionError:
        tmp = Path(tempfile.mkdtemp())
        entry_css = entry_css.replace('@import "tailwindcss";', f'@import "{tw_dir}/index.css";', 1)
    workdir = package if tw_dir.is_dir() else Path.cwd()
    try:
        entry, out = tmp / "tw.css", tmp / "out.css"
        entry.write_text(entry_css, encoding="utf-8")
        result = subprocess.run([str(binary), "-i", str(entry), "-o", str(out), "--minify"],
                                cwd=str(workdir), capture_output=True, text=True, timeout=180)
        if result.returncode != 0:
            raise SystemExit(f"tailwind failed: {result.stderr.strip()[:400]}")
        return out.read_text(encoding="utf-8")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# Node half: evaluate plugin.js with SDK/React stubs, print the rendered tree as JSON.
_RUNNER = r"""
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(process.argv[2], 'utf8');
const sample = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
// Anchor every relative time to a fixture value so two renders days apart are identical.
if (sample.now) {
  const fixed = Date.parse(sample.now);
  if (Number.isFinite(fixed)) {
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
      static now() { return fixed; }
    };
  }
}
const atom = (initial) => { let v = initial; return { get: () => v, set: (n) => { v = n } } };
const passthrough = (name) => (props) => ({ type: name, props: props || {} });
const sdk = {
  atom, cn: (...values) => values.filter(Boolean).join(' '), haptic() {},
  host: { state: { profile: atom('default') }, navigate() {} },
  ROUTES_AREA: 'routes', SIDEBAR_NAV_AREA: 'sidebar.nav',
  useQuery: (options) => ({
    data: options.queryKey?.[1] === 'profiles' ? sample.profiles : sample.usage,
    error: null, isFetching: false, refetch: () => {}, isLoading: false, isPending: false, status: 'success'
  }),
  useValue: (value) => (value && typeof value.get === 'function' ? value.get() : value)
};
for (const name of ['Badge', 'Button', 'Codicon', 'EmptyState', 'ErrorState', 'ScrollArea', 'Select',
  'SelectContent', 'SelectItem', 'SelectTrigger', 'SelectValue', 'Separator', 'Skeleton']) {
  sdk[name] = passthrough(name);
}
const jsx = (type, props) => (typeof type === 'function' ? type(props || {}) : { type, props: props || {} });
const context = vm.createContext({ Date, Math, Number, String, encodeURIComponent, JSON });
const pluginModule = new vm.SourceTextModule(source, { context });
const namespaces = {
  '@hermes/plugin-sdk': sdk,
  'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
  react: { useState: (initial) => [initial, () => {}], useEffect: () => {}, createElement: jsx }
};
pluginModule.link((specifier) => {
  const values = namespaces[specifier];
  if (!values) throw new Error(`Unexpected import: ${specifier}`);
  return new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
}).then(() => pluginModule.evaluate()).then(() => {
  const contributions = [];
  pluginModule.namespace.default.register({
    register: (contribution) => contributions.push(contribution),
    rest: async () => ({}),
    storage: { get: (key, fallback) => fallback, set: () => {} }
  });
  const page = contributions.find((c) => c.area === 'routes');
  if (!page) throw new Error('Plugin registered no page');
  process.stdout.write(JSON.stringify(page.render()));
}).catch((error) => { console.error(error); process.exit(1); });
"""


def render_tree(plugin: Path, sample: dict[str, Any]) -> Any:
    if shutil.which("node") is None:
        raise SystemExit("node is required to evaluate desktop/plugin.js")
    with tempfile.TemporaryDirectory() as tmp:
        runner, fixture = Path(tmp) / "run.cjs", Path(tmp) / "sample.json"
        runner.write_text(_RUNNER, encoding="utf-8")
        fixture.write_text(json.dumps(sample), encoding="utf-8")
        result = subprocess.run(["node", "--experimental-vm-modules", str(runner), str(plugin), str(fixture)],
                                capture_output=True, text=True, timeout=120)
        if result.returncode != 0:
            raise SystemExit(f"node failed:\n{result.stderr.strip()[:2000]}")
    return json.loads(result.stdout)


def build_html(tree: Any, css: str) -> str:
    return (
        '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">'
        "<title>Quota Deck — page preview</title>\n<style>\n" + css + "\n" + _prelude(LIGHT_PALETTE)
        + '\n</style></head><body><div class="page-scroll" style="height:100vh;overflow:auto">'
        + render_node(tree) + "</div></body></html>\n"
    )


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample", type=Path, required=True,
                        help='JSON: {"profiles": <GET /profiles>, "usage": <GET /usage>, "now": <ISO>}')
    parser.add_argument("--out", type=Path, default=Path("page-preview.html"))
    parser.add_argument("--hermes", type=Path, default=DEFAULT_HERMES)
    parser.add_argument("--css-from", type=Path, help="reuse a built desktop stylesheet")
    parser.add_argument("--profile", default="", help="render one profile (section heading text); default: every pane")
    args = parser.parse_args(argv)

    sample = json.loads(args.sample.read_text(encoding="utf-8"))
    if args.profile:
        # The All-profiles view stacks one named section per enabled profile, both fed by the same
        # /usage response in this harness. Keep the pane whose heading matches and retitle it.
        for row in sample.get("profiles", {}).get("profiles", []):
            row["name"] = args.profile
        usage = sample.setdefault("usage", {})
        usage["profile"] = args.profile
        for row in usage.get("profiles", []):
            row["name"] = args.profile
    css = args.css_from.read_text(encoding="utf-8") if args.css_from else build_css(args.hermes)
    tree = render_tree(REPO / "desktop" / "plugin.js", sample)
    args.out.write_text(build_html(tree, css), encoding="utf-8")
    print(args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
