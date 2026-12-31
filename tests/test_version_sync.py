"""Version-sync gate and release-notes extractor — no release tag, no network.

Three files are bumped by hand (``plugin.yaml``, ``dashboard/manifest.json``, ``CHANGELOG.md``),
so the 1.3.0 tree shipped tagged ``v1.2.1``. These tests pin the gate's verdicts; the first one
runs it against this checkout, so a drifted working copy fails locally before CI sees it.

Run:  python3 -m unittest discover -s tests -v
"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path
from types import ModuleType

REPO = Path(__file__).resolve().parent.parent


def _load(name: str) -> ModuleType:
    """Import ``scripts/<name>.py`` by path (it is not an importable package)."""
    path = REPO / "scripts" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"quota_deck_{name}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sync = _load("check_version_sync")
notes = _load("changelog_section")


class RepositoryVersions(unittest.TestCase):
    def test_repository_versions_agree(self):
        versions = sync.read_versions(REPO)
        self.assertEqual(sorted(versions), ["CHANGELOG.md", "dashboard/manifest.json", "plugin.yaml"])
        self.assertEqual(sync.compare(versions), [], f"version drift in this checkout: {versions}")

    def test_tag_matching_the_tree_passes(self):
        versions = {"plugin.yaml": "1.3.0", "dashboard/manifest.json": "1.3.0", "CHANGELOG.md": "1.3.0"}
        self.assertEqual(sync.compare(versions, "v1.3.0"), [])

    def test_manifest_drift_is_an_error(self):
        versions = {"plugin.yaml": "1.3.0", "dashboard/manifest.json": "1.2.1", "CHANGELOG.md": "1.3.0"}
        problems = sync.compare(versions)
        self.assertEqual(len(problems), 1)
        self.assertIn("version drift", problems[0])
        self.assertIn("1.2.1", problems[0])

    def test_tag_that_disagrees_with_the_tree_is_an_error(self):
        versions = {"plugin.yaml": "1.3.0", "dashboard/manifest.json": "1.3.0", "CHANGELOG.md": "1.3.0"}
        problems = sync.compare(versions, "v1.2.1")
        self.assertEqual(len(problems), 1)
        self.assertIn("tag v1.2.1", problems[0])
        self.assertIn("1.3.0", problems[0])

    def test_missing_changelog_entry_is_an_error(self):
        versions = {"plugin.yaml": "1.3.0", "dashboard/manifest.json": "1.3.0", "CHANGELOG.md": None}
        problems = sync.compare(versions)
        self.assertTrue(any("CHANGELOG.md: no version declared" in problem for problem in problems))


class ReleaseNotes(unittest.TestCase):
    def test_section_stops_at_the_next_entry(self):
        changelog = (
            "## [Unreleased]\n\n"
            "## [1.3.0] - 2026-12-31\n\nbody line\n\n"
            "## [1.2.1] - 2026-12-27\n\nolder\n"
        )
        self.assertEqual(notes.section(changelog, "1.3.0"), "body line")
        self.assertIsNone(notes.section(changelog, "9.9.9"))
