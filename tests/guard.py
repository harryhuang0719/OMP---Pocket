"""The process that starts live.ts again after an unexpected exit. Synthetic service and connector only."""

import fcntl
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP / "scripts"))
sys.dont_write_bytecode = True
import guard  # noqa: E402
import selfhost  # noqa: E402

# Behaves like live.ts where it matters here: refuses a leftover socket, reports ready, stops cleanly on SIGTERM.
SERVICE = r"""
import json, os, signal, socket, sys, time
with open("starts", "a") as f: f.write(str(os.getpid()) + "\n")
plan = open("plan").read().split()
n = len(open("starts").read().split())
step = plan[min(n, len(plan)) - 1]
if step == "refuse" or os.path.lexists("control.sock"): sys.exit(1)
s = socket.socket(socket.AF_UNIX); s.bind("control.sock"); os.chmod("control.sock", 0o600); s.listen()
def end(*_):
    os.unlink("control.sock"); sys.exit(0)
signal.signal(signal.SIGTERM, end)
signal.signal(signal.SIGHUP, lambda *_: open("reloaded", "w").close())
with open("next", "w") as f: json.dump({"pid": os.getpid()}, f)
os.rename("next", "daily.pid.json")
if step == "crash": os.unlink("control.sock"); time.sleep(.05); sys.exit(3)
while True: time.sleep(.05)
"""


