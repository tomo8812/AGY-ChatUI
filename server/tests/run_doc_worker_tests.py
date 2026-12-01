"""Parallel runner for artifact_doc_worker_test.py using Python stdlib only.

Each test method in DocumentWorkerTest is isolated in its own TemporaryDirectory,
so running test methods concurrently across CPU cores preserves exact test semantics
and failure diagnostics while cutting CI wall-clock time.
"""

from __future__ import annotations

import concurrent.futures
import io
import os
from pathlib import Path
import sys
import time
import unittest


def _discover_test_ids() -> list[str]:
    tests_dir = str(Path(__file__).resolve().parent)
    if tests_dir not in sys.path:
        sys.path.insert(0, tests_dir)
    loader = unittest.TestLoader()
    suite = loader.discover(start_dir=tests_dir, pattern="artifact_doc_worker_test.py")

    ids: list[str] = []

    def walk(node: unittest.TestSuite | unittest.TestCase) -> None:
        if isinstance(node, unittest.TestSuite):
            for child in node:
                walk(child)
        else:
            ids.append(node.id())

    walk(suite)
    return ids


def _run_single(test_id: str) -> tuple[str, bool, bool, float, str]:
    tests_dir = str(Path(__file__).resolve().parent)
    if tests_dir not in sys.path:
        sys.path.insert(0, tests_dir)
    loader = unittest.TestLoader()
    suite = loader.loadTestsFromName(test_id)
    buf = io.StringIO()
    runner = unittest.TextTestRunner(stream=buf, verbosity=1)
    t0 = time.monotonic()
    result = runner.run(suite)
    elapsed = time.monotonic() - t0
    skipped = len(result.skipped) > 0 and result.wasSuccessful()
    return test_id, result.wasSuccessful(), skipped, elapsed, buf.getvalue()


def main() -> int:
    test_ids = _discover_test_ids()
    if not test_ids:
        print("No tests discovered in artifact_doc_worker_test.py", file=sys.stderr)
        return 1

    requested_workers = os.environ.get("AGY_DOC_TEST_WORKERS")
    if requested_workers and requested_workers.isdigit():
        workers = max(1, int(requested_workers))
    else:
        workers = max(1, min(4, os.cpu_count() or 2))

    t_start = time.monotonic()
    passed = 0
    skipped = 0
    failures: list[tuple[str, str]] = []

    with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as pool:
        future_map = {pool.submit(_run_single, tid): tid for tid in test_ids}
        for future in concurrent.futures.as_completed(future_map):
            tid, ok, is_skip, elapsed, output = future.result()
            short_name = tid.rsplit(".", 1)[-1]
            if ok:
                passed += 1
                if is_skip:
                    skipped += 1
                    print(f"SKIP  {short_name} ({elapsed:.2f}s)")
                else:
                    print(f"PASS  {short_name} ({elapsed:.2f}s)")
            else:
                failures.append((tid, output))
                print(f"FAIL  {short_name} ({elapsed:.2f}s)", file=sys.stderr)

    total_elapsed = time.monotonic() - t_start
    if failures:
        print("\n=== FAILURES ===", file=sys.stderr)
        for tid, output in failures:
            print(f"\n--- {tid} ---\n{output}", file=sys.stderr)
        print(
            f"\nFAILED ({len(failures)} failed, {passed} passed, {skipped} skipped) "
            f"in {total_elapsed:.2f}s with {workers} workers",
            file=sys.stderr,
        )
        return 1

    print(
        f"\nRan {len(test_ids)} tests in {total_elapsed:.2f}s "
        f"(workers={workers}, skipped={skipped})\nOK"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
