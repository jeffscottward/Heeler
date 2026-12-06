#!/usr/bin/env python3
"""Check directory hygiene, Xcode project path resolution, and Swift #filePath depth.

Guards against:
1. Near-duplicate sibling directories (case/separator/plural collisions such as
   `quant-vps/` vs `quantvps/`, or overlapping `fixtures/` vs `testdata/`).
2. Broken or drifted file paths in committed `Heeler.xcodeproj/project.pbxproj`
   and explicit source/resource paths in `project.yml`.
3. Off-by-one `URL(fileURLWithPath: #filePath).deletingLastPathComponent()`
   chains in `Tests/HeelerTests/` after moving test files across subdirectories.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

EXCLUDED_PREFIXES = (
    "Packages/HeelerSSH/Artifacts/",
)

WALK_SKIP_DIRS = frozenset({
    ".git",
    ".build",
    ".ci",
    ".astro",
    ".swiftpm",
    ".wrangler",
    "DerivedData",
    "__pycache__",
    "build",
    "dist",
    "node_modules",
})

OVERLAPPING_BUCKETS: tuple[frozenset[str], ...] = (
    frozenset({"fixtures", "testdata"}),
)


def _normalize_name(name: str) -> str:
    return re.sub(r"[-_.\s]+", "", name.lower())


def _singular_name(name: str) -> str:
    norm = _normalize_name(name)
    if norm.endswith("ies") and len(norm) > 4:
        return norm[:-3] + "y"
    if norm.endswith("s") and not norm.endswith("ss") and len(norm) > 3:
        return norm[:-1]
    return norm


def _tracked_relative_files(root: Path) -> list[str]:
    if (root / ".git").exists():
        result = subprocess.run(
            ["git", "ls-files"],
            cwd=root,
            text=True,
            capture_output=True,
            check=True,
        )
        return [line for line in result.stdout.splitlines() if line]

    files: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in WALK_SKIP_DIRS)
        rel_dir = Path(dirpath).relative_to(root)
        for filename in sorted(filenames):
            rel = (rel_dir / filename).as_posix()
            if rel.startswith("./"):
                rel = rel[2:]
            files.append(rel)
    return files


def check_sibling_directories(root: Path) -> list[str]:
    """Detect near-duplicate or overlapping sibling directory names."""
    files = _tracked_relative_files(root)
    all_dirs: set[str] = set()
    for rel in files:
        if any(rel.startswith(prefix) for prefix in EXCLUDED_PREFIXES):
            continue
        parts = Path(rel).parts[:-1]
        for idx in range(1, len(parts) + 1):
            all_dirs.add("/".join(parts[:idx]))

    children: dict[str, set[str]] = defaultdict(set)
    for directory in all_dirs:
        parent = str(Path(directory).parent)
        parent = "" if parent == "." else parent
        children[parent].add(Path(directory).name)

    problems: list[str] = []
    for parent, names in sorted(children.items()):
        sorted_names = sorted(names)
        location = f"{parent}/" if parent else "<root>"

        by_norm: dict[str, list[str]] = defaultdict(list)
        by_singular: dict[str, list[str]] = defaultdict(list)
        for name in sorted_names:
            by_norm[_normalize_name(name)].append(name)
            by_singular[_singular_name(name)].append(name)

        reported: set[tuple[str, ...]] = set()
        for group in by_norm.values():
            if len(group) > 1:
                key = tuple(group)
                reported.add(key)
                problems.append(
                    f"Near-duplicate sibling directories in {location}: {', '.join(group)}"
                )
        for group in by_singular.values():
            if len(group) > 1:
                key = tuple(group)
                if key not in reported:
                    problems.append(
                        f"Singular/plural sibling directories in {location}: {', '.join(group)}"
                    )

        lower_map = {_normalize_name(name): name for name in sorted_names}
        for overlap in OVERLAPPING_BUCKETS:
            present = sorted(lower_map[key] for key in overlap if key in lower_map)
            if len(present) > 1:
                problems.append(
                    f"Overlapping sibling buckets in {location}: {', '.join(present)}"
                )

    return problems


def _parse_pbxproj_groups_and_refs(pbxproj_text: str) -> tuple[
    str,
    dict[str, dict[str, object]],
    dict[str, dict[str, str]],
]:
    main_match = re.search(r"mainGroup = ([0-9A-F]{24})", pbxproj_text)
    if main_match is None:
        raise ValueError("Could not locate mainGroup in project.pbxproj")
    main_group = main_match.group(1)

    group_sec = re.search(
        r"/\* Begin PBXGroup section \*/(.*?)/\* End PBXGroup section \*/",
        pbxproj_text,
        re.S,
    )
    if group_sec is None:
        raise ValueError("Could not locate PBXGroup section in project.pbxproj")

    groups: dict[str, dict[str, object]] = {}
    group_re = re.compile(
        r"^\t\t([0-9A-F]{24})(?: /\* (.*?) \*/)? = \{\n\t\t\tisa = PBXGroup;(.*?)^\t\t\};",
        re.M | re.S,
    )
    for match in group_re.finditer(group_sec.group(1)):
        gid, comment, body = match.group(1), match.group(2) or "", match.group(3)
        children_m = re.search(r"children = \((.*?)\);", body, re.S)
        children = re.findall(r"([0-9A-F]{24})\b", children_m.group(1)) if children_m else []
        path_m = re.search(r'\bpath = (?:"([^"]+)"|([^;\s]+));', body)
        path_val = (path_m.group(1) or path_m.group(2)) if path_m else None
        src_m = re.search(r'\bsourceTree = (?:"([^"]+)"|([^;\s]+));', body)
        src_val = (src_m.group(1) or src_m.group(2)) if src_m else "<group>"
        groups[gid] = {
            "comment": comment,
            "children": children,
            "path": path_val,
            "sourceTree": src_val,
        }

    ref_sec = re.search(
        r"/\* Begin PBXFileReference section \*/(.*?)/\* End PBXFileReference section \*/",
        pbxproj_text,
        re.S,
    )
    if ref_sec is None:
        raise ValueError("Could not locate PBXFileReference section in project.pbxproj")

    refs: dict[str, dict[str, str]] = {}
    ref_re = re.compile(
        r"^\t\t([0-9A-F]{24})(?: /\* (.*?) \*/)? = \{isa = PBXFileReference;(.*?)\};$",
        re.M,
    )
    for match in ref_re.finditer(ref_sec.group(1)):
        rid, comment, body = match.group(1), match.group(2) or "", match.group(3)
        path_m = re.search(r'\bpath = (?:"([^"]+)"|([^;\s]+));', body)
        path_val = (path_m.group(1) or path_m.group(2)) if path_m else ""
        src_m = re.search(r'\bsourceTree = (?:"([^"]+)"|([^;\s]+));', body)
        src_val = (src_m.group(1) or src_m.group(2)) if src_m else "<group>"
        refs[rid] = {
            "comment": comment,
            "path": path_val,
            "sourceTree": src_val,
        }

    return main_group, groups, refs


def check_xcode_project_paths(root: Path) -> list[str]:
    """Verify every PBXGroup/PBXFileReference path in project.pbxproj resolves on disk."""
    pbx_path = root / "Heeler.xcodeproj" / "project.pbxproj"
    if not pbx_path.is_file():
        return []

    problems: list[str] = []
    pbx_text = pbx_path.read_text(encoding="utf-8")
    main_group, groups, refs = _parse_pbxproj_groups_and_refs(pbx_text)

    resolved_files: set[str] = set()
    visited_groups: set[str] = set()

    def walk_group(gid: str, base: Path) -> None:
        if gid in visited_groups:
            problems.append(f"Cycle detected in PBXGroup graph at {gid}")
            return
        visited_groups.add(gid)
        group = groups.get(gid)
        if group is None:
            problems.append(f"Missing PBXGroup {gid}")
            return
        gpath = group["path"]
        gsource = group["sourceTree"]
        if gsource == "SOURCE_ROOT":
            current = Path(gpath) if gpath else Path()
        elif gpath:
            current = base / str(gpath)
        else:
            current = base

        for cid in group["children"]:  # type: ignore[union-attr]
            if cid in groups:
                walk_group(cid, current)
            elif cid in refs:
                ref = refs[cid]
                st = ref["sourceTree"]
                if st in ("BUILT_PRODUCTS_DIR", "SDKROOT", "DEVELOPER_DIR"):
                    continue
                rpath = ref["path"]
                if st == "SOURCE_ROOT":
                    full_rel = Path(rpath)
                else:
                    full_rel = current / rpath
                norm_rel = full_rel.as_posix()
                resolved_files.add(norm_rel)
                if not (root / full_rel).exists():
                    problems.append(
                        f"Broken PBXFileReference {cid} ({ref['comment']}): "
                        f"resolved to missing path '{norm_rel}'"
                    )
            else:
                problems.append(f"Dangling child ID {cid} in PBXGroup {gid} ({group['comment']})")

    walk_group(main_group, Path())

    # Ensure every tracked Swift source under Sources/ and Tests/HeelerTests/ is mapped at its exact path
    for base_dir in ("Sources", "Tests/HeelerTests"):
        target_dir = root / base_dir
        if not target_dir.is_dir():
            continue
        for swift_file in sorted(target_dir.rglob("*.swift")):
            rel = swift_file.relative_to(root).as_posix()
            if rel not in resolved_files:
                problems.append(
                    f"Swift file '{rel}' is missing from resolved Heeler.xcodeproj/project.pbxproj groups"
                )

    return problems


def check_project_yml_paths(root: Path) -> list[str]:
    """Verify explicit paths and relative source excludes in project.yml exist on disk."""
    yml_path = root / "project.yml"
    if not yml_path.is_file():
        return []

    problems: list[str] = []
    path_re = re.compile(
        r"^(\s*)(?:-\s+path:\s*|-\s+|path:\s*)((?:Sources|Tests|plugin|Packages)(?:/[^\s#]+)?)\s*$"
    )
    excludes_header_re = re.compile(r"^(\s*)excludes:\s*$")
    exclude_item_re = re.compile(r"^(\s*)-\s+([^\s#]+)\s*$")

    current_source_path: Path | None = None
    current_source_indent: int | None = None
    excludes_indent: int | None = None

    for lineno, line in enumerate(yml_path.read_text(encoding="utf-8").splitlines(), 1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))

        if excludes_indent is not None:
            if indent > excludes_indent:
                item_m = exclude_item_re.match(line)
                if item_m and current_source_path is not None:
                    excl = item_m.group(2).strip("'\"")
                    if not (root / current_source_path / excl).exists():
                        problems.append(
                            f"project.yml:{lineno}: missing exclude '{excl}' under '{current_source_path.as_posix()}'"
                        )
                continue
            excludes_indent = None

        if current_source_indent is not None and indent <= current_source_indent:
            current_source_path = None
            current_source_indent = None

        excl_m = excludes_header_re.match(line)
        if excl_m and current_source_path is not None:
            excludes_indent = len(excl_m.group(1))
            continue

        match = path_re.match(line)
        if not match:
            continue
        rel = match.group(2).strip("'\"")
        if not (root / rel).exists():
            problems.append(f"project.yml:{lineno}: missing path '{rel}'")
        if re.match(r"^\s*-\s+path:\s*", line):
            current_source_path = Path(rel)
            current_source_indent = len(match.group(1))
    return problems


def check_swift_filepath_traversals(root: Path) -> list[str]:
    """Verify URL(fileURLWithPath: #filePath).deletingLastPathComponent() chains reach repo root."""
    tests_dir = root / "Tests" / "HeelerTests"
    if not tests_dir.is_dir():
        return []

    problems: list[str] = []
    chain_re = re.compile(
        r"URL\s*\(\s*fileURLWithPath:\s*#filePath\s*\)"
        r"((?:\s*(?://[^\n]*\n\s*)?\.deletingLastPathComponent\(\s*\))+)",
        re.M,
    )
    for swift_file in sorted(tests_dir.rglob("*.swift")):
        text = swift_file.read_text(encoding="utf-8")
        for match in chain_re.finditer(text):
            count = len(re.findall(r"\.deletingLastPathComponent\(\s*\)", match.group(1)))
            resolved = swift_file
            for _ in range(count):
                resolved = resolved.parent
            if not ((resolved / "project.yml").is_file() and (resolved / "README.md").is_file()):
                rel = swift_file.relative_to(root).as_posix()
                lineno = text[: match.start()].count("\n") + 1
                problems.append(
                    f"{rel}:{lineno}: #filePath with {count} deletingLastPathComponent() calls "
                    f"resolves to '{resolved}' instead of repository root '{root}'"
                )
    return problems


def check_repository(root: Path = ROOT) -> list[str]:
    root = root.resolve()
    problems: list[str] = []
    problems.extend(check_sibling_directories(root))
    problems.extend(check_xcode_project_paths(root))
    problems.extend(check_project_yml_paths(root))
    problems.extend(check_swift_filepath_traversals(root))
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="Repository root to check.")
    args = parser.parse_args()
    problems = check_repository(args.root)
    if problems:
        for problem in problems:
            print(f"Directory hygiene check failed: {problem}", file=sys.stderr)
        return 1
    print("Directory hygiene check passed (0 sibling duplicates, valid pbxproj/project.yml paths, valid #filePath depths).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
