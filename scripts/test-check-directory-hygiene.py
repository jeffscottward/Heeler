#!/usr/bin/env python3
"""Unit tests for scripts/check-directory-hygiene.py."""

from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("check-directory-hygiene.py")
SPEC = importlib.util.spec_from_file_location("check_directory_hygiene", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
HYGIENE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HYGIENE)


def _write(path: Path, text: str = "") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


MINIMAL_PBXPROJ = """// !$*UTF8*$!
{
\tobjects = {
/* Begin PBXFileReference section */
\t\t111111111111111111111111 /* App.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = App.swift; sourceTree = "<group>"; };
\t\t222222222222222222222222 /* AppTests.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppTests.swift; sourceTree = "<group>"; };
/* End PBXFileReference section */
/* Begin PBXGroup section */
\t\tAAAAAAAAAAAAAAAAAAAAAAAA = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tBBBBBBBBBBBBBBBBBBBBBBBB /* Sources */,
\t\t\t\tCCCCCCCCCCCCCCCCCCCCCCCC /* Tests */,
\t\t\t);
\t\t\tsourceTree = "<group>";
\t\t};
\t\tBBBBBBBBBBBBBBBBBBBBBBBB /* Sources */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t111111111111111111111111 /* App.swift */,
\t\t\t);
\t\t\tpath = Sources;
\t\t\tsourceTree = "<group>";
\t\t};
\t\tCCCCCCCCCCCCCCCCCCCCCCCC /* Tests */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\tDDDDDDDDDDDDDDDDDDDDDDDD /* HeelerTests */,
\t\t\t);
\t\t\tpath = Tests;
\t\t\tsourceTree = "<group>";
\t\t};
\t\tDDDDDDDDDDDDDDDDDDDDDDDD /* HeelerTests */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t222222222222222222222222 /* AppTests.swift */,
\t\t\t);
\t\t\tpath = HeelerTests;
\t\t\tsourceTree = "<group>";
\t\t};
/* End PBXGroup section */
/* Begin PBXProject section */
\t\tEEEEEEEEEEEEEEEEEEEEEEEE /* Project object */ = {
\t\t\tisa = PBXProject;
\t\t\tmainGroup = AAAAAAAAAAAAAAAAAAAAAAAA;
\t\t};
/* End PBXProject section */
\t};
}
"""


class DirectoryHygieneTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        _write(self.root / "README.md", "# Test\n")
        _write(self.root / "project.yml", "sources:\n  - Sources/App.swift\n")
        _write(self.root / "Sources/App.swift", "struct App {}\n")
        _write(
            self.root / "Tests/HeelerTests/AppTests.swift",
            "let root = URL(fileURLWithPath: #filePath)\n"
            "    .deletingLastPathComponent()\n"
            "    .deletingLastPathComponent()\n"
            "    .deletingLastPathComponent()\n",
        )
        _write(self.root / "Heeler.xcodeproj/project.pbxproj", MINIMAL_PBXPROJ)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_clean_repository_passes(self) -> None:
        self.assertEqual(HYGIENE.check_repository(self.root), [])

    def test_rejects_near_duplicate_sibling_directories(self) -> None:
        _write(self.root / "infra/quant-vps/a.txt", "a")
        _write(self.root / "infra/quantvps/b.txt", "b")
        problems = HYGIENE.check_sibling_directories(self.root)
        self.assertTrue(any("Near-duplicate sibling directories in infra/" in p for p in problems))

    def test_rejects_singular_plural_sibling_directories(self) -> None:
        _write(self.root / "docs/guide/a.md", "a")
        _write(self.root / "docs/guides/b.md", "b")
        problems = HYGIENE.check_sibling_directories(self.root)
        self.assertTrue(any("Singular/plural sibling directories in docs/" in p for p in problems))

    def test_rejects_overlapping_fixtures_and_testdata(self) -> None:
        _write(self.root / "scripts/fixtures/a.py", "a")
        _write(self.root / "scripts/testdata/b.log", "b")
        problems = HYGIENE.check_sibling_directories(self.root)
        self.assertTrue(any("Overlapping sibling buckets in scripts/" in p for p in problems))

    def test_detects_missing_pbxproj_resolved_file(self) -> None:
        (self.root / "Sources/App.swift").unlink()
        problems = HYGIENE.check_xcode_project_paths(self.root)
        self.assertTrue(any("Broken PBXFileReference" in p and "Sources/App.swift" in p for p in problems))

    def test_detects_unmapped_swift_file_on_disk(self) -> None:
        _write(self.root / "Sources/Extra.swift", "struct Extra {}\n")
        problems = HYGIENE.check_xcode_project_paths(self.root)
        self.assertTrue(any("Sources/Extra.swift" in p and "missing from resolved" in p for p in problems))

    def test_detects_missing_project_yml_path(self) -> None:
        _write(self.root / "project.yml", "sources:\n  - Sources/Missing.swift\n")
        problems = HYGIENE.check_project_yml_paths(self.root)
        self.assertTrue(any("Sources/Missing.swift" in p for p in problems))

    def test_validates_project_yml_relative_excludes(self) -> None:
        _write(self.root / "Sources/Resources/Notices/info.txt", "ok")
        _write(
            self.root / "project.yml",
            "sources:\n"
            "  - path: Sources\n"
            "    excludes:\n"
            "      - Resources/Notices\n",
        )
        self.assertEqual(HYGIENE.check_project_yml_paths(self.root), [])
        _write(
            self.root / "project.yml",
            "sources:\n"
            "  - path: Sources\n"
            "    excludes:\n"
            "      - Resources/MissingDir\n",
        )
        problems = HYGIENE.check_project_yml_paths(self.root)
        self.assertTrue(any("Resources/MissingDir" in p for p in problems))

    def test_detects_off_by_one_filepath_depth(self) -> None:
        _write(
            self.root / "Tests/HeelerTests/Nested/DeepTests.swift",
            "let root = URL(fileURLWithPath: #filePath)\n"
            "    .deletingLastPathComponent()\n"
            "    .deletingLastPathComponent()\n"
            "    .deletingLastPathComponent()\n",
        )
        problems = HYGIENE.check_swift_filepath_traversals(self.root)
        self.assertTrue(any("DeepTests.swift" in p and "deletingLastPathComponent" in p for p in problems))

if __name__ == "__main__":
    unittest.main()
