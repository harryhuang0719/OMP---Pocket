"""Starts live.ts and starts it again after an unexpected exit. Started by selfhost.spawn(), never by hand.

A clean stop ends it. So does a first start that fails, which the command that started it reports, and a
service that keeps failing. With systemd the unit does this work and nothing here runs.
"""

import fcntl
import json
import os
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path

WAIT = 10  # seconds before a restart
LIMIT = 5  # restarts within WINDOW seconds; then it gives up
WINDOW = 600
RECORD = "guard.pid.json"


def say(text):
    try:
        print(time.strftime("%Y-%m-%d %H:%M:%S ") + text, flush=True)
    except OSError:
        pass


def read(path):
    """A small private JSON object, or an empty one."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with open(fd, "rb") as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid():
                return {}
            data = json.loads(f.read(1024))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def answers(path):
    with socket.socket(socket.AF_UNIX) as probe:
        probe.settimeout(2)
        try:
            probe.connect(str(path))
            return True
        except (FileNotFoundError, ConnectionRefusedError):
            return False


def command(pid):
    """The command line of one of this user's processes."""
    ps = shutil.which("ps", path="/bin:/usr/bin")
    if not ps:
        return ""
    done = subprocess.run([ps, "-ww", "-p", str(pid), "-o", "uid=,command="], capture_output=True, text=True, errors="replace")
    uid, _, line = done.stdout.strip().partition(" ")
    return line.strip() if uid == str(os.getuid()) else ""


def stop_waiting(root):
    """Ends the guard of this folder, for a command that stops, starts or replaces Pocket. True when there was one."""
    pid = read(root / RECORD).get("pid")
    # After a restart of the computer the number can belong to any other process.
    ours = lambda: "scripts/guard.py " in (line := command(pid)) and f" {root} " in line
    if type(pid) is not int or pid <= 1 or not ours():
        return False
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return False
    for _ in range(100):
        if not ours():
            break
        time.sleep(0.1)
    return True


class Guard:
    def __init__(self, root, lock, line, clear=None, wait=WAIT):
        self.root, self.lock, self.line, self.clear, self.wait = root, root / lock, line, clear, wait
        self.child = self.last = None
        self.stopping = False

    def record(self, state):
        path = self.root / RECORD
        part = self.root / (RECORD + ".part")
        part.unlink(missing_ok=True)
        with open(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
            json.dump({"pid": os.getpid(), "state": state, "last": self.last}, f)
        os.replace(part, path)

    def forget(self):
        if read(self.root / RECORD).get("pid") == os.getpid():
            (self.root / RECORD).unlink(missing_ok=True)

    def signalled(self, number, _frame):
        if number != signal.SIGHUP:
            self.stopping = True
        if self.child and self.child.returncode is None:
            try:
                os.kill(self.child.pid, number)
            except ProcessLookupError:
                pass

    def pause(self, seconds):
        end = time.monotonic() + seconds
        while not self.stopping and (left := end - time.monotonic()) > 0:
            time.sleep(min(left, 0.2))
        return not self.stopping

    def launch(self):
        self.child = subprocess.Popen(self.line, cwd=self.root, stdin=subprocess.DEVNULL)
        if self.stopping:  # The signal came while there was no process to pass it on to.
            self.child.terminate()

    def ready(self):
        """live.ts writes this file once it answers."""
        return bool(self.child) and read(self.root / "daily.pid.json").get("pid") == self.child.pid

    def relaunch(self):
        """Under the lock of start, stop and setup. False when there is nothing left to do here."""
        with open(self.lock, "a") as lock:
            while True:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if not self.pause(0.5):
                        return False
            if self.stopping:
                return False
            for name in ("control.sock", "pocket.sock"):
                path = self.root / name
                if not os.path.lexists(path):
                    continue
                st = path.lstat()
                if not stat.S_ISSOCK(st.st_mode) or st.st_uid != os.getuid():
                    say(name + " is not a socket of this user. Not restarted.")
                    return False
                if answers(path):
                    say("Another Pocket service is running. Not restarted.")
                    return False
                path.unlink()
            if self.clear:
                self.clear(self.root)
            self.launch()
            for _ in range(150):
                if self.ready() or self.child.poll() is not None or not self.pause(0.1):
                    break
        return True

    def run(self):
        for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(number, self.signalled)
        self.record("running")
        recent = []
        try:
            self.launch()
            while True:
                code = self.child.wait() if self.child else 1
                if self.stopping or code == 0:
                    return 0
                if not recent and not self.ready():
                    return 1
                now = time.monotonic()
                recent = [t for t in recent if now - t < WINDOW] + [now]
                why = signal.Signals(-code).name if code < 0 else f"exit code {code}"
                self.last = int(time.time())
                if len(recent) > LIMIT:
                    say(f"Pocket ended again ({why}). No more restarts.")
                    return 1
                say(f"Pocket ended unexpectedly ({why}). Restart in {self.wait:g} s.")
                self.record("waiting")
                self.child = None
                if not self.pause(self.wait):
                    return 0
                try:
                    if not self.relaunch():
                        return 0
                    self.record("running")
                except (OSError, ValueError, subprocess.SubprocessError) as e:
                    say("Restart failed: " + type(e).__name__)
        finally:
            self.forget()


def main(args):
    wait = WAIT
    if args[:1] == ["--wait"]:
        wait, args = float(args[1]), args[2:]
    root, lock, connectors, dashes, *line = args
    if dashes != "--" or not line or connectors not in ("own", "keep"):
        raise SystemExit(2)
    clear = None
    if connectors == "own":  # live.ts runs the connector itself. A crash leaves it behind.
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import selfhost

        clear = selfhost.end_leftovers
    os.umask(0o077)
    return Guard(Path(root), lock, line, clear, wait).run()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
