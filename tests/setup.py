"""Local onboarding smoke test. Uses a temporary HOME and an offline connector."""

import http.client
import json
import os
import pty
import select
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

APP = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP / "scripts"))
import selfhost

# This is deliberately invalid, even if a test accidentally runs the real connector.
DUMMY = "eyJ" + "x" * 90
HOST = "desk.pocket.internal"
COMMAND = APP / "omp-pocket"


def scratch_root(platform=sys.platform):
    """Real directory for test files: macOS keeps /tmp as a symlink, so use its target there."""
    return "/private/tmp" if platform == "darwin" else os.path.realpath(tempfile.gettempdir())


class Intake(unittest.TestCase):
    def test_only_one_local_folder_after_explicit_opt_in(self):
        import intake
        with tempfile.TemporaryDirectory(dir=scratch_root()) as tmp:
            home=Path(tmp).resolve()
            data=home / ".local/share/omp-pocket"
            data.mkdir(parents=True,mode=0o700)
            doc=home / "Library/Mobile Documents/iCloud~is~workflow~my~workflows/Documents"
            doc.mkdir(parents=True,mode=0o700)
            drop=doc / intake.NAME
            flag=data / "intake-v1.json"
            def call(arg,platform="darwin"):
                with patch('builtins.print'):
                    return intake.configure(home,platform,[arg],lambda zh,en:en)
            self.assertEqual(call("status"),0)
            self.assertFalse(drop.exists())
            with self.assertRaises(ValueError):
                call("on","linux")
            self.assertEqual(call("on"),0)
            self.assertTrue(drop.is_dir())
            self.assertEqual(flag.stat().st_mode & 0o777,0o600)
            self.assertEqual(call("status"),0)
            old=doc / "previous"
            (drop / "original.txt").write_text("test")
            drop.rename(old)
            drop.mkdir()
            with self.assertRaises(ValueError):
                call("on")
            self.assertEqual(call("off"),0)
            self.assertFalse(flag.exists())
            self.assertEqual((old/"original.txt").read_text(),"test")
            drop.rmdir()
            drop.symlink_to(old)
            with self.assertRaises(ValueError):
                call("on")
            self.assertFalse(flag.exists())


