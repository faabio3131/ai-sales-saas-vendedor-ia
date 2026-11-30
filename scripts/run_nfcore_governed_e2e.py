"""Run both exact runtime loopback qualifications; no production credentials."""
from __future__ import annotations

import argparse
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

NFCORE_SHA = "dcef6466d4f9679c3657ac5f035cad67852b100d"
ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--nfcore", required=True, type=Path)
    parser.add_argument("--journal", action="store_true")
    args = parser.parse_args()
    nf = args.nfcore.resolve()
    assert subprocess.check_output(["git", "-C", str(nf), "rev-parse", "HEAD"],
                                   text=True).strip() == NFCORE_SHA
    assert os.environ.get("NODE_ENV") == "test"
    assert not os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    if args.journal:
        assert os.environ.get("FIRESTORE_EMULATOR_HOST") == "127.0.0.1:8089"
        assert os.environ.get("FIREBASE_PROJECT_ID") == "demo-atendevende-t10"
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(
        str(nf / path) for path in ("src", "tests", "tests/runtime")
    )}
    with tempfile.TemporaryDirectory(prefix="nfcore-consumer-e2e-") as directory:
        base = Path(directory)
        cfg = base / "fixture.json"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        if args.journal:
            source = base / "source.json"
            subprocess.run(["node", "node_modules/tsx/dist/cli.mjs",
                            "scripts/nfcoreGovernedJournalSource.ts", str(source)],
                           cwd=ROOT, check=True, timeout=30)
            fixture = ROOT / "tests/fixtures/nfcore-v1/run_journal_fixture.py"
            extra = ["--source", str(source)]
            test = "tests/nfcoreGovernedJournalE2E.test.ts"
            fixture_env = "NFCORE_GOVERNED_JOURNAL_FIXTURE_FILE"
        else:
            fixture = nf / "tests/runtime/run_governed_fixture.py"
            extra = []
            test = "tests/nfcoreGovernedIntegration.test.ts"
            fixture_env = "NFCORE_GOVERNED_FIXTURE_FILE"
        with (base / "runtime.log").open("wb") as log:
            process = subprocess.Popen(
                [sys.executable, str(fixture), "--output", str(cfg),
                 "--port", str(port), *extra], cwd=nf, env=env,
                stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                for _ in range(360):
                    if process.poll() is not None:
                        raise RuntimeError("synthetic NFCore runtime failed to initialize")
                    if cfg.exists():
                        try:
                            with socket.create_connection(("127.0.0.1", port), timeout=1):
                                break
                        except OSError:
                            pass
                    time.sleep(.25)
                else:
                    raise RuntimeError("synthetic NFCore runtime startup timeout")
                print("NFCORE_REAL_LOOPBACK_READY", flush=True)
                subprocess.run(["node", "node_modules/vitest/vitest.mjs", "run", test,
                                "--reporter=verbose"], cwd=ROOT, check=True, timeout=150,
                               env={**os.environ, fixture_env: str(cfg)})
                print("CROSS_SYSTEM_JOURNAL_PASS" if args.journal else
                      "CROSS_SYSTEM_TRANSPORT_PASS", flush=True)
            finally:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    main()
