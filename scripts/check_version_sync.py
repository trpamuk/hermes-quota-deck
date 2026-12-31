#!/usr/bin/env python3
"""Version-sync gate: plugin.yaml, dashboard/manifest.json and CHANGELOG.md must agree.

Quota Deck is bumped by hand in three places, so a release drifted them once already: the
1.3.0 tree shipped tagged ``v1.2.1`` while every file said 1.3.0. This gate runs in CI on
every push/PR, and again in the release workflow with ``--tag`` so a tag that disagrees with
the tree can never publish.

Usage:
    python3 scripts/check_version_sync.py
    python3 scripts/check_version_sync.py --tag v1.3.0

Exit codes: 0 = in sync, 1 = drift (or a missing declaration).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Iterable, Optional

REPO = Path(__file__).resolve().parent.parent

_PLUGIN_VERSION = re.compile(r'^version:\s*"?([0-9][^"\s#]*)"?', re.MULTILINE)
# The newest released entry: ``## [1.3.0] - 2026-12-31``. ``## [Unreleased]`` never matches.
_CHANGELOG_ENTRY = re.compile(r"^##\s+\[(\d+\.\d+\.\d+)\]", re.MULTILINE)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def read_versions(repo: Path = REPO) -> dict[str, Optional[str]]:
    """Version each source declares, keyed by the path that declares it (``None`` if absent)."""
    plugin = _PLUGIN_VERSION.search(_read(repo / "plugin.yaml"))
    manifest = json.loads(_read(repo / "dashboard" / "manifest.json"))
    changelog = _CHANGELOG_ENTRY.search(_read(repo / "CHANGELOG.md"))
    return {
        "plugin.yaml": plugin.group(1) if plugin else None,
        "dashboard/manifest.json": manifest.get("version"),
        "CHANGELOG.md": changelog.group(1) if changelog else None,
    }


def compare(versions: dict[str, Optional[str]], tag: Optional[str] = None) -> list[str]:
    """Drift report for one set of version claims — pure, no IO and no environment."""
    problems: list[str] = []
    for source, value in versions.items():
        if not value:
            problems.append(f"{source}: no version declared")
    agreed = sorted({value for value in versions.values() if value})
    if len(agreed) > 1:
        detail = ", ".join(f"{source}={value}" for source, value in versions.items())
        problems.append(f"version drift: {detail}")
    if tag:
        tagged = tag[1:] if tag.startswith("v") else tag
        if not agreed:
            problems.append(f"tag {tag}: no version in the tree to compare against")
        elif tagged not in agreed:
            problems.append(f"tag {tag}: the tag says {tagged}, the tree says {' / '.join(agreed)}")
    return problems


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="release tag to compare against, e.g. v1.3.0")
    parser.add_argument("--repo", type=Path, default=REPO, help="repository root")
    args = parser.parse_args(argv)

    versions = read_versions(args.repo)
    for source, value in versions.items():
        print(f"{source}: {value or '(none)'}")
    problems = compare(versions, args.tag)
    for problem in problems:
        print(f"ERROR: {problem}", file=sys.stderr)
    if problems:
        return 1
    print("version sync: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
