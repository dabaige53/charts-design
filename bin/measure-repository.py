"""Compare tracked source, test files and Markdown in two committed trees."""

import argparse
import json
from pathlib import PurePosixPath
import re
import subprocess


SOURCE_EXTENSIONS = {".cjs", ".css", ".js", ".mjs", ".py", ".rs", ".sh", ".sql", ".ts", ".tsx"}
GENERATED_DIRECTORIES = ("dist/", "docs/design-canvas/", "docs/design-system/")
RUST_TEST = re.compile(rb"^\s*#\[(?:tokio::)?test(?:\b|\()", re.MULTILINE)


def inventory(ref: str) -> dict[str, int]:
    files = subprocess.check_output(["git", "ls-tree", "-rz", ref])
    counts = {"sourceLines": 0, "testFiles": 0, "markdownFiles": 0}
    with subprocess.Popen(
        ["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as blobs:
        assert blobs.stdin is not None and blobs.stdout is not None
        for entry in files.split(b"\0"):
            if not entry:
                continue
            metadata, filename = entry.split(b"\t", 1)
            _, kind, sha = metadata.split()
            name = filename.decode()
            path = PurePosixPath(name)
            if kind != b"blob":
                continue
            if path.suffix.lower() == ".md":
                counts["markdownFiles"] += 1
            if path.suffix not in SOURCE_EXTENSIONS or name.startswith(GENERATED_DIRECTORIES):
                continue
            blobs.stdin.write(sha + b"\n")
            blobs.stdin.flush()
            size = int(blobs.stdout.readline().split()[-1])
            content = blobs.stdout.read(size)
            blobs.stdout.read(1)
            js_test = ".test." in path.name or ".spec." in path.name
            rust_test = path.suffix == ".rs" and RUST_TEST.search(content)
            python_test = path.suffix == ".py" and path.name.startswith("test_")
            if js_test or rust_test or python_test:
                counts["testFiles"] += 1
            if "tests" not in path.parts and not (js_test or python_test):
                counts["sourceLines"] += len(content.splitlines())
        blobs.stdin.close()
        if blobs.wait() != 0:
            raise RuntimeError("git cat-file failed")
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline")
    parser.add_argument("current", nargs="?", default="HEAD")
    args = parser.parse_args()
    baseline, current = inventory(args.baseline), inventory(args.current)
    reductions = {
        metric: round(100 * (baseline[metric] - value) / baseline[metric], 3)
        for metric, value in current.items()
    }
    print(json.dumps({"baseline": baseline, "current": current, "reductionPct": reductions}, indent=2))


if __name__ == "__main__":
    main()