class Setup(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=scratch_root(), prefix="opk-install-")
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.base = self.home / ".config/omp-pocket"
        self.env = {
            "HOME": str(self.home),
            "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            "LANG": "en_US.UTF-8",
            "OMP_POCKET_LANG": "zh",
        }
        binaries = self.home / ".local/bin"
        binaries.mkdir(parents=True)
        for tool in ("bun", "omp", "tmux"):
            (binaries / tool).symlink_to(shutil.which(tool) or selfhost.tool(tool))
        cf = binaries / "cloudflared"
        cf.write_text("""#!/bin/sh
case "$*" in
  --version) echo 'offline test connector'; exit 0;;
  *--help*) echo '--token-file'; exit 0;;
esac
test "$HOME" = "$PWD" || exit 1
test -z "$TUNNEL_TOKEN" || exit 2
printf '%s\\n' "$@" > args
while [ "$#" -gt 0 ]; do
  case "$1" in
    --pidfile) pidfile="$2";;
    --token-file) tokenfile="$2";;
  esac
  shift
done
test "$tokenfile" = "$HOME/tunnel.token" && test -s "$tokenfile" || exit 3
echo $$ > "$pidfile"
# Keep this argv in /proc/<pid>/cmdline: serve recognizes a leftover connector by it.
i=0
while [ "$i" -lt 80 ]; do /bin/sleep 1; i=$((i + 1)); done
""")
        cf.chmod(0o700)

    def run_cli(self, action, success=True):
        r = subprocess.run(
            [COMMAND, *action.split()],
            check=False,
            cwd=APP,
            env=self.env,
            text=True,
            timeout=24,
            capture_output=True,
            stdin=subprocess.DEVNULL,
        )
        self.assertEqual(r.returncode == 0, success, r.stdout + r.stderr)
        self.assertNotIn(DUMMY, r.stdout + r.stderr)
        return r.stdout

    def configure(self, discover="", confirm="yes", token=DUMMY):
        # The hidden token must be entered only after the terminal disables echo.
        master, slave = pty.openpty()
        with subprocess.Popen(
            [COMMAND, "setup"],
            cwd=APP,
            env=self.env,
            start_new_session=True,
            stdout=slave,
            stderr=slave,
            stdin=slave,
        ) as proc:
            try:
                log = b""
                prompts = [
                    "Pocket 子域名",
                    "Zero Trust",
                    "Access 放行",
                    "Access 应用",
                    "允许列出",
                    "Tunnel 令牌",
                    "输入 yes",
                ]
                if selfhost.interface_language(self.env) == "en":
                    prompts = ["Pocket subdomain", "Zero Trust", "Allowed Access email",
                               "Access application AUD", "List live and saved",
                               "Tunnel token", "Type yes"]
                inputs = [HOST, "desk-team", "reader@example.invalid", "a" * 64, discover, token, confirm]
                for prompt, value in zip(prompts, inputs):
                    end = time.monotonic() + 12
                    buf = b""
                    while prompt.encode() not in buf or "› ".encode() not in buf:
                        self.assertTrue(time.monotonic() < end and proc.poll() is None, prompt)
                        if select.select([master], [], [], 0.1)[0]:
                            buf += os.read(master, 16384)
                    log += buf
                    os.write(master, value.encode() + b"\n")
                # Read on until the process exits. On macOS /bin/sh (bash 3.2) opens the
                # terminal named by stdin, so the pty becomes the session's controlling
                # terminal, and the kernel holds the exit until that output is read.
                end = time.monotonic() + 5
                while proc.poll() is None:
                    self.assertTrue(time.monotonic() < end, "exit")
                    if select.select([master], [], [], 0.1)[0]:
                        log += os.read(master, 16384)
                self.assertEqual(proc.wait(5), 0 if confirm == "yes" else 1)
                self.assertNotIn(DUMMY.encode(), log)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                os.close(master)
                os.close(slave)

    def test_documented_standalone_versions(self):
        for value in ("omp/19.6.1", "omp/19.7.0", "19.7.0 (standalone)", "omp/19.8.6", "omp/19.8.15", "omp/19.8.16"):
            self.assertTrue(selfhost.known_omp_version(value))
        for value in ("19.7.1", "omp/19.7.0-beta.1", "19.6.10", "unrecognized"):
            self.assertFalse(selfhost.known_omp_version(value))
        for name in ("INSTALL.md", "INSTALL.en.md"):
            guide = (APP / "docs" / name).read_text()
            for version in selfhost.TESTED_OMP:
                self.assertIn(version, guide)

    def test_english_wizard_and_override(self):
        self.assertEqual(selfhost.interface_language({"LANG": "zh_Hant_TW.UTF-8"}), "zh")
        self.assertEqual(selfhost.interface_language({"LANG": "zh_CN", "LC_MESSAGES": "en_GB"}), "en")
        self.assertEqual(selfhost.interface_language({"LANG": "en", "OMP_POCKET_LANG": "zh"}), "zh")
        del self.env["OMP_POCKET_LANG"]
        self.assertIn("device ID", self.run_cli("help"))
        self.assertIn("Never pipe", self.run_cli("setup", False))
        self.configure(confirm="no")
        settings = self.base / "settings.json"
        self.assertFalse(settings.exists())
        self.configure()
        data = json.loads(settings.read_text())
        self.assertNotIn(DUMMY, settings.read_text())
        self.assertFalse(data["discoverMac"])
        reply = self.run_cli("address")
        self.assertLess(reply.index("Add to Home Screen"), reply.index("Request device code"))
        self.assertNotRegex(reply, r"[\u4e00-\u9fff]")
        self.env["OMP_POCKET_LANG"] = "zh"
        self.assertIn("添加到主屏幕", self.run_cli("address"))
        self.assertEqual(data, json.loads(settings.read_text()))
        self.env["LANG"] = "zh_CN.UTF-8"
        self.env["OMP_POCKET_LANG"] = "en"
        self.assertIn("Request device code", self.run_cli("address"))

    def test_new_mac(self):
        self.assertIn("OMP Pocket 2.12.0", self.run_cli("--version"))
        self.assertIn("setup", self.run_cli("status", False))
        self.assertIn("setup", self.run_cli("native", False))
        self.assertIn("请直接在终端运行 ./omp-pocket setup，不要用管道传入令牌。", self.run_cli("setup", False))
        self.configure(confirm="no")
        settings = self.base / "settings.json"
        token = self.base / "tunnel.token"
        self.assertFalse(settings.exists() or token.exists())
        self.configure()
        for path in (self.base, settings, token):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o700 if path.is_dir() else 0o600)
        self.assertNotIn(DUMMY, settings.read_text())
        self.assertEqual(token.read_text(), DUMMY)
        data = json.loads(settings.read_text())
        self.assertFalse(data["discoverMac"])
        self.assertEqual(data["site"], {"host": HOST, "team": "desk-team"})
        instructions = self.run_cli("address")
        self.assertIn("https://" + HOST + "/", instructions)
        self.assertIn("作为网页 App 打开", instructions)
        self.assertLess(instructions.index("添加到主屏幕"), instructions.index("申请设备编号"))
        self.assertIn("./omp-pocket pair", instructions)
        # Never compete with a running user's default relay.
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            data["relayPort"] = probe.getsockname()[1]
            settings.write_text(json.dumps(data))
            self.assertIn("端口", self.run_cli("start", False))
        token.chmod(0o644)
        self.assertIn("权限", self.run_cli("start", False))
        token.chmod(0o600)
        try:
            self.assertIn("pocket.sock", self.run_cli("start"))
            status = self.run_cli("status")
            self.assertIn("未绑定", status)
            # Keep-awake is a Mac feature; elsewhere /state and status leave it out.
            if selfhost.SYSTEM == "darwin":
                self.assertIn("长任务保活  待命", status)
            else:
                self.assertNotIn("长任务保活", status)
            self.assertIn("隔离工作区", self.run_cli("native"))
            self.run_cli("native on", False)
            folder = self.home / "Demo-Pocket"
            folder.mkdir(mode=0o700)
            self.assertIn("尚无目录", self.run_cli("project list"))
            menu = json.loads(self.run_cli(f"project add {folder} --name 示例 --skill code-review --new-only --json"))
            self.assertFalse(menu["enabled"])
            self.assertEqual(len(menu["projects"]), 1)
            proj = menu["projects"][0]
            self.assertEqual(proj["root"], str(folder))
            self.assertEqual(proj["skills"], ["code-review"])
            self.assertIn("已登记", self.run_cli(f"project add {folder} --new-only", False))
            self.assertEqual(json.loads(self.run_cli("project list --json")),menu)
            self.assertIn("尚无目录", self.run_cli("project remove " + proj["id"]))
            self.assertTrue(folder.is_dir())
            self.assertFalse(list(folder.iterdir()))
            if os.environ.get("POCKET_TEST_MENU") == "1":
                binary = self.home / "menu-test"
                subprocess.run(["swiftc", "-parse-as-library", "-warnings-as-errors",
                    APP / "macos/Language.swift", APP / "macos/Projects.swift", APP / "tests/menu-client.swift",
                    "-o", binary], check=True, timeout=90)
                subprocess.run([binary, APP, self.home], env=self.env,check=True,timeout=25)
                self.assertIn("尚无目录", self.run_cli("project list"))
            args = (self.base / "args").read_text().splitlines()
            self.assertEqual(args[-2:], ["--token-file", str(token)])
            self.assertNotIn(DUMMY, " ".join(args))
            self.assertNotIn("control.sock", " ".join(args))
            first = (self.base / "daily.pid.json").read_bytes()
            connector = (self.base / "connector.pid").read_bytes()
            self.run_cli("login")
            self.assertEqual(first, (self.base / "daily.pid.json").read_bytes())
            self.assertEqual(connector, (self.base / "connector.pid").read_bytes())
            # Killed, it comes back by itself, with one connector.
            self.assertNotIn("自动重启", self.run_cli("status"))
            os.kill(json.loads(first)["pid"], signal.SIGKILL)
            for _ in range(300):
                time.sleep(0.1)
                if (self.base / "daily.pid.json").read_bytes() != first and selfhost.connected(self.base / "control.sock"):
                    break
            self.assertRaises(ProcessLookupError, os.kill, int(connector), 0)
            self.assertIn("自动重启", self.run_cli("status"))
            self.assertEqual(len(selfhost.leftovers(self.base)), 1)
            # Stopped while it waits, it stays stopped.
            os.kill(json.loads((self.base / "daily.pid.json").read_text())["pid"], signal.SIGKILL)
            record = self.base / "guard.pid.json"
            for _ in range(50):
                if "waiting" in record.read_text():
                    break
                time.sleep(0.1)
            keeper = json.loads(record.read_text())["pid"]
            self.assertIn("已停止", self.run_cli("stop"))
            self.assertRaises(ProcessLookupError, os.kill, keeper, 0)
            self.assertFalse(record.exists())
            self.assertEqual(selfhost.leftovers(self.base), [])
            self.run_cli("start")
            self.assertEqual(len(selfhost.leftovers(self.base)), 1)
            self.assertIn("申请设备编号", self.run_cli("pair"))
            self.run_cli("reject")
            self.run_cli("revoke")
            for path in ("control.sock", "pocket.sock"):
                self.assertEqual(stat.S_IMODE((self.base / path).stat().st_mode), 0o600)
            with socket.socket(socket.AF_UNIX) as s:
                s.settimeout(4)
                s.connect(str(self.base / "pocket.sock"))
                s.sendall(f"GET / HTTP/1.1\r\nHost: {HOST}\r\nConnection: close\r\n\r\n".encode())
                res = http.client.HTTPResponse(s)
                res.begin()
                self.assertEqual(res.status, 403)
            self.run_cli("stop")
            self.assertFalse((self.base / "pocket.sock").exists())
            self.configure(discover="y", token="")
            self.assertTrue(json.loads(settings.read_text())["discoverMac"])
            marker = self.base / "native-new.enabled"
            self.assertFalse(marker.exists())
            self.assertIn("原生 OMP", self.run_cli("native on"))
            self.assertEqual(stat.S_IMODE(marker.stat().st_mode), 0o600)
            self.assertIn("原生 OMP", self.run_cli("native status"))
            self.assertIn("隔离工作区", self.run_cli("native off"))
            self.assertFalse(marker.exists())
            marker.symlink_to(token)
            self.run_cli("native on", False)
            self.run_cli("native off", False)
            self.assertTrue(marker.is_symlink())
            marker.unlink()
            self.assertEqual(token.read_text(), DUMMY)
            self.run_cli("start")
            self.assertIn("已注册", self.run_cli("status"))
            self.assertIn("隔离工作区", self.run_cli("status"))
            self.run_cli("native on")
            label = "Mac" if sys.platform == "darwin" else "WSL2" if any(x in os.uname().release.lower() for x in ("microsoft", "wsl")) else "Linux"
            self.assertIn(label + " 原生", self.run_cli("status"))
            self.run_cli("native off")
            self.assertIn("隔离工作区", self.run_cli("status"))
            if sys.platform == "darwin":
                self.run_cli("menu-stop")
                for socket_name in ("pocket.sock", "control.sock"):
                    self.assertFalse((self.base / socket_name).exists())
                self.assertTrue(settings.exists() and token.exists())
                self.run_cli("start")
                self.assertIn("已注册", self.run_cli("status"))
        finally:
            self.run_cli("stop")
        self.assertTrue(settings.exists() and token.exists())
        self.assertFalse((self.base / "control.sock").exists())

    def test_check_never_follows_redirect_or_accepts_an_open_site(self):
        data = {"site": {"host": HOST, "team": "desk-team"}}

        def state():
            return {"enrolled": False, "connector": "registered"}

        with (
            patch("builtins.print"),
            patch.object(selfhost, "connected", return_value=True),
            patch.object(selfhost.http.client, "HTTPSConnection") as client,
        ):
            web = client.return_value
            res = web.getresponse.return_value
            url = "https://desk-team.cloudflareaccess.com/cdn-cgi/access/login/" + HOST
            res.status, res.getheader.return_value = 302, url
            self.assertEqual(selfhost.check(state, data), 0)
            web.request.assert_called_once_with("GET", "/", headers={"Accept": "text/html"})
            for status, location in [
                (200, ""),
                (403, ""),
                (302, url.replace("https:", "http:")),
                (302, url.replace("desk-team.", "other.")),
                (302, url.replace("com/", "com.evil/")),
            ]:
                res.status, res.getheader.return_value = status, location
                with self.assertRaises(ValueError):
                    selfhost.check(state, data)

    def test_protect_private_install(self):
        existing = self.home / ".config/other-profile/omp-pocket"
        existing.mkdir(parents=True, mode=0o700)
        self.assertIn("原有部署", self.run_cli("setup", False))
        self.assertFalse(self.base.exists())
        self.assertEqual(list(existing.iterdir()), [])


    def test_preserve_unclaimed_local_data(self):
        store = self.home / ".local/share/omp-pocket"
        store.mkdir(parents=True, mode=0o700,exist_ok=True)
        record = store / "sessions.json"
        record.write_text("[]")
        self.assertIn("原有部署", self.run_cli("setup", False))
        self.assertEqual(record.read_text(), "[]")
        self.assertFalse(self.base.exists())


