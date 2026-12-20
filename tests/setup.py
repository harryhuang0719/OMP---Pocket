"""Local onboarding smoke test. Uses a temporary HOME and an offline connector."""

import http.client
import json
import os
import pty
import select
import shutil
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


class Setup(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir="/private/tmp", prefix="opk-install-")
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
exec /bin/sleep 80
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
                self.assertEqual(proc.wait(5), 0 if confirm == "yes" else 1)
                self.assertNotIn(DUMMY.encode(), log)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                os.close(master)
                os.close(slave)

    def test_documented_standalone_versions(self):
        for value in ("omp/19.6.1", "omp/19.7.0", "19.7.0 (standalone)"):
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
        self.assertIn("OMP Pocket 1.10.0", self.run_cli("--version"))
        self.assertIn("setup", self.run_cli("status", False))
        self.assertIn("setup", self.run_cli("native", False))
        self.assertIn("Mac 终端", self.run_cli("setup", False))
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
            self.assertIn("未绑定", self.run_cli("status"))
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
            self.assertIn("Mac 原生", self.run_cli("status"))
            self.run_cli("native off")
            self.assertIn("隔离工作区", self.run_cli("status"))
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


if __name__ == "__main__":
    unittest.main()
