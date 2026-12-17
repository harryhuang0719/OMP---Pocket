"""Linux-only end-to-end checks of the operator CLI, run through ./omp-pocket in a temporary HOME.

Run them in the Linux VMs with `bun run linux:e2e`. On any other system every case prints a SKIP line.
"""

import json
import os
import shlex
import signal
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP / "tests"))
import setup  # noqa: E402  (tests/setup.py; it also puts scripts/ on sys.path)

COMMAND, DUMMY = setup.COMMAND, setup.DUMMY
SERVE_EXIT = 5  # seconds for serve to exit after stop has returned


class LinuxE2E(unittest.TestCase):
    # The temporary HOME, the offline cloudflared and the CLI helpers of tests/setup.py, without its cases.
    setUp = setup.Setup.setUp
    run_cli = setup.Setup.run_cli
    configure = setup.Setup.configure

    def linux_only(self, what):
        if sys.platform != "linux":
            print("SKIP " + what + "只在 Linux 上运行")
            self.skipTest("Linux only")

    def free_relay_port(self):
        settings = self.base / "settings.json"
        data = json.loads(settings.read_text())
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            data["relayPort"] = probe.getsockname()[1]
        settings.write_text(json.dumps(data))

    def wait_for(self, path, proc=None):
        end = time.monotonic() + 15
        while not path.exists():
            if proc is not None and proc.poll() is not None:
                self.fail(path.name + " did not appear before the process exited" + self.exit_report(proc))
            self.assertLess(time.monotonic(), end, path.name)
            time.sleep(0.1)

    @staticmethod
    def exited(pid, seconds):
        """Whether process `pid` has exited within `seconds`: gone, or a zombie its new parent has not reaped yet."""
        end = time.monotonic() + seconds
        while True:
            try:
                state = Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()[0]
            except (FileNotFoundError, ProcessLookupError):
                return True
            if state == "Z":
                return True
            if time.monotonic() >= end:
                return False
            time.sleep(0.1)

    def exit_report(self, proc):
        """Exit code, stdout and stderr of a process that has exited, for a failure message."""
        try:
            out, err = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired as e:  # a process it started still holds its pipes
            # The partial output comes as raw bytes even with text=True.
            out, err = (b.decode(errors="replace") if isinstance(b, bytes) else b for b in (e.stdout, e.stderr))
        return f"\nexit code: {proc.returncode}\nstdout:\n{out}\nstderr:\n{err}"

    def test_serve_replaces_itself_and_ends_a_leftover_connector(self):
        self.linux_only("serve 的真 execve 与遗留连接器清理")
        self.configure()
        self.free_relay_port()
        pidfile = self.base / "connector.pid"
        orphan = subprocess.Popen(
            [self.home / ".local/bin/cloudflared", "tunnel", "--config", self.base / "connector.yml",
             "--pidfile", pidfile, "run", "--token-file", self.base / "tunnel.token"],
            cwd=self.base, env={"HOME": str(self.base), "PATH": "/usr/bin:/bin"},
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        self.addCleanup(lambda: orphan.poll() is None and orphan.kill())
        self.wait_for(pidfile, orphan)
        serve = subprocess.Popen([COMMAND, "serve"], cwd=APP, env=self.env, text=True,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            try:
                code = orphan.wait(10)
            except subprocess.TimeoutExpired:
                if serve.poll() is None:
                    raise
                self.fail("serve exited and left the leftover connector running" + self.exit_report(serve))
            self.assertEqual(code, -15)
            self.wait_for(self.base / "control.sock", serve)
            self.assertEqual(json.loads((self.base / "daily.pid.json").read_text())["pid"], serve.pid)
            self.assertEqual(os.readlink(f"/proc/{serve.pid}/cwd"), str(self.base))
            end = time.monotonic() + 10
            while (pidfile.read_text() if pidfile.exists() else "").strip() in ("", str(orphan.pid)):
                if serve.poll() is not None:
                    self.fail("serve exited before its connector wrote " + pidfile.name + self.exit_report(serve))
                self.assertLess(time.monotonic(), end, pidfile.name)
                time.sleep(0.1)
            # The restart line below proves that serve handed POCKET_SUPERVISED=1 to live.ts.
            os.kill(int(pidfile.read_text()), signal.SIGKILL)
            time.sleep(1)
            again = subprocess.run([COMMAND, "serve"], cwd=APP, env=self.env, capture_output=True,
                                   text=True, timeout=24, stdin=subprocess.DEVNULL)
            self.assertEqual(again.returncode, 3, again.stderr)
            self.run_cli("stop")
            if serve.wait(15) != 0:
                self.fail("serve did not exit with 0 after stop" + self.exit_report(serve))
            out, err = serve.communicate(timeout=5)
            self.assertIn("已结束上次遗留的连接器进程。", err)
            self.assertIn("OMP Pocket live ready.", out)
            self.assertIn("Connector exited; restarting in 5 s.", out)
            self.assertNotIn(DUMMY, out + err)
        finally:
            if serve.poll() is None:
                serve.terminate()
                serve.wait(10)

    def test_autostart_and_start_through_a_fake_systemctl(self):
        self.linux_only("systemd 自启的命令行流程")
        if not Path("/run/systemd/system").is_dir():
            print("SKIP 这台 Linux 不是由 systemd 启动的")
            self.skipTest("no systemd")
        self.configure()
        self.free_relay_port()
        fake = self.home / "fake-systemd"
        fake.mkdir()
        log, state, active = self.home / "systemctl.log", self.home / "unit.state", self.home / "unit.active"
        serve_log = self.home / "serve.log"
        q = shlex.quote
        (fake / "systemctl").write_text(f"""#!/bin/sh
printf '%s\\n' "$*" >> {q(str(log))}
case "$*" in
  "--user show --property=Version") echo Version=255;;
  "--user is-enabled omp-pocket.service") s=$(cat {q(str(state))} 2>/dev/null || echo disabled); echo "$s"; test "$s" = enabled;;
  "--user enable omp-pocket.service") echo enabled > {q(str(state))};;
  "--user disable omp-pocket.service") echo disabled > {q(str(state))};;
  "--user is-active omp-pocket.service") cat {q(str(active))} 2>/dev/null || echo inactive;;
  "--user start omp-pocket.service") echo active > {q(str(active))}; setsid {q(str(COMMAND))} serve </dev/null >>{q(str(serve_log))} 2>&1 &;;
esac
""")
        (fake / "loginctl").write_text(f"""#!/bin/sh
printf '%s\\n' "loginctl $*" >> {q(str(log))}
case "$*" in *show-user*) echo no;; *enable-linger*) exit 1;; esac
""")
        for name in ("systemctl", "loginctl"):
            (fake / name).chmod(0o700)
        self.env["PATH"] = str(fake) + ":" + self.env["PATH"]
        failure = serve_pid = None
        try:
            self.assertEqual(self.run_cli("autostart status").splitlines()[0], "disabled")
            on = self.run_cli("autostart on")
            self.assertEqual(on.splitlines()[0], "enabled")
            self.assertIn("sudo loginctl enable-linger $USER", on)
            import linux_service

            self.assertTrue(linux_service.unit_matches(self.home, "/usr/bin/python3", APP))
            self.assertIn("pocket.sock", self.run_cli("start"))
            serve_pid = json.loads((self.base / "daily.pid.json").read_text())["pid"]  # serve execs live.ts in place
            self.assertIn(b"scripts/live.ts", Path(f"/proc/{serve_pid}/cmdline").read_bytes())
            self.assertIn("由 systemd 托管", self.run_cli("autostart status"))
            self.run_cli("stop")
            self.assertEqual(self.run_cli("autostart off").splitlines()[0], "disabled")
            calls = log.read_text().splitlines()
            for earlier, later in (
                ("--user daemon-reload", "--user enable omp-pocket.service"),
                ("--user reset-failed omp-pocket.service", "--user start omp-pocket.service"),
            ):
                self.assertLess(calls.index(earlier), calls.index(later))
            self.assertEqual(calls[-1], "--user disable omp-pocket.service")
            self.assertFalse([c for c in calls if "--now" in c or c.startswith("--user stop")])
            self.assertTrue(linux_service.unit_path(self.home).is_file())
            if serve_log.exists():  # serve's own output, as the serve case checks its out + err
                self.assertNotIn(DUMMY, serve_log.read_text(errors="replace"), serve_log.name)
        except AssertionError as e:
            # The fake is-active says active whatever serve does: serve's own output tells why it did not come up.
            text = serve_log.read_text(errors="replace") if serve_log.exists() else "(no serve.log: systemctl start never ran)\n"
            failure = AssertionError(str(e) + "\nserve log:\n" + text)
            raise failure from e
        except BaseException as e:  # an error rather than a failed assertion: it stays as it is
            failure = e
            raise
        finally:
            # The clean-up never hides the first failure: when the case has failed already, a failing stop is added
            # to that failure's message (printed beside an error); when the case passed, a failing stop fails it.
            try:
                self.run_cli("stop")
            except Exception as e:
                if failure is None:
                    raise
                if isinstance(failure, AssertionError):
                    failure.args = (failure.args[0] + "\nthe final stop failed as well:\n" + str(e),)
                else:
                    print("the final stop failed as well:\n" + str(e), file=sys.stderr)
            # PP-2: what serve wrote while it stopped. stop returns once live.ts has released its sockets, which can be
            # before the process has gone, so the log is read only after serve has exited.
            if serve_pid is not None:
                if not self.exited(serve_pid, SERVE_EXIT):
                    problem = f"serve (pid {serve_pid}) still ran {SERVE_EXIT} s after the final stop; its log is not complete"
                elif DUMMY in serve_log.read_text(errors="replace"):
                    problem = serve_log.name + " has a secret-shaped value after serve exited"
                else:
                    problem = None
                if problem and failure is None:
                    raise AssertionError(problem)
                if problem and isinstance(failure, AssertionError):
                    failure.args = (failure.args[0] + "\n" + problem,)
                elif problem:
                    print(problem, file=sys.stderr)


if __name__ == "__main__":
    unittest.main()
