"""Linux branches of the operator CLI, tested on any host by injecting the system name. No network."""

import ast
import atexit
import contextlib
import dataclasses
import errno
import fcntl
import http.client
import importlib
import inspect
import io
import json
import os
import pwd
import re
import shlex
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unicodedata
import unittest
import warnings
import zlib
from pathlib import Path
from unittest import mock
from unittest.mock import patch
from urllib.parse import unquote

APP = Path(__file__).resolve().parent.parent
# Real temporary root: /tmp is a symlink on macOS (same rule as scratch_root() in tests/setup.py).
SCRATCH = "/private/tmp" if sys.platform == "darwin" else os.path.realpath(tempfile.gettempdir())
# selfhost and pocket read HOME when they are imported (selfhost.HOME; pocket.BASE and SOCK). They are imported
# under an empty throwaway HOME, so that these constants are the same on every machine and never point into the
# caller's home. HOME stays there for the whole run: the tests' child processes do not need the caller's home either.
IMPORT_HOME = Path(tempfile.mkdtemp(dir=SCRATCH, prefix="opk-cli-home-"))
atexit.register(shutil.rmtree, IMPORT_HOME, ignore_errors=True)
os.environ["HOME"] = str(IMPORT_HOME)
os.environ["OMP_POCKET_LANG"] = "zh"  # Pin the original diagnostic strings. English has its own checks.
sys.path.insert(0, str(APP / "scripts"))
sys.path.insert(0, str(APP / "tests" / "linux"))
import verify  # noqa: E402
import checks  # noqa: E402
import selfhost  # noqa: E402
import pocket  # noqa: E402
import linux_service  # noqa: E402
import linux_doctor  # noqa: E402
import installer  # noqa: E402
import network  # noqa: E402

# The verification tests below build temporary git repositories; never start an fsmonitor daemon for them.
os.environ.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.fsmonitor", GIT_CONFIG_VALUE_0="false")


def scratch_dir(case):
    """A new directory under SCRATCH, removed when the test ends."""
    path = Path(tempfile.mkdtemp(dir=SCRATCH))
    case.addCleanup(shutil.rmtree, path, ignore_errors=True)
    return path


def gone(pid, seconds=3.0):
    """Whether process `pid` is gone within `seconds`."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.05)
    return False


def kill_quietly(pid):
    with contextlib.suppress(ProcessLookupError):
        os.kill(pid, signal.SIGKILL)


LINUX_PASS = [
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "all_proxy",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
]
TERMINAL = {
    "HTTPS_PROXY": "http://proxy.internal:3128",
    "no_proxy": "",
    "all_proxy": "socks5://proxy.internal:1080",
    "XDG_RUNTIME_DIR": "/run/user/1000",
    "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus",
    "OPENAI_API_KEY": "sk-never",
    "OMP_PROFILE": "work",
    "PI_CODING_AGENT_DIR": "/elsewhere",
    "PI_CONFIG_DIR": ".elsewhere",
    "XDG_DATA_HOME": "/data",
}


def typescript(module, expression):
    """Evaluate an expression over `m`, a module of this repository, with bun."""
    bun = shutil.which("bun") or shutil.which("bun", path=selfhost.PATH)
    if not bun:
        raise AssertionError("bun not found; the TypeScript side cannot be compared")
    code = "import * as m from " + json.dumps(module) + "; console.log(JSON.stringify(" + expression + "));"
    r = subprocess.run([bun, "--no-env-file", "-e", code], cwd=APP, capture_output=True, text=True, timeout=60)
    if r.returncode:  # T4-R2: what bun printed is the diagnosis
        raise AssertionError(f"bun exited with {r.returncode} for {code}\nstdout:\n{r.stdout}\nstderr:\n{r.stderr}")
    return json.loads(r.stdout)


def log_with_exit(case, path, code):
    """A step log without its last line, which must be the runner's own line with the step's exit code (PP-11)."""
    lines = Path(path).read_text().splitlines(keepends=True)
    case.assertRegex(lines[-1], r"^--- exit %s \(\d+ s\) ---\n$" % code)
    return "".join(lines[:-1])


def profile_home(case):
    tmp = tempfile.TemporaryDirectory(dir=SCRATCH, prefix="opk-cli-")
    case.addCleanup(tmp.cleanup)
    home = Path(tmp.name)
    root = home / ".config/omp-pocket"
    root.mkdir(parents=True, mode=0o700)
    for name, value in {
        "HOME": home,
        "ROOT": root,
        "SETTINGS": root / "settings.json",
        "TOKEN": root / "tunnel.token",
        "INGRESS": root / "pocket.sock",
        "CONTROL": root / "control.sock",
    }.items():
        patcher = mock.patch.object(selfhost, name, value)
        patcher.start()
        case.addCleanup(patcher.stop)
    return home, root


class ImportHome(unittest.TestCase):  # TESTS-2
    def test_cli_modules_were_imported_under_a_throwaway_home(self):
        self.assertEqual(IMPORT_HOME.parent, Path(SCRATCH))
        self.assertEqual(pocket.BASE, IMPORT_HOME / ".config/omp-pocket")
        self.assertFalse(hasattr(pocket, "LEGACY"))
        self.assertEqual(selfhost.HOME, IMPORT_HOME)
        for path in (pocket.BASE, pocket.SOCK):
            self.assertTrue(path.is_relative_to(IMPORT_HOME), path)


class ServiceEnv(unittest.TestCase):
    def test_system_name(self):
        self.assertEqual(selfhost.system_name("darwin"), "darwin")
        for name in ("linux", "linux2"):
            self.assertEqual(selfhost.system_name(name), "linux")
        for name in ("win32", "cygwin", "freebsd14", "aix"):
            self.assertEqual(selfhost.system_name(name), "other")
        self.assertEqual(selfhost.SYSTEM, selfhost.system_name(sys.platform))

    def test_darwin_path_and_env_are_the_977aa59_values(self):
        home = selfhost.HOME
        path = f"{home}/.local/bin:{home}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        self.assertEqual(selfhost.service_path("darwin"), path)
        self.assertEqual(
            list(selfhost.service_env("darwin", TERMINAL).items()),
            [("HOME", str(home)), ("USER", home.name), ("PATH", path), ("LANG", "en_US.UTF-8")],
        )

    def test_linux_path_lang_and_pass_through(self):
        home = selfhost.HOME
        path = f"{home}/.local/bin:{home}/.bun/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"
        self.assertEqual(selfhost.service_path("linux"), path)
        self.assertEqual(
            list(selfhost.service_env("linux", TERMINAL).items()),
            [
                ("HOME", str(home)),
                ("USER", home.name),
                ("PATH", path),
                ("LANG", "C.UTF-8"),
                ("HTTPS_PROXY", "http://proxy.internal:3128"),
                ("all_proxy", "socks5://proxy.internal:1080"),
                ("XDG_RUNTIME_DIR", "/run/user/1000"),
                ("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus"),
            ],
        )

    def test_module_values_follow_this_host(self):
        self.assertEqual(selfhost.PATH, selfhost.service_path(selfhost.SYSTEM))
        self.assertEqual(selfhost.ENV, selfhost.service_env(selfhost.SYSTEM))

    def test_typescript_uses_the_same_names_path_and_locale(self):
        self.assertEqual(list(selfhost.PASS_THROUGH), LINUX_PASS)
        ts = typescript(
            "./src/platform.ts",
            '{ names: m.passThroughNames("linux"), env: m.isolatedEnv('
            + json.dumps(str(selfhost.HOME))
            + ', {}, "linux"), darwinLang: m.serviceLang("darwin") }',
        )
        self.assertEqual(ts["names"], list(selfhost.PASS_THROUGH))
        self.assertEqual(ts["env"]["PATH"], selfhost.service_path("linux"))
        self.assertEqual(ts["env"]["LANG"], selfhost.service_env("linux", {})["LANG"])
        self.assertEqual(ts["darwinLang"], selfhost.service_env("darwin", {})["LANG"])


class Lsof(unittest.TestCase):
    def test_candidates_match_typescript(self):
        self.assertEqual(selfhost.LSOF_CANDIDATES, ("/usr/sbin/lsof", "/usr/bin/lsof"))
        self.assertEqual(typescript("./src/desktop.ts", "m.LSOF_CANDIDATES"), list(selfhost.LSOF_CANDIDATES))

    def test_first_usable_candidate_wins(self):
        probed = []
        self.assertEqual(selfhost.lsof_path(lambda p: probed.append(p) or True), "/usr/sbin/lsof")
        self.assertEqual(probed, ["/usr/sbin/lsof"])
        self.assertEqual(selfhost.lsof_path(lambda p: p == "/usr/bin/lsof"), "/usr/bin/lsof")
        self.assertIsNone(selfhost.lsof_path(lambda p: False))

    def test_linux_requires_lsof_with_the_apt_hint(self):
        with self.assertRaises(ValueError) as caught:
            selfhost.require_lsof("linux", lambda p: False)
        self.assertEqual(str(caught.exception), "未找到 lsof，请先执行 sudo apt install lsof。")
        self.assertIsNone(selfhost.require_lsof("linux", lambda p: p == "/usr/bin/lsof"))

    def test_darwin_never_probes_lsof(self):
        self.assertIsNone(selfhost.require_lsof("darwin", lambda p: self.fail("probed " + p)))

    def start_without_lsof(self, system):
        """Run selfhost.start with lsof missing and the relay port held; return (port, error text)."""
        with tempfile.TemporaryDirectory(dir=SCRATCH, prefix="opk-cli-") as tmp, socket.socket() as holder:
            holder.bind(("127.0.0.1", 0))
            holder.listen()
            port = holder.getsockname()[1]
            root = Path(tmp)
            with patch.multiple(
                selfhost,
                SYSTEM=system,
                ROOT=root,
                SETTINGS=root / "settings.json",
                TOKEN=root / "tunnel.token",
                CONTROL=root / "control.sock",
                INGRESS=root / "pocket.sock",
                private=lambda *a, **k: None,
                connected=lambda path: False,
                tool=lambda name: "/usr/bin/true",
                require_bun=lambda binary: None,
                lsof_path=lambda exists=None: None,
            ), patch.object(selfhost.subprocess, "Popen", side_effect=AssertionError("a process was started")):
                with self.assertRaises(ValueError) as caught:
                    selfhost.start(lambda *a, **k: {}, {"relayPort": port})
        return port, str(caught.exception)

    def test_linux_start_refuses_before_the_port_probe(self):
        port, message = self.start_without_lsof("linux")
        self.assertEqual(message, selfhost.LSOF_MISSING)

    def test_darwin_start_goes_on_to_the_port_probe(self):
        port, message = self.start_without_lsof("darwin")
        self.assertEqual(message, f"回环端口 {port} 已占用。请检查是否已有另一个 Pocket 服务。")


class KeepAwakeStatus(unittest.TestCase):
    """/state leaves keepAwake out where keep-awake is unsupported; status then prints no keep-awake line."""

    @classmethod
    def setUpClass(cls):
        cls.pocket = importlib.import_module("pocket")

    def render(self, **extra):
        st = {"enrolled": True, "paired": False, "pending": None, "relay": "ws://127.0.0.1:17864",
              "live": [], "archive": [], **extra}
        out = io.StringIO()
        with mock.patch.object(self.pocket, "url", lambda: "https://pocket.example.invalid/"), \
                contextlib.redirect_stdout(out):
            self.pocket.status(st)
        return out.getvalue()

    def test_status_has_no_keep_awake_line_without_the_key(self):
        self.assertNotIn("长任务保活", self.render())

    def test_status_keeps_the_mac_keep_awake_line(self):
        self.assertIn("长任务保活  待命   手机 /health 可调整", self.render(keepAwake=True, awake=False))
        self.assertIn("长任务保活  生效中", self.render(keepAwake=True, awake=True))
        self.assertIn("长任务保活  关闭", self.render(keepAwake=False, awake=False))


class Reasons(unittest.TestCase):
    """Why Codex or OMP cannot be read: the codes of the service and their words in the terminal and in the menu."""

    OMP = ("lsof", "registry", "version", "folder", "failed")
    # One line of a menu has less room than a terminal.
    SHORTER = {
        ("codex", "missing", "zh"),
        ("codex", "link", "en"),
        ("codex", "mode", "en"),
        ("codex", "newer", "en"),
        ("codex", "column", "en"),
        ("codex", "side", "zh"), ("codex", "side", "en"),
        ("codex", "failed", "en"),
        ("omp", "folder", "en"),
    }

    @staticmethod
    def table(name):
        text = (APP / "macos/Waiting.swift").read_text(encoding="utf-8")
        return re.search(rf"^let {name}: .*? = \[\n(.*?)^\]\n", text, re.M | re.S)[1]

    @classmethod
    def menu(cls):
        """The table in macos/Waiting.swift."""
        table = cls.table("waitingReasons")
        found = {}
        for line in table.splitlines():
            if source := re.fullmatch(r'    "(\w+)": \[', line):
                words = found[source[1]] = {}
            elif row := re.fullmatch(r'        "(\w+)": \("([^"\\]+)", "([^"\\]+)"\),', line):
                words[row[1]] = row.groups()[1:]
            elif line != "    ],":
                raise AssertionError("a line that this test cannot read: " + line)
        return found

    def test_every_code_of_the_service_has_words(self):
        codes = typescript("./src/codex.ts", "m.codexReasons")
        self.assertIn("marker", codes)
        self.assertEqual(list(selfhost.REASONS["codex"]), codes)
        self.assertEqual(tuple(selfhost.REASONS["omp"]), self.OMP)
        self.assertLessEqual({reason.partition(":")[0] for reason in selfhost.CODEX_FOLDER}, set(codes))
        for source, words in (*selfhost.REASONS.items(), ("folder", selfhost.CODEX_FOLDER)):
            for code, (zh, en) in words.items():
                with self.subTest(source + " " + code):
                    self.assertRegex(zh, r"[\u4e00-\u9fff]")
                    self.assertNotRegex(en, r"[^\x20-\x7e]")
                    self.assertEqual(zh.count("{x}"), en.count("{x}"))
                    for text in (zh, en):
                        self.assertEqual(text.strip(), text)
                        self.assertNotEqual(text, code)
                        self.assertNotIn(text[-1], "。.")  # It stands in the middle of a line.
                        # Typed alone, "codex on" starts Codex with "on" as the task.
                        self.assertNotRegex(text, r"(?<!\./omp-pocket )codex (on|off|status)")

    def test_a_reason_says_what_to_do(self):
        """Or that nothing has to be done. The few that only say what is wrong name the file that it is about."""
        only = {("codex", "off"), ("codex", "kind"), ("codex", "link"), ("codex", "owner")}
        found = set()
        for source, words in (*selfhost.REASONS.items(), ("folder", selfhost.CODEX_FOLDER)):
            for code, (zh, en) in words.items():
                with self.subTest(source + " " + code):
                    says = [bool(re.search(r"执行|更新|打开一次|重开|chmod|核对|自己再试", zh)), bool(re.search(r"\b(run|[Uu]pdate|open Codex|opening Codex|reopen|chmod|check|again)\b", en))]
                    self.assertEqual(says[0], says[1])
                    if not says[0]:
                        found.add((source, code))
        self.assertEqual(found, only)

    def test_the_codes_of_omp_are_those_in_its_source(self):
        """What shared() in src/mac-catalog.ts and the functions that it asks refuse with. A function that it comes to
        ask later is not found here."""
        found = set()
        for file, start in (
            ("mac-catalog.ts", "  async shared("),
            ("mac-catalog.ts", "  private async present("),
            ("mac-catalog.ts", "  private filesOf("),
            ("desktop.ts", "export async function peerPids("),
            ("collab.ts", "export async function sharedHosts("),
            ("collab.ts", "async function shareCli("),
            ("collab.ts", "function listing("),
            ("waiting-omp.ts", "  private async look("),
        ):
            with self.subTest(start):
                text = (APP / "src" / file).read_text(encoding="utf-8")
                (body,) = re.findall("^" + re.escape(start) + ".*?^" + " " * (len(start) - len(start.lstrip())) + "}$", text, re.M | re.S)
                # Asking for a link is another question, and what the list said is only passed on.
                body = body.replace('args[0] === "link" ? "link" : ', "").replace("unreadable: windows.unreadable", "")
                codes = re.findall(r'(?:Fault|requireThat)\([^;]*?\b\d{3}, "(\w+)"\)|unreadable: [^}]*?"(\w+)"', body)
                self.assertEqual(len(codes), len(re.findall(r"new Fault\(|requireThat\(|unreadable: ", body)), "a code that this test cannot read")
                found |= {a or b for a, b in codes}
        self.assertEqual(found, set(self.OMP))

    def test_the_menu_says_the_same(self):
        menu = self.menu()
        self.assertEqual({s: list(w) for s, w in menu.items()}, {s: list(w) for s, w in selfhost.REASONS.items()})
        other = set()
        for source, words in selfhost.REASONS.items():
            for code, full in words.items():
                for language, long, short in zip(("zh", "en"), full, menu[source][code]):
                    if long != short:
                        other.add((source, code, language))
                        self.assertLess(len(short), len(long), code)
                        self.assertEqual(short.count("{x}"), long.count("{x}"), code)
        self.assertEqual(other, self.SHORTER)
        # The folder itself: word for word the same.
        rows = re.findall(r'^    "([\w:]+)": \("([^"\\]+)", "([^"\\]+)"\),$', self.table("codexFolder"), re.M)
        self.assertEqual({code: (zh, en) for code, zh, en in rows}, selfhost.CODEX_FOLDER)
        self.assertEqual(len(rows), len(self.table("codexFolder").splitlines()), "a line that this test cannot read")
        # And its own test, which measures the lines, leaves no code out.
        text = (APP / "tests/menu-client.swift").read_text(encoding="utf-8")
        table = re.search(r"static let reasons = \[\n(.*?)^    \]\n", text, re.M | re.S)[1]
        measured = {s: set(re.findall(r'"(\w+)[:"]', rest)) for s, rest in re.findall(r'"(\w+)": \[(.*?)\]', table, re.S)}
        self.assertEqual(measured, {s: set(w) for s, w in selfhost.REASONS.items()})
        self.assertLessEqual(set(selfhost.CODEX_FOLDER), set(re.findall(r'"([\w:.-]+)"', table)))

    def test_a_code_is_taken_apart_at_its_first_colon(self):
        for source, reason, zh, en in (
            ("codex", "off", "没有打开", "switched off"),
            ("codex", "missing:folder", "找不到它的文件夹，重新执行 ./omp-pocket codex on", "its folder is missing, run ./omp-pocket codex on again"),
            ("codex", "missing:state_5.sqlite", "找不到 state_5.sqlite，打开一次 Codex 就有，还没有就更新 Codex", "state_5.sqlite is missing, open or update Codex"),
            # "The folder is not a folder" would be no sentence.
            ("codex", "kind:folder", "它的文件夹变成了一个文件，重新执行 ./omp-pocket codex on", "its folder is now a file, run ./omp-pocket codex on again"),
            ("codex", "kind:state_5.sqlite", "state_5.sqlite 不是普通文件", "state_5.sqlite is not a plain file"),
            ("codex", "link:folder", "Codex 的文件夹是链接，重新执行 ./omp-pocket codex on", "its folder is a link, run ./omp-pocket codex on again"),
            ("codex", "link:queue_1.sqlite", "queue_1.sqlite 是链接，Pocket 不跟着链接走", "queue_1.sqlite is a link, and Pocket does not follow links"),
            ("codex", "owner:folder", "它的文件夹是别的用户的，重新执行 ./omp-pocket codex on", "its folder is not yours, run ./omp-pocket codex on again"),
            ("codex", "owner:state_5.sqlite", "state_5.sqlite 是别的用户的", "state_5.sqlite belongs to another user"),
            ("codex", "mode:folder", "Codex 的文件夹别人也能改，在终端用 chmod go-w 去掉", "others can change the Codex folder, use chmod go-w"),
            ("codex", "mode:state_5.sqlite", "state_5.sqlite 别人也能改，在终端用 chmod go-w 去掉", "others can change state_5.sqlite, use chmod go-w"),
            ("codex", "column:threads.name", "请更新 Pocket 和 Codex（threads.name）", "update Pocket and Codex (threads.name)"),
            ("codex", "table:a:b", "请更新 Pocket 和 Codex（a:b）", "update Pocket and Codex (a:b)"),
            ("codex", "failed:state_5.sqlite", "state_5.sqlite 打不开，重开 Codex 试试", "state_5.sqlite cannot be opened, try to reopen Codex"),
            # Without a file it is the folder that may not be read, see read() in src/codex.ts.
            ("codex", "failed", "它的文件夹打不开，重新执行 ./omp-pocket codex on", "its folder will not open, run ./omp-pocket codex on again"),
            ("codex", "missing", "找不到 Codex 的记录，打开一次 Codex 就有，还没有就更新 Codex", "a record of Codex is missing, open or update Codex"),
            ("codex", "slow", "上次读太久没读完，Pocket 十分钟内会自己再试", "it took too long, Pocket tries again within ten minutes"),
            ("omp", "version", "这个版本还不认识，请更新 Pocket", "this version is not known yet, update Pocket"),
            ("omp", "lsof", "没查出哪些窗口连着 Pocket，稍后会自己再试", "its windows were not found, Pocket tries again by itself"),
            ("omp", "registry", "OMP 没有回答，稍后会自己再试", "OMP did not answer, Pocket tries again by itself"),
            ("omp", "folder", "打开的窗口都没有可以读的对话文件，请核对 ~/.omp/agent 的权限", "no access to its conversations, check the permissions in ~/.omp/agent"),
            ("omp", "failed", "读窗口时出了错，稍后会自己再试", "reading its windows failed, Pocket tries again by itself"),
            # A service of a later version. The code says more than nothing.
            ("codex", "novel:state_9.sqlite", "novel:state_9.sqlite", "novel:state_9.sqlite"),
            ("codex", "lsof", "lsof", "lsof"),
            ("other", "folder", "folder", "folder"),
            ("omp", "missing:folder", "missing:folder", "missing:folder"),
        ):
            for language, words in (("zh", zh), ("en", en)):
                with self.subTest(source + " " + reason, language=language), mock.patch.object(selfhost, "LANGUAGE", language):
                    self.assertEqual(selfhost.reason_words(source, reason), words)


class CodexSwitch(unittest.TestCase):
    """What tests/setup.py cannot reach from outside. It has the tests of ./omp-pocket codex itself."""

    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.home, self.root = profile_home(self)
        (self.root / "settings.json").write_text("{}")
        for name, value in (("BASE", self.root), ("SOCK", self.root / "control.sock")):
            patcher = mock.patch.object(pocket, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def main(self, *words):
        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["pocket.py", *words]), contextlib.redirect_stdout(out):
            return pocket.main(), out.getvalue()

    def test_without_any_variable_it_stays_in_this_profile(self):
        (self.home / ".codex").mkdir(mode=0o700)
        bare = {k: v for k, v in os.environ.items() if k not in ("HOME", "CODEX_HOME", "CODEX_SQLITE_HOME")}
        # Without HOME Python asks here, and would get the real home of whoever runs this test.
        real = mock.patch.object(pwd, "getpwuid", side_effect=AssertionError("the home of this account"))
        with mock.patch.dict(os.environ, bare, clear=True), real:
            self.assertEqual(self.main("codex", "on")[0], 0)
            self.assertEqual((self.root / "codex.json").read_text(), '{"home": "' + str(self.home / ".codex") + '"}')
            self.assertIn(str(self.home / ".codex"), self.main("codex")[1])
            self.assertIn("  Codex       已打开", selfhost.codex_line())
            self.assertEqual(self.main("codex", "off")[0], 0)
        self.assertFalse((self.root / "codex.json").exists())

    def test_a_path_that_leaves_no_room_in_the_file(self):
        # No folder on a Mac can have such a path, so this asks for the file alone.
        for letter in ("a", "账"):
            most = (4096 - len('{"home": "/"}')) // len(letter.encode())
            self.assertLessEqual(len(pocket.codex_file("/" + letter * most)), 4096)
            with self.assertRaisesRegex(ValueError, "路径太长"):
                pocket.codex_file("/" + letter * (most + 1))
        for odd in ("\n", "\x7f", "\udcff"):  # The last is a byte that is no text, as Python has it.
            with self.assertRaisesRegex(ValueError, "换行一类"):
                pocket.codex_file("/a" + odd)

    def test_the_file_is_private_and_whole_when_it_takes_its_place(self):
        folder, marker, told = self.home / ".codex", self.root / "codex.json", []
        folder.mkdir(mode=0o700)
        marker.write_bytes(b"the old one")
        make, move = tempfile.NamedTemporaryFile, os.replace

        def state(path):
            return Path(path).parent, stat.S_IMODE(os.lstat(path).st_mode), Path(path).read_text()

        def made(*args, **kw):
            file = make(*args, **kw)
            told.append(("made", *state(file.name)))
            return file

        def moved(new, place):
            told.append(("moved", *state(new), place, marker.read_bytes()))
            move(new, place)

        # Nothing helps the new file to its mode here: it has it from the first byte, or not at all.
        os.umask(0)
        with mock.patch.dict(os.environ, {"CODEX_HOME": str(folder), "CODEX_SQLITE_HOME": ""}), mock.patch.object(os, "umask"), \
                mock.patch.object(tempfile, "NamedTemporaryFile", made), mock.patch.object(os, "replace", moved):
            self.assertEqual(self.main("codex", "on")[0], 0)
        text = '{"home": "' + str(folder) + '"}'
        self.assertEqual(told, [("made", self.root, 0o600, ""), ("moved", self.root, 0o600, text, marker, b"the old one")])
        self.assertEqual(state(marker), (self.root, 0o600, text))

    def test_a_configuration_folder_of_another_user_is_left_alone(self):
        (self.home / ".codex").mkdir(mode=0o700)
        with mock.patch.object(os, "getuid", return_value=os.getuid() + 1):
            for action in ("on", "off"):
                with self.subTest(action), self.assertRaisesRegex(ValueError, "文件归属"):
                    self.main("codex", action)

    def test_a_switch_file_of_another_user_does_not_count(self):
        marker = self.root / "codex.json"
        marker.write_text('{"home": "/made/up"}')
        marker.chmod(0o600)
        self.assertEqual(selfhost.codex_marker(), (True, "/made/up"))
        # No test can make a file of somebody else. So the same one is looked at as another user.
        with mock.patch.object(os, "getuid", return_value=os.getuid() + 1):
            self.assertEqual(selfhost.codex_marker(), (True, None))

    def test_a_service_that_hangs_does_not_hold_the_doctor_up(self):
        with mock.patch.object(pocket, "Local") as local, mock.patch.object(selfhost, "doctor") as doctor:
            self.main("doctor")
            local.return_value.getresponse.side_effect = TimeoutError
            (ask,), _ = doctor.call_args
            self.assertRaises(TimeoutError, ask)
        local.assert_called_once_with("pocket.local", timeout=5)

    def test_the_doctor_takes_a_state_that_is_no_object(self):
        (self.root / "codex.json").write_text('{"home": "/made/up"}')
        (self.root / "codex.json").chmod(0o600)
        for status, body, words in (
            *((200, body, "已打开，正在运行的服务还不会读，请重启或更新 Pocket") for body in (b"[]", b"null", b"7", b'"codex"')),
            (500, b"[]", "已打开，服务没有回答"),
        ):
            with self.subTest(body, status=status), mock.patch.object(pocket, "Local") as local:
                local.return_value.getresponse.return_value = mock.Mock(status=status, read=lambda _, body=body: body)
                self.assertEqual(selfhost.codex_line(pocket.codex_state), "  Codex       " + words)


class RemindSwitch(unittest.TestCase):
    """What tests/setup.py cannot reach from outside. It has the tests of ./omp-pocket remind on a Mac."""

    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.home, self.root = profile_home(self)
        (self.root / "settings.json").write_text("{}")
        for name, value in (("BASE", self.root), ("SOCK", self.root / "control.sock")):
            patcher = mock.patch.object(pocket, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def main(self, *words, system="linux", language="zh", release="6.8.0-generic"):
        out = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["pocket.py", *words]),
            mock.patch.object(selfhost, "SYSTEM", system),
            mock.patch.object(selfhost, "LANGUAGE", language),
            mock.patch.object(os, "uname", return_value=mock.Mock(release=release)),
            contextlib.redirect_stdout(out),
        ):
            return pocket.main(), out.getvalue()

    def test_elsewhere_there_is_nothing_to_set_and_nothing_is_asked(self):
        for release, name in (("6.8.0-generic", "Linux"), ("5.15.167.4-microsoft-standard-WSL2", "WSL2")):
            for language, says in (
                ("zh", f"没有可以设的。这种提醒由 Mac 的菜单栏程序显示，这台电脑是 {name}。手机上的提醒和它无关，照常发。\n"),
                ("en", f"There is nothing to set. These reminders are shown by the menu bar app of a Mac, and this computer runs {name}. Alerts on your phone do not depend on them.\n"),
            ):
                # To look is no mistake. What was told to set something and did not must not end as if it had.
                for words, code in (((), 0), (("status",), 0), (("status", "15"), 1), (("15",), 1), (("off",), 1), (("4",), 1), (("on",), 1), (("15", "off"), 1)):
                    with self.subTest(words, language=language, name=name), \
                            mock.patch.object(pocket, "Local", side_effect=AssertionError("the service was asked")):
                        self.assertEqual(self.main("remind", *words, language=language, release=release), (code, says))
        self.assertEqual([p.name for p in self.root.iterdir()], ["settings.json"])

    def test_only_a_mac_has_it_in_the_help(self):
        for language in ("zh", "en"):
            self.assertNotIn("remind", self.main("help", language=language)[1])
            self.assertIn("\n              remind [", self.main("help", system="darwin", language=language)[1])

    def test_a_service_that_hangs_does_not_hold_the_command_up(self):
        rule = "写完 30 分钟还没看过的回复，在这台 Mac 上提醒一次，不响。改之前就等过了这个时间的不补\n"
        with mock.patch.object(pocket, "Local") as local:
            # Told, and no answer. Whether it was changed is not known.
            local.return_value.getresponse.side_effect = socket.timeout
            self.assertEqual(self.main("remind", "30", system="darwin"), (1, "没有收到服务的确认，不知道改成了没有。用 ./omp-pocket remind 看一下。\n"))
            local.assert_called_once_with("pocket.local", timeout=5)
            # Set, and no answer to how it stands.
            local.reset_mock()
            set_ = mock.Mock(status=200, read=lambda _: b'{"minutes": 30}')
            local.return_value.getresponse.side_effect = [set_, socket.timeout]
            self.assertEqual(self.main("remind", "30", system="darwin"), (0, "已设为 30 分钟。" + rule))
            self.assertEqual(local.call_args_list, [mock.call("pocket.local", timeout=5)] * 2)
            # Only asked. main() leaves the words to who calls it.
            local.return_value.getresponse.side_effect = socket.timeout
            self.assertRaises(socket.timeout, self.main, "remind", system="darwin")

    def test_a_service_that_goes_away_or_talks_nonsense(self):
        unsure = (1, "没有收到服务的确认，不知道改成了没有。用 ./omp-pocket remind 看一下。\n")
        done = (0, "已设为 30 分钟。写完 30 分钟还没看过的回复，在这台 Mac 上提醒一次，不响。改之前就等过了这个时间的不补\n")
        set_ = mock.Mock(status=200, read=lambda _: b'{"minutes": 30}')
        with mock.patch.object(pocket, "Local") as local:
            # Told, then cut off. Each of these is a family of its own.
            for trouble in (http.client.BadStatusLine("nonsense"), ConnectionResetError(), BrokenPipeError()):
                with self.subTest(repr(trouble)):
                    local.return_value.getresponse.side_effect = trouble
                    self.assertEqual(self.main("remind", "30", system="darwin"), unsure)
            # Set, and stopped before it was asked how it stands. Or what comes then is no answer.
            for trouble in (FileNotFoundError(), ConnectionRefusedError(), http.client.BadStatusLine("nonsense")):
                with self.subTest("second " + repr(trouble)):
                    local.return_value.getresponse.side_effect = [set_, trouble]
                    self.assertEqual(self.main("remind", "30", system="darwin"), done)


class StartChecks(unittest.TestCase):
    def setUp(self):
        self.home, self.root = profile_home(self)
        for name in ("settings.json", "tunnel.token", "connector.yml"):
            (self.root / name).write_text("{}")
            (self.root / name).chmod(0o600)

    def test_held_lock_raises_busy_with_the_old_message(self):
        with open(self.root / "operator.lock", "a") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(selfhost.Busy) as caught:
                with selfhost.locked():
                    pass
        self.assertIsInstance(caught.exception, ValueError)
        self.assertEqual(str(caught.exception), "另一个启动或配置操作正在进行，请稍后再试。")

    def test_live_ingress_without_control_is_running(self):
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(self.root / "pocket.sock"))
            os.chmod(self.root / "pocket.sock", 0o600)
            server.listen()
            with self.assertRaises(selfhost.Running) as caught:
                selfhost.prepare({})
        self.assertEqual(str(caught.exception), "已有入口正在运行。请稍后用 ./omp-pocket check 核对。")

    def test_linux_without_lsof_stops_before_tmux_and_the_port_probe(self):
        with (
            mock.patch.object(selfhost, "tool", lambda name: "/usr/bin/" + name),
            mock.patch.object(selfhost, "lsof_path", lambda exists=None: None),
            mock.patch.object(selfhost, "require_tmux", side_effect=AssertionError("tmux checked")),
            mock.patch.object(selfhost.socket, "socket", side_effect=AssertionError("port probed")),
        ):
            with self.assertRaises(ValueError) as caught:
                selfhost.prepare({}, "linux")
        self.assertEqual(str(caught.exception), selfhost.LSOF_MISSING)

    def test_a_missing_tool_points_to_this_systems_guide(self):  # DOCS-1
        texts = {"linux": "未找到 tmux，请按 docs/LINUX.md 安装。", "darwin": "未找到 tmux，请按 README 安装。"}
        with mock.patch.object(selfhost, "PATH", str(scratch_dir(self))):
            for system, other in (("linux", "darwin"), ("darwin", "linux")):
                with mock.patch.object(selfhost, "SYSTEM", other), self.assertRaises(ValueError) as caught:
                    selfhost.tool("tmux", system)
                self.assertEqual(str(caught.exception), texts[system])
                with mock.patch.object(selfhost, "SYSTEM", system), self.assertRaises(ValueError) as caught:
                    selfhost.tool("tmux")  # as start, serve and spawn call it: this host's system
                self.assertEqual(str(caught.exception), texts[system])

    def test_spawn_keeps_the_detached_manual_start(self):
        proc = mock.Mock()
        proc.poll.return_value = None
        with (
            mock.patch.object(selfhost.subprocess, "Popen", return_value=proc) as popen,
            mock.patch.object(selfhost, "tool", lambda name: "/opt/bun/bin/" + name),
            mock.patch.object(selfhost, "connected", lambda path: True),
            mock.patch.object(selfhost, "stop_guard") as earlier,
            mock.patch.object(selfhost, "end_leftovers") as cleared,
        ):
            selfhost.spawn()
        earlier.assert_called_once_with()
        cleared.assert_called_once_with(self.root)
        popen.assert_called_once_with(
            [sys.executable, "-I", str(selfhost.APP / "scripts/guard.py"), str(self.root), "operator.lock", "own", "--",
             "/opt/bun/bin/bun", "--no-env-file", str(selfhost.APP / "scripts/live.ts")],
            env=selfhost.ENV,
            cwd=self.root,
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.assertNotIn("POCKET_SUPERVISED", selfhost.ENV)

    def test_start_reuses_a_running_service_or_spawns_one(self):
        calls = []

        def api(path="", **body):
            calls.append((path, body))
            return {"connector": "stopped"}

        with (
            mock.patch.object(selfhost, "prepare", return_value=True),
            mock.patch.object(selfhost, "spawn", side_effect=AssertionError("spawned")),
            mock.patch.object(selfhost, "confirm_tunnel", return_value=0),
        ):
            self.assertEqual(selfhost.start(api, {}), 0)
        self.assertEqual(calls, [("", {}), ("/connector", {"confirm": True})])
        with (
            mock.patch.object(selfhost, "prepare", return_value=False),
            mock.patch.object(selfhost, "spawn") as spawn,
            mock.patch.object(selfhost, "confirm_tunnel", return_value=1),
        ):
            self.assertEqual(selfhost.start(api, {}), 1)
        spawn.assert_called_once_with()

    def test_serve_without_lsof_exits_2_with_the_same_text(self):
        with (
            mock.patch.object(selfhost, "read", lambda: {}),
            mock.patch.object(selfhost, "tool", lambda name: "/usr/bin/" + name),
            mock.patch.object(selfhost, "lsof_path", lambda exists=None: None),
            mock.patch.object(selfhost, "require_tmux", side_effect=AssertionError("tmux checked")),
            mock.patch.object(sys, "stderr", io.StringIO()) as err,
        ):
            code = selfhost.serve(execve=mock.Mock(side_effect=AssertionError("exec")), system="linux")
        self.assertEqual((code, err.getvalue()), (selfhost.EXIT_CONFIG, selfhost.LSOF_MISSING + "\n"))


class Tmux(unittest.TestCase):
    def test_version_parse_and_linux_gate(self):
        v = selfhost.tmux_version
        self.assertEqual([v("tmux 3.2a"), v("tmux 3.4"), v("tmux next-3.6"), v("tmux 3.0a"), v("tmux 10.1"), v("tmux master")],
                         [(3, 2), (3, 4), (3, 6), (3, 0), (10, 1), None])
        home, root = profile_home(self)
        old = home / "tmux"
        old.write_text("#!/bin/sh\necho 'tmux 3.0a'\n")
        old.chmod(0o700)
        with self.assertRaises(ValueError) as caught:
            selfhost.require_tmux(str(old))
        self.assertEqual(str(caught.exception), selfhost.TMUX_TOO_OLD)
        self.assertEqual(selfhost.TMUX_TOO_OLD, "需要 tmux 3.2 或更新版本（Ubuntu 22.04 起自带）。")
        old.write_text("#!/bin/sh\necho 'tmux 3.2a'\n")
        selfhost.require_tmux(str(old))

    def test_prepare_checks_tmux_only_on_linux(self):
        home, root = profile_home(self)
        for name in ("settings.json", "tunnel.token", "connector.yml"):
            (root / name).write_text("{}")
            (root / name).chmod(0o600)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        for system, calls in (("darwin", 0), ("linux", 1)):
            with (
                mock.patch.object(selfhost, "tool", lambda name: "/usr/bin/" + name),
                mock.patch.object(selfhost, "lsof_path", lambda exists=None: "/usr/bin/lsof"),
                mock.patch.object(selfhost, "require_bun"),
                mock.patch.object(selfhost, "require_tmux") as gate,
            ):
                self.assertFalse(selfhost.prepare({"relayPort": port}, system))
            self.assertEqual(gate.call_count, calls)


class BunVersion(unittest.TestCase):
    """One minimum for start, both doctors, the installer and the self-check that earlier updaters run."""

    def setUp(self):
        self.home, self.root = profile_home(self)

    def bun(self, said, tap=None):
        """A stand-in Bun behind a link. With a tap it lies in a Homebrew keg."""
        keg = self.home / "Cellar/bun/x"
        (keg / "bin").mkdir(parents=True, exist_ok=True)
        (keg / "bin/bun").write_text("#!/bin/sh\necho '" + said + "'\n")
        (keg / "bin/bun").chmod(0o700)
        (keg / "INSTALL_RECEIPT.json").unlink(missing_ok=True)
        if tap:
            (keg / "INSTALL_RECEIPT.json").write_text(json.dumps({"source": {"tap": tap}}))
        link = self.home / "bun"
        link.unlink(missing_ok=True)
        link.symlink_to(keg / "bin/bun")
        return str(link)

    def test_minimum_and_the_command_for_each_kind_of_copy(self):
        self.assertEqual(selfhost.BUN_MIN, (1, 4, 5))
        for said in ("1.4.5", "1.5.0", "1.10.0", "1.5.1-canary.7+0a1b2c", "2.0.0"):
            selfhost.require_bun(self.bun(said))
        commands = {None: "~/bun upgrade", "homebrew/core": "brew upgrade bun", "oven-sh/bun": "brew uninstall bun && brew install bun"}
        for tap, command in commands.items():
            for said, shown in (("1.3.14", "1.3.14"), ("1.4.4", "1.4.4"), ("command not found", "?")):
                for language, text in (("zh", "需要 Bun 1.4.5 或更新，现为 %s。请运行 %s"), ("en", "Bun 1.4.5+ needed, found %s. Run %s")):
                    with self.subTest(tap=tap, said=said, language=language), mock.patch.object(selfhost, "LANGUAGE", language):
                        with self.assertRaises(ValueError) as caught:
                            selfhost.require_bun(self.bun(said, tap))
                        self.assertEqual(str(caught.exception), text % (shown, command))
                        self.assertLessEqual(len(str(caught.exception)), 200)  # pocket.py cuts there

    def test_start_refuses_an_old_bun_on_both_systems(self):
        for name in ("settings.json", "tunnel.token", "connector.yml"):
            (self.root / name).write_text("{}")
            (self.root / name).chmod(0o600)
        old = self.bun("1.3.14")
        for system in ("darwin", "linux"):
            with (
                mock.patch.object(selfhost, "tool", lambda name: old),
                mock.patch.object(selfhost, "lsof_path", lambda exists=None: "/usr/bin/lsof"),
                mock.patch.object(selfhost.socket, "socket", side_effect=AssertionError("port probed")),
                self.assertRaises(ValueError) as caught,
            ):
                selfhost.prepare({}, system)
            self.assertIn("需要 Bun 1.4.5 或更新，现为 1.3.14。", str(caught.exception))

    def test_an_earlier_updater_stops_before_it_touches_the_service(self):
        # updates.py up to 2.9.1 runs `omp-pocket --version` in its staging folder and compares the answer.
        for folder, said, out, err in (
            (".pocket-update-ab12/candidate", "1.3.14", "", "需要 Bun 1.4.5 或更新"),
            (".pocket-update-ab12/candidate", "1.4.5", "OMP Pocket 2.9.2\n", ""),
            ("omp-pocket", "1.3.14", "OMP Pocket 2.9.2\n", ""),
        ):
            app = self.home / folder
            app.mkdir(parents=True, exist_ok=True)
            (app / "package.json").write_text('{"version": "2.9.2"}')
            bun = self.bun(said)
            with (
                self.subTest(folder=folder, said=said),
                mock.patch.object(selfhost, "APP", app),
                mock.patch.object(pocket, "APP", app),
                mock.patch.object(selfhost, "tool", lambda name: bun),
                mock.patch.object(sys, "argv", ["omp-pocket", "--version"]),
                contextlib.redirect_stdout(io.StringIO()) as shown,
                contextlib.redirect_stderr(io.StringIO()) as said_why,
            ):
                self.assertEqual(pocket.main(), 0)
            self.assertEqual(shown.getvalue(), out)
            self.assertTrue(said_why.getvalue().startswith(err) and bool(err) == bool(said_why.getvalue()))

    def test_a_replaced_program_only_says_where_the_new_one_is(self):
        # An update renames the folder under the terminal it was called from. The updater itself asks for the version.
        (self.home / "own app").mkdir()
        for parent, name, command in (
            (self.home, "omp-pocket", "cd ~/omp-pocket"),
            (self.home / "own app", "omp-pocket", f"cd '{self.home}/own app/omp-pocket'"),
        ):
            app = parent / f".{name}.previous-0123456789ab"
            app.mkdir()
            with mock.patch.multiple(selfhost, APP=app):
                self.assertIsNone(selfhost.replaced())  # with nothing in its old place, this may be all there is
            (parent / name).mkdir()
            (parent / name / "omp-pocket").touch()
            (app / "package.json").write_text('{"version": "2.9.2"}')
            for args, code, said in (
                (["start"], 2, f"这是换下来的旧程序。先运行 {command}，再用其他命令。\n"),
                (["serve"], 2, f"这是换下来的旧程序。先运行 {command}，再用其他命令。\n"),
                (["update", "--rollback"], 2, f"这是换下来的旧程序。先运行 {command}，再用其他命令。\n"),
                ([], 2, f"这是换下来的旧程序。先运行 {command}，再用其他命令。\n"),
                (["--version"], 0, "OMP Pocket 2.9.2\n"),
            ):
                with (
                    self.subTest(parent=parent, args=args),
                    mock.patch.multiple(selfhost, APP=app, HOME=self.home, LANGUAGE="zh"),
                    mock.patch.object(pocket, "APP", app),
                    mock.patch.object(pocket, "api", side_effect=AssertionError("service asked")),
                    mock.patch.object(sys, "argv", ["omp-pocket", *args]),
                    contextlib.redirect_stdout(io.StringIO()) as shown,
                ):
                    self.assertEqual(pocket.main(), code)
                self.assertEqual(shown.getvalue(), said)

    def test_status_says_when_the_service_still_runs_the_old_bun(self):
        installed = self.bun("1.4.5")
        with mock.patch.object(selfhost, "tool", lambda name: installed):
            self.assertEqual(
                selfhost.bun_note("1.3.14"), "  提醒  服务仍在用 Bun 1.3.14 运行，本机已装 1.4.5。请重启 Pocket 服务。"
            )
            for running in ("1.4.5", None, "", 7):  # None: a service older than 2.9.2 doesn't say
                self.assertIsNone(selfhost.bun_note(running))
            self.bun("1.3.14")
            self.assertIn("需要 Bun 1.4.5 或更新，现为 1.3.14。", selfhost.bun_note("1.3.14"))

    def test_every_pinned_bun_is_the_same_and_new_enough(self):
        read = lambda rel: (APP / rel).read_text(encoding="utf-8")
        tag = json.loads(read("scripts/toolchain.json"))["bun"]["tag"]
        pin = tag.removeprefix("bun-v")
        self.assertGreaterEqual(selfhost.bun_version(pin), selfhost.BUN_MIN)
        self.assertEqual(json.loads(read("package.json"))["devDependencies"]["@types/bun"], pin)
        self.assertIn('"@types/bun@' + pin + '"', read("bun.lock"))
        self.assertIn("\nBUN_VERSION=" + pin + " ", read("tests/linux/provision.sh"))
        for rel in ("docs/LINUX.md", "docs/LINUX.en.md"):
            self.assertIn("https://bun.com/install | bash -s " + tag, read(rel))
        built = json.loads(read("scripts/toolchain.json"))["bun"]["platforms"]
        for rel, system, sums in (  # how to give only Pocket the new one
            ("docs/RESTORE.md", "darwin-arm64", "shasum -a 256 -c"), ("docs/INSTALL.en.md", "darwin-arm64", "shasum -a 256 -c"),
            ("docs/LINUX.md", "linux-x64", "sha256sum -c -"), ("docs/LINUX.en.md", "linux-x64", "sha256sum -c -"),
        ):
            file = built[system]
            self.assertIn(f"/oven-sh/bun/releases/download/{tag}/{file['asset']}\n", read(rel), rel)
            self.assertIn(f'echo "{file["sha256"]}  {file["asset"]}" | {sums}\n', read(rel), rel)
            if system == "linux-x64":
                for part in ("asset", "sha256"):
                    self.assertIn("`" + built["linux-arm64"][part] + "`", read(rel), rel)
        need = ".".join(map(str, selfhost.BUN_MIN))
        for rel in ("SECURITY.md", "docs/INSTALL.md", "docs/INSTALL.en.md", "docs/RESTORE.md", "docs/LINUX.md", "docs/LINUX.en.md"):
            self.assertIn(need, read(rel), rel)


class OwnBun(unittest.TestCase):
    """<config folder>/bin/bun goes before the Bun in PATH, for Pocket alone."""

    def setUp(self):
        self.home, self.root = profile_home(self)
        for name in ("omp", "tmux", "qrencode", "cloudflared"):
            self.stand_in(self.home / "path" / name, name)
        self.common = self.stand_in(self.home / "path/bun", "1.5.0")
        self.own = self.root / "bin/bun"
        patcher = mock.patch.object(selfhost, "PATH", str(self.home / "path"))
        patcher.start()
        self.addCleanup(patcher.stop)

    def stand_in(self, path, said):
        path.parent.mkdir(exist_ok=True)
        path.write_text("#!/bin/sh\necho '" + said + "'\n")
        path.chmod(0o700)
        return str(path)

    def doctor(self, language="zh"):
        """What the Mac doctor says about Bun."""
        out = io.StringIO()
        with mock.patch.object(selfhost, "SYSTEM", "darwin"), mock.patch.object(selfhost, "LANGUAGE", language):
            with contextlib.redirect_stdout(out):
                selfhost.doctor()
        lines = out.getvalue().splitlines()
        return lines[: next(i for i, line in enumerate(lines) if line.startswith("  omp "))]

    def test_it_is_used_when_it_is_there(self):
        self.assertEqual(selfhost.tool("bun"), self.common)
        self.assertEqual(self.doctor(), ["  bun         1.5.0  " + self.common])
        own = self.stand_in(self.own, "1.4.5")
        self.assertEqual(selfhost.tool("bun"), own)
        self.assertEqual(self.doctor(), ["  bun         1.4.5  " + own])
        self.own.rename(self.home / "bun-1.4.5")
        self.own.symlink_to(self.home / "bun-1.4.5")
        self.assertEqual(selfhost.tool("bun"), own)
        self.stand_in(self.root / "bin/tmux", "tmux 3.4")
        self.assertEqual(selfhost.tool("tmux"), str(self.home / "path/tmux"))  # the folder is for Bun only

    def test_a_copy_that_is_not_safe_to_run_is_ignored_and_named(self):
        name = "~/.config/omp-pocket/bin/bun"
        mode = {
            "zh": f"  提醒  没有使用 {name}，它的权限不对。请执行 chmod 700 {name}",
            "en": f"  Note  {name} is not used because of its permissions. Run chmod 700 {name}.",
        }
        other = {
            "zh": f"  提醒  没有使用 {name}，它不是当前用户的文件，或链接已失效。请删掉它，需要时重新放一份。",
            "en": f"  Note  {name} is not used. It is not a file of this user, or its link is broken. Remove it, then add your own copy if you need one.",
        }

        def chmod(value):
            return lambda: self.own.chmod(value)

        def link(target):
            self.own.unlink()
            self.own.symlink_to(target)

        me = os.getuid()
        for case, spoil, uid, text in (
            ("group can write", chmod(0o720), me, mode),
            ("others can write", chmod(0o702), me, mode),
            ("not executable", chmod(0o600), me, mode),
            ("another owner", chmod(0o755), me + 1, other),
            ("broken link", lambda: link(self.home / "gone"), me, other),
            ("a folder", lambda: link(self.home / "path"), me, other),
        ):
            with self.subTest(case):
                self.own.unlink(missing_ok=True)
                self.stand_in(self.own, "1.4.5")
                spoil()
                with mock.patch.object(selfhost.os, "getuid", lambda: uid):
                    self.assertEqual(selfhost.tool("bun"), self.common)
                    for language in ("zh", "en"):
                        self.assertEqual(self.doctor(language), [text[language], "  bun         1.5.0  " + self.common])
        os.unlink(self.common)
        self.assertEqual(self.doctor(), [other["zh"], "  × 未找到 bun，请按 README 安装。"])

    def test_an_old_copy_is_named_in_the_advice(self):
        name = "~/.config/omp-pocket/bin/bun"
        self.stand_in(self.own, "1.3.14")
        for spoiled, command in ((False, name + " upgrade"), (True, "chmod 700 " + name)):
            if spoiled:  # then the one in PATH is too old, and the way out is still Pocket's own copy
                self.own.chmod(0o770)
                self.stand_in(self.home / "path/bun", "1.3.14")
            for language, text in (("zh", "需要 Bun 1.4.5 或更新，现为 1.3.14。请运行 "), ("en", "Bun 1.4.5+ needed, found 1.3.14. Run ")):
                with self.subTest(command, language=language), mock.patch.object(selfhost, "LANGUAGE", language):
                    with self.assertRaises(ValueError) as caught:
                        selfhost.require_bun(selfhost.tool("bun"))
                    self.assertEqual(str(caught.exception), text + command)
                    self.assertLessEqual(len(str(caught.exception)), 200)  # pocket.py cuts there

    def test_the_service_runs_the_bun_that_was_checked(self):
        own = self.stand_in(self.own, "1.4.5")
        for name in ("settings.json", "tunnel.token", "connector.yml"):
            (self.root / name).write_text("{}")
            (self.root / name).chmod(0o600)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        execve = mock.Mock(side_effect=Executed)
        proc = mock.Mock()
        proc.poll.return_value = None
        for system in ("darwin", "linux"):  # serve() is what the systemd unit runs, spawn() is the start by hand
            with (
                self.subTest(system),
                mock.patch.object(selfhost, "read", lambda: {"relayPort": port}),
                mock.patch.object(selfhost, "lsof_path", lambda exists=None: "/usr/bin/lsof"),
                mock.patch.object(selfhost, "require_tmux"),
                mock.patch.object(selfhost, "stop_orphan"),
                mock.patch.object(selfhost, "require_bun") as checked,
                mock.patch.object(selfhost.os, "chdir"),
                mock.patch.object(selfhost.signal, "signal"),
            ):
                self.assertRaises(Executed, selfhost.serve, execve=execve, system=system)
                checked.assert_called_once_with(own)
                self.assertEqual((execve.call_args.args[0], execve.call_args.args[1][0]), (own, own))
        with (
            mock.patch.object(selfhost.subprocess, "Popen", return_value=proc) as popen,
            mock.patch.object(selfhost, "connected", lambda path: True),
            mock.patch.multiple(selfhost, stop_guard=mock.DEFAULT, end_leftovers=mock.DEFAULT),
        ):
            selfhost.spawn()
        line = popen.call_args.args[0]
        self.assertEqual(line[line.index("--") + 1], own)

    def test_the_wizard_checks_the_bun_it_installs_with_once(self):
        os.unlink(self.common)
        own = self.stand_in(self.own, "1.4.5")
        ran = []

        def run(argv, **kw):
            ran.append(argv)
            return subprocess.CompletedProcess(argv, 0, "1.4.5\n", "")

        with (
            mock.patch.object(selfhost, "SYSTEM", "darwin"),
            mock.patch.object(installer, "download", side_effect=AssertionError("download")),
            mock.patch.object(installer, "secure_dependencies"),
            mock.patch.object(installer.sp, "run", run),
            mock.patch("builtins.input", lambda prompt: "yes"),
            contextlib.redirect_stdout(io.StringIO()) as shown,
        ):
            self.assertTrue(installer.install_deps("public"))
        self.assertIn("  bun          已安装\n", shown.getvalue())
        self.assertEqual(ran, [[own, "--version"], [own, "--no-env-file", "install", "--frozen-lockfile", "--ignore-scripts"]])

    def test_an_old_bun_is_named_before_any_question(self):
        self.stand_in(self.home / "path/bun", "1.3.14")
        self.stand_in(self.home / "path/caddy", "v2")
        asked = AssertionError("asked or changed something")
        with (
            mock.patch.object(selfhost, "SYSTEM", "darwin"),
            mock.patch.object(selfhost, "other_installation", lambda: False),
            mock.patch.object(sys.stdin, "isatty", lambda: True, create=True),
            mock.patch("builtins.input", side_effect=asked),
            mock.patch.object(installer, "wizard", side_effect=asked),
            mock.patch.object(installer, "install_deps", side_effect=asked),
            contextlib.redirect_stdout(io.StringIO()) as shown,
        ):
            for begin in (lambda: installer.install([]), lambda: installer.install(["--terminal"]), network.setup):
                with self.assertRaisesRegex(ValueError, "^需要 Bun 1.4.5 或更新，现为 1.3.14。请运行 "):
                    begin()
            shown.truncate(0)
            self.assertEqual(installer.install(["--plan"]), 0)
        self.assertIn("  提醒  需要 Bun 1.4.5 或更新，现为 1.3.14。请运行 ", shown.getvalue())

    def test_a_copy_that_cannot_run_is_named(self):
        self.stand_in(self.own, "")
        name = "~/.config/omp-pocket/bin/bun"
        self.own.write_bytes(b"\x7fELF" + b"x" * 400)  # for another processor
        for language, text in (("zh", name + " 运行不了。请删掉它，再放一份适合这台电脑的。"), ("en", name + " can't run. Delete it, then add the right build.")):
            with self.subTest(language), mock.patch.object(selfhost, "LANGUAGE", language):
                with self.assertRaises(ValueError) as caught:
                    selfhost.require_bun(selfhost.tool("bun"))
                self.assertEqual(str(caught.exception), text)
                self.assertLessEqual(len(str(caught.exception)), 200)  # pocket.py cuts there
                self.assertEqual(self.doctor(language), ["  × " + text])


class Orphan(unittest.TestCase):
    def setUp(self):
        self.home, self.root = profile_home(self)
        self.proc = self.home / "proc"
        (self.proc / "4242").mkdir(parents=True)
        self.config = os.fsencode(self.root / "connector.yml")
        self.cmdline([b"/bin/sh", b"/usr/bin/cloudflared", b"tunnel", b"--config", self.config, b"run"])
        (self.root / "connector.pid").write_text("4242\n")

    def cmdline(self, args):
        (self.proc / "4242/cmdline").write_bytes(b"\0".join(args) + b"\0")

    def test_only_this_profiles_live_connector_matches(self):
        self.assertEqual(selfhost.orphan_connector(self.proc), 4242)
        self.assertIsNone(selfhost.orphan_connector(self.proc, uid=os.getuid() + 1))
        for args in (
            [b"/usr/bin/cloudflared", b"--config", self.config + b".bak"],
            [b"/usr/bin/cloudflared", b"--config=" + self.config],
            [b"/usr/bin/cloudflared", self.config, b"--config"],
            [b"/bin/sleep", b"80"],
        ):
            self.cmdline(args)
            self.assertIsNone(selfhost.orphan_connector(self.proc), args)
        self.cmdline([b"cloudflared", b"--config", self.config])
        for content in ("", "abc", "0", "1", "-7", "4243"):
            (self.root / "connector.pid").write_text(content)
            self.assertIsNone(selfhost.orphan_connector(self.proc), content)
        (self.root / "connector.pid").unlink()
        self.assertIsNone(selfhost.orphan_connector(self.proc))

    def test_stop_orphan_sends_sigterm_and_waits_for_exit(self):
        sent = []
        (self.proc / "4242/stat").write_bytes(b"4242 (sh) S 1 4242")

        def kill(pid, sig):
            sent.append((pid, sig))
            (self.proc / "4242/stat").write_bytes(b"4242 (sh) Z 1 4242")

        with mock.patch.object(sys, "stderr", io.StringIO()) as err:
            self.assertEqual(selfhost.stop_orphan(self.proc, kill=kill, sleep=lambda s: None), 4242)
        self.assertEqual(sent, [(4242, signal.SIGTERM)])
        self.assertEqual(err.getvalue(), "已结束上次遗留的连接器进程。\n")
        self.assertTrue(selfhost.exited(self.proc / "4242"))
        self.assertTrue(selfhost.exited(self.proc / "4243"))
        # The name ends at the last ")": a split at the first one would read the state Z here.
        (self.proc / "4242/stat").write_bytes(b"4242 (x) Z (y) S 1 4242")
        self.assertFalse(selfhost.exited(self.proc / "4242"))
        (self.proc / "4242/stat").write_bytes(b"4242 (a) b) S 1 4242")
        self.assertFalse(selfhost.exited(self.proc / "4242"))
        with mock.patch.object(sys, "stderr", io.StringIO()) as err:
            self.assertEqual(selfhost.stop_orphan(self.proc, kill=lambda pid, sig: None, sleep=lambda s: None), 4242)
        self.assertEqual(err.getvalue(), "上次遗留的连接器进程未在 3 秒内退出，继续启动。\n")
        (self.root / "connector.pid").unlink()
        self.assertIsNone(selfhost.stop_orphan(self.proc, kill=kill, sleep=lambda s: None))
        self.assertEqual(len(sent), 1)


class Executed(Exception):
    pass


class Recorder(io.StringIO):
    def __init__(self, name, calls):
        super().__init__()
        self.name, self.calls = name, calls

    def flush(self):
        self.calls.append("flush " + self.name)
        super().flush()


class Serve(unittest.TestCase):
    def setUp(self):
        self.home, self.root = profile_home(self)
        for sig in (signal.SIGPIPE, signal.SIGXFSZ):
            self.addCleanup(signal.signal, sig, signal.getsignal(sig))
        self.calls = []

        @contextlib.contextmanager
        def lock():
            self.calls.append("lock")
            try:
                yield
            finally:
                self.calls.append("unlock")

        self.fakes = {
            "read": mock.Mock(side_effect=lambda: self.calls.append("read") or {}),
            "locked": lock,
            "prepare": mock.Mock(side_effect=lambda data, system=None: self.calls.append("prepare " + str(system)) or False),
            "stop_orphan": mock.Mock(side_effect=lambda: self.calls.append("orphan")),
            "tool": mock.Mock(side_effect=lambda name: self.calls.append("tool " + name) or "/opt/bun/bin/bun"),
        }
        for name, fake in self.fakes.items():
            patcher = mock.patch.object(selfhost, name, fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        for patcher in (
            mock.patch.object(selfhost.os, "chdir", side_effect=lambda p: self.calls.append("chdir " + str(p))),
            mock.patch.object(sys, "stdout", Recorder("stdout", self.calls)),
            mock.patch.object(sys, "stderr", Recorder("stderr", self.calls)),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def execve(self, path, args, env):
        self.calls.append("execve")
        self.exec = (path, args, env, signal.getsignal(signal.SIGPIPE), signal.getsignal(signal.SIGXFSZ))
        raise Executed

    def test_checks_under_lock_then_execs_live_in_place(self):
        with self.assertRaises(Executed):
            selfhost.serve(execve=self.execve, system="linux")
        self.assertEqual(
            self.calls,
            ["read", "lock", "prepare linux", "orphan", "tool bun", "chdir " + str(self.root),
             "flush stdout", "flush stderr", "execve", "unlock"],
        )
        path, args, env, pipe, xfsz = self.exec
        self.assertEqual(path, "/opt/bun/bin/bun")
        self.assertEqual(args, ["/opt/bun/bin/bun", "--no-env-file", str(selfhost.APP / "scripts/live.ts")])
        self.assertEqual(env, {**selfhost.ENV, "POCKET_SUPERVISED": "1"})
        self.assertNotIn("POCKET_SUPERVISED", selfhost.ENV)
        self.assertEqual((pipe, xfsz), (signal.SIG_DFL, signal.SIG_DFL))

    def test_orphan_cleanup_is_linux_only(self):
        with self.assertRaises(Executed):
            selfhost.serve(execve=self.execve, system="darwin")
        self.assertNotIn("orphan", self.calls)

    def code(self, **effects):
        for name, effect in effects.items():
            self.fakes[name].side_effect = effect
        return selfhost.serve(execve=self.execve, system="linux")

    def test_exit_codes(self):
        self.assertEqual((selfhost.EXIT_CONFIG, selfhost.EXIT_RUNNING, selfhost.EXIT_TEMPFAIL), (2, 3, 75))
        self.assertEqual(self.code(prepare=lambda data, system=None: True), 3)
        self.assertEqual(self.code(prepare=selfhost.Running("已有入口正在运行。请稍后用 ./omp-pocket check 核对。")), 3)
        self.assertEqual(self.code(prepare=ValueError("回环端口 17864 已占用。")), 2)
        self.assertEqual(self.code(prepare=FileNotFoundError(2, "No such file", "/home/example/.config/omp-pocket/tunnel.token")), 2)
        self.assertNotIn("/home/example", sys.stderr.getvalue())
        self.assertEqual(self.code(prepare=PermissionError(13, "denied")), 2)
        self.assertEqual(self.code(prepare=TimeoutError()), 75)
        self.assertEqual(self.code(prepare=subprocess.TimeoutExpired(["tmux", "-V"], 5)), 75)
        self.assertEqual(self.code(read=ValueError(selfhost.MISSING), prepare=lambda data, system=None: False), 2)
        self.assertNotIn("execve", self.calls)

    def test_busy_lock_is_temporary(self):
        def busy():
            raise selfhost.Busy("另一个启动或配置操作正在进行，请稍后再试。")

        with mock.patch.object(selfhost, "locked", busy):
            self.assertEqual(selfhost.serve(execve=self.execve, system="linux"), 75)
        self.assertIn("另一个启动或配置操作正在进行", sys.stderr.getvalue())

    def test_failed_exec_is_a_configuration_error_and_frees_the_lock(self):
        def missing(path, args, env):
            self.calls.append("execve")
            raise FileNotFoundError(2, "No such file", path)

        self.assertEqual(selfhost.serve(execve=missing, system="linux"), 2)
        self.assertEqual(self.calls[-2:], ["execve", "unlock"])


class Dispatch(unittest.TestCase):
    def main(self, *argv, system="linux"):
        # pocket.main() sets umask 077; give the tests that run after this one their own umask back.
        self.addCleanup(os.umask, os.umask(0o077))
        out = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["pocket.py", *argv]),
            mock.patch.object(selfhost, "SYSTEM", system),
            mock.patch.object(selfhost, "serve", return_value=75) as serve,
            mock.patch.object(sys, "stdout", out),
            mock.patch.object(sys, "stderr", io.StringIO()),
        ):
            code = pocket.main()
        return code, serve.call_count, out.getvalue()

    def test_serve_is_linux_only_and_unlisted(self):
        self.assertEqual(self.main("serve"), (75, 1, ""))
        self.assertEqual(self.main("serve", "now")[:2], (2, 0))
        self.assertNotIn("serve", self.main("help")[2])
        home, root = profile_home(self)
        (root / "settings.json").write_text("{}")
        self.assertEqual(self.main("serve", system="darwin"), (2, 0, "用 ./omp-pocket help 查看命令。\n"))


class Unit(unittest.TestCase):
    def test_unit_text_is_the_design_unit(self):
        self.assertEqual(
            linux_service.unit_text("/usr/bin/python3", Path("/home/example/omp-pocket")),
            "[Unit]\nDescription=OMP Pocket\nStartLimitIntervalSec=600\nStartLimitBurst=5\n\n"
            "[Service]\nType=exec\n"
            "ExecStart=/usr/bin/python3 -I /home/example/omp-pocket/scripts/pocket.py serve\n"
            "ExecReload=/bin/kill -HUP $MAINPID\nRestart=on-failure\nRestartSec=10\n"
            "RestartPreventExitStatus=2 3\nKillMode=process\nTimeoutStopSec=8\nSyslogIdentifier=omp-pocket\n\n"
            "[Install]\nWantedBy=default.target\n",
        )
        self.assertEqual(linux_service.unit_path(Path("/home/example")),
                         Path("/home/example/.config/systemd/user/omp-pocket.service"))

    def test_escape_exec_arg(self):
        e = linux_service.escape_exec_arg
        self.assertEqual(e("/usr/bin/python3"), "/usr/bin/python3")
        self.assertEqual(e("/opt/50%$x"), "/opt/50%%$$x")
        self.assertEqual(e("/home/example b/50%/$HOME/p.py"), '"/home/example b/50%%/$$HOME/p.py"')
        self.assertEqual(e('/home/example"b\\c'), '"/home/example\\"b\\\\c"')
        self.assertEqual(e("/home/example/中文/omp"), '"/home/example/中文/omp"')
        self.assertEqual(e("/home/example's"), "\"/home/example's\"")
        for bad in ("", "/a\nb", "/a\tb", "/a\x7fb"):
            with self.assertRaises(ValueError):
                e(bad)
        self.assertIn(
            'ExecStart="/opt/py 3/bin/python3" -I "/home/example b/50%%/$$x/scripts/pocket.py" serve\n',
            linux_service.unit_text("/opt/py 3/bin/python3", Path("/home/example b/50%/$x")),
        )
        with self.assertRaises(ValueError):
            linux_service.unit_text("python3", Path("/home/example"))

    def test_python_word_refuses_what_systemd_cannot_run(self):  # pins round T14-R1
        # systemd takes the executable word of ExecStart as written ($$ stays $$) and refuses it quoted with ' or ".
        for python in ("/opt/py$x/bin/python3", '/opt/py"x/bin/python3', "/opt/it's/bin/python3", "/opt/py\\x/bin/python3"):
            with self.assertRaises(ValueError) as caught:
                linux_service.unit_text(python, Path("/home/example"))
            self.assertEqual(str(caught.exception), "Python 路径含 $、引号或反斜杠，不能写进 systemd 单元。")
        # % and spaces keep the argument escaping, which systemd accepts there.
        self.assertIn(
            'ExecStart="/opt/py 3/50%%/bin/python3" -I /home/example/scripts/pocket.py serve\n',
            linux_service.unit_text("/opt/py 3/50%/bin/python3", Path("/home/example")),
        )

    def test_unit_matches_compares_the_whole_file(self):
        home, root = profile_home(self)
        path = linux_service.unit_path(home)
        self.assertFalse(linux_service.unit_matches(home, "/usr/bin/python3", APP))
        path.parent.mkdir(parents=True)
        path.write_text(linux_service.unit_text("/usr/bin/python3", APP))
        self.assertTrue(linux_service.unit_matches(home, "/usr/bin/python3", APP))
        self.assertFalse(linux_service.unit_matches(home, "/usr/local/bin/python3", APP))
        path.write_text(linux_service.unit_text("/usr/bin/python3", APP).replace("TimeoutStopSec=8", "TimeoutStopSec=30"))
        self.assertFalse(linux_service.unit_matches(home, "/usr/bin/python3", APP))


class Host(unittest.TestCase):
    def test_systemd_wsl_and_distro_detection(self):
        home, root = profile_home(self)
        self.assertFalse(linux_service.booted(home / "run-systemd"))
        (home / "run-systemd").mkdir()
        self.assertTrue(linux_service.booted(home / "run-systemd"))
        osrelease = home / "osrelease"
        for text, expected in (
            ("5.15.167.4-microsoft-standard-WSL2\n", True),
            ("4.4.0-19041-Microsoft\n", True),
            ("6.8.0-117-generic\n", False),
        ):
            osrelease.write_text(text)
            self.assertIs(linux_service.wsl(osrelease), expected)
        self.assertFalse(linux_service.wsl(home / "missing"))
        self.assertEqual(linux_service.distro({"WSL_DISTRO_NAME": "Ubuntu-24.04"}), "Ubuntu-24.04")
        for bad in ({}, {"WSL_DISTRO_NAME": ""}, {"WSL_DISTRO_NAME": "Ubuntu; rm -rf ~"}, {"WSL_DISTRO_NAME": "x" * 65}):
            self.assertIsNone(linux_service.distro(bad))


class FakeRun:
    def __init__(self, **replies):
        self.calls, self.kwargs, self.replies = [], [], replies

    def __call__(self, argv, **kwargs):
        self.calls.append(" ".join(argv))
        self.kwargs.append(kwargs)
        rc, out, *err = self.replies.get(" ".join(argv), (0, ""))  # an optional third element is stderr
        return subprocess.CompletedProcess(argv, rc, out, err[0] if err else "")


class Autostart(unittest.TestCase):
    def setUp(self):
        self.home, self.root = profile_home(self)
        (self.root / "settings.json").write_text("{}")
        self.flags = {"booted": True, "wsl": False, "distro": "Ubuntu-24.04", "running": False}
        for patcher in (
            mock.patch.object(linux_service, "booted", lambda: self.flags["booted"]),
            mock.patch.object(linux_service, "wsl", lambda: self.flags["wsl"]),
            mock.patch.object(linux_service, "distro", lambda: self.flags["distro"]),
            mock.patch.object(linux_service, "user", lambda: "example"),
            mock.patch.object(selfhost, "connected", lambda path: self.flags["running"]),
            mock.patch.object(selfhost, "read", lambda: {}),
            mock.patch.object(linux_service.sys, "executable", "/usr/bin/python3"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def autostart(self, action, run):
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            code = linux_service.autostart(action, run)
        return code, out.getvalue().splitlines()

    def test_on_writes_reloads_enables_and_never_starts(self):
        run = FakeRun(**{"loginctl show-user example --property=Linger --value": (0, "no\n"),
                         "loginctl --no-ask-password enable-linger example": (1, "")})
        code, lines = self.autostart("on", run)
        self.assertEqual(code, 0)
        self.assertEqual(run.calls, [
            "systemctl --user show --property=Version",
            "systemctl --user daemon-reload",
            "systemctl --user enable omp-pocket.service",
            "loginctl show-user example --property=Linger --value",
            "loginctl --no-ask-password enable-linger example",
        ])
        self.assertTrue(all("env" not in kw for kw in run.kwargs))
        self.assertEqual(lines[0], "enabled")
        self.assertIn("sudo loginctl enable-linger $USER", "\n".join(lines))
        self.assertTrue(linux_service.unit_matches(self.home, "/usr/bin/python3", selfhost.APP))
        self.assertNotIn("wslg.exe", "\n".join(lines))

    def test_on_stops_at_a_failed_reload_or_enable(self):  # pins round T14-R3
        stderr = "  Failed to reload: " + "x" * 200 + "\n"
        version = "systemctl --user show --property=Version"
        for failing, calls in (
            ("systemctl --user daemon-reload", [version, "systemctl --user daemon-reload"]),
            ("systemctl --user enable omp-pocket.service",
             [version, "systemctl --user daemon-reload", "systemctl --user enable omp-pocket.service"]),
        ):
            run = FakeRun(**{failing: (1, "", stderr)})
            # The command, then the first 160 characters of its stripped stderr; no enabled line, exit 1.
            self.assertEqual(self.autostart("on", run), (1, [failing + " 未成功：Failed to reload: " + "x" * 142]))
            self.assertEqual(run.calls, calls)
        run = FakeRun(**{"systemctl --user enable omp-pocket.service": (1, "")})
        self.assertEqual(self.autostart("on", run), (1, ["systemctl --user enable omp-pocket.service 未成功："]))

    def test_on_reads_the_settings_before_anything_else(self):  # pins round T14-R3
        run = FakeRun()
        with mock.patch.object(selfhost, "read", side_effect=ValueError(selfhost.MISSING)):
            with self.assertRaises(ValueError) as caught:
                self.autostart("on", run)
        self.assertEqual(str(caught.exception), selfhost.MISSING)
        self.assertEqual(run.calls, [])
        self.assertFalse(linux_service.unit_path(self.home).parent.exists())

    def test_on_never_registers_a_python_path_systemd_cannot_run(self):  # pins round T14-R1
        run, out = FakeRun(), io.StringIO()
        with (
            mock.patch.object(linux_service.sys, "executable", "/opt/py$x/bin/python3"),
            mock.patch.object(sys, "stdout", out),
            self.assertRaises(ValueError) as caught,
        ):
            linux_service.autostart("on", run)
        self.assertEqual(str(caught.exception), "Python 路径含 $、引号或反斜杠，不能写进 systemd 单元。")
        self.assertEqual((out.getvalue(), run.calls), ("", ["systemctl --user show --property=Version"]))
        self.assertFalse(linux_service.unit_path(self.home).exists())

    def test_on_in_wsl_prints_the_three_windows_steps_with_the_distro(self):
        self.flags.update(wsl=True, running=True)
        run = FakeRun(**{"loginctl show-user example --property=Linger --value": (0, "yes\n"),
                         "systemctl --user is-active omp-pocket.service": (3, "inactive\n")})
        code, lines = self.autostart("on", run)
        text = "\n".join(lines)
        self.assertNotIn("enable-linger", " ".join(run.calls))
        self.assertEqual(linux_service.MANUAL_HINT, "执行 ./omp-pocket stop 再 start 后改由 systemd 管理")
        self.assertIn("当前服务是手动启动的。执行 ./omp-pocket stop 再 start 后改由 systemd 管理。", lines)
        self.assertIn("instanceIdleTimeout=-1", text)
        self.assertIn("C:\\Program Files\\WSL\\wslg.exe，参数填 -d Ubuntu-24.04 --exec /bin/true", text)
        self.assertIn("powercfg /change standby-timeout-ac 0", text)
        self.flags["distro"] = None
        text = "\n".join(self.autostart("on", run)[1])
        self.assertIn("-d <发行版名> --exec /bin/true", text)
        self.assertIn("wsl -l -v", text)

    def test_refuses_without_systemd_as_pid_1(self):
        self.flags.update(booted=False, wsl=True)
        run = FakeRun()
        code, lines = self.autostart("on", run)
        self.assertEqual((code, lines[0]), (1, "unavailable"))
        self.assertIn("[boot]", lines)
        self.assertIn("systemd=true", lines)
        self.assertIn("wsl --shutdown", "\n".join(lines))
        self.assertEqual(run.calls, [])
        self.assertFalse(linux_service.unit_path(self.home).exists())
        self.assertEqual(self.autostart("status", run), (0, [
            "unavailable",
            "这台电脑不是由 systemd 启动的（PID 1 不是 systemd），不能设置自启。执行 ./omp-pocket autostart on 查看设置办法。",
        ]))

    def test_unreachable_user_manager(self):
        run = FakeRun(**{"systemctl --user show --property=Version": (1, "")})
        code, lines = self.autostart("on", run)
        self.assertEqual((code, lines[0]), (1, "unavailable"))
        self.assertIn("systemctl --user", lines[1])
        self.assertEqual(run.calls, ["systemctl --user show --property=Version"])
        self.assertEqual(self.autostart("status", run), (0, [
            "unavailable",
            "连不上当前用户的 systemd（systemctl --user）。请在自己的登录终端里运行，不要经 sudo 或 su 切换用户。",
        ]))

    def test_off_only_disables(self):
        run = FakeRun()
        self.assertEqual(self.autostart("off", run), (0, ["disabled", "已取消自启。正在运行的服务不受影响，需要时执行 ./omp-pocket stop。"]))
        self.assertEqual(run.calls, ["systemctl --user show --property=Version"])
        path = linux_service.unit_path(self.home)
        path.parent.mkdir(parents=True)
        path.write_text("x")
        self.autostart("off", run)
        self.assertEqual(run.calls[-1], "systemctl --user disable omp-pocket.service")
        self.assertFalse(any(" stop" in c or "--now" in c for c in run.calls))
        # pins round T14-R3: a failed disable is reported with its stderr, without the disabled line, exit 1.
        run.replies["systemctl --user disable omp-pocket.service"] = (1, "", "Failed to disable unit: Access denied\n")
        self.assertEqual(self.autostart("off", run),
                         (1, ["systemctl --user disable omp-pocket.service 未成功：Failed to disable unit: Access denied"]))

    def test_status_reports_state_supervision_and_linger(self):
        path = linux_service.unit_path(self.home)
        path.parent.mkdir(parents=True)
        path.write_text("x")
        self.flags["running"] = True
        run = FakeRun(**{
            "systemctl --user is-enabled omp-pocket.service": (0, "enabled\n"),
            "systemctl --user is-active omp-pocket.service": (0, "active\n"),
            "loginctl show-user example --property=Linger --value": (0, "yes\n"),
        })
        self.assertEqual(self.autostart("status", run), (0, ["enabled", "服务运行中，由 systemd 托管；linger 已开启。"]))
        run.replies["systemctl --user is-active omp-pocket.service"] = (3, "inactive\n")
        self.assertEqual(self.autostart("status", run), (0, [
            "enabled",
            "服务运行中，是手动启动的；执行 ./omp-pocket stop 再 start 后改由 systemd 管理；linger 已开启。",
        ]))
        self.flags.update(running=False, wsl=True)
        run.replies["systemctl --user is-enabled omp-pocket.service"] = (1, "disabled\n")
        run.replies["loginctl show-user example --property=Linger --value"] = (1, "")
        self.assertEqual(self.autostart("status", run),
                         (0, ["disabled", "服务未运行；linger 状态未知；WSL 常开还需在 Windows 上设置，见 docs/LINUX.md。"]))


class AutostartCommand(unittest.TestCase):
    def setUp(self):
        # pocket.main() sets umask 077; give the tests that run after this one their own umask back.
        self.addCleanup(os.umask, os.umask(0o077))

    def test_linux_autostart_goes_through_linux_service(self):
        profile_home(self)
        for argv, action in ((["autostart"], "status"), (["autostart", "on"], "on"), (["autostart", "off"], "off")):
            with (
                mock.patch.object(selfhost, "SYSTEM", "linux"),
                mock.patch.object(sys, "argv", ["pocket.py", *argv]),
                mock.patch.object(linux_service, "autostart", return_value=0) as auto,
                mock.patch.object(pocket.subprocess, "call", side_effect=AssertionError("menu-bar app")),
            ):
                self.assertEqual(pocket.main(), 0)
            auto.assert_called_once_with(action)
        with (
            mock.patch.object(selfhost, "SYSTEM", "linux"),
            mock.patch.object(sys, "argv", ["pocket.py", "autostart", "now"]),
            mock.patch.object(linux_service, "autostart") as auto,
        ):
            self.assertEqual(pocket.main(), 2)
        auto.assert_not_called()

    def test_darwin_still_drives_the_menu_bar_app(self):
        home, root = profile_home(self)
        app = home / "Applications/OMP Pocket.app/Contents/MacOS/OMP Pocket"
        with (
            mock.patch.object(selfhost, "SYSTEM", "darwin"),
            mock.patch.dict(os.environ, {"HOME": str(home)}),
            mock.patch.object(sys, "argv", ["pocket.py", "autostart", "on"]),
            mock.patch.object(pocket.subprocess, "call", return_value=0) as call,
            mock.patch.object(linux_service, "autostart", side_effect=AssertionError("linux path")),
        ):
            with self.assertRaises(ValueError) as caught:
                pocket.main()
            self.assertEqual(str(caught.exception), "请先按 docs/RESTORE.md 安装菜单栏程序。")
            app.parent.mkdir(parents=True)
            app.write_text("")
            self.assertEqual(pocket.main(), 0)
        call.assert_called_once_with([str(app), "--register"])


class SupervisedStart(unittest.TestCase):
    def setUp(self):
        self.home, self.root = profile_home(self)
        self.order = []

        @contextlib.contextmanager
        def lock():
            self.order.append("lock")
            yield
            self.order.append("unlock")

        for patcher in (
            mock.patch.object(selfhost, "SYSTEM", "linux"),
            mock.patch.object(selfhost, "read", lambda: {}),
            mock.patch.object(selfhost, "locked", lock),
            mock.patch.object(selfhost, "prepare", lambda data: self.order.append("prepare") or False),
            mock.patch.object(selfhost, "confirm_tunnel", lambda api, data: self.order.append("confirm") or 0),
            mock.patch.object(selfhost.time, "sleep", lambda s: None),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_enabled_unit_starts_through_systemd_outside_the_lock(self):
        seen = iter([False, False, True])
        fake = FakeRun()

        def run(argv, **kwargs):
            self.order.append(" ".join(argv))
            return fake(argv, **kwargs)

        with (
            mock.patch.object(selfhost, "connected", lambda path: next(seen)),
            mock.patch.object(selfhost, "spawn", side_effect=AssertionError("detached start")),
        ):
            self.assertEqual(selfhost.supervised_start(lambda *a, **k: {}, {}, run=run), 0)
        self.assertEqual(self.order, ["lock", "prepare", "unlock",
                                      "systemctl --user reset-failed omp-pocket.service",
                                      "systemctl --user start omp-pocket.service", "confirm"])

    def test_failed_unit_is_reported_not_waited_out(self):
        run = FakeRun(**{"systemctl --user is-active omp-pocket.service": (3, "failed\n")})
        probes = []
        with mock.patch.object(selfhost, "connected", lambda path: probes.append(path) or False):
            with self.assertRaises(ValueError) as caught:
                selfhost.supervised_start(lambda *a, **k: {}, {}, run=run)
        self.assertEqual(str(caught.exception), "服务未启动。请运行 journalctl --user -u omp-pocket 查看原因。")
        self.assertEqual(run.calls[-1], "systemctl --user is-active omp-pocket.service")
        # pins round T14-R2: told at the first once-a-second look (10 probes, 1 s), not after all 120 (12 s).
        self.assertEqual(probes, [selfhost.CONTROL] * 10)
        self.assertEqual(run.calls.count("systemctl --user is-active omp-pocket.service"), 1)

    def test_both_starts_share_the_connector_resume_and_the_timeout_text(self):  # pins round T14-R5
        calls = []

        def api(path="", **body):
            calls.append((path, body))
            return {"connector": state}

        for state, want in (("stopped", [("", {}), ("/connector", {"confirm": True})]), ("registered", [("", {})])):
            calls.clear()
            selfhost.resume_connector(api)
            self.assertEqual(calls, want)
        run = FakeRun()
        with (
            mock.patch.object(selfhost, "prepare", lambda data: True),
            mock.patch.object(selfhost, "resume_connector") as resume,
        ):
            self.assertEqual(selfhost.start(api, {}), 0)
            self.assertEqual(selfhost.supervised_start(api, {}, run=run), 0)
        self.assertEqual(resume.call_args_list, [mock.call(api), mock.call(api)])
        self.assertEqual(run.calls, [])
        # Neither wait for control.sock answers within 12 s: both say so with the one text.
        self.assertEqual(selfhost.STILL_STARTING, "服务仍在启动。请稍后运行 ./omp-pocket check 核对。")
        proc = mock.Mock()
        proc.poll.return_value = None
        run = FakeRun(**{"systemctl --user is-active omp-pocket.service": (0, "activating\n")})
        with (
            mock.patch.object(selfhost.subprocess, "Popen", return_value=proc),
            mock.patch.object(selfhost, "tool", lambda name: "/usr/bin/" + name),
            mock.patch.object(selfhost, "connected", lambda path: False),
            mock.patch.multiple(selfhost, stop_guard=mock.DEFAULT, end_leftovers=mock.DEFAULT),
        ):
            with self.assertRaises(ValueError) as manual:
                selfhost.spawn()
            with self.assertRaises(ValueError) as supervised:
                selfhost.supervised_start(api, {}, run=run)
        self.assertEqual((str(manual.exception), str(supervised.exception)), (selfhost.STILL_STARTING,) * 2)
        self.assertEqual(run.calls.count("systemctl --user is-active omp-pocket.service"), 12)

    def test_systemctl_start_failure_names_the_journal(self):
        run = FakeRun(**{"systemctl --user start omp-pocket.service": (1, "")})
        with self.assertRaises(ValueError) as caught:
            linux_service.start_unit(run)
        self.assertEqual(str(caught.exception), "systemd 未能启动服务。请运行 journalctl --user -u omp-pocket 查看原因。")
        self.assertEqual(run.calls, ["systemctl --user reset-failed omp-pocket.service",
                                     "systemctl --user start omp-pocket.service"])

    def test_routing_linux_enabled_linux_disabled_and_mac(self):
        for system, enabled, path in (("linux", True, "supervised"), ("linux", False, "start"), ("darwin", True, "start")):
            check = mock.Mock(return_value=enabled)
            with (
                mock.patch.object(selfhost, "SYSTEM", system),
                mock.patch.object(linux_service, "enabled", check),
                mock.patch.object(selfhost, "start", return_value=0) as start,
                mock.patch.object(selfhost, "supervised_start", return_value=0) as supervised,
            ):
                self.assertEqual(selfhost.manage("start", lambda *a, **k: {}), 0)
            self.assertEqual((start.call_count, supervised.call_count), (1, 0) if path == "start" else (0, 1))
            self.assertEqual(check.call_count, 1 if system == "linux" else 0)


VERSIONS = {
    "bun": "1.4.5",
    "omp": "omp/19.6.1",
    "tmux": "tmux 3.4",
    "cloudflared": "cloudflared version 2026.12.0 (built 2026-12-03)",
}
UBUNTU_2404 = 'NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nPRETTY_NAME="Ubuntu 24.04.5 LTS"\n'


class TableRun:
    """Doctor's subprocess.run stand-in. Keyed by (basename, *args) or by basename; unknown programs raise ENOENT.

    Not task 14's FakeRun: that one is keyed by the joined command line and answers (0, "") for anything unknown.
    """

    def __init__(self, table):
        self.table, self.calls = dict(table), []

    def __call__(self, argv, **kw):
        self.calls.append((list(argv), kw))
        key = (Path(argv[0]).name, *argv[1:])
        answer = self.table.get(key, self.table.get(Path(argv[0]).name))
        if answer is None:
            raise FileNotFoundError(argv[0])
        code, out = answer(argv) if callable(answer) else answer
        return subprocess.CompletedProcess(argv, code, out, "")


def writes_jpeg(argv):
    Path(argv[-1].split(":", 1)[1]).write_bytes(b"\xff\xd8\xff\xe0")
    return 0, ""


def reads_png_only(argv):  # an ImageMagick without HEIC support: the doctor's PNG converts, the HEIC probe does not
    return writes_jpeg(argv) if argv[1].startswith("png:") else (1, "")


class LinuxDoctor(unittest.TestCase):
    VERSION = ("systemctl", "--user", "show", "--property=Version")
    ACTIVE = ("systemctl", "--user", "is-active", "omp-pocket.service")
    LINGER = ("loginctl", "show-user", "example", "--property=Linger", "--value")

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(dir=SCRATCH, prefix="opk-doctor-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.root, self.home, self.app, self.bin = (self.tmp / n for n in ("root", "home", "app", "bin"))
        for d in (self.root / "etc", self.root / "proc/sys/kernel", self.root / "run/systemd/system", self.root / "usr/bin", self.home, self.bin):
            d.mkdir(parents=True)
        (self.root / "etc/os-release").write_text(UBUNTU_2404)
        (self.root / "proc/sys/kernel/osrelease").write_text("6.6.87.2-microsoft-standard-WSL2\n")
        for exe in ("lsof", "convert-im6.q16"):
            (self.root / "usr/bin" / exe).write_bytes(b"\x7fELF")
            (self.root / "usr/bin" / exe).chmod(0o755)
        (self.root / "usr/bin/convert").symlink_to("convert-im6.q16")
        (self.app / "scripts").mkdir(parents=True)
        (self.app / "scripts/probe.heic").write_bytes(b"\x00\x00\x00\x18ftypheic")
        (self.app / "package.json").write_text('{"dependencies": {"jose": "6.3.1", "@oh-my-pi/pi-wire": "19.6.0"}}')
        for pkg in ("jose", "@oh-my-pi/pi-wire"):
            (self.app / "node_modules" / pkg).mkdir(parents=True)
            (self.app / "node_modules" / pkg / "package.json").write_text("{}")
        self.bins = {}
        for name in (*VERSIONS, "qrencode"):
            f = self.bin / name
            f.write_bytes(b"\x7fELF")
            f.chmod(0o755)
            self.bins[name] = str(f)
        self.table = {
            **{(n, a): (0, VERSIONS[n] + "\n") for n, a in (("bun", "--version"), ("omp", "--version"), ("cloudflared", "--version"))},
            ("cloudflared", "tunnel", "run", "--help"): (0, "  --token-file value  ...\n"),
            ("wslinfo", "--wsl-version"): (0, "3.0.5\n"),
            self.VERSION: (0, "Version=255.4-1ubuntu8\n"),
            self.ACTIVE: (0, "active\n"),
            self.LINGER: (0, "yes\n"),
            ("systemctl", "is-active", "--quiet", "cloudflared.service"): (3, ""),
            "convert": writes_jpeg,
        }
        self.set_tmux("tmux 3.4")
        for name, value in (("enabled", True), ("user", "example")):
            patcher = mock.patch.object(linux_service, name, lambda *a, value=value, **k: value)
            patcher.start()
            self.addCleanup(patcher.stop)
        unit = linux_service.unit_path(self.home)
        unit.parent.mkdir(parents=True)
        unit.write_text(linux_service.unit_text("/usr/bin/python3", self.app))

    def set_tmux(self, version):
        # check_tools reads the version line through the injected run; the gate is selfhost.require_tmux, which runs the file.
        self.table[("tmux", "-V")] = (0, version + "\n")
        (self.bin / "tmux").write_text("#!/bin/sh\necho '" + version + "'\n")
        (self.bin / "tmux").chmod(0o755)
        self.bins["tmux"] = str(self.bin / "tmux")

    def machine(self, **kw):
        base = linux_doctor.Machine(
            home=self.home,
            app=self.app,
            root=self.root,
            environ={},
            run=TableRun(self.table),
            which=self.bins.get,
            uid=os.getuid(),
            python=(3, 12, 3),
            executable="/usr/bin/python3",
            umask=0o022,
        )
        return dataclasses.replace(base, **kw)

    def lines(self, check, **kw):
        return list(check(self.machine(**kw)))

    def doctor(self, **kw):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = linux_doctor.doctor(self.machine(**kw))
        return code, out.getvalue()

    def report(self, language="zh", **kw):
        out = io.StringIO()
        with patch.object(selfhost, "LANGUAGE", language), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = linux_doctor.summary(self.machine(**kw))
        return code, out.getvalue()

    def test_summary_outputs_only_known_labels_and_no_probe_text(self):
        manifest = self.app / "package.json"
        package = json.loads(manifest.read_text())
        package["version"] = "1.10.0"
        manifest.write_text(json.dumps(package))
        private = "unrelated-private-label"
        self.table[("bun", "--version")] = (0, "1.4.5 " + private + "\n")
        for language, expected in (("zh", "通过"), ("en", "Passed")):
            with patch.object(linux_doctor, "check_sessions", side_effect=AssertionError("session scan")), \
                 patch.object(linux_service, "reachable", side_effect=AssertionError("system service")), \
                 patch.object(selfhost, "read", side_effect=AssertionError("account access")):
                code, text = self.report(language, environ={"WSL_DISTRO_NAME": private}, executable=private)
            self.assertEqual(code, 0, text)
            self.assertTrue(text.startswith("OMP Pocket 1.10.0 · WSL · Ubuntu 24.04 · "))
            self.assertIn(expected, text)
            self.assertIn("ImageMagick/HEIC", text)
            self.assertIn("qrencode", text)
            for word in (str(self.tmp), str(self.home), private, "/usr/", "Version=", "3.4", "1.4.5"):
                self.assertNotIn(word, text)
        package["version"] = "1.10.0\n" + private
        manifest.write_text(json.dumps(package))
        self.assertTrue(self.report()[1].startswith("OMP Pocket ? · "))

    def test_an_old_bun_fails_the_linux_doctor(self):
        self.table[("bun", "--version")] = (0, "1.3.14\n")
        code, text = self.doctor()
        self.assertEqual(code, 1)
        self.assertIn("  × 需要 Bun 1.4.5 或更新，现为 1.3.14。请运行 ", text)

    def test_the_linux_doctor_shows_pockets_own_bun(self):
        own = self.home / selfhost.PROFILE_DIR / "bin/bun"
        own.parent.mkdir(parents=True)
        own.write_bytes(b"\x7fELF")
        own.chmod(0o755)
        self.assertEqual(self.lines(linux_doctor.check_tools)[0], "  bun         1.4.5  " + str(own))
        self.assertNotIn("bun", self.report()[1].partition("请核对")[2].partition("\n")[0])
        own.chmod(0o775)
        note, used = self.lines(linux_doctor.check_tools)[:2]
        self.assertTrue(note.startswith("  提醒  没有使用 ") and "chmod 700 " in note, note)
        self.assertEqual(used, "  bun         1.4.5  " + self.bins["bun"])
        code, text = self.report()
        self.assertEqual(code, 0)
        self.assertIn("请核对  bun", text)
        own.chmod(0o755)
        del self.table[("bun", "--version")]  # and one that cannot run
        self.assertEqual(self.lines(linux_doctor.check_tools)[0], "  × " + str(own) + " 运行不了。请删掉它，再放一份适合这台电脑的。")

    def test_summary_marks_failures_and_hints_separately(self):
        self.bins.pop("qrencode")
        self.table[("cloudflared", "tunnel", "run", "--help")] = (0, "incomplete help\n")
        for lang, failed, note in (("zh","需处理","请核对"),("en","Blocked","Review")):
            with patch.object(linux_doctor, "check_python", side_effect=PermissionError("private detail")):
                code, text = self.report(lang)
            self.assertEqual(code, 1)
            self.assertIn(failed + "  Python · cloudflared", text)
            self.assertIn(note + "  qrencode", text)
            self.assertNotIn("private detail", text)
            self.assertNotIn("incomplete help", text)

    def test_summary_only_accepts_the_exact_linux_command(self):
        before = os.umask(0o077)
        self.addCleanup(os.umask, before)
        with patch.object(selfhost, "SYSTEM", "linux"), \
             patch.object(linux_doctor, "summary", return_value=0) as summary, \
             patch.object(sys, "argv", ["omp-pocket","doctor","--summary"]):
            self.assertEqual(pocket.main(), 0)
            summary.assert_called_once_with()
            with contextlib.redirect_stdout(io.StringIO()):
                with patch.object(selfhost, "SYSTEM", "darwin"):
                    self.assertEqual(pocket.main(), 2)
                with patch.object(sys, "argv", [*sys.argv, "extra"]):
                    self.assertEqual(pocket.main(), 2)
            summary.assert_called_once_with()

    def test_image_converters_match_typescript(self):
        body = re.search(r"export const IMAGE_CONVERTERS = \[(.*?)\] as const;", (APP / "src/attachments.ts").read_text(), re.S)
        self.assertEqual(
            linux_doctor.IMAGE_CONVERTERS,
            ("/usr/bin/magick", "/usr/local/bin/magick", "/usr/bin/convert", "/usr/local/bin/convert"),
        )
        self.assertEqual(linux_doctor.IMAGE_CONVERTERS, tuple(re.findall(r'"([^"]+)"', body.group(1))))

    def test_install_commands_and_shell_umask(self):
        self.assertEqual(linux_doctor.imagemagick_install("22.04"), "sudo apt install imagemagick")
        for v in ("24.04", "26.04"):
            self.assertEqual(linux_doctor.imagemagick_install(v), "sudo apt install imagemagick libheif-plugin-libde265")
        self.assertEqual(linux_doctor.imagemagick_install(None), "sudo apt install imagemagick")
        status = self.root / "proc/4321/status"
        status.parent.mkdir(parents=True)
        status.write_text("Name:\tbash\nUmask:\t0002\nState:\tS (sleeping)\n")
        self.assertEqual(linux_doctor.shell_umask(self.root / "proc", 4321), 0o002)
        status.write_text("Name:\tbash\n")
        self.assertIsNone(linux_doctor.shell_umask(self.root / "proc", 4321))
        self.assertIsNone(linux_doctor.shell_umask(self.root / "proc", 4322))
        # The real /proc: a number on Linux, nothing on macOS.
        self.assertEqual(linux_doctor.shell_umask() is None, sys.platform == "darwin")

    def test_complete_machine_passes(self):
        code, text = self.doctor()
        self.assertEqual(code, 0, text)
        self.assertIn("  python3     3.12.3  /usr/bin/python3\n", text)
        self.assertIn("  lsof        /usr/bin/lsof\n", text)
        self.assertIn("  tmux        tmux 3.4  " + self.bins["tmux"] + "\n", text)
        self.assertTrue(text.endswith(linux_doctor.PASSED + "\n"))
        self.assertNotIn("  ×", text)
        for word in ("brew", "macOS", "Homebrew"):
            self.assertNotIn(word, text)

    def test_tool_checks_use_the_linux_service_environment(self):
        run = TableRun(self.table)
        self.doctor(run=run, environ={"HTTPS_PROXY": "http://proxy.invalid:3128", "OPENAI_API_KEY": "x"})
        tool = [kw for argv, kw in run.calls if Path(argv[0]).name == "bun"][0]
        self.assertEqual(tool["env"]["LANG"], "C.UTF-8")
        self.assertEqual(tool["env"]["PATH"], selfhost.service_path("linux"))
        self.assertEqual(tool["env"]["HTTPS_PROXY"], "http://proxy.invalid:3128")
        self.assertNotIn("OPENAI_API_KEY", tool["env"])
        for argv, kw in run.calls:
            if Path(argv[0]).name in ("systemctl", "loginctl", "wslinfo"):
                self.assertNotIn("env", kw, argv)

    def test_lsof_and_tmux_refusals_are_the_start_sentences(self):
        local = ("LSOF_CANDIDATES", "lsof_path", "TMUX_MIN", "tmux_version", "is_wsl", "systemd_pid1", "lingering", "user_manager", "unit_active")
        self.assertEqual([n for n in local if hasattr(linux_doctor, n)], [])
        os.unlink(self.root / "usr/bin/lsof")
        with self.assertRaises(ValueError) as start:
            selfhost.require_lsof("linux", lambda p: False)
        self.assertEqual(self.lines(linux_doctor.check_lsof), ["  × " + str(start.exception)])
        self.set_tmux("tmux 3.0a")
        with self.assertRaises(ValueError) as start:
            selfhost.require_tmux(self.bins["tmux"])
        lines = self.lines(linux_doctor.check_tools)
        self.assertIn("  tmux        tmux 3.0a  " + self.bins["tmux"], lines)
        self.assertIn("  × " + str(start.exception), lines)
        self.set_tmux("tmux 3.2a")
        self.assertEqual([l for l in self.lines(linux_doctor.check_tools) if l.startswith("  ×")], [])

    def test_required_failures(self):
        self.assertEqual(
            self.lines(linux_doctor.check_python, python=(3, 9, 18)),
            ["  × 请先安装 Python 3.10 或更新版本：sudo apt install python3"],
        )
        self.table[("cloudflared", "tunnel", "run", "--help")] = (0, "usage\n")
        self.assertIn(
            "  × 请按 pkg.cloudflare.com 的源执行 sudo apt-get install cloudflared 更新连接器（需 2025.4.0 或更新）。",
            self.lines(linux_doctor.check_tools),
        )
        self.table[("cloudflared", "tunnel", "run", "--help")] = (1, "")
        self.assertIn("  × 无法检查 cloudflared", self.lines(linux_doctor.check_tools))
        del self.bins["cloudflared"]
        self.assertIn("  × 未找到 cloudflared，请按 docs/LINUX.md 安装。", self.lines(linux_doctor.check_tools))
        (self.bin / "omp").write_text("#!/bin/sh\n")
        self.assertIn("  × 请安装官方独立版 OMP，脚本包装器不适用于隔离测试。", self.lines(linux_doctor.check_tools))
        shutil.rmtree(self.app / "node_modules/jose")
        self.assertEqual(
            self.lines(linux_doctor.check_packages), ["  × 请在项目目录执行 bun install --frozen-lockfile --ignore-scripts"]
        )
        code, text = self.doctor()
        self.assertEqual(code, 1)
        self.assertNotIn(linux_doctor.PASSED, text)

    def test_a_check_that_raises_does_not_crash_doctor(self):
        def boom(m):
            raise PermissionError(13, "Permission denied")
            yield ""

        def slow(m):
            raise subprocess.TimeoutExpired(["loginctl"], 10)
            yield ""

        with mock.patch.object(linux_doctor, "HINTS", (boom, slow)):
            code, text = self.doctor()
        self.assertEqual(code, 0)
        self.assertIn("  提醒  有一项检查没能完成：Permission denied\n  提醒  有一项检查没能完成：超时\n", text)
        with mock.patch.object(linux_doctor, "REQUIRED", (boom,)), mock.patch.object(linux_doctor, "HINTS", ()):
            self.assertEqual(self.doctor(), (1, "  × 有一项检查没能完成：Permission denied\n"))

    def test_lines_a_check_yielded_before_it_failed_are_printed(self):  # pins round T15-R3
        printed = []

        def autostart(m):
            yield "  自启        已开启，服务运行中"
            printed.append(sys.stdout.getvalue())  # printed as yielded, not when the check ends
            raise subprocess.TimeoutExpired(["loginctl"], 10)

        def tools(m):
            yield "  bun         1.3.14  /usr/bin/bun"
            raise PermissionError(13, "Permission denied")

        with mock.patch.object(linux_doctor, "REQUIRED", ()), mock.patch.object(linux_doctor, "HINTS", (autostart,)):
            self.assertEqual(
                self.doctor(),
                (0, "  自启        已开启，服务运行中\n  提醒  有一项检查没能完成：超时\n" + linux_doctor.PASSED + "\n"),
            )
        self.assertEqual(printed, ["  自启        已开启，服务运行中\n"])
        with mock.patch.object(linux_doctor, "REQUIRED", (tools,)), mock.patch.object(linux_doctor, "HINTS", ()):
            self.assertEqual(
                self.doctor(), (1, "  bun         1.3.14  /usr/bin/bun\n  × 有一项检查没能完成：Permission denied\n")
            )

    def test_socket_paths_limit_is_108_bytes(self):
        self.assertEqual(linux_doctor.socket_paths(selfhost.HOME)[:2], (selfhost.CONTROL, selfhost.INGRESS))
        self.assertEqual(linux_doctor.SOCKET_LIMIT, 108)
        # mac.tmux.sock adds 38 bytes after HOME: 69 -> 107 bytes passes, 70 -> 108 bytes fails.
        self.assertEqual(self.lines(linux_doctor.check_sockets, home=Path("/home/" + "u" * 63)), [])
        self.assertEqual(
            self.lines(linux_doctor.check_sockets, home=Path("/home/" + "u" * 64)),
            ["  × 当前用户目录过长，超出本机套接字路径上限（Linux 108 字节）。"],
        )

    def test_hints_never_fail(self):
        os.unlink(self.root / "usr/bin/convert")
        shutil.rmtree(self.root / "run/systemd/system")
        (self.root / "etc/os-release").write_text('ID=debian\nVERSION_ID="12"\nPRETTY_NAME="Debian GNU/Linux 12"\n')
        del self.bins["qrencode"]
        self.table[("wslinfo", "--wsl-version")] = (0, "2.4.13\n")
        kw = {"home": Path("/mnt/c/Users/example"), "environ": {"OMP_PROFILE": "x"}, "uid": 0}
        code, text = self.doctor(**kw)
        hints = [l for l in text.splitlines() if l.startswith("  提醒  ")]
        self.assertEqual((code, len(hints)), (0, 9), text)
        self.assertTrue(hints[0].startswith("  提醒  当前是 root。"), hints[0])
        self.assertTrue(text.endswith(linux_doctor.PASSED + "\n"))
        for check in linux_doctor.HINTS:
            self.assertFalse([l for l in self.lines(check, **kw) if l.startswith("  ×")], check.__name__)

    def test_distribution_hint(self):
        self.assertEqual(self.lines(linux_doctor.check_system), ["  系统        Ubuntu 24.04.5 LTS"])
        (self.root / "etc/os-release").write_text('ID=ubuntu\nVERSION_ID="20.04"\nPRETTY_NAME="Ubuntu 20.04.6 LTS"\n')
        self.assertEqual(
            self.lines(linux_doctor.check_system),
            ["  提醒  只在 Ubuntu 22.04、24.04、26.04 上验证过，当前为 Ubuntu 20.04.6 LTS。"],
        )

    def test_wsl_version_thresholds(self):
        def first(version):
            self.table[("wslinfo", "--wsl-version")] = version
            return self.lines(linux_doctor.check_wsl)

        self.assertIn("wsl --update", first((0, "2.5.6\n"))[0])
        line = first((0, "2.5.7\n"))[0]
        self.assertIn("instanceIdleTimeout=-1", line)
        self.assertNotIn("Keep WSL running", line)
        self.assertIn("Keep WSL running", first((0, "3.0.1.0\n"))[0])
        self.assertIn("读不到 WSL 版本", first((1, ""))[0])
        self.assertTrue(first((0, "3.0.5\n"))[-1].endswith("登录时拉起发行版、接电源不睡眠两步见 docs/LINUX.md。"))
        (self.root / "proc/sys/kernel/osrelease").write_text("6.8.0-49-generic\n")
        self.assertEqual(self.lines(linux_doctor.check_wsl), [])

    def test_systemd_and_autostart_hints(self):
        self.assertEqual(self.lines(linux_doctor.check_autostart), ["  自启        已开启，服务运行中"])
        self.table[self.LINGER] = (0, "no\n")
        self.assertEqual(
            self.lines(linux_doctor.check_autostart)[-1],
            "  提醒  未开启 linger（推荐）：执行 loginctl enable-linger，提示无权限时改用 sudo loginctl enable-linger $USER",
        )
        self.table[self.LINGER] = (1, "")
        self.assertTrue(self.lines(linux_doctor.check_autostart)[-1].startswith("  提醒  读不到 linger 状态（推荐开启）"))
        self.table[self.LINGER] = (0, "yes\n")
        self.table[self.ACTIVE] = (3, "failed\n")
        self.assertIn("journalctl --user -u omp-pocket", self.lines(linux_doctor.check_autostart)[0])
        linux_service.unit_path(self.home).write_text("[Service]\nExecStart=/old\n")
        self.assertEqual(
            self.lines(linux_doctor.check_autostart), ["  提醒  自启单元与当前仓库或版本不一致，请重新执行 ./omp-pocket autostart on"]
        )
        with mock.patch.object(linux_service, "enabled", return_value=False):
            self.assertEqual(self.lines(linux_doctor.check_autostart), ["  自启        未开启。需要时执行 ./omp-pocket autostart on"])
        self.table[self.VERSION] = (1, "")
        self.assertIn("连不上 systemd 用户管理器", self.lines(linux_doctor.check_autostart)[0])
        shutil.rmtree(self.root / "run/systemd/system")
        line = self.lines(linux_doctor.check_autostart)[0]
        self.assertIn("[boot] systemd=true", line)
        self.assertIn("wsl --shutdown", line)
        (self.root / "run/systemd/system").mkdir()
        self.table[("systemctl", "is-active", "--quiet", "cloudflared.service")] = (0, "")
        self.assertIn("sudo cloudflared service uninstall", self.lines(linux_doctor.check_connector_service)[0])

    def test_both_locales_use_the_same_diagnostics_and_wsl_commands(self):
        env = {"HOME": str(IMPORT_HOME), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}
        source = """
import sys
sys.path.insert(0, 'scripts')
import linux_doctor as d, linux_service as s, selfhost as h
print(h.omp_version_hint())
print(h.LSOF_MISSING, h.TMUX_TOO_OLD, h.STILL_STARTING)
print(s.JOURNAL, s.MANUAL_HINT)
print(*s.wsl_steps("Distro-1"), sep=chr(10))
print(*d.check_python(d.Machine(home=h.HOME, app=h.APP, python=(3, 9, 1))))
print(d.PASSED)
"""
        for lang in ("zh", "en"):
            text = subprocess.check_output(
                [sys.executable, "-I", "-B", "-c", source], cwd=APP, text=True,
                env={**env, "OMP_POCKET_LANG": lang}, timeout=20,
            )
            self.assertEqual(bool(re.search(r"[一-龥]", text)), lang == "zh")
            for item in ("19.6.1", "19.8.15", "lsof", "tmux 3.2", "journalctl", "Distro-1", "instanceIdleTimeout=-1",
                         "wsl --shutdown", "sudo apt install python3", "./omp-pocket check"):
                self.assertIn(item, text)
            self.assertIn("本机依赖检查通过" if lang == "zh" else "Local dependency checks passed", text)

    def test_doctor_reads_the_same_facts_as_autostart(self):
        # Decoys for other probes: /proc/version, /proc/1/comm and the linger file all say the opposite.
        (self.root / "proc/version").write_text("Linux version 6.6.87.2-microsoft-standard-WSL2\n")
        (self.root / "proc/1").mkdir()
        (self.root / "proc/1/comm").write_text("systemd\n")
        (self.root / "var/lib/systemd/linger").mkdir(parents=True)
        (self.root / "var/lib/systemd/linger/example").touch()
        (self.root / "proc/sys/kernel/osrelease").write_text("6.8.0-49-generic\n")
        shutil.rmtree(self.root / "run/systemd/system")
        self.assertFalse(linux_service.wsl(self.root / "proc/sys/kernel/osrelease"))
        self.assertEqual(self.lines(linux_doctor.check_wsl), [])
        self.assertEqual(self.lines(linux_doctor.check_autostart), ["  提醒  systemd 没有运行，不能使用 ./omp-pocket autostart。"])
        (self.root / "run/systemd/system").mkdir()
        self.table[self.LINGER] = (0, "no\n")
        self.assertIn("sudo loginctl enable-linger $USER", self.lines(linux_doctor.check_autostart)[-1])

    def test_photo_hints_follow_ubuntu_version(self):
        run = TableRun(self.table)
        self.assertEqual(self.lines(linux_doctor.check_photos, run=run), ["  照片        /usr/bin/convert，可以解 HEIC"])
        argv, kw = [c for c in run.calls if Path(c[0][0]).name == "convert"][0]
        self.assertTrue(argv[1].startswith("heic:") and argv[1].endswith("/photo[0]"), argv)
        self.assertTrue(argv[2].startswith("JPEG:") and argv[2].endswith("/preview.jpg"), argv)
        self.assertEqual(kw["timeout"], 7.5)
        self.assertEqual(set(kw["env"]), {"PATH", "TMPDIR", "LC_ALL"})
        self.table["convert"] = reads_png_only  # NEVER-2: 照片可用 only after the PNG converted
        self.assertEqual(
            self.lines(linux_doctor.check_photos),
            ["  提醒  照片可用，但解不了 iPhone 的 HEIC。安装：sudo apt install libheif-plugin-libde265"],
        )
        (self.root / "etc/os-release").write_text('ID=ubuntu\nVERSION_ID="22.04"\nPRETTY_NAME="Ubuntu 22.04.5 LTS"\n')
        self.assertEqual(
            self.lines(linux_doctor.check_photos),
            ["  提醒  照片可用，但这台电脑解不了 HEIC，手机发 HEIC 时会提示改用 JPEG 或 PNG。"],
        )
        (self.app / "scripts/probe.heic").unlink()
        self.assertEqual(self.lines(linux_doctor.check_photos), ["  提醒  缺少 scripts/probe.heic，没有检查 HEIC。请重新解压发布包。"])
        os.unlink(self.root / "usr/bin/convert")
        self.assertEqual(
            self.lines(linux_doctor.check_photos),
            ["  提醒  未安装 ImageMagick，手机发来的照片不能交给模型。安装：sudo apt install imagemagick"],
        )
        (self.root / "etc/os-release").write_text('ID=ubuntu\nVERSION_ID="26.04"\nPRETTY_NAME="Ubuntu 26.04.1 LTS"\n')
        self.assertTrue(self.lines(linux_doctor.check_photos)[0].endswith("安装：sudo apt install imagemagick libheif-plugin-libde265"))
        (self.root / "usr/bin/magick").mkdir()
        (self.root / "usr/local/bin").mkdir(parents=True)
        (self.root / "usr/local/bin/convert").write_bytes(b"\x7fELF")
        os.chmod(self.root / "usr/local/bin/convert", 0o644)
        self.assertIsNone(linux_doctor.image_converter(self.root))
        os.chmod(self.root / "usr/local/bin/convert", 0o755)
        self.assertEqual(linux_doctor.image_converter(self.root), "/usr/local/bin/convert")

    def test_photos_are_said_to_work_only_after_a_png_converted(self):  # NEVER-2
        plugin = "  提醒  照片可用，但解不了 iPhone 的 HEIC。安装：sudo apt install libheif-plugin-libde265"
        cases = {
            "22.04": ("sudo apt install imagemagick", "  提醒  照片可用，但这台电脑解不了 HEIC，手机发 HEIC 时会提示改用 JPEG 或 PNG。"),
            "24.04": ("sudo apt install imagemagick libheif-plugin-libde265", plugin),
            "26.04": ("sudo apt install imagemagick libheif-plugin-libde265", plugin),
        }
        broken = "  提醒  /usr/bin/convert 转不了图片，手机发来的照片不能交给模型。请修好或移走这个文件；需要时安装："

        def writes_ppm(argv):  # exits 0, but what it wrote is not a JPEG
            Path(argv[-1].partition(":")[2]).write_bytes(b"P6\n1 1\n255\n\x80\x80\x80")
            return 0, ""

        for version, (install, today) in cases.items():
            (self.root / "etc/os-release").write_text('ID=ubuntu\nVERSION_ID="%s"\nPRETTY_NAME="Ubuntu %s"\n' % (version, version))
            for convert in ((127, ""), lambda argv: (0, ""), writes_ppm):  # fails; exits 0 and writes nothing; writes a PPM
                self.table["convert"] = convert
                run = TableRun(self.table)
                self.assertEqual(self.lines(linux_doctor.check_photos, run=run), [broken + install], version)
                self.assertEqual([argv[1].partition(":")[0] for argv, _ in run.calls], ["heic", "png"])
            self.table["convert"] = reads_png_only
            self.assertEqual(self.lines(linux_doctor.check_photos), [today], version)
        # The PNG probe: the built-in PNG, in a private directory of its own, with the HEIC probe's argv form,
        # environment, directory and time limit.
        seen = []

        def recorded(argv):
            photo = Path(argv[1].partition(":")[2].removesuffix("[0]"))
            seen.append((photo.read_bytes(), stat.S_IMODE(photo.parent.stat().st_mode), photo.parent))
            return reads_png_only(argv)

        run = TableRun({**self.table, "convert": recorded})
        self.assertEqual(self.lines(linux_doctor.check_photos, run=run), [plugin])
        (heic, heic_kw), (png, png_kw) = run.calls
        self.assertEqual([s[:2] for s in seen], [((self.app / "scripts/probe.heic").read_bytes(), 0o700), (linux_doctor.PNG_PROBE, 0o700)])
        self.assertEqual(png, ["/usr/bin/convert", "png:" + str(seen[1][2] / "photo") + "[0]", "JPEG:" + str(seen[1][2] / "preview.jpg")])
        self.assertEqual(png_kw, {**heic_kw, "cwd": str(seen[1][2]), "env": {**heic_kw["env"], "TMPDIR": str(seen[1][2])}})
        self.assertEqual((png_kw["timeout"], png_kw["env"]["PATH"], png_kw["env"]["LC_ALL"]), (7.5, "/usr/bin:/bin", "C"))
        self.assertFalse(seen[1][2].exists())
        # The built-in PNG is a real one: 1×1 pixel, every chunk's CRC right, its pixel data inflates.
        data, chunks = linux_doctor.PNG_PROBE, []
        self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
        at = 8
        while at < len(data):
            (size,) = struct.unpack(">I", data[at : at + 4])
            kind, body = data[at + 4 : at + 8], data[at + 8 : at + 8 + size]
            self.assertEqual(struct.unpack(">I", data[at + 8 + size : at + 12 + size])[0], zlib.crc32(kind + body))
            chunks.append((kind, body))
            at += 12 + size
        self.assertEqual([k for k, _ in chunks], [b"IHDR", b"IDAT", b"IEND"])
        self.assertEqual(struct.unpack(">II", chunks[0][1][:8]), (1, 1))
        self.assertEqual(len(zlib.decompress(chunks[1][1])), 2)
        # HEIC decodes: the PNG is never converted.
        run = TableRun({**self.table, "convert": writes_jpeg})
        self.assertEqual(self.lines(linux_doctor.check_photos, run=run), ["  照片        /usr/bin/convert，可以解 HEIC"])
        self.assertEqual([argv[1].partition(":")[0] for argv, _ in run.calls], ["heic"])

    def test_qrencode_hint(self):
        self.assertEqual(self.lines(linux_doctor.check_qrencode), [])
        del self.bins["qrencode"]
        self.assertEqual(
            self.lines(linux_doctor.check_qrencode),
            ["  提醒  未安装 qrencode，./omp-pocket address 不显示二维码。安装：sudo apt install qrencode"],
        )

    def test_session_directories_and_files(self):
        self.assertEqual(self.lines(linux_doctor.check_sessions), [])
        sessions = self.home / ".omp/agent/sessions"
        for bucket, mode in (("-secret-project", 0o775), ("-tmp", 0o700), ("--mnt-c-work--", 0o700), ("-", 0o700)):
            (sessions / bucket).mkdir(parents=True)
            os.chmod(sessions / bucket, mode)
        for d in (self.home / ".omp", self.home / ".omp/agent", sessions):
            os.chmod(d, 0o700)
        journal = sessions / "--mnt-c-work--" / "2026-12-16T10-00-00-000Z_0198c3a1-0000-7000-8000-000000000001.jsonl"
        journal.write_text('{"type":"session"}\n')
        os.chmod(journal, 0o664)
        (sessions / "-" / journal.name).symlink_to(journal)  # Pocket's own alias in a managed bucket: not counted
        loose = (
            "  提醒  ~/.omp/agent/sessions 下有 2 个目录或文件组或他人可写，手机上可能看不到其中的会话，或无法新建会话。"
            "请执行 chmod -R go-w ~/.omp/agent/sessions"
        )
        umask_fix = "，并在 ~/.profile 里加一行 umask 022，以后新建的会话不会再这样。"
        for umask in (0o022, 0o077, None):
            self.assertEqual(self.lines(linux_doctor.check_sessions, umask=umask), [loose])
        for umask in (0o002, 0o020, 0o000):
            self.assertEqual(self.lines(linux_doctor.check_sessions, umask=umask), [loose + umask_fix])
        self.assertNotIn("secret-project", "".join(self.lines(linux_doctor.check_sessions)))
        os.chmod(sessions / "-secret-project", 0o700)
        os.chmod(journal, 0o600)
        self.assertEqual(self.lines(linux_doctor.check_sessions, umask=0o002), [])
        (sessions / "-linked").symlink_to(sessions / "-tmp")
        self.assertEqual(
            self.lines(linux_doctor.check_sessions),
            ["  提醒  ~/.omp/agent/sessions 下有 1 个目录或文件不属于当前用户或经过链接，手机打不开其中的会话。"],
        )
        os.chmod(self.home / ".omp/agent", 0o775)
        self.assertIn("chmod go-w ~/.omp/agent", self.lines(linux_doctor.check_sessions)[0])
        self.assertIn("不属于当前用户", self.lines(linux_doctor.check_sessions, uid=os.getuid() + 1)[0])

    def test_mcp_json_hint_only_where_private_search_is_enabled(self):
        loose = [
            "  提醒  ~/.omp/agent/mcp.json 组或他人可写，这台电脑上已启用的私人检索不会出现在手机上。"
            "请执行 chmod go-w ~/.omp/agent/mcp.json"
        ]
        foreign = [
            "  提醒  ~/.omp/agent/mcp.json 不是当前用户独有的普通文件（属主不同、经过链接或有硬链接），"
            "这台电脑上已启用的私人检索不会出现在手机上。"
        ]
        agent = self.home / ".omp/agent"
        agent.mkdir(parents=True)
        mcp = agent / "mcp.json"
        mcp.write_text("{}")
        os.chmod(mcp, 0o664)
        self.assertEqual(self.lines(linux_doctor.check_mcp), [])  # 这台电脑没开私人检索：不提它
        # The self-hosted build has one operator root. A switch in a different profile grants nothing.
        for root in (".config/other-profile/omp-pocket", ".config/omp-pocket"):
            marker = self.home / root / "private-search.enabled"
            marker.parent.mkdir(parents=True)
            marker.touch(0o600)
            expected = loose if root == ".config/omp-pocket" else []
            self.assertEqual(self.lines(linux_doctor.check_mcp), expected, root)
            marker.unlink()
            self.assertEqual(self.lines(linux_doctor.check_mcp), [], root)
        (self.home / ".config/omp-pocket/private-search.enabled").touch(0o600)
        for mode in (0o664, 0o620, 0o602):
            os.chmod(mcp, mode)
            self.assertEqual(self.lines(linux_doctor.check_mcp), loose, oct(mode))
        for mode in (0o600, 0o644):
            os.chmod(mcp, mode)
            self.assertEqual(self.lines(linux_doctor.check_mcp), [], oct(mode))
        self.assertEqual(self.lines(linux_doctor.check_mcp, uid=os.getuid() + 1), foreign)
        second = self.tmp / "second-link.json"
        os.link(mcp, second)
        self.assertEqual(self.lines(linux_doctor.check_mcp), foreign)
        second.unlink()
        self.assertEqual(self.lines(linux_doctor.check_mcp), [])
        mcp.rename(self.tmp / "elsewhere.json")
        mcp.symlink_to(self.tmp / "elsewhere.json")  # 文件本身是链接
        self.assertEqual(self.lines(linux_doctor.check_mcp), foreign)
        mcp.unlink()
        (self.tmp / "elsewhere.json").rename(mcp)
        self.assertEqual(self.lines(linux_doctor.check_mcp), [])
        moved = self.tmp / "agent-elsewhere"
        agent.rename(moved)
        agent.symlink_to(moved)  # 普通文件，路径上的目录经过链接：realpath 与服务拼出的路径不同
        self.assertTrue(stat.S_ISREG((agent / "mcp.json").lstat().st_mode))
        self.assertEqual(self.lines(linux_doctor.check_mcp), foreign)
        agent.unlink()
        self.assertEqual(self.lines(linux_doctor.check_mcp), [])  # 没有 mcp.json：不提

    def test_mcp_json_rule_is_the_products(self):
        """check_mcp copies the product's rule from src/knowledge.ts: which file turns private search on and where, the
        mcp.json path the service builds, and trustedFile's conditions on it. The service's environment never carries
        PI_CODING_AGENT_DIR, so its path is always the one under HOME."""
        def flat(text):
            return re.sub(r"\s+", " ", text)

        source = flat((APP / "src/knowledge.ts").read_text(encoding="utf-8"))
        why = (
            "src/knowledge.ts no longer holds the rule scripts/linux_doctor.py check_mcp mirrors: derive check_mcp, its "
            "test and the docs/LINUX.md 排查 row about private search again. Missing: "
        )
        for snippet in (
            'root !== join(home, "%s")' % selfhost.PROFILE_DIR,
            'trustedFile(join(root, "%s"), true)' % selfhost.SEARCH_MARKER,
            'const path = join(c.env.PI_CODING_AGENT_DIR || join(home, ".omp/agent"), "mcp.json");'
            " const config = trustedFile(path, false);",
            "function trustedFile(path: string, privateOnly: boolean) { const s = lstatSync(path);",
            "!s.isFile() || realpathSync(path) !== path || s.uid !== process.getuid?.() || s.nlink !== 1 ||"
            " s.mode & (privateOnly ? 0o077 : 0o022)",
        ):
            self.assertIn(flat(snippet), source, why + snippet)
        self.assertNotIn("PI_CODING_AGENT_DIR", selfhost.PASS_THROUGH, why + "PI_CODING_AGENT_DIR passes to the service")

    def test_windows_drive_hint(self):
        hint = "  提醒  仓库或主目录在 Windows 盘（/mnt/盘符）上，过不了 Pocket 的权限检查。请放到 Linux 文件系统，例如 ~/omp-pocket。"
        self.assertEqual(self.lines(linux_doctor.check_windows_drive, app=Path("/mnt/c/Users/example/omp-pocket")), [hint])
        self.assertEqual(self.lines(linux_doctor.check_windows_drive, home=Path("/mnt/d")), [hint])
        self.assertEqual(self.lines(linux_doctor.check_windows_drive, app=Path("/mnt/wsl/x"), home=Path("/home/example")), [])
        self.assertEqual(self.lines(linux_doctor.check_windows_drive), [])

    def test_omp_variables_are_reported_by_name_only(self):
        secret = "sk-test-" + "9" * 24

        class NamesOnly(dict):
            def __getitem__(self, key):
                if key != "XDG_DATA_HOME":
                    raise AssertionError("value read: " + key)
                return super().__getitem__(key)

            def get(self, key, default=None):
                if key != "XDG_DATA_HOME":
                    raise AssertionError("value read: " + key)
                return super().get(key, default)

        env = NamesOnly(ANTHROPIC_API_KEY=secret, OPENAI_API_KEY=secret, OMP_PROFILE=secret, PI_CONFIG_DIR=secret, API_KEY=secret)
        self.assertEqual(linux_doctor.omp_variables(env), ["OMP_PROFILE", "PI_CONFIG_DIR", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"])
        lines = self.lines(linux_doctor.check_variables, environ=env)
        self.assertNotIn(secret, "".join(lines))
        self.assertTrue(lines[0].endswith("。Pocket 启动的 OMP 看不到这里的会话和登录，请改用 omp 自己的登录和默认目录。"))
        data = self.tmp / "data"
        self.assertEqual(linux_doctor.omp_variables({"XDG_DATA_HOME": str(data)}), [])
        (data / "omp").mkdir(parents=True)
        self.assertEqual(linux_doctor.omp_variables({"XDG_DATA_HOME": str(data)}), ["XDG_DATA_HOME"])

    def test_selfhost_doctor_dispatches_only_on_linux(self):
        with mock.patch.object(selfhost, "SYSTEM", "linux"), mock.patch.object(linux_doctor, "doctor", return_value=7) as d:
            self.assertEqual(selfhost.doctor("asks the service"), 7)
        d.assert_called_once_with(ask="asks the service")

    def test_darwin_doctor_output_is_unchanged(self):
        app = self.tmp / "mac-app"
        for pkg in ("jose", "@oh-my-pi/pi-wire", "web-push", "pdfjs-dist", "fflate", "temml", "mermaid"):
            (app / "node_modules" / pkg).mkdir(parents=True)
            (app / "node_modules" / pkg / "package.json").write_text("{}")
        help_text = [b"--token-file"]

        def run(argv, **kw):
            return subprocess.CompletedProcess(argv, 0, VERSIONS[Path(argv[0]).name] + "\n", "")

        def doctor(control, ask=None):
            out = io.StringIO()
            with (
                mock.patch.object(selfhost, "SYSTEM", "darwin"),
                mock.patch.object(linux_doctor, "doctor", side_effect=AssertionError("linux branch")),
                mock.patch.object(selfhost, "PATH", str(self.bin)),
                mock.patch.object(selfhost, "APP", app),
                mock.patch.object(selfhost, "CONTROL", control),
                mock.patch.object(selfhost, "ROOT", self.home / selfhost.PROFILE_DIR),
                mock.patch.object(selfhost.subprocess, "run", run),
                mock.patch.object(selfhost.subprocess, "check_output", lambda *a, **k: help_text[0]),
                contextlib.redirect_stdout(out),
            ):
                return selfhost.doctor(ask), out.getvalue()

        b = str(self.bin)
        self.assertEqual(
            doctor(Path("/Users/example/.config/omp-pocket/control.sock")),
            (
                0,
                "  bun         1.4.5  " + b + "/bun\n"
                "  omp         omp/19.6.1  " + b + "/omp\n"
                "  tmux        tmux 3.4  " + b + "/tmux\n"
                "  cloudflared cloudflared version 2026.12.0 (built 2026-12-03)  " + b + "/cloudflared\n"
                "  Codex       没有打开。需要时执行 ./omp-pocket codex on\n"
                "本机依赖检查通过。模型登录和回复需在 OMP 里单独确认。\n",
            ),
        )
        # Pocket itself is fine when Codex cannot be read.
        self.switch_codex_on()
        code, text = doctor(Path("/Users/example/.config/omp-pocket/control.sock"), lambda: {"on": True, "readable": False, "reason": "missing:folder"})
        self.assertEqual((code, text.splitlines()[-2:]), (0, ["  Codex       已打开，读不了：找不到它的文件夹，重新执行 ./omp-pocket codex on", linux_doctor.PASSED]))
        help_text[0] = b"usage"
        code, text = doctor(Path("/Users/" + "u" * 80 + "/.config/omp-pocket/control.sock"))
        self.assertEqual(code, 1)
        self.assertIn("  × 请用 brew upgrade cloudflared 更新连接器。\n", text)
        self.assertIn("  × 当前用户目录过长，超出 macOS 的本机套接字路径上限。\n", text)
        help_text[0] = b"--token-file"
        with mock.patch.dict(VERSIONS, bun="1.3.14"):
            code, text = doctor(Path("/Users/example/.config/omp-pocket/control.sock"))
        self.assertEqual(code, 1)
        self.assertIn("  bun         1.3.14  " + b + "/bun\n  × 需要 Bun 1.4.5 或更新，现为 1.3.14。请运行 ", text)
        self.assertEqual(doctor(Path("/" + "u" * 102))[0], 0)  # 103 bytes
        self.assertIn("macOS 的本机套接字路径上限", doctor(Path("/" + "u" * 103))[1])  # 104 bytes

    def switch_codex_on(self, text='{"home": "/made/up"}'):
        root = self.home / selfhost.PROFILE_DIR
        root.mkdir(parents=True, exist_ok=True)
        (root / "codex.json").write_text(text)
        (root / "codex.json").chmod(0o600)

    def test_the_line_about_codex(self):
        def fail(error):
            def ask():
                raise error
            return ask

        def lines(ask, language):
            with mock.patch.object(selfhost, "LANGUAGE", language):
                return self.lines(linux_doctor.check_codex, ask=ask)

        never = fail(AssertionError("asked for nothing"))
        for language, off in (("zh", "没有打开。需要时执行 ./omp-pocket codex on"), ("en", "Off. Run ./omp-pocket codex on if you want it")):
            self.assertEqual(lines(never, language), ["  Codex       " + off])
        self.switch_codex_on("{}")
        for language, bad in (("zh", "已打开，读不了：开关文件不对，请重新执行 ./omp-pocket codex on"), ("en", "On, cannot be read: the switch file is not valid, run ./omp-pocket codex on again")):
            self.assertEqual(lines(never, language), ["  Codex       " + bad])
        self.switch_codex_on()
        on = {"on": True, "home": "/made/up", "readable": True, "send": False, "waiting": 2, "unseen": 1}
        for ask, zh, en in (
            (lambda: on, "已打开，可以读", "On, can be read"),
            (lambda: {**on, "readable": False, "reason": "newer:state_6.sqlite"}, "已打开，读不了：Codex 已换用新的记录文件 state_6.sqlite，要更新 Pocket",
             "On, cannot be read: Codex has moved to state_6.sqlite, Pocket needs an update"),
            (lambda: {**on, "readable": False}, "已打开，读不了", "On, cannot be read"),
            (lambda: {}, "已打开，正在运行的服务还不会读，请重启或更新 Pocket", "On, but the running service does not read it yet. Restart or update Pocket"),
            (lambda: None, "已打开，服务启动后才能看到", "On. Shown once the service runs"),
            (None, "已打开，服务启动后才能看到", "On. Shown once the service runs"),
            *((fail(e), "已打开，服务没有回答", "On, but the service did not answer")
              for e in (TimeoutError(), ConnectionResetError(), ValueError("busy"), http.client.BadStatusLine("x"))),
        ):
            for language, words in (("zh", zh), ("en", en)):
                self.assertEqual(lines(ask, language), ["  Codex       " + words])
        self.assertIn(linux_doctor.check_codex, linux_doctor.HINTS)
        machine = self.machine()
        with mock.patch.object(linux_doctor, "Machine", lambda ask, **kw: dataclasses.replace(machine, ask=ask)), contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(linux_doctor.doctor(ask=lambda: on), 0)
        self.assertIn("  Codex       已打开，可以读\n", said.getvalue())
        # The summary is for others to read, and the switch is nobody's business.
        self.assertNotIn("Codex", self.report()[1])

    def test_project_path_hint(self):
        mac = "请选自己拥有且其他用户不可写的项目目录，不能用链接、主目录或磁盘根目录。"
        for system, want in (("darwin", mac), ("linux", mac + "组或他人可写时，可执行 chmod go-w <目录>。")):
            with (
                mock.patch.object(selfhost, "SYSTEM", system),
                mock.patch.object(pocket, "api", side_effect=ValueError("projectPath")),
                self.assertRaises(ValueError) as raised,
            ):
                pocket.project_menu(["add", str(self.tmp)])
            self.assertEqual(str(raised.exception), want)
            self.assertLessEqual(len(want), 200)

    def test_required_texts_6_13(self):
        read = lambda rel: (APP / rel).read_text(encoding="utf-8")
        launcher, lab, host, cli = read("omp-pocket"), read("scripts/lab.ts"), read("scripts/selfhost.py"), read("scripts/pocket.py")
        self.assertIn("请先安装 Homebrew 的 Python。在 Mac 终端执行 brew install python", launcher)
        self.assertIn("请先安装 Python 3.10 或更新版本：sudo apt install python3", launcher)
        self.assertIn("独立 OMP，YOLO，仅开放测试目录写入，模型为固定响应器。", lab)
        self.assertIn("Linux 无系统沙箱", lab)
        self.assertIn("请用 brew upgrade cloudflared 更新连接器。", host)
        self.assertIn("超出 macOS 的本机套接字路径上限。", host)
        self.assertEqual(cli.count("请先按 docs/RESTORE.md 安装菜单栏程序。"), 1)

    def test_tools_and_the_omp_version_follow_the_mac_doctor(self):  # pins round T15-R2
        # Both host paths must recognize exactly the same OMP builds and warn about other versions.
        def function(rel, name):
            tree = ast.parse((APP / rel).read_text(encoding="utf-8"))
            return next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name)

        mac = function("scripts/selfhost.py", "doctor")
        linux = function("scripts/linux_doctor.py", "check_tools")
        loops = [ast.literal_eval(n.iter) for n in ast.walk(mac) if isinstance(n, ast.For) and isinstance(n.target, ast.Tuple)]
        self.assertEqual(loops, [linux_doctor.TOOLS])
        for fn, prefix in ((mac, ""), (linux, "selfhost.")):
            calls = [ast.unparse(n.func) for n in ast.walk(fn) if isinstance(n, ast.Call)]
            self.assertEqual(calls.count(prefix + "known_omp_version"), 1)
            self.assertEqual(calls.count(prefix + "require_bun"), 1)
            self.assertEqual(calls.count(prefix + "omp_version_hint"), 1)
        self.assertEqual(selfhost.TESTED_OMP, ("19.6.1", "19.7.0", "19.8.6", "19.8.15", "19.8.16", "19.9.1"))
        for build in selfhost.TESTED_OMP:
            self.assertTrue(selfhost.known_omp_version("omp/" + build))
            self.assertIn(build, selfhost.omp_version_hint())
        for other in ("19.6.10", "19.7.0-beta", "19.6.0", "19.8.60", "19.8.6-rc.1", "19.8.1", "unknown"):
            self.assertFalse(selfhost.known_omp_version(other))

    SHOW_ENV = ("systemctl", "--user", "show-environment")
    PROXY_HINT = (
        "  提醒  终端里设置了 HTTPS_PROXY、no_proxy，开机自启的服务读不到。"
        "需要代理时写进 ~/.config/environment.d/ 下的 .conf 文件，执行 systemctl --user daemon-reload，再重启服务。"
    )

    def test_proxy_only_in_the_shell_is_named(self):
        shell = {"HTTPS_PROXY": "http://127.0.0.1:7890", "HTTP_PROXY": "", "no_proxy": "localhost", "TERM": "xterm"}
        self.table[self.SHOW_ENV] = (0, "HOME=/home/example\nLANG=C.UTF-8\n")
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ=shell), [self.PROXY_HINT])
        self.table[self.SHOW_ENV] = (0, "HTTPS_PROXY=http://127.0.0.1:7890\nno_proxy=localhost\n")
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ=shell), [])
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ={}), [])
        self.table[self.SHOW_ENV] = (1, "")
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ=shell), [])
        self.table[self.SHOW_ENV] = (0, "")
        self.table[self.VERSION] = (1, "")  # user manager unreachable: check_autostart already says so
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ=shell), [])
        # pins round T15-R1: the manager answers again and lacks both names, so only the booted guard can keep the
        # hint out once /run/systemd/system is gone; and it does so before anything asks systemctl.
        self.table[self.VERSION] = (0, "Version=255\n")
        self.table[self.SHOW_ENV] = (0, "")
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ=shell), [self.PROXY_HINT])
        (self.root / "run/systemd/system").rmdir()
        run = TableRun(self.table)
        self.assertEqual(self.lines(linux_doctor.check_service_proxy, environ=shell, run=run), [])
        self.assertEqual(run.calls, [])
        self.assertIn(linux_doctor.check_service_proxy, linux_doctor.HINTS)
        self.assertNotIn(linux_doctor.check_service_proxy, linux_doctor.REQUIRED)

    WINDOWS_PROJECTS = (
        "  提醒  有 1 组会话的项目在 Windows 盘（/mnt/盘符）上，手机上不能在这些目录里新建会话。"
        "要在手机上用，请把项目放到 Linux 文件系统，例如 ~/work。"
    )

    def test_projects_on_a_windows_drive_are_counted(self):
        sessions = self.home / ".omp/agent/sessions"
        for name in ("--mnt-c-Users-example-code--", "--mnt-d--", "-work-site", "--opt-x--"):
            (sessions / name).mkdir(parents=True)
        drive_c, drive_d = self.root / "mnt/c", self.root / "mnt/d"
        drive_c.mkdir(parents=True)
        drive_d.mkdir(parents=True)
        drive_c.chmod(0o777)  # DrvFs without metadata shows every directory as 0777
        drive_d.chmod(0o755)  # mounted with metadata or umask: Pocket's check passes there
        self.assertEqual(self.lines(linux_doctor.check_windows_projects), [self.WINDOWS_PROJECTS])
        drive_c.chmod(0o755)
        self.assertEqual(self.lines(linux_doctor.check_windows_projects), [])
        self.assertIn(linux_doctor.check_windows_projects, linux_doctor.HINTS)

    def test_project_path_hint_on_a_windows_drive(self):
        mac = "请选自己拥有且其他用户不可写的项目目录，不能用链接、主目录或磁盘根目录。"
        for system, want in (("darwin", mac), ("linux", mac + "Windows 盘（/mnt/盘符）上的目录过不了检查，请放到 Linux 文件系统。")):
            with (
                mock.patch.object(selfhost, "SYSTEM", system),
                mock.patch.object(pocket, "api", side_effect=ValueError("projectPath")),
                self.assertRaises(ValueError) as raised,
            ):
                pocket.project_menu(["add", "/mnt/c/Users/example/code"])
            self.assertEqual(str(raised.exception), want)
            self.assertLessEqual(len(want), 200)
        # list and remove carry no root, and the hint table is built for every API error.
        with (
            mock.patch.object(selfhost, "SYSTEM", "linux"),
            mock.patch.object(pocket, "api", side_effect=ValueError("projects")),
            self.assertRaises(ValueError) as raised,
        ):
            pocket.project_menu(["list"])
        self.assertEqual(str(raised.exception), "项目清单不可读取，请核对文件和权限。")


class E2EReport(unittest.TestCase):
    def test_exit_report_decodes_what_a_held_pipe_left(self):  # pins round T13fix-N1
        # On a communicate() timeout, TimeoutExpired carries the raw bytes even with text=True.
        if str(APP / "tests") not in sys.path:
            sys.path.insert(0, str(APP / "tests"))
        linux_e2e = importlib.import_module("linux_e2e")

        class Held:  # serve has exited, and a process it started still holds its pipes
            returncode = 1

            def communicate(self, timeout):
                cut = "已".encode()[:2]  # the read can stop inside a character
                raise subprocess.TimeoutExpired(
                    ["serve"], timeout, output=b"OMP Pocket live ready.\n", stderr="已结束上次遗留的连接器进程。\n".encode() + cut
                )

        report = linux_e2e.LinuxE2E("test_serve_replaces_itself_and_ends_a_leftover_connector").exit_report(Held())
        self.assertEqual(
            report, "\nexit code: 1\nstdout:\nOMP Pocket live ready.\n\nstderr:\n已结束上次遗留的连接器进程。\n\ufffd"
        )


class PrivateStandIn(unittest.TestCase):  # M18a-TMP
    """The optional search provider's offline stand-in, run with check as in src/knowledge.ts: HOME is its
    only variable, so it cannot read TMPDIR. tests/scratch.mjs puts the throwaway home wherever TMPDIR points on Linux."""

    def answer(self, home, token="offline-test-grant"):
        (home / ".config/omp-pocket").mkdir(parents=True)
        (home / ".config/omp-pocket/search.token").write_text(token)
        r = subprocess.run(
            [sys.executable, "-I", "-B", str(APP / "tests/mock-search.py"), "check"],
            env={"HOME": str(home)}, capture_output=True, text=True, timeout=30,
        )
        return r.returncode, r.stdout

    def test_a_scratch_home_outside_tmp_is_allowed_on_linux_only(self):
        tag = "opk-" + os.urandom(4).hex()
        self.addCleanup(shutil.rmtree, Path(SCRATCH, tag), True)
        self.assertEqual(self.answer(Path(SCRATCH, tag, "user")), (0, "allowed\n"))  # control: the home the tests use
        elsewhere = scratch_dir(self) / "elsewhere"  # as with TMPDIR=/var/tmp: not /tmp itself
        self.assertEqual(self.answer(elsewhere / tag / "user"), (1, "") if sys.platform == "darwin" else (0, "allowed\n"))
        self.assertEqual(self.answer(elsewhere / "token" / tag / "user", token="wrong"), (1, ""))
        for home in (elsewhere / tag / "home", elsewhere / ("my-" + tag) / "user", elsewhere / "opk-a_b" / "user"):
            self.assertEqual(self.answer(home), (1, ""), home)


ENTRY_DOCS = {
    "README.md": "从[安装指南](docs/INSTALL.md)开始。",
    "docs/INSTALL.md": "brew install python tmux cloudflared qrencode",
    "docs/RESTORE.md": "以下命令都在 Mac 的「终端」里执行。",
    "docs/USAGE.md": "隔离工作区有 `ls`、`read`、`write`、`edit`、`grep`、`bash` 六个工具。",
    "docs/QA.md": "浏览器二进制由 Playwright 提供。",
}
ENTRY_LINES = {
    "README.md": "**用 Ubuntu 或 WSL2**　在同一个 Ubuntu 里运行 OMP 和 Pocket。手机会显示 Linux 或 WSL2。Windows 原生会话需要单独管理。",
    "docs/RESTORE.md": "Ubuntu 或 WSL2 上的开机自启、更新、停用和备份，见 [Linux 与 WSL 说明](LINUX.md)。",
    "docs/USAGE.md": "Ubuntu 和 WSL2 的独立工作区只提供五个文件工具，不含 `bash`。长任务期间请保持电脑唤醒。照片转换需要 ImageMagick。登记项目用 `./omp-pocket project add`。详见 [Linux 与 WSL 说明](LINUX.md#和-mac-版的差别)。",
    "docs/QA.md": "上面的 `bun run setup:test` 也会跑 `tests/linux_cli.py`，Linux 命令行逻辑在 Mac 上照样核对。Linux 与 WSL 的测试清单、虚拟机里的 systemd 检查和 WSL 实机验收，见 [Linux 与 WSL 说明](LINUX.md#复验)。Linux 通过不等于 Mac 通过。",
}
LINK = re.compile(r"\]\(([^)\s]+)\)")
LINUX_FACTS = {
    "支持范围": ["22.04", "24.04", "26.04", "x86_64", "arm64", "omp-windows-x64.exe", "同一个发行版"],
    "和 Mac 版的差别": ["ImageMagick", "ls、read、write、edit、grep", "/mac", "此操作不可用。", "./omp-pocket project add", "没有系统沙箱"],
    "开始前": [
        "不要把 Mac 上的 ~/.config/omp-pocket 拷过来",
        "同一个 Tunnel 令牌",
        "systemd=true",
        "wsl --shutdown",
        "不能用 root",
        "[user]",
        "default=",
        "请使用普通 Linux 用户，不要加 sudo。",
        "umask",
        "~/.profile",
        "umask 022",
        "chmod -R go-w ~/.omp/agent/sessions",
    ],
    "下载并校验": ["Assets", "/mnt/c/Users/", "sudo apt install unzip", "unzip -tq", "ls README.md package.json omp-pocket", "不要放在 `/mnt/c`"],
    "安装依赖": [
        "sudo apt install python3 tmux lsof unzip curl openssl qrencode",
        "sudo apt install imagemagick`",
        "sudo apt install imagemagick libheif-plugin-libde265",
        "https://pkg.cloudflare.com/cloudflared any main",
        "2025.4.0",
        "https://bun.com/install",
    ],
    "安装 OMP 并登录": [
        "--binary --ref v19.6.1",
        "omp login",
        "_API_KEY",
        "OMP_PROFILE",
        "PI_CODING_AGENT_DIR",
        "PI_CONFIG_DIR",
        "XDG_DATA_HOME",
        "./omp-pocket doctor",
    ],
    "配置 Cloudflare 并启动": ["cloudflared service install", "sudo cloudflared service uninstall", "/home/<用户>/", "unix:/home/example/"],
    "开机自启": [
        "./omp-pocket autostart on",
        "autostart status",
        "autostart off",
        "loginctl enable-linger",
        "sudo loginctl enable-linger $USER",
        "journalctl --user -u omp-pocket",
        "systemctl --user stop omp-pocket",
        "systemctl --user restart omp-pocket",
        "~/.config/environment.d/",
        "systemctl --user daemon-reload",
    ],
    "让 WSL 常开": [
        "[开始前](#开始前)",
        "Keep WSL running",
        "3.0.1",
        "instanceIdleTimeout=-1",
        "2.5.7",
        "wsl --update",
        "C:\\Program Files\\WSL\\wslg.exe",
        "-d <发行版名> --exec /bin/true",
        "10 分钟",
        "powercfg /change standby-timeout-ac 0",
        "powercfg /change hibernate-timeout-ac 0",
        "注销",
        "ARSO",
        "#9231",
    ],
    "只接入一个窗口": ["仅主动分享", "/attach", "/mac", "ws://127.0.0.1:", "重新检查", "./omp-pocket status", "SHARING.md"],
    "日常使用": [
        "这台电脑缺少图片转换工具，照片不能发给模型。请在电脑上运行 ./omp-pocket doctor 查看安装命令，或去掉照片后再发。",
        "图片无法读取，请改用 JPEG 或 PNG。",
        "16000 像素",
        "全景",
        "先裁小再发",
        "这台电脑上的隔离工作区只能读写文件，不能运行命令。需要运行命令时，请用 /mac 打开原生 OMP 会话。",
        "五个文件工具",
        "防止空闲睡眠",
        "./omp-pocket project list",
        "./omp-pocket project remove",
        "chmod go-w <目录>",
        "chmod -R go-w ~/.omp/agent/sessions",
        "没有系统沙箱",
    ],
    "更新与回退": ["./omp-pocket stop", "./omp-pocket start", "./omp-pocket autostart on"],
    "彻底停用": ["./omp-pocket autostart off", "loginctl disable-linger", "任务计划程序", ".wslconfig"],
    "数据位置与备份": ["~/.config/omp-pocket/", "~/.local/share/omp-pocket/", "wsl --export", "wsl --unregister"],
    "安全与暴露面": ["powershell.exe", "/mnt/c", "[interop]", "[automount]", "17864", "12 个连接位", "metrics", "UNIX 套接字"],
    "复验": [
        "Linux 通过不等于 Mac 通过",
        "arm64",
        "x64",
        "menu:test",
        "bun run setup:test",
        "tests/linux_cli.py",
        "bun run linux:cli",
        "tests/linux/vm.sh",
        "opk-2204",
        "SKIP",
        "!echo test",
        "python3 -I tests/linux/verify.py run",
        "python3 -I tests/linux/verify.py merge --out",
        "detached",
        "tests/linux/checks.py",
        "Apple 芯片",
        "Git 检出",
        "ZIP",
    ],
    "排查": [
        "./omp-pocket doctor",
        "wsl --version",
        "journalctl --user -u omp-pocket",
        "`date`",
        "sudo cloudflared service uninstall",
        "已启用私人检索，手机 `/health` 里没有它的入口",
        "chmod go-w ~/.omp/agent/mcp.json",
    ],
}
# Files the port adds outside tests/; tests/ is scanned whole (977aa59's tests/ has no such name).
PORT_FILES = ("src/platform.ts", "scripts/linux_service.py", "scripts/linux_doctor.py", "docs/LINUX.md", "docs/LINUX.en.md")


def slug(heading):
    text = heading.strip().lower()
    return "".join(c for c in text if c in " -_" or unicodedata.category(c)[0] in "LMN").replace(" ", "-")


def headings(md):
    found, fenced = [], False
    for line in md.read_text(encoding="utf-8").splitlines():
        if line.startswith("```"):
            fenced = not fenced
        elif not fenced and (m := re.match(r"(#{1,6}) (.+)", line)):
            found.append((len(m.group(1)), m.group(2).strip()))
    return found


def broken(doc, target):
    """None when a relative Markdown link resolves to an existing file and, for .md, an existing heading."""
    path, _, frag = target.partition("#")
    dest = (doc.parent / unquote(path)).resolve() if path else doc
    if not dest.exists():
        return "missing file"
    if frag and dest.suffix == ".md" and unquote(frag) not in {slug(h) for _, h in headings(dest)}:
        return "missing heading"
    return None


class LinuxDocs(unittest.TestCase):
    def ignored(self, path):
        """git's own verdict on .gitignore, in a scratch repository: works without the checkout's .git (VM sync)."""
        git = shutil.which("git")
        self.assertIsNotNone(git, "git is needed to read .gitignore the way git does")
        with tempfile.TemporaryDirectory(dir=SCRATCH, prefix="opk-ignore-") as tmp:
            shutil.copyfile(APP / ".gitignore", Path(tmp) / ".gitignore")
            env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": tmp, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
            base = [git, "-c", "core.fsmonitor=false", "-c", "core.excludesFile=" + os.devnull]
            subprocess.run(base + ["init", "-q", tmp], env=env, check=True, capture_output=True)
            r = subprocess.run(base + ["-C", tmp, "check-ignore", "--no-index", "-q", path], env=env, capture_output=True)
        self.assertIn(r.returncode, (0, 1), r.stderr)
        return r.returncode == 0

    def test_every_file_is_checked_out_with_lf(self):  # TESTS-3: a CRLF launcher (Windows clone) breaks ./omp-pocket in WSL
        line = "* text=auto eol=lf"
        self.assertIn(line, (APP / ".gitattributes").read_text(encoding="utf-8").splitlines())
        git = shutil.which("git")
        self.assertIsNotNone(git, "git is needed to read .gitattributes the way git does")
        with tempfile.TemporaryDirectory(dir=SCRATCH, prefix="opk-attr-") as tmp:  # git's own verdict, as ignored() does
            shutil.copyfile(APP / ".gitattributes", Path(tmp) / ".gitattributes")
            env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": tmp, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
            base = [git, "-c", "core.fsmonitor=false", "-c", "core.autocrlf=true"]
            subprocess.run(base + ["init", "-q", tmp], env=env, check=True, capture_output=True)
            r = subprocess.run(base + ["-C", tmp, "check-attr", "eol", "--", "omp-pocket"], env=env, capture_output=True, text=True)
        self.assertEqual((r.returncode, r.stdout), (0, "omp-pocket: eol: lf\n"), r.stderr)

    def test_linux_doc_is_not_ignored(self):
        self.assertTrue(self.ignored("docs/HANDOVER.md"))  # control: /docs/* still hides unlisted documents
        self.assertFalse(self.ignored("docs/LINUX.md"), "docs/LINUX.md is ignored; add !/docs/LINUX.md to .gitignore")

    def test_entry_docs_carry_one_linux_line_and_keep_mac_text(self):
        linux = (APP / "docs/LINUX.md").resolve()
        for rel, line in ENTRY_LINES.items():
            doc = APP / rel
            text = doc.read_text(encoding="utf-8")
            self.assertEqual(text.splitlines().count(line), 1, rel)
            links = [t for t in LINK.findall(text) if (doc.parent / unquote(t.partition("#")[0])).resolve() == linux]
            self.assertEqual(len(links), 2 if rel == "README.md" else 1, rel)
            self.assertEqual(len(links), len(set(links)), rel)
            self.assertIn(ENTRY_DOCS[rel], text, rel)

    def released(self):
        """The newest version that can be downloaded: the first entry of the release notes without the mark for unreleased."""
        notes = (APP / "docs/RELEASE.md").read_text(encoding="utf-8")
        entries = re.findall(r"^## (\d+\.\d+\.\d+)(.*)$", notes, re.M)
        return next(version for version, rest in entries if "未发布" not in rest and "Unreleased" not in rest)

    def test_linux_instructions_in_both_languages(self):
        version = self.released()
        for suffix in ("", ".en"):
            guide = APP / ("docs/LINUX" + suffix + ".md")
            text = guide.read_text(encoding="utf-8")
            self.assertFalse(self.ignored(str(guide.relative_to(APP))))
            archive = f"OMP-Pocket-{version}.zip"
            download = f"/releases/download/v{version}/"
            self.assertNotIn("linux/port-1.5.1", text)
            for key in (download + archive, download + "SHA256SUMS", "sha256sum -c SHA256SUMS",
                        "unzip -tq " + archive, "unzip -nq " + archive, "test ! -e omp-pocket", "systemd", "OMP_POCKET_LANG", "22.04", "24.04", "26.04", "umask 022",
                        "autostart on", "autostart off", "loginctl", "ImageMagick", "libheif-plugin-libde265",
                        "instanceIdleTimeout=-1", "cloudflared service install", "--binary --ref v19.6.1",
                        "./omp-pocket start", "./omp-pocket setup", "./omp-pocket pair", "./omp-pocket doctor"):
                self.assertIn(key, text, guide)
            for doc in (guide, APP / ("README" + suffix + ".md"), APP / ("docs/INSTALL" + suffix + ".md")):
                content = doc.read_text(encoding="utf-8")
                for asset in (archive, "SHA256SUMS"):
                    self.assertIn(download + asset, content, doc)
                self.assertEqual(set(re.findall(r"Pocket/releases/(?:download|tag)/v([0-9.]+)", content)), {version}, doc)
                self.assertNotIn("linux/port-1.5.1", content)
                targets = [t for t in LINK.findall(content) if not re.match(r"[a-z]+:", t)]
                if doc != guide:
                    self.assertIn(guide, [(doc.parent / unquote(t.partition("#")[0])).resolve() for t in targets])
                else:
                    self.assertEqual([(t, broken(doc, t)) for t in targets if broken(doc, t)], [])

    def test_links_into_and_out_of_linux_md_resolve(self):
        linux = (APP / "docs/LINUX.md").resolve()
        for rel in (*ENTRY_LINES, "docs/RELEASE.md"):
            doc = APP / rel
            for t in LINK.findall(doc.read_text(encoding="utf-8")):
                if not re.match(r"[a-z]+:", t) and (doc.parent / unquote(t.partition("#")[0])).resolve() == linux:
                    self.assertIsNone(broken(doc, t), (rel, t))
        doc = APP / "docs/LINUX.md"
        targets = [t for t in LINK.findall(doc.read_text(encoding="utf-8")) if not re.match(r"[a-z]+:", t)]
        self.assertTrue(targets)
        self.assertEqual([(t, broken(doc, t)) for t in targets if broken(doc, t)], [])

    def test_qa_regression_reaches_linux_cli_once(self):
        text = (APP / "docs/QA.md").read_text(encoding="utf-8")
        block = re.search(r"^## 运行测试\n.*?^```sh\n(.*?)^```", text, re.M | re.S).group(1).splitlines()
        scripts = json.loads((APP / "package.json").read_text(encoding="utf-8"))["scripts"]
        self.assertEqual(block.count("bun run setup:test"), 1)
        self.assertEqual(scripts["setup:test"].split(" && ").count("python3 -I tests/linux_cli.py"), 1)
        self.assertEqual(scripts["linux:cli"], "python3 -I tests/linux_cli.py")
        self.assertNotIn("bun run linux:cli", block)  # setup:test already runs it; listing it would run the file twice

    def test_linux_md_sections_carry_required_facts(self):
        text = (APP / "docs/LINUX.md").read_text(encoding="utf-8")
        parts = re.split(r"^## (.+)$", text, flags=re.M)
        sections = dict(zip(parts[1::2], parts[2::2]))
        self.assertEqual(list(sections), list(LINUX_FACTS))
        for heading, facts in LINUX_FACTS.items():
            for fact in facts:
                self.assertIn(fact, sections[heading], (heading, fact))

    def test_core_list_names_every_command_of_the_linux_suite(self):  # PP-21 (the 核心清单 line and the runner)
        text = (APP / "docs/LINUX.md").read_text(encoding="utf-8")
        (line,) = [l for l in text.splitlines() if l.startswith("- 核心清单：")]
        names = re.findall(r"`([a-z][a-z0-9:]*)`", line)  # digits and colons: e2e, linux:e2e, terminal:chrome
        self.assertEqual(len(names), len(set(names)), names)
        self.assertIn("`lab` 冒烟", line)
        for vm in verify.VMS:
            steps = verify.suite("linux", vm, verify.FULL[vm], APP, "a" * 40)
            runs = {s.label.removeprefix("bun run ") for s in steps if s.label.startswith("bun run ")}
            self.assertIn("python3 -I tests/linux/checks.py lab-smoke", [s.label for s in steps])
            self.assertEqual(sorted(set(names) - {"lab"} - runs), [], "the line names commands the suite does not run")
            self.assertEqual(sorted(runs - set(names)), [], "the suite runs commands the line does not name")
        for vm, config, name in verify.matrix():  # 「没有 ImageMagick、有 ImageMagick 各跑一遍」: every configuration
            runs = {s.label.removeprefix("bun run ") for s in verify.suite(name, vm, config, APP, "a" * 40)}
            self.assertLessEqual(set(names) - {"lab"}, runs, (vm, config))

    def test_no_operator_details_in_port_files(self):
        # Keep real names outside the distribution, including its test suite.
        # Use the same checks as the release gate plus an injected sample deny list.
        spec = importlib.util.spec_from_file_location("source_check", APP / "scripts/check-public.py")
        scan = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(scan)
        marker = "sample-" + "operator-identifier"
        files = [p for p in (APP / "tests").rglob("*") if p.is_file() and "__pycache__" not in p.parts]
        files += [APP / rel for rel in PORT_FILES]
        failures = [
            (str(p.relative_to(APP)), warning) for p in files
            for warning in scan.issues(str(p.relative_to(APP)), p.read_bytes(), (marker,))
        ]
        self.assertEqual(failures, [])
        for name in PORT_FILES:
            self.assertIn("operator deny list", list(scan.issues(name, marker.upper().encode(), (marker,))))


class VerifyRunner(unittest.TestCase):
    QA_130 = ("bun install --frozen-lockfile --ignore-scripts",) + tuple(
        "bun run " + s
        for s in (
            "format:check check setup:test menu:test project:test mac:questions mobile:work mobile:continuity "
            "inbox:demo inbox:test workspace:pages native:mobile experience quick:test preview:test workflows "
            "duo:cover delivery:test terminal:test share:test upgrade:test mac:picker mac:catalog mac:idle "
            "mac:approval mac:browser e2e demo screens duo:webkit duo:chrome duo:pwa duo:appearance duo:focus "
            "duo:controls catalog:payload duo:corners duo:rotation duo:return duo:portrait duo:keys duo:gestures "
            "duo:identity duo:reopen terminal:webkit terminal:chrome browser browser:webkit"
        ).split()
    )
    BASE = "a" * 40

    def test_qa_commands_cover_the_130_list(self):
        cmds = verify.qa_commands((APP / "docs/QA.md").read_text())
        self.assertEqual(len(self.QA_130), 49)
        self.assertEqual(cmds[0], "bun install --frozen-lockfile --ignore-scripts")
        self.assertIn("bun run menu:test", cmds)
        self.assertEqual(len(cmds), len(set(cmds)))
        self.assertTrue(all(c.startswith("bun ") for c in cmds), cmds)
        self.assertLessEqual(set(self.QA_130), set(cmds))  # 对方删掉任何一条 1.3.0 的测试，这里会红

    def test_qa_commands_refuse_missing_block(self):
        for text in (
            "# QA\n",
            "## 运行测试\n\n没有代码块\n## 下一节\n```sh\nbun run x\n```\n",
            "## 运行测试\n```sh\n\n```\n",
        ):
            with self.assertRaises(ValueError):
                verify.qa_commands(text)

    def test_check_files(self):
        pkg = json.dumps({"scripts": {"check": "tsc --noEmit && bun test tests/a.test.ts tests/b.test.ts"}})
        self.assertEqual(verify.check_files(pkg), 2)
        twice = json.dumps({"scripts": {"check": "bun test tests/a.test.ts tests/a.test.ts"}})
        with self.assertRaisesRegex(ValueError, "重复"):
            verify.check_files(twice)
        real = (APP / "package.json").read_text()
        self.assertEqual(json.loads(real)["scripts"]["check"].split().count("tests/linux.test.ts"), 1)
        self.assertGreaterEqual(verify.check_files(real), 7)

    def test_every_npm_script_and_qa_command_has_a_place(self):
        scripts = json.loads((APP / "package.json").read_text())["scripts"]
        mac = {s.label for s in verify.suite("mac", "mac", None, APP, self.BASE)}
        for name in scripts:  # 新加的 npm 脚本要么进 Mac 套件，要么在 NOT_RUN 里写明理由
            self.assertTrue(("bun run " + name in mac) != (name in verify.NOT_RUN), name)
        linux = {s.label for s in verify.suite("linux", "opk-2404", "im-heic", APP, self.BASE)}
        for name in ("linux:e2e", "linux:real"):  # Mac 上不跑的，Linux 套件一定要跑
            self.assertIn("bun run " + name, linux)
        qa = verify.qa_commands((APP / "docs/QA.md").read_text())
        self.assertEqual(set(qa), set(verify.LINUX_SUITE) | set(verify.LINUX_NOT_RUN))
        self.assertFalse(set(verify.LINUX_SUITE) & set(verify.LINUX_NOT_RUN))

    def test_scripts_qa_only_describes_run_in_both_suites(self):  # 任务 18：main 1.4.2 的 privacy:test
        scripts = json.loads((APP / "package.json").read_text())["scripts"]
        qa_text = (APP / "docs/QA.md").read_text()
        qa = verify.qa_commands(qa_text)
        self.assertEqual(verify.QA_DESCRIBED, ("bun run privacy:test",))
        mac = [s.label for s in verify.suite("mac", "mac", None, APP, self.BASE)]
        linux = verify.suite("linux", "opk-2404", "im-heic", APP, self.BASE)
        need = {s.label: s.needs for s in linux}
        for label in verify.QA_DESCRIBED:
            self.assertIn(label.removeprefix("bun run "), scripts)
            self.assertIn("`" + label + "`", qa_text)  # QA.md 写了它要验什么
            self.assertNotIn(label, qa)  # 进了命令清单就不再单列，否则会跑两遍
            self.assertNotIn(label.removeprefix("bun run "), verify.NOT_RUN)
            self.assertEqual(mac.count(label), 1)
            self.assertEqual(mac.index(label), len(qa))  # 紧跟在 QA 命令之后
            self.assertEqual(need[label], verify.BROWSER_GATES)

    def test_classify(self):
        s = verify.Step("bun run x", ("bun", "run", "x"))
        self.assertEqual(verify.classify(0, "PASS a\n", s), ("通过", ""))
        self.assertEqual(verify.classify(1, "boom\n", s), ("失败", "退出码 1；末行：boom"))
        self.assertEqual(verify.classify(None, "", s), ("失败", "超时 3600 秒"))
        e = verify.Step("bun run check", ("bun", "run", "check"), expects=(r"^\s*0 fail$",))
        self.assertEqual(verify.classify(0, "\x1b[32m 0 fail\x1b[0m\n", e), ("通过", ""))
        self.assertEqual(verify.classify(0, " 1 fail\n", e), ("失败", "缺少输出：^\\s*0 fail$"))
        f = verify.Step("x", ("x",), forbids=(r"^FAIL ",))
        self.assertEqual(verify.classify(0, "ok    tmux\nFAIL  lsof  missing\n", f), ("失败", "不该出现：FAIL  lsof  missing"))

    def test_skips_must_be_listed_and_counted(self):
        def step(platform, label):
            return verify.Step(label, tuple(label.split()), allow=verify.allowed(platform, label))

        sandbox = "SKIP 沙箱证明（非 macOS）"
        image = "SKIP native image block：没有图片转换工具（ImageMagick）"
        proc = "SKIP real /proc reads: this host is not Linux"
        vm_e2e = step("opk-2404/im-heic", "bun run e2e")
        self.assertEqual(verify.classify(0, sandbox + '\n{"checks": 12}\n', vm_e2e), ("跳过", "预期跳过：" + sandbox))
        self.assertEqual(verify.classify(0, sandbox + "\n", step("mac", "bun run e2e")), ("失败", "白名单外的跳过：" + sandbox))
        check = step("mac", "bun run check")
        self.assertEqual(verify.classify(0, " 104 pass\n 0 fail\n", check), ("通过", ""))
        self.assertEqual(verify.classify(0, proc + "\n 104 pass\n 1 skip\n 0 fail\n", check), ("失败", "白名单外的跳过：" + proc))
        self.assertEqual(verify.classify(0, " 104 pass\n 1 skip\n 0 fail\n", check),  # skipIf 跳过却没打印原因
                         ("失败", "跳过数 1 与 SKIP 行对不上（白名单算出 0）"))
        setup = step("mac", "bun run setup:test")
        two = "Ran 3 tests in 1.0s\n\nOK\nRan 80 tests in 9.0s\n\nOK\n"  # setup.py 与 linux_cli.py 各一段
        self.assertEqual(verify.classify(0, two, setup), ("通过", ""))
        self.assertEqual(verify.classify(0, two.replace("OK\nRan 80", "OK (skipped=1)\nRan 80"), setup)[0], "失败")
        e2e = step("opk-2404/im-heic", "bun run linux:e2e")
        self.assertEqual(verify.classify(0, "Ran 2 tests in 3.0s\n\nOK\n", e2e), ("通过", ""))
        self.assertEqual(verify.classify(0, "SKIP 这台 Linux 不是由 systemd 启动的\nRan 2 tests in 1.0s\n\nOK (skipped=1)\n",
                                         e2e)[0], "失败")
        noim, im = step("opk-2404/noim", "bun run terminal:test"), step("opk-2404/im", "bun run terminal:test")
        self.assertEqual(verify.classify(0, image + "\n", noim), ("跳过", "预期跳过：" + image))
        self.assertEqual(verify.classify(0, image + "\n", im), ("失败", "白名单外的跳过：" + image))  # 装了转换器还跳过
        self.assertEqual(verify.classify(0, image + "\n", step("opk-2404/noim", "bun run share:test"))[0], "失败")  # 命令不对
        self.assertEqual(verify.classify(0, image + "\n 3 pass\n 1 skip\n", noim)[0], "失败")  # 多出一条框架的跳过

    def test_expected_skips_are_pinned(self):
        table = {}
        for e in verify.EXPECTED_SKIPS:
            table.setdefault(e.where, []).append((e.commands, e.tests, e.proof))
        self.assertEqual(set(table), {"linux", "noim", "any"})  # 没有只属于 Mac 的跳过行
        self.assertEqual(table["linux"], [(("bun run e2e",), 0, "mac")])
        self.assertEqual(
            sorted(table["noim"]),
            [
                (("bun run mac:idle",), 0, "im"),
                (("bun run terminal:chrome", "bun run terminal:webkit"), 0, "im"),
                (("bun run terminal:test",), 0, "im"),
            ],
        )
        self.assertEqual(table["any"], [(("bun tests/linux/bang-probe.ts",), 0, "wsl")])

    def test_expected_skip_lines_come_from_their_sources(self):
        for e in verify.EXPECTED_SKIPS:
            if e.source == "tests/linux/bang-probe.ts":  # 17.3 才建这个文件，这一行由 17.3 的 test_bang_probe_prints_its_listed_skip_line 核对
                continue
            self.assertIn(e.line, (APP / e.source).read_text(), e.source)
        for label, line in {**verify.NOIM_PASS, **verify.IM_PASS}.items():
            source = {"bun run terminal:test": "tests/terminal.ts", "bun run mac:idle": "tests/mac-idle.ts"}.get(
                label, "tests/terminal-browser.mjs")
            self.assertIn(line.removeprefix("PASS "), (APP / source).read_text(), label)

    def test_exit_code_allows_only_listed_skips(self):
        step = verify.Step("bun run e2e", ("bun",), allow=verify.allowed("opk-2204/im", "bun run e2e"))
        listed = verify.classify(0, "SKIP 沙箱证明（非 macOS）\n", step)
        unlisted = verify.classify(0, "SKIP 别的原因\n", step)
        self.assertEqual(listed[0], "跳过")
        self.assertEqual(verify.exit_code([("通过", ""), listed]), 0)
        self.assertEqual(verify.exit_code([("通过", ""), listed, unlisted]), 1)
        self.assertEqual(verify.exit_code([("通过", ""), ("没跑", "前置步骤失败：x")]), 1)

    def test_tsv_row(self):
        self.assertEqual(
            verify.tsv_row("bun run e2e", "opk-2204/im", "a" * 40, "跳过", "SKIP 沙箱证明\t（非 macOS）\n第二行"),
            "bun run e2e\topk-2204/im\t" + "a" * 40 + "\t跳过\tSKIP 沙箱证明 （非 macOS） 第二行",
        )

    def test_run_steps_gate_and_always(self):
        calls = []

        def execute(step):
            calls.append(step.label)
            return (1, "no\n", 0.1) if step.label == "gate" else (0, "ok\n", 0.1)

        steps = [
            verify.Step("gate", ("g",), gate=True),
            verify.Step("normal", ("n",)),
            verify.Step("always", ("a",), always=True),
        ]
        out = scratch_dir(self)
        rows = verify.run_steps(steps, "opk-2404/im-heic", "a" * 40, out, execute)
        self.assertEqual(calls, ["gate", "always"])
        self.assertEqual([r[0] for r in rows], ["失败", "没跑", "通过"])
        self.assertEqual(rows[1][1], "前置步骤失败：gate")
        tsv = (out / "runs" / "opk-2404_im-heic.tsv").read_text().splitlines()
        self.assertEqual(tsv[0], "命令\t平台\tsha\t结果\t说明")
        self.assertTrue(tsv[2].startswith("normal\topk-2404/im-heic\t" + "a" * 40 + "\t没跑\t"))

    def test_run_steps_folds_egress_after_the_guard(self):
        steps = [
            verify.Step("a", ("a",)),
            verify.Step(verify.EGRESS_ON, ("on",), gate=True, egress_state=True),
            verify.Step("b", ("b",)),
            verify.Step("c", ("c",)),
        ]
        counts = iter([(0, 3, ""), (2, 1, "1.1.1.1:443")])
        out = scratch_dir(self)
        rows = verify.run_steps(
            steps, "opk-2204/im", "d" * 40, out, lambda s: (0, "ok\n", 0.1), egress=lambda: next(counts)
        )
        self.assertEqual([r[0] for r in rows], ["通过", "通过", "通过", "失败"])
        self.assertIn("DNS 查询 3 次", rows[2][1])
        self.assertEqual(rows[3][1], "用时 0s；尝试联网 2 次：1.1.1.1:443；DNS 查询 1 次")
        # LAB-6：出网计数的说明接在这一步自己的说明后面，不顶掉它；放过的行仍是「放过：…」，结果为失败
        steps = [
            verify.Step(verify.EGRESS_ON, ("on",), gate=True, egress_state=True),
            verify.Step("warn", ("w",), keep=(r"^WARN ",)),
            verify.Step("boom", ("b",)),
            verify.Step("lost", ("l",)),
        ]
        counts = iter([(1, 0, "DST=1.1.1.1"), (1, 2, "DST=8.8.8.8")])

        def egress():
            for count in counts:
                return count
            raise RuntimeError("no chain")

        said = {"warn": (0, "WARN x\n", 0.1), "boom": (1, "boom\n", 0.1)}
        rows = verify.run_steps(steps, "opk-2204/im", "d" * 40, scratch_dir(self),
                                lambda s: said.get(s.label, (0, "ok\n", 0.1)), egress=egress)
        self.assertEqual(rows[1:], [
            ("失败", "用时 0s；放过：WARN x；尝试联网 1 次：DST=1.1.1.1"),
            ("失败", "退出码 1；末行：boom；尝试联网 1 次：DST=8.8.8.8；DNS 查询 2 次"),
            ("失败", "用时 0s；出网计数失败：no chain"),
        ])

    def test_runner_really_fails_failing_commands(self):  # 阳性对照：真起进程
        out = scratch_dir(self)
        steps = [verify.Step("false", ("false",)), verify.Step("throw", ("bun", "-e", "throw new Error('x')"))]
        rows = verify.run_steps(steps, "mac", "b" * 40, out, verify.local_executor(APP, out / "logs" / "mac"))
        self.assertEqual([r[0] for r in rows], ["失败", "失败"])
        self.assertTrue((out / "logs" / "mac").is_dir())

    def test_executor_reads_stdout_and_stderr_apart(self):  # 混在一个管道里，stderr 的进度字符会插进 SKIP 行
        code = (
            "import sys\n"
            "sys.stdout.write('SKIP T.test_b: '); sys.stdout.flush()\n"
            "sys.stderr.write('s'); sys.stderr.flush()\n"
            "print('demo')\n"
        )
        out = scratch_dir(self)
        execute = verify.local_executor(APP, out / "logs")
        code_, text, _ = execute(verify.Step("py", (sys.executable, "-I", "-c", code)))
        self.assertEqual(code_, 0)
        self.assertIn("SKIP T.test_b: demo", text.splitlines())

    def git_repo(self):
        repo = scratch_dir(self) / "仓库 a"
        repo.mkdir()

        def git(*a):
            return subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, text=True).stdout.strip()

        git("init", "-q", "-b", "main")
        (repo / "docs/glass").mkdir(parents=True)
        (repo / "docs/glass/a.png").write_bytes(b"\x89PNG1")
        (repo / "OMP-Pocket.html").write_text("<html>")
        git("add", "docs/glass/a.png", "OMP-Pocket.html")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "a")
        return repo, git

    def test_check_frozen(self):
        repo, git = self.git_repo()
        with self.assertRaisesRegex(ValueError, "detached"):
            verify.check_frozen(repo)
        sha = git("rev-parse", "HEAD")
        # PP-7: an identity, as for commit. Without one, git builds a reflog address from the host name and asks the
        # resolver for the machine's own name (the two DNS questions of setup:test and linux:cli under the guard).
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "checkout", "-q", "--detach", sha)
        self.assertEqual(verify.check_frozen(repo), sha)
        (repo / "b").write_text("x")
        with self.assertRaisesRegex(ValueError, "不干净"):
            verify.check_frozen(repo)

    def test_clean_restores_screenshots_only(self):
        repo, git = self.git_repo()
        out = scratch_dir(self)
        (repo / "docs/glass/a.png").write_bytes(b"\x89PNG2")
        with contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(verify.clean(repo, out), 0)
        self.assertEqual(said.getvalue(), "PASS 检出干净：还原了 1 张截图\n")
        self.assertEqual((repo / "docs/glass/a.png").read_bytes(), b"\x89PNG1")
        self.assertEqual((out / "mac-glass/docs/glass/a.png").read_bytes(), b"\x89PNG2")
        (repo / "OMP-Pocket.html").write_text("<html>stale")
        with contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(verify.clean(repo, out), 1)
        self.assertEqual(said.getvalue(), "FAIL 检出不干净：OMP-Pocket.html\n")
        self.assertEqual((repo / "OMP-Pocket.html").read_text(), "<html>stale")  # 不还原，留作证据

    def test_mac_suite_runs_every_qa_command_and_locks_mac_files(self):
        steps = verify.suite("mac", "mac", None, APP, self.BASE)
        labels = [s.label for s in steps]
        qa = verify.qa_commands((APP / "docs/QA.md").read_text())
        self.assertEqual(labels[: len(qa)], qa)
        self.assertEqual(
            labels[len(qa):],
            [
                "bun run privacy:test",
                "bun test tests/mac-sips.test.ts",
                "bash tests/linux/vm_test.sh",
                "python3 -I tests/linux/checks.py demo-fresh",
                "python3 -I tests/linux/checks.py lab-smoke",
                "bun tests/linux/bang-probe.ts",
                "git diff --exit-code " + self.BASE + " HEAD -- macos *.command scripts/isolation.ts tests/menu-client.swift",
                "python3 -I tests/linux/verify.py clean",
            ],
        )
        self.assertTrue(steps[0].gate)
        self.assertTrue(steps[-1].always)
        by = {s.label: s for s in steps}
        self.assertIn(r"^\s*0 fail$", by["bun run check"].expects)
        self.assertIn(r"Ran \d+ tests? across %d files?" % verify.check_files((APP / "package.json").read_text()),
                      by["bun run check"].expects)
        self.assertIn(r'"checks":\s*[1-9]', by["bun run e2e"].expects)
        for label in labels[:-1]:  # Mac 上没有任何白名单跳过，只有 bang 探针的对照可能不成立
            self.assertEqual([e.where for e in by[label].allow], ["any"] if label == "bun tests/linux/bang-probe.ts" else [], label)
        self.assertIn("Linux 无系统沙箱", by["python3 -I tests/linux/checks.py lab-smoke"].forbids)
        root = scratch_dir(self)  # setup:test 不再接 linux_cli.py 时，Mac 套件拒绝开跑
        (root / "docs").mkdir()
        shutil.copy2(APP / "docs/QA.md", root / "docs/QA.md")
        pkg = json.loads((APP / "package.json").read_text())
        pkg["scripts"]["setup:test"] = "python3 -I tests/setup.py"
        (root / "package.json").write_text(json.dumps(pkg))
        with self.assertRaisesRegex(ValueError, "linux_cli.py"):
            verify.suite("mac", "mac", None, root, self.BASE)

    def test_linux_suite_covers_design_row(self):
        steps = verify.suite("linux", "opk-2404", "im-heic", APP, self.BASE)
        labels = [s.label for s in steps]
        for name in (
            "format:check", "check", "setup:test", "install:test", "station:test", "mac:picker", "share:test", "mac:catalog", "mac:approval",
            "mac:idle", "mac:back", "mac:questions", "project:test", "terminal:test", "upgrade:test", "e2e",
            "catalog:payload", "demo", "workflows", "mobile:work", "materials:test", "delivery:test", "terminal:chrome",
            "terminal:webkit", "workspace:pages", "mobile:continuity", "inbox:test", "approval:test",
            "native:mobile", "mac:browser", "duo:identity", "duo:reopen", "browser", "browser:webkit",  # PP-21
            "diagrams:test", "depth:test", "results:test", "inputs:test", "lifecycle:test",
        ):
            self.assertIn("bun run " + name, verify.LINUX_SUITE)
        qa = verify.qa_commands((APP / "docs/QA.md").read_text())  # PP-21: six phone suites moved over from NOT_RUN
        self.assertEqual((len(verify.LINUX_SUITE), len(verify.LINUX_NOT_RUN), len(qa)), (49, 23, 72))  # 2.11.0 adds mac:back
        for label in verify.LINUX_SUITE + verify.QA_DESCRIBED + (
            "bun run linux:e2e",
            "bun run linux:real",
            "python3 -I tests/linux/checks.py lab-smoke",
            "./omp-pocket doctor",
            "bun tests/image-linux.ts --converter=present --heic=yes",
        ):
            self.assertEqual(labels.count(label), 1, label)
        self.assertNotIn("bun run menu:test", labels)
        self.assertNotIn("bun run linux:cli", labels)  # setup:test 已经跑了 tests/linux_cli.py
        self.assertEqual(steps[labels.index("bun run linux:e2e")].allow, ())
        self.assertEqual(steps[labels.index("bun run linux:real")].allow, ())
        gates = [s for s in steps if s.gate]
        self.assertEqual(
            [s.label for s in gates][:7],
            [
                "tests/linux/vm.sh sync opk-2404",  # 修复轮 R3：先同步，后面每一步跑的都是被测检出的文件
                "sudo -n python3 -I tests/linux/checks.py egress off",
                "tests/linux/vm.sh provision opk-2404 --imagemagick",
                "python3 -I tests/linux/checks.py manifest -",
                "python3 -I tests/linux/checks.py imagestate im-heic --vm opk-2404",
                "python3 -I tests/linux/checks.py fact preconditions --vm opk-2404",
                verify.EGRESS_ON,
            ],
        )
        self.assertEqual(steps[0].label, "tests/linux/vm.sh sync opk-2404")
        self.assertEqual(gates[0].where, "host")
        provision = gates[2]
        self.assertEqual(provision.where, "host")
        ok = "ok    iptables     iptables v1.8.10 (nf_tables); ip6tables v1.8.10 (nf_tables)\nprovision check: ok\n"
        self.assertEqual(verify.classify(0, ok, provision), ("通过", ""))
        warn = "WARN  playwright   1.66.0; install failed: yes\nprovision check: ok\n"
        self.assertEqual(verify.classify(0, warn, provision), ("通过", "放过：WARN  playwright   1.66.0; install failed: yes"))
        self.assertEqual(verify.classify(1, "FAIL  iptables     missing\nprovision check: FAILED (1)\n", provision)[0], "失败")
        need = {s.label: s.needs for s in steps}
        for name in ("diagrams:test", "depth:test", "results:test", "inputs:test", "lifecycle:test"):
            self.assertEqual(need["bun run " + name], verify.BROWSER_GATES)
        self.assertEqual(need["bun run terminal:chrome"], ("playwright chromium",))
        self.assertEqual(need["bun run terminal:webkit"], ("playwright webkit",))
        self.assertEqual(need["bun run workflows"], ("playwright chromium", "playwright webkit"))
        self.assertEqual(need["bun run approval:test"], ("playwright chromium", "playwright webkit"))
        self.assertEqual(need["bun run check"], ())  # 浏览器装不上不连累与浏览器无关的步骤
        e2e = steps[labels.index("bun run e2e")]
        self.assertIn(r"^SKIP 沙箱证明（非 macOS）$", e2e.expects)
        self.assertEqual(verify.classify(0, 'SKIP 沙箱证明（非 macOS）\n{"checks": 12}\n', e2e)[0], "跳过")
        self.assertEqual(steps[-1].label, verify.EGRESS_OFF)
        self.assertTrue(steps[-1].always)

    def test_image_skips_follow_the_converter(self):
        noim = {s.label: s for s in verify.suite("image", "opk-2604", "noim", APP, self.BASE)}
        im = {s.label: s for s in verify.suite("image", "opk-2604", "im", APP, self.BASE)}
        real = {  # 任务 10 在没有转换器时的真实输出行
            "bun run terminal:test": "PASS encrypted chunked file, verified digest, duplicate and path guards; photo refused at "
            "its first chunk with imageTool\nSKIP native image block：没有图片转换工具（ImageMagick）\n",
            "bun run mac:idle": "PASS protected history, both windows reconnect after relay restart, Mac Collab delivers "
            "a file; photo refused with imageTool\nSKIP Mac Collab native image：没有图片转换工具（ImageMagick）\n",
            "bun run terminal:chrome": "PASS photo refused in the terminal client with imageTool; the other file was still "
            "delivered\nSKIP photo delivery through the terminal client：没有图片转换工具（ImageMagick）\n",
        }
        real["bun run terminal:webkit"] = real["bun run terminal:chrome"]
        for label, text in real.items():
            self.assertEqual(verify.classify(0, text, noim[label])[0], "跳过", label)
            self.assertEqual(verify.classify(0, text, im[label])[0], "失败", label)  # 装了转换器还跳过
            self.assertEqual(verify.classify(0, "PASS x\n", noim[label])[0], "失败", label)  # 没装却没跳过
            self.assertEqual(verify.classify(0, text.split("\n")[1] + "\n", noim[label])[0], "失败", label)  # 只跳过、没断言 imageTool
        native = "PASS encrypted chunked file + native image, byte-for-byte originals, verified digest, duplicate and path guards\n"
        self.assertEqual(verify.classify(0, native, im["bun run terminal:test"]), ("通过", ""))
        self.assertEqual(verify.classify(0, "PASS x\n", im["bun run terminal:test"])[0], "失败")  # 图片断言没跑到
        self.assertIn(verify.photo_line("opk-2604", "noim"), noim["./omp-pocket doctor"].expects)
        absent = noim["bun tests/image-linux.ts --converter=absent"]
        self.assertEqual(verify.classify(0, "PASS no converter: a photo is refused with imageTool\n", absent), ("通过", ""))
        self.assertEqual(verify.classify(0, "SKIP tests/image-linux.ts：只在 Linux 上运行\n", absent)[0], "失败")
        present = im["bun tests/image-linux.ts --converter=present --heic=no"]
        ok = (
            'converter /usr/bin/magick {"before":{},"after":{}}\n'
            "PASS /usr/bin/magick: limits only tightened; PNG kept at 192×192; 24 MP and 48 MP JPEG scaled to 1600×1200; HEIC refused with image; SVG refused\n"
        )
        self.assertEqual(verify.classify(0, ok, present), ("通过", ""))
        self.assertEqual(verify.classify(0, ok.replace("refused with image;", "decoded to 16×16;"), present)[0], "失败")
        heic = {s.label: s for s in verify.suite("image", "opk-2204", "im", APP, self.BASE)}
        yes = heic["bun tests/image-linux.ts --converter=present --heic=yes"]
        self.assertEqual(verify.classify(0, ok.replace("magick", "convert").replace("refused with image;", "decoded to 16×16;"),
                                         yes), ("通过", ""))

    def test_image_matrix_flags_and_doctor_lines(self):
        self.assertEqual(
            verify.matrix(),
            [
                ("opk-2204", "im", "linux"), ("opk-2204", "noim", "image"),
                ("opk-2404", "im-heic", "linux"), ("opk-2404", "noim", "image"), ("opk-2404", "im", "image"),
                ("opk-2604", "im-heic", "linux"), ("opk-2604", "noim", "image"), ("opk-2604", "im", "image"),
            ],
        )
        flags = {(vm, c): verify.provision_flags(vm, c) for vm, c, _ in verify.matrix()}
        self.assertEqual(flags[("opk-2204", "im")], ("--imagemagick",))
        self.assertEqual(flags[("opk-2404", "im")], ("--imagemagick-no-heif",))
        self.assertEqual(flags[("opk-2604", "im")], ("--imagemagick-no-heif",))
        self.assertEqual(flags[("opk-2404", "im-heic")], ("--imagemagick",))
        self.assertEqual(flags[("opk-2604", "im-heic")], ("--imagemagick",))
        for vm in verify.VMS:
            self.assertEqual(flags[(vm, "noim")], ("--no-imagemagick",))
        probes = {(vm, c): verify.image_probe(vm, c).label for vm, c, _ in verify.matrix()}
        self.assertEqual(probes[("opk-2204", "im")], "bun tests/image-linux.ts --converter=present --heic=yes")
        self.assertEqual(probes[("opk-2404", "im")], "bun tests/image-linux.ts --converter=present --heic=no")
        self.assertEqual(probes[("opk-2604", "im-heic")], "bun tests/image-linux.ts --converter=present --heic=yes")
        self.assertEqual(probes[("opk-2404", "noim")], "bun tests/image-linux.ts --converter=absent")
        install = "^  提醒  未安装 ImageMagick，手机发来的照片不能交给模型。安装：sudo apt install imagemagick"
        self.assertEqual(verify.photo_line("opk-2204", "noim"), install + "$")
        self.assertEqual(verify.photo_line("opk-2404", "noim"), install + " libheif-plugin-libde265$")
        self.assertEqual(verify.photo_line("opk-2604", "noim"), install + " libheif-plugin-libde265$")
        plugin = "^  提醒  照片可用，但解不了 iPhone 的 HEIC。安装：sudo apt install libheif-plugin-libde265$"
        self.assertEqual(verify.photo_line("opk-2404", "im"), plugin)
        self.assertEqual(verify.photo_line("opk-2604", "im"), plugin)
        self.assertEqual(verify.photo_line("opk-2204", "im"), "^  照片        /usr/bin/convert，可以解 HEIC$")
        self.assertEqual(verify.photo_line("opk-2404", "im-heic"), "^  照片        /usr/bin/convert，可以解 HEIC$")
        self.assertEqual(verify.photo_line("opk-2604", "im-heic"), "^  照片        /usr/bin/magick，可以解 HEIC$")
        for wrong in (verify.provision_flags, verify.photo_line, verify.image_probe):
            with self.assertRaises(KeyError):
                wrong("opk-2204", "im-heic")  # 22.04 没有这个插件包

    def test_merge_keeps_first_failure_and_demands_cross_platform_proof(self):
        out = scratch_dir(self)
        (out / "runs").mkdir()
        head = "命令\t平台\tsha\t结果\t说明\n"
        c = "c" * 40
        sandbox = "SKIP 沙箱证明（非 macOS）"
        image = "SKIP native image block：没有图片转换工具（ImageMagick）"
        bang = "SKIP 本地对照不成立：这个 OMP 在 --no-tools 下也不执行 !，手机侧结果只能说明消息交给了模型"
        (out / "runs/mac.tsv").write_text(head + f"bun run check\tmac\t{c}\t通过\t用时 9s\n")
        (out / "runs/opk-2204_im.tsv").write_text(
            head + f"bun run e2e\topk-2204/im\t{c}\t跳过\t预期跳过：{sandbox}\n"
            f"bun run workflows\topk-2204/im\t{c}\t失败\t退出码 1\n"
        )
        (out / "runs/opk-2204_im.attempt2.tsv").write_text(head + f"bun run workflows\topk-2204/im\t{c}\t通过\t用时 80s\n")
        (out / "runs/opk-2404_noim.tsv").write_text(head + f"bun run terminal:test\topk-2404/noim\t{c}\t跳过\t预期跳过：{image}\n")
        (out / "runs/opk-2204_facts.tsv").write_text(head + f"bun tests/linux/bang-probe.ts\topk-2204/facts\t{c}\t跳过\t预期跳过：{bang}\n")
        self.assertEqual(verify.merge(out), {"通过": 2, "失败": 0, "跳过": 3, "没跑": 0, "缺证据": 2, "没有运行结果的平台": 11})
        self.assertEqual(len((out / "results.tsv").read_text().splitlines()), 6)
        summary = (out / "summary.md").read_text()
        self.assertIn("bun run workflows（opk-2204/im）第 1 次失败：退出码 1；第 2 次通过", summary)
        self.assertIn("bun run e2e（opk-2204/im）跳过「" + sandbox + "」，mac 上没有跑通的同一命令", summary)
        self.assertIn("bun run terminal:test（opk-2404/noim）跳过「" + image + "」，im 上没有跑通的同一命令", summary)
        self.assertIn("## 要靠 WSL 实机验收补证\n- bun tests/linux/bang-probe.ts（opk-2204/facts）：" + bang, summary)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 1)
        with open(out / "runs/mac.tsv", "a") as f:
            f.write(f"bun run e2e\tmac\t{c}\t通过\t用时 30s\n")
        (out / "runs/opk-2404_im.tsv").write_text(head + f"bun run terminal:test\topk-2404/im\t{c}\t通过\t用时 40s\n")
        self.assertEqual(verify.merge(out)["缺证据"], 0)
        (out / "runs/opk-2604_im.tsv").write_text(head + f"bun run terminal:test\topk-2604/im\t{c}\t失败\t退出码 1\n")
        self.assertEqual(verify.merge(out)["缺证据"], 0)  # 证据按同一台虚拟机找，别台的失败不影响
        (out / "runs/opk-2604_im.tsv").unlink()
        for platform in verify.expected_platforms():  # LAB-3：每个平台都有结果，退出码才是 0（用的命令与跳过无关）
            path = out / "runs" / (platform.replace("/", "_") + ".tsv")
            if not path.exists():
                path.write_text(head + f"bun run check\t{platform}\t{c}\t通过\t用时 9s\n")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 0)
        (out / "runs/opk-2604_noim.tsv").write_text(head + f"bun run terminal:test\topk-2604/noim\t{c}\t跳过\t预期跳过：{image}\n")
        self.assertEqual(verify.merge(out)["缺证据"], 1)  # 修复轮 R6：opk-2404/im 的通过不能给 opk-2604/noim 作证

    def test_bang_probe_prints_its_listed_skip_line(self):  # 17.1 的 test_expected_skip_lines_come_from_their_sources 跳过了它
        (bang,) = [e for e in verify.EXPECTED_SKIPS if e.source == "tests/linux/bang-probe.ts"]
        self.assertIn(bang.line, (APP / bang.source).read_text(), bang.source)

    # 以下为修复轮 1 新加（R1、R3、R4、R6、R7）。

    def test_run_steps_reports_each_row_as_it_finishes(self):
        events = []

        def execute(step):
            events.append("开始 " + step.label)
            return (0, "ok\n", 0.1)

        steps = [verify.Step("a", ("a",)), verify.Step("b", ("b",))]
        verify.run_steps(steps, "mac", "e" * 40, scratch_dir(self), execute,
                         report=lambda step, row: events.append("%s %s" % (row[0], step.label)))
        self.assertEqual(events, ["开始 a", "通过 a", "开始 b", "通过 b"])

    def test_an_interrupt_still_runs_the_always_steps(self):
        calls = []

        def execute(step):
            calls.append(step.label)
            if step.label == "b":
                raise verify.Interrupted("SIGTERM")
            if step.label == "a2":
                verify._on_signal(signal.SIGINT, None)  # 信号在 a2 的进程结束之后、下一步之前到达
            return (0, "ok\n", 0.1)

        steps = [verify.Step("a", ("a",)), verify.Step("b", ("b",)), verify.Step("c", ("c",), gate=True),
                 verify.Step("always", ("x",), always=True)]
        out = scratch_dir(self)
        rows = verify.run_steps(steps, "opk-2404/im", "e" * 40, out, execute)
        self.assertEqual(calls, ["a", "b", "always"])
        self.assertEqual(rows, [rows[0], ("失败", "运行被中断（SIGTERM），这一步没有跑完"), ("没跑", "运行被中断（SIGTERM）"), rows[3]])
        self.assertEqual([rows[0][0], rows[3][0]], ["通过", "通过"])
        self.assertEqual(len((out / "runs/opk-2404_im.tsv").read_text().splitlines()), 5)
        calls.clear()
        steps[0] = verify.Step("a2", ("a2",))
        rows = verify.run_steps(steps, "opk-2404/im", "e" * 40, out, execute)
        self.assertEqual(calls, ["a2", "always"])  # a2 跑完了，照实记；后面只跑 always
        self.assertEqual([r[0] for r in rows], ["通过", "没跑", "没跑", "通过"])
        self.assertEqual(rows[1], ("没跑", "运行被中断（SIGINT）"))

    def test_an_interrupt_stops_the_whole_process_group_of_the_step(self):
        out = scratch_dir(self)
        execute = verify.local_executor(out, out / "logs")
        # 由事件触发，不靠钟点（pinslab M2）：后台的 sleep 有了、pid 写好以后，步骤自己把 SIGINT 发给本进程
        step = verify.Step("sh", ("sh", "-c", 'sleep 30 & echo $! > pid; kill -INT "$1"; wait', "sh", str(os.getpid())))
        with verify._interruptible(), self.assertRaises(KeyboardInterrupt):
            execute(step)
        self.assertTrue(gone(int((out / "pid").read_text())))  # 后台的 sleep 也停了
        self.assertIn("运行被中断（SIGINT）", (out / "logs/01-sh.log").read_text())

    def test_sigint_and_sigterm_to_the_runner(self):  # 真信号：从步骤里发给本进程
        def unhandled(_signum, _frame):  # without the runner's handler, SIGTERM would end this whole test process
            raise AssertionError("SIGTERM 没有被运行器接住")

        self.addCleanup(signal.signal, signal.SIGTERM, signal.signal(signal.SIGTERM, unhandled))
        for sig in ("INT", "TERM"):
            out = scratch_dir(self)
            steps = [
                verify.Step("slow", ("sh", "-c", 'sleep 30 & echo $! > pid; kill -%s "$1"; wait' % sig, "sh", str(os.getpid()))),
                verify.Step("next", ("true",)),
                verify.Step("always", ("true",), always=True),
            ]
            with verify._interruptible():
                rows = verify.run_steps(steps, "mac", "e" * 40, out, verify.local_executor(out, out / "logs"))
            self.assertEqual(rows[:2], [("失败", "运行被中断（SIG%s），这一步没有跑完" % sig), ("没跑", "运行被中断（SIG%s）" % sig)])
            self.assertEqual(rows[2][0], "通过", sig)
            self.assertTrue(gone(int((out / "pid").read_text())), sig)
            self.assertEqual(len((out / "runs/mac.tsv").read_text().splitlines()), 4, sig)

    def test_a_program_that_cannot_start_is_a_failure_not_a_crash(self):
        out = scratch_dir(self)
        (out / "plain.sh").write_text("#!/bin/sh\n")
        steps = [verify.Step("missing", (str(out / "no such program"),)), verify.Step("plain", (str(out / "plain.sh"),)),
                 verify.Step("always", ("true",), always=True)]
        rows = verify.run_steps(steps, "mac", "e" * 40, out, verify.local_executor(out, out / "logs"))
        self.assertEqual([r[0] for r in rows], ["失败", "失败", "通过"])
        self.assertTrue(rows[0][1].startswith("退出码 127；末行：无法启动："), rows[0][1])
        self.assertTrue(rows[1][1].startswith("退出码 126；末行：无法启动："), rows[1][1])

    def test_vm_steps_run_under_a_timeout_in_the_vm(self):
        root = scratch_dir(self)
        stub = root / "tests/linux/vm.sh"
        stub.parent.mkdir(parents=True)
        stub.write_text(  # records its arguments; the last one says how to end
            "#!/bin/sh\n"
            'printf \'%s\\n\' "$*" >> "${0%/*}/calls"\n'
            "for last; do :; done\n"
            "case $last in\n"
            '  exit=*) exit "${last#exit=}" ;;\n'
            '  slow=*) sleep 1; exit "${last#slow=}" ;;\n'
            "esac\n"
        )
        stub.chmod(0o755)
        x = verify.Step("bun run x", ("bun", "run", "x"), timeout=7)
        self.assertEqual(
            verify.vm_argv(root, "opk-2404", x, "opk-step-3-ab"),
            [str(stub), "run", "opk-2404", "--", "timeout", "--kill-after=10", "7", "sh", "-c", 'exec "$@"', "opk-step-3-ab",
             "bun", "run", "x"],
        )
        off = verify.Step(verify.EGRESS_OFF, tuple(verify.EGRESS_OFF.split()))
        self.assertEqual(  # timeout 放在 sudo 里面：用户的 timeout 发不了信号给 root 的进程
            verify.vm_argv(root, "opk-2404", off, "t")[4:],
            ["sudo", "-n", "timeout", "--kill-after=10", "3600", "sh", "-c", 'exec "$@"', "t", "python3", "-I",
             "tests/linux/checks.py", "egress", "off"],
        )
        self.assertEqual(verify.vm_stop_argv(root, "opk-2404", "opk-step-3-ab")[4:],
                         ["sudo", "-n", "pkill", "-TERM", "-f", "opk-step-3-a[b]"])
        for code, took, expected in ((124, 7.0, True), (255, 9.0, True), (137, 9.0, True), (124, 6.9, False),
                                     (1, 9.0, False), (0, 9.0, False), (None, 9.0, False)):
            self.assertEqual(verify.vm_timed_out(code, took, 7), expected, (code, took))
        execute = verify.vm_executor(root, "opk-2404", root / "logs", b"")
        slow = verify.Step("slow", ("stub", "slow=124"), timeout=1)
        code, text, _ = execute(slow)
        self.assertEqual(verify.classify(code, text, slow), ("失败", "超时 1 秒"))  # 与本机超时记法相同
        code, text, _ = execute(verify.Step("quick", ("stub", "exit=124"), timeout=1))
        self.assertEqual(code, 124)  # 没到时间就以 124 退出，是命令自己的退出码
        self.assertEqual(execute(verify.Step("host", ("true",), where="host"))[0], 0)
        calls = (stub.parent / "calls").read_text().splitlines()
        self.assertEqual(len(calls), 2, calls)  # 宿主机上的步骤不经 vm.sh
        self.assertRegex(calls[0], r'^run opk-2404 -- timeout --kill-after=10 1 sh -c exec "\$@" opk-step-1-[0-9a-f]{8} stub slow=124$')
        # 被中断、本机超时先到这两种情形，修复轮 2 挪进了下一条测试（N1），断言一条不少

    # 以下为修复轮 2 新加（N1、N2）。

    def test_a_stopped_vm_step_is_stopped_in_the_vm_before_its_output_is_read(self):  # 修复轮 2 N1
        # Lima's shared ssh connection keeps a VM step's pipes open until the command in the VM has ended. Stand-in: a
        # holder in a session of its own keeps them open until the stop has come, and then writes one more line.
        # (The interrupt and local-timeout cases of test_vm_steps_run_under_a_timeout_in_the_vm moved here, every
        # assertion kept; the interrupt now comes from the step itself once the holder holds the pipes, not from a
        # clock.)
        root = scratch_dir(self)
        stub = root / "tests/linux/vm.sh"
        stub.parent.mkdir(parents=True)
        (stub.parent / "holder.py").write_text(
            "import os, sys, time\n"
            "os.setsid()\n"
            "here, delay, free = sys.argv[1], float(sys.argv[2]), sys.argv[3] == 'free'\n"
            "with open(here + '/holder.pid', 'w') as f:\n"
            "    f.write(str(os.getpid()))\n"
            "deadline = time.monotonic() + 30\n"
            "while not free and not os.path.exists(here + '/stop.flag') and time.monotonic() < deadline:\n"
            "    time.sleep(0.01)\n"
            "time.sleep(delay)\n"
            "print('after stop', flush=True)\n"
        )
        stub.write_text(  # records its arguments; the last one says how to end
            "#!/bin/sh\n"
            "here=${0%/*}\n"
            'printf \'%s\\n\' "$*" >> "$here/calls"\n'
            "for last; do :; done\n"
            "case $last in\n"
            '  exit=*) exit "${last#exit=}" ;;\n'
            # hold-int: Ctrl-C reaches the runner once the holder holds the pipes; free-int: the same, but the holder
            # writes its last line after the delay whether or not a stop has come
            "  hold=* | hold-int=* | free-int=*)\n"
            '    rm -f "$here/holder.pid" "$here/stop.flag"\n'
            "    echo started; echo warming >&2\n"
            '    case $last in free-*) free=free ;; *) free=wait ;; esac\n'
            "    " + shlex.quote(sys.executable) + ' -I "$here/holder.py" "$here" "${last#*=}" "$free" &\n'
            '    while [ ! -s "$here/holder.pid" ]; do sleep 0.01; done\n'
            '    echo $$ > "$here/hang.pid"\n'
            '    case $last in *-int=*) kill -INT "$PPID" ;; esac\n'
            "    exec sleep 30 ;;\n"
            # the stop in the VM; Ctrl-C again while it runs. stop.exit and stop.say, when present: its exit code and
            # the line it writes to stderr
            '  *\\]) kill -INT "$PPID"; sleep 0.3; : > "$here/stop.flag"; echo stopped >> "$here/calls"\n'
            '    if [ -f "$here/stop.say" ]; then cat "$here/stop.say" >&2; fi\n'
            '    if [ -f "$here/stop.exit" ]; then exit "$(cat "$here/stop.exit")"; fi ;;\n'
            "esac\n"
        )
        stub.chmod(0o755)
        execute = verify.vm_executor(root, "opk-2404", root / "logs", b"")
        steps = [verify.Step("held", ("stub", "hold-int=0")), verify.Step("next", ("stub", "exit=0")),
                 verify.Step("always", ("stub", "exit=0"), always=True)]
        started = time.monotonic()
        with verify._interruptible():
            rows = verify.run_steps(steps, "opk-2404/im", "e" * 40, root, execute)
        took = time.monotonic() - started
        self.addCleanup(kill_quietly, int((stub.parent / "holder.pid").read_text()))
        self.assertTrue(gone(int((stub.parent / "hang.pid").read_text())))
        self.assertEqual(rows[:2], [("失败", "运行被中断（SIGINT），这一步没有跑完"), ("没跑", "运行被中断（SIGINT）")])
        self.assertEqual(rows[2][0], "通过")
        self.assertLess(took, 8)  # 不再先空等 10 秒才发虚拟机里的停止
        # 停止之后还在读：停止前的输出和停止后才来的那一行都在日志里
        self.assertEqual(log_with_exit(self, root / "logs/01-held.log", "None"),
                         "started\nafter stop\n--- stderr ---\nwarming\n虚拟机里的停止（pkill -TERM）退出码 0\n"
                         "运行被中断（SIGINT）：这一步的进程已停下\n")
        calls = (stub.parent / "calls").read_text().splitlines()
        self.assertEqual(len(calls), 4, calls)
        # 虚拟机里也停
        self.assertRegex(calls[1], r"^run opk-2404 -- sudo -n pkill -TERM -f opk-step-1-[0-9a-f]{7}\[[0-9a-f]\]$")
        self.assertEqual(calls[2], "stopped")  # 停的时候再按一次 Ctrl-C，也不会把虚拟机里的停止打断
        self.assertRegex(calls[3], r" opk-step-2-[0-9a-f]{8} stub exit=0$")  # always 在这一步停下、读完之后才开始
        # 本机的超时先到：同样先停虚拟机里的，再读。读的时间要够虚拟机里的 timeout 补发 SIGKILL（VM_KILL_AFTER 秒），
        # 所以 COLLECT 只有 0.2 秒时，停止后 0.5 秒才来的最后一行也读得到。
        with mock.patch.multiple(verify, VM_SLACK=0, COLLECT=0.2), verify._interruptible():
            code, text, _ = execute(verify.Step("late", ("stub", "hold=0.5"), timeout=1))
        self.addCleanup(kill_quietly, int((stub.parent / "holder.pid").read_text()))
        self.assertIsNone(code)
        self.assertTrue(gone(int((stub.parent / "hang.pid").read_text())))
        self.assertEqual(text, "started\nafter stop\nwarming\n虚拟机里的停止（pkill -TERM）退出码 0\n")
        self.assertEqual(log_with_exit(self, root / "logs/03-late.log", "None"),
                         "started\nafter stop\n--- stderr ---\nwarming\n虚拟机里的停止（pkill -TERM）退出码 0\n")
        calls = (stub.parent / "calls").read_text().splitlines()
        self.assertRegex(calls[-2], r"^run opk-2404 -- sudo -n pkill -TERM -f opk-step-3-[0-9a-f]{7}\[[0-9a-f]\]$")
        self.assertEqual(calls[-1], "stopped")
        # pinslab M3：停止本身失败（退出码非 0、vm.sh 自己出错、抛出异常）也写进这一步的日志；剩下的输出照样读完，
        # always 照样跑
        cases = (
            ("exit-3", "3", "pkill: 出错了\n", "hold-int=0", "虚拟机里的停止（pkill -TERM）退出码 3：pkill: 出错了"),
            ("vm-sh", "125", "vm.sh: opk-2404 is not running\n", "hold-int=0",
             "虚拟机里的停止（pkill -TERM）：vm.sh 自身出错，被测命令的退出码未知：vm.sh: opk-2404 is not running"),
            ("raises", None, None, "free-int=0.2", "虚拟机里的停止出错：RuntimeError：停不了"),
        )
        for name, exit_code, say, hold, line in cases:
            with self.subTest(name):
                for f, value in (("stop.exit", exit_code), ("stop.say", say)):
                    (stub.parent / f).unlink(missing_ok=True)
                    if value is not None:
                        (stub.parent / f).write_text(value)
                out = root / name
                execute = verify.vm_executor(root, "opk-2404", out / "logs", b"")
                steps = [verify.Step("held", ("stub", hold)), verify.Step("next", ("stub", "exit=0")),
                         verify.Step("always", ("stub", "exit=0"), always=True)]
                with contextlib.ExitStack() as stack:
                    if exit_code is None:
                        stack.enter_context(mock.patch.object(verify, "vm_stop_argv", side_effect=RuntimeError("停不了")))
                    stack.enter_context(verify._interruptible())
                    rows = verify.run_steps(steps, "opk-2404/im", "e" * 40, out, execute)
                self.addCleanup(kill_quietly, int((stub.parent / "holder.pid").read_text()))
                self.assertTrue(gone(int((stub.parent / "hang.pid").read_text())))
                self.assertEqual(rows, [("失败", "运行被中断（SIGINT），这一步没有跑完"), ("没跑", "运行被中断（SIGINT）"),
                                        ("通过", rows[2][1])])
                self.assertEqual(log_with_exit(self, out / "logs/01-held.log", "None"),
                                 "started\nafter stop\n--- stderr ---\nwarming\n" + line + "\n"
                                 "运行被中断（SIGINT）：这一步的进程已停下\n")
                self.assertEqual(log_with_exit(self, out / "logs/02-always.log", 0), "--- stderr ---\n")
        # 等到头管道还被别的进程拿着：已经读到的那部分照样留下
        p = subprocess.Popen(["sh", "-c", 'sleep 30 & echo $! > "$1/sleeper.pid"; echo partial; echo err >&2', "sh",
                              str(root)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        p.wait(10)  # sh 已经退出，它放到后台的 sleep 还拿着两个管道
        self.addCleanup(kill_quietly, int((root / "sleeper.pid").read_text()))
        self.assertEqual(verify._collect(p, 0.3), (b"partial\n", b"err\n"))

    def test_a_reader_that_went_away_never_stops_the_run(self):  # 修复轮 2 N2
        calls = []

        def execute(step):
            calls.append(step.label)
            if step.label == "b2":
                raise verify.Interrupted("SIGINT")  # Ctrl-C：管道另一头的 tee 也一起停了
            return (0, "ok\n", 0.1)

        def report(_step, _row):
            raise BrokenPipeError(32, "Broken pipe")

        for second, expected in (("b", ["a", "b", "c", "always"]), ("b2", ["a", "b2", "always"])):
            calls.clear()
            steps = [verify.Step("a", ("a",)), verify.Step(second, (second,)), verify.Step("c", ("c",)),
                     verify.Step("always", ("x",), always=True)]
            out = scratch_dir(self)
            rows = verify.run_steps(steps, "mac", "e" * 40, out, execute, report=report)
            self.assertEqual(calls, expected)
            self.assertEqual(len(rows), 4)
            self.assertEqual(len((out / "runs/mac.tsv").read_text().splitlines()), 5)
        self.assertEqual([r[0] for r in rows], ["通过", "失败", "没跑", "通过"])
        # 运行器自己打印的行：写不出去以后，这个流改指 /dev/null，后面的行和退出时的 flush 都不再出错
        r, w = os.pipe()
        os.close(r)  # 读的一头已经走了
        code = ("import sys; sys.path.insert(0, sys.argv[1]); import verify; "
                "verify._say('一'); verify._say('二', sys.stderr); verify._say('三'); print('四')")
        try:
            said = subprocess.run([sys.executable, "-I", "-c", code, str(APP / "tests/linux")], stdout=w,
                                  stderr=subprocess.PIPE, timeout=60)
        finally:
            os.close(w)
        self.assertEqual((said.returncode, said.stderr.decode()), (0, "二\n"))

    def test_every_vm_suite_syncs_first(self):  # 修复轮 R3
        for name, config in (("linux", "im-heic"), ("image", "noim"), ("facts", None), ("systemd", None)):
            first = verify.suite(name, "opk-2404", config, APP, self.BASE)[0]
            self.assertEqual((first.label, first.where, first.gate), ("tests/linux/vm.sh sync opk-2404", "host", True), name)

    def test_doctor_step_reads_the_last_stdout_line(self):  # 修复轮 R4
        self.assertEqual(verify.PASSED, linux_doctor.PASSED)
        doctor = {s.label: s for s in verify.suite("image", "opk-2204", "noim", APP, self.BASE)}["./omp-pocket doctor"]
        photo = "  提醒  未安装 ImageMagick，手机发来的照片不能交给模型。安装：sudo apt install imagemagick\n"
        out = scratch_dir(self)
        execute = verify.local_executor(out, out / "logs")
        echo = "import sys; sys.stdout.write(sys.argv[1]); sys.stderr.write(sys.argv[2])"
        for stdout, stderr, result in (
            (photo + verify.PASSED + "\n", "", "通过"),
            (photo + verify.PASSED + "\n", "a warning on stderr\n", "通过"),  # stderr 上的一行不影响
            (photo + verify.PASSED + "\n多一行\n", "", "失败"),
            (photo, verify.PASSED + "\n", "失败"),  # PASSED 只在 stderr 上不算
        ):
            code, text, _ = execute(verify.Step("doctor", (sys.executable, "-I", "-c", echo, stdout, stderr)))
            self.assertEqual(verify.classify(code, text, doctor)[0], result, (stdout, stderr))

    def test_only_keeps_the_browser_gate_a_step_needs(self):  # 修复轮 R6
        steps = verify.suite("linux", "opk-2404", "im-heic", APP, self.BASE)
        kept = [s.label for s in verify._select(steps, r"^bun run terminal:webkit$")]
        self.assertEqual(kept, [s.label for s in steps if s.gate or s.always or s.label in
                                ("playwright webkit", "bun run terminal:webkit", verify.OMP_GONE)])  # RUN-O1：含等待
        self.assertNotIn("playwright chromium", kept)

    def test_bad_inputs_are_usage_errors(self):  # 修复轮 R7：退出码 2 和明白的话，不是 traceback 或「没有这个组合」
        with self.assertRaisesRegex(ValueError, "scripts.check"):
            verify.check_files(json.dumps({"scripts": {"test": "bun test"}}))
        here = scratch_dir(self)
        with self.assertRaisesRegex(ValueError, "不是可用的 git 检出"):
            verify.check_frozen(here)
        cwd = os.getcwd()
        os.chdir(here)
        self.addCleanup(os.chdir, cwd)
        with contextlib.redirect_stderr(io.StringIO()) as said:
            code = verify.main(["run", "--suite", "mac", "--target", "mac", "--base", "a" * 40, "--out", str(here / "out")])
        self.assertEqual(code, 2)
        self.assertIn("不是可用的 git 检出", said.getvalue())

    # 以下为修复波 wavevm 新加（PP-10、PP-11、PP-14、PP-18、LAB-3）。

    def runs(self, out, files):
        """Write runs/<name>.tsv files: {file name: [(command, platform, sha, result, note), ...]}."""
        (out / "runs").mkdir(parents=True, exist_ok=True)
        for name, rows in files.items():
            (out / "runs" / name).write_text(verify.HEADER + "\n" + "".join(verify.tsv_row(*r) + "\n" for r in rows))

    def test_sync_step_requires_the_dependency_line(self):  # PP-10
        unchanged = "vm.sh: dependencies unchanged (cksum 3735928559 2048); skipping bun install\n"
        installed = ("bun install v1.3.14 (0d9b296a)\n\nChecked 300 installs across 350 packages (no changes) [41.00ms]\n"
                     "vm.sh: dependencies installed (cksum 3735928559 2048): Checked 300 installs across 350 packages "
                     "(no changes) [41.00ms]\n")
        for name, config in (("linux", "im-heic"), ("image", "noim"), ("facts", None), ("systemd", None)):
            sync = verify.suite(name, "opk-2404", config, APP, self.BASE)[0]
            self.assertEqual(sync.label, "tests/linux/vm.sh sync opk-2404", name)
            for said, result in ((unchanged, "通过"), (installed, "通过"), ("", "失败"),
                                 ("vm.sh: bun is not installed yet; skipping bun install\n", "失败")):
                self.assertEqual(verify.classify(0, said, sync)[0], result, (name, said))

    def test_step_logs_end_with_the_exit_line_the_judge_never_reads(self):  # PP-11
        out = scratch_dir(self)
        execute = verify.local_executor(out, out / "logs")
        said = verify.Step("said", (sys.executable, "-I", "-c", "print('done')"), expects=(r"^done$",),
                           forbids=(r"^--- exit",), last_line="done")
        code, text, _ = execute(said)
        self.assertEqual(verify.classify(code, text, said), ("通过", ""))
        self.assertRegex((out / "logs/01-said.log").read_text(), r"\Adone\n--- stderr ---\n--- exit 0 \(\d+ s\) ---\n\Z")
        wants = verify.Step("wants", said.argv, expects=(r"^--- exit 0",))  # 日志里有这一行，判定读不到
        code, text, _ = execute(wants)
        self.assertEqual(verify.classify(code, text, wants), ("失败", "缺少输出：^--- exit 0"))
        three = verify.Step("three", (sys.executable, "-I", "-c", "import sys; print('x'); sys.exit(3)"))
        code, text, _ = execute(three)
        self.assertEqual(verify.classify(code, text, three), ("失败", "退出码 3；末行：x"))  # 末行是命令自己的
        self.assertRegex((out / "logs/03-three.log").read_text(), r"\Ax\n--- stderr ---\n--- exit 3 \(\d+ s\) ---\n\Z")

    def test_summary_lists_what_this_directory_does_not_cover(self):  # PP-14
        out = scratch_dir(self)
        self.runs(out, {"mac.tsv": [("bun run check", "mac", "c" * 40, "通过", "用时 9s")]})
        verify.merge(out)
        summary = (out / "summary.md").read_text()
        self.assertEqual(summary.split("\n## 不在本目录覆盖范围内\n", 1)[1].splitlines(), [
            "- WSL x64 与真 iPhone：见仓库外的验收清单",
            "- QA.md 里 iOS 模拟器的文字条目",
            "- QA.md 标为可选的 REAL_IDLE=1 bun run mac:idle",
            "- 合并另一个会话的新版本之后在合并提交上的重跑：本目录只收开头写的那个提交，重跑另起结果目录",
            "- QA.md 里用真实 Cloudflare 核对外网的 ./omp-pocket check",
            "- QA.md 里检查登录配置的 omp-pocket autostart status 与 codesign --verify",
            "- QA.md 里可选的 POCKET_SHOTS=1 截图与 POCKET_PREVIOUS 前后对比重跑",
        ])

    def test_summary_says_what_the_egress_count_covers(self):  # PP-8
        out = scratch_dir(self)
        self.runs(out, {"mac.tsv": [("bun run check", "mac", "c" * 40, "通过", "用时 9s")]})
        verify.merge(out)
        summary = (out / "summary.md").read_text()
        section = summary.split("\n## 出网计数\n", 1)[1].split("\n\n## ", 1)[0].splitlines()
        self.assertEqual(section, ["- " + line for line in verify.EGRESS_SCOPE])
        self.assertIn("UDP 包与 TCP 连接", section[1])
        for blind in ("D-Bus", "varlink", "root", "守护进程"):
            self.assertIn(blind, section[1])
        self.assertLess(summary.index("\n## 出网计数\n"), summary.index("\n## 失败\n"))

    def test_egress_log_names_the_step_of_each_count(self):  # PP-18
        root = scratch_dir(self)
        stub = root / "tests/linux/vm.sh"
        stub.parent.mkdir(parents=True)
        stub.write_text("#!/bin/sh\ncase \"$*\" in\n  *'egress count --reset') echo 'egress reject=0 dns=1' ;;\n"
                        "  *) echo ran ;;\nesac\n")
        stub.chmod(0o755)
        logs = root / "logs"
        steps = [verify.Step(verify.EGRESS_ON, ("on",), gate=True, egress_state=True), verify.Step("bun run a", ("a",)),
                 verify.Step("host", ("true",), where="host"), verify.Step("bun run b", ("b",))]
        rows = verify.run_steps(steps, "opk-2404/im", "e" * 40, root, verify.vm_executor(root, "opk-2404", logs, b""),
                                egress=verify.vm_egress(root, "opk-2404", logs))
        self.assertEqual([r[0] for r in rows], ["通过"] * 4)
        self.assertTrue((logs / "02-bun-run-a.log").is_file() and (logs / "04-bun-run-b.log").is_file())
        self.assertEqual(
            (logs / "egress.log").read_text(),
            "--- 02-bun-run-a ---\negress reject=0 dns=1\n--- stderr ---\n--- exit 0 ---\n"
            "--- 04-bun-run-b ---\negress reject=0 dns=1\n--- stderr ---\n--- exit 0 ---\n",
        )

    def test_summary_names_the_one_commit_of_its_rows(self):  # LAB-3 (1)
        out = scratch_dir(self)
        c = "c" * 40
        self.runs(out, {"mac.tsv": [("bun run check", "mac", c, "通过", "用时 9s")]})
        verify.merge(out)
        self.assertEqual((out / "summary.md").read_text().splitlines()[:3], ["# 验证结果", "", "提交：" + c])

    def test_merge_refuses_rows_of_another_commit(self):  # LAB-3 (2)
        a, b = "a" * 40, "b" * 40
        out = scratch_dir(self) / ("2026-12-17-" + a[:12])  # 审阅者的复现：以前合成「通过 2 失败 0」，退出 0
        self.runs(out, {"mac.tsv": [("bun run setup:test", "mac", a, "失败", "退出码 1")],
                        "mac.attempt2.tsv": [("bun run setup:test", "mac", b, "通过", "用时 9s"),
                                             ("bun run check", "mac", b, "通过", "用时 9s")]})
        with contextlib.redirect_stderr(io.StringIO()) as said, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 2)
        self.assertIn("mac.tsv", said.getvalue())
        self.assertIn("mac.attempt2.tsv", said.getvalue())
        self.assertFalse((out / "summary.md").exists())
        named = scratch_dir(self) / ("2026-12-17-" + b[:12])  # 只有一个提交，但不是目录名写的那个
        self.runs(named, {"mac.tsv": [("bun run check", "mac", a, "通过", "用时 9s")]})
        with contextlib.redirect_stderr(io.StringIO()) as said, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(named)]), 2)
        self.assertIn("mac.tsv", said.getvalue())
        # carry 写的「没跑」行带的是新 sha，与新目录同一个提交：照常合并
        old = scratch_dir(self) / ("2026-12-17-" + a[:12])
        self.runs(old, {"mac.tsv": [("bun run setup:test", "mac", a, "通过", "用时 9s"), ("bun run check", "mac", a, "通过", "用时 9s")]})
        new = scratch_dir(self) / ("2026-12-18-" + b[:12])
        self.assertEqual(verify.carry(old, "mac", new, b), 2)
        self.assertEqual(verify.merge(new)["没跑"], 2)
        self.assertEqual((new / "summary.md").read_text().splitlines()[2], "提交：" + b)
        # 跳过的证据只认同一个提交的行
        image = "SKIP native image block：没有图片转换工具（ImageMagick）"
        (entry,) = [e for e in verify.EXPECTED_SKIPS if e.line == image]
        skipped = ("bun run terminal:test", "opk-2404/noim", b, "跳过", "预期跳过：" + image)
        passed = ("bun run terminal:test", "opk-2404/im", b, "通过", "用时 40s")
        self.assertTrue(verify._proven(entry, skipped, [skipped, passed]))
        self.assertFalse(verify._proven(entry, skipped, [skipped, passed[:2] + (a,) + passed[3:]]))

    def test_merge_lists_the_platforms_without_results(self):  # LAB-3 (3)
        self.assertEqual(verify.expected_platforms(), [
            "mac",
            "opk-2204/im", "opk-2204/noim", "opk-2204/facts", "opk-2204/systemd",
            "opk-2404/im-heic", "opk-2404/noim", "opk-2404/im", "opk-2404/facts", "opk-2404/systemd",
            "opk-2604/im-heic", "opk-2604/noim", "opk-2604/im", "opk-2604/facts", "opk-2604/systemd",
        ])
        out = scratch_dir(self)
        c = "c" * 40
        self.runs(out, {"mac.tsv": [("bun run check", "mac", c, "通过", "用时 9s")],
                        "opk-2404_facts.attempt2.tsv": [("x", "opk-2404/facts", c, "通过", "用时 1s")]})
        missing = [p for p in verify.expected_platforms() if p not in ("mac", "opk-2404/facts")]
        self.assertEqual(verify.merge(out)["没有运行结果的平台"], 13)
        self.assertIn("\n## 没有运行结果的平台\n" + "".join("- %s\n" % p for p in missing), (out / "summary.md").read_text())
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 1)  # 其余都通过，只缺平台也不算完
        for p in missing:
            self.runs(out, {p.replace("/", "_") + ".tsv": [("x", p, c, "通过", "用时 1s")]})
        self.assertEqual(verify.merge(out)["没有运行结果的平台"], 0)
        self.assertIn("\n## 没有运行结果的平台\n- 无\n", (out / "summary.md").read_text())
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 0)

    def test_run_refuses_an_out_named_for_another_commit(self):  # LAB-3 (4)
        repo, git = self.git_repo()
        sha = git("rev-parse", "HEAD")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "checkout", "-q", "--detach", sha)
        cwd = os.getcwd()
        os.chdir(repo)
        self.addCleanup(os.chdir, cwd)
        other = scratch_dir(self) / ("2026-12-17-" + "0" * 12)
        # suite() stubbed (this repository has no package.json): the refusal must come before it, so this changes nothing
        with contextlib.redirect_stderr(io.StringIO()) as said, mock.patch.object(verify, "suite", return_value=[]):
            code = verify.main(["run", "--suite", "mac", "--target", "mac", "--base", "a" * 40, "--out", str(other)])
        self.assertEqual(code, 2)
        self.assertIn(sha[:12], said.getvalue())
        self.assertFalse(other.exists())  # 什么也没写
        verify.check_out_name(scratch_dir(self) / ("2026-12-17-" + sha[:12]), sha)  # 检出自己的 sha：放行
        verify.check_out_name(scratch_dir(self) / "results", sha)  # 名字不带 sha：不管

    # 以下为修复波 waverunner 新加（PP-12、PP-9、PP-20、PP-21、PP-22、LAB-2a、VM-O1、M18a-R2）。

    def vm_suites(self):
        """Every VM suite of the full verification, as (platform, steps)."""
        suites = [(verify.platform_label(name, vm, config), verify.suite(name, vm, config, APP, self.BASE))
                  for vm, config, name in verify.matrix()]
        return suites + [(vm + "/" + name, verify.suite(name, vm, None, APP, self.BASE))
                         for vm in verify.VMS for name in ("facts", "systemd")]

    def test_both_egress_off_steps_need_their_pass_line(self):  # PP-12
        said = "PASS egress off：iptables、ip6tables 里都没有 OPK_EGRESS 链\n"
        for platform, steps in self.vm_suites():
            off = [s for s in steps if s.label == "sudo -n python3 -I tests/linux/checks.py egress off"]
            self.assertEqual(len(off), 2, platform)
            self.assertTrue(off[0].gate and off[1].always and off[1] is steps[-1], platform)
            for step in off:
                self.assertEqual(verify.classify(0, said, step), ("通过", ""), platform)
                self.assertEqual(verify.classify(0, "", step), ("失败", "缺少输出：^PASS egress off"), platform)
        # through the runner: an egress off that exits 0 without its line fails, and as the gate it stops the rest
        off = [s for s in verify.suite("linux", "opk-2404", "im-heic", APP, self.BASE) if s.label == verify.EGRESS_OFF]
        steps = [off[0], verify.Step("a", ("a",)), off[1]]
        rows = verify.run_steps(steps, "opk-2404/im-heic", "a" * 40, scratch_dir(self), lambda s: (0, "", 0.1))
        self.assertEqual(rows, [("失败", "缺少输出：^PASS egress off"), ("没跑", "前置步骤失败：" + verify.EGRESS_OFF),
                                ("失败", "缺少输出：^PASS egress off")])

    def test_image_suite_is_the_whole_linux_list_in_its_config(self):  # PP-9
        def role(label):  # what a step does, without the image configuration it does it in
            label = re.sub(r"^(tests/linux/vm\.sh provision \S+) .*", r"\1", label)
            label = re.sub(r"^(python3 -I tests/linux/checks\.py imagestate) \S+", r"\1", label)
            return re.sub(r"^(bun tests/image-linux\.ts) .*", r"\1", label)

        own = ["bun run linux:cli"]  # the two steps only the image suite has
        for vm, config, name in verify.matrix():
            if name != "image":
                continue
            image = verify.suite("image", vm, config, APP, self.BASE)
            linux = verify.suite("linux", vm, config, APP, self.BASE)  # the Linux list in this configuration
            extra = own + ["python3 -I tests/linux/checks.py fact imagemagick --vm " + vm]
            # the same steps, expectations, whitelisted skips and needs included, in the same order, plus its own two
            self.assertEqual([s for s in image if s.label not in extra], linux, (vm, config))
            self.assertEqual(sorted(s.label for s in image if s.label in extra), sorted(extra), (vm, config))
            full = verify.suite("linux", vm, verify.FULL[vm], APP, self.BASE)
            self.assertLessEqual({role(s.label) for s in full}, {role(s.label) for s in image}, (vm, config))
            self.assertIn("bun run privacy:test", [s.label for s in image])  # carried along from QA_DESCRIBED
            labels = [s.label for s in image]
            self.assertLess(max(labels.index(l) for l in extra), len(labels) - 3)  # before the closing three steps

    def test_linux_suites_check_the_tracked_files_again_at_the_end(self):  # PP-20
        manifest = ("python3", "-I", "tests/linux/checks.py", "manifest", "-")
        for platform, steps in self.vm_suites():
            again = [i for i, s in enumerate(steps) if s.argv == manifest]
            if platform.endswith(("/facts", "/systemd")):
                self.assertEqual(len(again), 1, platform)
                continue
            self.assertEqual(len(again), 2, platform)
            gate, last = steps[again[0]], steps[again[1]]
            self.assertTrue(gate.gate)
            self.assertFalse(last.gate or last.always)
            self.assertNotEqual(last.label, gate.label)  # its own row in the results
            self.assertEqual((last.stdin, last.expects, last.where), ("manifest", (r"^PASS manifest",), "target"))
            tests = [i for i, s in enumerate(steps) if s.where == "target" and s.egress_state is None]
            self.assertEqual(tests[-2:], [again[1], len(steps) - 2], platform)  # after the last test, then the wait
            self.assertEqual(verify.classify(0, "PASS manifest：283 个跟踪文件逐字节一致\n", last), ("通过", ""))
            self.assertEqual(verify.classify(1, "FAIL manifest：OMP-Pocket.html 内容不同\n", last)[0], "失败")

    def test_six_phone_suites_run_on_linux_with_their_lines(self):  # PP-21
        six = ["bun run " + n for n in "native:mobile mac:browser duo:identity duo:reopen browser browser:webkit".split()]
        self.assertEqual(sorted(verify.BROWSER_PASS), sorted(six))
        mac = {s.label: s for s in verify.suite("mac", "mac", None, APP, self.BASE)}
        for label in six:
            self.assertIn(label, verify.LINUX_SUITE)
            self.assertNotIn(label, verify.LINUX_NOT_RUN)
            source, lines = verify.BROWSER_PASS[label]
            text = (APP / source).read_text()
            self.assertIn(source, json.loads((APP / "package.json").read_text())["scripts"][label[8:]])
            for line in lines:
                self.assertIn(line.split(" ", 1)[1] if line.startswith(("webkit ", "chromium ")) else line, text)
            for vm, config, name in verify.matrix():
                step = {s.label: s for s in verify.suite(name, vm, config, APP, self.BASE)}[label]
                said = "".join(line + "\n" for line in lines)
                self.assertEqual(verify.classify(0, said, step), ("通过", ""), (label, vm, config))
                for i in range(len(lines)):  # each line is asserted
                    gone = "".join(line + "\n" for j, line in enumerate(lines) if j != i)
                    self.assertEqual(verify.classify(0, gone, step)[0], "失败", (label, lines[i]))
            self.assertEqual((mac[label].expects, mac[label].needs), ((), ()))  # the Mac suite is as it was
        self.assertEqual(len(verify.BROWSER_PASS["bun run native:mobile"][1]), 8)
        self.assertIn("webkit PASS plus launches exactly one Mac host, /skills discovery, /skill:, default private alias "
                      "denied, /skill code-review via normal OMP prompts", verify.BROWSER_PASS["bun run native:mobile"][1])
        need = {s.label: s.needs for s in verify.suite("linux", "opk-2204", "im", APP, self.BASE)}
        self.assertEqual(need["bun run browser"], ("playwright chromium",))
        self.assertEqual(need["bun run browser:webkit"], ("playwright webkit",))
        for label in six[:4]:
            self.assertEqual(need[label], verify.BROWSER_GATES)

    def test_review_vault_reason_says_what_the_suite_does(self):  # M18a-R2
        self.assertEqual(verify.LINUX_NOT_RUN["bun run review:vault"],
                         "不启动 Pocket 服务和 OMP：主机上只执行一次 bun build，其余在两个浏览器里用本地存储完成，请求全部由测试拦下")
        text = (APP / "tests/review-vault.mjs").read_text()
        self.assertEqual(text.count("execFileSync("), 1)
        self.assertIn('"bun",\n  ["--no-env-file", "build", "web/review-vault.ts"', text)
        self.assertIn("for (const engine of [webkit, chromium])", text)
        self.assertIn('await c.route("**/*", ', text)
        self.assertIn("return r.abort();", text)
        for word in ("spawn", "fixture", "preview.ts", "omp-pocket\"", "fetch("):
            self.assertNotIn(word, text)

    def test_the_last_count_waits_for_the_daemons_of_omp(self):  # PP-22 (the place of the step)
        wait = "python3 -I tests/linux/verify.py omp-gone"
        for platform, steps in self.vm_suites():
            labels = [s.label for s in steps]
            self.assertEqual(labels.count(wait), 1, platform)
            step = steps[labels.index(wait)]
            self.assertEqual(labels.index(wait), len(steps) - 2, platform)  # just before egress off: the last count
            self.assertEqual((step.where, step.egress_state, step.gate, step.always), ("target", None, False, False))
            self.assertGreaterEqual(step.timeout, 120 + 10)
            targets = [i for i, s in enumerate(steps) if s.where == "target" and s.egress_state is None]
            self.assertEqual(targets[-1], len(steps) - 2, platform)  # after the last target step
            self.assertIn("上一步", step.note)
            self.assertEqual(verify.classify(0, "PASS omp-gone：等了 3.1 秒，这些进程都已退出：pid 7 /tmp/opk-a/omp x\n",
                                             step), ("通过", ""))
            self.assertEqual(verify.classify(1, "FAIL omp-gone：等了 120.2 秒还没退出：pid 7 /tmp/opk-a/omp x\n",
                                             step)[0], "失败")
        # the count after the wait covers it, and the row says what the counts of the other steps may hold
        steps = [verify.Step(verify.EGRESS_ON, ("on",), gate=True, egress_state=True), verify.Step("bun run a", ("a",)),
                 [s for s in verify.suite("facts", "opk-2404", None, APP, self.BASE) if s.label == wait][0]]
        counts = iter([(0, 0, ""), (1, 0, "DST=1.1.1.1")])
        rows = verify.run_steps(steps, "opk-2404/facts", "a" * 40, scratch_dir(self), lambda s: (0, "PASS omp-gone：x\n", 0.1),
                                egress=lambda: next(counts))
        self.assertEqual(rows[2], ("失败", "用时 0s；" + steps[2].note + "；尝试联网 1 次：DST=1.1.1.1"))

    def test_omp_gone_names_a_daemon_whose_binary_is_gone(self):  # PP-22, LAB-5 (a stand-in, not a real OMP)
        root = scratch_dir(self)
        binary = root / "opk-x1Yz9Q" / "omp"
        bun = shutil.which("bun")
        self.assertIsNotNone(bun)

        def stand_in(ms):
            """Like the fixture's OMP daemon: started as <root>/opk-*/omp; deletes its own binary and directory while
            it runs (on Linux its /proc/<pid>/exe then reads '<path> (deleted)'), then lives `ms` more milliseconds."""
            binary.parent.mkdir()
            shutil.copy2(bun, binary)
            code = "const f=require('fs');f.rmSync(process.execPath);f.rmdirSync(require('path').dirname(process.execPath));"
            proc = subprocess.Popen([str(binary), "-e", code + "setTimeout(()=>{},%d)" % ms], start_new_session=True)
            self.addCleanup(proc.wait)
            self.addCleanup(kill_quietly, proc.pid)
            deadline = time.monotonic() + 10
            while binary.parent.exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertFalse(binary.parent.exists())  # the binary is gone; the process is still there
            self.assertIsNone(proc.poll())
            return proc

        stays = stand_in(60000)
        self.assertEqual([p for p, _ in verify.omp_left(str(root))], [stays.pid])
        self.assertEqual(verify.omp_left(str(root / "elsewhere")), [])
        ok, note = verify.wait_omp_gone(1.5, str(root), poll=0.1)
        self.assertFalse(ok)
        self.assertRegex(note, r"^等了 1\.\d 秒还没退出：pid %d %s" % (stays.pid, re.escape(str(binary))))
        kill_quietly(stays.pid)
        stays.wait()
        goes = stand_in(1000)  # one that leaves by itself after a second: the step waits for it and names it
        ok, note = verify.wait_omp_gone(30, str(root), poll=0.1)
        self.assertTrue(ok, note)
        self.assertRegex(note, r"^等了 [0-9.]+ 秒，这些进程都已退出：pid %d %s" % (goes.pid, re.escape(str(binary))))
        self.assertEqual(verify.wait_omp_gone(1, str(root)), (True, "没有 %s/opk-*/omp 的进程，不用等" % root))

    def boot_steps(self, vm):
        return verify.suite("systemd", vm, None, APP, self.BASE)

    def boot_labels(self, vm, scenario):
        """RUN-N1: the restart and the first command of a boot scenario, labelled as that scenario's own."""
        return ("limactl restart %s # %s" % (vm, scenario), "tests/linux/vm.sh run %s -- true # %s" % (vm, scenario))

    def test_only_keeps_what_each_boot_check_needs(self):  # LAB-2a (a)；RUN-N1 (3)：各场景自己的标签
        for vm in verify.VMS:
            steps = self.boot_steps(vm)
            for only in [re.escape(s.label) + "$" for s in steps] + ["linger-boot", "boot", "check", "-boot-", "."]:
                kept = [s.label for s in verify._select(steps, only)]
                for i, label in enumerate(kept):
                    if not label.endswith("-boot-check --vm " + vm):
                        continue
                    scenario = label.split()[-3][: -len("-check")]
                    restart, first = self.boot_labels(vm, scenario)
                    self.assertIn(label.replace("-boot-check", "-boot-prepare"), kept[:i], (only, label))
                    prepare = kept.index(label.replace("-boot-check", "-boot-prepare"))
                    before = kept[prepare:i]
                    self.assertIn(restart, before, (only, label))
                    self.assertIn(first, before[before.index(restart):], (only, label))
            kept = [s.label for s in verify._select(steps, "linger-boot")]
            check = "sudo -n python3 -I tests/linux/checks.py systemd %s --vm " + vm
            labels = set(self.boot_labels(vm, "linger-boot") + self.boot_labels(vm, "nolinger-boot"))
            self.assertEqual([l for l in kept if l in labels or "boot" in l], [
                check % "linger-boot-prepare", *self.boot_labels(vm, "linger-boot"), check % "linger-boot-check",
                check % "nolinger-boot-prepare", *self.boot_labels(vm, "nolinger-boot"), check % "nolinger-boot-check",
            ])
            for step in steps:  # the argv stays the command itself; only the label carries the scenario
                if step.label in labels:
                    self.assertEqual(step.argv, tuple(shlex.split(step.label.split(" # ")[0])), step.label)

    def test_a_boot_check_after_a_failed_restart_is_not_run(self):  # LAB-2a (b)；RUN-N1 (3)
        vm = "opk-2404"
        check = "sudo -n python3 -I tests/linux/checks.py systemd %s --vm " + vm
        steps = [dataclasses.replace(s, expects=(), last_line=None) for s in self.boot_steps(vm)]
        for scenario, other in (("linger-boot", "nolinger-boot"), ("nolinger-boot", "linger-boot")):
            for bad in self.boot_labels(vm, scenario):
                ran = []

                def execute(step):
                    ran.append(step.label)
                    return (1 if step.label == bad else 0, "x\n", 0.1)

                rows = dict(zip([s.label for s in steps], verify.run_steps(steps, vm + "/systemd", "a" * 40,
                                                                          scratch_dir(self), execute)))
                self.assertNotIn(check % (scenario + "-check"), ran, bad)
                self.assertEqual(rows[check % (scenario + "-check")], ("没跑", "前置步骤失败：" + bad), bad)
                self.assertIn(check % (other + "-check"), ran, bad)  # the other scenario's own restart passed
                self.assertEqual(rows[check % (other + "-check")][0], "通过", bad)

    def suites_with_the_mac(self):
        return self.vm_suites() + [("mac", verify.suite("mac", "mac", None, APP, self.BASE))]

    def test_a_label_occurs_twice_only_in_steps_every_selection_holds(self):  # RUN-N1 (1)
        for platform, steps in self.suites_with_the_mac():
            seen = {}
            for step in steps:
                seen.setdefault(step.label, []).append(step)
            for label, same in seen.items():
                if len(same) > 1:
                    self.assertTrue(all(s.gate or s.always for s in same), (platform, label))

    def test_a_rerun_of_the_second_boot_scenario_clears_its_own_restart(self):  # RUN-N1 (2)
        vm = "opk-2404"
        platform = vm + "/systemd"
        steps = [dataclasses.replace(s, expects=(), last_line=None) for s in self.boot_steps(vm)]
        restarts = [i for i, s in enumerate(steps) if s.argv[:2] == ("limactl", "restart")]
        self.assertEqual(len(restarts), 2)
        out = scratch_dir(self)
        second = steps[restarts[1]]
        verify.run_steps(steps, platform, "a" * 40, out, lambda s: (1 if s is second else 0, "x\n", 0.1))
        verify.run_steps(verify._select(steps, "nolinger-boot-check"), platform, "a" * 40, out,
                         lambda s: (0, "x\n", 0.1))
        counts = verify.merge(out)
        rows = [line.split("\t") for line in (out / "results.tsv").read_text().splitlines()[1:]]
        mine = [r for r in rows if r[0] in (steps[restarts[0]].label, second.label)]
        self.assertEqual([r[3] for r in mine], ["通过", "通过"])
        self.assertEqual([r[0] for r in mine], [steps[restarts[0]].label, second.label])
        self.assertRegex(mine[0][4], r"^用时 0s$")
        summary = (out / "summary.md").read_text()
        reruns = summary.split("\n## 重跑过的命令\n", 1)[1].split("\n## ", 1)[0].splitlines()
        self.assertIn("- %s（%s）第 1 次失败：退出码 1；末行：x；第 2 次通过" % (second.label, platform), reruns)
        self.assertFalse([r for r in reruns if steps[restarts[0]].label + "（" in r], reruns)
        self.assertEqual((counts["失败"], counts["没跑"]), (0, 0))

    def test_every_selection_keeps_the_wait_for_the_daemons(self):  # RUN-O1
        for platform, steps in self.vm_suites():
            for step in steps:
                kept = [s.label for s in verify._select(steps, re.escape(step.label))]
                self.assertEqual(kept.count(verify.OMP_GONE), 1, (platform, step.label))
                self.assertEqual(kept[-2:], [verify.OMP_GONE, verify.EGRESS_OFF], (platform, step.label))
        mac = verify.suite("mac", "mac", None, APP, self.BASE)
        self.assertNotIn(verify.OMP_GONE, [s.label for s in mac])
        for step in mac:  # the Mac suite has no such step: its selections are what they were
            kept = verify._select(mac, re.escape(step.label))
            rx = re.compile(re.escape(step.label))
            self.assertEqual(kept, [s for s in mac if rx.search(s.label) or s.gate or s.always or
                                    any(s.label in t.needs for t in mac if rx.search(t.label))], step.label)
        for only, size in (("kill9", 14), ("backoff", 14)):  # waverunner's evidence: 13 each, before the wait was kept
            self.assertEqual(len(verify._select(self.boot_steps("opk-2404"), only)), size, only)
        steps = [dataclasses.replace(s, expects=(), last_line=None) for s in self.boot_steps("opk-2404")]
        kept = verify._select(steps, "kill9")
        gate = kept[0].label
        rows = verify.run_steps(kept, "opk-2404/systemd", "a" * 40, scratch_dir(self),
                                lambda s: (1 if s.label == gate else 0, "x\n", 0.1))
        wait = [s.label for s in kept].index(verify.OMP_GONE)
        self.assertEqual(rows[wait], ("没跑", "前置步骤失败：" + gate))

    def test_a_refused_merge_drops_the_summary_of_an_earlier_one(self):  # VM-O1
        a, b = "a" * 40, "b" * 40
        out = scratch_dir(self) / ("2026-12-17-" + a[:12])
        self.runs(out, {"mac.tsv": [("bun run check", "mac", a, "通过", "用时 9s")]})
        (out / "logs").mkdir()
        (out / "logs/01-bun-run-check.log").write_text("ok\n")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 1)  # the other platforms have no results
        self.assertTrue((out / "summary.md").is_file() and (out / "results.tsv").is_file())
        self.runs(out, {"opk-2404_noim.tsv": [("bun run check", "opk-2404/noim", b, "通过", "用时 9s")]})
        kept = {p: p.read_bytes() for p in (out / "runs").iterdir()} | {out / "logs/01-bun-run-check.log": b"ok\n"}
        with contextlib.redirect_stderr(io.StringIO()) as said, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 2)
        self.assertFalse((out / "summary.md").exists() or (out / "results.tsv").exists())
        *error, dropped = said.getvalue().splitlines()
        self.assertIn("summary.md", dropped)
        self.assertIn("results.tsv", dropped)
        self.assertEqual({p: p.read_bytes() for p in kept}, kept)  # the runs files and the logs are as they were
        self.assertEqual(sorted((out / "runs").iterdir()), sorted(p for p in kept if p.parent.name == "runs"))
        with contextlib.redirect_stderr(io.StringIO()) as said, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verify.main(["merge", "--out", str(out)]), 2)  # nothing left to remove: nothing said of it
        self.assertEqual(said.getvalue().splitlines(), error)


class VmChecks(unittest.TestCase):
    def test_check_names(self):
        self.assertEqual(checks.FACTS, ("preconditions", "lsof", "lsof-missing", "pane-pid", "ps-locale", "bun-enoent", "copy-exec", "imagemagick", "photo-orient", "photo-limit"))
        self.assertEqual(checks.SYSTEMD[0], "prepare")
        self.assertEqual(checks.SYSTEMD[-1], "cleanup")
        self.assertEqual(len(checks.SYSTEMD), 18)
        self.assertEqual(checks.SYSTEMD[4:7], ("restart-keeps-native", "stop-timing", "kill9"))
        r = subprocess.run([sys.executable, "-I", str(APP / "tests/linux/checks.py"), "fact", "nope", "--vm", "opk-2404"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("未知检查：nope", r.stderr)

    def test_checks_write_no_bytecode(self):
        # The runner starts checks.py as root inside the synced tree; a root-owned __pycache__ left there makes the next
        # tests/linux/vm.sh sync fail to remove the old tree (the 17b rehearsal on opk-2404).
        tree = scratch_dir(self) / "linux"
        tree.mkdir()
        for name in ("checks.py", "verify.py"):
            shutil.copy2(APP / "tests/linux" / name, tree / name)
        r = subprocess.run([sys.executable, "-I", str(tree / "checks.py"), "fact", "nope", "--vm", "opk-2404"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertEqual(sorted(p.name for p in tree.iterdir()), ["checks.py", "verify.py"])
        # pinslab R7：只有当脚本运行时才不写字节码；导入 checks 的解释器（linux:cli）保持原样
        r = subprocess.run([sys.executable, "-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import checks; "
                            "print(sys.dont_write_bytecode)", str(tree)], capture_output=True, text=True,
                           cwd=scratch_dir(self))
        self.assertEqual((r.returncode, r.stdout), (0, "False\n"), r.stderr)

    def test_setup_constants_match_tests_setup_py(self):
        src = (APP / "tests/setup.py").read_text()
        self.assertIn('DUMMY = "eyJ" + "x" * 90', src)
        self.assertEqual(checks.DUMMY, "eyJ" + "x" * 90)
        self.assertIn('HOST = "' + checks.HOST + '"', src)
        for prompt in checks.SETUP_PROMPTS:
            self.assertIn('"' + prompt + '"', src)
        self.assertEqual(
            checks.SETUP_INPUTS,
            (checks.HOST, "desk-team", "reader@example.invalid", "a" * 64, "y", checks.DUMMY, "yes"),
        )
        self.assertEqual(str(checks.OPK_REPO), "/home/opk/pocket 50% $x")

    def test_blob_id_and_manifest(self):
        repo = scratch_dir(self) / "仓库 a"
        repo.mkdir()

        def git(*a):
            return subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True).stdout

        git("init", "-q")
        (repo / "说明 a.txt").write_text("一\n")
        (repo / "run.sh").write_text("#!/bin/sh\n")
        (repo / "run.sh").chmod(0o755)
        (repo / "gone.txt").write_text("x")
        (repo / "link").symlink_to("说明 a.txt")
        git("add", "说明 a.txt", "run.sh", "gone.txt", "link")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "a")
        manifest = git("ls-files", "-s", "-z")
        self.assertEqual(checks.manifest_check(manifest, repo), [])
        for p in ("说明 a.txt", "run.sh"):
            self.assertEqual(checks.blob_id(repo / p), git("hash-object", p).decode().strip())
        (repo / "说明 a.txt").write_text("二\n")
        (repo / "run.sh").chmod(0o644)
        (repo / "gone.txt").unlink()
        self.assertEqual(
            sorted(checks.manifest_check(manifest, repo)),
            [("content", "说明 a.txt"), ("missing", "gone.txt"), ("mode", "run.sh")],
        )

    def test_egress_rules_and_counts(self):
        self.assertEqual(
            checks.egress_rules([501]),
            [
                ["-N", "OPK_EGRESS"],
                ["-I", "OUTPUT", "1", "-j", "OPK_EGRESS"],
                ["-A", "OPK_EGRESS", "-o", "lo", "-p", "udp", "--dport", "53", "-m", "owner", "--uid-owner", "501",
                 "-j", "LOG", "--log-prefix", "opk-dns "],
                ["-A", "OPK_EGRESS", "-o", "lo", "-p", "tcp", "--syn", "--dport", "53", "-m", "owner", "--uid-owner",
                 "501", "-j", "LOG", "--log-prefix", "opk-dns "],  # PP-8：经 TCP 的问题也计入，每个连接一次
                ["-A", "OPK_EGRESS", "-o", "lo", "-j", "RETURN"],
                ["-A", "OPK_EGRESS", "-m", "owner", "--uid-owner", "501", "-j", "LOG", "--log-prefix", "opk-egress ",
                 "--log-uid"],
                ["-A", "OPK_EGRESS", "-m", "owner", "--uid-owner", "501", "-j", "REJECT"],
            ],
        )
        self.assertEqual(len(checks.egress_rules([501, 1001])), 11)
        listing = (
            "Chain OPK_EGRESS (1 references)\n"
            "    pkts      bytes target     prot opt in     out     source               destination\n"
            '       2      120 LOG        17   --  *      lo      0.0.0.0/0            0.0.0.0/0            udp dpt:53 owner UID match 501 LOG flags 0 level 4 prefix "opk-dns "\n'
            '       1       60 LOG        6    --  *      lo      0.0.0.0/0            0.0.0.0/0            tcp dpt:53 flags:0x17/0x02 owner UID match 501 LOG flags 0 level 4 prefix "opk-dns "\n'
            "      40     2400 RETURN     0    --  *      lo      0.0.0.0/0            0.0.0.0/0\n"
            '       3      180 LOG        0    --  *      *       0.0.0.0/0            0.0.0.0/0            owner UID match 501 LOG flags 8 level 4 prefix "opk-egress "\n'
            "       3      180 REJECT     all  --  *      *       0.0.0.0/0            0.0.0.0/0            owner UID match 501 reject-with icmp-port-unreachable\n"
        )
        self.assertEqual(checks.egress_counts(listing), (3, 3))
        named = (  # 修复轮 R6：新的 iptables 在 prot 列写名字（udp、all），计数不看这一列
            "Chain OPK_EGRESS (1 references)\n"
            "    pkts      bytes target     prot opt in     out     source               destination\n"
            '       4      240 LOG        udp  --  *      lo      0.0.0.0/0            0.0.0.0/0            udp dpt:53 owner UID match 501 LOG flags 0 level 4 prefix "opk-dns "\n'
            '       2      120 LOG        tcp  --  *      lo      0.0.0.0/0            0.0.0.0/0            tcp dpt:53 flags:0x17/0x02 owner UID match 501 LOG flags 0 level 4 prefix "opk-dns "\n'
            "      40     2400 RETURN     all  --  *      lo      0.0.0.0/0            0.0.0.0/0\n"
            '       5      300 LOG        all  --  *      *       0.0.0.0/0            0.0.0.0/0            owner UID match 501 LOG flags 8 level 4 prefix "opk-egress "\n'
            "       5      300 REJECT     all  --  *      *       0.0.0.0/0            0.0.0.0/0            owner UID match 501 reject-with icmp-port-unreachable\n"
        )
        self.assertEqual(checks.egress_counts(named), (5, 6))

    def test_backoff_gaps(self):
        self.assertEqual(checks.BACKOFF, (5, 10, 20, 40, 60, 60))
        self.assertEqual(checks.start_gaps(1000, [1005, 1015, 1035, 1075, 1135, 1196]), [5, 10, 20, 40, 60, 61])
        self.assertTrue(checks.gaps_ok([5, 10, 20, 40, 60, 61]))
        self.assertFalse(checks.gaps_ok([5, 5, 5, 5, 5, 5]))
        self.assertFalse(checks.gaps_ok([5, 10, 20, 40, 60]))  # 不足六次也不算

    def test_exec_argv(self):  # pinslab CV1：opk-2604 上 systemctl --user show -p ExecStart --value 打印的原样一行
        show = (
            "{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 -I /home/opk/pocket 50% $$x/scripts/pocket.py serve ;"
            " ignore_errors=no ; start_time=[Thu 2026-12-17 08:07:32 CST] ; stop_time=[n/a] ; pid=5889 ; code=(null) ;"
            " status=0/0 }"
        )
        self.assertEqual(checks.exec_argv(show), "/usr/bin/python3 -I /home/opk/pocket 50% $$x/scripts/pocket.py serve")

    def test_redact(self):
        self.assertEqual(checks.redact("本机一次性地址，有效两分钟，不要转发"), "本机一次性地址，有效两分钟，不要转发")
        self.assertEqual(checks.redact("http://127.0.0.1:43123/#pair=abc"), "<地址已隐去>")

    def test_fake_cloudflared(self):
        fake = APP / "tests/linux/fake-cloudflared"
        self.assertEqual(stat.S_IMODE(fake.stat().st_mode) & 0o111, 0o111)
        home = scratch_dir(self) / "home dir"
        home.mkdir()
        (home / "tunnel.token").write_text(checks.DUMMY)
        env = {"HOME": str(home), "PATH": "/usr/bin:/bin"}
        self.assertEqual(subprocess.run([fake, "--version"], capture_output=True, text=True).stdout, "offline test connector\n")
        self.assertEqual(subprocess.run([fake, "tunnel", "run", "--help"], capture_output=True, text=True).stdout, "--token-file\n")
        args = [str(fake), "tunnel", "--config", str(home / "connector.yml"), "--no-autoupdate",
                "--pidfile", str(home / "connector.pid"), "--grace-period", "2s", "run",
                "--token-file", str(home / "tunnel.token")]
        p = subprocess.Popen(args, cwd=home, env=env)
        try:
            deadline = time.monotonic() + 5
            while not (home / "connector.pid").exists():
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.05)
            self.assertEqual((home / "connector.pid").read_text().strip(), str(p.pid))
            shown = subprocess.run(["ps", "-o", "command=", "-p", str(p.pid)], capture_output=True, text=True).stdout
            self.assertIn("--config " + str(home / "connector.yml"), shown)
            p.terminate()
            self.assertEqual(p.wait(3), 0)
        finally:
            if p.poll() is None:
                p.kill()
        (home / "connector.pid").unlink()
        (home / "fake-mode").write_text("fail\n")
        self.assertEqual(subprocess.run(args, cwd=home, env=env).returncode, 1)
        self.assertFalse((home / "connector.pid").exists())
        self.assertEqual(len((home / "fake-starts").read_text().split()), 2)
        self.assertEqual(subprocess.run(args, cwd=home, env={**env, "TUNNEL_TOKEN": "x"}).returncode, 2)

    def setup_py_fake(self):
        tree = ast.parse((APP / "tests/setup.py").read_text())
        texts = [
            n.args[0].value
            for n in ast.walk(tree)
            if isinstance(n, ast.Call)
            and isinstance(n.func, ast.Attribute)
            and n.func.attr == "write_text"
            and isinstance(n.func.value, ast.Name)
            and n.func.value.id == "cf"
            and n.args
            and isinstance(n.args[0], ast.Constant)
            and str(n.args[0].value).startswith("#!/bin/sh")
        ]
        self.assertEqual(len(texts), 1, "tests/setup.py 里的假 cloudflared 应恰好一份")
        f = scratch_dir(self) / "setup-cloudflared"
        f.write_text(texts[0])
        f.chmod(0o700)
        return f

    def test_fake_cloudflared_agrees_with_the_setup_py_fake(self):
        def outcome(fake, case):
            home = scratch_dir(self) / "home dir"
            home.mkdir()
            if case != "no-token":
                (home / "tunnel.token").write_text(checks.DUMMY)
            env = {"HOME": str(home), "PATH": "/usr/bin:/bin", **({"TUNNEL_TOKEN": "x"} if case == "env-token" else {})}
            token = home / ("other.token" if case == "other-token" else "tunnel.token")
            argv = {
                "version": [str(fake), "--version"],
                "help": [str(fake), "tunnel", "run", "--help"],
            }.get(case, [str(fake), "tunnel", "--config", str(home / "connector.yml"), "--no-autoupdate",
                         "--pidfile", str(home / "connector.pid"), "--grace-period", "2s", "run", "--token-file", str(token)])
            cwd = home.parent if case == "not-home" else home
            if case != "run":
                r = subprocess.run(argv, cwd=cwd, env=env, capture_output=True, text=True, timeout=10)
                return r.returncode, r.stdout
            p = subprocess.Popen(argv, cwd=cwd, env=env)
            try:
                deadline = time.monotonic() + 5
                while not (home / "connector.pid").exists() or not (home / "connector.pid").read_text().strip():
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.05)
                same_pid = (home / "connector.pid").read_text().strip() == str(p.pid)
                return same_pid, (home / "args").read_text().replace(str(home), "<HOME>")
            finally:
                p.terminate()  # 两份对 SIGTERM 的反应本来就不同（见 Task 18 的 HANDOFF），这里不比
                p.wait(5)

        ours, theirs = APP / "tests/linux/fake-cloudflared", self.setup_py_fake()
        for case in ("version", "help", "not-home", "env-token", "no-token", "other-token", "run"):
            self.assertEqual(outcome(ours, case), outcome(theirs, case), case)
        self.assertEqual(outcome(ours, "env-token"), (2, ""))
        self.assertEqual(outcome(ours, "run")[0], True)

    def test_image_limits_are_read_as_pairs(self):
        r = subprocess.run(["bun", "-e", checks.LIMITS_JS], cwd=APP, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        pairs = checks.limit_pairs(json.loads(r.stdout))
        self.assertEqual(sorted(n for n, _ in pairs), sorted(checks.LIMIT_NAMES))
        self.assertEqual(checks.limit_pairs([["thread", "2"]]), [("thread", "2")])
        flat = ["-limit", "memory", "256MiB", "-limit", "map", "512MiB"]
        for bad in ([], flat, [["-limit", "memory", "256MiB"]], [["colors", "9"]], [["memory", ""]], [["time", "10"]] * 2):
            with self.assertRaises(ValueError):  # 形状不对就报错，不会错位着读
                checks.limit_pairs(bad)

    def test_photo_limit_judges_the_corrected_boundary(self):  # 笔记 ¶23：正好 16000 的能转，16001 被拒
        self.assertEqual(
            [(name, size) for name, size, _ in checks.PHOTO_LIMIT],
            [("ok.png", (15999, 20)), ("wide.png", (16000, 20)), ("tall.png", (20, 16000)),
             ("wide-16001.png", (16001, 20)), ("tall-16001.png", (20, 16001)),
             # pinslab C2：手机发的 JPEG 也量这条边，判据与 PNG 相同
             ("wide.jpg", (16000, 20)), ("tall.jpg", (20, 16000)),
             ("wide-16001.jpg", (16001, 20)), ("tall-16001.jpg", (20, 16001))],
        )
        self.assertEqual([want for _, _, want in checks.PHOTO_LIMIT],
                         [(1600, 2), (1600, 2), (2, 1600), None, None, (1600, 2), (2, 1600), None, None])
        refused = ({"ok": False, "status": 400, "code": "image"}, None)

        def made(size):
            return {"ok": True}, size

        good = {"ok.png": made((1600, 2)), "wide.png": made((1600, 2)), "tall.png": made((2, 1600)),
                "wide-16001.png": refused, "tall-16001.png": refused, "wide.jpg": made((1600, 2)),
                "tall.jpg": made((2, 1600)), "wide-16001.jpg": refused, "tall-16001.jpg": refused}
        said, before, problems = checks.photo_limit_judgement(good)
        self.assertEqual((before, problems), ([], []))
        self.assertEqual(said, ["ok.png 15999×20 转成 1600×2 的 JPEG", "wide.png 16000×20 转成 1600×2 的 JPEG",
                                "tall.png 20×16000 转成 2×1600 的 JPEG", "wide-16001.png 16001×20 抛出 Fault 400 image",
                                "tall-16001.png 20×16001 抛出 Fault 400 image", "wide.jpg 16000×20 转成 1600×2 的 JPEG",
                                "tall.jpg 20×16000 转成 2×1600 的 JPEG", "wide-16001.jpg 16001×20 抛出 Fault 400 image",
                                "tall-16001.jpg 20×16001 抛出 Fault 400 image"])
        for name, value in (("wide.png", refused), ("tall.png", refused),  # 旧判据要的「16000 被拒」现在是缺陷
                            ("tall.png", made((1600, 2))), ("wide.png", made(None)),
                            ("wide-16001.png", made((1600, 2))), ("tall-16001.png", made((2, 1600))),
                            ("tall-16001.png", ({"ok": False, "status": 500, "code": "internal"}, None)),
                            ("wide.jpg", refused), ("tall.jpg", refused), ("tall.jpg", made((1600, 2))),
                            ("wide.jpg", made(None)), ("wide-16001.jpg", made((1600, 2))),
                            ("tall-16001.jpg", made((2, 1600))),
                            ("wide-16001.jpg", ({"ok": False, "status": 500, "code": "internal"}, None))):
            said, before, problems = checks.photo_limit_judgement({**good, name: value})
            self.assertEqual(before, [], name)
            self.assertEqual(len(problems), 1, (name, value))
            self.assertTrue(problems[0].startswith(name + " "), problems)
        for value in (refused, made((1600, 3)), made(None)):  # 对照不成立：后面几步说明不了限额
            said, before, problems = checks.photo_limit_judgement({**good, "ok.png": value})
            self.assertEqual((len(before), problems), (1, []), value)
            self.assertTrue(before[0].startswith("ok.png 15999×20 "), before)

    def test_photo_limit_files_are_written_by_hand(self):  # pinslab C2：python3 自己写 PNG 和基线灰度 JPEG
        for name, (w, h), _ in checks.PHOTO_LIMIT:
            data = checks.photo_limit_file(name, w, h)
            if name.endswith(".jpg"):
                self.assertEqual(data[:3], b"\xff\xd8\xff", name)  # src/attachments.ts 的 sniffImage 认作 jpeg
                self.assertEqual(data[-2:], b"\xff\xd9", name)
                self.assertEqual(checks.jpeg_size(data), (w, h), name)
            else:
                self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n", name)
                self.assertEqual(struct.unpack(">II", data[16:24]), (w, h), name)
        # 标准亮度 Huffman 表（ITU T.81 附录 K 的 K.3、K.5）：DC 的类别 0 是 00，AC 的块结束（EOB）是 1010
        self.assertEqual(sum(checks.DC_LUMINANCE[0]), len(checks.DC_LUMINANCE[1]))
        self.assertEqual((sum(checks.AC_LUMINANCE[0]), len(set(checks.AC_LUMINANCE[1]))), (162, 162))
        dc, ac = checks.huffman_codes(checks.DC_LUMINANCE), checks.huffman_codes(checks.AC_LUMINANCE)
        self.assertEqual((dc[0], dc[11], ac[0x00], ac[0x01], ac[0xF0], ac[0xFA]),
                         ("00", "111111110", "1010", "00", "11111111001", "1111111111111110"))
        # 每个 8×8 块 6 位（00 和 1010），末字节补 1：8×8 是一块，001010 补成 00101011；16000×20 是 2000×3 块，
        # 每四块 24 位正好三个字节 0x28 0xA2 0x8A
        for (w, h), scan in (((8, 8), b"\x2b"), ((16000, 20), b"\x28\xa2\x8a" * 1500)):
            data = checks.jpeg_grey(w, h)
            self.assertEqual(data[data.index(b"\xff\xda") + 10 :], scan + b"\xff\xd9", (w, h))

    def test_systemd_test_user_gets_the_fixtures_dead_proxy(self):  # 笔记 ¶24（修订 ¶12）
        fixture = (APP / "scripts/fixture.ts").read_text()
        self.assertEqual([n for n, _ in checks.DEAD_PROXY], ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"])
        for name, value in checks.DEAD_PROXY:  # fixtureEnv 的值
            self.assertIn('    %s: "%s",\n' % (name, value), fixture)
        # pinslab OOS1：pane-pid 给真 omp 的环境里，代理恰好是这三项
        env = checks.fixture_env(Path("/h"), Path("/h/.omp/agent"))
        self.assertEqual({n: v for n, v in env.items() if checks.PROXY_NAME.match(n)}, dict(checks.DEAD_PROXY))
        host = "http://192.168.5.2:7897"
        etc = 'PATH="/usr/local/sbin:/usr/bin"\nHTTPS_PROXY=%s\nhttp_proxy="%s"\nLANG=C.UTF-8\n' % (host, host)
        self.assertEqual(
            checks.envd_text(etc),
            'PATH="/usr/local/sbin:/usr/bin"\nLANG=C.UTF-8\n'
            "HTTP_PROXY=http://127.0.0.1:1\nHTTPS_PROXY=http://127.0.0.1:1\nNO_PROXY=127.0.0.1,localhost\n",
        )
        plain = {"PATH": "/usr/bin", "LANG": "C.UTF-8", "HTTPS_PROXY": host, "https_proxy": host, "HTTP_PROXY": host}
        mine = {"PATH": "/usr/bin", "LANG": "C.UTF-8", **dict(checks.DEAD_PROXY)}
        self.assertEqual(checks.manager_env_problems(mine, plain, etc), [])
        no_proxy = {n: v for n, v in mine.items() if n in ("PATH", "LANG")}  # ¶12 的旧状态：一个代理变量都没有
        for bad in (
            no_proxy,
            {**mine, "http_proxy": "http://127.0.0.1:1"},  # 小写形式
            {**mine, "ALL_PROXY": "http://127.0.0.1:1"},
            {**mine, "HTTPS_PROXY": host},  # 宿主机的代理地址
            {**mine, "NO_PROXY": "127.0.0.1"},
            {**mine, "EXTRA": "1"},  # 其余变量名不同
            {n: v for n, v in mine.items() if n != "LANG"},
        ):
            self.assertNotEqual(checks.manager_env_problems(bad, plain, etc), [], bad)
        self.assertIn("宿主机的代理地址", "".join(checks.manager_env_problems({**mine, "HTTPS_PROXY": host}, plain, etc)))
        self.assertIn("小写", "".join(checks.manager_env_problems({**mine, "http_proxy": "x"}, plain, etc)))
        self.assertIn("宿主机的代理地址", "".join(checks.manager_env_problems({**mine, "PATH": host}, plain, etc)))

    def test_manual_start_hint_is_the_design_text(self):
        import linux_service  # 任务 14；scripts/ 已在 sys.path 上

        self.assertEqual(linux_service.MANUAL_HINT, "执行 ./omp-pocket stop 再 start 后改由 systemd 管理")  # 设计稿 6.4 原文

    def test_demo_fresh_compares_a_fresh_build_with_the_commit(self):
        repo = scratch_dir(self) / "仓库 a"
        for part in ("web", "src", "scripts"):
            (repo / part).mkdir(parents=True)
        (repo / "web/page.txt").write_text("v1")
        (repo / "src/x.ts").write_text("export {};\n")
        (repo / "scripts/bundle.ts").write_text(  # 与真 bundle.ts 一样，按自己所在的目录找根
            'import { resolve } from "node:path";\n'
            'const root = resolve(import.meta.dir, "..");\n'
            'const page = await Bun.file(resolve(root, "web/page.txt")).text();\n'
            'if ((await Bun.file(resolve(root, "LICENSE")).text()) !== "test notice") throw Error("missing notice");\n'
            'await Bun.write(resolve(root, "OMP-Pocket.html"), "<p>" + page + "</p>");\n'
        )
        (repo / "package.json").write_text("{}\n")
        (repo / "tsconfig.json").write_text("{}\n")
        (repo / "LICENSE").write_text("test notice")
        (repo / "OMP-Pocket.html").write_text("<p>v1</p>")

        def git(*a):
            return subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, text=True).stdout

        git("init", "-q")
        git("add", "web", "src", "scripts", "package.json", "tsconfig.json", "LICENSE", "OMP-Pocket.html")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "a")
        self.assertEqual(checks.demo_fresh(repo), (True, "9 字节，逐字节相同"))
        (repo / "LICENSE").unlink()
        self.assertEqual(checks.demo_fresh(repo), (False, "复建离线演示缺少 LICENSE"))
        (repo / "LICENSE").write_text("test notice")
        (repo / "web/page.txt").write_text("v2")  # 改了源码却没重新生成
        self.assertEqual(
            checks.demo_fresh(repo), (False, "提交的 OMP-Pocket.html 与 web/ 现在的源码不符：执行 bun run demo 并提交")
        )
        self.assertEqual(git("status", "--porcelain"), " M web/page.txt\n")  # 在副本里打包，检出不动
        (repo / "web/page.txt").write_text("v1")
        (repo / "scripts/bundle.ts").write_text('throw new Error("bundle broke");\n')
        ok, note = checks.demo_fresh(repo)
        self.assertFalse(ok)
        self.assertTrue(note.startswith("打包失败，退出码 1："), note)

    LAB = (
        "import sys, time\n"
        "print('" + checks.MAC_LAB_BANNER + "' + (sys.argv[1] if len(sys.argv) > 1 else ''), flush=True)\n"
        "print('本机一次性地址，有效两分钟，不要转发\\nhttp://127.0.0.1:43123/#pair=abc', flush=True)\n"
        "time.sleep(0.1)\n"
        "for line in sys.stdin:\n"
        "    if line.strip() == 'status': print('已配对 false 进程连接 true 消息数 0', flush=True)\n"
        "    if line.strip() == 'check': print('暂未验证写入', flush=True)\n"
        "    if line.strip() == 'quit': break\n"
    )

    def fake_lab(self, banner="", source=None):
        f = scratch_dir(self) / "lab.py"
        f.write_text(source or self.LAB)
        return [sys.executable, "-I", str(f)] + ([banner] if banner else [])

    def test_lab_smoke(self):  # settle=0：假 lab 一开始就读标准输入，不必等 1.5 秒（修复轮 R5）
        # 修复轮 2 N4：check 的等待和地址的等待在这里只给 0.5 秒；真窗口（默认 5 秒）钉在下面这一行
        self.assertEqual(inspect.signature(checks.lab_smoke).parameters["check_wait"].default, 5)
        ok, note = checks.lab_smoke(self.fake_lab(), "darwin", timeout=10, settle=0)
        self.assertTrue(ok, note)
        self.assertEqual(note, "横幅：" + checks.MAC_LAB_BANNER + "；状态行：已配对 false 进程连接 true 消息数 0；check：暂未验证写入")
        self.assertTrue(checks.lab_smoke(self.fake_lab("Linux 无系统沙箱。"), "linux", timeout=10, settle=0)[0])
        self.assertFalse(checks.lab_smoke(self.fake_lab("Linux 无系统沙箱。"), "darwin", timeout=10, settle=0)[0])
        self.assertEqual(checks.lab_smoke(self.fake_lab(), "linux", timeout=10, settle=0),
                         (False, "Linux 上的横幅不对：应为 Mac 原文接「Linux 无系统沙箱。」"))
        self.assertEqual(checks.lab_smoke(self.fake_lab("另加一句。"), "darwin", timeout=10, settle=0), (False, "Mac 上的横幅变了"))
        deaf = self.fake_lab(source=self.LAB.replace("== 'check'", "== 'never'"))
        self.assertEqual(checks.lab_smoke(deaf, "darwin", timeout=10, settle=0, check_wait=0.5),
                         (False, "check 0.5 秒内没有回答"))
        silent = [sys.executable, "-I", "-c", "import time; time.sleep(30)"]
        ok, note = checks.lab_smoke(silent, "linux", timeout=0.5, settle=0)
        self.assertFalse(ok)
        self.assertIn("没有出现本机一次性地址", note)
        # 修复轮 R6：状态行里带地址时，那一行整行隐去，note 里没有地址（这两个假 lab 不等 0.1 秒就读标准输入）
        quick = self.LAB.replace("time.sleep(0.1)\n", "")
        leaky = self.fake_lab(source=quick.replace(
            "print('已配对 false", "print('已配对 http://127.0.0.1:43123/#pair=abc 进程连接 true 消息数 0', flush=True); print('已配对 false"))
        ok, note = checks.lab_smoke(leaky, "darwin", timeout=10, settle=0)
        self.assertTrue(ok, note)
        self.assertNotIn("http", note)
        # 修复轮 R6：lab 退出后留下 pocketlocal/echo-test 进程，判失败
        left = self.fake_lab(source=quick.replace(
            "    if line.strip() == 'quit': break\n",
            "    if line.strip() == 'quit':\n"
            "        import pathlib, subprocess\n"
            "        c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)', 'pocketlocal/echo-test'],\n"
            "                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,\n"
            "                             start_new_session=True)\n"
            "        pathlib.Path(__file__).with_name('left.pid').write_text(str(c.pid))\n"
            "        break\n"))
        result = checks.lab_smoke(left, "darwin", timeout=10, settle=0)
        self.addCleanup(kill_quietly, int(Path(left[2]).with_name("left.pid").read_text()))
        self.assertEqual(result, (False, "退出后留下了测试 OMP 进程"))

    def test_lab_smoke_lets_a_running_lab_shut_down_by_itself(self):  # 修复轮 R2：先关标准输入、发 SIGTERM，再 SIGKILL
        source = (
            "import pathlib, signal, sys, time\n"
            "done = pathlib.Path(__file__).with_name('closed')\n"
            "def close(*_):\n"
            "    time.sleep(0.3)  # closing a fixture takes a while\n"
            "    done.write_text('closed')\n"
            "    sys.exit(0)\n"
            "signal.signal(signal.SIGTERM, close)\n"
            "print('本机一次性地址，有效两分钟，不要转发', flush=True)\n"
            "sys.stdin.read()\n"
            "close()\n"
        )
        lab = self.fake_lab(source=source)
        # lab 冒烟中途出错（这里是被停下），lab 还在运行。修复轮 2 N3：停下由事件触发，不靠钟点：读到地址以后的那次
        # 停顿（settle）抛出 KeyboardInterrupt；假 lab 先装好 SIGTERM 处理，再打印地址
        clock = mock.Mock(wraps=time, sleep=mock.Mock(side_effect=KeyboardInterrupt))
        with mock.patch.object(checks, "time", clock), self.assertRaises(KeyboardInterrupt):
            checks.lab_smoke(lab, "linux", timeout=10, settle=0.5)
        clock.sleep.assert_called_once_with(0.5)
        self.assertTrue(Path(lab[2]).with_name("closed").exists())  # lab 自己收了尾，没有被直接 SIGKILL

    def test_pure_helpers(self):  # pinslab R10：能在 Mac 上跑的纯函数
        self.assertEqual(checks.resource_amount("unlimited"), float("inf"))
        for text, want in (("16KP", 16000), ("32000P", 32000), ("16000", 16000), ("128MB", 128e6),
                           ("256MiB", 256 * 1024**2), ("1.5GiB", 1.5 * 1024**3), ("2KiB", 2048), ("8EiB", 8 * 1024**6)):
            self.assertEqual(checks.resource_amount(text), want, text)
        for bad in ("", "abc", "16 KP", "16XP", "-1"):
            with self.assertRaises(ValueError, msg=bad):
                checks.resource_amount(bad)
        png = checks.png_white(3, 2)
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        chunks, i = [], 8
        while i < len(png):
            (n,), kind = struct.unpack(">I", png[i : i + 4]), png[i + 4 : i + 8]
            data, crc = png[i + 8 : i + 8 + n], png[i + 8 + n : i + 12 + n]
            self.assertEqual(struct.unpack(">I", crc)[0], zlib.crc32(kind + data) & 0xFFFFFFFF, kind)
            chunks.append((kind, data))
            i += 12 + n
        self.assertEqual([kind for kind, _ in chunks], [b"IHDR", b"IDAT", b"IEND"])
        self.assertEqual(struct.unpack(">IIBBBBB", chunks[0][1]), (3, 2, 8, 0, 0, 0, 0))  # 8 位灰度
        self.assertEqual(zlib.decompress(chunks[1][1]), b"\0\xff\xff\xff" * 2)  # 每行：滤波 0，三个白像素
        jpeg = checks.jpeg_grey(33, 9)
        self.assertEqual(checks.jpeg_size(jpeg), (33, 9))
        exif = checks.with_exif(jpeg)
        self.assertEqual(exif[:4], b"\xff\xd8\xff\xe1")
        self.assertEqual(struct.unpack(">H", exif[4:6])[0], len(checks.EXIF_ORIENTATION_6) + 2)
        self.assertEqual(exif[6 : 6 + len(checks.EXIF_ORIENTATION_6)], checks.EXIF_ORIENTATION_6)
        self.assertEqual(exif[6 + len(checks.EXIF_ORIENTATION_6) :], jpeg[2:])
        self.assertEqual(checks.jpeg_size(exif), (33, 9))  # APP1 在 SOF 之前，照样走到 SOF
        with self.assertRaisesRegex(checks.Fail, "底图不是 JPEG"):
            checks.with_exif(png)
        self.assertIsNone(checks.jpeg_size(b"\xff\xd8" + b"\x00" * 20))  # 段头不是 0xFF
        self.assertIsNone(checks.jpeg_size(jpeg[:30]))  # 没有走到 SOF 就完了
        for rgb, want in (((255, 255, 255), "白"), ((200, 200, 200), "白"), ((250, 10, 80), "红"), ((0, 220, 0), "绿"),
                          ((80, 80, 200), "蓝"), ((199, 199, 199), "不明(199, 199, 199)"),
                          ((200, 81, 0), "不明(200, 81, 0)")):
            self.assertEqual(checks.colour(rgb), want, rgb)
        listing = "p123\nf3\nTST=ESTABLISHED\np456\nf9\nTST=LISTEN\npabc\nTST=CLOSE_WAIT\n"
        self.assertEqual(checks.lsof_state(listing, 123), "ESTABLISHED")
        self.assertEqual(checks.lsof_state(listing, 456), "LISTEN")
        self.assertEqual(checks.lsof_state(listing, 789), "（lsof 没有列出它）")
        self.assertEqual(checks.lsof_state("p5\nf1\n", 5), "（lsof 没有列出它）")
        with mock.patch.object(checks, "environ", return_value={"PATH": "/bin", "HOME": "/h", "A": "1"}) as env:
            self.assertEqual(checks.environ_names(42), ["A", "HOME", "PATH"])  # pinslab R9：取自 environ()
        env.assert_called_once_with(42)
        here = scratch_dir(self)
        header = b"\x7fELF\x02\x01\x01" + b"\0" * 11  # e_ident 到 e_type，e_machine 在第 18、19 字节
        for name, data, want in (("le", header + struct.pack("<H", 183) + b"\0" * 60, 183),
                                 ("be", header[:5] + b"\x02" + header[6:] + struct.pack(">H", 62), 62),
                                 ("short", header[:19], None), ("text", b"#!/bin/sh\n" * 10, None)):
            (here / name).write_bytes(data)
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                self.assertEqual(checks.elf_machine(here / name), want, name)
            self.assertEqual([w.category for w in caught], [], name)  # 读完就关上文件，没有 ResourceWarning
        self.assertIsNone(checks.elf_machine(here / "missing"))

    def test_egress_add_composes_the_rules_of_one_uid(self):  # pinslab R10
        tools = ["/usr/sbin/iptables", "/usr/sbin/ip6tables"]
        calls = []

        def run(argv, **_kw):
            calls.append(argv)
            checked = argv[2] == "-C"
            return subprocess.CompletedProcess(argv, 0 if checked and argv[0] in guarded else (1 if checked else 0), "", "")

        guarded = set()
        with mock.patch.multiple(checks, iptables_tools=mock.Mock(return_value=tools),
                                 chain_exists=mock.Mock(return_value=True), run=run):
            self.assertTrue(checks.egress_add(1001))
            owner = ["-m", "owner", "--uid-owner", "1001"]
            log = ["-j", "LOG", "--log-prefix", "opk-dns "]
            udp = ["-o", "lo", "-p", "udp", "--dport", "53", *owner, *log]
            tcp = ["-o", "lo", "-p", "tcp", "--syn", "--dport", "53", *owner, *log]  # PP-8
            want = []
            for tool in tools:
                want += [[tool, "-w", "-C", "OPK_EGRESS", *owner, "-j", "REJECT"],
                         [tool, "-w", "-I", "OPK_EGRESS", "1", *udp],  # 在 -o lo -j RETURN 之前
                         [tool, "-w", "-I", "OPK_EGRESS", "2", *tcp],
                         [tool, "-w", "-A", "OPK_EGRESS", *owner, "-j", "LOG", "--log-prefix", "opk-egress ", "--log-uid"],
                         [tool, "-w", "-A", "OPK_EGRESS", *owner, "-j", "REJECT"]]
            self.assertEqual(calls, want)
            calls.clear()
            guarded.add(tools[1])  # ip6tables 里这个 uid 已经有了：只查不加
            self.assertTrue(checks.egress_add(1001))
            self.assertEqual(calls, want[:5] + want[5:6])
        calls.clear()
        with mock.patch.multiple(checks, iptables_tools=mock.Mock(return_value=tools),
                                 chain_exists=mock.Mock(side_effect=[True, False]), run=run):
            self.assertFalse(checks.egress_add(1001))  # 闸没开：一条规则也不加
        self.assertEqual(calls, [])

    def run_kill9(self, added, said, settled=None):
        """sd_kill9 with every probe of the VM replaced; `added` fake-starts lines come after the kill, and `settled`
        (default: `added`) is what reads after the settle (PP-1)."""
        rpc, lab, old = checks.Proc(11, ["omp", "--mode", "rpc"]), checks.Proc(12, ["omp", "pocketlocal/echo-test"]), \
            checks.Proc(13, ["fake-connector"])
        state = {"killed": False, "settled": False}
        settled = added if settled is None else settled

        def sleep(seconds):
            self.assertEqual(seconds, checks.KILL9_SETTLE)  # the only sleep of the scenario here
            state["settled"] = True

        def kill(pid, sig):
            self.assertEqual((pid, sig), (5000, signal.SIGKILL))
            state["killed"] = True

        def props(*names):
            if not state["killed"]:
                return {"NRestarts": "3"}
            return {"NRestarts": "4", "MainPID": "5001", "ActiveState": "active", "Result": "success"}

        line = "omp-pocket[5001]: 已结束上次遗留的连接器进程。"
        fakes = dict(
            need_up=mock.Mock(), opk_api=mock.Mock(return_value={}), opk_uid=mock.Mock(return_value=1001),
            processes=mock.Mock(return_value=[rpc, lab]), connectors=mock.Mock(return_value=[old]),
            mac_session=mock.Mock(return_value=("P", 4242)), start_time=mock.Mock(return_value=7),
            main_pid=mock.Mock(return_value=5000), props=props,
            fake_starts=lambda: [1, 2] + [3] * (settled if state["settled"] else added if state["killed"] else 0),
            alive=lambda pid, started=None: pid == 4242, connector_state=mock.Mock(return_value="registered"),
            journal=mock.Mock(return_value=["a", line] if said else ["a"]), opk_tmp=mock.Mock(return_value=[]),
        )
        with mock.patch.multiple(checks, **fakes), mock.patch.object(checks.os, "kill", kill), \
                mock.patch.object(checks.time, "sleep", sleep), contextlib.redirect_stdout(io.StringIO()):
            note = checks.sd_kill9("opk-2404")
        self.assertTrue(state["settled"])
        return note

    def test_kill9_wants_exactly_one_new_fake_start(self):  # pinslab R3；PP-1：再等 KILL9_SETTLE 秒后再读一次
        self.assertEqual(checks.KILL9_SETTLE, 8)
        self.assertTrue(self.run_kill9(1, said=True).endswith(
            "旧假连接器已退出，fake-starts 多了一行（2 → 3，再等 8 秒仍为 3）；P 4242 还在、启动时刻不变；/tmp/opk-* 残留 无；"
            "日志里有「已结束上次遗留的连接器进程。」"))
        with self.assertRaisesRegex(checks.Fail, "^fake-starts 多了一行（2 → 3），再等 8 秒后为 4：连接器只该重启一次$"):
            self.run_kill9(1, said=True, settled=2)
        self.assertRegex(self.run_kill9(1, said=False),
                         "；日志里没有「已结束上次遗留的连接器进程。」；旧假连接器的退出：kill 之后 [0-9]+\\.[0-9] 秒的那一轮"
                         "轮询第一次看到它不在$")
        with self.assertRaisesRegex(checks.Fail, "^fake-starts 多了 2 行（2 → 4），应正好多一行：连接器只该重启一次$"):
            self.run_kill9(2, said=True)

    def test_lsof_missing_lists_lsof_after_every_early_failure(self):  # pinslab R4
        here = scratch_dir(self)
        lsof, away = here / "lsof", here / "lsof.opk-away"

        def sudo(*argv, **_kw):
            if argv[:1] == ("mv",):
                os.rename(argv[1], argv[2])
            return subprocess.CompletedProcess(argv, 1 if argv == ("true",) and not sudo_ok else 0, "", "")

        header = "  [结束后 ls -l /usr/bin/lsof /usr/bin/lsof.opk-away]\n"
        for name, files, sudo_ok, message in (
            ("self-heal", [away], True, "^上一次没有把 /usr/bin/lsof 挪回来：已用 sudo -n mv 挪回$"),
            ("no sudo", [lsof], False, "^前置不成立：sudo -n$"),
            ("both", [lsof, away], True, "^前置不成立：/usr/bin/lsof 不在，或 /usr/bin/lsof.opk-away 已经存在$"),
        ):
            with self.subTest(name):
                for f in (lsof, away):
                    f.unlink(missing_ok=True)
                for f in files:
                    f.write_text("lsof")
                with mock.patch.multiple(checks, LSOF=lsof, LSOF_AWAY=away, sudo=sudo), \
                        contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaisesRegex(checks.Fail, message):
                    checks.fact_lsof_missing("opk-2404")
                text = out.getvalue()
                self.assertIn(header, text)
                self.assertIn(str(lsof), text.split(header, 1)[1])  # 列出来的是挪动以后的样子
                self.assertTrue(lsof.exists())

    def test_a_sigterm_waits_until_a_restore_is_done(self):  # pinslab R5
        flag = scratch_dir(self) / "restored"
        self.addCleanup(checks._TERM.update, seen=False, restoring=0, deferred=False)
        self.addCleanup(signal.signal, signal.SIGTERM, signal.signal(signal.SIGTERM, checks._on_term))
        def put_back():
            subprocess.run(["sh", "-c", 'kill -TERM "$PPID"; sleep 0.2; : > "$1"', "sh", str(flag)], check=True)

        for name, wrap in (("restore", lambda: checks.restore("改回", put_back)), ("restoring", None)):
            with self.subTest(name):
                flag.unlink(missing_ok=True)
                checks._TERM.update(seen=False)
                with self.assertRaises(SystemExit) as raised:
                    if wrap:
                        wrap()
                    else:
                        with checks.restoring():  # 恢复进行中收到 SIGTERM：只记下，恢复做完才退出
                            put_back()
                self.assertEqual(raised.exception.code, 143)
                self.assertTrue(flag.exists())
                self.assertEqual(checks._TERM, {"seen": True, "restoring": 0, "deferred": False})
        checks._TERM.update(seen=False)
        with self.assertRaises(SystemExit):  # 不在恢复里：照旧马上退出，finally 接着跑
            os.kill(os.getpid(), signal.SIGTERM)
            time.sleep(5)

    def test_a_failed_restore_is_logged_and_the_first_failure_stays(self):  # pinslab R6
        def fails(*_a, **_kw):
            raise checks.Fail("写不了 fake-mode=ok：只读")

        with contextlib.redirect_stdout(io.StringIO()) as out:
            checks.restore("fake-mode 改回 ok", fails)
        self.assertEqual(out.getvalue(), "  [恢复没有做成：fake-mode 改回 ok]\n    | Fail：写不了 fake-mode=ok：只读\n")
        first = checks.Fail("第 1 步：没有连接器")
        refused = subprocess.CompletedProcess([], 1, "", "chmod: 不允许\n")
        for scenario, fakes, title, why in (
            (checks.sd_stop_timing, dict(one_connector=mock.Mock(side_effect=first), fake_mode=fails),
             "fake-mode 改回 ok", "Fail：写不了 fake-mode=ok：只读"),
            (checks.sd_backoff, dict(one_connector=mock.Mock(side_effect=first), fake_mode=fails),
             "fake-mode 改回 ok", "Fail：写不了 fake-mode=ok：只读"),
            (checks.sd_exit_codes, dict(serve_directly=mock.Mock(side_effect=first),
                                        as_opk=mock.Mock(return_value=refused)),
             "settings.json 改回 600", "Fail：chmod 600 退出码 1：chmod: 不允许"),
        ):
            with self.subTest(scenario.__name__):
                with mock.patch.multiple(checks, need_up=mock.Mock(), **fakes), \
                        contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(checks.Fail) as raised:
                    scenario("opk-2404")
                self.assertIs(raised.exception, first)  # 恢复失败不顶替原来的失败
                self.assertIn("  [恢复没有做成：%s]\n    | %s\n" % (title, why), out.getvalue())
        as_opk = mock.Mock(return_value=subprocess.CompletedProcess([], 0, "", ""))
        with mock.patch.multiple(checks, need_up=mock.Mock(), serve_directly=mock.Mock(side_effect=first), as_opk=as_opk), \
                contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(checks.Fail):
            checks.sd_exit_codes("opk-2404")
        as_opk.assert_called_once_with("chmod", "600", checks.OPK_ROOT / "settings.json")
        self.assertEqual(out.getvalue(), "")  # 恢复做成了：日志里没有多出一段

    def test_linger_boot_prepare_checks_a_new_manager(self):  # pinslab R8；LAB-2b：还记下本次开机编号
        here = scratch_dir(self)
        (here / "linger").write_text("")
        ok = subprocess.CompletedProcess([], 0, "running\n", "")
        recorded = "；本次开机编号 boot-1 已记下"
        for before, after, checked in ((("inactive", ""), ("active", "b1"), True), (("active", "a1"), ("active", "b1"), True),
                                       (("active", "a1"), ("active", "a1"), False)):
            with self.subTest(before=before, after=after):
                env = mock.Mock(return_value="ENV")
                with mock.patch.multiple(checks, LINGER=here / "linger", run=mock.Mock(return_value=ok),
                                         userctl=mock.Mock(return_value=ok), pocket=mock.Mock(return_value=ok),
                                         need_up=mock.Mock(), opk_uid=mock.Mock(return_value=1001), manager_env=env,
                                         manager_instance=mock.Mock(side_effect=[before, after]),
                                         LAB_DIR=here / "lab", boot_id=mock.Mock(return_value="boot-1")):
                    said = checks.sd_linger_boot_prepare("opk-2404")
                self.assertEqual(env.call_count, 1 if checked else 0)
                if checked:
                    self.assertEqual(said, "linger 已开，自启已登记，服务起来了；enable-linger 之前 user@1001 %s，之后起了新的"
                                           "一个：ENV" % (before[0]) + recorded)
                else:
                    self.assertEqual(said, "linger 已开，自启已登记，服务起来了；user@1001 在 enable-linger 前后是同一个"
                                           "（InvocationID a1），没有重新起" + recorded)
                record = here / "lab/linger-boot.boot-id"
                self.assertEqual(record.read_text(), "boot-1\n")
                self.assertEqual((stat.S_IMODE(record.stat().st_mode), stat.S_IMODE((here / "lab").stat().st_mode)),
                                 (0o600, 0o700))

    def test_linger_hint_turns_linger_off_through_one_helper(self):  # pinslab R9：两处关 linger 的做法相同
        here = scratch_dir(self)
        linger = here / "linger"

        def run(argv, **_kw):
            if argv[:2] == ["loginctl", "disable-linger"]:
                linger.unlink(missing_ok=True)
            return subprocess.CompletedProcess(argv, 0, "", "")

        def pocket(*args, **_kw):
            if args == ("autostart", "on"):
                linger.write_text("")  # polkit 放行了
            return subprocess.CompletedProcess(args, 0, "已登记开机自启。\n", "")

        restarted = "disable-linger 后 logind 停了 user@1001，按 prepare 第 8 步重新起（off 要它在运行）"
        for at_start, manager, want in (
            (False, "inactive", ["b：没有提示，linger 文件已经存在（polkit 放行了）", restarted, "ENV"]),
            (False, "active", ["b：没有提示，linger 文件已经存在（polkit 放行了）"]),
            (True, "inactive", ["b：没有提示，linger 文件已经存在（polkit 放行了）",
                                "开始时 linger 已开（前面的 autostart on 经 polkit 开的），先关掉",
                                "关 linger 后 logind 停了 user@1001，按 prepare 第 8 步重新起", "ENV", restarted, "ENV"]),
        ):
            with self.subTest(at_start=at_start, manager=manager):
                if at_start:
                    linger.write_text("")
                env, start = mock.Mock(return_value="ENV"), mock.Mock()
                with mock.patch.multiple(checks, LINGER=linger, run=run, pocket=pocket, need_up=mock.Mock(),
                                         settle_after_disable_linger=mock.Mock(), start_user_manager=start,
                                         user_manager_active=mock.Mock(return_value=manager),
                                         opk_uid=mock.Mock(return_value=1001), manager_env=env):
                    self.assertEqual(checks.sd_linger_hint("opk-2404"), "；".join(want))
                self.assertEqual(start.call_count, want.count("ENV"))
                self.assertEqual(env.call_count, want.count("ENV"))
                self.assertFalse(linger.exists())


    # 以下为修复波 wavechecks 新加（LAB-2b、PP-4/16a、CTRL-1、PP-3、PP-6、PP-8/16d、PP-13、PP-16b）。

    def boot_fakes(self, here, current, **extra):
        """The readers a boot check uses, replaced; LAB_DIR is a scratch directory and the boot id is `current`."""
        return dict(LAB_DIR=here / "lab", boot_id=mock.Mock(return_value=current), opk_uid=mock.Mock(return_value=1001),
                    boot_seconds=mock.Mock(return_value=12.0), **extra)

    def test_a_boot_check_requires_its_own_record_and_another_boot(self):  # LAB-2b
        here = scratch_dir(self)
        for scenario, check in (("linger-boot", checks.sd_linger_boot_check),
                                ("nolinger-boot", checks.sd_nolinger_boot_check)):
            with self.subTest(scenario):
                first = mock.Mock(side_effect=AssertionError("went past the boot id"))
                fakes = self.boot_fakes(here, "boot-1", user_manager_active=first)
                with mock.patch.multiple(checks, **fakes):
                    with self.assertRaisesRegex(checks.Fail, "^没有 %s-prepare 记下的开机编号（%s 不存在）：判断不了两步之间"
                                                "是否重启过$" % (scenario, re.escape(str(here / "lab" / (scenario + ".boot-id"))))):
                        check("opk-2404")
                    checks.record_boot(scenario)
                    with self.assertRaisesRegex(checks.Fail, "^开机编号与 %s-prepare 时相同（boot-1）：两步之间没有重启$" % scenario):
                        check("opk-2404")
                    self.assertFalse((here / "lab" / (scenario + ".boot-id")).exists())  # used up
                first.assert_not_called()
        # CHK-R4: only the other scenario's record, of another boot, is there: it is not this check's, and it stays.
        for scenario, other, check in (("linger-boot", "nolinger-boot", checks.sd_linger_boot_check),
                                       ("nolinger-boot", "linger-boot", checks.sd_nolinger_boot_check)):
            with self.subTest(scenario, only=other):
                first = mock.Mock(side_effect=AssertionError("went past the boot id"))
                with mock.patch.multiple(checks, **self.boot_fakes(here, "boot-1", user_manager_active=first)):
                    checks.record_boot(other)
                    checks.boot_id.return_value = "boot-2"
                    with self.assertRaisesRegex(checks.Fail, "^没有 %s-prepare 记下的开机编号（%s 不存在）：判断不了两步之间"
                                                "是否重启过$" % (scenario, re.escape(str(here / "lab" / (scenario + ".boot-id"))))):
                        check("opk-2404")
                    self.assertEqual(os.listdir(here / "lab"), [other + ".boot-id"])
                    self.assertEqual((here / "lab" / (other + ".boot-id")).read_text(), "boot-1\n")
                    checks.lab_clear()
                first.assert_not_called()
        # Another boot: on to the criteria that were there before, with both ids in the note and the record gone.
        ok = subprocess.CompletedProcess([], 0, "", "")
        journal = subprocess.CompletedProcess([], 0, "a\nomp-pocket[9]: OMP Pocket live ready.\n", "")

        def run(argv, **_kw):
            return journal if argv[0] == "journalctl" else ok

        fakes = self.boot_fakes(here, "boot-1", user_manager_active=mock.Mock(return_value="active"),
                                manager_env=mock.Mock(return_value="ENV"), run=run, need_up=mock.Mock(),
                                props=mock.Mock(return_value={"NRestarts": "0"}))
        with mock.patch.multiple(checks, **fakes), contextlib.redirect_stdout(io.StringIO()) as out:
            checks.record_boot("linger-boot")
            checks.boot_id.return_value = "boot-2"
            said = checks.sd_linger_boot_check("opk-2404")
        self.assertEqual(said, "开机编号 linger-boot-prepare 时 boot-1，现在 boot-2；user@1001 active，没有 opk 的会话，"
                               "服务起来了，NRestarts 0，本次开机的日志有「omp-pocket[9]: OMP Pocket live ready.」；ENV；"
                               "开机到 egress on 之间约 12 秒没有出网闸")
        self.assertIn("  [loginctl list-sessions 里 opk 的会话（Class）]\n    | 无\n", out.getvalue())
        self.assertEqual(os.listdir(here / "lab"), [])
        planted = here / "planted"
        me = pwd.getpwuid(os.getuid())
        fakes = self.boot_fakes(here, "boot-1", user_manager_active=mock.Mock(return_value="inactive"),
                                processes=mock.Mock(return_value=[]), PLANTED=planted)
        with mock.patch.multiple(checks, **fakes), mock.patch.object(checks.time, "sleep") as sleep, \
                mock.patch.object(checks.pwd, "getpwnam", return_value=me):
            checks.record_boot("nolinger-boot")
            checks.boot_id.return_value = "boot-3"
            said = checks.sd_nolinger_boot_check("opk-2404")
        sleep.assert_called_once_with(30)
        self.assertEqual(said, "开机编号 nolinger-boot-prepare 时 boot-1，现在 boot-3；开机 30 秒后 user@1001 为 inactive，"
                               "opk 名下没有进程；没有用户管理器在运行，这次开机后不适用用户管理器环境的检查；开机到 egress on 之间约"
                               " 12 秒没有出网闸；给 cleanup 放了 %s（属主 opk），记下了标记" % planted)  # PP-17、PP-4
        self.assertEqual(planted.stat().st_uid, me.pw_uid)
        self.assertEqual(os.listdir(here / "lab"), ["planted"])
        self.assertEqual((here / "lab/planted").read_text(), "%s\n" % planted)

    def run_cleanup(self, here, planted_entry, marker, exists=True):
        """sd_cleanup with the VM replaced: opk's /tmp entries are the files of here/tmp."""
        tmp = here / "tmp"
        tmp.mkdir(exist_ok=True)
        planted = tmp / "opk-cleanup-fixture"
        if planted_entry:
            planted.write_text("")
        (tmp / "opk-x").mkdir(exist_ok=True)

        def run(argv, **_kw):
            return subprocess.CompletedProcess(argv, 1 if argv[0] == "id" else 0, "", "")

        fakes = dict(LAB_DIR=here / "lab", PLANTED=planted, opk_exists=mock.Mock(return_value=exists),
                     opk_uid=mock.Mock(return_value=1001), run=run, processes=mock.Mock(return_value=[]),
                     opk_tmp=lambda uid=None: sorted(tmp.iterdir()))
        with mock.patch.multiple(checks, **fakes), contextlib.redirect_stdout(io.StringIO()):
            checks.lab_write("linger-boot.boot-id", "boot-9")
            if marker:
                checks.lab_write(checks.PLANTED_MARK, str(planted))
            try:
                return checks.sd_cleanup("opk-2404")
            finally:
                self.assertFalse((here / "lab").exists())  # the lab's records go whatever happens

    def test_cleanup_requires_the_planted_entry_only_when_marked(self):  # PP-4、PP-16 (a)
        here = scratch_dir(self)
        said = self.run_cleanup(here, planted_entry=True, marker=True)
        self.assertEqual(said, "opk（uid 1001）已删除，/tmp 下删掉了 opk-cleanup-fixture、opk-x；之后 /tmp 下 uid 1001 的条目：无；"
                               "删掉了夹具放的 %s；实验记录目录 %s 已删除（里面有 linger-boot.boot-id、planted）"
                         % (here / "tmp/opk-cleanup-fixture", here / "lab"))
        said = self.run_cleanup(here, planted_entry=False, marker=False)
        self.assertEqual(said, "opk（uid 1001）已删除，/tmp 下删掉了 opk-x；之后 /tmp 下 uid 1001 的条目：无；没有夹具标记：本次没有"
                               "放夹具条目（nolinger-boot-check 没有跑到放条目那一步），不要求删到它；实验记录目录 %s 已删除（里面有 "
                               "linger-boot.boot-id）" % (here / "lab"))
        with self.assertRaisesRegex(checks.Fail, "^有夹具标记，/tmp 下却没有删掉夹具放的 %s（删掉了 opk-x）$"
                                    % re.escape(str(here / "tmp/opk-cleanup-fixture"))):
            self.run_cleanup(here, planted_entry=False, marker=True)
        said = self.run_cleanup(here, planted_entry=False, marker=False, exists=False)
        self.assertEqual(said, "没有 opk 用户；没有夹具标记：本次没有放夹具条目（nolinger-boot-check 没有跑到放条目那一步），不要求删"
                               "到它；实验记录目录 %s 已删除（里面有 linger-boot.boot-id）" % (here / "lab"))

    def test_cleanup_reads_the_lab_directory_as_it_was(self):  # CHK-R1
        here = scratch_dir(self)
        lab = here / "lab"
        texts = {"absent": "实验记录目录 %s 本来就没有" % lab, "empty": "实验记录目录 %s 已删除（是空的）" % lab,
                 "records": "实验记录目录 %s 已删除（里面有 a、b）" % lab}
        for state, text in texts.items():
            for fails in (False, True):
                with self.subTest(state, fails=fails):
                    if state != "absent":
                        lab.mkdir()
                    if state == "records":
                        (lab / "b").write_text("2\n")
                        (lab / "a").write_text("1\n")
                    remove = mock.Mock(side_effect=checks.Fail("boom") if fails else None, return_value=["opk 已删除"])
                    with mock.patch.multiple(checks, LAB_DIR=lab, remove_opk=remove), \
                            contextlib.redirect_stdout(io.StringIO()) as out:
                        if fails:
                            with self.assertRaisesRegex(checks.Fail, "^boom$"):
                                checks.sd_cleanup("opk-2404")
                            self.assertEqual(out.getvalue(), "  [实验记录目录]\n    | %s\n" % text)  # the dump
                        else:
                            self.assertEqual(checks.sd_cleanup("opk-2404"), "opk 已删除；" + text)
                    remove.assert_called_once_with(None)
                    self.assertFalse(lab.exists())

    def test_prepare_clears_the_records_before_a_left_over_user(self):  # LAB-2b、PP-4：先清标记，再清理遗留的 opk
        here = scratch_dir(self)
        seen = []
        refused = subprocess.CompletedProcess([], 1, "", "useradd: refused\n")
        with mock.patch.multiple(checks, LAB_DIR=here / "lab", opk_exists=mock.Mock(return_value=True),
                                 sd_cleanup=lambda vm: seen.append((here / "lab").exists()) or "OK",
                                 run=mock.Mock(return_value=refused)):
            checks.lab_write(checks.PLANTED_MARK, "/tmp/opk-cleanup-fixture")
            checks.lab_write("nolinger-boot.boot-id", "boot-1")
            with self.assertRaisesRegex(checks.Fail, "^useradd 失败：useradd: refused$"):
                checks.sd_prepare("opk-2404")
        self.assertEqual(seen, [False])

    def guarded_commands(self, vm):
        configs = ("noim", "im") + (() if vm == "opk-2204" else ("im-heic",))
        return ([["egress", what] for what in ("on", "off", "count")] + [["egress", "count", "--reset"]]
                + [["systemd", name, "--vm", vm] for name in checks.SYSTEMD]
                + [["fact", name, "--vm", vm] for name in checks.FACTS]
                + [["imagestate", config, "--vm", vm] for config in configs])

    def test_checks_that_change_the_machine_run_only_in_their_vm(self):  # CTRL-1
        self.addCleanup(signal.signal, signal.SIGTERM, signal.getsignal(signal.SIGTERM))
        for host, vm, refusal in (
            ("harrys-mac", "opk-2404", "拒绝执行：这条检查只在 opk 测试虚拟机里运行（当前主机 harrys-mac）。"),
            ("lima-opk-2204", "opk-2404", "拒绝执行：--vm opk-2404 与当前主机 lima-opk-2204 不符。"),
            ("lima-opk-2404", "opk-2404", None),
        ):
            for argv in self.guarded_commands(vm):
                if argv[0] == "egress" and host == "lima-opk-2204":
                    continue  # no --vm: lima-opk-2204 is one of the VMs, so it passes (below)
                with self.subTest(host=host, argv=argv):
                    called = mock.Mock(side_effect=AssertionError("ran"))
                    passes = refusal is None
                    ran = mock.Mock(return_value=["egress reject=0 dns=0"] if argv[:2] == ["egress", "count"] else
                                    (True, "x") if argv[0] == "imagestate" else "x")
                    target = ran if passes else called
                    table = {name: target for name in (checks.SYSTEMD_CHECKS if argv[0] == "systemd" else checks.FACT_CHECKS)}
                    with mock.patch.multiple(checks, node_name=mock.Mock(return_value=host), egress_on=target,
                                             egress_off=target, egress_count=target, check_imagestate=target,
                                             root_only=mock.Mock(return_value=None), log_service_env=mock.Mock()), \
                            mock.patch.dict(checks.SYSTEMD_CHECKS if argv[0] == "systemd" else checks.FACT_CHECKS, table), \
                            contextlib.redirect_stderr(io.StringIO()) as err, contextlib.redirect_stdout(io.StringIO()):
                        code = checks.main(argv)
                    if passes:
                        self.assertEqual((code, err.getvalue()), (0, ""))
                        self.assertEqual(ran.call_count, 1)
                    else:
                        self.assertEqual((code, err.getvalue()), (2, refusal + "\n"))
                        called.assert_not_called()
        with mock.patch.multiple(checks, node_name=mock.Mock(return_value="lima-opk-2204"),
                                 egress_off=mock.Mock(return_value="x"), root_only=mock.Mock(return_value=None)), \
                contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(checks.main(["egress", "off"]), 0)
        self.assertEqual(out.getvalue(), "PASS egress off：x\n")
        self.assertEqual(checks.node_name(), os.uname().nodename)

    def test_a_restore_command_survives_sigterm_to_the_callers_group(self):  # PP-3
        flag = scratch_dir(self) / "restored"
        code = (
            "import os, signal, sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "import checks\n"
            "signal.signal(signal.SIGTERM, checks._on_term)\n"
            "group = str(os.getpgid(0))\n"
            "put = 'import os, signal, sys, time; os.killpg(int(sys.argv[1]), signal.SIGTERM); time.sleep(0.5); '\n"
            "put += 'open(sys.argv[2], \"w\").close()'\n"
            "def put_back():  # the restore command signals the caller's process group, as the in-VM timeout does\n"
            "    r = checks.run([sys.executable, '-I', '-c', put, group, sys.argv[2]])\n"
            "    print('restore command exit', r.returncode, flush=True)\n"
            "try:\n"
            "    checks.restore('put back', put_back)\n"
            "except SystemExit as e:\n"
            "    print('exit', e.code)\n"
        )
        r = subprocess.run([sys.executable, "-I", "-B", "-c", code, str(APP / "tests/linux"), str(flag)],
                           capture_output=True, text=True, timeout=60, start_new_session=True)
        self.assertEqual(r.stdout, "restore command exit 0\nexit 143\n", r.stderr)
        self.assertTrue(flag.exists())

    def test_a_restore_cut_off_before_its_finally_restores_runs_in_report(self):  # PP-3：finally 与 restoring() 之间
        done, real, calls = [], checks.restoring, []
        self.addCleanup(checks._TERM.update, seen=False, restoring=0, deferred=False)

        @contextlib.contextmanager
        def late():  # the SIGTERM comes as the finally enters restoring(): SystemExit before the restore
            calls.append(1)
            if len(calls) == 1:
                raise SystemExit(143)
            with real():
                yield

        def check(vm):
            with checks.restore_after("改回", lambda: done.append(vm)):
                pass

        with mock.patch.object(checks, "restoring", late), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(checks.report("x", check, "opk-2404"), 143)
        self.assertEqual((done, checks._ARMED), (["opk-2404"], []))
        self.assertEqual(out.getvalue(), "FAIL x：被 SIGTERM 中止（已做完各自的恢复）\n")
        with contextlib.redirect_stdout(io.StringIO()) as out:  # without a SIGTERM the finally restores, once
            self.assertEqual(checks.report("y", check, "opk-2204"), 0)
        self.assertEqual((done, checks._ARMED), (["opk-2404", "opk-2204"], []))

    def run_backoff(self, registers, pending=True, start_while_stopping=False):
        """sd_backoff with the VM replaced; the connector registers after ok only when `registers`. After step 3's
        SIGTERM the journal shows the pending restart only when `pending`; the stop adds a start when
        `start_while_stopping` (CHK-R3). The waits (seconds, interval) and the userctl mock stay on self."""
        state = {"t0": None, "term": False, "extra": []}
        waits = self.backoff_waits = []

        def kill(pid, sig):
            if sig == signal.SIGKILL:
                state["t0"] = int(time.time())
            elif sig == signal.SIGTERM:
                state["term"] = True

        def fake_starts():
            if state["t0"] is None:
                return [1]
            return [1] + [state["t0"] + sum(checks.BACKOFF[: i + 1]) for i in range(len(checks.BACKOFF))] + state["extra"]

        def wait_for(test, seconds, interval=0.5):
            waits.append((seconds, interval))
            return test() or None

        def journal(since, *match):
            if not state["term"]:
                return ["Connector exited; restarting in %d s." % n for n in (5, 10, 20)]
            return ["Connector exited; restarting in 5 s. #3"] if pending else ["omp-pocket: Connector exited."]

        def stop(*args, **_kw):
            if args == ("stop", "omp-pocket") and start_while_stopping:
                state["extra"].append(state["t0"] + 300)  # a start while the stop runs
            return ok

        ok = subprocess.CompletedProcess([], 0, "", "")
        self.backoff_userctl = mock.Mock(side_effect=stop)
        fakes = dict(
            need_up=mock.Mock(), one_connector=mock.Mock(return_value=checks.Proc(77, ["fake"])), fake_mode=mock.Mock(),
            fake_starts=fake_starts, wait_for=wait_for, userctl=self.backoff_userctl, pocket=mock.Mock(return_value=ok),
            journal=journal,
            connector_state=mock.Mock(return_value="registered" if registers else "starting"),
            props=mock.Mock(return_value={"ActiveState": "active", "SubState": "running", "NRestarts": "0"}),
            cloudflareds=mock.Mock(return_value=[]),
        )
        with mock.patch.multiple(checks, **fakes), mock.patch.object(checks.os, "kill", kill), \
                mock.patch.object(checks.time, "sleep"), contextlib.redirect_stdout(io.StringIO()) as out:
            try:
                return checks.sd_backoff("opk-2404"), out.getvalue()
            finally:
                self.assertEqual(waits[1][0], 90)

    def test_backoff_waits_90_seconds_for_the_registration(self):  # PP-6
        self.assertEqual(checks.BACKOFF_REGISTER, 90)
        with self.assertRaisesRegex(checks.Fail, "^改回 ok 之后 90 秒内 connector 没有变成 registered（starting）$"):
            self.run_backoff(registers=False)
        said, log = self.run_backoff(registers=True)
        self.assertRegex(said, r"^间隔 \[[56], 10, 20, 40, 60, 60\]；日志依次有 restarting in 5 s、10 s、20 s；改回 ok 后 0\.0 秒重新 "
                               r"registered；第 3 步 stop 前日志有「Connector exited; restarting in 5 s\. #3」（SIGTERM 后 0\.0 秒读到）；"
                               r"第 3 步 stop 时单元为 active/running、NRestarts 0；stop 之后 70 秒没有再启动（fake-starts "
                               r"7 → 7），也没有 cloudflared 进程；第 4 步 start 退出码 0，服务起来了$")  # CHK-R3 (c): the line read
        self.assertIn("  [第 3 步 stop 时的单元]\n    | ActiveState=active SubState=running NRestarts=0\n", log)

    def test_backoff_stops_only_while_a_restart_waits(self):  # CHK-R3
        self.assertEqual(checks.BACKOFF_PENDING, 3)
        stop = mock.call("stop", "omp-pocket")
        # (a) no pending restart after the SIGTERM: fail before the stop.
        with self.assertRaisesRegex(checks.Fail, "^第 3 步：SIGTERM 之后 3 秒内日志里没有「Connector exited; restarting in」：stop 时"
                                    "没有等待中的重启，验证不了「正在关闭时不重启」$"):
            self.run_backoff(registers=True, pending=False)
        self.assertEqual(self.backoff_waits[2], (3, 0.2))
        self.assertNotIn(stop, self.backoff_userctl.mock_calls)
        # (b) a start while the stop runs is counted against the count before the SIGTERM.
        with self.assertRaisesRegex(checks.Fail, r"^第 3 步 stop 之后 70 秒：fake-starts 7（SIGTERM 之前）→ 8，opk 名下的 cloudflared \[\]$"):
            self.run_backoff(registers=True, start_while_stopping=True)
        self.assertIn(stop, self.backoff_userctl.mock_calls)

    def run_egress_on(self, here, uids, refused=("tester", "opk"), counted=True, uncounted=()):
        """egress_on with iptables and the probes replaced: a refused probe adds a REJECT, a counted question a LOG (a
        question of a user in `uncounted` is not counted). The probes run, as (user, code), stay on self."""
        state = {"reject": 0, "dns": 0}
        users = {501: ("tester", "/home/tester"), 1001: ("opk", "/home/opk")}
        probes = self.egress_probes = []

        def probe_as(user, code):
            probes.append((user.pw_name, code))
            if code == checks.EGRESS_PROBE:
                if user.pw_name in refused:
                    state["reject"] += 1
                    return "ConnectionRefusedError"
                return "connected"
            self.assertEqual(code, checks.DNS_PROBE)
            state["dns"] += 1 if counted and user.pw_name not in uncounted else 0
            return "answered"

        def run(argv, **_kw):
            listing = '%d 0 REJECT all -- * * 0.0.0.0/0 0.0.0.0/0\n%d 0 LOG tcp -- * lo 0.0.0.0/0 0.0.0.0/0 prefix "opk-dns "\n'
            return subprocess.CompletedProcess(argv, 0, listing % (state["reject"], state["dns"]) if "-L" in argv else "", "")

        fakes = dict(iptables_tools=mock.Mock(return_value=["ipt", "ip6t"]), egress_clear=mock.Mock(), run=run,
                     guarded_uids=mock.Mock(return_value=uids), probe_as=probe_as, EGRESS_SINCE=here / "since")
        getpwuid = lambda uid: mock.Mock(pw_name=users[uid][0], pw_dir=users[uid][1])  # noqa: E731
        with mock.patch.multiple(checks, **fakes), mock.patch.object(checks.pwd, "getpwuid", getpwuid):
            return checks.egress_on()

    def test_egress_on_controls_dns_over_tcp_and_the_test_user(self):  # PP-8、PP-16 (d)
        here = scratch_dir(self)
        dns = "DNS 阳性对照（tester 经 TCP 向 127.0.0.53:53 问 localhost，得到 answered）计入 opk-dns：IPv4 计数 1；计数已清零"
        egress, question = checks.EGRESS_PROBE, checks.DNS_PROBE
        self.assertEqual(self.run_egress_on(here, [501]), "uid 501；阳性对照（tester 连 1.1.1.1:443）被拒：ConnectionRefusedError，"
                         "IPv4 REJECT 计数 1；测试用户 opk 还不存在，没有以它做阳性对照；" + dns)
        self.assertEqual(self.egress_probes, [("tester", egress), ("tester", question)])  # CHK-R5 (b): no opk, no opk control
        opk_dns = "DNS 阳性对照（opk 经 TCP 向 127.0.0.53:53 问 localhost，得到 answered）计入 opk-dns：IPv4 计数多了 1；计数已清零"
        self.assertEqual(self.run_egress_on(here, [501, 1001]), "uid 501、1001；阳性对照（tester 连 1.1.1.1:443）被拒："
                         "ConnectionRefusedError，IPv4 REJECT 计数 1；阳性对照（opk 连 1.1.1.1:443）被拒：ConnectionRefusedError，"
                         "IPv4 REJECT 计数多了 1；" + dns.replace("计数已清零", opk_dns))
        self.assertEqual(self.egress_probes, [("tester", egress), ("opk", egress), ("tester", question), ("opk", question)])
        with self.assertRaisesRegex(checks.Fail, "^DNS 阳性对照没有计入：以 opk 经 TCP 向 127.0.0.53:53 问 localhost 得到「answered」，"
                                    "IPv4 opk-dns 计数多了 0$"):  # CHK-R5 (b)
            self.run_egress_on(here, [501, 1001], uncounted=("opk",))
        with self.assertRaisesRegex(checks.Fail, "^阳性对照没有被拦下：以 opk 连 1.1.1.1:443 得到「connected」，IPv4 REJECT 计数多了 0$"):
            self.run_egress_on(here, [501, 1001], refused=("tester",))
        with self.assertRaisesRegex(checks.Fail, "^DNS 阳性对照没有计入：以 tester 经 TCP 向 127.0.0.53:53 问 localhost 得到「answered」，"
                                    "IPv4 opk-dns 计数 0$"):
            self.run_egress_on(here, [501], counted=False)
        self.assertIn("socket.create_connection(('127.0.0.53', 53), 3)", checks.DNS_PROBE)
        compile(checks.DNS_PROBE, "DNS_PROBE", "exec")

    def run_guard_add(self, here, added=True, before=(0, 0), answer="ConnectionRefusedError", rejects=1, asks=1,
                      before6=(0, 0), early_dns=0):
        """egress_guard_add with iptables and the probes replaced: the IPv4 chain starts at `before`; the reject control
        prints `answer` and adds `rejects`, the DNS control adds `asks`; -Z zeroes. The calls (run argv, probe
        (user, code)) stay on self, in order."""
        state = {"reject": before[0], "dns": before[1]}
        calls = self.guard_calls = []

        def probe_as(user, code):
            calls.append((user.pw_name, code))
            if code == checks.EGRESS_PROBE:
                state["reject"] += rejects
                state["dns"] += early_dns
                return answer
            state["dns"] += asks
            return "answered"

        def run(argv, **_kw):
            calls.append(argv)
            if "-Z" in argv:
                state.update(reject=0, dns=0)
            listing = '%d 0 REJECT all -- * * 0.0.0.0/0 0.0.0.0/0\n%d 0 LOG tcp -- * lo 0.0.0.0/0 0.0.0.0/0 prefix "opk-dns "\n'
            counts = before6 if argv[0] == "ip6t" else (state["reject"], state["dns"])
            return subprocess.CompletedProcess(argv, 0, listing % counts if "-L" in argv else "", "")

        fakes = dict(egress_add=mock.Mock(return_value=added), iptables_tools=mock.Mock(return_value=["ipt", "ip6t"]),
                     run=run, probe_as=probe_as, EGRESS_SINCE=here / "since")
        opk = mock.Mock(pw_name="opk", pw_dir="/home/opk")
        with mock.patch.multiple(checks, **fakes), mock.patch.object(checks.pwd, "getpwuid", return_value=opk):
            return checks.egress_guard_add(1001)

    def test_adding_opk_to_the_guard_runs_its_controls(self):  # CHK-R5 (a)
        here = scratch_dir(self)
        since = here / "since"
        egress, question = checks.EGRESS_PROBE, checks.DNS_PROBE
        zeroed = [["ipt", "-w", "-Z", "OPK_EGRESS"], ["ip6t", "-w", "-Z", "OPK_EGRESS"]]
        start = time.time()
        self.assertEqual(self.run_guard_add(here), "出网闸已加上 uid 1001；阳性对照（opk 连 1.1.1.1:443）被拒：ConnectionRefusedError，"
                         "IPv4 REJECT 计数 1；DNS 阳性对照（opk 经 TCP 向 127.0.0.53:53 问 localhost，得到 answered）计入 opk-dns："
                         "IPv4 计数增加 1；计数已清零")
        listing = ["ipt", "-w", "-L", "OPK_EGRESS", "-v", "-x", "-n"]
        initial = [listing, ["ip6t", *listing[1:]]]
        self.assertEqual(self.guard_calls, [*initial, ("opk", egress), listing, ("opk", question), listing, *zeroed])
        self.assertIn("IPv4 计数增加 2；", self.run_guard_add(here, early_dns=4, asks=2))
        with self.assertRaisesRegex(checks.Fail, "IPv4 opk-dns 计数增加 0$"):
            self.run_guard_add(here, early_dns=4, asks=0)
        self.assertTrue(start <= float(since.read_text()) <= time.time() and since.read_text().endswith("\n"))
        failures = (
            (dict(answer="connected", rejects=0), "^阳性对照没有被拦下：以 opk 连 1.1.1.1:443 得到「connected」，IPv4 REJECT 计数 0$"),
            (dict(answer="connected"), "^阳性对照没有被拦下：以 opk 连 1.1.1.1:443 得到「connected」，IPv4 REJECT 计数 1$"),
            (dict(rejects=0), "^阳性对照没有被拦下：以 opk 连 1.1.1.1:443 得到「ConnectionRefusedError」，IPv4 REJECT 计数 0$"),
            (dict(asks=0), "^DNS 阳性对照没有计入：以 opk 经 TCP 向 127.0.0.53:53 问 localhost 得到「answered」，IPv4 opk-dns 计数增加 0$"),
        )
        for kw, failure in failures:
            with self.subTest(**kw):
                since.unlink()
                with self.assertRaisesRegex(checks.Fail, failure):
                    self.run_guard_add(here, **kw)
                self.assertEqual(self.guard_calls[-2:], zeroed)  # the counters are zeroed after a failed control too
                self.assertTrue(since.exists())
        since.unlink()
        for before in ((2, 0), (0, 1)):
            with self.subTest(before=before):
                with self.assertRaisesRegex(checks.Fail, "^给 opk 加出网闸之前，本步已有计数 reject=%d dns=%d：对照会把它清掉，先查清这些包$"
                                            % before):
                    self.run_guard_add(here, before=before)
                self.assertEqual(self.guard_calls, initial)  # no control, nothing zeroed
                self.assertFalse(since.exists())
        with self.assertRaisesRegex(checks.Fail, "reject=2 dns=3"):
            self.run_guard_add(here, before=(1, 0), before6=(1, 3))
        self.assertEqual(self.guard_calls, initial)
        with self.assertRaisesRegex(checks.Fail, "reject=0 dns=1"):
            self.run_guard_add(here, before6=(0, 1))
        self.assertEqual(self.guard_calls, initial)
        self.assertFalse(since.exists())
        self.assertEqual(self.run_guard_add(here, added=False), "出网闸没开，没有加规则")
        self.assertEqual(self.guard_calls, [])
        self.assertFalse(since.exists())

    def test_special_path_quotes_the_reload_line_it_read(self):  # CHK-R2
        here = scratch_dir(self)
        unit = here / "omp-pocket.service"
        unit.write_text("[Service]\nExecStart=/usr/bin/python3 -I /home/opk/pocket 50%% $$x/scripts/pocket.py serve\n")
        want = "/usr/bin/python3 -I /home/opk/pocket 50% $$x/scripts/pocket.py serve"
        ok = subprocess.CompletedProcess([], 0, "SHOWN\n", "")
        line = "omp-pocket[9]: UI assets reloaded. #2"
        for reads in ([[line], []], [[], []]):
            with self.subTest(read=reads[0]):
                journal = mock.Mock(side_effect=reads)
                waits = []
                fakes = dict(userctl=mock.Mock(return_value=ok), exec_argv=mock.Mock(return_value=want), OPK_UNIT=unit,
                             unit_python=mock.Mock(return_value="/usr/bin/python3"), need_up=mock.Mock(),
                             main_pid=mock.Mock(return_value=4321), check_main_process=mock.Mock(return_value=[]),
                             journal=journal, wait_for=lambda test, seconds, interval=0.5: waits.append(seconds) or test() or None)
                with mock.patch.multiple(checks, **fakes), contextlib.redirect_stdout(io.StringIO()):
                    if reads[0]:
                        said = checks.sd_special_path("opk-2404")
                        self.assertTrue(said.endswith("；reload 后日志有「%s」，MainPID 不变（4321）" % line), said)
                    else:
                        with self.assertRaisesRegex(checks.Fail, r"^reload 退出码 0，3 秒内日志没有新出现 UI assets reloaded\.$"):
                            checks.sd_special_path("opk-2404")
                self.assertEqual(journal.call_count, 1)  # the read that met the criterion, and no other
                self.assertEqual(waits, [3])

    def run_manual_running(self, here, status):
        """sd_on_manual_running with the VM replaced; `status` is what autostart status prints after autostart on."""
        unit = here / "omp-pocket.service"
        unit.write_text("[Service]\n")

        def pocket(*args, **_kw):
            out = {("autostart", "on"): "当前服务是手动启动的。HINT。\n", ("autostart", "status"): status}.get(args, "")
            return subprocess.CompletedProcess(args, 0, out, "")

        def from_repo(expression):
            return "HINT" if expression == "linux_service.MANUAL_HINT" else "True"

        fakes = dict(pocket=pocket, is_active=mock.Mock(return_value="inactive"), from_repo=from_repo,
                     userctl=mock.Mock(return_value=subprocess.CompletedProcess([], 0, "enabled\n", "")), OPK_UNIT=unit,
                     unit_python=mock.Mock(return_value="/usr/bin/python3"), need_up=mock.Mock(),
                     main_pid=mock.Mock(return_value=4321), check_main_process=mock.Mock(return_value=[]),
                     cgroup_of=mock.Mock(return_value="0::/user.slice/user-1001.slice/user@1001.service/app.slice/"
                                                       "omp-pocket.service"), LAB_DIR=here / "lab")
        with mock.patch.multiple(checks, **fakes):
            return checks.sd_on_manual_running("opk-2404")

    def test_on_manual_running_reads_autostart_status(self):  # PP-13；PP-5：记下受托管服务的 cgroup
        here = scratch_dir(self)
        status = "enabled\n服务运行中，是手动启动的；HINT；linger 已开启。\n"
        said = self.run_manual_running(here, status)
        self.assertIn("；autostart status 为「enabled / 服务运行中，是手动启动的；HINT；linger 已开启。」；", said)
        cgroup = "0::/user.slice/user-1001.slice/user@1001.service/app.slice/omp-pocket.service"
        self.assertTrue(said.endswith("；它的 cgroup：" + cgroup), said)
        self.assertEqual((here / "lab/supervised-cgroup").read_text(), "4321 %s\n" % cgroup)
        with self.assertRaisesRegex(checks.Fail, "^autostart on 之后 autostart status 第一行为 disabled，应为 enabled$"):
            self.run_manual_running(here, "disabled\n服务运行中，是手动启动的。\n")

    def test_nolinger_prepare_reads_is_enabled_while_the_manager_runs(self):  # PP-16 (b)
        here = scratch_dir(self)
        for manager, reading in (("active", "enabled"), ("inactive", "读不到：user@1001 为 inactive")):
            with self.subTest(manager):
                calls = []
                (here / "linger").write_text("")

                def run(argv, **_kw):
                    calls.append(argv)
                    if argv[:2] == ["loginctl", "disable-linger"]:
                        (here / "linger").unlink()
                    return subprocess.CompletedProcess(argv, 0, "", "")

                def userctl(*args, **_kw):
                    calls.append(list(args))
                    return subprocess.CompletedProcess(args, 0, "enabled\n", "")

                with mock.patch.multiple(checks, LINGER=here / "linger", run=run, userctl=userctl,
                                         user_manager_active=mock.Mock(return_value=manager),
                                         **self.boot_fakes(here, "boot-1")):
                    said = checks.sd_nolinger_boot_prepare("opk-2404")
                self.assertEqual(said, "linger 文件不存在；单元保持 enable（disable-linger 之前经 opk 的用户管理器读 is-enabled："
                                       "%s）；本次开机编号 boot-1 已记下" % reading)
                want = [["loginctl", "disable-linger", "opk"]]
                self.assertEqual(calls, ([["is-enabled", "omp-pocket"]] if manager == "active" else []) + want)


class MergeTools(unittest.TestCase):
    def repo(self):
        repo = scratch_dir(self)

        def git(*a):
            return subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, text=True).stdout.strip()

        def commit(msg):
            git("add", "-A")  # 只用于测试里的临时仓库
            git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", msg)
            return git("rev-parse", "HEAD")

        git("init", "-q", "-b", "main")
        git("config", "user.name", "t")  # 有身份，git checkout 写 reflog 时就不去解析本机主机名（虚拟机里每次 2 个 DNS 查询）
        git("config", "user.email", "t@example.invalid")
        (repo / "a.ts").write_text("1\n2\n3\n4\n5\n")
        (repo / "b.ts").write_text("x\n")
        base = commit("base")
        git("checkout", "-q", "-b", "port")
        (repo / "a.ts").write_text("1\n2\n3\n4-linux\n5\n")  # 与 main 改的第 1 行隔开，相邻行 git 会判冲突
        (repo / "c.ts").write_text("new\n")
        tip = commit("port")
        git("checkout", "-q", "main")
        (repo / "a.ts").write_text("1-main\nm1\nm2\n2\n3\n4\n5\n")  # main 还在第 4 行上方插了两行：合并后我方那一处在第 6 行
        (repo / "b.ts").write_text("y\n")
        main2 = commit("main2")
        return repo, git, commit, base, tip, main2

    def trees(self, *snapshots):
        """A repository holding one git tree per snapshot ({path: bytes, or (bytes, mode)}), written through a scratch
        index: no commit and no work tree, so any path and mode can be stored. patch_compare takes trees."""
        repo = scratch_dir(self)
        index = {**os.environ, "GIT_INDEX_FILE": str(repo / "snapshot-index")}

        def git(*a, data=None, env=None):
            return subprocess.run(["git", "-C", str(repo), *a], input=data, env=env, check=True, capture_output=True).stdout

        git("init", "-q", "-b", "main")
        git("config", "user.name", "t")
        git("config", "user.email", "t@example.invalid")
        out = []
        for files in snapshots:
            entries = b""
            for path, data in files.items():
                data, mode = data if isinstance(data, tuple) else (data, "100644")
                blob = git("hash-object", "-w", "--stdin", data=data).strip()
                entries += mode.encode() + b" " + blob + b"\t" + path.encode() + b"\0"
            Path(index["GIT_INDEX_FILE"]).unlink(missing_ok=True)
            git("update-index", "-z", "--add", "--index-info", data=entries, env=index)
            out.append(git("write-tree", env=index).decode().strip())
        return repo, git, out

    def test_patch_compare_same_when_only_context_moved(self):
        repo, git, commit, base, tip, main2 = self.repo()
        git("checkout", "-q", "port")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", "main")
        merged = git("rev-parse", "HEAD")
        self.assertEqual(verify.patch_compare(repo, base, tip, main2, merged), [("same", "a.ts"), ("same", "c.ts")])

    def test_patch_compare_flags_lost_and_altered_edits(self):
        repo, git, commit, base, tip, main2 = self.repo()
        git("checkout", "-q", "-b", "bad", main2)
        (repo / "a.ts").write_text("1-main\nm1\nm2\n2\n3\n4-other\n5\n")
        bad = commit("bad merge")
        self.assertEqual(
            verify.patch_compare(repo, base, tip, main2, bad), [("changed", "a.ts"), ("only-before", "c.ts")]
        )

    def test_patch_compare_shows_a_merge_edit_to_a_file_the_port_never_touched(self):
        repo, git, commit, base, tip, main2 = self.repo()
        git("checkout", "-q", "port")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", "main")
        (repo / "b.ts").write_text("y\nz\n")  # 只有 main 改过 b.ts；合并又动了它
        git("add", "b.ts")
        merged = git("write-tree")
        self.assertEqual(  # 按路径排序：only-after 的 b.ts 排在 a.ts、c.ts 中间
            verify.patch_compare(repo, base, tip, main2, merged),
            [("same", "a.ts"), ("only-after", "b.ts"), ("same", "c.ts")],
        )

    def test_patch_compare_sees_modes_and_binary_contents(self):
        script, image = b"#!/bin/sh\necho 1\n", b"\x89PNG\r\n\x1a\n\x00\x01"
        base = {"tool.sh": b"echo 0\n"}
        tip = {"run.sh": (script, "100755"), "tool.sh": (b"echo 1\n", "100755"), "photo.bin": image}
        lost = {"run.sh": script, "tool.sh": b"echo 1\n", "photo.bin": image[:-1] + b"\x02"}  # 可执行位丢了，图末字节不同
        repo, git, (base, tip, lost) = self.trees(base, tip, lost)
        self.assertEqual(
            verify.patch_compare(repo, base, tip, base, tip), [("same", "photo.bin"), ("same", "run.sh"), ("same", "tool.sh")]
        )
        self.assertEqual(
            verify.patch_compare(repo, base, tip, base, lost),
            [("changed", "photo.bin"), ("changed", "run.sh"), ("changed", "tool.sh")],
        )
        # main 也改了的文件（上面 main 没动过，合并后与我方逐字节不同就已是 changed）：要靠补丁里的模式行和二进制行
        repo, git, (base, tip, main, kept, lost) = self.trees(
            {"t.sh": b"a\nb\n", "p.bin": b"\0v0"},
            {"t.sh": (b"a\nb2\n", "100755"), "p.bin": b"\0v1"},  # 我方改第 2 行并加可执行位，也换了 p.bin
            {"t.sh": b"a2\nb\n", "p.bin": b"\0v2"},  # main 改第 1 行，也换了 p.bin
            {"t.sh": (b"a2\nb2\n", "100755"), "p.bin": b"\0v1"},  # p.bin 只留了我方的：main 那份丢了
            {"t.sh": b"a2\nb2\n", "p.bin": b"\0v3"},  # 可执行位丢了；p.bin 两边的都不是
        )
        self.assertEqual(verify.patch_compare(repo, base, tip, main, kept), [("changed", "p.bin"), ("same", "t.sh")])
        self.assertEqual(verify.patch_compare(repo, base, tip, main, lost), [("changed", "p.bin"), ("changed", "t.sh")])

    def test_patch_compare_counts_content_lines_that_look_like_file_headers(self):
        # 我方把「-- a」改成「-- b」，-U0 里是「--- a」「+-- b」两行；合并只加了「-- b」，旧行还在
        repo, git, (base, tip, kept) = self.trees({"q.sql": b"-- a\n"}, {"q.sql": b"-- b\n"}, {"q.sql": b"-- a\n-- b\n"})
        self.assertEqual(verify.patch_compare(repo, base, tip, base, tip), [("same", "q.sql")])
        self.assertEqual(verify.patch_compare(repo, base, tip, base, kept), [("changed", "q.sql")])
        # 两边都改了：我方把第 2 行改成「++ b」，main 把第 1 行改成「-- a」，合并把这两行对调了
        repo, git, (base, tip, main, good, swapped) = self.trees(
            *({"q.sql": text} for text in (b"a\nb\n", b"a\n++ b\n", b"-- a\nb\n", b"-- a\n++ b\n", b"++ b\n-- a\n"))
        )
        self.assertEqual(verify.patch_compare(repo, base, tip, main, good), [("same", "q.sql")])
        self.assertEqual(verify.patch_compare(repo, base, tip, main, swapped), [("changed", "q.sql")])

    def test_patch_compare_reads_paths_with_spaces_quotes_and_cjk(self):
        names = ("x b/y.ts", 'q"\\配.ts')  # git 引起来写的路径（带 " 和 \）与中间有「 b/」的路径
        repo, git, (base, tip, lost) = self.trees({}, dict.fromkeys(names, b"1\n"), {names[0]: b"1\n"})
        self.assertEqual(verify.patch_compare(repo, base, tip, base, tip), [("same", names[1]), ("same", names[0])])
        self.assertEqual(verify.patch_compare(repo, base, tip, base, lost), [("only-before", names[1]), ("same", names[0])])
        # core.quotePath=true 时 git 用八进制写中文：读回来仍是原名
        raw = git("-c", "core.quotePath=true", "diff", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", base, tip)
        headers = [line for line in raw.decode().splitlines() if line.startswith("diff --git ")]
        self.assertIn("\\351\\205\\215", "".join(headers))
        self.assertEqual(sorted(map(verify._b_path, headers)), sorted(names))
        for header in ("diff --git a/old.ts b/new.ts", "diff --git a/x.ts c/x.ts"):  # 两侧不是同一路径的文件头
            with self.assertRaises(ValueError):
                verify._b_path(header)

    def test_patch_compare_sees_a_rename_as_a_delete_and_an_add(self):
        body = b"".join(b"line %d\n" % i for i in range(20))
        repo, git, (base, tip) = self.trees({"old.ts": body}, {"new.ts": body})
        self.assertEqual(verify.patch_compare(repo, base, tip, base, tip), [("same", "new.ts"), ("same", "old.ts")])
        self.assertEqual(verify.patch_compare(repo, base, tip, base, base), [("only-before", "new.ts"), ("only-before", "old.ts")])

    def test_patch_compare_keeps_the_no_newline_marker(self):  # M18a-T3：「\ No newline at end of file」也属于补丁
        marker = "\\ No newline at end of file"
        repo, git, (base, cut, kept, new, new_nl) = self.trees(
            {"f.ts": b"x\n"}, {"f.ts": b"y"}, {"f.ts": b"y\n"},  # 我方把 x 改成末尾没有换行的 y，合并里的 y 带换行
            {"f.ts": b"x\n", "n.ts": b"a"}, {"f.ts": b"x\n", "n.ts": b"a\n"},  # 新文件 a 末尾没有换行，合并里的带
        )
        self.assertEqual(verify.patch_compare(repo, base, cut, base, kept), [("changed", "f.ts")])
        self.assertEqual(verify.patch_compare(repo, base, new, base, new_nl), [("changed", "n.ts")])
        lines = verify._changed_lines  # 标记行跟在它说的那一行后面；两份补丁只差这一行
        self.assertEqual(lines(repo, base, cut)["f.ts"], lines(repo, base, kept)["f.ts"] + [marker])
        self.assertEqual(lines(repo, base, new)["n.ts"], lines(repo, base, new_nl)["n.ts"] + [marker])
        # 两边都改了的文件：我方改第 2 行，main 改第 1 行，合并丢了文件末尾的换行
        repo, git, (base, tip, main, good, bad) = self.trees(
            *({"g.ts": text} for text in (b"a\na\n", b"a\nb\n", b"b\na\n", b"b\nb\n", b"b\nb"))
        )
        self.assertEqual(verify.patch_compare(repo, base, tip, main, good), [("same", "g.ts")])
        self.assertEqual(verify.patch_compare(repo, base, tip, main, bad), [("changed", "g.ts")])

    def test_patch_compare_requires_each_change_in_its_place(self):  # M18a-T4：同样的改动行，还要在原来的地方
        a, b, line = b"function a() {\n  x\n}\n", b"function b() {\n  y\n}\n", b"  if (linux) return\n"
        in_a, in_b, tail = a.replace(b"{\n", b"{\n" + line), b.replace(b"{\n", b"{\n" + line), b"function c() {}\n"
        repo, git, (base, tip, main, good, bad) = self.trees(
            {"app.ts": a + b, "lib.ts": a + b},
            {"app.ts": in_a + b, "lib.ts": in_a + b},  # 我方在两个文件的 function a 里各加一行
            {"app.ts": a + b, "lib.ts": a + b + tail},  # main 只动了 lib.ts：末尾加一个函数
            {"app.ts": in_a + b, "lib.ts": in_a + b + tail},
            {"app.ts": a + in_b, "lib.ts": a + in_b + tail},  # 合并把那一行放进了 function b
        )
        self.assertEqual(verify.patch_compare(repo, base, tip, main, good), [("same", "app.ts"), ("same", "lib.ts")])
        # app.ts：main 没动过，合并的内容却与我方的不同；lib.ts：两边都改了，main 的补丁在合并里没有原样留下
        self.assertEqual(verify.patch_compare(repo, base, tip, main, bad), [("changed", "app.ts"), ("changed", "lib.ts")])

    def test_carry_marks_old_rows_not_run(self):
        old = scratch_dir(self) / "2026-12-17-aaaaaaaaaaaa"
        (old / "runs").mkdir(parents=True)
        head, a40 = "命令\t平台\tsha\t结果\t说明\n", "a" * 40
        (old / "runs/opk-2404_im.tsv").write_text(head + f"bun run mac:idle\topk-2404/im\t{a40}\t失败\t退出码 1\n")
        (old / "runs/opk-2404_im.attempt2.tsv").write_text(head + f"bun run mac:idle\topk-2404/im\t{a40}\t通过\t用时 9s\n")
        (old / "runs/opk-2404_im-heic.tsv").write_text(  # 名字前缀相同的另一个平台，不能混进来
            head + f"bun run e2e\topk-2404/im-heic\t{a40}\t跳过\t预期跳过：SKIP 沙箱证明（非 macOS）\n"
        )
        new = scratch_dir(self)
        self.assertEqual(verify.carry(old, "opk-2404/im", new, "b" * 40), 1)
        rows = (new / "runs/opk-2404_im.tsv").read_text().splitlines()
        self.assertEqual(len(rows), 2)
        row = rows[1].split("\t")
        self.assertEqual(row[:4], ["bun run mac:idle", "opk-2404/im", "b" * 40, "没跑"])
        self.assertEqual(row[4], "未改动相关文件，沿用 2026-12-17-aaaaaaaaaaaa 的结果：通过（sha " + "a" * 12 + "）")  # 第 2 次为准

    def test_carry_keeps_each_run_of_a_command_and_orders_attempts_by_number(self):
        old = scratch_dir(self) / "2026-12-17-aaaaaaaaaaaa"
        (old / "runs").mkdir(parents=True)
        head, a40 = "命令\t平台\tsha\t结果\t说明\n", "a" * 40

        def rows(*pairs):
            return head + "".join(f"{c}\topk-2404/systemd\t{a40}\t{r}\t用时 1s\n" for c, r in pairs)

        # 套件里同一条命令跑两次（出网闸开一次、核一次），两行各自沿用
        (old / "runs/opk-2404_systemd.tsv").write_text(rows(("egress on", "通过"), ("x", "失败"), ("egress on", "失败")))
        (old / "runs/opk-2404_systemd.attempt9.tsv").write_text(rows(("x", "失败")))
        (old / "runs/opk-2404_systemd.attempt10.tsv").write_text(rows(("x", "通过")))  # 第 10 次在第 9 次之后
        new = scratch_dir(self)
        self.assertEqual(verify.carry(old, "opk-2404/systemd", new, "b" * 40), 3)
        got = [r.split("\t") for r in (new / "runs/opk-2404_systemd.tsv").read_text().splitlines()[1:]]
        note = "未改动相关文件，沿用 2026-12-17-aaaaaaaaaaaa 的结果：%s（sha " + "a" * 12 + "）"
        self.assertEqual(
            [(r[0], r[3], r[4]) for r in got],
            [("egress on", "没跑", note % "通过"), ("x", "没跑", note % "通过"), ("egress on", "没跑", note % "失败")],
        )

    def test_carry_refuses_a_platform_without_results_and_a_platform_already_run(self):
        old = scratch_dir(self) / "2026-12-17-aaaaaaaaaaaa"
        (old / "runs").mkdir(parents=True)
        head = "命令\t平台\tsha\t结果\t说明\n"
        (old / "runs/mac.tsv").write_text(head + "bun run check\tmac\t" + "a" * 40 + "\t通过\t用时 9s\n")
        new = scratch_dir(self)
        with self.assertRaises(ValueError):  # 旧目录里没有这个平台的结果：不写空结果
            verify.carry(old, "opk-2404/im", new, "b" * 40)
        self.assertEqual(list(new.iterdir()), [])
        (new / "runs").mkdir()
        fresh = new / "runs/mac.tsv"  # 这个平台已在新 sha 上跑过：不覆盖，也不并排写「没跑」
        fresh.write_text(head + "bun run check\tmac\t" + "b" * 40 + "\t通过\t用时 9s\n")
        with self.assertRaises(ValueError):
            verify.carry(old, "mac", new, "b" * 40)
        self.assertEqual(fresh.read_text(), head + "bun run check\tmac\t" + "b" * 40 + "\t通过\t用时 9s\n")
        self.assertEqual(sorted(p.name for p in (new / "runs").iterdir()), ["mac.tsv"])

    def test_carry_refuses_a_platform_whose_files_hold_no_row(self):  # M18a-T6：只有表头，也不写空结果
        old = scratch_dir(self) / "2026-12-17-aaaaaaaaaaaa"
        (old / "runs").mkdir(parents=True)
        head = "命令\t平台\tsha\t结果\t说明\n"
        (old / "runs/opk-2404_im.tsv").write_text(head)  # 第一行结果写下之前就被硬杀了
        (old / "runs/opk-2404_im.attempt2.tsv").write_text(head + "\n")
        new = scratch_dir(self)
        with self.assertRaisesRegex(ValueError, "下没有 opk-2404/im 的运行结果"):  # 与没有文件时同一句
            verify.carry(old, "opk-2404/im", new, "b" * 40)
        self.assertEqual(list(new.iterdir()), [])

    def test_carry_keeps_the_note_of_a_row_that_was_itself_carried(self):  # M18a-T6：再接一次，仍指向真正跑过的那次
        a, b, c = (
            scratch_dir(self) / d for d in ("2026-12-17-aaaaaaaaaaaa", "2026-12-18-bbbbbbbbbbbb", "2026-12-19-cccccccccccc")
        )
        (a / "runs").mkdir(parents=True)
        a40 = "a" * 40
        (a / "runs/mac.tsv").write_text(
            "命令\t平台\tsha\t结果\t说明\n"
            + f"bun run check\tmac\t{a40}\t通过\t用时 9s\n"
            + f"bun run e2e\tmac\t{a40}\t没跑\t前置步骤失败：bun run check\n"  # 跑的时候就没跑：照常沿用
        )
        self.assertEqual(verify.carry(a, "mac", b, "b" * 40), 2)
        self.assertEqual(verify.carry(b, "mac", c, "c" * 40), 2)
        note = "未改动相关文件，沿用 2026-12-17-aaaaaaaaaaaa 的结果：%s（sha " + "a" * 12 + "）"
        for out, sha in ((b, "b" * 40), (c, "c" * 40)):
            rows = [r.split("\t") for r in (out / "runs/mac.tsv").read_text().splitlines()[1:]]
            self.assertEqual(
                rows, [["bun run check", "mac", sha, "没跑", note % "通过"], ["bun run e2e", "mac", sha, "没跑", note % "没跑"]]
            )

    def test_main_exits_2_on_a_git_error_or_a_refused_carry(self):
        repo, git, commit, base, tip, main2 = self.repo()
        cli = [sys.executable, "-I", str(APP / "tests/linux/verify.py")]
        r = subprocess.run(cli + ["patch-compare", "--old-base", "no-such-revision", "--old-tip", tip, "--new-base", main2,
                                  "--merged", main2], cwd=repo, capture_output=True, text=True)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertTrue(r.stderr.strip())
        old, new = scratch_dir(self), scratch_dir(self)
        (old / "runs").mkdir()
        r = subprocess.run(cli + ["carry", "--from", str(old), "--platform", "mac", "--out", str(new)],
                           cwd=repo, capture_output=True, text=True)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertTrue(r.stderr.strip())

    def test_main_fails_when_its_reader_has_gone(self):  # M18a-T5：这两个子命令打印的行就是记录，写不出去不能算成功
        repo, git, commit, base, tip, main2 = self.repo()
        cli = [sys.executable, "-I", str(APP / "tests/linux/verify.py")]
        old = scratch_dir(self) / "2026-12-17-aaaaaaaaaaaa"
        (old / "runs").mkdir(parents=True)
        (old / "runs/mac.tsv").write_text("命令\t平台\tsha\t结果\t说明\n" + "bun run check\tmac\t" + "a" * 40 + "\t通过\t用时 9s\n")
        for args in (
            ["patch-compare", "--old-base", base, "--old-tip", tip, "--new-base", main2, "--merged", main2],  # 两行 only-before
            ["carry", "--from", str(old), "--platform", "mac", "--out", str(scratch_dir(self))],
        ):
            with self.subTest(command=args[0]):
                read, write = os.pipe()
                os.close(read)  # 管道读的一端已经走了
                try:
                    r = subprocess.run(cli + args, cwd=repo, stdout=write, stderr=subprocess.PIPE, text=True)
                finally:
                    os.close(write)
                self.assertEqual((r.returncode, r.stderr), (2, "[Errno %d] %s\n" % (errno.EPIPE, os.strerror(errno.EPIPE))))

    def test_patch_compare_refuses_a_path_with_a_tab_or_a_newline(self):  # M18a-T5：「种类<TAB>路径」两列放不下
        cli = [sys.executable, "-I", str(APP / "tests/linux/verify.py")]
        for name in ("a\tb.ts", "a\nb.ts"):
            with self.subTest(name=name):
                repo, git, (base, tip) = self.trees({}, {name: b"1\n", "ok.ts": b"1\n"})
                r = subprocess.run(cli + ["patch-compare", "--old-base", base, "--old-tip", tip, "--new-base", base,
                                          "--merged", tip], cwd=repo, capture_output=True, text=True)
                self.assertEqual((r.returncode, r.stdout), (2, ""), r.stderr)  # 一行也不打印
                self.assertEqual(r.stderr.count("\n"), 1, r.stderr)
                self.assertIn(json.dumps(name), r.stderr)

    def test_main_prints_patch_compare_and_carry(self):  # 18.4、18.6 经命令行调用这两个子命令
        repo, git, commit, base, tip, main2 = self.repo()
        git("checkout", "-q", "port")
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", "main")
        cli = [sys.executable, "-I", str(APP / "tests/linux/verify.py")]
        r = subprocess.run(cli + ["patch-compare", "--old-base", base, "--old-tip", tip, "--new-base", main2,
                                  "--merged", git("write-tree")], cwd=repo, capture_output=True, text=True)
        self.assertEqual((r.returncode, r.stdout), (0, "same\ta.ts\nsame\tc.ts\n"), r.stderr)
        old = scratch_dir(self) / "2026-12-17-aaaaaaaaaaaa"
        (old / "runs").mkdir(parents=True)
        head, a40 = "命令\t平台\tsha\t结果\t说明\n", "a" * 40
        (old / "runs/mac.tsv").write_text(head + f"bun run check\tmac\t{a40}\t通过\t用时 9s\n")
        new = scratch_dir(self)
        r = subprocess.run(cli + ["carry", "--from", str(old), "--platform", "mac", "--out", str(new)],
                           cwd=repo, capture_output=True, text=True)
        self.assertEqual((r.returncode, r.stdout), (0, "1\n"), r.stderr)
        row = (new / "runs/mac.tsv").read_text().splitlines()[1].split("\t")
        self.assertEqual(row[2:4], [git("rev-parse", "HEAD"), "没跑"])  # 新的 sha 取当前目录的 HEAD


if __name__ == "__main__":
    unittest.main()
