"""Run the Compute Go router against this Pulse checkout."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


BRIDGE = "TestMedAIPulseSSO/Pulse_HTTP_issuer"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("compute", type=Path, help="MedAI-Compute checkout root")
    server = parser.parse_args().compute.resolve() / "server"
    if not (server / "go.mod").is_file():
        parser.error(f"missing {server / 'go.mod'}")
    issuer = Path(__file__).resolve().parents[1] / "tests" / "compute_sso_bridge.py"
    pattern = "/".join(f"^{name}$" for name in BRIDGE.split("/"))
    result = subprocess.run(
        ["go", "test", "-count=1", "-json", "-run", pattern, "./initialize"],
        cwd=server, env=dict(os.environ, MEDAI_TEST_PULSE_ISSUER=str(issuer)),
        stdout=subprocess.PIPE,
    )
    passed = False
    for line in result.stdout.splitlines():
        event = json.loads(line)
        if "Output" in event:
            sys.stdout.buffer.write(event["Output"].encode())
        if event.get("Test") == BRIDGE and event["Action"] == "pass":
            passed = True
    if result.returncode:
        return result.returncode
    if not passed:
        sys.exit(f"{BRIDGE} skipped or did not run")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
