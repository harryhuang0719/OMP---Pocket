"""Local onboarding smoke test. Uses a temporary HOME and an offline connector."""

import http.client
import json
import os
import pty
import re
import select
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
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


def menu_service(folder, asked):
    """A made-up service for the menu's own client: one answer for each question, in this order.
    Afterwards it hangs up on everybody."""
    def answer(status, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        return f"HTTP/1.1 {status} Made up\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data
    row = {"key": "k1", "source": "codex", "name": "账本对账", "state": "finished", "at": 1800000000000,
           "line": "三处差异", "seen": False, "canReply": False}
    answers = [
        answer(200, {"items": [row], "count": 1, "minutes": 15, "remind": [], "notes": []}),
        answer(409, {"error": "closed"}),
        answer(409, {"error": "busy"}),
        b"",
        None,
        "drip",
    ]
    folder.mkdir(mode=0o700)
    server = socket.socket(socket.AF_UNIX)
    server.bind(str(folder / "control.sock"))
    (folder / "control.sock").chmod(0o600)
    server.listen()
    def serve():
        for data in answers:
            client, _ = server.accept()
            with client, client.makefile("rb") as stream:
                client.settimeout(20)
                line = stream.readline().decode().strip()
                headers = http.client.parse_headers(stream)
                asked.append((line, headers["Host"], json.loads(stream.read(int(headers["Content-Length"])))))
                if data is None:
                    stream.read()  # Says nothing until the app gives up.
                elif data == "drip":
                    # Never silent and never finished, until the app gives up or for 5 s.
                    try:
                        client.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 4000\r\n\r\n")
                        for _ in range(50):
                            client.sendall(b" ")
                            time.sleep(0.1)
                    except OSError:
                        pass
                elif data:
                    client.sendall(data[:-9])
                    time.sleep(0.05)
                    client.sendall(data[-9:])
        while True:
            server.accept()[0].close()
    threading.Thread(target=serve, daemon=True).start()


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
        for value in ("omp/19.6.1", "omp/19.7.0", "19.7.0 (standalone)", "omp/19.8.6", "omp/19.8.15", "omp/19.8.16", "omp/19.9.1"):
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
        self.assertIn("OMP Pocket 2.15.0", self.run_cli("--version"))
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
            # What scripts/live.ts gives the service for Codex. Without it the answer would be that the service does not
            # read Codex yet. The folder here is empty: there is nothing to read, and something to say about it.
            self.assertEqual(self.run_cli("codex"), "读 Codex  没有打开。要打开就执行 ./omp-pocket codex on\n")
            if sys.platform == "darwin":
                # Nothing polls here, so nobody tells where the owner is.
                self.assertIn("提醒      已打开。写完 15 分钟", self.run_cli("remind"))
                self.assertIn("现在      没有菜单栏程序告诉 Pocket", self.run_cli("remind status"))
                self.assertIn("系统通知  还没有收到菜单栏程序的消息", self.run_cli("remind 45"))
                self.assertIn("提醒      已打开。写完 45 分钟", self.run_cli("remind"))
                self.assertIn("已关闭", self.run_cli("remind off"))
                self.assertIn("提醒      已关闭", self.run_cli("remind"))
                self.run_cli("remind 15")
            codex = self.home / ".codex"
            codex.mkdir(mode=0o700)
            self.assertIn(f"已打开。Pocket 会读这个文件夹：{codex}\n", self.run_cli("codex on"))
            self.assertRegex(self.run_cli("codex"), rf"\A读 Codex  已打开\n文件夹    {re.escape(str(codex))}\n状态      读不了：找不到 \w+\.sqlite，打开一次 Codex 就有，还没有就更新 Codex\n\Z")
            if os.environ.get("POCKET_TEST_MENU") == "1":
                binary = self.home / "menu-test"
                subprocess.run(["swiftc", "-parse-as-library", "-warnings-as-errors",
                    *(APP / "macos" / name for name in ("Language.swift", "Projects.swift", "Waiting.swift", "Owner.swift", "Reminders.swift", "System.swift")),
                    APP / "tests/menu-client.swift",
                    "-o", binary], check=True, timeout=90)
                asked = []
                menu_service(self.home / "waiting", asked)
                subprocess.run([binary, APP, self.home], env=self.env,check=True,timeout=60)
                line = "POST /waiting HTTP/1.1"
                said = {"idle": 2.5, "locked": False, "notify": "unknown", "drawn": ["k1", "k2"], "shown": ["k3"]}
                self.assertEqual(asked, [(line, "pocket.local", said)] + [(line, "pocket.local", {})] * 5)
                self.assertIn("尚无目录", self.run_cli("project list"))
            self.assertIn("已关闭", self.run_cli("codex off"))
            self.assertEqual(self.run_cli("codex"), "读 Codex  没有打开。要打开就执行 ./omp-pocket codex on\n")
            self.assertEqual(list(codex.iterdir()), [])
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


class CodexCommand(unittest.TestCase):
    """./omp-pocket codex, with a home, a folder of Codex and a service that are all made up."""

    USAGE = {
        "zh": "操作未完成 使用 ./omp-pocket codex on、off 或 status\n",
        "en": "Action incomplete Use ./omp-pocket codex on, off or status\n",
    }

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=scratch_root(), prefix="opk-codex-")
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.base = self.home / ".config/omp-pocket"
        self.base.mkdir(parents=True, mode=0o700)
        (self.base / "settings.json").write_text("{}")
        (self.base / "settings.json").chmod(0o600)
        self.marker = self.base / "codex.json"
        self.folder = self.home / ".codex"
        (self.folder / "sessions").mkdir(parents=True)
        self.folder.chmod(0o700)
        (self.folder / "state_5.sqlite").write_text("made up")
        # A program of this name must never be started. This one would leave a trace.
        program = self.home / ".local/bin/codex"
        program.parent.mkdir(parents=True)
        program.write_text('#!/bin/sh\ntouch "$HOME/codex-was-run"\n')
        program.chmod(0o700)
        self.env = {
            "HOME": str(self.home),
            "PATH": f"{program.parent}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            "LANG": "en_US.UTF-8",
        }

    def tearDown(self):
        self.assertFalse((self.home / "codex-was-run").exists(), "codex was started")

    def codex(self, *words, code=0, language="zh", **env):
        env = {**self.env, "OMP_POCKET_LANG": language, **env}
        # Without HOME Python asks the system for the home of this account, and that is the real one.
        self.assertEqual(env["HOME"], str(self.home))
        r = subprocess.run([COMMAND, "codex", *words], check=False, cwd=self.home, env=env, text=True, timeout=24,
                           capture_output=True, stdin=subprocess.DEVNULL)
        self.assertEqual((r.returncode, r.stderr), (code, ""), r.stdout)
        if language == "en":
            self.assertNotRegex(r.stdout, r"[\u3000-\u9fff\uff00-\uffef]")
        return r.stdout

    def snapshot(self, folder=None):
        """Everything that a change in the folder of Codex would leave behind."""
        folder = folder or self.folder
        return {str(p): (s.st_mode, s.st_size, s.st_ino, s.st_mtime_ns, s.st_ctime_ns)
                for p in (folder, *folder.rglob("*")) for s in (p.lstat(),)}

    def accepted(self):
        """The folder that the service takes from codex.json, by its own code. None when it takes nothing."""
        bun = shutil.which("bun") or shutil.which("bun", path=selfhost.PATH)
        self.assertIsNotNone(bun, "bun not found; the side of the service cannot be compared")
        code = "import { readCodexMarker } from './src/codex.ts'; console.log(JSON.stringify(readCodexMarker(" \
            + json.dumps(str(self.base)) + ")?.home ?? null))"
        return json.loads(subprocess.check_output([bun, "--no-env-file", "-e", code], cwd=APP, env=self.env, timeout=60))

    def serve(self, state, status="200 OK"):
        """A made-up service that answers every question with this state. Returns the questions."""
        asked, server = [], socket.socket(socket.AF_UNIX)
        server.bind(str(self.base / "control.sock"))
        (self.base / "control.sock").chmod(0o600)
        server.listen()
        self.addCleanup(server.close)

        def answer():
            while True:
                try:
                    client, _ = server.accept()
                except OSError:
                    return
                with client, client.makefile("rb") as stream:
                    asked.append(stream.readline().decode().strip())
                    http.client.parse_headers(stream)
                    data = json.dumps(state, ensure_ascii=False).encode()
                    client.sendall(f"HTTP/1.1 {status}\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data)

        threading.Thread(target=answer, daemon=True).start()
        return asked

    def test_on_names_the_folder_and_says_what_is_read(self):
        before = self.snapshot()
        says = {
            "zh": ("已打开", "短名字", "状态", "写完的时间", "最后那条回复", "不读", "路径", "所在文件夹", "对话历史", "一概不改",
                   "例外", "不保存", "半分钟", "不用重启", "./omp-pocket codex off",
                   # The state of a session does not say that Pocket looks into its queue.
                   "有没有排着的消息",
                   # Who gets what of it: not only phones, and not the whole reply.
                   "\n已配对的设备会显示这些会话的名字、状态、回复的开头和里面的问题；你允许的另一台电脑的工作台也会。\n"),
            "en": ("On.", "short name", "state", "finished", "last reply", "never changes anything in the Codex folder",
                   # Not "no folder": the line above says that Pocket reads one.
                   "It never reads the file path of a session, the folder it works in or its history",
                   "One exception", "not kept", "half a minute", "no restart", "./omp-pocket codex off",
                   "whether a message is queued",
                   "\nPaired devices show the name and the state of these sessions, the start of the reply and a question in it, and so does the Home of another computer that you have allowed.\n"),
        }
        for language in ("zh", "en", "zh"):  # Again and again: nothing is wrong with that.
            text = self.codex("on", language=language)
            self.assertEqual(self.marker.read_text(), '{"home": "' + str(self.folder) + '"}')
            self.assertEqual(stat.S_IMODE(self.marker.lstat().st_mode), 0o600)
            self.assertEqual(sorted(p.name for p in self.base.iterdir()), ["codex.json", "settings.json"])
            self.assertIn(str(self.folder), text)
            self.assertLessEqual(len(text.splitlines()), 6)
            for words in says[language]:
                with self.subTest(words):
                    self.assertIn(words, text)
        self.assertEqual(self.accepted(), str(self.folder))
        self.assertEqual(self.snapshot(), before)

    def test_on_once_more_leaves_the_file_as_it_is(self):
        # The service takes its time for the one since when Codex is read: what ended before that is old.
        self.codex("on")
        os.utime(self.marker, (1e9, 1e9))
        # Not when it was last read: the command reads it, and Linux notes that.
        kept = lambda: [getattr(self.marker.lstat(), name) for name in ("st_ino", "st_mode", "st_size", "st_mtime_ns", "st_ctime_ns")]
        before = kept()
        self.assertIn(str(self.folder), self.codex("on"))
        self.assertEqual(kept(), before)
        other = self.home / "other"
        other.mkdir(mode=0o700)
        for folder in (other, self.folder):  # Another one, and back.
            self.codex("on", CODEX_HOME=str(folder))
            self.assertGreater(self.marker.lstat().st_mtime, 1e9)
            os.utime(self.marker, (1e9, 1e9))
        self.codex("off")
        self.codex("on")
        self.assertGreater(self.marker.lstat().st_mtime, 1e9)

    def test_on_takes_the_folder_of_this_shell_as_the_disk_spells_it(self):
        real = self.home / "Real place"
        odd = real / "Codex 账本 e\u0301 \"quoted\" ' $HOME"
        for folder in (real / "Codex", odd):
            folder.mkdir(parents=True, mode=0o700)
            folder.chmod(0o700)
        (self.home / "link").symlink_to("Real place")
        (self.home / "codex-link").symlink_to(real / "Codex")
        (self.home / "Codex").mkdir()  # Where the path with the two dots would lead if only its text were read.
        (real / "inner").mkdir()
        (self.home / "inner-link").symlink_to(real / "inner")
        cases = [
            ("", self.folder),  # Codex takes an empty one for none.
            (str(real / "Codex") + "//", real / "Codex"),
            ("Real place/./../Real place/Codex", real / "Codex"),
            (str(self.home / "link/Codex"), real / "Codex"),
            (str(self.home / "codex-link"), real / "Codex"),
            (str(self.home / "inner-link/../Codex"), real / "Codex"),
            (str(odd), odd),
        ]
        if (self.home / "REAL PLACE").exists():  # A disk that does not tell capitals apart, as on most Macs.
            cases.append((str(self.home / "LINK/codex"), real / "Codex"))
            cases.append((str(odd).replace("e\u0301", "\u00e9"), odd))
        for given, want in cases:
            with self.subTest(given):
                text = self.codex("on", CODEX_HOME=given)
                self.assertEqual(json.loads(self.marker.read_bytes()), {"home": str(want)})
                self.assertEqual(self.accepted(), str(want))
                self.assertIn(str(want), text)
        self.folder.rename(self.home / "moved")
        self.folder.symlink_to("moved")
        self.codex("on")
        self.assertEqual(self.accepted(), str(self.home / "moved"))

    def test_on_refuses_what_the_service_would_refuse(self):
        again = {"zh": "再执行 ./omp-pocket codex on。\n", "en": " run ./omp-pocket codex on again.\n"}
        gone, file, open_, broken, shut = (self.home / n for n in ("gone", "file", "Open to all", "broken", "shut"))
        file.write_text("x")
        broken.symlink_to(gone)
        open_.mkdir()
        shut.mkdir(mode=0)
        self.addCleanup(shut.chmod, 0o700)
        line = self.home / "two\nlines"
        line.mkdir(mode=0o700)
        long, loop = self.home / ("x" * 300), self.home / "loop"
        loop.symlink_to("loop")
        command = "chmod go-w " + shlex.quote(str(open_))
        cases = (
            (gone, 0, f"找不到 {gone}。", f"{gone} is missing."),
            (broken, 0, f"找不到 {broken}。", f"{broken} is missing."),
            (file, 0, f"{file} 不是文件夹。", f"{file} is not a folder."),
            (file / "below", 0, f"{file}/below 不是文件夹。", f"{file}/below is not a folder."),
            (shut, 0, f"打不开 {shut}（Permission denied）。请核对它的权限，", f"{shut} cannot be opened (Permission denied). Check its permissions,"),
            # Rights have nothing to do with these two.
            (long, 0, f"打不开 {long}（File name too long）。请核对 CODEX_HOME，再", f"{long} cannot be opened (File name too long). Check CODEX_HOME, then"),
            (loop, 0, f"打不开 {loop}（Too many levels of symbolic links）。请核对 CODEX_HOME，再", f"{loop} cannot be opened (Too many levels of symbolic links). Check CODEX_HOME, then"),
            (Path("/usr"), 0, "/usr 不属于当前用户。", "/usr belongs to another user."),
            (open_, 0o775, f"{open_} 允许别人写入。请执行 {command}，", f"{open_} can be changed by others. Run {command},"),
            (open_, 0o702, f"{open_} 允许别人写入。请执行 {command}，", f"{open_} can be changed by others. Run {command},"),
            (line, 0, "路径里有换行一类的字符", "line break"),
        )
        for old in (None, b'{"home": "/elsewhere"}'):
            for folder, mode, zh, en in cases:
                if mode:
                    folder.chmod(mode)
                for language, words in (("zh", zh), ("en", en)):
                    with self.subTest(str(folder), mode=mode, language=language, old=old):
                        text = self.codex("on", code=1, language=language, CODEX_HOME=str(folder))
                        self.assertTrue(text.startswith({"zh": "没有改动。", "en": "Nothing was changed. "}[language] + (words if folder != line else "")), text)
                        self.assertIn(words, text)
                        self.assertTrue(text.endswith(again[language]), text)
                        self.assertEqual(len(text.splitlines()), 1)
                        self.assertEqual(self.marker.read_bytes() if self.marker.exists() else None, old)
            self.marker.write_bytes(b'{"home": "/elsewhere"}')
        # What the sentence says to do is right, whatever the name of the folder.
        text = self.codex("on", code=1, CODEX_HOME=str(open_))
        subprocess.run(["/bin/sh", "-c", re.search(r"请执行 (.*?)，再", text)[1]], check=True)
        self.codex("on", CODEX_HOME=str(open_))
        self.assertEqual(self.accepted(), str(open_))
        # Without the variable the sentence is about the place where Codex keeps its folder itself.
        self.folder.rename(self.home / "away")
        self.assertIn(f"找不到 {self.folder}。请先打开一次 Codex，", self.codex("on", code=1))
        for make, zh, en in (
            (self.folder.touch, "不是文件夹。", "is not a folder."),
            (lambda: self.folder.symlink_to(".codex"), "（Too many levels of symbolic links）。", "(Too many levels of symbolic links)."),
            (lambda: self.folder.symlink_to("x" * 300), "（File name too long）。", "(File name too long)."),
        ):
            with self.subTest(en):
                make()
                self.assertIn(zh + "请先把它移走，打开一次 Codex，再执行 ./omp-pocket codex on。\n", self.codex("on", code=1))
                self.assertIn(en + " Move it away and open Codex once, then run ./omp-pocket codex on again.\n", self.codex("on", code=1, language="en"))
            self.folder.unlink()

    def test_a_name_that_cannot_be_shown_gets_no_command(self):
        # The command would name a folder that is not there.
        for name, shown in (("fam\u200dily", "family"), ("two\nlines", "two lines"), ("two\u2028lines", "two lines"), ("a\x1b[31mb", "a[31mb")):
            folder = self.home / name
            folder.mkdir()
            folder.chmod(0o770)
            with self.subTest(name):
                self.assertEqual(self.codex("on", code=1, CODEX_HOME=str(folder)),
                                 f"没有改动。{self.home}/{shown} 允许别人写入，路径里还有显示不出来的字符。请去掉别人的写入权限，再执行 ./omp-pocket codex on。\n")
                self.assertEqual(self.codex("on", code=1, language="en", CODEX_HOME=str(folder)),
                                 f"Nothing was changed. {self.home}/{shown} can be changed by others, and its path has characters that cannot be shown. "
                                 "Take the right to write away from others, then run ./omp-pocket codex on again.\n")
        # What counts is the folder itself and not the way to it. Two blanks are no reason to leave the command out.
        for link, name, command in (("plain", "fam\u200dily", False), ("li\u200dnk", "my  codex", True)):
            folder = self.home / name
            folder.mkdir(exist_ok=True)
            folder.chmod(0o770)
            (self.home / link).symlink_to(folder)
            with self.subTest(link):
                said = self.codex("on", code=1, CODEX_HOME=str(self.home / link))
                self.assertEqual("chmod go-w " + shlex.quote(str(folder)) in said, command)
                self.assertIn(f"{self.home}/{name}".replace("\u200d", "") + " 允许别人写入", said)
        # The one that Pocket can use works as soon as nobody else may write to it.
        family = self.home / "fam\u200dily"
        family.chmod(0o700)
        self.codex("on", CODEX_HOME=str(family))
        self.assertEqual(self.accepted(), str(family))

    def test_a_long_path_is_not_cut_from_the_sentence(self):
        folder = self.home
        while len(str(folder)) < 400:
            folder = folder / ("long name " * 5).strip()
        folder.mkdir(parents=True)
        folder.chmod(0o770)
        self.assertIn("chmod go-w " + shlex.quote(str(folder)) + "，再", self.codex("on", code=1, CODEX_HOME=str(folder)))

    def test_on_refuses_a_folder_whose_files_nobody_can_open(self):
        self.addCleanup(self.folder.chmod, 0o700)
        for mode in (0o600, 0o400):
            with self.subTest(oct(mode)):
                self.folder.chmod(mode)
                self.assertEqual(self.codex("on", code=1), f"没有改动。打不开 {self.folder} 里的文件。请核对它的权限，再执行 ./omp-pocket codex on。\n")
                self.assertIn(f"The files in {self.folder} cannot be opened. Check its permissions, then run ", self.codex("on", code=1, language="en"))
                self.assertFalse(self.marker.exists())

    # Codex then writes where Pocket does not look, and old records may still lie in its folder. "Can be read" and
    # "nobody waits" would be the answer for ever.
    ELSEWHERE = {
        "zh": "这个终端设置了 CODEX_SQLITE_HOME，Codex 的记录不在它的文件夹里，这一版 Pocket 读不到。\n",
        "en": "CODEX_SQLITE_HOME is set in this shell, so Codex keeps its records outside its folder, and this version of Pocket cannot read them.\n",
    }

    def elsewhere(self):
        """What CODEX_SQLITE_HOME may say, with the folder of Codex at its usual place: another folder, or none."""
        other, link, loop = self.home / "records", self.home / "same", self.home / "loop"
        other.mkdir(mode=0o700)
        link.symlink_to(self.folder)
        loop.symlink_to("loop")
        away = [str(other), "records", str(self.home / "gone"), str(self.folder / "sessions"), str(self.home), str(loop)]
        here = ["", " ", str(self.folder), str(self.folder) + "//", ".codex", str(link), str(self.folder / "sessions/..")]
        if (self.home / ".CODEX").exists():  # A disk that does not tell capitals apart.
            here.append(str(self.home / ".CODEX"))
        return away, here

    def test_on_refuses_records_that_codex_keeps_elsewhere(self):
        away, here = self.elsewhere()
        before = self.snapshot()
        for old in (None, b'{"home": "/elsewhere"}'):
            for given in away:
                for language, start in (("zh", "没有改动。"), ("en", "Nothing was changed. ")):
                    with self.subTest(given, language=language, old=old):
                        # The whole of it: running the command again would not help.
                        self.assertEqual(self.codex("on", code=1, language=language, CODEX_SQLITE_HOME=given), start + self.ELSEWHERE[language])
                        self.assertEqual(self.marker.read_bytes() if self.marker.exists() else None, old)
            self.marker.write_bytes(b'{"home": "/elsewhere"}')
        for given in here:
            with self.subTest(given):
                self.marker.unlink(missing_ok=True)
                said = [self.codex("on", language=language, CODEX_SQLITE_HOME=given) for language in ("zh", "en")]
                self.assertNotIn("CODEX_SQLITE_HOME", "".join(said))
                self.assertEqual(self.marker.read_text(), '{"home": "' + str(self.folder) + '"}')
        self.assertEqual(self.snapshot(), before)
        # What counts is the folder that this shell means.
        mine = self.home / "mine"
        mine.mkdir(mode=0o700)
        self.codex("on", CODEX_HOME=str(mine), CODEX_SQLITE_HOME=str(mine))
        self.assertEqual(self.accepted(), str(mine))
        self.assertEqual(self.codex("on", code=1, CODEX_HOME=str(mine), CODEX_SQLITE_HOME=str(self.folder)), "没有改动。" + self.ELSEWHERE["zh"])
        self.assertEqual(self.accepted(), str(mine))
        # A folder that cannot be used is said first, and switching off always works.
        self.assertIn("gone。请核对 CODEX_HOME，再执行", self.codex("on", code=1, CODEX_HOME=str(self.home / "gone"), CODEX_SQLITE_HOME=str(mine)))
        self.assertIn("已关闭", self.codex("off", CODEX_SQLITE_HOME=str(self.folder)))

    def test_state_says_that_codex_keeps_its_records_elsewhere(self):
        away, here = self.elsewhere()
        for language in ("zh", "en"):  # Off: nothing is read, wherever it is.
            self.assertNotIn("CODEX_SQLITE_HOME", self.codex(language=language, CODEX_SQLITE_HOME=away[0]))
        self.codex("on")

        def check(says, away=away[:1], here=here[:1]):
            for language in ("zh", "en"):
                plain = self.codex(language=language)
                self.assertNotIn("CODEX_SQLITE_HOME", plain)
                for given in (*away, *here):
                    with self.subTest(given, language=language):
                        self.assertEqual(self.codex(language=language, CODEX_SQLITE_HOME=given), plain + (says[language] if given in away else ""))
        check(self.ELSEWHERE, away, here)
        # The switch file is no good: no folder is read, and "codex on" has the sentence for who follows the advice.
        self.marker.write_text("{}")
        check({"zh": "", "en": ""})
        # With a service it is the folder that the service reads.
        state = {"codex": {"on": True, "home": str(self.folder), "readable": True, "send": False, "waiting": 0, "unseen": 0}}
        self.serve(state)
        check(self.ELSEWHERE)
        state["codex"] = {"on": False, "readable": False, "reason": "off", "waiting": 0, "unseen": 0, "send": False}
        check({"zh": "", "en": ""})
        # This shell means another folder than the one that is read, and the records are in one of the two. Either way
        # they are where Codex has its folder, or where Pocket looks.
        mine = self.home / "mine"
        mine.mkdir(mode=0o700)
        state["codex"] = {"on": True, "home": str(self.folder), "readable": True, "send": False, "waiting": 0, "unseen": 0}
        for given in (mine, self.folder):
            with self.subTest(given.name):
                self.assertNotIn("CODEX_SQLITE_HOME", self.codex(CODEX_HOME=str(mine), CODEX_SQLITE_HOME=str(given)))
        self.assertIn(self.ELSEWHERE["zh"], self.codex(CODEX_HOME=str(mine), CODEX_SQLITE_HOME=away[0]))
        # A folder that is gone is still the same one.
        self.folder.rename(self.home / "moved")
        self.assertNotIn("CODEX_SQLITE_HOME", self.codex(CODEX_SQLITE_HOME=str(self.folder)))
        self.assertIn(self.ELSEWHERE["zh"], self.codex(CODEX_SQLITE_HOME=str(self.home / "moved")))

    def test_what_stands_at_the_place_of_the_file(self):
        good = '{"home": "' + str(self.folder) + '"}'
        other = self.home / "precious"
        other.write_text("keep")

        def put(make):
            self.marker.unlink(missing_ok=True)
            make()

        def spoil(text, mode):
            self.marker.write_text(text)
            self.marker.chmod(mode)

        for name, make in (
            ("a link", lambda: self.marker.symlink_to(other)),
            ("a link to nothing", lambda: self.marker.symlink_to(self.home / "nothing")),
            ("a second name", lambda: os.link(other, self.marker)),
            ("a link to a folder", lambda: self.marker.symlink_to(self.folder)),
            ("a pipe", lambda: os.mkfifo(self.marker, 0o600)),
            ("not what it writes", lambda: spoil("{", 0o600)),
            ("open to others", lambda: spoil(good, 0o666)),
        ):
            with self.subTest(name):
                put(make)
                self.codex("on")
                s = self.marker.lstat()
                self.assertTrue(stat.S_ISREG(s.st_mode))
                self.assertEqual((stat.S_IMODE(s.st_mode), s.st_nlink, self.marker.read_text()), (0o600, 1, good))
                self.assertEqual(self.accepted(), str(self.folder))
                put(make)
                self.assertIn("已关闭", self.codex("off"))
                self.assertFalse(os.path.lexists(self.marker))
                self.assertEqual(other.read_text(), "keep")
                self.assertFalse((self.home / "nothing").exists())
        self.marker.mkdir()
        for action in ("on", "off"):
            self.assertIn(f"{self.marker} 是一个文件夹。请先把它移走，", self.codex(action, code=1))
            self.assertIn(f"{self.marker} is a folder. Move it away,", self.codex(action, code=1, language="en"))
        self.assertEqual(sorted(p.name for p in self.base.iterdir()), ["codex.json", "settings.json"])

    def test_a_configuration_folder_that_others_reach_is_left_alone(self):
        for mode in (0o755, 0o710, 0o707):
            self.base.chmod(mode)
            for action in ("on", "off"):
                with self.subTest(action, mode=mode):
                    self.assertIn("请检查文件归属和权限", self.codex(action, code=1))
            self.assertFalse(self.marker.exists())
        self.base.chmod(0o700)
        for link in (self.base, self.base.parent):  # The folder itself, and the one above it.
            aside = self.home / "aside"
            link.rename(aside)
            link.symlink_to(aside)
            with self.subTest(link.name):
                self.assertIn("不能用链接", self.codex("on", code=1))
                self.assertFalse(self.marker.exists())
                self.marker.write_text("keep")
                self.assertIn("不能用链接", self.codex("off", code=1))
                self.assertEqual(self.marker.read_text(), "keep")
            self.marker.unlink(missing_ok=True)
            link.unlink()
            aside.rename(link)

    def test_off_removes_the_file_and_nothing_else(self):
        send = self.base / "codex-send.enabled"
        send.touch(mode=0o600)
        kept, before = send.lstat(), self.snapshot()
        for language, off, already in (
            ("zh", "已关闭。Codex 的会话半分钟内从列表里消失，不用重启。\n", "读 Codex 本来就没有打开。\n"),
            ("en", "Off. The Codex sessions leave the lists within half a minute, no restart needed.\n", "Reading Codex was not switched on.\n"),
        ):
            self.codex("on")
            self.assertEqual(self.codex("off", language=language), off)
            self.assertFalse(self.marker.exists())
            self.assertEqual(self.codex("off", language=language), already)
        self.assertEqual(send.lstat(), kept)
        self.assertEqual(self.snapshot(), before)

    def test_state_without_a_service(self):
        offline = {"zh": "Pocket 服务没有运行。启动用 ./omp-pocket start。\n", "en": "The Pocket service is not running. Start it with ./omp-pocket start.\n"}
        for language, off, on, broken in (
            ("zh", "读 Codex  没有打开。要打开就执行 ./omp-pocket codex on\n",
             f"读 Codex  已打开\n文件夹    {self.folder}\n状态      服务启动后才能看到\n",
             "读 Codex  已打开\n状态      读不了：开关文件不对，请重新执行 ./omp-pocket codex on\n"),
            ("en", "Codex     Off. Switch it on with ./omp-pocket codex on\n",
             f"Codex     On\nFolder    {self.folder}\nStatus    Shown once the service runs\n",
             "Codex     On\nStatus    Cannot be read: the switch file is not valid, run ./omp-pocket codex on again\n"),
        ):
            self.marker.unlink(missing_ok=True)
            self.assertEqual(self.codex(language=language), offline[language] + off)
            self.codex("on")
            self.assertEqual(self.codex("status", language=language), offline[language] + on)
            # Whatever the service would not take for the file that `on` writes.
            good = self.marker.read_text()
            for text in ("", "null", "[]", "{}", '{"home": 1}', '{"home": "codex"}', '{"home": "/a/../b"}', '{"home": "/a\\n"}',
                         good[:-1] + ', "send": true}', good + " " * (4097 - len(good))):
                self.marker.write_text(text)
                self.assertEqual(self.codex(language=language), offline[language] + broken, text)
                self.assertIsNone(self.accepted(), text)
            self.marker.unlink()
            aside = self.home / "aside"
            aside.write_text(good)
            aside.chmod(0o600)
            # The pipe has nobody who writes: reading it without care would never come to an end.
            for make in (lambda: self.marker.symlink_to(aside), lambda: os.link(aside, self.marker), self.marker.mkdir,
                         lambda: os.mkfifo(self.marker, 0o600), lambda: self.marker.write_text(good) and self.marker.chmod(0o620)):
                make()
                self.assertEqual(self.codex(language=language), offline[language] + broken)
                self.assertIsNone(self.accepted())
                self.marker.rmdir() if self.marker.is_dir() else self.marker.unlink()
        # A service that was killed leaves its socket behind.
        with socket.socket(socket.AF_UNIX) as dead:
            dead.bind(str(self.base / "control.sock"))
        (self.base / "control.sock").chmod(0o600)
        self.assertTrue(self.codex().startswith(offline["zh"]))

    def test_state_of_a_service_that_reads_codex(self):
        state = {}
        asked = self.serve(state)
        head = {"zh": f"读 Codex  已打开\n文件夹    {self.folder}\n", "en": f"Codex     On\nFolder    {self.folder}\n"}
        base = {"on": True, "home": str(self.folder), "readable": True, "send": False, "waiting": 3, "unseen": 1}
        blind = {**base, "readable": False, "waiting": 0, "unseen": 0}
        for codex, zh, en in (
            (base, "状态      可以读\n在等你    3 个会话，1 个还没看过\n", "Status    Can be read\nWaiting   3 sessions, 1 not seen yet\n"),
            ({**base, "waiting": 1, "unseen": 0}, "状态      可以读\n在等你    1 个会话，0 个还没看过\n", "Status    Can be read\nWaiting   1 session, 0 not seen yet\n"),
            ({**base, "waiting": 0, "unseen": 0}, "状态      可以读\n在等你    没有\n", "Status    Can be read\nWaiting   None\n"),
            # The list ends at twelve, and the number of those not seen does not.
            ({**base, "waiting": 12, "unseen": 14}, "状态      可以读\n在等你    14 个会话，14 个还没看过\n", "Status    Can be read\nWaiting   14 sessions, 14 not seen yet\n"),
            # Switched on a moment ago, and the service has not looked yet. That is not "nobody waits" either.
            *(({k: v for k, v in {**base, "waiting": 0, "unseen": 0}.items() if k not in gone}, "状态      可以读\n在等你    还没读完，过半分钟再看\n",
               "Status    Can be read\nWaiting   Not known yet, look again in half a minute\n") for gone in (("waiting", "unseen"), ("waiting",), ("unseen",))),
            # "Cannot tell" is never "nobody waits".
            ({**blind, "reason": "side:state_5.sqlite"}, "状态      读不了：state_5.sqlite 暂时读不了，打开一次 Codex 通常就好，已经开着就关掉再开\n",
             "Status    Cannot be read: state_5.sqlite cannot be read right now; opening Codex usually helps, and if it is open, close and open it\n"),
            ({**blind, "reason": "mode:folder"}, "状态      读不了：Codex 的文件夹别人也能改，在终端用 chmod go-w 去掉\n", "Status    Cannot be read: others can change the Codex folder, use chmod go-w\n"),
            ({**blind, "reason": "kind:folder"}, "状态      读不了：它的文件夹变成了一个文件，重新执行 ./omp-pocket codex on\n",
             "Status    Cannot be read: its folder is now a file, run ./omp-pocket codex on again\n"),
            ({**blind, "reason": "novel:x"}, "状态      读不了：novel:x\n", "Status    Cannot be read: novel:x\n"),
            (blind, "状态      读不了\n", "Status    Cannot be read\n"),
            # Nothing that comes from the service moves the cursor or colours the terminal.
            ({**blind, "reason": "novel:\x1b[2Jx"}, "状态      读不了：novel:[2Jx\n", "Status    Cannot be read: novel:[2Jx\n"),
            ({**base, "home": "\x1b" + str(self.folder) + "\x07"}, "状态      可以读\n在等你    3 个会话，1 个还没看过\n", "Status    Can be read\nWaiting   3 sessions, 1 not seen yet\n"),
        ):
            state["codex"] = codex
            with self.subTest(codex):
                self.assertEqual(self.codex(), head["zh"] + zh)
                self.assertEqual(self.codex("status", language="en"), head["en"] + en)
        state["codex"] = {"on": True, "readable": False, "reason": "marker", "waiting": 0, "unseen": 0, "send": False}
        self.assertEqual(self.codex(), "读 Codex  已打开\n状态      读不了：开关文件不对，请重新执行 ./omp-pocket codex on\n")
        state["codex"] = {"on": False, "readable": False, "reason": "off", "waiting": 0, "unseen": 0, "send": False}
        self.assertEqual(self.codex(), "读 Codex  没有打开。要打开就执行 ./omp-pocket codex on\n")
        self.assertEqual(set(asked), {"GET /state HTTP/1.1"})
        # Switching needs no service, and says nothing to one.
        count = len(asked)
        self.codex("on")
        self.codex("off")
        self.assertEqual(len(asked), count)

    def test_state_of_a_service_that_does_not_read_codex_yet(self):
        self.serve({"version": "2.13.0"})
        old = {
            "zh": "正在运行的服务还不会读 Codex。请重启 Pocket，还是这样就用 ./omp-pocket update 更新。\n",
            "en": "The running service does not read Codex yet. Restart Pocket. If that does not help, update it with ./omp-pocket update.\n",
        }
        self.assertEqual(self.codex(), old["zh"] + "读 Codex  没有打开。要打开就执行 ./omp-pocket codex on\n")
        self.codex("on")
        self.assertEqual(self.codex(), old["zh"] + f"读 Codex  已打开\n文件夹    {self.folder}\n")
        self.assertEqual(self.codex(language="en"), old["en"] + f"Codex     On\nFolder    {self.folder}\n")

    def test_a_state_that_is_no_object(self):
        self.codex("on")
        for state in ([], None, 7, "codex", [{"codex": {"on": True}}], {"codex": [1]}, {"codex": "on"}):
            with self.subTest(state):
                self.serve(state)
                text = self.codex()
                self.assertEqual(text, f"正在运行的服务还不会读 Codex。请重启 Pocket，还是这样就用 ./omp-pocket update 更新。\n读 Codex  已打开\n文件夹    {self.folder}\n")
            (self.base / "control.sock").unlink()
        self.serve(None, "500 Broken")
        self.assertEqual(self.codex(code=1), "操作未完成 local\n")

    def test_state_of_a_service_that_hangs_up(self):
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(self.base / "control.sock"))
            (self.base / "control.sock").chmod(0o600)
            server.listen()
            threading.Thread(target=lambda: server.accept()[0].close(), daemon=True).start()
            # Neither "it is not running" nor "it does not read Codex yet" would be true.
            self.assertTrue(self.codex(code=1).startswith("本机服务暂不可用。"))

    def test_other_words_get_the_usage_line(self):
        for language, usage in self.USAGE.items():
            for words in (["send"], ["send", "on"], ["send", "off"], ["on", "now"], ["status", "all"], ["ON"], ["--home", "/tmp"], [""]):
                self.assertEqual(self.codex(*words, code=1, language=language), usage, words)
        self.assertEqual([p.name for p in self.base.iterdir()], ["settings.json"])
        for language, words in (("zh", "codex on/off/status   "), ("en", "codex on/off/status   ")):
            r = subprocess.run([COMMAND, "help"], env={**self.env, "OMP_POCKET_LANG": language}, text=True, capture_output=True, timeout=24)
            (line,) = [line for line in r.stdout.splitlines() if words in line]
            self.assertEqual(bool(re.search(r"[\u4e00-\u9fff]", line)), language == "zh", line)