class Guarding(unittest.TestCase):
    def setUp(self):
        # Short: a socket path holds about 100 characters.
        self.root = Path(tempfile.mkdtemp(prefix="pg-", dir="/tmp")).resolve()
        self.addCleanup(shutil.rmtree, self.root)
        self.root.chmod(0o700)
        (self.root / "service.py").write_text(SERVICE)

    def start(self, plan, wait="0.4"):
        (self.root / "plan").write_text(plan)
        proc = subprocess.Popen(
            [sys.executable, "-I", str(APP / "scripts/guard.py"), "--wait", wait, str(self.root), "operator.lock", "keep",
             "--", sys.executable, "-I", str(self.root / "service.py")],
            cwd=self.root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)

        def end():
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(5)
                except subprocess.TimeoutExpired:
                    proc.kill()
            proc.stdout.close()
        self.addCleanup(end)
        return proc

    def starts(self):
        try:
            return [int(x) for x in (self.root / "starts").read_text().split()]
        except FileNotFoundError:
            return []

    def until(self, check, seconds=8):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if value := check():
                return value
            time.sleep(0.02)
        self.fail("timed out")

    def ready(self, count):
        def check():
            pids = self.starts()
            try:
                return len(pids) == count and json.loads((self.root / "daily.pid.json").read_text())["pid"] == pids[-1] and pids[-1]
            except FileNotFoundError:
                return False
        return self.until(check)

    def test_a_killed_service_starts_again_and_a_clean_stop_does_not(self):
        proc = self.start("run")
        first = self.ready(1)
        os.kill(first, signal.SIGKILL)
        second = self.ready(2)  # the socket the first one left behind did not stop it
        self.assertNotEqual(first, second)
        self.assertTrue(selfhost.connected(self.root / "control.sock"))
        os.kill(second, signal.SIGTERM)
        self.assertEqual(proc.wait(5), 0)
        time.sleep(0.6)
        self.assertEqual(len(self.starts()), 2)
        self.assertFalse((self.root / "guard.pid.json").exists())
        self.assertIn("SIGKILL", proc.stdout.read())

    def test_a_first_start_that_fails_is_reported_at_once(self):
        proc = self.start("refuse", wait="30")
        self.assertNotEqual(proc.wait(5), 0)
        self.assertEqual(len(self.starts()), 1)

    def test_a_crash_loop_ends(self):
        proc = self.start("crash", wait="0.05")
        self.assertNotEqual(proc.wait(15), 0)
        self.assertEqual(len(self.starts()), guard.LIMIT + 1)

    def test_a_restart_that_is_refused_is_tried_again(self):
        self.start("crash refuse run", wait="0.05")
        self.ready(3)

    def test_ending_the_guard_ends_the_service_with_it(self):
        proc = self.start("run")
        pid = self.ready(1)
        proc.send_signal(signal.SIGHUP)
        self.until((self.root / "reloaded").exists)
        self.assertIsNone(proc.poll())
        proc.terminate()
        self.assertEqual(proc.wait(5), 0)
        self.assertRaises(ProcessLookupError, os.kill, pid, 0)
        self.assertEqual(self.starts(), [pid])

    def test_stop_reaches_a_guard_that_waits(self):
        proc = self.start("run", wait="30")
        os.kill(self.ready(1), signal.SIGKILL)
        self.until(lambda: "waiting" in (self.root / "guard.pid.json").read_text())
        self.assertTrue(guard.stop_waiting(self.root))
        self.assertEqual(proc.wait(5), 0)
        self.assertEqual(len(self.starts()), 1)
        self.assertFalse(guard.stop_waiting(self.root))

    def test_it_waits_for_another_operation_and_leaves_a_service_that_already_runs(self):
        proc = self.start("run", wait="0.1")
        first = self.ready(1)
        with open(self.root / "operator.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            os.kill(first, signal.SIGKILL)
            time.sleep(1)
            self.assertEqual(len(self.starts()), 1)
            (self.root / "control.sock").unlink()
            other = socket.socket(socket.AF_UNIX)
            self.addCleanup(other.close)
            other.bind(str(self.root / "control.sock"))
            other.listen()
        self.assertEqual(proc.wait(6), 0)
        self.assertEqual(len(self.starts()), 1)
        self.assertTrue((self.root / "control.sock").exists())

    def test_a_recorded_number_that_now_belongs_to_another_process_is_left_alone(self):
        stranger = subprocess.Popen(["/bin/sleep", "30"])
        self.addCleanup(stranger.wait)
        self.addCleanup(stranger.kill)
        record = self.root / "guard.pid.json"
        for content in (json.dumps({"pid": stranger.pid}), json.dumps({"pid": 1}), json.dumps({"pid": "x"}), "[]", "{"):
            record.write_text(content)
            self.assertFalse(guard.stop_waiting(self.root), content)
        self.assertIsNone(stranger.poll())

    def test_status_reads_the_folder_of_this_installation(self):
        """A managed installation keeps its record elsewhere than a new one."""
        self.assertIsNone(selfhost.restart_note(self.root))
        (self.root / guard.RECORD).write_text(json.dumps({"pid": 1, "state": "running", "last": None}))
        self.assertIsNone(selfhost.restart_note(self.root))
        (self.root / guard.RECORD).write_text(json.dumps({"pid": 1, "state": "running", "last": 1_700_000_000}))
        self.assertIn(time.strftime("%m-%d %H:%M", time.localtime(1_700_000_000)), selfhost.restart_note(self.root))


class Leftovers(unittest.TestCase):
    def test_only_connectors_of_this_profile_are_ended(self):
        root = Path(tempfile.mkdtemp(prefix="pl-", dir="/tmp")).resolve()
        self.addCleanup(shutil.rmtree, root)
        procs = {}
        # Written once and before the first start: a shell that finds its script empty ends at once.
        for program in (root / "cloudflared", root / "caddy", root / "vi"):
            program.write_text("#!/bin/sh\nwhile :; do sleep 0.1; done\n")
            program.chmod(0o700)
        for name, args in {
            "tunnel": ["cloudflared", "tunnel", "--config", str(root / "connector.yml"), "--no-autoupdate"],
            "proxy": ["caddy", "run", "--config", str(root / "private.caddy"), "--adapter", "caddyfile"],
            "other": ["cloudflared", "tunnel", "--config", str(root) + "-other/connector.yml", "run"],
            "editor": ["vi", str(root / "connector.yml")],
        }.items():
            procs[name] = subprocess.Popen([str(root / args[0]), *args[1:]])
        for proc in procs.values():
            self.addCleanup(proc.wait)
            self.addCleanup(proc.kill)
        time.sleep(0.3)
        ended = selfhost.end_leftovers(root)
        self.assertEqual(sorted(ended), sorted([procs["tunnel"].pid, procs["proxy"].pid]))
        self.assertIsNotNone(procs["tunnel"].wait(3))
        self.assertIsNotNone(procs["proxy"].wait(3))
        self.assertIsNone(procs["other"].poll())
        self.assertIsNone(procs["editor"].poll())
        self.assertEqual(selfhost.end_leftovers(root), [])


if __name__ == "__main__":
    unittest.main()
