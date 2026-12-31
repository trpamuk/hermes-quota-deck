#!/usr/bin/env python3
"""Print one CHANGELOG section body — the release notes ``gh release create`` publishes.

The release workflow pipes this into ``--notes-file`` instead of asking a human to copy the
section by hand, which is how the v1.1.0/v1.2.0/v1.2.1 releases went missing.

Usage:
    python3 scripts/changelog_section.py 1.3.0

Exit codes: 0 = printed, 1 = no such section.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Iterable, Optional

REPO = Path(__file__).resolve().parent.parent

_HEADING = re.compile(r"^##\s+\[(?P<version>[^\]]+)\][^\n]*\n", re.MULTILINE)


def section(changelog: str, version: str) -> Optional[str]:
    """Body of ``## [<version>]`` up to the next ``## [`` heading (``None`` when absent)."""
    headings = list(_HEADING.finditer(changelog))
    for index, match in enumerate(headings):
        if match.group("version") != version:
            continue
        end = headings[index + 1].start() if index + 1 < len(headings) else len(changelog)
        return changelog[match.end():end].strip()
    return None


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", help="CHANGELOG version, e.g. 1.3.0")
    parser.add_argument("--repo", type=Path, default=REPO, help="repository root")
    args = parser.parse_args(argv)

    changelog = (args.repo / "CHANGELOG.md").read_text(encoding="utf-8")
    body = section(changelog, args.version)
    if not body:
        print(f"ERROR: CHANGELOG.md has no [{args.version}] section", file=sys.stderr)
        return 1
    print(body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