# Only a Mac has reminders to set, and tests/linux_cli.py has the other systems. Elsewhere this is no test case at
# all, not a skipped one: the run on Linux takes a skip that no list names for a failure.
class RemindCommand(unittest.TestCase if sys.platform == "darwin" else object):
    """./omp-pocket remind, with a home and a service that are made up. The service alone keeps the minutes."""

    OFFLINE = {"zh": "Pocket 服务没有运行。启动用 ./omp-pocket start", "en": "The Pocket service is not running. Start it with ./omp-pocket start"}
    OLDER = {
        "zh": "正在运行的服务还不会提醒。请重启 Pocket，还是这样就用 ./omp-pocket update 更新。\n",
        "en": "The running service does not remind of anything yet. Restart Pocket. If that does not help, update it with ./omp-pocket update.\n",
    }
    RULE = {
        "zh": "写完 {} 分钟还没看过的回复，在这台 Mac 上提醒一次，不响",
        "en": "A reply that you have not seen {} minutes after it was finished is shown once on this Mac, without a sound",
    }
    OFF = {"zh": "提醒      已关闭。要打开就执行 ./omp-pocket remind 15\n", "en": "Reminders      Off. Switch them on with ./omp-pocket remind 15\n"}
    # For each thing that the menu bar app may have said: the line, and what it goes on with while reminders are on.
    # The entry of the menu that these two name is only there while they are on.
    SHOWN = {
        "zh": {
            "allowed": ("系统通知  已允许", ""),
            "denied": ("系统通知  系统设置里没有放行，或者提醒样式选了「无」", "，所以看不到。点菜单栏的 OMP 图标，选「开启系统通知…」"),
            "unknown": ("系统通知  还没有问过你", "，所以看不到。点菜单栏的 OMP 图标，选「开启系统通知…」"),
            "old": ("系统通知  菜单栏程序是旧的，不会提醒。请更新它，见 docs/RESTORE.md", ""),
            "none": ("系统通知  还没有收到菜单栏程序的消息，没有它不会提醒。Pocket 刚启动的话，过半分钟再看。没开就打开它，没装过的见 docs/RESTORE.md", ""),
        },
        "en": {
            "allowed": ("Notifications  Allowed", ""),
            "denied": ("Notifications  Not allowed in System Settings, or the alert style there is “None”", ", so you will not see any. Click the OMP icon in the menu bar and choose “Turn on notifications…”"),
            "unknown": ("Notifications  You have not been asked yet", ", so you will not see any. Click the OMP icon in the menu bar and choose “Turn on notifications…”"),
            "old": ("Notifications  The menu bar app is too old to show any. Update it, see docs/INSTALL.en.md", ""),
            "none": ("Notifications  Nothing heard from the menu bar app yet, and none is shown without it. If Pocket has just started, look again in half a minute. Otherwise open the app, or see docs/INSTALL.en.md to install it", ""),
        },
    }
    NOW = {
        "zh": {
            "here": "现在      算你在这台 Mac 前。菜单里列出的会话，写完手机先不响，你走开时还没看过的再响\n",
            "away": "现在      不算你在这台 Mac 前，手机照常提醒\n",
            "unknown": "现在      还不确定你在不在这台 Mac 前（Pocket 刚启动，或电脑刚唤醒）。这期间菜单里列出的会话写完，手机先不响\n",
            "untold": "现在      没有菜单栏程序告诉 Pocket 你在不在，手机照常提醒\n",
        },
        "en": {
            "here": "Now            You count as at this Mac. A finished reply in a session that the menu lists rings your phone once you leave, unless you have seen it by then\n",
            "away": "Now            You do not count as at this Mac. Your phone is alerted as usual\n",
            "unknown": "Now            It is not certain yet whether you are at this Mac (Pocket has just started, or the computer has just woken up). Meanwhile a finished reply in a session that the menu lists does not ring your phone yet\n",
            "untold": "Now            No menu bar app tells Pocket whether you are there. Your phone is alerted as usual\n",
        },
    }

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=scratch_root(), prefix="opk-remind-")
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.base = self.home / ".config/omp-pocket"
        self.base.mkdir(parents=True, mode=0o700)
        (self.base / "settings.json").write_text("{}")
        (self.base / "settings.json").chmod(0o600)
        self.env = {"HOME": str(self.home), "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", "LANG": "en_US.UTF-8"}
        self.asked, self.answers = [], {}

    def tearDown(self):
        # The command writes nothing itself, whatever it was told.
        names = {str(p.relative_to(self.home)) for p in self.home.rglob("*")}
        self.assertEqual(names - {".config/omp-pocket/control.sock"}, {".config", ".config/omp-pocket", ".config/omp-pocket/settings.json"})
        self.assertEqual((self.base / "settings.json").read_text(), "{}")

    def remind(self, *words, code=0, language="zh"):
        r = subprocess.run([COMMAND, "remind", *words], check=False, cwd=self.home, env={**self.env, "OMP_POCKET_LANG": language},
                           text=True, timeout=24, capture_output=True, stdin=subprocess.DEVNULL)
        self.assertEqual((r.returncode, r.stderr), (code, ""), r.stdout)
        if language == "en":
            self.assertNotRegex(r.stdout, r"[\u3000-\u9fff\uff00-\uffef]")
        return r.stdout

    def serve(self):
        """A made-up service. `answers` has a status and a body for each question, or nothing: then it hangs up. What it
        does not know it refuses as the real one does. `asked` has the questions with what came along."""
        server = socket.socket(socket.AF_UNIX)
        server.bind(str(self.base / "control.sock"))
        (self.base / "control.sock").chmod(0o600)
        server.listen()
        self.addCleanup(server.close)

        def answer():
            while True:
                try:
                    client, _ = server.accept()
                except OSError:
                    return
                with client, client.makefile("rb") as stream:
                    question = stream.readline().decode().strip().removesuffix(" HTTP/1.1")
                    headers = http.client.parse_headers(stream)
                    self.asked.append((question, stream.read(int(headers["Content-Length"] or 0)).decode()))
                    said = self.answers.get(question, (409, {"error": "closed"}))
                    if callable(said):
                        said = said(self.asked[-1][1])
                    if said:
                        data = said[1] if isinstance(said[1], bytes) else json.dumps(said[1], ensure_ascii=False).encode()
                        client.sendall(f"HTTP/1.1 {said[0]} Made up\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data)

        threading.Thread(target=answer, daemon=True).start()

    def state(self, remind):
        self.answers["GET /state"] = (200, {"version": "2.15.0", "remind": remind})

    def test_state_in_both_languages_for_every_permission(self):
        self.serve()
        for minutes in (15, 120, None):
            for menu in ("allowed", "denied", "unknown", "old", "none"):
                for owner in ("here", "away", "unknown"):
                    self.state({"minutes": minutes, "menu": menu, "owner": owner})
                    for language, on in (("zh", "提醒      已打开。"), ("en", "Reminders      On. ")):
                        line, more = self.SHOWN[language][menu]
                        # Without an app that tells of the owner "you are not there" would be a guess.
                        now = self.NOW[language]["untold" if owner == "away" and menu in ("old", "none") else owner]
                        with self.subTest(minutes=minutes, menu=menu, owner=owner, language=language):
                            self.assertEqual(self.remind(language=language),
                                             (on + self.RULE[language].format(minutes) + "\n" + line + more if minutes else self.OFF[language] + line) + "\n" + now)
        self.assertEqual(set(self.asked), {("GET /state", "")})

    def test_status_shows_the_state_as_no_word_does(self):
        # codex, native and autostart take this word too.
        for language, says in (("zh", self.OFFLINE["zh"] + "。\n提醒      服务启动后才能看到\n"), ("en", self.OFFLINE["en"] + ".\nReminders      Shown once the service runs\n")):
            self.assertEqual(self.remind("status", language=language), says)
        self.serve()
        self.answers["GET /state"] = (200, {"version": "2.14.1"})
        self.assertEqual(self.remind("status"), self.OLDER["zh"])
        self.state({"minutes": 15, "menu": "allowed", "owner": "here"})
        for language, on in (("zh", "提醒      已打开。"), ("en", "Reminders      On. ")):
            self.assertEqual(self.remind("status", language=language),
                             on + self.RULE[language].format(15) + "\n" + self.SHOWN[language]["allowed"][0] + "\n" + self.NOW[language]["here"])
        self.assertEqual(set(self.asked), {("GET /state", "")})

    def test_state_that_this_command_does_not_know(self):
        self.serve()
        on = "提醒      已打开。" + self.RULE["zh"].format(15) + "\n"
        for remind, says in (
            # A service of a later version. The word says more than nothing, and moves no cursor.
            ({"minutes": 15, "menu": "novel\x1b[2J\nx", "owner": "away"}, on + "系统通知  novel[2J x\n" + self.NOW["zh"]["away"]),
            ({"minutes": 15, "menu": "none", "owner": "novel\x1b[2J\nx"}, on + self.SHOWN["zh"]["none"][0] + "\n现在      novel[2J x\n"),
            ({"minutes": 15, "menu": 7, "owner": 7}, on),
            ({"minutes": 15, "owner": "away"}, on + self.NOW["zh"]["away"]),
            # Where the owner is has to be said. Nothing is made of a service that does not say it.
            *(({"minutes": 15, "menu": "allowed", **odd}, on + "系统通知  已允许\n")
              for odd in ({}, {"here": True}, {"here": False}, {"owner": None}, {"owner": True}, {"owner": ["here"]})),
            ({"minutes": 15}, on),
            # "Off" is what null says, and nothing else says it.
            *(({**odd, "menu": "allowed", "owner": "away"}, "提醒      看不懂服务的回答，请更新 Pocket\n系统通知  已允许\n" + self.NOW["zh"]["away"])
              for odd in ({}, {"minutes": "15"}, {"minutes": True}, {"minutes": False}, {"minutes": 0}, {"minutes": 7.5}, {"minutes": [15]})),
        ):
            with self.subTest(remind):
                self.state(remind)
                self.assertEqual(self.remind(), says)
        self.state({"minutes": "15", "menu": "unknown"})
        self.assertEqual(self.remind(language="en"), "Reminders      The answer of the service makes no sense here. Update Pocket\nNotifications  You have not been asked yet\n")

    def test_state_without_a_service(self):
        says = {"zh": self.OFFLINE["zh"] + "。\n提醒      服务启动后才能看到\n", "en": self.OFFLINE["en"] + ".\nReminders      Shown once the service runs\n"}
        for language in ("zh", "en"):
            self.assertEqual(self.remind(language=language), says[language])
        # A service that was killed leaves its socket behind.
        with socket.socket(socket.AF_UNIX) as dead:
            dead.bind(str(self.base / "control.sock"))
        (self.base / "control.sock").chmod(0o600)
        self.assertEqual(self.remind(), says["zh"])

    def test_state_of_a_service_that_does_not_remind_yet(self):
        self.serve()
        for state in ({"version": "2.14.1"}, {"remind": {}}, {"remind": []}, {"remind": 15}, {"remind": None}, [], None, 7):
            with self.subTest(state):
                self.answers["GET /state"] = (200, state)
                self.assertEqual(self.remind(), self.OLDER["zh"])
        self.assertEqual(self.remind(language="en"), self.OLDER["en"])

    def test_state_of_a_service_that_does_not_answer(self):
        self.serve()
        # Neither "it is not running" nor "it does not remind yet" would be true.
        for answer, says in ((None, "本机服务暂不可用。"), ((500, None), "操作未完成 local\n")):
            self.answers["GET /state"] = answer
            self.assertTrue(self.remind(code=1).startswith(says))

    def allow(self, menu="allowed"):
        """A service that takes what it is told and answers what holds then."""
        self.answers["GET /state"] = (200, {"remind": {"minutes": 15, "menu": menu, "owner": "here"}} if menu else {})
        self.answers["POST /remind"] = lambda body: (200, {"minutes": json.loads(body)["minutes"]})

    def sent(self):
        """What was sent to change something, and forget it."""
        sent = [(question, body) for question, body in self.asked if question != "GET /state"]
        self.asked.clear()
        return sent

    SET = {"zh": "已设为 {} 分钟。", "en": "Set to {} minutes. "}
    # A setting never notifies: the service takes what is overdue by the new number as told.
    LATE = {"zh": "。改之前就等过了这个时间的不补\n", "en": ". What had waited longer than that before the change is not shown\n"}
    CLOSED = {
        "zh": "已关闭，这台 Mac 上不再提醒。手机不受影响，你走开时还没看过的照常响。\n",
        "en": "Off. This Mac no longer reminds you. Your phone is not affected: what you have not seen still rings there once you leave.\n",
    }
    KEPT = {"zh": "没有改动。", "en": "Nothing was changed. "}
    UNSURE = {
        "zh": "没有收到服务的确认，不知道改成了没有。用 ./omp-pocket remind 看一下。\n",
        "en": "The service did not confirm it, so it is not known whether anything was changed. See ./omp-pocket remind.\n",
    }

    def test_a_number_sends_exactly_that(self):
        self.serve()
        self.allow()
        for minutes in (5, 9, 15, 45, 100, 120):
            for language in ("zh", "en"):
                with self.subTest(minutes, language=language):
                    said = self.remind(str(minutes), language=language)
                    self.assertEqual(said, self.SET[language].format(minutes) + self.RULE[language].format(minutes) + self.LATE[language] + self.SHOWN[language]["allowed"][0] + "\n")
                    self.assertEqual(self.sent(), [("POST /remind", '{"minutes": %d}' % minutes)])

    def test_off_sends_null(self):
        self.serve()
        self.allow()
        for language in ("zh", "en"):
            # It is the Mac alone that is quiet then. The phone is told of the same replies as before.
            self.assertEqual(self.remind("off", language=language), self.CLOSED[language])
            self.assertEqual(self.asked, [("POST /remind", '{"minutes": null}')])
            self.asked.clear()

    def test_a_number_says_when_this_mac_cannot_show_it(self):
        self.serve()
        for menu in ("denied", "unknown", "old", "none", None):
            self.allow(menu)
            for language in ("zh", "en"):
                with self.subTest(menu, language=language):
                    line = "".join(self.SHOWN[language][menu]) + "\n" if menu else ""
                    self.assertEqual(self.remind("30", language=language), self.SET[language].format(30) + self.RULE[language].format(30) + self.LATE[language] + line)
        # It is set all the same when the second question has no answer.
        for answer in (None, (500, None), (200, b"{"), (200, b"\xff")):
            self.answers["GET /state"] = answer
            self.assertEqual(self.remind("30"), self.SET["zh"].format(30) + self.RULE["zh"].format(30) + self.LATE["zh"])

    def test_bad_words_send_nothing(self):
        self.serve()
        self.allow()
        for words in (["4"], ["121"], ["0"], ["-5"], ["+5"], ["05"], ["7.5"], ["15.0"], ["1e1"], ["1_5"], ["１５"], ["15 "], [" 15"], ["15\n"], [""], ["15m"],
                      ["99999999999"], ["on"], ["OFF"], ["Off"], ["null"], ["Status"], ["status", "15"], ["15", "status"], ["status", "status"], ["15", "off"], ["off", "off"], ["15", "15"], ["--minutes", "15"]):
            for language, usage in (
                ("zh", "操作未完成 使用 ./omp-pocket remind status 查看，remind off 关闭，remind 15 设为 15 分钟（5 到 120 的整数）\n"),
                ("en", "Action incomplete Use ./omp-pocket remind status to look, remind off to switch off, or remind 15 for 15 minutes (a whole number from 5 to 120)\n"),
            ):
                self.assertEqual(self.remind(*words, code=1, language=language), usage, words)
        self.assertEqual(self.asked, [])

    def test_no_service_changes_nothing(self):
        for word in ("30", "off"):
            self.assertEqual(self.remind(word, code=1), f"没有改动。{self.OFFLINE['zh']}，再执行 ./omp-pocket remind {word}。\n")
            self.assertEqual(self.remind(word, code=1, language="en"), f"Nothing was changed. {self.OFFLINE['en']}, then run ./omp-pocket remind {word} again.\n")
        with socket.socket(socket.AF_UNIX) as dead:
            dead.bind(str(self.base / "control.sock"))
        (self.base / "control.sock").chmod(0o600)
        self.assertTrue(self.remind("30", code=1).startswith("没有改动。Pocket 服务没有运行。"))

    def test_an_older_service_is_named(self):
        self.serve()
        for word in ("30", "off"):
            for language in ("zh", "en"):
                self.assertEqual(self.remind(word, code=1, language=language), self.KEPT[language] + self.OLDER[language])

    def test_a_service_that_is_stopping(self):
        self.serve()
        self.allow()  # It still answers how it stands.
        self.answers["POST /remind"] = (409, {"error": "busy"})
        for word in ("30", "off"):
            self.assertEqual(self.remind(word, code=1), f"没有改动。Pocket 正在停止。停下以后用 ./omp-pocket start 启动，再执行 ./omp-pocket remind {word}。\n")
            self.assertEqual(self.remind(word, code=1, language="en"), f"Nothing was changed. Pocket is stopping. Once it has stopped, start it with ./omp-pocket start, then run ./omp-pocket remind {word} again.\n")
        self.assertEqual(self.remind(), "提醒      已打开。" + self.RULE["zh"].format(15) + "\n系统通知  已允许\n" + self.NOW["zh"]["here"])

    def test_a_service_that_refuses(self):
        self.serve()
        self.answers["POST /remind"] = (400, {"error": "minutes"})
        self.assertEqual(self.remind("30", code=1), "没有改动。服务没有接受这个数。请更新 Pocket。\n")
        self.assertEqual(self.remind("30", code=1, language="en"), "Nothing was changed. The service did not accept this number. Update Pocket.\n")
        # The socket says "refused" when anything fails on the way, also after the minutes were set.
        for status, error in ((409, "refused"), (409, "a\x1b[2J\nb"), (500, "disk"), (409, None)):
            self.answers["POST /remind"] = (status, {"error": error})
            with self.subTest(error):
                self.assertEqual(self.remind("30", code=1), self.UNSURE["zh"])
                self.assertEqual(self.remind("30", code=1, language="en"), self.UNSURE["en"])

    def test_nothing_is_claimed_without_a_confirmation(self):
        self.serve()
        self.allow()
        for word, answer in (
            *((word, answer) for word in ("30", "off") for answer in (
                None, (404, b""), (500, None), (500, b"<html>"), (200, b""), (200, b"{"), (200, b"\xff"), (200, None), (200, []), (200, {}), (200, {"minutes": 31}), (200, {"ok": True}),
            )),
            ("30", (200, {"minutes": None})),
            ("30", (200, {"minutes": "30"})),
            ("off", (200, {"minutes": 30})),
            ("off", (200, {"minutes": 0})),
        ):
            self.answers["POST /remind"] = answer
            with self.subTest(word, answer=answer):
                self.assertEqual(self.remind(word, code=1), self.UNSURE["zh"])
        self.assertEqual(self.remind("30", code=1, language="en"), self.UNSURE["en"])

    def test_a_service_that_this_user_does_not_own_is_told_nothing(self):
        self.serve()
        self.allow()
        self.base.chmod(0o755)
        self.assertTrue(self.remind("30", code=1).startswith("操作未完成 请检查文件归属和权限"))
        self.base.chmod(0o700)
        (self.base / "control.sock").chmod(0o666)
        self.assertTrue(self.remind("30", code=1).startswith("本机服务暂不可用。请检查安装和目录权限"))
        self.assertEqual(self.asked, [])

    def test_help_names_it(self):
        for language, words in (("zh", "remind [分钟数 | off | status]   "), ("en", "remind [minutes | off | status]   ")):
            r = subprocess.run([COMMAND, "help"], env={**self.env, "OMP_POCKET_LANG": language}, text=True, capture_output=True, timeout=24)
            (line,) = [line for line in r.stdout.splitlines() if words in line]
            self.assertEqual(bool(re.search(r"[\u4e00-\u9fff]", line)), language == "zh", line)
        # Before setup there is no service that could keep it.
        (self.base / "settings.json").unlink()
        for words in ([], ["status"], ["30"], ["off"]):
            self.assertIn("./omp-pocket setup", self.remind(*words, code=1))
        (self.base / "settings.json").write_text("{}")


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