class Scratch(unittest.TestCase):
    def test_scratch_root_by_platform(self):
        self.assertEqual(scratch_root("darwin"), "/private/tmp")
        self.assertEqual(scratch_root("linux"), os.path.realpath(tempfile.gettempdir()))
        self.assertEqual(os.path.realpath(scratch_root()), scratch_root())


LAUNCH_PROBE = """import json, os, sys
print(json.dumps({"pid": os.getpid(), "argv": sys.argv[1:], "file": __file__,
                  "isolated": sys.flags.isolated, "executable": sys.executable}))
"""
DARWIN_PYTHONS = ("/opt/homebrew/bin/python3", "/usr/local/bin/python3")
LINUX_PYTHONS = ("/usr/bin/python3", "/usr/local/bin/python3")
HIDE_HOMEBREW_PYTHON = '(version 1)(allow default)(deny file-read* (subpath "/opt/homebrew") (subpath "/usr/local"))'


def launcher_python():
    """The interpreter omp-pocket has to choose on this machine."""
    if sys.platform == "darwin":
        return next(p for p in DARWIN_PYTHONS if os.access(p, os.X_OK))
    new_enough = "import sys; sys.exit(sys.version_info < (3, 10))"
    return next(
        p
        for p in LINUX_PYTHONS
        if os.access(p, os.X_OK) and subprocess.run([p, "-I", "-c", new_enough]).returncode == 0
    )


