"""Measure the v2 attachment payload and unclean restart using its own isolated fixture."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import tempfile
import time
from unittest import mock

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("checkout", type=Path, help="An original legacy-v2 checkout")
parser.add_argument("--restart", action="store_true", help="Include the approximately 65-second recovery trial")
args = parser.parse_args()
fixture = args.checkout.resolve() / "tests/test_bridge.py"
spec = importlib.util.spec_from_file_location("legacy_fixture", fixture)
v2 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v2)
report = {}
try:
    with tempfile.TemporaryDirectory() as temp:
        logo = Path(temp) / "sample.bin"
        logo.write_bytes(bytes([37]) * 128 * 1024)
        payload_sizes = []
        def capture(method, path, body, **kwargs):
            assert method == "POST" and path == "/enqueue"
            payload_sizes.append(len(body["files"]["logo"]))
            return 200, {"open": True}
        with mock.patch.object(v2.figrun, "ensure_helper", return_value={"pid": 1}), \
             mock.patch.object(v2.figrun, "_req", side_effect=capture), \
             mock.patch.object(v2.figrun, "_wait", return_value={"ok": True, "result": None}):
            for _ in range(200):
                assert v2.figrun.call("return bridge.file('logo').length", file="Audit", attach={"logo": logo})["ok"]
        report.update(attachmentUses=len(payload_sizes), attachmentBase64Bytes=sum(payload_sizes))
    if args.restart:
        os.environ.pop("FIGMA_BRIDGE_SETTLE", None)  # keep the production crash-settle default
        process = v2.start_helper()
        window = None
        try:
            v2.SECRET = (Path(v2.HOME) / "state/plugin-secret").read_text().strip()
            v2.VERSION = v2.figrun.ping()["version"]
            window = v2.Win("Audit", "TestKey")
            assert v2.figrun.call(v2.job(ret="warm"), file="Audit", wait_open=5)["ok"]
            start = time.perf_counter()
            v2.stop_helper(process, signal.SIGKILL)
            process = v2.start_helper()
            assert v2.figrun.call(v2.job(ret="after"), file="Audit", wait_open=90)["ok"]
            report["restartToAnswerMs"] = round((time.perf_counter() - start) * 1000, 1)
        finally:
            if window:
                window.close()
            v2.stop_helper(process)
finally:
    shutil.rmtree(v2.HOME, ignore_errors=True)
print(json.dumps(report))
