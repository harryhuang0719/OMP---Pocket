"""Checks that run inside the Ubuntu test VMs (Task 17), plus two the Mac suite also runs (demo-fresh, lab-smoke).

Each check prints one line, "PASS <id>：…", "FAIL <id>：…" or "SKIP <id>：…"; FAIL exits 1. SKIP is only for a check whose
own precondition does not hold, and it is not whitelisted: the runner (verify.py) records it as a failure.
Importable on the Mac for the unit tests in tests/linux_cli.py. Python 3.10 or later, standard library only.

  python3 -I tests/linux/checks.py demo-fresh
  python3 -I tests/linux/checks.py lab-smoke
  python3 -I tests/linux/checks.py manifest -                      (the manifest on stdin)
  python3 -I tests/linux/checks.py imagestate <config> --vm <vm>
  python3 -I tests/linux/checks.py fact <id> --vm <vm>             (as the test user)
  sudo -n python3 -I tests/linux/checks.py egress on|count|off [--reset]
  sudo -n python3 -I tests/linux/checks.py systemd <id> --vm <vm>
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
import platform
import pty
import pwd
import re
import select
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path

# python3 -I leaves the script's own directory off sys.path; verify.py holds the VM names and versions. No bytecode
# when this file runs as a script: the runner starts it as root inside the synced tree, and a root-owned __pycache__
# there would make the next tests/linux/vm.sh sync fail to remove the old tree. An importer's interpreter is left as
# it is.
if __name__ == "__main__":
    sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify import CONVERTER, UBUNTU, VMS  # noqa: E402

APP = Path(__file__).resolve().parents[2]
GIT_ENV = {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.fsmonitor", "GIT_CONFIG_VALUE_0": "false"}

OPK = "opk"
OPK_REPO = Path("/home/opk/pocket 50% $x")  # 字面的 $x，不展开
DUMMY = "eyJ" + "x" * 90  # 与 tests/setup.py 相同
HOST = "desk.pocket.internal"  # 与 tests/setup.py 相同
SETUP_PROMPTS = ("Pocket 子域名", "Zero Trust", "Access 放行", "Access 应用", "允许列出", "Tunnel 令牌", "输入 yes")
SETUP_INPUTS = (HOST, "desk-team", "reader@example.invalid", "a" * 64, "y", DUMMY, "yes")
BACKOFF = (5, 10, 20, 40, 60, 60)
MAC_LAB_BANNER = "OMP Pocket · 本机验证。独立 OMP，YOLO，仅开放测试目录写入，模型为固定响应器。"  # 977aa59 scripts/lab.ts 第 42 行
LIMIT_NAMES = ("memory", "map", "disk", "area", "width", "height", "thread", "time")  # 设计稿 6.7
LIMITS_JS = 'import { IMAGE_LIMITS } from "./src/attachments.ts"; console.log(JSON.stringify(IMAGE_LIMITS))'
FACTS = (
    "preconditions",
    "lsof",
    "lsof-missing",
    "pane-pid",
    "ps-locale",
    "bun-enoent",
    "copy-exec",
    "imagemagick",
    "photo-orient",
    "photo-limit",
)
SYSTEMD = (
    "prepare",
    "status-states",
    "on-manual-running",
    "special-path",
    "restart-keeps-native",
    "stop-timing",
    "kill9",
    "backoff",
    "exit-codes",
    "unit-drift",
    "linger-hint",
    "off",
    "unsupervised-no-restart",
    "linger-boot-prepare",
    "linger-boot-check",
    "nolinger-boot-prepare",
    "nolinger-boot-check",
    "cleanup",
)


def blob_id(path: Path) -> str:
    """Git's blob id of a file, or of a symlink's target text, as `git hash-object` gives it."""
    path = Path(path)
    data = os.fsencode(os.readlink(path)) if path.is_symlink() else path.read_bytes()
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def manifest_check(manifest: bytes, root: Path) -> list[tuple[str, str]]:
    """Compare a checkout copy with `git ls-files -s -z` of the commit: (kind, path) for each file that differs."""
    problems = []
    for record in manifest.split(b"\0"):
        if not record:
            continue
        meta, _, raw = record.partition(b"\t")
        mode, oid, _stage = meta.split(b" ")
        if mode == b"160000":  # a submodule has no blob to compare
            continue
        name = os.fsdecode(raw)
        path = Path(root) / name
        try:
            info = path.lstat()
        except FileNotFoundError:
            problems.append(("missing", name))
            continue
        if mode == b"120000":
            if not stat.S_ISLNK(info.st_mode):
                problems.append(("type", name))
                continue
        elif not stat.S_ISREG(info.st_mode):
            problems.append(("type", name))
            continue
        elif (mode == b"100755") != bool(info.st_mode & stat.S_IXUSR):
            problems.append(("mode", name))
        if blob_id(path) != oid.decode():
            problems.append(("content", name))
    return problems


def egress_rules(uids: list[int]) -> list[list[str]]:
    """iptables arguments for the OPK_EGRESS chain: log DNS to the local resolver (each UDP packet, and each TCP
    connection once, by its SYN), let loopback through, then log and reject every other outgoing packet of the given
    users."""
    rules = [["-N", "OPK_EGRESS"], ["-I", "OUTPUT", "1", "-j", "OPK_EGRESS"]]
    for uid in uids:
        for proto in (["-p", "udp"], ["-p", "tcp", "--syn"]):
            rules.append(
                ["-A", "OPK_EGRESS", "-o", "lo", *proto, "--dport", "53", "-m", "owner", "--uid-owner", str(uid)]
                + ["-j", "LOG", "--log-prefix", "opk-dns "]
            )
    rules.append(["-A", "OPK_EGRESS", "-o", "lo", "-j", "RETURN"])
    for uid in uids:
        owner = ["-A", "OPK_EGRESS", "-m", "owner", "--uid-owner", str(uid)]
        rules.append(owner + ["-j", "LOG", "--log-prefix", "opk-egress ", "--log-uid"])
        rules.append(owner + ["-j", "REJECT"])
    return rules


def egress_counts(listing: str) -> tuple[int, int]:
    """(rejected packets, logged DNS queries: UDP packets and TCP connections) from `iptables -L OPK_EGRESS -v -x -n`.
    The prot column is not read: older iptables print a number there, newer ones a name."""
    reject = dns = 0
    for line in listing.splitlines():
        fields = line.split()
        if len(fields) < 3 or not fields[0].isdigit():
            continue
        if fields[2] == "REJECT":
            reject += int(fields[0])
        elif fields[2] == "LOG" and 'prefix "opk-dns "' in line:
            dns += int(fields[0])
    return reject, dns


def limit_pairs(value: object) -> list[tuple[str, str]]:
    """IMAGE_LIMITS as LIMITS_JS prints it: [[name, value], …]. Any other shape is refused, never re-sliced: a new
    shape means the interface with Task 10 changed."""
    if not isinstance(value, list) or not value:
        raise ValueError("IMAGE_LIMITS 不是非空的「名、值」列表：%r" % (value,))
    pairs = []
    for n, item in enumerate(value, 1):
        if not (isinstance(item, list) and len(item) == 2 and all(isinstance(x, str) and x for x in item)):
            raise ValueError("IMAGE_LIMITS 第 %d 项不是「名、值」二元组：%r" % (n, item))
        if item[0] not in LIMIT_NAMES:
            raise ValueError("IMAGE_LIMITS 第 %d 项的名字不在设计稿 6.7 的清单里：%r" % (n, item[0]))
        pairs.append((item[0], item[1]))
    if len({name for name, _ in pairs}) != len(pairs):
        raise ValueError("IMAGE_LIMITS 里有重复的名字")
    return pairs


def start_gaps(t0: int, starts: list[int]) -> list[int]:
    """Seconds between t0 and the first start, then between consecutive starts."""
    return [b - a for a, b in zip([t0] + starts, starts)]


def gaps_ok(gaps: list[int], expected=BACKOFF, tolerance: int = 2) -> bool:
    return len(gaps) >= len(expected) and all(abs(g - e) <= tolerance for g, e in zip(gaps, expected))


def exec_argv(show: str) -> str:
    """The argv[] text of `systemctl show -p ExecStart --value`."""
    m = re.search(r"argv\[\]=(.*?) ; ", show)
    return m.group(1) if m else ""


def redact(line: str) -> str:
    """A line that carries an address (a pairing link, say) is never recorded."""
    return "<地址已隐去>" if re.search(r"https?://\S+", line) else line


def demo_fresh(root: Path, timeout: float = 180) -> tuple[bool, str]:
    """Rebuild OMP-Pocket.html from a copy of the sources (path with a space and CJK on purpose) and compare it byte for
    byte with the committed file. The checkout itself is never written."""
    root = Path(root)
    work = Path(tempfile.mkdtemp(prefix="opk-demo-")) / "离线 演示"
    try:
        work.mkdir()
        for part in ("web", "src", "scripts"):
            shutil.copytree(root / part, work / part, symlinks=True)
        # The self-hosted browser bundle includes this project's MIT notice as
        # well as the icon and dependency notices in web/ and node_modules/.
        for part in ("package.json", "tsconfig.json", "LICENSE"):
            if not (root / part).is_file():
                return False, "复建离线演示缺少 " + part
            shutil.copy2(root / part, work / part)
        if (root / "node_modules").is_dir():
            (work / "node_modules").symlink_to(root / "node_modules")
        try:
            r = subprocess.run(["bun", "scripts/bundle.ts"], cwd=work, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return False, "打包超过 %d 秒没有结束" % timeout
        if r.returncode != 0:
            last = ([line.strip() for line in (r.stdout + r.stderr).splitlines() if line.strip()] or [""])[-1]
            return False, "打包失败，退出码 %d：%s" % (r.returncode, last[:200])
        committed = subprocess.run(
            ["git", "-C", str(root), "show", "HEAD:OMP-Pocket.html"], capture_output=True, env={**os.environ, **GIT_ENV}
        )
        if committed.returncode != 0:
            return False, "读不到 HEAD 里的 OMP-Pocket.html"
        if (work / "OMP-Pocket.html").read_bytes() != committed.stdout:
            return False, "提交的 OMP-Pocket.html 与 web/ 现在的源码不符：执行 bun run demo 并提交"
        return True, "%d 字节，逐字节相同" % len(committed.stdout)
    finally:
        shutil.rmtree(work.parent, ignore_errors=True)


LAB_STATUS = re.compile(r"^已配对 \S+ 进程连接 true 消息数 \d+$")
LAB_CHECK = re.compile(r"^(已验证测试文件内容 \S.*|暂未验证写入)$")


def _echo_pids() -> set[str]:
    """This user's processes whose command line names the lab's fixed responder model."""
    r = subprocess.run(["ps", "-ww", "-U", str(os.getuid()), "-o", "pid=,command="], capture_output=True, text=True)
    return {line.split(None, 1)[0] for line in r.stdout.splitlines() if "pocketlocal/echo-test" in line}


LAB_GRACE = 10  # seconds the lab gets to close its fixture before SIGKILL (fixture.close() alone can take about 4)


def lab_smoke(
    command: list[str], system: str, timeout: float = 60, settle: float = 1.5, check_wait: float = 5
) -> tuple[bool, str]:
    """Drive `bun run lab` (Task 12) through status, check and quit, and check its banner for this system. Every output
    line is redacted before it is kept, so no address reaches the note. `settle`: the pause after the address before
    the first status (Bun's readline drops input that arrives before it reads). `check_wait`: how long check has to
    answer (the spec's 5 seconds; only the unit test passes less)."""
    before = _echo_pids()
    p = subprocess.Popen(
        command,
        cwd=str(APP),
        env={**os.environ, "OMP_POCKET_LANG": "zh"},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    seen: list[str] = []
    pending = b""

    def pump(until, seconds: float, done=lambda: False) -> str | None:
        """Read lines until one satisfies `until` (returned), end of output, `done()` or the deadline (None)."""
        nonlocal pending
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline and not done():
            ready, _, _ = select.select([p.stdout], [], [], 0.1)
            if not ready:
                continue
            chunk = os.read(p.stdout.fileno(), 65536)
            if not chunk:
                return None
            pending += chunk
            while b"\n" in pending:
                raw, pending = pending.split(b"\n", 1)
                line = redact(raw.decode("utf-8", "replace").rstrip("\r"))
                seen.append(line)
                if until(line):
                    return line
        return None

    def say(text: str) -> None:
        with contextlib.suppress(OSError):  # the lab already gone: the next read reports what is missing
            p.stdin.write(text.encode())
            p.stdin.flush()

    try:
        if pump(lambda line: "本机一次性地址" in line, timeout) is None:
            gone = "" if p.poll() is None else "（lab 已退出，退出码 %d）" % p.returncode
            return False, "%g 秒内没有出现本机一次性地址%s" % (timeout, gone)
        time.sleep(settle)
        status = None
        for _ in range(5):
            say("status\n")
            status = pump(LAB_STATUS.match, 2)
            if status:
                break
        if not status:
            return False, "status 没有报告进程连接"
        say("check\n")
        checked = pump(LAB_CHECK.match, check_wait)
        if not checked:
            return False, "check %g 秒内没有回答" % check_wait
        say("quit\n")
        deadline = time.monotonic() + 20
        # Keep reading while it shuts down, so the lab never blocks on a full output pipe.
        pump(lambda line: False, 20, done=lambda: p.poll() is not None)
        try:
            code = p.wait(max(0.1, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            return False, "quit 后 20 秒没有退出"
        if code != 0:
            return False, "quit 后退出码为 %d" % code
        if system == "darwin":
            if any("Linux 无系统沙箱" in line for line in seen):
                return False, "Mac 上出现了「Linux 无系统沙箱」"
            if MAC_LAB_BANNER not in seen:
                return False, "Mac 上的横幅变了"
            banner = MAC_LAB_BANNER
        else:
            banner = MAC_LAB_BANNER + "Linux 无系统沙箱。"
            if banner not in seen:
                return False, "Linux 上的横幅不对：应为 Mac 原文接「Linux 无系统沙箱。」"
        if _echo_pids() - before:
            return False, "退出后留下了测试 OMP 进程"
        return True, "横幅：%s；状态行：%s；check：%s" % (banner, status, checked)
    finally:
        if p.poll() is None:
            # Let the lab shut down by itself first: on stdin EOF and on SIGTERM it closes its fixture
            # (scripts/lab.ts). SIGKILL skips that and leaves the fixture's OMP, which runs in a terminal session of
            # its own outside this process group, and its temporary HOME behind.
            with contextlib.suppress(OSError):
                p.stdin.close()
            with contextlib.suppress(ProcessLookupError):
                os.killpg(p.pid, signal.SIGTERM)
            deadline = time.monotonic() + LAB_GRACE
            with contextlib.suppress(OSError, ValueError):  # keep reading, so the lab never blocks on a full pipe
                pump(lambda line: False, LAB_GRACE, done=lambda: p.poll() is not None)
            with contextlib.suppress(subprocess.TimeoutExpired):
                p.wait(max(0.0, deadline - time.monotonic()))
            if p.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(p.pid, signal.SIGKILL)
                p.wait()
        with contextlib.suppress(OSError):
            p.stdin.close()
        p.stdout.close()


# ---- shared by the checks that run in the VMs (17.4) --------------------------------------------------------------

# The product's list (src/attachments.ts IMAGE_CONVERTERS), written out again on purpose: a fact must not share a
# mistake with the code it checks.
IMAGE_CONVERTERS = ("/usr/bin/magick", "/usr/local/bin/magick", "/usr/bin/convert", "/usr/local/bin/convert")
HEIC_PLUGIN = "libheif-plugin-libde265"
LSOF = Path("/usr/bin/lsof")
LSOF_AWAY = Path("/usr/bin/lsof.opk-away")
CHAIN = "OPK_EGRESS"
EGRESS_SINCE = Path("/run/opk-egress.since")
NO_IPTABLES = "没有 iptables：任务 1 的 provision 应当装好并在检查段报告，先看 provision 日志里 iptables 那一行"
DEAD_MODEL = "http://127.0.0.1:9/v1"  # 起草者定：死端口的假模型，只为让原生 OMP 不进登录向导


class Fail(Exception):
    """A check that did not hold; the message is the note of its FAIL line."""


def need(condition: object, message: str) -> None:
    if not condition:
        raise Fail(message)


_TERM = {"seen": False, "restoring": 0, "deferred": False}


def _on_term(_signum, _frame) -> None:
    """SIGTERM (the in-VM timeout of the runner, or its stop by tag) becomes SystemExit, so every finally block runs and
    puts back what the check moved. A second SIGTERM does not interrupt that, and while a restore runs (restoring())
    the first one is only noted: the SystemExit comes when the restore is done."""
    if _TERM["seen"]:
        return
    _TERM["seen"] = True
    if _TERM["restoring"]:
        _TERM["deferred"] = True
        return
    raise SystemExit(143)


@contextlib.contextmanager
def restoring():
    """A restore that a SIGTERM must not cut short (notes ¶17: every restore finishes inside the 10 s before SIGKILL):
    a SIGTERM that arrives while it runs raises SystemExit(143) only once it is done."""
    _TERM["restoring"] += 1
    try:
        yield
    finally:
        _TERM["restoring"] -= 1
        if _TERM["deferred"] and not _TERM["restoring"]:
            _TERM["deferred"] = False
            raise SystemExit(143)


def restore(what: str, action) -> None:
    """Run a restore of a finally block under restoring(). A failure of it is written to the log, not raised: the
    check's own result (its failure, if any) stays the one reported."""
    with restoring():
        try:
            action()
        except Exception as err:  # noqa: BLE001 - any failure of a restore is recorded, never swallowed silently
            dump("恢复没有做成：" + what, "%s：%s" % (type(err).__name__, err))


_ARMED: list = []  # the restores armed for the finally blocks that are open, as [what, action] lists, innermost last


def arm(what: str, action) -> list:
    """Arm a restore before the try whose finally runs it; that finally disarms it first thing under restoring(). A
    SIGTERM that comes after the try has ended but before the finally has entered restoring() (a few instructions)
    ends the check without the restore; report() then runs every restore that is still armed (run_armed)."""
    entry = [what, action]
    _ARMED.append(entry)
    return entry


def disarm(entry: list) -> None:
    _ARMED[:] = [armed for armed in _ARMED if armed is not entry]


@contextlib.contextmanager
def restore_after(what: str, action):
    """The body, then restore(what, action) however the body ends, armed as arm() says."""
    entry = arm(what, action)
    try:
        yield
    finally:
        with restoring():
            disarm(entry)
            restore(what, action)


def run_armed() -> None:
    """After a SIGTERM ended a check: the restores whose finally did not get as far as restoring(), innermost first.
    No further SIGTERM interrupts them (_on_term acts on the first one only)."""
    while _ARMED:
        restore(*_ARMED.pop())


def run(argv: list, *, timeout: float = 60, input: str | None = None, **kw) -> subprocess.CompletedProcess:
    """subprocess.run with text output; stdin is empty unless input or stdin is given. Under restoring() the command
    starts in a session of its own: the in-VM timeout signals the whole process group of the step, and a restore
    command (sudo -n mv, the fake-mode write, chmod) must not die of that signal halfway."""
    if input is None and "stdin" not in kw:
        kw["stdin"] = subprocess.DEVNULL
    if _TERM["restoring"]:
        kw.setdefault("start_new_session", True)
    return subprocess.run(
        [str(a) for a in argv], capture_output=True, text=True, errors="replace", timeout=timeout, input=input, **kw
    )


def last_line(r: subprocess.CompletedProcess) -> str:
    return ([line.strip() for line in (r.stdout + r.stderr).splitlines() if line.strip()] or [""])[-1][:200]


def dump(title: str, text: str) -> None:
    """Raw output for the step's log, indented and marked so that the runner never reads it as a result line."""
    print("  [%s]" % title)
    for line in (text or "").rstrip("\n").splitlines() or ["（空）"]:
        print("    | " + line)
    sys.stdout.flush()


class Lines:
    """The lines of a pipe, read with a deadline."""

    def __init__(self, pipe):
        self.pipe, self.pending, self.seen = pipe, b"", []

    def until(self, test, seconds: float) -> str | None:
        deadline = time.monotonic() + seconds
        while True:
            while b"\n" in self.pending:
                raw, self.pending = self.pending.split(b"\n", 1)
                line = raw.decode("utf-8", "replace").rstrip("\r")
                self.seen.append(line)
                if test(line):
                    return line
            left = deadline - time.monotonic()
            if left <= 0:
                return None
            if select.select([self.pipe], [], [], min(left, 0.5))[0]:
                chunk = os.read(self.pipe.fileno(), 65536)
                if not chunk:
                    return None
                self.pending += chunk


def end(p: subprocess.Popen | None) -> None:
    """Stop a helper process this check started, and reap it."""
    if p is None or p.poll() is not None:
        return
    p.terminate()
    try:
        p.wait(3)
    except subprocess.TimeoutExpired:
        p.kill()
        p.wait()


def wait_for(test, seconds: float, interval: float = 0.5):
    """Poll every `interval` seconds until test() gives a true value (returned) or the time is up (None)."""
    deadline = time.monotonic() + seconds
    while True:
        value = test()
        if value:
            return value
        if time.monotonic() >= deadline:
            return None
        time.sleep(interval)


def os_release() -> dict:
    info = {}
    for line in Path("/etc/os-release").read_text(errors="replace").splitlines():
        key, sep, value = line.partition("=")
        if sep:
            info[key] = value.strip().strip("\"'")
    return info


def bun_eval(script: str, env: dict | None = None, timeout: float = 120) -> subprocess.CompletedProcess:
    """`bun -e <script>` in the repository root, as the sheet's commands run it."""
    return run(["bun", "-e", script], cwd=APP, env={**os.environ, **(env or {})}, timeout=timeout)


def sha256(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


# ---- manifest and imagestate (gates) ------------------------------------------------------------------------------


def check_manifest(manifest: bytes) -> tuple[bool, str]:
    records = [r for r in manifest.split(b"\0") if r and not r.startswith(b"160000 ")]
    if not records:
        return False, "标准输入里没有 git ls-files -s -z 的内容"
    problems = manifest_check(manifest, APP)
    if problems:
        return False, "%d 处不一致：%s" % (len(problems), "；".join("%s %s" % p for p in problems[:20]))
    return True, "%d 个跟踪文件逐字节一致" % len(records)


def plugin_installed() -> bool:
    r = run(["dpkg-query", "-W", "-f=${db:Status-Abbrev}", HEIC_PLUGIN])
    return r.returncode == 0 and r.stdout.startswith("ii")


def image_config(vm: str) -> str:
    """The image configuration this VM is in now (the table in the sheet's shared definitions)."""
    if not any(os.path.lexists(p) for p in IMAGE_CONVERTERS):
        return "noim"
    if UBUNTU[vm] == "22.04":
        return "im"
    return "im-heic" if plugin_installed() else "im"


def check_imagestate(config: str, vm: str) -> tuple[bool, str]:
    present = [p for p in IMAGE_CONVERTERS if os.path.lexists(p)]
    plugin = plugin_installed()
    problems = []
    if config == "noim":
        if present:
            problems.append("有转换器：" + "、".join(present))
        if plugin:
            problems.append(HEIC_PLUGIN + " 已安装")
    else:
        if not present:
            problems.append("四个候选路径都不存在")
        if config == "im" and UBUNTU[vm] != "22.04" and plugin:
            problems.append(HEIC_PLUGIN + " 已安装")
        if config == "im-heic" and not plugin:
            problems.append(HEIC_PLUGIN + " 没装")
    state = "转换器：%s；%s：%s" % ("、".join(present) or "无", HEIC_PLUGIN, "已装" if plugin else "没装")
    if problems:
        owners = run(["dpkg", "-S", *present]).stdout.strip() if present else ""
        return False, "不是 %s：%s（%s）%s" % (config, "；".join(problems), state, "；属主包：" + owners if owners else "")
    return True, "%s：%s" % (config, state)


# ---- the egress guard (root) --------------------------------------------------------------------------------------

EGRESS_PROBE = (
    "import socket\n"
    "try:\n"
    "    socket.create_connection(('1.1.1.1', 443), 3)\n"
    "    print('connected')\n"
    "except OSError as e:\n"
    "    print(type(e).__name__)\n"
)
# The DNS control: one question over TCP to the local stub resolver, for "localhost", which systemd-resolved answers
# itself (it never forwards that name). It prints what came back: answered, closed, or the error's name.
DNS_STUB = "127.0.0.53"
DNS_PROBE = (
    "import socket, struct\n"
    "q = struct.pack('>6H', 0x6f70, 0x0100, 1, 0, 0, 0) + b'\\x09localhost\\x00' + struct.pack('>2H', 1, 1)\n"
    "try:\n"
    "    s = socket.create_connection(('%s', 53), 3)\n"
    "    s.settimeout(3)\n"
    "    s.sendall(struct.pack('>H', len(q)) + q)\n"
    "    print('answered' if len(s.recv(2)) == 2 else 'closed')\n"
    "except OSError as e:\n"
    "    print(type(e).__name__)\n"
) % DNS_STUB


def iptables_tools() -> list[str]:
    tools = [shutil.which(name) for name in ("iptables", "ip6tables")]
    need(all(tools), NO_IPTABLES)
    return tools


def chain_exists(tool: str) -> bool:
    """By exit code, never by the message: iptables 1.8.7 words a missing chain differently from 1.8.10 and 1.8.11."""
    return run([tool, "-w", "-S", CHAIN]).returncode == 0


def egress_clear(tools: list[str]) -> None:
    for tool in tools:
        for _ in range(50):
            if run([tool, "-w", "-D", "OUTPUT", "-j", CHAIN]).returncode:
                break
        if chain_exists(tool):
            run([tool, "-w", "-F", CHAIN])
            run([tool, "-w", "-X", CHAIN])


def guarded_uids() -> list[int]:
    uids = [int(os.environ["SUDO_UID"])]
    with contextlib.suppress(KeyError):
        uids.append(pwd.getpwnam(OPK).pw_uid)
    return uids


def probe_as(user: pwd.struct_passwd, code: str) -> str:
    """What a probe prints when it runs as this user, or the last line of its output."""
    r = run(
        ["runuser", "-u", user.pw_name, "--", "env", "-i", "PATH=/usr/bin:/bin", "HOME=" + user.pw_dir]
        + ["python3", "-I", "-c", code],
        timeout=30,
        cwd="/",
    )
    return r.stdout.strip() or last_line(r)


def ipv4_counts(tools: list[str]) -> tuple[int, int]:
    """The IPv4 chain's counts: (rejected packets, logged DNS queries)."""
    return egress_counts(run([tools[0], "-w", "-L", CHAIN, "-v", "-x", "-n"]).stdout)


def egress_zero(tools: list[str]) -> None:
    """Zero the counters of both tools; the journal is read from this moment on."""
    for tool in tools:
        run([tool, "-w", "-Z", CHAIN])
    EGRESS_SINCE.write_text("%.6f\n" % time.time())


def egress_on() -> str:
    tools = iptables_tools()
    egress_clear(tools)
    uids = guarded_uids()
    for tool in tools:
        for rule in egress_rules(uids):
            r = run([tool, "-w", *rule])
            need(r.returncode == 0, "%s %s 失败：%s" % (os.path.basename(tool), " ".join(rule), last_line(r)))

    def counted() -> tuple[int, int]:
        return ipv4_counts(tools)

    user = pwd.getpwuid(uids[0])
    said = probe_as(user, EGRESS_PROBE)
    rejected, _ = counted()
    # PP-16 (d): the test user, when it exists (the systemd suite's guard after a reboot), is refused the same way.
    test_user = pwd.getpwuid(uids[1]) if len(uids) > 1 else None
    if test_user is not None:
        theirs = probe_as(test_user, EGRESS_PROBE)
        theirs_rejected = counted()[0] - rejected
    # PP-8: a question over TCP to the stub resolver is counted as DNS.
    answer = probe_as(user, DNS_PROBE)
    dns = counted()[1]
    if test_user is not None:  # CHK-R5 (b): the test user's questions are counted too
        theirs_answer = probe_as(test_user, DNS_PROBE)
        theirs_dns = counted()[1] - dns
    egress_zero(tools)
    need(
        said == "ConnectionRefusedError" and rejected >= 1,
        "阳性对照没有被拦下：以 %s 连 1.1.1.1:443 得到「%s」，IPv4 REJECT 计数 %d" % (user.pw_name, said, rejected),
    )
    notes = ["uid %s" % "、".join(map(str, uids))]
    notes.append("阳性对照（%s 连 1.1.1.1:443）被拒：ConnectionRefusedError，IPv4 REJECT 计数 %d" % (user.pw_name, rejected))
    if test_user is not None:
        need(
            theirs == "ConnectionRefusedError" and theirs_rejected >= 1,
            "阳性对照没有被拦下：以 %s 连 1.1.1.1:443 得到「%s」，IPv4 REJECT 计数多了 %d"
            % (test_user.pw_name, theirs, theirs_rejected),
        )
        notes.append(
            "阳性对照（%s 连 1.1.1.1:443）被拒：ConnectionRefusedError，IPv4 REJECT 计数多了 %d"
            % (test_user.pw_name, theirs_rejected)
        )
    else:
        notes.append("测试用户 %s 还不存在，没有以它做阳性对照" % OPK)
    need(
        dns >= 1,
        "DNS 阳性对照没有计入：以 %s 经 TCP 向 %s:53 问 localhost 得到「%s」，IPv4 opk-dns 计数 %d"
        % (user.pw_name, DNS_STUB, answer, dns),
    )
    notes.append("DNS 阳性对照（%s 经 TCP 向 %s:53 问 localhost，得到 %s）计入 opk-dns：IPv4 计数 %d" % (
        user.pw_name, DNS_STUB, answer, dns))
    if test_user is not None:
        need(
            theirs_dns >= 1,
            "DNS 阳性对照没有计入：以 %s 经 TCP 向 %s:53 问 localhost 得到「%s」，IPv4 opk-dns 计数多了 %d"
            % (test_user.pw_name, DNS_STUB, theirs_answer, theirs_dns),
        )
        notes.append("DNS 阳性对照（%s 经 TCP 向 %s:53 问 localhost，得到 %s）计入 opk-dns：IPv4 计数多了 %d" % (
            test_user.pw_name, DNS_STUB, theirs_answer, theirs_dns))
    return "；".join(notes + ["计数已清零"])


def egress_add(uid: int) -> bool:
    """When the guard is on, also guard this uid (the systemd suite opens the guard before prepare creates opk)."""
    tools = iptables_tools()
    if not all(chain_exists(tool) for tool in tools):
        return False
    rules = egress_rules([uid])
    dns, log_reject = [rule for rule in rules if "opk-dns " in rule], rules[-2:]
    for tool in tools:
        if run([tool, "-w", "-C", *log_reject[-1][1:]]).returncode == 0:
            continue  # this uid is guarded already (a second prepare reuses the uid)
        inserted = [["-I", CHAIN, str(n), *rule[2:]] for n, rule in enumerate(dns, 1)]  # before -o lo -j RETURN
        for rule in (*inserted, *log_reject):
            r = run([tool, "-w", *rule])
            need(r.returncode == 0, "%s %s 失败：%s" % (os.path.basename(tool), " ".join(rule), last_line(r)))
    return True


def combined_counts(tools: list[str]) -> tuple[int, int]:
    """Read every address family before clearing either chain."""
    rejected = dns = 0
    for tool in tools:
        r = run([tool, "-w", "-L", CHAIN, "-v", "-x", "-n"])
        need(r.returncode == 0, "%s 里没有 %s 链：出网闸没有打开" % (os.path.basename(tool), CHAIN))
        n, d = egress_counts(r.stdout)
        rejected, dns = rejected + n, dns + d
    return rejected, dns


def egress_count(reset: bool) -> list[str]:
    tools = iptables_tools()
    rejected, dns = combined_counts(tools)
    lines = ["egress reject=%d dns=%d" % (rejected, dns)]
    if rejected:
        try:
            since = ["--since=@" + EGRESS_SINCE.read_text().strip()]
        except OSError:
            since = []
        j = run(["journalctl", "-k", "--no-pager", "-o", "cat", "-g", "opk-egress ", *since], timeout=60)
        for line in j.stdout.splitlines()[-5:]:
            fields = dict(re.findall(r"\b(DST|DPT|PROTO|UID)=(\S+)", line))
            lines.append(" ".join("%s=%s" % (k, fields[k]) for k in ("DST", "PROTO", "DPT", "UID") if k in fields))
    if reset:
        for tool in tools:
            run([tool, "-w", "-Z", CHAIN])
        EGRESS_SINCE.write_text("%.6f\n" % time.time())
    return lines


def egress_off() -> str:
    tools = iptables_tools()
    egress_clear(tools)
    left = [os.path.basename(tool) for tool in tools if chain_exists(tool)]
    need(not left, "%s 里还有 %s 链" % ("、".join(left), CHAIN))
    with contextlib.suppress(FileNotFoundError):
        EGRESS_SINCE.unlink()
    return "iptables、ip6tables 里都没有 %s 链" % CHAIN


# ---- environment facts (as the test user) -------------------------------------------------------------------------


def _version(argv: list[str], pattern: str) -> str:
    exe = shutil.which(argv[0])
    if not exe:
        return "无"
    try:
        r = run([exe, *argv[1:]], timeout=30)
    except (OSError, subprocess.SubprocessError):
        return "无法运行"
    m = re.search(pattern, r.stdout + r.stderr)
    return m.group(m.lastindex or 0) if m else "?"


def versions_line() -> str:
    try:
        playwright = json.loads((APP / "node_modules/playwright/package.json").read_text())["version"]
    except (OSError, ValueError, KeyError):
        playwright = "无"
    return "versions: python=%s tmux=%s lsof=%s omp=%s bun=%s node=%s cloudflared=%s playwright=%s" % (
        platform.python_version(),
        _version(["tmux", "-V"], r"tmux (\S+)"),
        _version(["lsof", "-v"], r"revision: (\S+)"),
        _version(["omp", "--version"], r"\d+\.\d+\.\d+"),
        _version(["bun", "--version"], r"\d+\.\d+\.\d+"),
        _version(["node", "--version"], r"v?\d+\.\d+\.\d+"),
        _version(["cloudflared", "--version"], r"\d{4}\.\d+\.\d+"),
        playwright,
    )


def elf_machine(path: Path) -> int | None:
    try:
        with open(path, "rb") as f:
            head = f.read(20)
    except OSError:
        return None
    if len(head) < 20 or head[:4] != b"\x7fELF" or head[5] not in (1, 2):
        return None
    return struct.unpack("<H" if head[5] == 1 else ">H", head[18:20])[0]


def fact_preconditions(vm: str) -> str:
    problems = []

    def check(ok: object, text: str) -> None:
        if not ok:
            problems.append(text)

    machine = os.uname().machine
    check(machine == "aarch64", "uname -m 为 " + machine)
    version = os_release().get("VERSION_ID", "")
    check(version == UBUNTU[vm], "VERSION_ID 为 %s，应为 %s" % (version, UBUNTU[vm]))
    for name in ("zsh", "brew"):
        found = shutil.which(name)
        check(not found, "有 %s：%s" % (name, found))
    check(not os.path.lexists("/home/linuxbrew"), "/home/linuxbrew 存在")
    locales = run(["locale", "-a"]).stdout.split()
    check(not any(re.fullmatch(r"en_US\.utf-?8", name, re.I) for name in locales), "locale -a 里有 en_US.utf8")
    comm = Path("/proc/1/comm").read_text().strip()
    check(comm == "systemd", "/proc/1/comm 为 " + comm)
    check(os.getuid() != 0, "以 root 运行")
    check(sys.version_info[:2] >= (3, 10), "Python " + platform.python_version())
    tmux = shutil.which("tmux")
    tmux_said = run([tmux, "-V"]).stdout.strip() if tmux else "（没有 tmux）"
    m = re.match(r"tmux (?:next-)?(\d+)\.(\d+)", tmux_said)
    check(m and (int(m[1]), int(m[2])) >= (3, 2), "tmux -V 为「%s」" % tmux_said)
    check(LSOF.is_file(), "/usr/bin/lsof 不存在")
    omp = Path.home() / ".local/bin/omp"
    omp_said = run([omp, "--version"]).stdout.strip() if omp.is_file() else "（没有这个文件）"
    check(re.search(r"\b19\.6\.1\b", omp_said), "~/.local/bin/omp --version 为「%s」" % omp_said)
    machine_id = elf_machine(omp)
    check(machine_id == 183, "~/.local/bin/omp 的 ELF e_machine 为 %s，应为 183（aarch64）" % machine_id)
    print(versions_line())
    need(not problems, "；".join(problems))
    return (
        "aarch64；Ubuntu %s；没有 zsh、brew、/home/linuxbrew 和 en_US.utf8；PID 1 为 systemd；uid %d；Python %s；%s；%s；"
        "omp 19.6.1（ELF e_machine 183）"
    ) % (
        version,
        os.getuid(),
        platform.python_version(),
        tmux_said,
        LSOF,
    )


HOLD = (
    "import socket, sys, time\n"
    "s = socket.create_connection(('127.0.0.1', int(sys.argv[1])))\n"
    "print('connected', flush=True)\n"
    "time.sleep(300)\n"
)


class Peers:
    """A listener on 127.0.0.1:0 in this process and client processes that connect to it."""

    def __init__(self):
        self.server = socket.socket()
        self.server.bind(("127.0.0.1", 0))
        self.server.listen(8)
        self.server.settimeout(10)
        self.port = self.server.getsockname()[1]
        self.procs: list[subprocess.Popen] = []
        self.conns: list[socket.socket] = []

    def connect(self) -> tuple[subprocess.Popen, socket.socket]:
        p = subprocess.Popen(
            [sys.executable, "-I", "-c", HOLD, str(self.port)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE
        )
        self.procs.append(p)
        need(Lines(p.stdout).until(lambda line: line == "connected", 10), "前置不成立：客户端连不上 127.0.0.1:%d" % self.port)
        conn, _ = self.server.accept()
        self.conns.append(conn)
        return p, conn

    def close(self) -> None:
        for p in self.procs:
            end(p)
            p.stdout.close()
        for conn in self.conns:
            conn.close()
        self.server.close()


def lsof_state(listing: str, pid: int) -> str:
    """The TCP state lsof -F...T reports for pid's first socket."""
    current = 0
    for line in listing.splitlines():
        if line.startswith("p"):
            current = int(line[1:]) if line[1:].isdigit() else 0
        elif current == pid and line.startswith("TST="):
            return line[4:]
    return "（lsof 没有列出它）"


LSOF_JS = (
    'import { clients, lsofPath } from "./src/desktop.ts"; const t = performance.now(); '
    "const s = clients(Number(process.env.PORT)); "
    "console.log(JSON.stringify({ lsof: lsofPath(), pids: [...s], ms: Math.round(performance.now() - t) }))"
)


def fact_lsof(vm: str) -> str:
    peers = Peers()
    try:
        a, _ = peers.connect()
        b, conn_b = peers.connect()
        conn_b.close()  # the server closes its side, so client B is left in CLOSE_WAIT
        time.sleep(0.3)
        where = "-iTCP@127.0.0.1:%d" % peers.port
        control = run([LSOF, "-nP", "-a", where, "-FpcnT"]).stdout
        dump("对照：lsof -nP -a %s -FpcnT（不按状态过滤）" % where, control)
        state = lsof_state(control, b.pid)
        need(state == "CLOSE_WAIT", "前置不成立：客户端 B（%d）的状态是 %s，不是 CLOSE_WAIT" % (b.pid, state))
        listing = run([LSOF, "-nP", "-a", where, "-sTCP:ESTABLISHED", "-Fpcn"]).stdout
        dump("lsof -nP -a %s -sTCP:ESTABLISHED -Fpcn" % where, listing)
        dump("lsof -v", run([LSOF, "-v"]).stderr)
        r = bun_eval(LSOF_JS, {"PORT": str(peers.port)})
        dump("PORT=%d bun -e …clients()…（退出码 %d）" % (peers.port, r.returncode), r.stdout + r.stderr)
        need(r.returncode == 0, "bun 退出码 %d：%s" % (r.returncode, last_line(r)))
        got = json.loads(r.stdout.strip().splitlines()[-1])
        problems = []
        if got.get("pids") != [a.pid]:
            problems.append("pids 为 %s，应为 [%d]（A）" % (got.get("pids"), a.pid))
        if got.get("lsof") != str(LSOF):
            problems.append("lsof 为 %s，应为 %s" % (got.get("lsof"), LSOF))
        if not (isinstance(got.get("ms"), int) and got["ms"] < 1000):
            problems.append("用时 %s ms，应小于 1000" % got.get("ms"))
        need(not problems, "；".join(problems))
        return "pids=[%d]（A）；B（%d）在 CLOSE_WAIT，被 -sTCP:ESTABLISHED 滤掉；lsof=%s；%d ms" % (a.pid, b.pid, LSOF, got["ms"])
    finally:
        peers.close()


MISSING_JS = (
    'import { clients } from "./src/desktop.ts"; import { existsSync } from "node:fs"; '
    "const port = Number(process.env.PORT); "
    "const say = (step) => console.log(JSON.stringify({ step, pids: [...clients(port)] })); "
    "const wait = async (flag) => { while (!existsSync(flag)) await Bun.sleep(50); }; "
    'say("before"); await wait(process.env.AWAY); say("missing-1"); say("missing-2"); '
    'await wait(process.env.BACK); say("after");'
)


def sudo(*argv, timeout: float = 30) -> subprocess.CompletedProcess:
    return run(["sudo", "-n", *argv], timeout=timeout)


def lsof_identity() -> tuple[str, int, int, int]:
    st = LSOF.stat()
    return sha256(LSOF), stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid


def put_lsof_back() -> str:
    """Move lsof back (finally blocks and the self-heal guard), under restoring(); never raises otherwise, the caller
    judges the result."""
    with restoring():
        if not LSOF_AWAY.exists() or LSOF.exists():
            return ""
        r = sudo("mv", LSOF_AWAY, LSOF)
        return "已用 sudo -n mv 挪回" if r.returncode == 0 else "sudo -n mv 没能挪回（%s）" % last_line(r)


def fact_lsof_missing(vm: str) -> str:
    peers = flags = bun = None
    restored = ""
    armed = arm("/usr/bin/lsof 挪回", put_lsof_back)
    try:
        # Inside the try: the listing in the finally comes after every run, these early failures included (note ¶5).
        if not LSOF.exists() and LSOF_AWAY.exists():
            raise Fail("上一次没有把 /usr/bin/lsof 挪回来：" + put_lsof_back())
        need(sudo("true").returncode == 0, "前置不成立：sudo -n")
        need(
            LSOF.is_file() and not LSOF_AWAY.exists(), "前置不成立：/usr/bin/lsof 不在，或 /usr/bin/lsof.opk-away 已经存在"
        )
        before = lsof_identity()
        peers = Peers()
        flags = Path(tempfile.mkdtemp(prefix="opk-lsof-"))
        a, _ = peers.connect()
        env = {**os.environ, "PORT": str(peers.port), "AWAY": str(flags / "away"), "BACK": str(flags / "back")}
        bun = subprocess.Popen(
            ["bun", "-e", MISSING_JS],
            cwd=APP,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        out = Lines(bun.stdout)
        need(out.until(lambda line: '"before"' in line, 30), "bun 没有报告 before：%s" % (out.seen[-3:],))
        r = sudo("mv", LSOF, LSOF_AWAY)
        need(r.returncode == 0, "sudo -n mv 没能挪走 /usr/bin/lsof：" + last_line(r))
        (flags / "away").touch()
        missing = out.until(lambda line: '"missing-2"' in line, 15)
        restored = put_lsof_back()
        need(missing, "挪走 lsof 以后 bun 没有报告 missing-1、missing-2：%s" % (out.seen[-3:],))
        need(LSOF.exists(), "没能把 /usr/bin/lsof 挪回来：" + restored)
        (flags / "back").touch()
        need(out.until(lambda line: '"after"' in line, 15), "挪回 lsof 以后 bun 没有报告 after：%s" % (out.seen[-3:],))
        bun.wait(15)
        err = bun.stderr.read().decode("utf-8", "replace")
    finally:
        with restoring():  # a SIGTERM here waits until lsof is back and the listing is in the log
            disarm(armed)
            restored = put_lsof_back() or restored
            end(bun)
            if peers is not None:
                peers.close()
            if flags is not None:
                shutil.rmtree(flags, ignore_errors=True)
            listed = run(["ls", "-l", LSOF, LSOF_AWAY])
            dump("结束后 ls -l /usr/bin/lsof /usr/bin/lsof.opk-away", listed.stdout + listed.stderr)
    dump("bun 的 stdout", "\n".join(out.seen))
    dump("bun 的 stderr（退出码 %s）" % bun.returncode, err)
    steps = {}
    for line in out.seen:
        with contextlib.suppress(ValueError, AttributeError, TypeError):
            item = json.loads(line)
            steps[item["step"]] = item["pids"]
    problems = []
    for step, want in (("before", [a.pid]), ("missing-1", []), ("missing-2", []), ("after", [a.pid])):
        if steps.get(step) != want:
            problems.append("%s 为 %s，应为 %s" % (step, steps.get(step), want))
    said = [line for line in err.splitlines() if line == "lsof unavailable"]
    if len(said) != 1:
        problems.append("stderr 里「lsof unavailable」有 %d 行，应恰好 1 行" % len(said))
    if not LSOF.exists() or lsof_identity() != before:
        problems.append("/usr/bin/lsof 与挪走前不同：%s → %s" % (before, lsof_identity() if LSOF.exists() else "不存在"))
    if LSOF_AWAY.exists():
        problems.append("/usr/bin/lsof.opk-away 还在")
    need(not problems, "；".join(problems))
    return "before、after 为 [%d]（A），lsof 挪走时两次都是 []；stderr 恰好一行 lsof unavailable；lsof 已挪回（sha256 %s…，模式 %o，属主 %d:%d）" % (
        a.pid,
        before[0][:12],
        before[1],
        before[2],
        before[3],
    )


def omp_agent_files(base_url: str = DEAD_MODEL) -> dict[str, str]:
    """~/.omp/agent/models.yml and config.yml, written the way scripts/fixture.ts writes them."""
    model = {
        "id": "echo-test",
        "name": "Echo Test",
        "reasoning": False,
        "input": ["text", "image"],
        "contextWindow": 65536,
        "maxTokens": 2048,
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
    }
    provider = {"api": "openai-completions", "baseUrl": base_url, "apiKey": "OMP_POCKET_FAKE_KEY", "authHeader": True}
    config = {
        "startup": {"quiet": True, "setupWizard": False, "changelogMode": "hidden"},
        "update": {"auto": False},
        "spelling": {"autocomplete": "off"},
        "composer": {"predictions": False},
        "autoResume": False,
        "memory": {"backend": "off"},
    }
    return {
        "models.yml": json.dumps({"providers": {"pocketlocal": {**provider, "models": [model]}}}),
        "config.yml": json.dumps(config),
    }


def fixture_env(home: Path, agent: Path) -> dict[str, str]:
    """fixtureEnv() of scripts/fixture.ts on Linux, for pane-pid's OMP. Its proxies are DEAD_PROXY (the fixture's,
    pinned to scripts/fixture.ts by a unit test): a closed local port, so the OMP under test never reaches the network
    (the egress guard counts any attempt)."""
    return {
        "PATH": "/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin",
        "HOME": str(home),
        "TMPDIR": str(home),
        "USER": "pocket",
        "LOGNAME": "pocket",
        "SHELL": "/bin/bash",
        "TERM": "xterm-256color",
        "COLORTERM": "truecolor",
        "LANG": "C.UTF-8",
        "OMP_SKIP_SETUP": "1",
        "PI_CODING_AGENT_DIR": str(agent),
        "PI_CONFIG_DIR": ".omp",
        "OMP_DAEMON_IDLE_GRACE_MS": "300",
        **dict(DEAD_PROXY),
        "PI_NO_DESKTOP_NOTIFY": "1",
        "PI_PYTHON_SKIP_CHECK": "1",
        "DO_NOT_TRACK": "1",
        "OMP_POCKET_FAKE_KEY": "opk-pane-pid",
    }


def fact_pane_pid(vm: str) -> str:
    tmp = Path(tempfile.mkdtemp(prefix="opk-pane-"))
    bucket = Path("/var/tmp/opk-bucket")
    sockets = {"omp": tmp / "t.sock", "control": tmp / "c.sock"}
    try:
        home = tmp / "home"
        agent = home / ".omp/agent"
        agent.mkdir(parents=True, mode=0o700)
        for name, text in omp_agent_files().items():
            (agent / name).write_text(text)
        omp = tmp / "omp"
        shutil.copy2(Path.home() / ".local/bin/omp", omp)  # like scripts/fixture.ts: a copy of the user's omp
        python = shutil.which("python3")
        env = fixture_env(home, agent)
        groups = {
            "omp": [str(omp), "--offline", "--no-title"],
            "control": [python, "-c", "import time; time.sleep(30)"],
        }

        def pane(sock: Path, name: str, argv: list[str], cwd: Path) -> int:
            r = run(
                ["tmux", "-S", sock, "-f", "/dev/null", "new-session", "-d", "-s", name, "-P", "-F", "#{pane_pid}"]
                + ["-x", "120", "-y", "36", "-c", cwd, "--", *argv],
                env=env,
                cwd=cwd,
            )
            need(r.returncode == 0 and r.stdout.strip().isdigit(), "tmux new-session 失败：" + last_line(r))
            return int(r.stdout.strip())

        pids = {group: pane(sockets[group], "probe", argv, home) for group, argv in groups.items()}
        time.sleep(2)
        notes, problems = [], []
        for group, pid in pids.items():
            program = os.path.realpath(groups[group][0])
            listed = run(["tmux", "-S", sockets[group], "list-panes", "-F", "#{pane_pid}"]).stdout.split()
            dump("%s 组 tmux list-panes -F '#{pane_pid}'" % group, " ".join(listed))
            try:
                exe = os.path.realpath(os.readlink("/proc/%d/exe" % pid))
            except OSError:
                exe = None
            if exe == program and str(pid) in listed:
                notes.append("%s 组 pane_pid %d 就是 %s（list-panes 报 %s）" % (group, pid, program, " ".join(listed)))
                continue
            if group == "omp":
                screen = run(["tmux", "-S", sockets[group], "capture-pane", "-p", "-t", "probe"]).stdout
                dump("OMP 组的窗口内容", screen)
                if exe is None:
                    problems.append("OMP 起不来（pane_pid %d 已不在）" % pid)
                else:
                    problems.append("pane_pid 不是 OMP：%d 的 exe 为 %s，list-panes 报 %s" % (pid, exe, listed))
            else:
                problems.append("对照组不成立：pane_pid %d 的 exe 为 %s，list-panes 报 %s" % (pid, exe, listed))
        need(not problems, "；".join(problems))
        # Record only (Task 15 review): the session bucket OMP makes for a working directory outside HOME and outside
        # the temporary directory. OMP 19.6.1's code says --var-tmp-opk-bucket--.
        shutil.rmtree(bucket, ignore_errors=True)
        bucket.mkdir(mode=0o700)
        sessions = agent / "sessions"
        known = set(os.listdir(sessions)) if sessions.is_dir() else set()
        pane(sockets["omp"], "bucket", groups["omp"], bucket)
        made = wait_for(lambda: sorted(set(os.listdir(sessions)) - known) if sessions.is_dir() else None, 10)
        notes.append("工作目录 %s 的会话目录：%s" % (bucket, "、".join(made) if made else "10 秒内没有新建"))
        return "；".join(notes)
    finally:
        for sock in sockets.values():
            if sock.exists():
                run(["tmux", "-S", sock, "kill-server"])
        time.sleep(0.5)
        shutil.rmtree(tmp, ignore_errors=True)
        shutil.rmtree(bucket, ignore_errors=True)


def fact_ps_locale(vm: str) -> str:
    folder = Path("/tmp/opk-中文目录")
    target = folder / "会话.jsonl"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    target.write_text("")
    p = subprocess.Popen([shutil.which("python3"), "-c", "import time; time.sleep(60)", str(target)])
    try:
        time.sleep(0.3)
        base = {k: v for k, v in os.environ.items() if k != "LC_ALL" and not k.startswith("LC_")}
        outs = {}
        for lang in ("C", "C.UTF-8", "en_US.UTF-8"):
            argv = ["/bin/ps", "-o", "args=", "-p", str(p.pid)]
            r = subprocess.run(argv, env={**base, "LANG": lang}, capture_output=True, timeout=30)
            outs[lang] = r.stdout
            dump("LANG=%s 下 /bin/ps -o args= 的十六进制" % lang, r.stdout.hex())
        path = str(target).encode()
        problems = []
        if path not in outs["C.UTF-8"]:
            problems.append("C.UTF-8 下不含原路径")
        for lang in ("C", "en_US.UTF-8"):
            if path in outs[lang] or b"?" not in outs[lang]:
                problems.append("%s 下%s" % (lang, "含原路径" if path in outs[lang] else "没有 ?"))
        need(not problems, "；".join(problems))
        return "C.UTF-8 下逐字含 %s；C 和 en_US.UTF-8（没生成）下都换成了 ?" % target
    finally:
        end(p)
        shutil.rmtree(folder, ignore_errors=True)


ENOENT_JS = (
    'try { Bun.spawn(["/nonexistent/opk-missing"]) } catch (e) { console.log("spawn", e.code) } '
    'try { Bun.spawnSync(["/nonexistent/opk-missing"]) } catch (e) { console.log("spawnSync", e.code) }'
)


def fact_bun_enoent(vm: str) -> str:
    r = bun_eval(ENOENT_JS)
    dump("bun -e（退出码 %d）" % r.returncode, r.stdout + r.stderr)
    need(
        r.stdout.splitlines() == ["spawn ENOENT", "spawnSync ENOENT"],
        "输出不是恰好两行 spawn ENOENT、spawnSync ENOENT：%r" % r.stdout[:200],
    )
    return "Bun.spawn 和 Bun.spawnSync 都同步抛出 ENOENT"


COPY_JS = (
    'import { copyFileSync, constants, mkdtempSync } from "node:fs"; import { join } from "node:path"; '
    'import { tmpdir } from "node:os"; const source = Bun.which("omp"); if (!source) throw new Error("omp missing"); '
    'const copy = join(mkdtempSync(join(tmpdir(), "opk-")), "omp"); '
    "copyFileSync(source, copy, constants.COPYFILE_FICLONE); console.log(copy);"
)


def fact_copy_exec(vm: str) -> str:
    r = bun_eval(COPY_JS)
    dump("bun -e 复制 omp（退出码 %d）" % r.returncode, r.stdout + r.stderr)
    need(r.returncode == 0 and r.stdout.strip(), "复制失败：" + last_line(r))
    copy = Path(r.stdout.strip().splitlines()[-1])
    try:
        mode = copy.stat().st_mode
        v = run([copy, "--version"], timeout=30)
        dump("副本 --version（退出码 %d）" % v.returncode, v.stdout + v.stderr)
        mount = run(["findmnt", "-no", "FSTYPE,OPTIONS", "-T", "/tmp"]).stdout.strip()
        dump("findmnt -no FSTYPE,OPTIONS -T /tmp", mount)
        fstype, _, options = mount.partition(" ")
        problems = []
        if not mode & stat.S_IXUSR:
            problems.append("副本没有属主可执行位（%o）" % stat.S_IMODE(mode))
        if v.returncode != 0 or "19.6.1" not in v.stdout:
            problems.append("副本 --version 退出码 %d：%s" % (v.returncode, last_line(v)))
        if "noexec" in options.strip().split(","):
            problems.append("/tmp 挂载带 noexec：" + options.strip())
        need(not problems, "；".join(problems))
        return "副本 %o 可执行，--version 为 %s；/tmp 是 %s（%s），没有 noexec" % (
            stat.S_IMODE(mode),
            v.stdout.strip(),
            fstype,
            options.strip(),
        )
    finally:
        if copy.parent.name.startswith("opk-") and copy.parent.parent == Path("/tmp"):
            shutil.rmtree(copy.parent, ignore_errors=True)


def converter() -> str | None:
    """The converter the product picks: the first candidate that is an executable regular file."""
    return next((p for p in IMAGE_CONVERTERS if os.path.isfile(p) and os.access(p, os.X_OK)), None)


def magick(tool: str, *args, tmp: Path | None = None, timeout: float = 60) -> subprocess.CompletedProcess:
    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}
    if tmp is not None:
        env.update(TMPDIR=str(tmp), MAGICK_TEMPORARY_PATH=str(tmp))
    return run([tool, *args], env=env, cwd=tmp or "/", timeout=timeout)


RESOURCE = re.compile(r"^\s*(Width|Height|Area|Memory|Map|Disk|Thread|Time):\s*(\S+)", re.M)


def resource_amount(text: str) -> float:
    """ImageMagick's way of writing a resource value: i = 1024 steps, none = 1000, a final P is the pixel unit (IM7
    writes 32000P), unlimited = infinity. The same rule as amount() in tests/image-linux.ts."""
    if text == "unlimited":
        return math.inf
    m = re.fullmatch(r"([\d.]+)(?:([KMGTPE])(i?))??[BP]?", text)
    if not m:
        raise ValueError("读不懂的资源值：" + text)
    power = "KMGTPE".index(m[2]) + 1 if m[2] else 0
    return float(m[1]) * (1024 if m[3] else 1000) ** power


def resources(tool: str, *extra: str) -> tuple[dict, str]:
    # The trailing null: is an output argument: IM7's magick takes the last argument as the output file.
    r = magick(tool, *extra, "-list", "resource", "null:")
    need(
        r.returncode == 0,
        "%s %s -list resource null: 退出码 %d：%s" % (tool, " ".join(extra), r.returncode, last_line(r)),
    )
    return {name: resource_amount(value) for name, value in RESOURCE.findall(r.stdout)}, r.stdout


def heic_decodes(tool: str) -> bool:
    tmp = Path(tempfile.mkdtemp(prefix="opk-heic-"))
    try:
        shutil.copyfile(APP / "scripts/probe.heic", tmp / "photo")
        r = magick(tool, "heic:%s[0]" % (tmp / "photo"), "JPEG:%s" % (tmp / "preview.jpg"), tmp=tmp)
        out = tmp / "preview.jpg"
        head = out.read_bytes()[:2] if out.is_file() else b""
        title = "%s heic:…/photo[0] JPEG:…/preview.jpg（退出码 %d，输出开头 %s）" % (tool, r.returncode, head.hex() or "无")
        dump(title, r.stderr)
        return r.returncode == 0 and head == b"\xff\xd8"
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def fact_imagemagick(vm: str) -> str:
    config = image_config(vm)
    dump(
        "四个候选路径",
        "\n".join(
            "%s：%s" % (p, "存在，真实路径 " + os.path.realpath(p) if os.path.lexists(p) else "不存在")
            for p in IMAGE_CONVERTERS
        ),
    )
    if config == "noim":
        return "noim：四个候选路径都不存在"
    tool = converter()
    need(tool, "有候选路径，但没有一个是可执行的普通文件")
    present = [p for p in IMAGE_CONVERTERS if os.path.lexists(p)]
    head = (magick(tool, "-version").stdout.splitlines() or [""])[0]
    dump(tool + " -version 的第一行", head)
    dump(tool + " -list resource null:", resources(tool)[1])
    dump(tool + " -list policy null:", magick(tool, "-list", "policy", "null:").stdout)
    listed = magick(tool, "-list", "format", "null:").stdout.splitlines()
    formats = [line.strip() for line in listed if re.match(r"\s*HEIC\b", line)]
    dump("-list format 里的 HEIC", "\n".join(formats) or "没有")
    problems = []
    if UBUNTU[vm] == "26.04":
        want_paths, want_major = ["/usr/bin/magick", "/usr/bin/convert"], "7"
    else:
        want_paths, want_major = ["/usr/bin/convert"], "6"
    if present != want_paths:
        problems.append("候选路径为 %s，应为 %s（设计稿 6.7）" % (present, want_paths))
    if tool != CONVERTER[vm]:
        problems.append("产品会选 %s，应为 %s" % (tool, CONVERTER[vm]))
    major = re.search(r"ImageMagick (\d+)\.", head)
    if not major or major[1] != want_major:
        problems.append("版本行为「%s」，应为 ImageMagick %s" % (head, want_major))
    decodes = heic_decodes(tool)
    want_heic = config == "im-heic" or UBUNTU[vm] == "22.04"
    if decodes != want_heic:
        problems.append("HEIC %s，%s 配置应%s" % ("能解" if decodes else "解不了", config, "能解" if want_heic else "解不了"))
    r = bun_eval(LIMITS_JS)
    dump("bun -e LIMITS_JS（退出码 %d）" % r.returncode, r.stdout + r.stderr)
    need(r.returncode == 0, "读不到 IMAGE_LIMITS：退出码 %d；%s" % (r.returncode, last_line(r)))
    try:
        pairs = limit_pairs(json.loads(r.stdout))
    except ValueError as err:
        raise Fail(str(err)) from None
    if len(pairs) < len(LIMIT_NAMES):
        problems.append("IMAGE_LIMITS 只有 %d 项，少于设计稿 6.7 的 %d 项" % (len(pairs), len(LIMIT_NAMES)))
    policy, _ = resources(tool)
    applied = []
    for name, value in pairs:
        key = name.capitalize()
        after, _ = resources(tool, "-limit", name, value)
        if key not in policy or key not in after:
            problems.append("-list resource 里没有 " + key)
            continue
        applied.append("%s %s：policy %s → 生效 %s" % (name, value, policy[key], after[key]))
        if after[key] > policy[key]:
            problems.append("%s 放宽了：%s → %s" % (name, policy[key], after[key]))
    dump("每一项 -limit <名> <值> -list resource null: 读出的生效值", "\n".join(applied))
    need(not problems, "；".join(problems))
    return "%s：%s（%s），HEIC %s；IMAGE_LIMITS 的 %d 项都没有放宽 policy" % (
        config,
        tool,
        head,
        "能解" if decodes else "解不了",
        len(pairs),
    )


IMAGE_JS = (
    'import { imageForModel } from "./src/attachments.ts"; import { readFileSync, writeFileSync } from "node:fs"; '
    'import { basename } from "node:path"; '
    'for (const file of (process.env.OPK_IMAGES ?? "").split("\\n").filter(Boolean)) { '
    "try { const out = await imageForModel({ name: basename(file), bytes: readFileSync(file) }); "
    'writeFileSync(file + ".out", Buffer.from(out.data, "base64")); '
    "console.log(JSON.stringify({ file, ok: true, mimeType: out.mimeType })); } "
    "catch (e) { console.log(JSON.stringify({ file, ok: false, status: e?.status ?? null, code: e?.code ?? null, "
    "message: String(e?.message ?? e) })); } }"
)


def model_images(files: list[Path]) -> dict[str, dict]:
    """The product's imageForModel (no os, no converters: this machine's defaults) on each file; a converted file is
    written next to it as <file>.out."""
    r = bun_eval(IMAGE_JS, {"OPK_IMAGES": "\n".join(map(str, files))})
    dump("bun -e …imageForModel…（退出码 %d）" % r.returncode, r.stdout + r.stderr)
    need(r.returncode == 0, "bun 退出码 %d：%s" % (r.returncode, last_line(r)))
    results = {}
    for line in r.stdout.splitlines():
        with contextlib.suppress(ValueError, KeyError, TypeError):
            item = json.loads(line)
            results[item["file"]] = item
    need(all(str(f) in results for f in files), "bun 没有报告每一个文件")
    return results


def jpeg_size(data: bytes) -> tuple[int, int] | None:
    """(width, height) from the SOF segment (the same walk as jpegSize in tests/image-linux.ts)."""
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            return None
        marker = data[i + 1]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            return struct.unpack(">H", data[i + 7 : i + 9])[0], struct.unpack(">H", data[i + 5 : i + 7])[0]
        i += 2 + struct.unpack(">H", data[i + 2 : i + 4])[0]
    return None


# EXIF with one entry, Orientation (0x0112) SHORT 6: "Exif\0\0", a little-endian TIFF header, IFD0 at offset 8.
EXIF_ORIENTATION_6 = b"Exif\0\0" + b"II*\0" + struct.pack("<IHHHIHHI", 8, 1, 0x0112, 3, 1, 6, 0, 0)
QUADRANTS = ((8, 16), (24, 16), (8, 48), (24, 48))  # top left, top right, bottom left, bottom right of a 32×64 image


def with_exif(jpeg: bytes, exif: bytes = EXIF_ORIENTATION_6) -> bytes:
    """An APP1 segment with this EXIF right after SOI."""
    need(jpeg[:2] == b"\xff\xd8", "前置不成立：底图不是 JPEG")
    return jpeg[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + jpeg[2:]


def colour(rgb: tuple[int, int, int]) -> str:
    """A colour "is" one when its channel is at least 200 and the others at most 80; white is all three at least 200."""
    if all(v >= 200 for v in rgb):
        return "白"
    for name, i in (("红", 0), ("绿", 1), ("蓝", 2)):
        if rgb[i] >= 200 and all(rgb[j] <= 80 for j in range(3) if j != i):
            return name
    return "不明%s" % (rgb,)


def quadrant_rgb(tool: str, image: str, tmp: Path) -> list[tuple[int, int, int]]:
    fmt = " ".join("%%[fx:int(255*p{%d,%d}.%s)]" % (x, y, c) for x, y in QUADRANTS for c in "rgb")
    r = magick(tool, image, "-format", fmt, "info:", tmp=tmp)
    values = r.stdout.split()
    need(r.returncode == 0 and len(values) == 12, "读不出四个象限的颜色：退出码 %d；%s" % (r.returncode, last_line(r)))
    rgb = [int(float(v)) for v in values]
    return [tuple(rgb[i : i + 3]) for i in range(0, 12, 3)]


def fact_photo_orient(vm: str) -> str:
    if image_config(vm) == "noim":
        return "没有转换器，不适用"
    tool = converter()
    need(tool, "有候选路径，但没有一个是可执行的普通文件")
    tmp = Path(tempfile.mkdtemp(prefix="opk-orient-"))
    try:
        base = tmp / "base.jpg"
        r = magick(
            tool,
            *("(", "-size", "32x16", "xc:red", "xc:blue", "+append", ")"),
            *("(", "-size", "32x16", "xc:lime", "xc:white", "+append", ")"),
            "-append",
            "JPEG:%s" % base,
            tmp=tmp,
        )
        need(r.returncode == 0 and base.is_file(), "前置不成立：造不出底图：" + last_line(r))
        photo = tmp / "in.jpg"
        photo.write_bytes(with_exif(base.read_bytes()))
        shutil.copyfile(photo, tmp / "p.jpg")
        said = magick(tool, str(photo), "-format", "%w %h %[orientation]", "info:", tmp=tmp).stdout.strip()
        r = magick(tool, "jpeg:%s" % photo, "-strip", "JPEG:%s" % (tmp / "plain.jpg"), tmp=tmp)
        plain = jpeg_size((tmp / "plain.jpg").read_bytes()) if (tmp / "plain.jpg").is_file() else None
        dump("对照", "in.jpg：%s\nplain.jpg（不带 -auto-orient，退出码 %d）：%s" % (said, r.returncode, plain))
        need(said == "64 32 RightTop", "前置不成立：in.jpg 读作「%s」，应为「64 32 RightTop」" % said)
        need(plain == (64, 32), "前置不成立：不带 -auto-orient 转出的 plain.jpg 是 %s，应为 64×32" % (plain,))
        result = model_images([tmp / "p.jpg"])[str(tmp / "p.jpg")]
        need(
            result["ok"],
            "imageForModel 失败：%s %s %s" % (result.get("status"), result.get("code"), result.get("message")),
        )
        out = tmp / "p.jpg.out"
        data = out.read_bytes()
        size = jpeg_size(data)
        rgbs = quadrant_rgb(tool, "jpeg:%s" % out, tmp)
        colours = [colour(rgb) for rgb in rgbs]
        orientation = magick(tool, "jpeg:%s" % out, "-format", "%[orientation]", "info:", tmp=tmp).stdout.strip()
        has_exif = b"Exif\0\0" in data
        dump("out.jpg", "宽高 %s；象限（左上、右上、左下、右下）%s，RGB %s；%%[orientation] %s；含 Exif\\0\\0：%s" % (
            size, colours, rgbs, orientation, has_exif))
        problems = []
        if size != (32, 64):
            problems.append("out.jpg 为 %s，应为 32×64" % (size,))
        if colours != ["绿", "红", "白", "蓝"]:
            problems.append("象限依次为 %s，应为 绿、红、白、蓝（顺时针转 90 度）" % "、".join(colours))
        if b"Exif\0\0" in data:
            problems.append("out.jpg 里还有 Exif")
        if orientation not in ("Undefined", "TopLeft"):
            problems.append("%[orientation] 为 " + orientation)
        need(not problems, "；".join(problems))
        return (
            "对照：in.jpg 为 64 32 RightTop，不转时 64×32；产品转出 32×64，象限 绿、红、白、蓝（顺时针 90 度；RGB %s），"
            "没有 Exif，方向 %s；%s" % (" ".join("(%d,%d,%d)" % rgb for rgb in rgbs), orientation, tool)
        )
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def png_white(width: int, height: int) -> bytes:
    """An 8-bit greyscale, all-white PNG, written without a converter."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = (b"\0" + b"\xff" * width) * height
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


# The standard luminance Huffman tables of the JPEG standard (ITU T.81 Annex K, tables K.3 and K.5): the number of
# codes of each length 1..16, then the symbols in code order.
DC_LUMINANCE = ((0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0), tuple(range(12)))
AC_LUMINANCE = (
    (0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125),
    (0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07)
    + (0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xA1, 0x08, 0x23, 0x42, 0xB1, 0xC1, 0x15, 0x52, 0xD1, 0xF0)
    + (0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0A, 0x16, 0x17, 0x18, 0x19, 0x1A, 0x25, 0x26, 0x27, 0x28)
    + (0x29, 0x2A, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3A, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49)
    + (0x4A, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5A, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69)
    + (0x6A, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89)
    + (0x8A, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9A, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7)
    + (0xA8, 0xA9, 0xAA, 0xB2, 0xB3, 0xB4, 0xB5, 0xB6, 0xB7, 0xB8, 0xB9, 0xBA, 0xC2, 0xC3, 0xC4, 0xC5)
    + (0xC6, 0xC7, 0xC8, 0xC9, 0xCA, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8, 0xD9, 0xDA, 0xE1, 0xE2)
    + (0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xE9, 0xEA, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xF8)
    + (0xF9, 0xFA),
)


def huffman_codes(table: tuple) -> dict[int, str]:
    """symbol -> its bit string, for a table given as above (canonical codes, the way a decoder builds them)."""
    counts, symbols = table
    codes, code, k = {}, 0, 0
    for length, n in enumerate(counts, 1):
        for _ in range(n):
            codes[symbols[k]] = format(code, "0%db" % length)
            code, k = code + 1, k + 1
        code <<= 1
    return codes


def jpeg_grey(width: int, height: int) -> bytes:
    """A baseline greyscale JPEG, every pixel mid-grey, written without a converter: one component, the standard
    Huffman tables, and for every 8×8 block the codes for 「DC difference 0」 and 「end of block」."""

    def segment(marker: int, data: bytes) -> bytes:
        return struct.pack(">BBH", 0xFF, marker, len(data) + 2) + data

    def dht(cls_id: int, table: tuple) -> bytes:
        return bytes([cls_id, *table[0], *table[1]])

    block = huffman_codes(DC_LUMINANCE)[0] + huffman_codes(AC_LUMINANCE)[0x00]
    bits = block * (-(-width // 8) * -(-height // 8))
    bits += "1" * (-len(bits) % 8)  # pad the last byte with 1-bits
    scan = int(bits, 2).to_bytes(len(bits) // 8, "big").replace(b"\xff", b"\xff\x00")  # byte stuffing
    return (
        b"\xff\xd8"
        + segment(0xDB, b"\x00" + b"\x01" * 64)  # DQT: table 0, every step 1
        + segment(0xC0, struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00")  # SOF0: 1 component, 1×1, DQT 0
        + segment(0xC4, dht(0x00, DC_LUMINANCE) + dht(0x10, AC_LUMINANCE))
        + segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")  # SOS: component 1 uses DC 0 and AC 0; spectral 0..63
        + scan
        + b"\xff\xd9"
    )


# photo-limit (notes ¶23). ImageMagick compares an image's width and height with its limits when it opens the pixel
# cache, and refuses only a size above the limit (cache.c, '>', in 6.9.11-60, 6.9.12-98 and 7.1.2-18), so exactly 16000
# converts and 16001 is the first size refused. Each file: its name, the size python3 writes, and what the product's
# imageForModel must give for it: a JPEG of this size (read from SOF), or None for a Fault with status 400, code image.
# The .png files come from png_white, the .jpg files from jpeg_grey: for a PNG libpng's own user limit refuses 16001
# already, a JPEG (what phones send) is refused only by the pixel-cache check, so the edge is measured for both.
PHOTO_LIMIT = (
    ("ok.png", (15999, 20), (1600, 2)),
    ("wide.png", (16000, 20), (1600, 2)),
    ("tall.png", (20, 16000), (2, 1600)),
    ("wide-16001.png", (16001, 20), None),
    ("tall-16001.png", (20, 16001), None),
    ("wide.jpg", (16000, 20), (1600, 2)),
    ("tall.jpg", (20, 16000), (2, 1600)),
    ("wide-16001.jpg", (16001, 20), None),
    ("tall-16001.jpg", (20, 16001), None),
)


def photo_limit_file(name: str, width: int, height: int) -> bytes:
    """The bytes of a PHOTO_LIMIT file, by its suffix."""
    return (jpeg_grey if name.endswith(".jpg") else png_white)(width, height)


def photo_limit_judgement(seen: dict) -> tuple[list[str], list[str], list[str]]:
    """photo-limit's criterion over {name: (imageForModel's result, SOF size of its JPEG or None)} for the files of
    PHOTO_LIMIT: (one result text per file, the control's failures, the other failures). ok.png is the control: when it
    does not convert to 1600×2, the other results say nothing about the limits."""
    said, before, problems = [], [], []
    for name, (w, h), want in PHOTO_LIMIT:
        item, size = seen[name]
        if item.get("ok"):
            got = "转成 %s 的 JPEG" % ("%d×%d" % size if size else "读不出宽高")
        else:
            got = "抛出 Fault %s %s" % (item.get("status"), item.get("code"))
        text = "%s %d×%d %s" % (name, w, h, got)
        said.append(text)
        if want is None:
            if item.get("ok") or (item.get("status"), item.get("code")) != (400, "image"):
                problems.append(text + "，应抛出 Fault 400 image")
        elif not item.get("ok") or size != want:
            (before if name == "ok.png" else problems).append(text + "，应转成 %d×%d 的 JPEG" % want)
    return said, before, problems


def fact_photo_limit(vm: str) -> str:
    if image_config(vm) == "noim":
        return "没有转换器，不适用"
    tool = converter()
    need(tool, "有候选路径，但没有一个是可执行的普通文件")
    tmp = Path(tempfile.mkdtemp(prefix="opk-limit-"))
    try:
        made = []
        for name, (w, h), _ in PHOTO_LIMIT:
            data = photo_limit_file(name, w, h)
            (tmp / name).write_bytes(data)
            made.append("%s %d×%d：%d 字节，sha256 %s" % (name, w, h, len(data), hashlib.sha256(data).hexdigest()))
        dump("python3 写的 PNG 和 JPEG", "\n".join(made))
        results = model_images([tmp / name for name, _, _ in PHOTO_LIMIT])
        seen = {}
        for name, _, _ in PHOTO_LIMIT:
            item, out = results[str(tmp / name)], tmp / (name + ".out")
            seen[name] = (item, jpeg_size(out.read_bytes()) if item["ok"] and out.is_file() else None)
        said, before, problems = photo_limit_judgement(seen)
        dump("imageForModel 的结果（JPEG 的宽高取 SOF 段）", "\n".join(said))
        # Record only, not a criterion: the converter run directly with the product's width and height limits, at the
        # limit and one pixel past it, for a PNG and for a JPEG (the stderr of a 16001 run shows what refuses it).
        limits = ("-limit", "width", "16KP", "-limit", "height", "16KP")
        direct = []
        for name in ("wide.png", "wide-16001.png", "wide.jpg", "wide-16001.jpg"):
            coder = "JPEG" if name.endswith(".jpg") else "PNG"
            r = magick(tool, *limits, "%s:%s" % (coder, tmp / name), "null:", tmp=tmp)
            first = (r.stderr.strip().splitlines() or ["stderr 为空"])[0][:200]
            direct.append("%s 退出码 %d，%s" % (name, r.returncode, first))
        record = "只记录：转换器带 -limit width 16KP -limit height 16KP 直接处理 " + "；".join(direct)
        dump("只记录", record)
        need(not before, "前置不成立：" + "；".join(before) + "；" + record)
        need(not problems, "；".join(problems) + "；" + record)
        return "；".join(said) + "；" + record + "；HEIC 超过上限的情形没有测（python3 写不出 HEIC）"
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


FACT_CHECKS = {
    "preconditions": fact_preconditions,
    "lsof": fact_lsof,
    "lsof-missing": fact_lsof_missing,
    "pane-pid": fact_pane_pid,
    "ps-locale": fact_ps_locale,
    "bun-enoent": fact_bun_enoent,
    "copy-exec": fact_copy_exec,
    "imagemagick": fact_imagemagick,
    "photo-orient": fact_photo_orient,
    "photo-limit": fact_photo_limit,
}


# ---- systemd behaviour (root; everything the opk user does goes through runuser) ----------------------------------

OPK_HOME = Path("/home/opk")
OPK_ROOT = OPK_HOME / ".config/omp-pocket"  # selfhost.ROOT of opk
OPK_UNIT = OPK_HOME / ".config/systemd/user/omp-pocket.service"
OPK_MUX = OPK_HOME / ".local/share/omp-pocket/mac.tmux.sock"
OPK_ENVD = OPK_HOME / ".config/environment.d/99-environment.conf"
LINGER = Path("/var/lib/systemd/linger/opk")
# The lab's own records, outside /tmp so that they survive a reboot and tmpfiles: the boot id each boot prepare saw
# (LAB-2b), the marker of the entry nolinger-boot-check plants for cleanup (PP-4, PP-16 a) and the cgroup of the
# supervised service (PP-5). Only root reads or writes them; prepare clears what an earlier run left, cleanup removes
# the directory.
LAB_DIR = Path("/var/lib/opk-lab")
BOOT_ID = Path("/proc/sys/kernel/random/boot_id")
PLANTED = Path("/tmp/opk-cleanup-fixture")  # the entry under /tmp, owned by opk, that cleanup must remove
PLANTED_MARK = "planted"
SUPERVISED_CGROUP = "supervised-cgroup"
OPK_PATH = "/home/opk/.local/bin:/usr/local/bin:/usr/bin:/bin"
API_PY = (
    "import json, sys; sys.path.insert(0, sys.argv[1]); import pocket; "
    "print(json.dumps(pocket.api(sys.argv[2], **json.loads(sys.argv[3]))))"
)
PROXY_NAME = re.compile(r"^\w*_(proxy|PROXY)$")
# Notes ¶24: the fixture's dead proxy (fixtureEnv in scripts/fixture.ts). The product passes proxy variables from its
# starting environment to every OMP it starts, so the real OMPs of the service send their own start-up traffic to
# loopback instead of out of the VM.
DEAD_PROXY = (("HTTP_PROXY", "http://127.0.0.1:1"), ("HTTPS_PROXY", "http://127.0.0.1:1"), ("NO_PROXY", "127.0.0.1,localhost"))


def envd_text(etc_environment: str) -> str:
    """opk's ~/.config/environment.d/99-environment.conf: /etc/environment without any proxy line, followed by exactly
    the fixture's three dead-proxy lines (notes ¶12 and ¶24)."""
    kept = [line for line in etc_environment.splitlines() if not PROXY_NAME.match(line.split("=", 1)[0].strip())]
    return "".join(line + "\n" for line in kept + ["%s=%s" % pair for pair in DEAD_PROXY])


def manager_env_problems(mine: dict[str, str], plain: dict[str, str], etc_environment: str) -> list[str]:
    """Notes ¶24: opk's user manager (`mine`) has as proxy variables exactly the fixture's three, with their values, no
    lower-case form and no proxy address of the host in any value; its other names are those of a manager without the
    override file (`plain`, the test user's). The host's proxy addresses are read from /etc/environment and `plain`."""
    host = [line.partition("=") for line in etc_environment.splitlines()]
    pairs = [(n.strip(), v.strip().strip("\"'")) for n, sep, v in host if sep] + list(plain.items())
    addresses = {v for n, v in pairs if PROXY_NAME.match(n) and n.upper() != "NO_PROXY" and v}
    proxies = {n: v for n, v in mine.items() if PROXY_NAME.match(n)}
    problems = []
    if proxies != dict(DEAD_PROXY):
        shown = " ".join("%s=%s" % pair for pair in sorted(proxies.items())) or "（无）"
        problems.append("代理变量为 %s，应恰好为 %s" % (shown, " ".join("%s=%s" % pair for pair in DEAD_PROXY)))
    lower = sorted(n for n in proxies if n != n.upper())
    if lower:
        problems.append("有小写形式：" + " ".join(lower))
    leaked = sorted(n for n, v in mine.items() if any(a in v for a in addresses))
    if leaked:
        problems.append("带着宿主机的代理地址：" + " ".join(leaked))
    names, want = {n for n in mine if not PROXY_NAME.match(n)}, {n for n in plain if not PROXY_NAME.match(n)}
    if names != want:
        problems.append("其余变量名与没有覆盖文件的用户管理器不同：多 %s，少 %s" % (sorted(names - want), sorted(want - names)))
    return problems


def boot_id() -> str:
    return BOOT_ID.read_text().strip()


def lab_write(name: str, text: str) -> None:
    """A record in LAB_DIR (made 0700 if missing), mode 0600."""
    LAB_DIR.mkdir(mode=0o700, exist_ok=True)
    os.chmod(LAB_DIR, 0o700)
    fd = os.open(LAB_DIR / name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as f:
        os.fchmod(f.fileno(), 0o600)
        f.write(text + "\n")


def lab_read(name: str) -> str | None:
    try:
        return (LAB_DIR / name).read_text().strip()
    except FileNotFoundError:
        return None


def lab_clear() -> list[str] | None:
    """Remove LAB_DIR with every record in it; the names of the records it held, or None when it was not there."""
    try:
        names = sorted(os.listdir(LAB_DIR))
    except FileNotFoundError:
        return None
    shutil.rmtree(LAB_DIR)
    return names


def lab_cleared(names: list[str] | None) -> str:
    """CHK-R1: cleanup's reading of the lab directory, from what lab_clear() returned."""
    if names is None:
        return "实验记录目录 %s 本来就没有" % LAB_DIR
    return "实验记录目录 %s 已删除（%s）" % (LAB_DIR, "里面有 " + "、".join(names) if names else "是空的")


def boot_record(scenario: str) -> str:
    return scenario + ".boot-id"


def record_boot(scenario: str) -> str:
    """LAB-2b: a boot prepare records the boot it ran in."""
    current = boot_id()
    lab_write(boot_record(scenario), current)
    return "本次开机编号 %s 已记下" % current


def rebooted_since_prepare(scenario: str) -> str:
    """LAB-2b: the first criterion of a boot check. Its own prepare's record must be there, and the boot must be another
    one; the record is used up either way."""
    recorded = lab_read(boot_record(scenario))
    need(
        recorded is not None,
        "没有 %s-prepare 记下的开机编号（%s 不存在）：判断不了两步之间是否重启过" % (scenario, LAB_DIR / boot_record(scenario)),
    )
    (LAB_DIR / boot_record(scenario)).unlink()
    current = boot_id()
    need(current != recorded, "开机编号与 %s-prepare 时相同（%s）：两步之间没有重启" % (scenario, current))
    return "开机编号 %s-prepare 时 %s，现在 %s" % (scenario, recorded, current)


def opk_uid() -> int:
    return pwd.getpwnam(OPK).pw_uid


def opk_exists() -> bool:
    try:
        opk_uid()
        return True
    except KeyError:
        return False


def opk_argv(argv, runtime: bool = True) -> list[str]:
    env = ["HOME=/home/opk", "USER=opk", "LOGNAME=opk", "PATH=" + OPK_PATH, "LANG=C.UTF-8", "OMP_POCKET_LANG=zh"]
    if runtime:
        env.append("XDG_RUNTIME_DIR=/run/user/%d" % opk_uid())
    return ["runuser", "-u", OPK, "--", "env", "-i", *env, "sh", "-c", 'umask 022; exec "$@"', "sh", *map(str, argv)]


def as_opk(
    *argv, runtime: bool = True, timeout: float = 60, input: str | None = None, cwd: Path = OPK_REPO
) -> subprocess.CompletedProcess:
    return run(opk_argv(argv, runtime), cwd=cwd, timeout=timeout, input=input)


def pocket(*args, runtime: bool = True, timeout: float = 90) -> subprocess.CompletedProcess:
    r = as_opk("./omp-pocket", *args, runtime=runtime, timeout=timeout)
    text = r.stdout + ("--- stderr ---\n" + r.stderr if r.stderr else "")
    dump("./omp-pocket %s（退出码 %d）" % (" ".join(args), r.returncode), text)
    return r


def userctl(*args, timeout: float = 60) -> subprocess.CompletedProcess:
    return as_opk("systemctl", "--user", *args, timeout=timeout)


def props(*names: str) -> dict[str, str]:
    r = userctl("show", "-p", ",".join(names), "omp-pocket")
    return dict(line.split("=", 1) for line in r.stdout.splitlines() if "=" in line)


def is_active() -> str:
    return userctl("is-active", "omp-pocket").stdout.strip()


def opk_api(path: str = "/state", **data) -> dict | None:
    r = as_opk("python3", "-I", "-c", API_PY, OPK_REPO / "scripts", path, json.dumps(data), timeout=30)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else None
    except (ValueError, IndexError):
        return None


def connector_state() -> str | None:
    state = opk_api()
    return state.get("connector") if state else None


def up(seconds: float = 15) -> bool:
    """「起来」：is-active is active and, within the time, /state says the connector is registered."""
    return bool(wait_for(lambda: is_active() == "active" and connector_state() == "registered", seconds))


def need_up(seconds: float = 15, what: str = "") -> None:
    if not up(seconds):
        p = props("ActiveState", "SubState", "Result", "ExecMainStatus", "NRestarts")
        raise Fail("%s服务 %g 秒内没有起来：is-active %s，connector %s，%s" % (what, seconds, is_active(), connector_state(), p))


class Proc:
    def __init__(self, pid: int, argv: list[str]):
        self.pid, self.argv = pid, argv

    @property
    def text(self) -> str:
        return " ".join(self.argv)


def processes(uid: int) -> list[Proc]:
    """This uid's processes, from /proc/*/status (real uid) and /proc/*/cmdline."""
    found = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            status = Path("/proc", entry, "status").read_text(errors="replace")
            m = re.search(r"^Uid:\s+(\d+)", status, re.M)
            if not m or int(m[1]) != uid or re.search(r"^State:\s+Z", status, re.M):
                continue
            argv = Path("/proc", entry, "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue
        found.append(Proc(int(entry), [a.decode("utf-8", "replace") for a in argv if a]))
    return found


def start_time(pid: int) -> int | None:
    """Field 22 of /proc/<pid>/stat; None when the process is gone or a zombie."""
    try:
        text = Path("/proc/%d/stat" % pid).read_text()
    except OSError:
        return None
    fields = text[text.rindex(")") + 2 :].split()
    return None if fields[0] == "Z" else int(fields[19])


def alive(pid: int, started: int | None = None) -> bool:
    t = start_time(pid)
    return t is not None and (started is None or t == started)


def journal(since: float, *match: str) -> list[str]:
    """This boot's journal lines of opk's service (or of other matches) since a moment."""
    match = match or ("SYSLOG_IDENTIFIER=omp-pocket",)
    r = run(
        ["journalctl", "-b", "_UID=%d" % opk_uid(), *match, "-o", "cat", "--no-pager", "--since=@%.3f" % since],
        timeout=60,
    )
    return r.stdout.splitlines()


def in_journal(since: float, text: str, seconds: float, *match: str) -> list[str] | None:
    """The journal lines since a moment that contain `text`, as soon as there are any; None when none came in time."""
    return wait_for(lambda: [line for line in journal(since, *match) if text in line], seconds)


def main_pid() -> int:
    value = props("MainPID").get("MainPID", "0")
    return int(value) if value.isdigit() else 0


def connectors() -> list[Proc]:
    config = str(OPK_ROOT / "connector.yml")
    return [p for p in processes(opk_uid()) if "--config" in p.argv and config in p.argv]


def cloudflareds() -> list[Proc]:
    return [p for p in processes(opk_uid()) if any(os.path.basename(a) == "cloudflared" for a in p.argv[:2])]


def guards() -> list[Proc]:
    """The process that starts the service again when nobody else does. Its arguments name live.ts as well."""
    return [p for p in processes(opk_uid()) if any(a.endswith("scripts/guard.py") for a in p.argv)]


def lives() -> list[Proc]:
    guarding = {p.pid for p in guards()}
    return [p for p in processes(opk_uid()) if p.pid not in guarding and any(a.endswith("scripts/live.ts") for a in p.argv)]


def one_connector(what: str) -> Proc:
    found = connectors()
    need(len(found) == 1, "前置不成立：%s opk 名下的假连接器有 %d 个：%s" % (what, len(found), [p.pid for p in found]))
    return found[0]


def fake_starts() -> list[int]:
    try:
        return [int(line) for line in (OPK_ROOT / "fake-starts").read_text().split()]
    except (OSError, ValueError):
        return []


def fake_mode(mode: str) -> None:
    """Write the stand-in connector's mode file as opk (it reads the file in its working directory)."""
    r = as_opk("sh", "-c", 'printf "%s\\n" "$1" > "$2"', "sh", mode, OPK_ROOT / "fake-mode", timeout=20)
    need(r.returncode == 0, "写不了 fake-mode=%s：%s" % (mode, last_line(r)))


def environ(pid: int) -> dict[str, str]:
    try:
        data = Path("/proc/%d/environ" % pid).read_bytes()
    except OSError:
        return {}
    pairs = (item.decode("utf-8", "replace").split("=", 1) for item in data.split(b"\0") if b"=" in item)
    return dict(pairs)


def environ_names(pid: int) -> list[str]:
    return sorted(environ(pid))


def cgroup_of(pid: int) -> str:
    return Path("/proc/%d/cgroup" % pid).read_text().strip()


def log_service_env() -> None:
    """Note 12: the names of the variables in the running service's environment, for every scenario's log."""
    if not opk_exists():
        return
    with contextlib.suppress(Exception):
        pid = main_pid()
        names = environ_names(pid) if pid else []
        dump("服务（MainPID %s）环境里的变量名" % (pid or "无"), " ".join(names) if pid else "服务没有在运行")


def manager_vars(user: str, uid: int) -> dict[str, str]:
    r = run(
        ["runuser", "-u", user, "--", "env", "-i", "XDG_RUNTIME_DIR=/run/user/%d" % uid, "PATH=/usr/bin:/bin"]
        + ["systemctl", "--user", "show-environment"],
        cwd="/",
    )
    need(r.returncode == 0, "%s 的 systemctl --user show-environment 失败：%s" % (user, last_line(r)))
    return dict(line.split("=", 1) for line in r.stdout.splitlines() if "=" in line)


def manager_env() -> str:
    """Notes ¶12 and ¶24: opk's user manager has exactly the fixture's dead proxy, and otherwise the names of a manager
    without the override file (the test user's own manager)."""
    mine = manager_vars(OPK, opk_uid())
    tester = os.environ["SUDO_USER"]
    plain = manager_vars(tester, int(os.environ["SUDO_UID"]))
    dump("opk 的用户管理器 show-environment 的变量名", " ".join(sorted(mine)))
    dump("opk 的用户管理器里的代理变量", "\n".join("%s=%s" % p for p in sorted(mine.items()) if PROXY_NAME.match(p[0])))
    dump("%s 的用户管理器（没有覆盖文件）的变量名" % tester, " ".join(sorted(plain)))
    problems = manager_env_problems(mine, plain, Path("/etc/environment").read_text(errors="replace"))
    need(not problems, "opk 的用户管理器：" + "；".join(problems))
    return "用户管理器的代理变量恰好是夹具的三项死代理 %s，没有小写形式和宿主机的代理地址，其余变量名与 %s 的相同" % (
        "、".join(n for n, _ in DEAD_PROXY),
        tester,
    )


def egress_guard_add(uid: int) -> str:
    try:
        added = egress_add(uid)
    except Fail as err:
        raise Fail("出网闸加不上 opk：%s" % err) from None
    if not added:
        return "出网闸没开，没有加规则"
    # CHK-R5 (a): opk's rules are seen to count, as egress on sees the tester's, before any scenario reads a 0 for opk.
    tools = iptables_tools()
    before = combined_counts(tools)
    need(before == (0, 0), "给 opk 加出网闸之前，本步已有计数 reject=%d dns=%d：对照会把它清掉，先查清这些包" % before)
    user = pwd.getpwuid(uid)
    said = probe_as(user, EGRESS_PROBE)
    rejected, asked = ipv4_counts(tools)
    answer = probe_as(user, DNS_PROBE)
    dns = ipv4_counts(tools)[1] - asked
    egress_zero(tools)
    need(
        said == "ConnectionRefusedError" and rejected >= 1,
        "阳性对照没有被拦下：以 %s 连 1.1.1.1:443 得到「%s」，IPv4 REJECT 计数 %d" % (user.pw_name, said, rejected),
    )
    need(
        dns >= 1,
        "DNS 阳性对照没有计入：以 %s 经 TCP 向 %s:53 问 localhost 得到「%s」，IPv4 opk-dns 计数增加 %d"
        % (user.pw_name, DNS_STUB, answer, dns),
    )
    return (
        "出网闸已加上 uid %d；阳性对照（%s 连 1.1.1.1:443）被拒：ConnectionRefusedError，IPv4 REJECT 计数 %d；"
        "DNS 阳性对照（%s 经 TCP 向 %s:53 问 localhost，得到 %s）计入 opk-dns：IPv4 计数增加 %d；计数已清零"
    ) % (uid, user.pw_name, rejected, user.pw_name, DNS_STUB, answer, dns)


def write_as_opk(path: Path, data: bytes, mode: int) -> None:
    r = subprocess.run(
        opk_argv(["sh", "-c", 'cat > "$1" && chmod "$2" "$1"', "sh", path, "%o" % mode], runtime=False),
        input=data,
        capture_output=True,
        cwd="/",
        timeout=120,
    )
    need(r.returncode == 0, "以 opk 写 %s 失败：%s" % (path, r.stderr.decode("utf-8", "replace").strip()[-200:]))


def drive_setup() -> tuple[int, bytes]:
    """./omp-pocket setup as opk in a pseudo-terminal, prompt by prompt (the way tests/setup.py's configure() does)."""
    master, slave = pty.openpty()
    log = b""
    try:
        proc = subprocess.Popen(
            opk_argv(["./omp-pocket", "setup"]),
            cwd=OPK_REPO,
            start_new_session=True,
            stdin=slave,
            stdout=slave,
            stderr=slave,
        )
        try:
            for prompt, value in zip(SETUP_PROMPTS, SETUP_INPUTS):
                end_at = time.monotonic() + 30
                buf = b""
                while prompt.encode() not in buf or "› ".encode() not in buf:
                    if time.monotonic() > end_at or proc.poll() is not None:
                        raise Fail("setup 没有出现提示「%s」：%s" % (prompt, (log + buf).decode("utf-8", "replace")[-300:]))
                    if select.select([master], [], [], 0.1)[0]:
                        buf += os.read(master, 16384)
                log += buf
                os.write(master, value.encode() + b"\n")
            end_at = time.monotonic() + 60
            while proc.poll() is None and time.monotonic() < end_at:
                if select.select([master], [], [], 0.1)[0]:
                    with contextlib.suppress(OSError):
                        log += os.read(master, 16384)
            with contextlib.suppress(OSError):
                while select.select([master], [], [], 0.1)[0]:
                    chunk = os.read(master, 16384)
                    if not chunk:
                        break
                    log += chunk
            return proc.wait(5), log
        finally:
            if proc.poll() is None:
                proc.terminate()
                with contextlib.suppress(subprocess.TimeoutExpired):
                    proc.wait(5)
    finally:
        os.close(master)
        os.close(slave)


def user_manager_active() -> str:
    return run(["systemctl", "is-active", "user@%d.service" % opk_uid()]).stdout.strip()


def logind_state() -> str:
    """opk's state in logind (closing, online, lingering, …), or "" when logind no longer knows the user."""
    r = run(["loginctl", "show-user", OPK, "-p", "State", "--value"])
    return r.stdout.strip() if r.returncode == 0 else ""


def start_user_manager() -> None:
    # After disable-linger, logind keeps the user "closing" for its UserStopDelaySec (10 s); on systemd 259 (26.04) a
    # start of user@ in that window times out after 90 s (rehearsal on opk-2604), so wait it out first.
    need(wait_for(lambda: logind_state() != "closing", 30), "logind 30 秒后仍把 opk 记为 closing")
    run(["systemctl", "reset-failed", "user@%d.service" % opk_uid()])
    r = run(["systemctl", "start", "user@%d.service" % opk_uid()], timeout=120)
    need(r.returncode == 0, "systemctl start user@%d.service 失败：%s" % (opk_uid(), last_line(r)))
    ready = wait_for(lambda: userctl("is-system-running").stdout.strip() in ("running", "degraded"), 30)
    need(ready, "opk 的用户管理器 30 秒内没有就绪")


def sd_prepare(vm: str) -> str:
    # LAB-2b, PP-4: records an earlier run left (an interrupted or blocked run) go first, the planted entry's marker
    # among them, so that the cleanup of a left-over opk below does not require that entry.
    stale = lab_clear()
    notes = ["开始前清掉的实验记录：%s" % ("、".join(stale or []) or "无")]
    if opk_exists():
        notes.append("先清理了已有的 opk：" + sd_cleanup(vm))
    r = run(["useradd", "--create-home", "--shell", "/bin/bash", OPK])
    need(r.returncode == 0, "useradd 失败：" + last_line(r))
    uid = opk_uid()
    notes.append("opk uid %d" % uid)
    notes.append(egress_guard_add(uid))
    dirs = (OPK_REPO, OPK_HOME / ".local/bin", OPK_HOME / ".omp/agent", OPK_HOME / ".config/environment.d")
    r = as_opk("mkdir", "-p", *dirs, runtime=False, cwd=OPK_HOME)
    need(r.returncode == 0, "建目录失败：" + last_line(r))
    pack = subprocess.Popen(["tar", "-C", APP, "-cf", "-", "."], stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
    unpack = subprocess.run(
        opk_argv(["tar", "-x", "-C", OPK_REPO], runtime=False),
        stdin=pack.stdout,
        capture_output=True,
        cwd="/",
        timeout=600,
    )
    pack.stdout.close()
    failed = unpack.stderr.decode("utf-8", "replace")[-200:]
    need(pack.wait(60) == 0 and unpack.returncode == 0, "打包或解包仓库失败：%s" % failed)
    tester = Path(pwd.getpwnam(os.environ["SUDO_USER"]).pw_dir)
    tools = (
        (tester / ".bun/bin/bun", "bun"),
        (tester / ".local/bin/omp", "omp"),
        (APP / "tests/linux/fake-cloudflared", "cloudflared"),
    )
    for source, name in tools:
        write_as_opk(OPK_HOME / ".local/bin" / name, source.read_bytes(), 0o755)
    for name, text in omp_agent_files().items():
        write_as_opk(OPK_HOME / ".omp/agent" / name, text.encode(), 0o600)
    code, log = drive_setup()
    dump("setup 的终端记录（DUMMY 已核对后隐去）", log.decode("utf-8", "replace").replace(DUMMY, "<DUMMY>"))
    need(code == 0, "setup 退出码 %d" % code)
    need(DUMMY.encode() not in log, "setup 的终端记录里出现了 DUMMY")
    r = pocket("native", "on")
    need(r.returncode == 0, "native on 退出码 %d：%s" % (r.returncode, last_line(r)))
    need(not LINGER.exists(), "%s 已经存在" % LINGER)
    # Step 7b (notes ¶12 and ¶24): the user manager reads this file when it starts; it replaces the system's link to
    # /etc/environment, without the host's proxy and with the fixture's dead one.
    write_as_opk(OPK_ENVD, envd_text(Path("/etc/environment").read_text()).encode(), 0o644)
    start_user_manager()
    need(user_manager_active() == "active", "user@%d 不是 active" % uid)
    notes.append(manager_env())
    found = run(["find", OPK_HOME, "-xdev", "!", "-user", OPK]).stdout.strip()
    need(not found, "find /home/opk -xdev ! -user opk 有输出：%s" % found[:300])
    notes.append("setup 退出码 0，终端记录里没有 DUMMY；native on 退出码 0；没有 linger 文件；user@%d active；/home/opk 下全归 opk" % uid)
    return "；".join(notes)


def sd_status_states(vm: str) -> str:
    without = pocket("autostart", "status", runtime=False)
    with_dir = pocket("autostart", "status")
    first = [(r.stdout.splitlines() or [""])[0] for r in (without, with_dir)]
    need(first == ["unavailable", "disabled"], "第一行依次为 %s，应为 unavailable、disabled" % first)
    return "不带 XDG_RUNTIME_DIR：unavailable；带：disabled"


def unit_python() -> str:
    return exec_argv(userctl("show", "-p", "ExecStart", "--value", "omp-pocket").stdout).split(" -I ", 1)[0]


def from_repo(expression: str) -> str:
    """A value computed from the product's own scripts, as opk (so no root-owned bytecode lands in its tree)."""
    code = "import sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; import linux_service; "
    code += "print(%s)" % expression
    r = as_opk("python3", "-I", "-c", code, OPK_REPO / "scripts")
    need(r.returncode == 0, "读不到 %s：%s" % (expression, last_line(r)))
    return r.stdout.rstrip("\n")


def check_main_process(pid: int) -> list[str]:
    problems = []
    exe = os.path.realpath("/proc/%d/exe" % pid)
    if exe != os.path.realpath(OPK_HOME / ".local/bin/bun"):
        problems.append("exe 为 " + exe)
    argv = [a.decode() for a in Path("/proc/%d/cmdline" % pid).read_bytes().split(b"\0") if a]
    if len(argv) < 3 or argv[1] != "--no-env-file":
        problems.append("argv 为 %s" % argv)
    cwd = os.readlink("/proc/%d/cwd" % pid)
    if not argv or os.path.realpath(os.path.join(cwd, argv[-1])) != os.path.realpath(OPK_REPO / "scripts/live.ts"):
        problems.append("最后一项 %s 相对 %s 不是 live.ts" % (argv[-1:], cwd))
    env = environ(pid)
    if env.get("POCKET_SUPERVISED") != "1" or env.get("LANG") != "C.UTF-8":
        problems.append("POCKET_SUPERVISED=%s LANG=%s" % (env.get("POCKET_SUPERVISED"), env.get("LANG")))
    if "TUNNEL_TOKEN" in env:
        problems.append("environ 里有 TUNNEL_TOKEN")
    if DUMMY.encode() in Path("/proc/%d/environ" % pid).read_bytes():
        problems.append("environ 里有 DUMMY")
    return problems


def sd_on_manual_running(vm: str) -> str:
    r = pocket("start")
    need(r.returncode == 0, "前置不成立：手动 start 退出码 %d：%s" % (r.returncode, last_line(r)))
    need(is_active() != "active", "前置不成立：单元还没 enable，服务却由 systemd 托管")
    hint = "当前服务是手动启动的。" + from_repo("linux_service.MANUAL_HINT") + "。"
    on = pocket("autostart", "on")
    problems = []
    if hint not in on.stdout.splitlines():
        problems.append("autostart on 的输出里没有一行逐字等于「%s」" % hint)
    enabled = userctl("is-enabled", "omp-pocket").stdout.strip()
    active = is_active()
    if (enabled, active) != ("enabled", "inactive"):
        problems.append("autostart on 之后 is-enabled %s、is-active %s，应为 enabled、inactive" % (enabled, active))
    status = pocket("autostart", "status").stdout.splitlines()  # PP-13: the product's status line on a real systemd
    if status[:1] != ["enabled"]:
        problems.append("autostart on 之后 autostart status 第一行为 %s，应为 enabled" % (status[:1] or ["（空）"])[0])
    if DUMMY in OPK_UNIT.read_text():
        problems.append("单元文件里有 DUMMY")
    python = unit_python()
    matches = from_repo("linux_service.unit_matches(Path('/home/opk'), %r, Path(%r))" % (python, str(OPK_REPO)))
    if matches != "True":
        problems.append("unit_matches 为 %s" % matches)
    need(not problems, "；".join(problems))
    stop = pocket("stop")
    need(stop.returncode == 0, "stop 退出码 %d：%s" % (stop.returncode, last_line(stop)))
    start = pocket("start")
    need(start.returncode == 0, "第 3 步 start 退出码 %d：%s" % (start.returncode, last_line(start)))
    need_up(15, "第 3 步之后")
    pid = main_pid()
    problems = check_main_process(pid)
    need(not problems, "MainPID %d：%s" % (pid, "；".join(problems)))
    cgroup = cgroup_of(pid)
    lab_write(SUPERVISED_CGROUP, "%d %s" % (pid, cgroup))  # PP-5: the contrast unsupervised-no-restart prints
    return (
        "autostart on 提示了手动启动；enable 而不启动；autostart status 为「%s」；unit_matches True（python %s）；"
        "stop、start 后由 systemd 托管，MainPID %d 是 ~/.local/bin/bun --no-env-file …/scripts/live.ts，"
        "POCKET_SUPERVISED=1、LANG=C.UTF-8，没有 TUNNEL_TOKEN 和 DUMMY；它的 cgroup：%s"
        % (" / ".join(status), python, pid, cgroup)
    )


def sd_special_path(vm: str) -> str:
    shown = userctl("show", "-p", "ExecStart", "--value", "omp-pocket").stdout
    argv = exec_argv(shown)
    python = unit_python()
    # systemctl show prints the argument list as loaded: specifiers (%%) are resolved by then, but $$ stays doubled
    # until systemd spawns the process (seen on 24.04, systemd 255). That the spawned argument is the literal path
    # is checked below on the running process: serve runs live.ts from the directory of the script it was given.
    want = "%s -I %s/scripts/pocket.py serve" % (python, str(OPK_REPO).replace("$", "$$"))
    lines = [line for line in OPK_UNIT.read_text().splitlines() if line.startswith("ExecStart=")]
    dump("单元文件的 ExecStart 行", "\n".join(lines))
    dump("systemctl --user show -p ExecStart --value", shown)
    problems = []
    if argv != want:
        problems.append("exec_argv 为「%s」，应为「%s」" % (argv, want))
    if len(lines) != 1 or "50%%" not in lines[0] or "$$x" not in lines[0]:
        problems.append("ExecStart 行没有 50%% 和 $$x：%s" % lines)
    need_up(15, "reload 之前")
    before = main_pid()
    since = time.time()
    r = userctl("reload", "omp-pocket")
    said = in_journal(since, "UI assets reloaded.", 3)  # PP-15, CHK-R2: the lines that met the criterion
    after = main_pid()
    if r.returncode or not said:
        problems.append("reload 退出码 %d，3 秒内日志%s新出现 UI assets reloaded." % (r.returncode, "" if said else "没有"))
    if after != before:
        problems.append("MainPID 由 %d 变成 %d" % (before, after))
    spawned = check_main_process(after)
    if spawned:
        problems.append("MainPID %d 不是从 %s 起的 live.ts：%s" % (after, OPK_REPO, "；".join(spawned)))
    need(not problems, "；".join(problems))
    return (
        "exec_argv 为「%s」（$$ 由 systemd 起进程时才还原）；单元原文含 50%%%% 和 $$x；MainPID %d 运行的是 %s/scripts/live.ts；"
        "reload 后日志有「%s」，MainPID 不变（%d）"
    ) % (
        argv,
        after,
        OPK_REPO,
        said[-1],
        before,
    )


def mac_session() -> tuple[str, int] | None:
    if not OPK_MUX.exists():
        return None
    r = as_opk("tmux", "-S", OPK_MUX, "list-panes", "-a", "-F", "#{session_name} #{pane_pid}")
    for line in r.stdout.splitlines():
        name, _, pid = line.partition(" ")
        if re.fullmatch(r"mac-[0-9a-f-]{36}", name) and pid.isdigit():
            return name, int(pid)
    return None


def native_ok(name: str, pid: int, started: int) -> list[str]:
    problems = []
    if not alive(pid, started):
        problems.append("P（%d）%s" % (pid, "不在了" if start_time(pid) is None else "的启动时刻变了"))
    r = as_opk("./omp-pocket", "mac")
    dump("./omp-pocket mac（退出码 %d）；P %d 的启动时刻 %s" % (r.returncode, pid, start_time(pid)), r.stdout)
    if "./omp-pocket mac " + name[4:17] not in r.stdout:
        problems.append("./omp-pocket mac 的输出里没有 %s：%s" % (name[4:17], r.stdout.strip()[:200]))
    return problems


def sd_restart_keeps_native(vm: str) -> str:
    need_up(15, "开始时")
    reply = opk_api("/command", id="", line="/new 探针")
    dump("/command /new 探针 的回复", json.dumps(reply, ensure_ascii=False)[:2000])
    found = wait_for(mac_session, 20)
    need(found, "前置不成立：/new 没起来")
    name, pid = found
    started = start_time(pid)
    since = time.time()

    def systemctl_stop_then_start() -> subprocess.CompletedProcess:
        r = userctl("stop", "omp-pocket")
        return pocket("start") if r.returncode == 0 else r

    actions = (
        ("systemctl --user restart", lambda: userctl("restart", "omp-pocket"), True),
        ("./omp-pocket stop", lambda: pocket("stop"), False),
        ("./omp-pocket start", lambda: pocket("start"), True),
        ("systemctl --user stop 再 ./omp-pocket start", systemctl_stop_then_start, True),
    )
    for label, action, started_after in actions:
        r = action()
        need(r.returncode == 0, "%s 退出码 %d：%s" % (label, r.returncode, last_line(r)))
        if started_after:
            need_up(15, label + " 之后")
        problems = native_ok(name, pid, started)
        need(not problems, "%s 之后：%s" % (label, "；".join(problems)))
    leftover = [line for line in journal(since, "USER_UNIT=omp-pocket.service") if "left-over process" in line]
    return (
        "会话 %s 的 P %d 在四个动作之后都活着，启动时刻不变（T %s），./omp-pocket mac 都列出它（%s）；"
        "systemd 的 left-over process 行：%s"
    ) % (
        name,
        pid,
        started,
        "./omp-pocket mac " + name[4:17],
        "有 %d 行，如「%s」" % (len(leftover), leftover[0]) if leftover else "没有",
    )


def timed_stop(connector: Proc) -> tuple[float, dict]:
    """systemctl --user stop, timed; then, at once, what the row reads."""
    t = time.monotonic()
    r = userctl("stop", "omp-pocket", timeout=60)
    took = time.monotonic() - t
    state = {"exit": r.returncode, "is-active": is_active(), **props("Result", "ExecMainCode", "ExecMainStatus")}
    state["connector alive"] = alive(connector.pid)
    state["live.ts"] = [p.pid for p in lives()]
    return took, state


def sd_stop_timing(vm: str) -> str:
    need_up(15, "开始时")
    with restore_after("fake-mode 改回 ok", lambda: fake_mode("ok")):
        c1 = one_connector("第 1 步")
        fake_mode("drain")
        since1 = time.time()
        d1, s1 = timed_stop(c1)
        fake_mode("ok")
        start = pocket("start")
        need(start.returncode == 0, "第 2 步 start 退出码 %d：%s" % (start.returncode, last_line(start)))
        need_up(15, "第 2 步之后")
        c2 = one_connector("第 3 步")
        fake_mode("stubborn")
        since2 = time.time()
        d2, s2 = timed_stop(c2)
        fake_mode("ok")
        start = pocket("start")
        need(start.returncode == 0, "第 4 步 start 退出码 %d：%s" % (start.returncode, last_line(start)))
    dump("两次 stop", "d1 %.2f s（C1 %d）：%s\nd2 %.2f s（C2 %d）：%s" % (d1, c1.pid, s1, d2, c2.pid, s2))
    problems = []
    for label, s in (("drain", s1), ("stubborn", s2)):
        if (s["exit"], s["is-active"], s.get("Result")) != (0, "inactive", "success"):
            problems.append(
                "%s：stop 退出码 %d，is-active %s，Result %s" % (label, s["exit"], s["is-active"], s.get("Result"))
            )
        if s["connector alive"]:
            problems.append("%s：stop 之后假连接器还在" % label)
        if s["live.ts"]:
            problems.append("%s：stop 之后 opk 名下还有 live.ts 进程 %s" % (label, s["live.ts"]))
    if d1 < 1.8:
        problems.append("前置不成立：d1 %.2f 秒，小于 1.8 秒" % d1)
    if d2 < 5.5:
        problems.append("前置不成立：d2 %.2f 秒，小于 5.5 秒" % d2)
    if d1 >= 8 or d2 >= 8 or "timeout" in (s1.get("Result"), s2.get("Result")):
        late = d2 >= 8 or s2.get("Result") == "timeout"
        lines = journal(since2 if late else since1, "USER_UNIT=omp-pocket.service")
        problems.append("「约 6 秒收尾」不成立：d1 %.2f s，d2 %.2f s；日志：%s" % (d1, d2, " | ".join(lines[-20:])))
    need(not problems, "；".join(problems))
    need_up(15, "第 4 步之后")
    return (
        "d1 %.2f s（drain），d2 %.2f s（stubborn），离 TimeoutStopSec=8 还剩 %.2f s；"
        "ExecMainCode/ExecMainStatus：drain %s/%s，stubborn %s/%s；Result 都是 success"
    ) % (
        d1,
        d2,
        8 - d2,
        s1.get("ExecMainCode"),
        s1.get("ExecMainStatus"),
        s2.get("ExecMainCode"),
        s2.get("ExecMainStatus"),
    )


def opk_tmp(uid: int | None = None) -> list[Path]:
    """What the test user has in /tmp. An entry may go away while this looks."""
    if uid is None and opk_exists():
        uid = opk_uid()
    found = []
    for entry in Path("/tmp").iterdir():
        with contextlib.suppress(OSError):
            if entry.lstat().st_uid == uid:
                found.append(entry)
    return found


def tree_size(path: Path) -> int:
    total = 0
    for root, dirs, files in os.walk(path):
        for name in files:
            with contextlib.suppress(OSError):
                total += os.lstat(os.path.join(root, name)).st_size
    return total


KILL9_SETTLE = 8  # PP-1: seconds kill9 waits before it reads fake-starts again (the first back-off step is 5 s)


def sd_kill9(vm: str) -> str:
    need_up(15, "前置不成立：开始时")
    for line in ("/isolated 探针", "/lab"):
        reply = opk_api("/command", id="", line=line)
        dump("/command %s 的回复" % line, json.dumps(reply, ensure_ascii=False)[:2000])
    uid = opk_uid()

    def find() -> dict:
        table = processes(uid)
        got = {
            "RPC": [p for p in table if "--mode" in p.argv and "rpc" in p.argv],
            "lab 的 OMP": [p for p in table if "pocketlocal/echo-test" in p.text],
            "假连接器": connectors(),
        }
        return got if all(got.values()) else {}

    found = wait_for(find, 20) or {}
    session = mac_session()
    missing = [name for name in ("RPC", "lab 的 OMP", "假连接器") if not found.get(name)] + ([] if session else ["P"])
    hint = "（P 是 restart-keeps-native 留下的原生窗口；产品空闲五分钟就关掉它，见 src/mac-windows.ts 的 GRACE_MS）"
    need(not missing, "前置不成立：缺 %s%s" % ("、".join(missing), hint if not session else ""))
    rpc, lab, old = found["RPC"], found["lab 的 OMP"], found["假连接器"]
    name, p = session
    t = start_time(p)
    pids = [[x.pid for x in group] for group in (rpc, lab, old)]
    dump("kill 之前", "RPC %s\nlab 的 OMP %s\n假连接器 %s\nP %d（%s）" % (*pids, p, name))
    m = main_pid()
    n0 = int(props("NRestarts")["NRestarts"])
    count = len(fake_starts())
    since = time.time()
    old_gone_at = []  # seconds after the kill at which a poll first saw every old fake connector gone

    def old_gone() -> bool:
        if any(alive(x.pid) for x in old):
            return False
        if not old_gone_at:
            old_gone_at.append(time.time() - since)
        return True

    def first_gone() -> bool:
        old_gone()
        return not any(alive(x.pid) for x in rpc + lab)

    os.kill(m, signal.SIGKILL)
    gone = wait_for(first_gone, 8)
    blocked = []
    if not gone:
        blocked.append("8 秒后 RPC 或 lab 的 OMP 还活着：%s" % [x.pid for x in rpc + lab if alive(x.pid)])

    def restarted() -> bool:
        exited = old_gone()
        s = props("NRestarts", "MainPID", "ActiveState")
        return (
            s.get("ActiveState") == "active"
            and s.get("NRestarts") == str(n0 + 1)
            and s.get("MainPID") not in ("0", str(m))
            and exited
            and len(fake_starts()) > count
            and connector_state() == "registered"
        )

    back = wait_for(restarted, 25 - (time.time() - since))
    state = props("NRestarts", "MainPID", "ActiveState", "Result")
    added = len(fake_starts()) - count
    old_alive = [x.pid for x in old if alive(x.pid)]
    if old_alive:
        blocked.append("25 秒内旧的假连接器没有退出：%s" % old_alive)
    if not alive(p, t):
        blocked.append("P（%d）被杀了" % p)
    lines = journal(since)
    said = [line for line in lines if any(note in line for note in (
        "已结束上次遗留的连接器进程。", "Stopped the connector left by the previous service."
    ))]
    leftovers = [(str(d), len(list(d.rglob("*"))), tree_size(d)) for d in opk_tmp() if d.name.startswith("opk-")]
    dump("kill -9 之后的日志", "\n".join(lines[-40:]))
    if blocked:
        raise Fail("回退规则成立（BLOCKED）：%s" % "；".join(blocked))
    need(
        back,
        "25 秒内没有全部满足：%s，fake-starts %d → %d，connector %s" % (state, count, len(fake_starts()), connector_state()),
    )
    need(added == 1, "fake-starts 多了 %d 行（%d → %d），应正好多一行：连接器只该重启一次" % (added, count, count + added))
    # PP-1: a restart that comes after the reading above (a loop between two starts when the wait ended) shows here.
    time.sleep(KILL9_SETTLE)
    settled = len(fake_starts())
    need(
        settled == count + 1,
        "fake-starts 多了一行（%d → %d），再等 %d 秒后为 %d：连接器只该重启一次" % (count, count + 1, KILL9_SETTLE, settled),
    )
    if said:
        exit_note = "日志里有「已结束上次遗留的连接器进程。」"
    else:
        exit_note = "日志里没有「已结束上次遗留的连接器进程。」；旧假连接器的退出：kill 之后 %.1f 秒的那一轮轮询第一次看到它不在" % (
            old_gone_at[0]
        )
    return (
        "kill -9 %d：RPC 和 lab 的 OMP 8 秒内退出；NRestarts %d → %s，新 MainPID %s；旧假连接器已退出，fake-starts 多了一行"
        "（%d → %d，再等 %d 秒仍为 %d）；P %d 还在、启动时刻不变；/tmp/opk-* 残留 %s；%s"
    ) % (
        m,
        n0,
        state["NRestarts"],
        state["MainPID"],
        count,
        count + added,
        KILL9_SETTLE,
        settled,
        p,
        "无" if not leftovers else "、".join("%s（%d 项，%d 字节）" % x for x in leftovers),
        exit_note,
    )


BACKOFF_REGISTER = 90  # PP-6: seconds for the registration after ok; it comes after about 60 s (the back-off's cap)
# CHK-R3: seconds after step 3's SIGTERM for the journal to show the pending restart, polled every 0.2 s. The first
# restart delay is 5 s, counted from the connector's exit, which comes after the SIGTERM; the last poll begins at most
# 0.2 s after these 3 s, so the stop comes at least 1.8 s before the timer, less the time of that journalctl and of the
# reading of the unit.
BACKOFF_PENDING = 3
PENDING = "Connector exited; restarting in "


def sd_backoff(vm: str) -> str:
    need_up(15, "开始时")
    with restore_after("fake-mode 改回 ok", lambda: fake_mode("ok")):
        old = one_connector("第 1 步")
        fake_mode("fail")
        t0 = int(time.time())
        before = len(fake_starts())
        os.kill(old.pid, signal.SIGKILL)
        wait_for(lambda: len(fake_starts()) - before >= len(BACKOFF), 200)
        starts = fake_starts()[before:]
        gaps = start_gaps(t0, starts)
        lines = [line for line in journal(t0) if line.startswith("Connector exited; restarting in ")]
        fake_mode("ok")
        ok_at = time.monotonic()
        registered = wait_for(lambda: connector_state() == "registered", BACKOFF_REGISTER)
        took = time.monotonic() - ok_at
        dump("第 1 步", "t0 %d；fake-starts %s；间隔 %s；日志 %s" % (t0, starts, gaps, lines))
        problems = []
        if not gaps_ok(gaps):
            problems.append("前 6 次间隔为 %s，应为 %s（误差 2 秒）" % (gaps[: len(BACKOFF)], list(BACKOFF)))
        want = ["Connector exited; restarting in %d s." % n for n in (5, 10, 20)]
        if lines[:3] != want:
            problems.append("自 t0 起日志依次为 %s，应以 %s 开头" % (lines[:4], want))
        if not registered:
            problems.append(
                "改回 ok 之后 %d 秒内 connector 没有变成 registered（%s）" % (BACKOFF_REGISTER, connector_state())
            )
        need(not problems, "；".join(problems))
        third = one_connector("第 3 步")
        fake_mode("fail")
        count = len(fake_starts())  # CHK-R3: before the SIGTERM, so that a start while stop runs is seen
        t3 = time.time()
        os.kill(third.pid, signal.SIGTERM)
        sent = time.monotonic()
        waiting = wait_for(lambda: [line for line in journal(t3) if line.startswith(PENDING)], BACKOFF_PENDING, 0.2)
        read_after = time.monotonic() - sent
        need(
            waiting,
            "第 3 步：SIGTERM 之后 3 秒内日志里没有「Connector exited; restarting in」：stop 时没有等待中的重启，"
            "验证不了「正在关闭时不重启」",
        )
        pending = props("ActiveState", "SubState", "NRestarts")  # PP-16 (c): the unit at the moment step 3 stops it
        r = userctl("stop", "omp-pocket")
        dump("第 3 步 stop 时的单元", " ".join("%s=%s" % item for item in pending.items()))
        need(r.returncode == 0, "第 3 步 stop 退出码 %d：%s" % (r.returncode, last_line(r)))
        time.sleep(70)
        later = len(fake_starts())
        stray = [x.pid for x in cloudflareds()]
        need(
            later == count and not stray,
            "第 3 步 stop 之后 70 秒：fake-starts %d（SIGTERM 之前）→ %d，opk 名下的 cloudflared %s" % (count, later, stray),
        )
        fake_mode("ok")
        start = pocket("start")
        need(start.returncode == 0, "第 4 步 start 退出码 %d：%s" % (start.returncode, last_line(start)))
        need_up(15, "第 4 步之后")
    return (
        "间隔 %s；日志依次有 restarting in 5 s、10 s、20 s；改回 ok 后 %.1f 秒重新 registered；"
        "第 3 步 stop 前日志有「%s」（SIGTERM 后 %.1f 秒读到）；"
        "第 3 步 stop 时单元为 %s/%s、NRestarts %s；stop 之后 70 秒没有再启动（fake-starts %d → %d），也没有 cloudflared 进程；"
        "第 4 步 start 退出码 %d，服务起来了"
    ) % (
        gaps[: len(BACKOFF)],
        took,
        waiting[-1],
        read_after,
        pending.get("ActiveState"),
        pending.get("SubState"),
        pending.get("NRestarts"),
        count,
        later,
        start.returncode,
    )


LOCK_PY = (
    "import fcntl, sys, time\n"
    "f = open(sys.argv[1], 'a')\n"
    "fcntl.flock(f, fcntl.LOCK_EX)\n"
    "print('locked', flush=True)\n"
    "sys.stdin.read()\n"
)


def release(holder: subprocess.Popen | None) -> None:
    """End the lock holder by closing its stdin (it exits and the lock goes with it); stop it only if it hangs."""
    if holder is None or holder.poll() is not None:
        return
    with contextlib.suppress(OSError):
        holder.stdin.close()
    try:
        holder.wait(5)
    except subprocess.TimeoutExpired:
        end(holder)


def serve_directly() -> subprocess.CompletedProcess:
    # Match the noninteractive service's locale for the journal comparison.
    r = as_opk("env", "-u", "OMP_POCKET_LANG", "python3", "-I", OPK_REPO / "scripts/pocket.py", "serve", timeout=60)
    dump("直接执行 serve（退出码 %d）" % r.returncode, r.stdout + "--- stderr ---\n" + r.stderr)
    return r


def sd_exit_codes(vm: str) -> str:
    need_up(15, "开始时")
    holder = None
    settings = OPK_ROOT / "settings.json"

    def chmod_back() -> None:
        r = as_opk("chmod", "600", settings)
        need(r.returncode == 0, "chmod 600 退出码 %d：%s" % (r.returncode, last_line(r)))

    armed = arm("settings.json 改回 600", chmod_back)
    try:
        one = serve_directly()
        need(one.returncode == 3, "第 1 步 serve 退出码 %d，应为 3" % one.returncode)
        r = userctl("stop", "omp-pocket")
        need(r.returncode == 0, "第 2 步 stop 退出码 %d" % r.returncode)
        holder = subprocess.Popen(
            opk_argv(["python3", "-I", "-c", LOCK_PY, OPK_ROOT / "operator.lock"]),
            cwd=OPK_REPO,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        need(Lines(holder.stdout).until(lambda line: line == "locked", 10), "前置不成立：占不住 operator.lock")
        two = serve_directly()
        need(two.returncode == 75, "第 2 步 serve 退出码 %d，应为 75" % two.returncode)
        userctl("reset-failed", "omp-pocket")
        started = userctl("start", "omp-pocket")
        n0 = int(props("NRestarts")["NRestarts"])
        readings = []
        released = None
        for _ in range(26):
            s = props("NRestarts", "ExecMainStatus", "Result")
            readings.append("%s/%s/%s" % (s.get("NRestarts"), s.get("ExecMainStatus"), s.get("Result")))
            if int(s.get("NRestarts", "0")) >= n0 + 1:
                released = time.monotonic()
                break
            time.sleep(1)
        release(holder)
        holder = None
        dump("2b：start 退出码 %d，n0 %d；每秒 NRestarts/ExecMainStatus/Result" % (started.returncode, n0), "\n".join(readings))
        problems = []
        if released is None:
            problems.append("25 秒内 NRestarts 没有达到 n0+1（%d）" % (n0 + 1))
        if not any(r.split("/")[1] == "75" for r in readings):
            problems.append("轮询期间没有读到 ExecMainStatus 75")
        if any(r.endswith("/start-limit-hit") for r in readings):
            problems.append("读到了 Result start-limit-hit")
        if released is not None and not up(30):
            problems.append("释放锁后 30 秒内服务没有起来")
        need(not problems, "2b：" + "；".join(problems))
        r = userctl("stop", "omp-pocket")
        need(r.returncode == 0, "2b 之后 stop 退出码 %d" % r.returncode)
        need(as_opk("chmod", "644", settings).returncode == 0, "chmod 644 失败")
        since = time.time()
        userctl("restart", "omp-pocket")
        n_after = props("NRestarts")["NRestarts"]
        time.sleep(20)
        s = props("ExecMainStatus", "ActiveState", "NRestarts", "Result")
        three = serve_directly()
        first = (three.stderr.strip().splitlines() or [""])[0]
        lines = journal(since)
        dump("第 3 步", "%s；restart 后 NRestarts %s；日志：\n%s" % (s, n_after, "\n".join(lines[-20:])))
        problems = []
        if (s.get("ExecMainStatus"), s.get("ActiveState")) != ("2", "failed"):
            problems.append(
                "ExecMainStatus %s、ActiveState %s，应为 2、failed" % (s.get("ExecMainStatus"), s.get("ActiveState"))
            )
        if s.get("NRestarts") != n_after:
            problems.append("20 秒内 NRestarts 由 %s 变成 %s" % (n_after, s.get("NRestarts")))
        if three.returncode != 2:
            problems.append("直接执行的 serve 退出码 %d，应为 2" % three.returncode)
        if not first or not any(first in line for line in lines):
            problems.append("serve 的拒绝原因「%s」没有出现在 restart 之后的日志里" % first)
        need(not problems, "第 3 步：" + "；".join(problems))
    finally:
        with restoring():
            disarm(armed)
            release(holder)
            restore("settings.json 改回 600", chmod_back)
    four = pocket("start")
    need(four.returncode == 0, "第 4 步 start 退出码 %d：%s" % (four.returncode, last_line(four)))
    need_up(15, "第 4 步之后")
    return (
        "serve 在运行时退出 3、锁被占时退出 75；锁占着时 systemd 读到 ExecMainStatus 75 并按 RestartSec 重启（%s），"
        "没有 start-limit-hit；settings.json 为 644 时 ExecMainStatus 2、failed、不重启，日志里有「%s」；"
        "chmod 600 后 start 起来了"
    ) % (
        " → ".join(readings),
        first,
    )


def doctor() -> subprocess.CompletedProcess:
    return pocket("doctor", timeout=180)


def sd_unit_drift(vm: str) -> str:
    remind = "  提醒  自启单元与当前仓库或版本不一致，请重新执行 ./omp-pocket autostart on"
    running = "  自启        已开启，服务运行中"
    r = as_opk("sh", "-c", 'printf "# drift\\n" >> "$1"', "sh", OPK_UNIT)
    need(r.returncode == 0, "追加 # drift 失败：" + last_line(r))
    one = doctor().stdout.splitlines()
    on = pocket("autostart", "on")
    need(on.returncode == 0, "autostart on 退出码 %d" % on.returncode)
    two = doctor().stdout.splitlines()
    problems = []
    if remind not in one:
        problems.append("第 1 步 doctor 没有提醒")
    if remind in two:
        problems.append("第 2 步 doctor 还有提醒")
    if running not in two:
        problems.append("第 2 步 doctor 没有「%s」" % running.strip())
    need(not problems, "；".join(problems))
    return "单元漂移时 doctor 提醒重新 autostart on；autostart on 之后不再提醒，并报自启已开启、服务运行中"


def settle_after_disable_linger() -> None:
    """disable-linger makes logind stop opk's manager (opk has no login session): wait until that is over."""
    time.sleep(2)
    wait_for(lambda: logind_state() != "closing" and user_manager_active() != "deactivating", 30)


def linger_off_and_restart(notes: list[str], restarted: str) -> None:
    """Turn opk's linger off and, when logind stops opk's manager for it, start the manager again the way prepare's
    step 8 does, with the manager-environment check of notes ¶12 and ¶24 (`restarted` % uid goes into the notes)."""
    run(["loginctl", "disable-linger", OPK])
    settle_after_disable_linger()
    if user_manager_active() != "active":
        start_user_manager()
        notes.append(restarted % opk_uid())
        notes.append(manager_env())


def sd_linger_hint(vm: str) -> str:
    notes = []
    if LINGER.exists():
        # The row assumes linger off with the manager started by prepare; an earlier `autostart on` has already
        # turned it on through polkit, so put that state back first (and the manager, should logind stop it).
        notes.append("开始时 linger 已开（前面的 autostart on 经 polkit 开的），先关掉")
        linger_off_and_restart(notes, "关 linger 后 logind 停了 user@%d，按 prepare 第 8 步重新起")
        need_up(60, "前置不成立：重新起用户管理器之后")
    need(not LINGER.exists(), "前置不成立：关不掉 linger")
    r = pocket("autostart", "on")
    hint = "sudo loginctl enable-linger" in r.stdout
    exists = LINGER.exists()
    if hint and r.returncode == 0 and not exists:
        case = "a：提示了 sudo loginctl enable-linger，linger 文件不存在"
    elif not hint and exists:
        case = "b：没有提示，linger 文件已经存在（polkit 放行了）"
        linger_off_and_restart(notes, "disable-linger 后 logind 停了 user@%d，按 prepare 第 8 步重新起（off 要它在运行）")
        need_up(60, "disable-linger 之后")
    else:
        said = ("有" if hint else "没有", "存在" if exists else "不存在", r.returncode)
        raise Fail("提示%s、linger 文件%s、退出码 %d：既没有提示、linger 又没开是误导" % said)
    return "；".join([case] + notes)


def sd_off(vm: str) -> str:
    r = pocket("autostart", "off")
    status = pocket("autostart", "status")
    enabled = userctl("is-enabled", "omp-pocket").stdout.strip()
    active = is_active()
    first = (status.stdout.splitlines() or [""])[0]
    need(
        (r.returncode, enabled, active, first) == (0, "disabled", "active", "disabled"),
        "off 退出码 %d；is-enabled %s，is-active %s，status 第一行 %s" % (r.returncode, enabled, active, first),
    )
    return "is-enabled disabled，is-active 仍为 active，autostart status 为「%s」" % " / ".join(status.stdout.splitlines())


def sd_unsupervised_no_restart(vm: str) -> str:
    """Started by hand: the connector is not restarted, the service itself comes back after a kill -9, and stop ends both."""
    r = pocket("stop")
    need(r.returncode == 0, "第 1 步 stop 退出码 %d" % r.returncode)
    before = {p.pid for p in lives()}
    r = pocket("start")
    need(r.returncode == 0, "手动 start 退出码 %d：%s" % (r.returncode, last_line(r)))
    try:
        new = [p for p in lives() if p.pid not in before]
        need(len(new) == 1, "前置不成立：新的 live.ts 进程有 %d 个" % len(new))
        need(len(guards()) == 1, "手动 start 之后守护进程有 %d 个" % len(guards()))
        pid = new[0].pid
        env = environ(pid)
        cgroup = cgroup_of(pid)
        problems = []
        if "POCKET_SUPERVISED" in env:
            problems.append("environ 里有 POCKET_SUPERVISED")
        if "omp-pocket.service" in cgroup:
            problems.append("cgroup 里有 omp-pocket.service：" + cgroup)
        old = one_connector("第 2 步")
        count = len(fake_starts())
        os.kill(old.pid, signal.SIGTERM)
        time.sleep(15)
        later = len(fake_starts())
        state = connector_state()
        if later != count or state != "stopped":
            problems.append("15 秒里 fake-starts %d → %d，connector %s" % (count, later, state))
        need(not problems, "；".join(problems))
        os.kill(pid, signal.SIGKILL)
        killed = time.monotonic()
        back = wait_for(lambda: [p.pid for p in lives() if p.pid != pid] and connector_state() == "registered", 45)
        need(back, "kill -9 之后 45 秒内没有自己回来：live.ts %s，守护 %s" % ([p.pid for p in lives()], [p.pid for p in guards()]))
        took = time.monotonic() - killed
        one_connector("自己回来之后")
    finally:
        stop = pocket("stop")
    need(stop.returncode == 0, "第 3 步 stop 退出码 %d" % stop.returncode)
    left = [p.pid for p in lives() + guards() + connectors()]
    need(not left, "stop 之后还有进程：%s" % left)
    supervised = lab_read(SUPERVISED_CGROUP)
    if supervised:
        contrast = "MainPID %s 的 cgroup 为 %s" % tuple(supervised.split(" ", 1))
    else:
        contrast = "本次运行没有更早的场景记下它（%s 不存在）" % (LAB_DIR / SUPERVISED_CGROUP)
    return (
        "判别靠两项读数：手动起的 live.ts（%d）环境里没有 POCKET_SUPERVISED；连接器退出后 15 秒内没有重启"
        "（fake-starts %d → %d），connector stopped；cgroup 的读数（%s）不在 omp-pocket.service 里：它能抓到经单元起的"
        "手动 start，但这里 opk 的进程经 runuser 起、没有登录会话，说明不了从 opk 自己的登录手动起的服务会落在哪里；"
        "对照：on-manual-running 读到的受 systemd 托管的服务 %s；kill -9 服务后 %.0f 秒自己回来，连接器仍只有一个，"
        "stop 之后服务、守护和连接器都不在"
    ) % (pid, count, later, cgroup, contrast, took)


def manager_instance() -> tuple[str, str]:
    """(ActiveState, InvocationID) of opk's user@ unit: a new InvocationID means the manager was started anew."""
    r = run(["systemctl", "show", "user@%d.service" % opk_uid(), "-p", "ActiveState", "-p", "InvocationID"])
    s = dict(line.split("=", 1) for line in r.stdout.splitlines() if "=" in line)
    return s.get("ActiveState", ""), s.get("InvocationID", "")


def sd_linger_boot_prepare(vm: str) -> str:
    before = manager_instance()
    r = run(["loginctl", "enable-linger", OPK])
    need(r.returncode == 0 and LINGER.exists(), "enable-linger 失败：" + last_line(r))
    # logind starts user@ for the new linger on its own; autostart on needs that manager.
    ready = wait_for(lambda: userctl("is-system-running").stdout.strip() in ("running", "degraded"), 60)
    need(ready, "enable-linger 之后 60 秒内 opk 的用户管理器没有就绪")
    after = manager_instance()
    if before[0] != "active" or before[1] != after[1]:
        # Notes ¶12 and ¶24: the manager-environment check after every start of opk's manager.
        env = "enable-linger 之前 user@%d %s，之后起了新的一个：%s" % (opk_uid(), before[0] or "不在", manager_env())
    else:
        env = "user@%d 在 enable-linger 前后是同一个（InvocationID %s），没有重新起" % (opk_uid(), after[1])
    on = pocket("autostart", "on")
    need(on.returncode == 0, "autostart on 退出码 %d" % on.returncode)
    start = pocket("start")
    need(start.returncode == 0, "start 退出码 %d：%s" % (start.returncode, last_line(start)))
    need_up(15)
    return "linger 已开，自启已登记，服务起来了；%s；%s" % (env, record_boot("linger-boot"))


def session_class(session: str) -> str:
    return run(["loginctl", "show-session", session, "-p", "Class", "--value"]).stdout.strip()


def boot_seconds() -> float:
    """Seconds since this boot, measured to the moment `egress on` wrote its since-file."""
    uptime = float(Path("/proc/uptime").read_text().split()[0])
    booted = time.time() - uptime
    try:
        return float(EGRESS_SINCE.read_text()) - booted
    except (OSError, ValueError):
        return math.nan


def sd_linger_boot_check(vm: str) -> str:
    booted = rebooted_since_prepare("linger-boot")
    gap = boot_seconds()
    need(wait_for(lambda: user_manager_active() == "active", 60), "user@%d 不是 active" % opk_uid())
    env = manager_env()
    sessions = run(["loginctl", "list-sessions", "--no-legend"]).stdout
    listed = [line for line in sessions.splitlines() if re.search(r"\b%s\b" % OPK, line)]
    mine = [(line, session_class(line.split()[0])) for line in listed]
    dump("loginctl list-sessions 里 opk 的会话（Class）", "\n".join("%s（Class %s）" % m for m in mine) or "无")
    # systemd 256 and later list the user manager's own PAM session (class manager); it is not a login.
    logins = [line for line, cls in mine if cls not in ("manager", "manager-early")]
    need(not logins, "loginctl list-sessions 里有 opk 的会话：%s" % logins)
    need_up(60, "开机后")
    n = props("NRestarts")["NRestarts"]
    need(n == "0", "NRestarts 为 %s，应为 0" % n)
    match = ["_UID=%d" % opk_uid(), "SYSLOG_IDENTIFIER=omp-pocket"]
    boot = run(["journalctl", "-b", *match, "-o", "cat", "--no-pager"]).stdout
    ready = [line for line in boot.splitlines() if "OMP Pocket live ready." in line]
    need(ready, "本次开机的日志里没有 OMP Pocket live ready.")
    return (
        "%s；user@%d active，没有 opk 的会话%s，服务起来了，NRestarts %s，本次开机的日志有「%s」；%s；"
        "开机到 egress on 之间约 %.0f 秒没有出网闸"
    ) % (
        booted,
        opk_uid(),
        "（只有用户管理器自己的会话：%s）" % "、".join("%s Class %s" % (line.split()[0], cls) for line, cls in mine)
        if mine
        else "",
        n,
        ready[0],
        env,
        gap,
    )


def sd_nolinger_boot_prepare(vm: str) -> str:
    # PP-16 (b): read through opk's manager while it still runs; disable-linger makes logind stop it.
    manager = user_manager_active()
    if manager == "active":
        enabled = userctl("is-enabled", "omp-pocket").stdout.strip() or "（空）"
    else:
        enabled = "读不到：user@%d 为 %s" % (opk_uid(), manager)
    r = run(["loginctl", "disable-linger", OPK])
    need(r.returncode == 0 and not LINGER.exists(), "disable-linger 失败：" + last_line(r))
    return "linger 文件不存在；单元保持 enable（disable-linger 之前经 opk 的用户管理器读 is-enabled：%s）；%s" % (
        enabled,
        record_boot("nolinger-boot"),
    )


def plant_for_cleanup() -> str:
    """PP-4, PP-16 (a): an entry under /tmp owned by opk, for cleanup to remove, and the marker that says so."""
    with contextlib.suppress(FileNotFoundError):
        PLANTED.unlink()
    fd = os.open(PLANTED, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    try:
        pw = pwd.getpwnam(OPK)
        os.fchown(fd, pw.pw_uid, pw.pw_gid)
    finally:
        os.close(fd)
    lab_write(PLANTED_MARK, str(PLANTED))
    return "给 cleanup 放了 %s（属主 opk），记下了标记" % PLANTED


def sd_nolinger_boot_check(vm: str) -> str:
    booted = rebooted_since_prepare("nolinger-boot")
    gap = boot_seconds()
    time.sleep(30)
    state = user_manager_active()
    left = [(p.pid, p.text[:80]) for p in processes(opk_uid())]
    need(state != "active" and not left, "user@%d 为 %s；opk 名下的进程 %s" % (opk_uid(), state, left))
    return (
        "%s；开机 30 秒后 user@%d 为 %s，opk 名下没有进程；没有用户管理器在运行，这次开机后不适用用户管理器环境的检查；"
        "开机到 egress on 之间约 %.0f 秒没有出网闸；%s"
    ) % (booted, opk_uid(), state, gap, plant_for_cleanup())


def sd_cleanup(vm: str) -> str:
    planted = lab_read(PLANTED_MARK)  # PP-4: only a run whose nolinger-boot-check planted the entry requires it removed
    try:
        notes = remove_opk(planted)
    except BaseException:
        dump("实验记录目录", lab_cleared(lab_clear()))  # the lab's records go also when cleanup fails
        raise
    notes.append(lab_cleared(lab_clear()))
    return "；".join(notes)


def remove_opk(planted: str | None) -> list[str]:
    """cleanup's part on the test user; the planted entry must be among what it removed when its marker exists."""
    notes = []
    if not opk_exists():
        notes.append("没有 opk 用户")
        if planted is not None:
            there = os.path.lexists(PLANTED)
            if there:
                PLANTED.unlink()
            notes.append("有夹具标记，但 opk 已不存在，不再要求删到 %s（它%s）" % (PLANTED, "还在，已删掉" if there else "已不在"))
    else:
        uid = opk_uid()
        for argv in (
            ["systemctl", "stop", "user@%d.service" % uid],
            ["pkill", "-KILL", "-u", OPK],
            ["loginctl", "disable-linger", OPK],
            ["systemctl", "stop", "user-runtime-dir@%d.service" % uid],
        ):
            run(argv, timeout=120)
        wait_for(lambda: not processes(uid), 10)
        removed = []
        for entry in opk_tmp():
            removed.append(entry.name)
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                with contextlib.suppress(OSError):
                    entry.unlink()
        r = run(["userdel", "-r", OPK], timeout=120)
        dump("userdel -r opk（退出码 %d）" % r.returncode, r.stdout + r.stderr)
        need(run(["id", OPK]).returncode != 0, "id opk 仍然成功")
        left = opk_tmp(uid)
        need(not left, "/tmp 下还有 uid %d 的条目：%s" % (uid, left))
        notes.append("opk（uid %d）已删除，/tmp 下删掉了 %s；之后 /tmp 下 uid %d 的条目：无" % (uid, "、".join(removed) or "无", uid))
        if planted is not None:
            need(
                PLANTED.name in removed and not os.path.lexists(PLANTED),
                "有夹具标记，/tmp 下却没有删掉夹具放的 %s（删掉了 %s）" % (PLANTED, "、".join(removed) or "无"),
            )
            notes.append("删掉了夹具放的 %s" % PLANTED)
    if planted is None:
        notes.append("没有夹具标记：本次没有放夹具条目（nolinger-boot-check 没有跑到放条目那一步），不要求删到它")
    return notes


SYSTEMD_CHECKS = {
    "prepare": sd_prepare,
    "status-states": sd_status_states,
    "on-manual-running": sd_on_manual_running,
    "special-path": sd_special_path,
    "restart-keeps-native": sd_restart_keeps_native,
    "stop-timing": sd_stop_timing,
    "kill9": sd_kill9,
    "backoff": sd_backoff,
    "exit-codes": sd_exit_codes,
    "unit-drift": sd_unit_drift,
    "linger-hint": sd_linger_hint,
    "off": sd_off,
    "unsupervised-no-restart": sd_unsupervised_no_restart,
    "linger-boot-prepare": sd_linger_boot_prepare,
    "linger-boot-check": sd_linger_boot_check,
    "nolinger-boot-prepare": sd_nolinger_boot_prepare,
    "nolinger-boot-check": sd_nolinger_boot_check,
    "cleanup": sd_cleanup,
}


def report(name: str, check, *args) -> int:
    """Run a check and print its one result line: PASS <name>：<note>, or FAIL <name>：<why> with exit 1."""
    try:
        note = check(*args)
    except Fail as err:
        print("FAIL %s：%s" % (name, err), flush=True)
        return 1
    except SystemExit as err:
        if err.code != 143:
            raise
        run_armed()
        print("FAIL %s：被 SIGTERM 中止（已做完各自的恢复）" % name, flush=True)
        return 143
    except Exception as err:  # noqa: BLE001 - any other error is this check's failure, with its traceback in the log
        import traceback

        traceback.print_exc()
        print("FAIL %s：%s：%s" % (name, type(err).__name__, str(err)[:300]), flush=True)
        return 1
    print("PASS %s：%s" % (name, note), flush=True)
    return 0


def node_name() -> str:
    """The host's node name (os.uname); the unit tests replace this function."""
    return os.uname().nodename


def refused_here(vm: str | None = None) -> int | None:
    """CTRL-1: the checks that change the machine they run on (the egress guard, the systemd scenarios, the facts) and
    the image state run in an opk test VM only, and one with --vm only in that VM: lima-<vm>, as provision.sh checks.
    Otherwise one line on stderr and exit 2, before anything is done."""
    host = node_name()
    if host not in ["lima-" + name for name in VMS]:
        print("拒绝执行：这条检查只在 opk 测试虚拟机里运行（当前主机 %s）。" % host, file=sys.stderr)
        return 2
    if vm is not None and host != "lima-" + vm:
        print("拒绝执行：--vm %s 与当前主机 %s 不符。" % (vm, host), file=sys.stderr)
        return 2
    return None


def root_only(what: str) -> int | None:
    if os.geteuid() != 0:
        print("%s 要以 root 运行：sudo -n python3 -I tests/linux/checks.py %s …" % (what, what), file=sys.stderr)
        return 2
    return None


def main(argv: list[str] | None = None) -> int:
    # The runner stops a step with SIGTERM, then SIGKILL 10 s later: make SIGTERM run every finally block first.
    signal.signal(signal.SIGTERM, _on_term)
    args = list(sys.argv[1:] if argv is None else argv)
    command = args[0] if args else ""
    if command == "demo-fresh" and len(args) == 1:
        ok, note = demo_fresh(APP)
        print(("PASS 离线演示与源码一致：" if ok else "FAIL 离线演示：") + note)
        return 0 if ok else 1
    if command == "lab-smoke" and len(args) == 1:
        # The platform comes from sys.platform, not from the product's own check, so the two never share a mistake.
        ok, note = lab_smoke(["bun", "scripts/lab.ts"], "darwin" if sys.platform == "darwin" else "linux")
        print(("PASS lab 冒烟：" if ok else "FAIL lab 冒烟：") + note)
        return 0 if ok else 1
    if command == "manifest" and args[1:] == ["-"]:
        ok, note = check_manifest(sys.stdin.buffer.read())
        print(("PASS manifest：" if ok else "FAIL manifest：") + note)
        return 0 if ok else 1
    if command == "egress" and args[1:] in (["on"], ["off"], ["count"], ["count", "--reset"]):
        refused = refused_here()
        if refused is None:
            refused = root_only("egress")
        if refused is not None:
            return refused
        if args[1] == "count":
            try:
                lines = egress_count(args[1:] == ["count", "--reset"])
            except Fail as err:
                print("FAIL egress count：%s" % err)
                return 1
            print("\n".join(lines))
            return 0
        return report("egress " + args[1], egress_on if args[1] == "on" else egress_off)
    table = {"imagestate": None, "fact": FACT_CHECKS, "systemd": SYSTEMD_CHECKS}
    if command in table and len(args) == 4 and args[2] == "--vm":
        name, vm = args[1], args[3]
        if table[command] is not None and name not in table[command]:
            print("未知检查：" + name, file=sys.stderr)
            return 2
        if vm not in VMS:
            print("未知虚拟机：%s（应为 %s 之一）" % (vm, "、".join(VMS)), file=sys.stderr)
            return 2
        unknown = name not in ("noim", "im", "im-heic") or (name == "im-heic" and UBUNTU[vm] == "22.04")
        if command == "imagestate" and unknown:
            print("未知配置：%s %s" % (vm, name), file=sys.stderr)
            return 2
        refused = refused_here(vm)
        if refused is not None:
            return refused
        if command == "imagestate":
            ok, note = check_imagestate(name, vm)
            print(("PASS imagestate：" if ok else "FAIL imagestate：") + note)
            return 0 if ok else 1
        if command == "systemd":
            refused = root_only("systemd")
            if refused is not None:
                return refused

            def scenario(vm: str) -> str:
                try:
                    return SYSTEMD_CHECKS[name](vm)
                finally:
                    log_service_env()  # note 12: the names in the running service's environment, in every log

            return report(name, scenario, vm)
        return report(name, FACT_CHECKS[name], vm)
    print("未知检查：" + (args[1] if command in table and len(args) > 1 else command), file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