class Launcher(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=scratch_root(), prefix="opk-launch-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = self.root / "app dir"
        (self.app / "scripts").mkdir(parents=True)
        shutil.copy2(COMMAND, self.app / "omp-pocket")
        self.link = self.root / "link dir" / "omp pocket"
        self.link.parent.mkdir()
        self.link.symlink_to("../app dir/omp-pocket")
        self.env = {"HOME": str(self.root), "PATH": "/usr/bin:/bin"}

    def launch(self, *args, uname=None):
        env = dict(self.env)
        if uname:
            fake = self.root / "fake bin"
            fake.mkdir()
            (fake / "uname").write_text(f"#!/bin/sh\necho {uname}\n")
            (fake / "uname").chmod(0o755)
            env["PATH"] = f"{fake}:/usr/bin:/bin"
        return subprocess.run([self.link, *args], env=env, capture_output=True, text=True, timeout=20)

    def test_launcher_follows_symlink_with_spaces(self):
        (self.app / "scripts/pocket.py").write_text(LAUNCH_PROBE)
        with subprocess.Popen(
            [self.link, "a b", "", "c"], env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True
        ) as proc:
            try:
                out, err = proc.communicate(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()  # a launcher that blocks fails the test instead of hanging the suite
                try:
                    out, err = proc.communicate(timeout=5)
                except subprocess.TimeoutExpired as e:  # a process it started still holds the pipes
                    out, err = (b.decode(errors="replace") if isinstance(b, bytes) else b or "" for b in (e.stdout, e.stderr))
                self.fail(f"the launcher did not exit within 20 s\nstdout:\n{out}\nstderr:\n{err}")
        self.assertEqual(proc.returncode, 0, err)
        seen = json.loads(out)
        self.assertEqual(seen["pid"], proc.pid)
        self.assertEqual(seen["argv"], ["a b", "", "c"])
        self.assertEqual(seen["file"], str(self.app / "scripts/pocket.py"))
        self.assertEqual(seen["isolated"], 1)
        self.assertEqual(os.path.realpath(seen["executable"]), os.path.realpath(launcher_python()))

    def test_real_cli_version_through_symlink_with_spaces(self):
        shutil.copytree(APP / "scripts", self.app / "scripts", dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("__pycache__"))
        shutil.copy2(APP / "package.json", self.app / "package.json")
        version = json.loads((APP / "package.json").read_text())["version"]
        r = self.launch("--version")
        self.assertEqual((r.returncode, r.stdout), (0, f"OMP Pocket {version}\n"), r.stderr)

    def test_launcher_refuses_other_systems(self):
        r = self.launch("--version", uname="FreeBSD")
        self.assertEqual(
            (r.returncode, r.stdout, r.stderr),
            (1, "", "暂不支持这个系统（FreeBSD）。OMP Pocket 只支持 macOS 和 Ubuntu（含 WSL）。\n"),
        )

    def test_darwin_branch_text_is_unchanged(self):
        text = COMMAND.read_text()
        self.assertTrue(text.startswith("#!/bin/sh\nset -eu\n"))
        self.assertNotIn("\r", text)
        self.assertIn("  for python in /opt/homebrew/bin/python3 /usr/local/bin/python3; do\n", text)
        self.assertIn('"请先安装 Homebrew 的 Python。在 Mac 终端执行 brew install python" >&2\n', text)
        self.assertIn('"请先安装 Python 3.10 或更新版本：sudo apt install python3" >&2\n', text)
        # The Linux branch (spec 6.1): the two candidates in this order, each taken only at Python 3.10 or later.
        # No VM has an older python3, so nothing else would notice a change here.
        self.assertIn("  for python in /usr/bin/python3 /usr/local/bin/python3; do\n", text)
        self.assertIn("sys.version_info < (3, 10)", text)
        self.assertIn(
            """    if [ -x "$python" ] && "$python" -I -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then\n"""
            '      exec "$python" -I "$dir/scripts/pocket.py" "$@"\n',
            text,
        )

    def test_darwin_message_without_homebrew_python(self):
        if sys.platform == "darwin":
            # The real Darwin branch, with both Homebrew candidates hidden by a deny-read profile.
            r = subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", HIDE_HOMEBREW_PYTHON, self.link, "--version"],
                env=self.env, capture_output=True, text=True, timeout=20,
            )
        else:
            self.assertEqual([p for p in DARWIN_PYTHONS if os.path.exists(p)], [])
            r = self.launch("--version", uname="Darwin")
        self.assertEqual(
            (r.returncode, r.stdout, r.stderr),
            (1, "", "请先安装 Homebrew 的 Python。在 Mac 终端执行 brew install python\n"),
        )


if __name__ == "__main__":
    unittest.main()
