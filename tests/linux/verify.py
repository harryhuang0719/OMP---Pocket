"""Host-side runner of the full verification of the Linux port (Task 17).

Runs the Mac suite in a frozen, detached checkout and the Linux suites in the Lima VMs (through tests/linux/vm.sh),
judges every step by its exit code, its expected output and the skip whitelist, and writes the results outside the
repository. Standard library only.

  python3 -I tests/linux/verify.py run --suite {mac,linux,image,facts,systemd} --target {mac,opk-2204,opk-2404,opk-2604}
                                       [--config {noim,im,im-heic}] --base <sha> --out <dir> [--only <regex>]
  python3 -I tests/linux/verify.py clean [--out <dir>]
  python3 -I tests/linux/verify.py merge --out <dir>
  python3 -I tests/linux/verify.py patch-compare --old-base <a> --old-tip <b> --new-base <c> --merged <commit or tree>
  python3 -I tests/linux/verify.py carry --from <old dir> --platform <platform> --out <new dir>
  python3 -I tests/linux/verify.py omp-gone                       (in a VM: the last step before the last egress count)
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, NamedTuple, Optional

# python3 -I leaves the script's own directory off sys.path; checks.py is imported from here when needed.
sys.path.insert(0, str(Path(__file__).resolve().parent))

RESULTS = ("通过", "失败", "跳过", "没跑")
VMS = ("opk-2204", "opk-2404", "opk-2604")
UBUNTU = {"opk-2204": "22.04", "opk-2404": "24.04", "opk-2604": "26.04"}
FULL = {"opk-2204": "im", "opk-2404": "im-heic", "opk-2604": "im-heic"}
GIT_ENV = {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.fsmonitor", "GIT_CONFIG_VALUE_0": "false"}
MAC_LOCKED = ("macos", "*.command", "scripts/isolation.ts", "tests/menu-client.swift")
EGRESS_ON = "sudo -n python3 -I tests/linux/checks.py egress on"
EGRESS_OFF = "sudo -n python3 -I tests/linux/checks.py egress off"
EGRESS_OFF_PASS = (r"^PASS egress off",)  # both egress off steps: the guard is off only when it says so
EGRESS_COUNT = "sudo -n python3 -I tests/linux/checks.py egress count --reset"
MANIFEST = "python3 -I tests/linux/checks.py manifest -"
# The manifest check once more at the end of the Linux suite: the tracked files, OMP-Pocket.html that bun run demo
# rebuilt among them, are still byte-identical to the commit. Its own label, so that its row is not the gate's.
MANIFEST_AFTER = MANIFEST + " # after the suite"
# The fixture (scripts/fixture.ts) runs a copy of OMP as /tmp/opk-XXXXXX/omp in a VM and removes that directory about
# 1.2 s after OMP exits, while OMP's own worker daemon (`omp __omp_worker_daemon`) lives on for up to about a minute.
# The egress count follows each step at once, so the last count of a suite waits for those daemons first (OMP_WAIT
# seconds at most). There is no wait after every other step: the total is what a run proves.
OMP_GONE = "python3 -I tests/linux/verify.py omp-gone"
OMP_WAIT = 120
OMP_GONE_NOTE = "某一步的出网计数可能含上一步留下的 OMP 后台进程发出的包；这一行的计数一直算到它们都已退出"
# summary.md: what the egress count after each step covers, and what its DNS count cannot see (PP-8).
EGRESS_SCOPE = (
    "虚拟机套件里每个在虚拟机里跑的步骤之后读一次出网闸（checks.py egress count）：reject 是受闸的用户（跑验证的用户；"
    "systemd 套件里还有 opk）发往 lo 以外、被拒的包，说明里记作「尝试联网 N 次」",
    "dns 是这些用户经 lo 发往 53 端口的 UDP 包与 TCP 连接（一个 TCP 连接只在握手时算一次），说明里记作「DNS 查询 N 次」；"
    "它看不见经 systemd-resolved 的 D-Bus 与 varlink 接口做的解析，也看不见 root 和各守护进程的解析：dns=0 只说明受闸的用户"
    "没有直接向本机的 53 端口发问",
)
# A step in a VM runs under coreutils timeout there (vm_argv): SIGTERM to its process group after the step's
# timeout, SIGKILL VM_KILL_AFTER seconds later. Its local timeout is VM_SLACK seconds longer, so the one in the VM
# fires first and the output still comes back. timeout exits 124; after a SIGKILL, ssh reports the signal as 255.
VM_KILL_AFTER = 10
VM_SLACK = 30
VM_TIMEOUT_CODES = (124, 137, 255)
STOP_GRACE = 10  # an interrupted step's process group gets SIGTERM, then SIGKILL after this many seconds
# Seconds a stopped step's remaining output is waited for. A VM step waits VM_KILL_AFTER seconds more: after the
# SIGTERM from its stop, timeout in the VM may need that long to SIGKILL it.
COLLECT = 10

# npm scripts that are not in the Mac suite, and why. Every other script runs there as "bun run <name>".
NOT_RUN = {
    "start": "服务入口，不是测试",
    "lab": "交互式的本机验证，由 python3 -I tests/linux/checks.py lab-smoke 驱动",
    "screens:preview": "iOS 模拟器人工复核用的本地预览服务，常驻不退出（QA.md 的模拟器条目）",
    "duo:preview": "同 screens:preview",
    "linux:cli": "setup:test 已经接着跑同一个文件（任务 4）；suite() 核对这一点",
    "linux:e2e": "只在 Linux 上有内容（任务 13、14），Mac 上每个用例都是 SKIP；在虚拟机的 Linux 套件里跑",
    "linux:real": "只在 Linux 上有内容（任务 6），Mac 上是 SKIP；在虚拟机的 Linux 套件里跑",
}
# The QA commands of the Linux suite, in the order of docs/QA.md (design 6.15's Linux row plus the later suites of the
# same kinds: workspace:pages, mobile:continuity, inbox:test, review:test and approval:test; and every other browser
# suite with the preview backend: native:mobile, mac:browser, duo:identity, duo:reopen, browser, browser:webkit).
LINUX_SUITE = tuple(
    "bun run " + name
    for name in (
        "format:check check omp:check setup:test install:test station:test "
        "diagrams:test depth:test results:test inputs:test lifecycle:test "
        "project:test mac:questions mobile:work materials:test mobile:continuity inbox:test readme:test quotes:test outline:test reading:test reading:live language:test public:test review:test "
        "approval:test workspace:pages native:mobile workflows delivery:test results:use terminal:test share:test upgrade:test "
        "mac:picker mac:catalog mac:idle mac:back mac:approval mac:browser e2e demo catalog:payload duo:identity duo:reopen "
        "terminal:webkit terminal:chrome browser browser:webkit"
    ).split()
)
# npm test scripts that docs/QA.md describes in a release section but leaves out of its command block (main 1.4.2 added
# privacy:test that way). The Mac suite runs them after the QA commands; the Linux suite as browser suites.
QA_DESCRIBED = ("bun run privacy:test",)
NOT_IN_DESIGN_ROW = "设计稿 6.15 的 Linux 行不含，只在 Mac 全量里跑"
LINUX_NOT_RUN = {
    "bun run public:check": "检查 Git 暂存区，只在有 Git 索引的宿主执行。Ubuntu 只获得已归档的源码。",
    "bun install --frozen-lockfile --ignore-scripts": "vm.sh sync 在虚拟机里装依赖（任务 1）",
    "bun run menu:test": "菜单栏程序只在 Mac 上有（设计稿 6.14、6.15）",
    "bun run inbox:demo": "只读本地演示文件，与平台无关（起草者定）",
    "bun run review:demo": "只读本地演示文件、零网络，与 inbox:demo 同类（17.1 的归位规则）",
    "bun run review:vault": "不启动 Pocket 服务和 OMP：主机上只执行一次 bun build，其余在两个浏览器里用本地存储完成，请求全部由测试拦下",
    **{
        "bun run " + name: NOT_IN_DESIGN_ROW
        for name in (
            "experience quick:test preview:test duo:cover screens duo:webkit duo:chrome duo:pwa duo:appearance "
            "duo:focus duo:controls duo:corners duo:rotation duo:return duo:portrait duo:keys duo:gestures"
        ).split()
    },
}
# vm.sh sync's line about the dependencies (bun install): installed, with bun's summary line, or unchanged, with the
# checksum of package.json and bun.lock it compared.
SYNC_DEPS = (
    r"^vm\.sh: dependencies (installed \(cksum \d+ \d+\): \S.*|unchanged \(cksum \d+ \d+\); skipping bun install)$"
)
# Browser suites with a real OMP or the preview backend that need both engines.
BROWSER_BOTH = tuple(
    "bun run " + name
    for name in (
        "diagrams:test depth:test results:test inputs:test lifecycle:test "
        "mobile:work materials:test mobile:continuity inbox:test readme:test quotes:test outline:test reading:test reading:live language:test review:test approval:test workflows delivery:test results:use privacy:test "
        "native:mobile mac:browser duo:identity duo:reopen"
    ).split()
)
# Browser suites that drive one engine, and the browser gate they need.
BROWSER_ONE = {
    "bun run terminal:chrome": ("playwright chromium",),
    "bun run terminal:webkit": ("playwright webkit",),
    "bun run browser": ("playwright chromium",),
    "bun run browser:webkit": ("playwright webkit",),
}


def _per_engine(engines: tuple[str, ...], *texts: str) -> tuple[str, ...]:
    return tuple("%s %s" % (engine, text) for engine in engines for text in texts)


# The lines the six phone-UI suites that joined the Linux list print when they pass (the same lines on the Mac and on
# opk-2404 at the merged head cc93f70), and the file that prints them. Asserted in the VM suites only.
BROWSER_PASS = {
    "bun run native:mobile": (
        "tests/native-mobile.mjs",
        _per_engine(
            ("webkit", "chromium"),
            "PASS 48 synthetic skills, paging, filtered lookup, no inference on selection and draft preserved",
            "PASS wide table only scrolls horizontally, escaped separators, literal markup, lists, code and quotes",
            "PASS plus launches exactly one Mac host, /skills discovery, /skill:, default private alias denied, /skill code-review "
            "via normal OMP prompts",
            "PASS original independent /isolated and details entry, no silent escalation, native /new names, no "
            "unrequested inference",
        ),
    ),
    "bun run mac:browser": (
        "tests/mac-browser.mjs",
        _per_engine(
            ("webkit", "chromium"),
            "PASS signed device opens Mac list, no unselected chat, filter and resume active host.",
            "PASS recent list stays deduplicated, live and resumed Mac switch, native host has no Pocket directory",
            "PASS exit Mac guest only, same live original can be re-opened from the same phone",
            "PASS history preview and explicit launch, release another background window, keep current choice",
            "PASS selected history retains its own context; desktop sidebar, /mac, return and per-room draft.",
        ),
    ),
    "bun run duo:identity": (
        "tests/browser-identity.mjs",
        _per_engine(
            ("webkit", "chromium"),
            "PASS installation hints for iPhone and iPad, a code at once from the Home Screen and on a computer",
            "PASS two simultaneous tabs with one key, non-exportable identity and signed reload",
            "PASS other profile stays out, pending controls fit six windows, pause prevents retry and original profile "
            "reconnects without replacement",
        ),
    ),
    "bun run duo:reopen": (
        "tests/device-restart.mjs",
        _per_engine(
            ("webkit", "chromium"),
            "PASS app reopened with same disposable profile, trusted signature, existing session and /context. No "
            "extra binding. Encrypted draft requires a tap to restore.",
        ),
    ),
    **{
        label: (
            "tests/mobile.mjs",
            ("Offline demo OK: switching conversations, drafts isolated, read-only, reset and zero network",)
            + _per_engine(
                (engine,),
                "OK: login UI, queue and stop, recovery, repeated YOLO, refresh, reconnect, steer, Mac, sign-out, "
                "viewport checks",
            ),
        )
        for label, engine in (("bun run browser", "chromium"), ("bun run browser:webkit", "webkit"))
    },
}
# Without a converter the same command must also print the PASS line that asserts imageTool (Task 10).
NOIM_PASS = {
    "bun run terminal:test": "PASS encrypted chunked file, verified digest, duplicate and path guards; "
    "photo refused at its first chunk with imageTool",
    "bun run mac:idle": "PASS protected history, both windows reconnect after relay restart, Mac Collab delivers a "
    "file; photo refused with imageTool",
    "bun run terminal:chrome": "PASS photo refused in the terminal client with imageTool; the other file was still "
    "delivered",
    "bun run terminal:webkit": "PASS photo refused in the terminal client with imageTool; the other file was still "
    "delivered",
}
# With a converter the original image assertions must still run (977aa59's text).
IM_PASS = {
    "bun run terminal:test": "PASS encrypted chunked file + native image, byte-for-byte originals, verified digest, "
    "duplicate and path guards",
    "bun run mac:idle": "PASS protected history, both windows reconnect after relay restart, Mac Collab delivers a "
    "native image",
}


@dataclass(frozen=True)
class Skip:
    line: str  # SKIP 行原文
    where: str  # "linux"：三台虚拟机；"noim"：没有转换器的配置；"any"：任何平台
    tests: int  # 对应测试框架汇总里的几条 skip；自己打印的行为 0
    proof: str  # 另一平台的证据："mac"、"im"，或 "wsl"（只能靠 WSL 实机验收）
    source: str  # 打印这一行的文件
    commands: tuple[str, ...] = ()  # 允许出现的命令


NO_CONVERTER = "：没有图片转换工具（ImageMagick）"
# The only skips that may be recorded as 跳过; any other SKIP line, skipped= or " N skip" is a failure.
EXPECTED_SKIPS = (
    Skip("SKIP 沙箱证明（非 macOS）", "linux", 0, "mac", "tests/real.ts", ("bun run e2e",)),
    Skip("SKIP native image block" + NO_CONVERTER, "noim", 0, "im", "tests/terminal.ts", ("bun run terminal:test",)),
    Skip("SKIP Mac Collab native image" + NO_CONVERTER, "noim", 0, "im", "tests/mac-idle.ts", ("bun run mac:idle",)),
    Skip(
        "SKIP photo delivery through the terminal client" + NO_CONVERTER,
        "noim",
        0,
        "im",
        "tests/terminal-browser.mjs",
        ("bun run terminal:chrome", "bun run terminal:webkit"),
    ),
    Skip(
        "SKIP 本地对照不成立：这个 OMP 在 --no-tools 下也不执行 !，手机侧结果只能说明消息交给了模型",
        "any",
        0,
        "wsl",
        "tests/linux/bang-probe.ts",
        ("bun tests/linux/bang-probe.ts",),
    ),
)


@dataclass(frozen=True)
class Step:
    label: str  # 写进 TSV 第一列，等于实际执行的命令文字
    argv: tuple[str, ...]
    where: str = "target"  # "target"：Mac 上在冻结检出里执行，虚拟机上经 vm.sh run 执行；"host"：在宿主机的冻结检出里执行
    expects: tuple[str, ...] = ()
    forbids: tuple[str, ...] = ()
    allow: tuple[Skip, ...] = ()  # 这一步白名单内的跳过，由 allowed() 给出
    keep: tuple[str, ...] = ()  # 匹配的行不判失败，原文写进说明「放过：…」
    gate: bool = False  # 失败时，后面不是 always 的步骤都记「没跑」
    always: bool = False
    needs: tuple[str, ...] = ()  # 依赖的门步骤的 label，比如 "playwright chromium"
    stdin: Optional[str] = None  # "manifest"：把 manifest.bin 喂给标准输入
    egress_state: Optional[bool] = None  # 这一步成功后出网闸的状态：True 开，False 关
    timeout: int = 3600
    last_line: Optional[str] = None  # stdout 的最后一个非空行必须逐字等于它（stderr 不算）
    note: str = ""  # 这一步跑过后接在说明里的一句话（在出网计数的说明之前）


class Output(str):
    """A step's output as classify() reads it: stdout, then stderr. `.stdout` is the stdout part alone."""

    stdout: str

    def __new__(cls, stdout: str, stderr: str) -> "Output":
        text = super().__new__(cls, stdout + stderr)
        text.stdout = stdout
        return text


HEADER = "命令\t平台\tsha\t结果\t说明"
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
SKIP_LINE = re.compile(r"^(SKIP \S.*?)\s*$")
BUN_SKIP = re.compile(r"^\s*(\d+) skip$")
UNITTEST_SKIP = re.compile(r"^OK \((?:.*, )?skipped=(\d+)(?:, .*)?\)$")
UNITTEST_OK = (r"^Ran [1-9]\d* tests? in ", r"^OK( \(skipped=\d+\))?$")
BUN_OK = (r"^\s*[1-9]\d* pass$", r"^\s*0 fail$")
LINUX_CLI = "python3 -I tests/linux_cli.py"
# scripts/linux_doctor.py's PASSED, the last line doctor prints (pinned by test_doctor_step_reads_the_last_stdout_line)
PASSED = "本机依赖检查通过。模型登录和回复需在 OMP 里单独确认。"
BANG_PROBE = "bun tests/linux/bang-probe.ts"
BANG_EXPECTS = (r"^(PASS 手机发来的 !echo 没有执行|SKIP 本地对照不成立)",)
BROWSER_GATES = ("playwright chromium", "playwright webkit")
CONVERTER = {"opk-2204": "/usr/bin/convert", "opk-2404": "/usr/bin/convert", "opk-2604": "/usr/bin/magick"}
PROVISION = {
    ("opk-2204", "noim"): ("--no-imagemagick",),
    ("opk-2404", "noim"): ("--no-imagemagick",),
    ("opk-2604", "noim"): ("--no-imagemagick",),
    ("opk-2204", "im"): ("--imagemagick",),
    ("opk-2404", "im"): ("--imagemagick-no-heif",),
    ("opk-2604", "im"): ("--imagemagick-no-heif",),
    ("opk-2404", "im-heic"): ("--imagemagick",),
    ("opk-2604", "im-heic"): ("--imagemagick",),
}


def qa_commands(text: str) -> list[str]:
    """The commands of the first sh block under "## 运行测试" in docs/QA.md."""
    heading = re.search(r"^## 运行测试[ \t]*$", text, re.M)
    if not heading:
        raise ValueError("QA.md 里没有「## 运行测试」")
    rest = text[heading.end() :]
    following = re.search(r"^## ", rest, re.M)
    section = rest[: following.start()] if following else rest
    block = re.search(r"^```sh\n(.*?)^```[ \t]*$", section, re.M | re.S)
    if not block:
        raise ValueError("「运行测试」里没有完整的 sh 代码块")
    commands = [line.strip() for line in block.group(1).splitlines() if line.strip()]
    if not commands:
        raise ValueError("「运行测试」的 sh 代码块是空的")
    return commands


def check_files(package_json: str) -> int:
    """How many test files `check` hands to bun test; bun runs a repeated file twice, so a repeat is refused."""
    data = json.loads(package_json)
    scripts = data.get("scripts") if isinstance(data, dict) else None
    check = scripts.get("check") if isinstance(scripts, dict) else None
    if not isinstance(check, str):
        raise ValueError("package.json 里没有 scripts.check")
    found = re.findall(r"(?<!\S)tests/[^\s]+\.test\.ts(?!\S)", check)
    if len(found) != len(set(found)):
        raise ValueError("check 里有重复的测试文件")
    return len(found)


def allowed(platform: str, label: str) -> tuple[Skip, ...]:
    if platform == "mac":
        classes = {"any"}
    else:
        classes = {"linux", "any"} | ({"noim"} if platform.split("/", 1)[1] == "noim" else set())
    return tuple(e for e in EXPECTED_SKIPS if e.where in classes and label in e.commands)


def classify(code: int | None, output: str, step: Step) -> tuple[str, str]:
    """Judge one step, in this order: timeout, exit code, expects, forbids, unlisted SKIP, skip count, listed SKIP."""
    text = ANSI.sub("", output)
    lines = text.splitlines()
    if code is None:
        return ("失败", "超时 %d 秒" % step.timeout)
    if code != 0:
        last = next((line.strip() for line in reversed(lines) if line.strip()), "")
        return ("失败", "退出码 %d；末行：%s" % (code, last[:300]))
    for rx in step.expects:
        if not re.search(rx, text, re.M):
            return ("失败", "缺少输出：" + rx)
    if step.last_line is not None:  # only stdout counts here; a plain str (no .stdout) is read whole
        said = [line.rstrip() for line in ANSI.sub("", getattr(output, "stdout", output)).splitlines() if line.strip()]
        if not said or said[-1] != step.last_line:
            return ("失败", "缺少输出：stdout 的末行应为「%s」，实为「%s」" % (step.last_line, (said or [""])[-1][:300]))
    for rx in step.forbids:
        for line in lines:
            if re.search(rx, line):
                return ("失败", "不该出现：" + line.strip()[:300])
    skips = [m.group(1) for m in map(SKIP_LINE.match, lines) if m]
    listed = {e.line: e for e in step.allow}
    unlisted = [line for line in skips if line not in listed]
    if unlisted:
        return ("失败", "白名单外的跳过：" + "；".join(unlisted)[:600])
    counted = sum(int(m.group(1)) for m in map(BUN_SKIP.match, lines) if m)
    counted += sum(int(m.group(1)) for m in map(UNITTEST_SKIP.match, lines) if m)
    expected = sum(listed[line].tests for line in skips)
    if counted != expected:
        return ("失败", "跳过数 %d 与 SKIP 行对不上（白名单算出 %d）" % (counted, expected))
    if skips:
        return ("跳过", "预期跳过：" + "；".join(skips))
    kept = [line.strip() for line in lines if any(re.search(rx, line) for rx in step.keep)]
    return ("通过", "放过：" + "；".join(kept) if kept else "")


def exit_code(rows: list[tuple[str, str]]) -> int:
    return 0 if all(result in ("通过", "跳过") for result, _ in rows) else 1


def tsv_row(command: str, platform: str, sha: str, result: str, note: str) -> str:
    return "\t".join(re.sub(r"[\t\r\n]+", " ", field) for field in (command, platform, sha, result, note))


def _git(root: Path, *args: str, check: bool = True, text: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-C", str(root), *args], check=check, capture_output=True, text=text, env={**os.environ, **GIT_ENV}
    )


def check_frozen(root: Path) -> str:
    """The sha of a detached, clean checkout; a checkout named like a sha12 must also be that commit."""
    try:
        if _git(root, "symbolic-ref", "-q", "HEAD", check=False).returncode == 0:
            raise ValueError("%s 不是 detached 检出（HEAD 在分支上）" % root)
        if _git(root, "status", "--porcelain=v1", "--untracked-files=all").stdout.strip():
            raise ValueError("%s 检出不干净" % root)
        sha = _git(root, "rev-parse", "HEAD").stdout.strip()
    except (subprocess.CalledProcessError, OSError) as err:  # not a checkout at all: a usage error (2), no traceback
        said = (getattr(err, "stderr", None) or str(err)).strip().splitlines()
        raise ValueError("%s 不是可用的 git 检出：%s" % (root, said[-1] if said else err)) from None
    name = Path(root).resolve().name
    if re.fullmatch(r"[0-9a-f]{12}", name) and name != sha[:12]:
        raise ValueError("检出目录名 %s 与 HEAD %s 不一致" % (name, sha[:12]))
    return sha


def matrix() -> list[tuple[str, str, str]]:
    """(vm, image config, suite): the full config runs the Linux suite, the others the image suite (the whole Linux
    list in that config, plus linux:cli and fact imagemagick)."""
    out = []
    for vm in VMS:
        out.append((vm, FULL[vm], "linux"))
        out += [(vm, config, "image") for config in ("noim", "im") if config != FULL[vm]]
    return out


def provision_flags(vm: str, config: str) -> tuple[str, ...]:
    return PROVISION[(vm, config)]


def photo_line(vm: str, config: str) -> str:
    """The doctor line about photos for this VM and image config (Task 15's text), as an anchored regex."""
    install = "^  提醒  未安装 ImageMagick，手机发来的照片不能交给模型。安装：sudo apt install imagemagick"
    plugin = "^  提醒  照片可用，但解不了 iPhone 的 HEIC。安装：sudo apt install libheif-plugin-libde265$"
    provision_flags(vm, config)  # KeyError for a combination that does not exist
    if config == "noim":
        return install + ("$" if vm == "opk-2204" else " libheif-plugin-libde265$")
    if config == "im" and vm != "opk-2204":
        return plugin
    return "^  照片        %s，可以解 HEIC$" % CONVERTER[vm]


def _step(label: str, *, argv: tuple[str, ...] | None = None, **fields) -> Step:
    return Step(label, tuple(shlex.split(label)) if argv is None else tuple(argv), **fields)


def image_probe(vm: str, config: str) -> Step:
    """tests/image-linux.ts (Task 10) for this VM and config; its SKIP line is not whitelisted anywhere."""
    provision_flags(vm, config)  # KeyError for a combination that does not exist
    if config == "noim":
        return _step(
            "bun tests/image-linux.ts --converter=absent",
            expects=(r"^PASS no converter: a photo is refused with imageTool$",),
        )
    heic = "yes" if config == "im-heic" or vm == "opk-2204" else "no"
    tool = re.escape(CONVERTER[vm])
    outcome = "HEIC decoded to 16×16" if heic == "yes" else "HEIC refused with image"
    return _step(
        "bun tests/image-linux.ts --converter=present --heic=" + heic,
        expects=(
            r"^converter %s \{" % tool,
            r"^PASS %s: limits only tightened; PNG kept at 192×192; 24 MP and 48 MP JPEG scaled to 1600×1200; %s; "
            r"SVG refused$" % (tool, outcome),
        ),
    )


def expectations(label: str, checkn: int) -> tuple[str, ...]:
    """Output every run of this command must show, on the Mac and in the VMs."""
    return {
        "bun run format:check": (r"All matched files use Prettier code style!",),
        "bun run check": (r"^\s*0 fail$", r"Ran \d+ tests? across %d files?" % checkn),
        "bun run setup:test": UNITTEST_OK,
        "bun run install:test": UNITTEST_OK + tuple(
            rf"^{engine} {form} PASS local form, origin and no credentials$"
            for engine in ("webkit", "chromium") for form in ("zh public", "en private")
        ),
        "bun run station:test": tuple(
            rf"^{engine} {scenario}$"
            for engine in ("webkit", "chromium") for scenario in (
                *(str(n) + " PASS cold Home, tabs, filters, smart start, question, preserved draft, offline"
                  for n in (320, 393, 466, 669, 951, 1194, 1440)),
                *(str(n) + " PASS offline Team, reviewed prompts, selected reply and draft"
                  for n in (320, 393, 466, 669, 951, 1194, 1440)),
                "browser PASS open and fold while typing with stale visual viewport",
                "installed PASS open and fold while typing with stale visual viewport",
                "PASS exact host opt-in, immediate revocation, direct origin and Access enforcement",
                "PASS independent pairings, aggregate status and host-scoped send",
                "PASS opt-in draft pickup on the other device, no send or overwrite",
                "PASS the other device does not see pending commands",
                "PASS scoped agent progress and one-session draft without dispatch",
                "PASS reconnect plan, reconcile lost receipt and preserve keyboard focus",
                "PASS stale review blocked, one dispatch per destination and verified reply draft",
                "PASS stop on uncertain send, no automatic retry, assignments stay with the device that sent them",
                "PASS separate host restart, paused queue recovery and exactly one dispatch after confirmation",
            )
        ),
        "bun run public:test": UNITTEST_OK,
        "bun run mobile:continuity": tuple(
            rf"^{engine} PASS {scenario}$"
            for engine in ("webkit", "chromium") for scenario in (
                "delayed scroll survives sync, return to latest follows new rows",
                "cross-page quote ordering, a selection stays on its device",
            )
        ),
        "bun run approval:test": tuple(
            rf"^{engine} PASS all approved, local review erased, no third model call$"
            for engine in ("webkit", "chromium")
        ),
        "bun run public:check": (r"^[1-9]\d* entries checked, 0 findings\.",),
        "bun run readme:test": tuple(
            rf"^{engine} {lang} {width} PASS offline sample review and code quotation$"
            for engine in ("webkit", "chromium") for lang in ("Chinese", "English") for width in (393, 1112)
        ),
        "bun run quotes:test": tuple(
            rf"^{engine} {width} PASS chronological quotes, filters, preview, clipboard, command and length limits, cancel and zero network$"
            for engine in ("webkit", "chromium") for width in (320, 393, 466, 669, 951, 1194)
        ),
        "bun run outline:test": tuple(
            rf"^{engine} {width} PASS outline, keyboard, exact text, drafts, clear and zero external requests$"
            for engine in ("webkit", "chromium") for width in (320, 393, 466, 669, 951, 1194)
        ),
        "bun run reading:test": tuple(
            rf"^{engine} {width} PASS {label}$"
            for engine in ("webkit", "chromium") for width in (320, 393, 466, 669, 951, 1194)
            for label in (
                "add, long press, find, cite, edit, progress and hotkeys",
                "new messages, return, drafts and sample replay",
                "multiple sessions, unread filter, first line, count and original draft",
            )
        ),
        "bun run reading:live": tuple(
            rf"^{engine} PASS {label}$"
            for engine in ("webkit", "chromium") for label in (
                "encrypted bookmark, read position reload, forward page and 12 unread",
                "live timeline, hidden tool payload, notes stay on their device",
                "84 new across pages, refresh, 5 live, first new, draft, exact return and latest",
                "active burst, loss of reading scope and history reset",
                "first batch in an empty session, reload and first of 84",
                "unread sessions, tool exclusion, 12 and 84 after reload, drafts, no window or model turn",
            )
        ),
        "bun run language:test": tuple(
            rf"^{engine} {width} PASS language, draft, selection, live skills, reload and system mode$"
            for engine in ("webkit", "chromium") for width in (320, 390, 466, 669, 951, 1194)
        ) + tuple(
            "^" + line + "$" for line in _per_engine(
                ("webkit", "chromium"),
                "PASS switch on pending pairing, session name preserved, no extra turns or windows",
                "PASS localized test transcript with unchanged write receipt",
                "PASS Chinese anchor to English draft to Chinese revision, exact comment and filename preserved",
            )
        ),
        "bun run materials:test": tuple(
            rf"^{engine} PASS {re.escape(s)}$"
            for engine in ("webkit","chromium")
            for s in ("real project library, excerpt, file import, dedup, version choice, search and preview, zero agents",
                      "7 viewports, explicit draft, 1 native send, reuse, removal, privacy between devices")
        ),
        "bun run menu:test": UNITTEST_OK,
        "bun run linux:cli": UNITTEST_OK,
        "bun run linux:e2e": UNITTEST_OK,
        "bun run linux:real": BUN_OK + (r"a zombie keeps its PID until its own parent collects it",),
        "bun test tests/mac-sips.test.ts": BUN_OK,
        "bun run e2e": (r'"checks":\s*[1-9]',),
    }.get(label, ())


def platform_label(name: str, target: str, config: str | None) -> str:
    if name == "mac":
        return "mac"
    return "%s/%s" % (target, config if name in ("linux", "image") else name)


def _mac_suite(root: Path, base: str, checkn: int) -> list[Step]:
    setup = json.loads((root / "package.json").read_text())["scripts"].get("setup:test", "")  # scripts: check_files
    setup = [part.strip() for part in str(setup).split("&&")]
    if setup.count(LINUX_CLI) != 1:
        raise ValueError(
            "setup:test 没有恰好接一次 " + LINUX_CLI + "（任务 4）：Mac 套件会漏掉 Linux 分支的命令行用例"
        )
    qa = qa_commands((root / "docs/QA.md").read_text())
    steps = [
        _step(label, gate=(i == 0), allow=allowed("mac", label), expects=expectations(label, checkn))
        for i, label in enumerate(qa)
    ]
    steps += [_step(label, allow=allowed("mac", label)) for label in QA_DESCRIBED]
    return steps + [
        _step("bun test tests/mac-sips.test.ts", expects=expectations("bun test tests/mac-sips.test.ts", checkn)),
        _step("bash tests/linux/vm_test.sh", expects=(r"^vm_test: all passed$",)),
        _step("python3 -I tests/linux/checks.py demo-fresh", expects=(r"^PASS 离线演示与源码一致",)),
        _step("python3 -I tests/linux/checks.py lab-smoke", expects=(r"^PASS lab 冒烟",), forbids=("Linux 无系统沙箱",)),
        _step(BANG_PROBE, allow=allowed("mac", BANG_PROBE), expects=BANG_EXPECTS),
        _step("git diff --exit-code %s HEAD -- %s" % (base, " ".join(MAC_LOCKED))),
        _step("python3 -I tests/linux/verify.py clean", always=True),
    ]


def _vm_gates(vm: str, config: str) -> list[Step]:
    return [
        # First: every later step, the egress-off gate included, runs the files of the checkout under test.
        _step("tests/linux/vm.sh sync " + vm, where="host", gate=True, timeout=900, expects=(SYNC_DEPS,)),
        _step(EGRESS_OFF, gate=True, egress_state=False, expects=EGRESS_OFF_PASS),
        _step(
            "tests/linux/vm.sh provision %s %s" % (vm, " ".join(provision_flags(vm, config))),
            where="host",
            gate=True,
            expects=(r"^provision check: ok$",),
            forbids=(r"^FAIL ",),
            keep=(r"^WARN ",),
        ),
        _step(MANIFEST, stdin="manifest", gate=True, expects=(r"^PASS manifest",)),
        _step("python3 -I tests/linux/checks.py imagestate %s --vm %s" % (config, vm), gate=True, expects=(r"^PASS ",)),
        _fact("preconditions", vm, gate=True),
        _step(EGRESS_ON, gate=True, egress_state=True, expects=(r"^PASS egress on",)),
    ]


def _fact(fact: str, vm: str, **fields) -> Step:
    label = "python3 -I tests/linux/checks.py fact %s --vm %s" % (fact, vm)
    return _step(label, expects=(r"^PASS %s：" % fact,), **fields)


def _browser_gates() -> list[Step]:
    js = "require('playwright').%s.launch({headless:true}).then(b=>b.close())"
    return [_step(label, argv=("node", "-e", js % label.split()[1])) for label in BROWSER_GATES]


def _vm_suite(name: str, vm: str, config: str | None, checkn: int) -> list[Step]:
    if vm not in VMS:
        raise ValueError("%s 套件的目标是虚拟机，不是 %s" % (name, vm))
    if name in ("facts", "systemd"):
        if config not in (None, FULL[vm]):
            raise ValueError("%s 套件固定用全配置 %s" % (name, FULL[vm]))
        config = FULL[vm]
    elif config is None:
        raise ValueError("%s 套件要给 --config" % name)
    platform = platform_label(name, vm, config)
    steps = _vm_gates(vm, config)

    def npm(label: str, extra: tuple[str, ...] = ()) -> Step:
        allow = allowed(platform, label)
        expects = expectations(label, checkn) + extra
        if config == "noim":  # without a converter the image assertion is skipped, and imageTool asserted instead
            expects += tuple("^" + re.escape(e.line) + "$" for e in allow if e.where == "noim")
            if label in NOIM_PASS:
                expects += ("^" + re.escape(NOIM_PASS[label]) + "$",)
        elif label in IM_PASS:
            expects += ("^" + re.escape(IM_PASS[label]) + "$",)
        if label in BROWSER_PASS:
            expects += tuple("^" + re.escape(line) + "$" for line in BROWSER_PASS[label][1])
        needs = BROWSER_ONE.get(label, BROWSER_GATES if label in BROWSER_BOTH else ())
        return _step(label, allow=allow, expects=expects, needs=needs)

    # 17.6: the last line doctor prints is PASSED. Its stdout is read alone, so a line on stderr changes nothing.
    doctor = _step("./omp-pocket doctor", argv=("env", "OMP_POCKET_LANG=zh", "./omp-pocket", "doctor"), expects=(photo_line(vm, config),), forbids=(r"^  ×",), last_line=PASSED)
    probe = image_probe(vm, config)
    if name in ("linux", "image"):  # the image suite is the whole Linux list in its config, plus two steps of its own
        browsers = BROWSER_BOTH + tuple(BROWSER_ONE)
        for label in LINUX_SUITE:
            if label in browsers:
                continue
            steps.append(npm(label, (r"^SKIP 沙箱证明（非 macOS）$",) if label == "bun run e2e" else ()))
            if label == "bun run setup:test":  # it already runs tests/linux_cli.py; these two only mean something here
                steps += [npm("bun run linux:e2e"), npm("bun run linux:real")]
        steps.append(
            _step("python3 -I tests/linux/checks.py lab-smoke", expects=(r"^PASS lab 冒烟", "Linux 无系统沙箱。"))
        )
        steps += [doctor, probe] + _browser_gates()
        steps += [npm(label) for label in LINUX_SUITE + QA_DESCRIBED if label in browsers]
        if name == "image":
            steps += [npm("bun run linux:cli"), _fact("imagemagick", vm)]
        steps.append(
            _step(MANIFEST_AFTER, argv=tuple(shlex.split(MANIFEST)), stdin="manifest", expects=(r"^PASS manifest",))
        )
    elif name == "facts":
        import checks  # imported here: only the facts and systemd suites need it

        steps += [_fact(fact, vm) for fact in checks.FACTS if fact != "preconditions"]
        steps.append(_step(BANG_PROBE, allow=allowed(platform, BANG_PROBE), expects=BANG_EXPECTS))
    elif name == "systemd":
        import checks

        def systemd(check: str) -> str:
            return "sudo -n python3 -I tests/linux/checks.py systemd %s --vm %s" % (check, vm)

        def boot(scenario: str) -> tuple[Step, Step]:
            """The restart of a boot scenario and the first command after it, under labels of that scenario's own
            (RUN-N1): the argv is the same in both scenarios, and the label gets ' # <scenario>' appended, so that
            each scenario's rows stay its own in the runs files and in merge."""
            restart, first = "limactl restart " + vm, "tests/linux/vm.sh run %s -- true" % vm
            return (
                _step(restart + " # " + scenario, argv=tuple(shlex.split(restart)), where="host", egress_state=False,
                      timeout=600),
                _step(first + " # " + scenario, argv=tuple(shlex.split(first)), where="host", timeout=180),
            )

        for check in checks.SYSTEMD:
            # A boot check needs what makes its reboot real: its own prepare, and its own scenario's restart and first
            # command after it (labels of their own, see boot()).
            scenario = check[: -len("-check")] if check.endswith("-boot-check") else None
            needs = ()
            if scenario:
                needs = (systemd(scenario + "-prepare"), *(s.label for s in boot(scenario)))
            steps.append(
                _step(
                    systemd(check),
                    expects=(r"^PASS %s：" % check,),
                    gate=(check == "prepare"),
                    always=(check == "cleanup"),
                    needs=needs,
                )
            )
            if check.endswith("-boot-prepare"):  # reboot from the host; the guard's rules are gone, so it goes on again
                steps += [
                    *boot(check[: -len("-prepare")]),
                    _step(EGRESS_ON, gate=True, egress_state=True, expects=(r"^PASS egress on",)),
                ]
    else:
        raise ValueError("没有这个套件：%s" % name)
    # The last target step of every suite under the guard: its egress count is the suite's last one, and it covers
    # the worker daemons that the fixture's OMP leaves behind (OMP_GONE). The count after any other step is taken at
    # once and may hold packets of the previous step's daemon: the step's note says so in the results.
    steps.append(_step(OMP_GONE, timeout=OMP_WAIT + 60, expects=(r"^PASS omp-gone：",), note=OMP_GONE_NOTE))
    steps.append(_step(EGRESS_OFF, always=True, egress_state=False, expects=EGRESS_OFF_PASS))
    return steps


def suite(name: str, target: str, config: str | None, root: Path, base: str) -> list[Step]:
    """The steps of one suite; mac refuses to start when setup:test does not run tests/linux_cli.py exactly once."""
    root = Path(root)
    checkn = check_files((root / "package.json").read_text())
    if name == "mac":
        if target != "mac" or config is not None:
            raise ValueError("mac 套件只能以 --target mac 运行，不带 --config")
        return _mac_suite(root, base, checkn)
    return _vm_suite(name, target, config, checkn)


def slug(label: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", label).strip("-")[:60] or "step"


class Interrupted(KeyboardInterrupt):
    """SIGINT or SIGTERM reached the runner while a step's process ran; the message is the signal's name."""


# While a run goes on (_interruptible), SIGINT and SIGTERM raise Interrupted only while _spawn waits for a step's
# process ("armed"); a signal that arrives at any other moment is kept as "pending" and taken up before the next step.
_SIGNAL: dict = {"armed": False, "pending": None}


def _on_signal(signum: int, _frame) -> None:
    name = signal.Signals(signum).name
    if _SIGNAL["armed"]:
        raise Interrupted(name)
    _SIGNAL["pending"] = _SIGNAL["pending"] or name


def _take_signal() -> str | None:
    name, _SIGNAL["pending"] = _SIGNAL["pending"], None
    return name


@contextlib.contextmanager
def _interruptible():
    """SIGINT and SIGTERM stop the step that is running; run_steps then records the rest 没跑 and still runs the
    always steps (the Mac clean, the final egress off, the systemd cleanup) before the run ends."""
    _SIGNAL.update(armed=False, pending=None)
    previous = {sig: signal.signal(sig, _on_signal) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        yield
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
        _SIGNAL.update(armed=False, pending=None)


def _stop_group(p: subprocess.Popen, grace: float = STOP_GRACE) -> None:
    """SIGTERM to the process group, so its members can clean up; SIGKILL to whatever of it is left after `grace`."""
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(p.pid, signal.SIGTERM)
    deadline = time.monotonic() + grace
    while time.monotonic() < deadline:
        p.poll()  # reap the leader, so an empty group reads as gone
        try:
            os.killpg(p.pid, 0)
        except ProcessLookupError:
            return
        except PermissionError:
            pass
        time.sleep(0.05)
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(p.pid, signal.SIGKILL)


def _collect(p: subprocess.Popen, seconds: float) -> tuple[bytes, bytes]:
    """What a stopped process group still had to say, together with what was read before it was stopped."""
    try:
        return p.communicate(timeout=seconds)
    except subprocess.TimeoutExpired as late:  # a process outside the group still holds the pipes
        for pipe in (p.stdout, p.stderr):
            pipe.close()
        p.wait()
        return late.output or b"", late.stderr or b""


def _stop_remote(stop: Callable[[], str] | None) -> bytes:
    """Run `stop` and give the line for the step's log that says what it did (its own text, or the exception it
    raised). Whatever the stop does, the caller still reads the output and the run goes on."""
    if stop is None:
        return b""
    try:
        said = stop()
    except Exception as err:  # noqa: BLE001 - a failed stop is recorded in the step's log, never raised
        said = "虚拟机里的停止出错：%s：%s" % (type(err).__name__, err)
    return _ends_line(said).encode()


def _spawn(
    argv: list[str],
    cwd: Path,
    stdin: bytes | None,
    timeout: float,
    interruptible: bool = True,
    stop: Callable[[], str] | None = None,
    linger: float | None = None,
) -> tuple[int | None, bytes, bytes]:
    """Run argv in its own session, reading stdout and stderr apart. A timeout kills the whole process group (code
    None). A program that cannot be started gives 127 (not found) or 126, as a shell would. An interrupt
    (KeyboardInterrupt, Interrupted) stops the process group, SIGTERM first, and is raised again with `.output` set to
    (stdout, stderr). interruptible=False (cleanup after an interrupt): SIGINT and SIGTERM only wait as pending.
    After a timeout or an interrupt, the order is: the local process group is stopped, then `stop` (what is left of
    the step elsewhere: the command in the VM, whose ssh connection holds the pipes), and only then the remaining
    output is read, for up to `linger` seconds (default COLLECT). The line `stop` gives (what the stop did) is added at
    the end of stderr."""
    try:
        p = subprocess.Popen(
            argv,
            cwd=str(cwd),
            env={**os.environ, **GIT_ENV},
            stdin=subprocess.DEVNULL if stdin is None else subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
    except OSError as err:  # a missing program or cwd, or a script that is not executable
        return (127 if isinstance(err, FileNotFoundError) else 126), b"", ("无法启动：%s\n" % err).encode()
    try:
        if interruptible:
            _SIGNAL["armed"] = True
            pending = _take_signal()  # it came while the process was being started
            if pending:
                raise Interrupted(pending)
        out, err = p.communicate(stdin, timeout=timeout)
        return p.returncode, out, err
    except subprocess.TimeoutExpired:
        _SIGNAL["armed"] = False
        with contextlib.suppress(ProcessLookupError):
            os.killpg(p.pid, signal.SIGKILL)
        stopped = _stop_remote(stop)
        out, err = _collect(p, COLLECT if linger is None else linger)
        return None, out, err + stopped
    except BaseException as interrupt:
        _SIGNAL["armed"] = False  # a second signal now waits as pending: the step is being stopped anyway
        _stop_group(p)
        stopped = _stop_remote(stop)
        out, err = _collect(p, COLLECT if linger is None else linger)
        interrupt.output = (out, err + stopped)
        raise
    finally:
        _SIGNAL["armed"] = False


class Launch(NamedTuple):
    """How an executor starts one step."""

    argv: list[str]
    cwd: Path
    stdin: Optional[bytes]
    timeout: float  # the local timeout
    vm: Optional[str] = None  # the VM the step runs in, through vm.sh run
    stop: Optional[Callable[[], str]] = None  # stops what is left of the step in the VM; says what it did
    linger: Optional[float] = None  # seconds the remaining output is waited for after a stop (None: COLLECT)


def _text(data: bytes) -> str:
    return data.decode("utf-8", "replace")


def _ends_line(text: str) -> str:
    return text + ("\n" if text and not text.endswith("\n") else "")


def _exit_line(code: int | None, took: float) -> str:
    """The last line of a step log (None: no exit code, the step was stopped). Only the log has it, not the output
    classify() judges."""
    return "--- exit %s (%d s) ---\n" % (code, round(took))


def _executor(logdir: Path, command: Callable[[Step, int], Launch]):
    logdir = Path(logdir)
    logdir.mkdir(parents=True, exist_ok=True)
    count = [0]

    def execute(step: Step) -> tuple[int | None, str, float]:
        count[0] += 1
        launch = command(step, count[0])
        log = logdir / ("%02d-%s.log" % (count[0], slug(step.label)))
        started = time.monotonic()
        try:
            # On an interrupt or a local timeout, _spawn also runs launch.stop (ending vm.sh does not end the command
            # in the VM) before it reads what output is left; the next step starts only after that.
            code, out, err = _spawn(
                launch.argv, launch.cwd, launch.stdin, launch.timeout, stop=launch.stop, linger=launch.linger
            )
        except KeyboardInterrupt as interrupt:
            out, err = getattr(interrupt, "output", (b"", b""))
            note = "运行被中断（%s）：这一步的进程已停下\n" % (str(interrupt) or "SIGINT")
            text = _ends_line(_text(out)) + "--- stderr ---\n" + _ends_line(_text(err)) + note
            log.write_text(text + _exit_line(None, time.monotonic() - started), encoding="utf-8")
            raise
        took = time.monotonic() - started
        stdout, stderr = _text(out), _text(err)
        own = next((line for line in reversed(stderr.splitlines()) if line.strip()), "")
        if launch.vm and code == 125 and own.startswith("vm.sh: "):  # vm.sh's own error, not the command's exit code
            stderr += VM_SH_ERROR + own + "\n"
        elif launch.vm and vm_timed_out(code, took, step.timeout):  # recorded exactly as a local timeout
            stderr += "虚拟机里的 timeout 在 %d 秒时停下了这一步（退出码 %d）\n" % (step.timeout, code)
            code = None
        stdout = _ends_line(stdout)
        log.write_text(stdout + "--- stderr ---\n" + _ends_line(stderr) + _exit_line(code, took), encoding="utf-8")
        return code, Output(stdout, stderr), took

    return execute


def local_executor(cwd: Path, logdir: Path) -> Callable[[Step], tuple[int | None, str, float]]:
    """Run each step in cwd (the frozen checkout on the Mac)."""
    return _executor(logdir, lambda step, _n: Launch(list(step.argv), Path(cwd), None, step.timeout))


def vm_argv(root: Path, vm: str, step: Step, tag: str) -> list[str]:
    """`vm.sh run` with the step under coreutils timeout in the VM, so it never outlives its timeout there: SIGTERM to
    its process group after step.timeout seconds, SIGKILL VM_KILL_AFTER seconds later. For a `sudo -n` step timeout
    runs inside sudo, because the user's timeout cannot signal root's processes. `tag` (the $0 of `sh -c 'exec "$@"'`,
    which execs the step at once) marks the step in the VM's process list, so an interrupted run can stop it there."""
    argv = list(step.argv)
    sudo = argv[:2] == ["sudo", "-n"]
    inner = ["timeout", "--kill-after=%d" % VM_KILL_AFTER, str(step.timeout), "sh", "-c", 'exec "$@"', tag]
    inner += argv[2:] if sudo else argv
    return [str(Path(root) / "tests/linux/vm.sh"), "run", vm, "--"] + (["sudo", "-n"] if sudo else []) + inner


def vm_stop_argv(root: Path, vm: str, tag: str) -> list[str]:
    """SIGTERM to the timeout process that carries `tag`; timeout passes it on to the step's process group and sends
    SIGKILL VM_KILL_AFTER seconds later. sudo, since a sudo step's timeout runs as root; the bracket keeps the pattern
    from matching the command lines that carry the pattern itself."""
    pattern = tag[:-1] + "[" + tag[-1] + "]"
    return [str(Path(root) / "tests/linux/vm.sh"), "run", vm, "--", "sudo", "-n", "pkill", "-TERM", "-f", pattern]


VM_SH_ERROR = "vm.sh 自身出错，被测命令的退出码未知："


def vm_stop_note(code: int | None, stderr: str) -> str:
    """The line for a stopped step's log that says what its stop in the VM (vm_stop_argv) did."""
    own = next((line for line in reversed(stderr.splitlines()) if line.strip()), "")
    if code is None:
        return "虚拟机里的停止（pkill -TERM）60 秒内没有结束，已在本机停下"
    if code == 125 and own.startswith("vm.sh: "):
        return "虚拟机里的停止（pkill -TERM）：" + VM_SH_ERROR + own
    return "虚拟机里的停止（pkill -TERM）退出码 %d%s" % (code, "：" + own if own else "")


def vm_timed_out(code: int | None, took: float, seconds: int) -> bool:
    """Whether the timeout in the VM ended the step: one of its exit codes, and only once the step's time was up (a
    command may exit 124 on its own)."""
    return code in VM_TIMEOUT_CODES and took >= seconds


def vm_executor(
    root: Path, vm: str, logdir: Path, manifest: bytes
) -> Callable[[Step], tuple[int | None, str, float]]:
    """Target steps run in the VM through vm.sh run, under timeout there (vm_argv); host steps run in the frozen
    checkout on the host with the local timeout only. After an interrupt or a local timeout, a target step is
    stopped in the VM at once (vm_stop_argv), and its output is then waited for until the VM command has ended (Lima's
    shared ssh connection holds the pipes until then), for up to VM_KILL_AFTER + COLLECT seconds. So the next step
    does not start while this one can still run in the VM."""
    root = Path(root)
    token = os.urandom(4).hex()  # tells this run's steps apart from any other run's in the VM

    def command(step: Step, n: int) -> Launch:
        if step.where == "host":
            return Launch(list(step.argv), root, None, step.timeout)
        tag = "opk-step-%d-%s" % (n, token)
        stdin = manifest if step.stdin == "manifest" else None

        def stop() -> str:
            code, _out, err = _spawn(vm_stop_argv(root, vm, tag), root, None, 60, interruptible=False)
            return vm_stop_note(code, _text(err))

        local = step.timeout + VM_SLACK
        return Launch(vm_argv(root, vm, step, tag), root, stdin, local, vm, stop, VM_KILL_AFTER + COLLECT)

    return _executor(logdir, command)


def vm_egress(root: Path, vm: str, logdir: Path) -> Callable[[], tuple[int, int, str]]:
    """Read and reset the egress guard's counters in the VM: (rejected connections, DNS queries, destinations)."""
    counter = Step(EGRESS_COUNT, tuple(shlex.split(EGRESS_COUNT)), timeout=120)
    argv = vm_argv(root, vm, counter, "opk-egress-count")
    log = Path(logdir) / "egress.log"

    def count() -> tuple[int, int, str]:
        code, out, err = _spawn(argv, Path(root), None, counter.timeout + VM_SLACK)
        text = out.decode("utf-8", "replace")
        # The step just counted is the one whose log came last (the count follows it at once).
        logs = [(int(m.group(1)), p.stem) for p in Path(logdir).glob("*.log") if (m := re.match(r"(\d+)-", p.name))]
        with open(log, "a", encoding="utf-8") as f:
            f.write("--- %s ---\n" % (max(logs)[1] if logs else "?"))
            f.write(text + "--- stderr ---\n" + err.decode("utf-8", "replace") + "--- exit %s ---\n" % code)
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        found = [i for i, line in enumerate(lines) if re.fullmatch(r"egress reject=\d+ dns=\d+", line)]
        if code != 0 or len(found) != 1:
            said = lines or [line.strip() for line in err.decode("utf-8", "replace").splitlines() if line.strip()]
            raise RuntimeError("退出码 %s；%s" % (code, (said or ["没有输出"])[-1][:200]))
        reject, dns = map(int, re.findall(r"\d+", lines[found[0]]))
        return reject, dns, "、".join(lines[found[0] + 1 :][:5])

    return count


def run_file(out: Path, platform: str) -> tuple[Path, int]:
    """runs/<platform>.tsv for the first run; later runs write runs/<platform>.attempt<N>.tsv."""
    name = platform.replace("/", "_")
    runs = Path(out) / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    if not (runs / (name + ".tsv")).exists():
        return runs / (name + ".tsv"), 1
    pattern = re.compile(re.escape(name) + r"\.attempt(\d+)\.tsv")
    attempt = max([1] + [int(m.group(1)) for p in runs.iterdir() if (m := pattern.fullmatch(p.name))]) + 1
    return runs / ("%s.attempt%d.tsv" % (name, attempt)), attempt


def _fold_egress(row: tuple[str, str], egress: Callable[[], tuple[int, int, str]]) -> tuple[str, str]:
    """The row with the egress count folded in; its egress note goes after the step's own note, which stays."""

    def noted(note: str) -> str:
        return (row[1] + "；" if row[1] else "") + note

    try:
        reject, dns, dests = egress()
    except Exception as err:  # noqa: BLE001  (no count proves nothing: never a pass)
        return ("失败", noted("出网计数失败：%s" % err))
    if reject:
        return ("失败", noted("尝试联网 %d 次：%s" % (reject, dests) + ("；DNS 查询 %d 次" % dns if dns else "")))
    if dns:
        return (row[0], noted("DNS 查询 %d 次（没有出网连接）" % dns))
    return row


def run_steps(
    steps: list[Step], platform: str, sha: str, out: Path, execute, egress=None, report=None
) -> list[tuple[str, str]]:
    """Run the steps in order. Each step's TSV row is written, and handed to report(step, row), as soon as it finishes.
    An interrupt (KeyboardInterrupt or Interrupted out of execute or egress, or a signal that arrived between two steps)
    ends the run: the step it stopped is 失败, the rest 没跑, except the always steps, which still run."""
    path, _ = run_file(Path(out), platform)
    rows: list[tuple[str, str]] = []
    results: dict[str, str] = {}
    blocked: str | None = None
    stopped: str | None = None
    guarded = False
    with open(path, "w", encoding="utf-8") as tsv:
        tsv.write(HEADER + "\n")
        tsv.flush()
        for step in steps:
            arrived = _take_signal()  # a signal that came between two steps (once stopped, another changes nothing)
            stopped = stopped or arrived
            missing = [label for label in step.needs if results.get(label) != "通过"]
            if stopped and not step.always:
                row = ("没跑", "运行被中断（%s）" % stopped)
            elif blocked and not step.always:
                row = ("没跑", "前置步骤失败：" + blocked)
            elif missing:
                row = ("没跑", "前置步骤失败：" + missing[0])
            else:
                try:
                    code, text, took = execute(step)
                    row = classify(code, text, step)
                    if row[0] == "通过":
                        row = ("通过", "用时 %ds" % round(took) + ("；" + row[1] if row[1] else ""))
                    if step.note:
                        row = (row[0], (row[1] + "；" if row[1] else "") + step.note)
                    if guarded and egress is not None and step.where == "target" and step.egress_state is None:
                        row = _fold_egress(row, egress)
                except KeyboardInterrupt as err:  # Interrupted too; its process group has been stopped
                    name = str(err) or "SIGINT"
                    stopped = stopped or name
                    row = ("失败", "运行被中断（%s），这一步没有跑完" % name)
                if step.egress_state is not None and row[0] == "通过":
                    guarded = step.egress_state
                if step.gate and row[0] == "失败" and blocked is None:
                    blocked = step.label
            results[step.label] = row[0]
            rows.append(row)
            tsv.write(tsv_row(step.label, platform, sha, *row) + "\n")
            tsv.flush()
            if report is not None:
                with contextlib.suppress(OSError):  # a reader that went away never stops the run: the TSV is the record
                    report(step, row)
    return rows


def clean(root: Path, out: Path) -> int:
    """After the Mac suite: copy changed tracked screenshots to out/mac-glass, then restore them; nothing else may
    differ (a changed OMP-Pocket.html fails and stays as evidence)."""
    root, out = Path(root), Path(out)
    fields = _git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all").stdout.split("\0")
    glass, other = [], []
    i = 0
    while i < len(fields):
        entry = fields[i]
        i += 1
        if not entry:
            continue
        xy, path = entry[:2], entry[3:]
        if "R" in xy or "C" in xy:  # -z puts the source of a rename or copy in the next field
            i += 1
        (glass if xy == " M" and path.startswith("docs/glass/") else other).append(path)
    if other:
        print("FAIL 检出不干净：" + "、".join(other))
        return 1
    for path in glass:
        kept = out / "mac-glass" / path
        kept.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / path, kept)
        _git(root, "restore", "--source=HEAD", "--worktree", "--", path)
    print("PASS 检出干净：还原了 %d 张截图" % len(glass))
    return 0


def omp_left(root: str = "/tmp") -> list[tuple[int, str]]:
    """The processes whose first argument is <root>/opk-<name>/omp, as (pid, command line). Read from ps's args column,
    which is the argv a process was started with (on Linux /proc/<pid>/cmdline), so it still names a daemon whose
    binary the fixture has deleted; /proc/<pid>/exe of such a process reads '<path> (deleted)'. ps lists the
    processes the same way on the Mac, where the unit test runs a stand-in."""
    first = re.compile(re.escape(root.rstrip("/")) + r"/opk-[^/\s]+/omp")
    said = subprocess.run(
        ["ps", "-A", "-ww", "-o", "pid=", "-o", "args="], capture_output=True, text=True, errors="replace", check=True
    ).stdout
    found = []
    for line in said.splitlines():
        m = re.match(r"\s*(\d+) (.*)$", line)
        if m and first.fullmatch(m.group(2).split(" ", 1)[0]):
            found.append((int(m.group(1)), m.group(2).strip()))
    return found


def wait_omp_gone(seconds: float = OMP_WAIT, root: str = "/tmp", poll: float = 0.5) -> tuple[bool, str]:
    """Wait until omp_left(root) is empty, for `seconds` at most: (passed, what it saw and how long it waited)."""
    started = time.monotonic()
    seen: dict[int, str] = {}
    while True:
        left = omp_left(root)
        for pid, args in left:
            seen.setdefault(pid, args)
        waited = time.monotonic() - started
        if not left:
            if not seen:
                return True, "没有 %s/opk-*/omp 的进程，不用等" % root.rstrip("/")
            return True, "等了 %.1f 秒，这些进程都已退出：%s" % (waited, "；".join("pid %d %s" % p for p in seen.items()))
        if waited >= seconds:
            return False, "等了 %.1f 秒还没退出：%s" % (waited, "；".join("pid %d %s" % p for p in left))
        time.sleep(poll)


def _read_runs(out: Path):
    """Every run file, oldest attempt first per platform: (attempt, file name, rows)."""
    files = []
    for path in (out / "runs").glob("*.tsv"):
        m = re.fullmatch(r"(.+?)(?:\.attempt(\d+))?\.tsv", path.name)
        files.append((m.group(1), int(m.group(2) or 1), path))
    for _, attempt, path in sorted(files):
        rows = []
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines()[1:], 2):
            if not line:
                continue
            fields = line.split("\t")
            if len(fields) != 5 or fields[3] not in RESULTS:
                raise ValueError("%s 第 %d 行不是「命令、平台、sha、结果、说明」：%s" % (path.name, n, line[:200]))
            rows.append(tuple(fields))
        yield attempt, path.name, rows


SHA12_NAME = re.compile(r"-([0-9a-f]{12})\Z")  # the end of a result directory's name, <date>-<sha12>


def check_out_name(out: Path, sha: str) -> None:
    """A result directory named for a commit (…-<12 hex digits>) takes only that commit's runs."""
    m = SHA12_NAME.search(Path(out).resolve().name)
    if m and m.group(1) != sha[:12]:
        raise ValueError("--out %s 的名字属于提交 %s，检出是 %s" % (out, m.group(1), sha[:12]))


def expected_platforms() -> list[str]:
    """Every platform of the full verification: mac; for each VM its configurations in matrix(), facts and systemd."""
    platforms = ["mac"]
    for vm in VMS:
        platforms += [platform_label(name, vm, config) for v, config, name in matrix() if v == vm]
        platforms += [platform_label(name, vm, None) for name in ("facts", "systemd")]
    return platforms


def _proven(entry: Skip, row: tuple, rows: list[tuple]) -> bool:
    """Whether the other platform ran the same command through, on the same commit: passed, or skipped for another
    reason."""
    command, platform, sha = row[0], row[1], row[2]
    for other_command, other_platform, other_sha, result, note in rows:
        if other_command != command or result not in ("通过", "跳过") or (result == "跳过" and entry.line in note):
            continue
        if other_sha != sha:
            continue
        if entry.proof == "mac" and other_platform == "mac":
            return True
        if entry.proof == "im" and other_platform.split("/")[0] == platform.split("/")[0]:
            if other_platform.split("/")[-1] in ("im", "im-heic"):
                return True
    return False


def merge(out: Path) -> dict[str, int]:
    """Fold all runs into results.tsv and summary.md; the latest attempt of a command wins, the history is kept."""
    out = Path(out)
    order: list[tuple] = []
    current: dict[tuple, tuple] = {}
    history: dict[tuple, list] = {}
    files: dict[str, list[str]] = {}  # sha -> the run files that hold it
    present: set[str] = set()  # the platforms that have a runs file, as in its name
    for attempt, name, rows in _read_runs(out):
        present.add(re.sub(r"(\.attempt\d+)?\.tsv$", "", name))
        for sha in sorted({row[2] for row in rows}):
            files.setdefault(sha, []).append(name)
        seen: dict[tuple, int] = {}
        for command, platform, sha, result, note in rows:
            n = seen[(platform, command)] = seen.get((platform, command), 0) + 1
            key = (platform, command, n)  # a suite may run the same command twice (egress on in the systemd suite)
            if key not in current:
                order.append(key)
            current[key] = (sha, result, note)
            history.setdefault(key, []).append((attempt, result, note))
    named = SHA12_NAME.search(out.resolve().name)
    named = named.group(1) if named else None
    if len(files) > 1 or (named and any(sha[:12] != named for sha in files)):
        said = "；".join("%s：%s" % (sha[:12], "、".join(names)) for sha, names in files.items())
        where = "目录名的提交是 %s；" % named if named else ""
        raise ValueError("%s 里的行应当只属于一个提交，%s各提交所在的文件：%s" % (out, where, said))
    commit = next(iter(files), "无")
    missing = [p for p in expected_platforms() if p.replace("/", "_") not in present]
    rows = [(k[1], k[0], *current[k]) for k in order]
    counts = {r: 0 for r in RESULTS}
    with open(out / "results.tsv", "w", encoding="utf-8") as f:
        f.write(HEADER + "\n")
        for row in rows:
            counts[row[3]] += 1
            f.write(tsv_row(*row) + "\n")
    gaps, manual = [], []
    for row in rows:
        if row[3] != "跳过":
            continue
        for entry in EXPECTED_SKIPS:
            if entry.line not in row[4]:
                continue
            if entry.proof == "wsl":
                manual.append("%s（%s）：%s" % (row[0], row[1], entry.line))
            elif not _proven(entry, row, rows):
                gaps.append("%s（%s）跳过「%s」，%s 上没有跑通的同一命令" % (row[0], row[1], entry.line, entry.proof))
    counts["缺证据"] = len(gaps)
    counts["没有运行结果的平台"] = len(missing)

    def section(title: str, items: list[str]) -> list[str]:
        return ["", "## " + title] + ["- " + item for item in items] + ([] if items else ["- 无"])

    lines = ["# 验证结果", "", "提交：" + commit, "", "| 结果 | 条数 |", "|---|---|"]
    lines += ["| %s | %d |" % (k, v) for k, v in counts.items()]
    lines += section("出网计数", EGRESS_SCOPE)
    for result in ("失败", "跳过", "没跑"):
        lines += section(result, ["%s（%s）：%s" % (r[0], r[1], r[4]) for r in rows if r[3] == result])
    lines += section("缺证据", gaps)
    lines += section("没有运行结果的平台", missing)
    lines += section("要靠 WSL 实机验收补证", manual)
    lines += section("放过的检查项", ["%s（%s）：%s" % (r[0], r[1], r[4]) for r in rows if "放过：" in r[4]])
    reruns = []
    for key in order:
        if len(history[key]) > 1:
            tries = "；".join(
                "第 %d 次%s" % (attempt, result + ("：" + note if result != "通过" else ""))
                for attempt, result, note in history[key]
            )
            reruns.append("%s（%s）%s" % (key[1], key[0], tries))
    lines += section("重跑过的命令", reruns)
    lines += section(
        "不在本目录覆盖范围内",
        [
            "WSL x64 与真 iPhone：见仓库外的验收清单",
            "QA.md 里 iOS 模拟器的文字条目",
            "QA.md 标为可选的 REAL_IDLE=1 bun run mac:idle",
            "合并另一个会话的新版本之后在合并提交上的重跑：本目录只收开头写的那个提交，重跑另起结果目录",
            "QA.md 里用真实 Cloudflare 核对外网的 ./omp-pocket check",
            "QA.md 里检查登录配置的 omp-pocket autostart status 与 codesign --verify",
            "QA.md 里可选的 POCKET_SHOTS=1 截图与 POCKET_PREVIOUS 前后对比重跑",
        ],
    )
    (out / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return counts


_C_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}


def _unquote(token: str) -> str:
    """A path git wrote C-quoted ("…" with backslash escapes and octal bytes)."""
    body, out, i = token[1:-1], bytearray(), 0
    while i < len(body):
        if body[i] != "\\":
            out += body[i].encode("utf-8", "surrogateescape")
            i += 1
        elif body[i + 1] in "01234567":
            out.append(int(body[i + 1 : i + 4], 8))
            i += 4
        else:
            out.append(_C_ESCAPES[body[i + 1]])
            i += 2
    return out.decode("utf-8", "surrogateescape")


def _b_path(header: str) -> str:
    """The b side of `diff --git a/<p> b/<p>`. Without rename detection both sides name the same path, so an unquoted
    header (which may hold spaces) splits in the middle; a quoted one is read token by token."""
    rest = header[len("diff --git ") :]
    if rest.startswith('"'):
        i = 1
        while rest[i] != '"':
            i += 2 if rest[i] == "\\" else 1
        b = rest[i + 2 :]
        path = _unquote(b) if b.startswith('"') else b
    else:
        n = (len(rest) - 5) // 2
        path = rest[n + 3 :]
        if rest[:2] != "a/" or rest[n + 2] != " " or rest[2 : n + 2] != path[2:]:
            raise ValueError("读不懂的 diff 文件头：" + header)
    if not path.startswith("b/"):
        raise ValueError("读不懂的 diff 文件头：" + header)
    return path[2:]


def _changed_lines(repo: Path, a: str, b: str) -> dict[str, list[str]]:
    """Per path (b side), what `git diff -U0 a b` adds and removes, in order, without the context: the + and - lines of
    the hunks with the "\\ No newline at end of file" marker that follows a line, plus the file's new mode and, for a
    binary file, its new blob (a patch shows neither as + or - lines)."""
    raw = _git(
        repo, "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames",
        "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "-U0", a, b, "--", text=False,
    ).stdout.decode("utf-8", "surrogateescape")
    files: dict[str, list[str]] = {}
    lines: list[str] | None = None
    in_hunk, blob = False, ""
    for line in raw.split("\n"):
        if line.startswith("diff --git "):
            lines = files.setdefault(_b_path(line), [])
            in_hunk, blob = False, ""
        elif lines is None:
            continue
        elif in_hunk:  # inside the hunks every + or - line is content, also one that reads "+++" or "---"
            if line.startswith(("+", "-", "\\")):  # a "\" marker follows the line it qualifies: the side stays known
                lines.append(line)
        elif line.startswith("@@"):
            in_hunk = True
        elif line.startswith(("new file mode ", "deleted file mode ", "new mode ")):
            lines.append(line)
        elif line.startswith("index "):
            blob = line.split()[1].split("..")[-1]
        elif line.startswith("Binary files "):
            lines.append("binary " + blob)
    return files


def patch_compare(repo: Path, old_base: str, old_tip: str, new_base: str, merged: str) -> list[tuple[str, str]]:
    """The port's patch before the merge (old_base→old_tip) against after it (new_base→merged), file by file: same,
    changed, only-before (an edit of ours got lost) or only-after; sorted by path. `merged` may be a tree.

    Same change lines do not yet say that each change sits where it was, so a path is same only if, besides, main's own
    patch of it (old_base→new_base) equals what the merge changed against our tip (old_tip→merged): where main did not
    touch the path, the merged blob and mode must equal our tip's (a diff without rename detection lists each path
    whose blob or mode differs); where both sides changed it, main's patch must survive line for line."""
    repo = Path(repo)
    before = _changed_lines(repo, old_base, old_tip)
    after = _changed_lines(repo, new_base, merged)
    paths = sorted(set(before) | set(after))
    for path in paths:  # printed as "<kind>\t<path>", one per line
        if "\t" in path or "\n" in path:
            raise ValueError("路径里有制表符或换行，打印成两列会错位：" + json.dumps(path, ensure_ascii=False))
    main = _changed_lines(repo, old_base, new_base)
    kept = _changed_lines(repo, old_tip, merged)
    out = []
    for path in paths:
        if path not in after:
            out.append(("only-before", path))
        elif path not in before:
            out.append(("only-after", path))
        else:
            same = before[path] == after[path] and main.get(path) == kept.get(path)
            out.append(("same" if same else "changed", path))
    return out


_CARRIED = "未改动相关文件，沿用"


def carry(old_out: Path, platform: str, new_out: Path, sha: str) -> int:
    """Write one platform's old results into a new result directory as 没跑 rows that point back at them (the platform
    was not re-run on `sha`). Only that platform's own files count: <name>.tsv and <name>.attempt<N>.tsv, attempts in
    order, the latest attempt of a command wins. A row that was itself carried keeps its note, which points at the run
    that ran. Returns the number of rows written; a platform without rows (no file, or only a header) is refused."""
    old_out, new_out = Path(old_out), Path(new_out)
    name = platform.replace("/", "_")
    pattern = re.compile(re.escape(name) + r"(?:\.attempt(\d+))?\.tsv")
    files = sorted(
        (int(m.group(1) or 1), p) for p in (old_out / "runs").glob("*.tsv") if (m := pattern.fullmatch(p.name))
    )
    target = new_out / "runs" / (name + ".tsv")
    if target.exists():  # a carried 没跑 must never stand next to (or over) a run made on the new sha
        raise ValueError("%s 已经存在：这个平台在新目录里跑过，不能再沿用旧结果" % target)
    order: list[tuple[str, int]] = []
    latest: dict[tuple[str, int], tuple[str, str, str, str, str]] = {}
    for _, path in files:
        seen: dict[str, int] = {}
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines()[1:], 2):
            if not line:
                continue
            fields = line.split("\t")
            if len(fields) != 5 or fields[3] not in RESULTS:
                raise ValueError("%s 第 %d 行不是「命令、平台、sha、结果、说明」：%s" % (path.name, n, line[:200]))
            command = fields[0]
            key = (command, seen.setdefault(command, 0) + 1)  # a suite may run one command twice (egress on)
            seen[command] = key[1]
            if key not in latest:
                order.append(key)
            latest[key] = (command, fields[1], fields[2], fields[3], fields[4])
    if not order:  # also a header alone (every attempt killed before its first row): merge would lose the platform
        raise ValueError("%s 下没有 %s 的运行结果" % (old_out / "runs", platform))
    target.parent.mkdir(parents=True, exist_ok=True)
    with open(target, "w", encoding="utf-8") as tsv:
        tsv.write(HEADER + "\n")
        for key in order:
            command, row_platform, old_sha, result, note = latest[key]
            if not (result == "没跑" and note.startswith(_CARRIED)):
                note = _CARRIED + " %s 的结果：%s（sha %s）" % (old_out.resolve().name, result, old_sha[:12])
            tsv.write(tsv_row(command, row_platform, sha, "没跑", note) + "\n")
    return len(order)


def _say(text: str, stream=None) -> None:
    """Print one line of the runner's own output (stdout unless `stream` is given). A failed write (the reader of a
    pipe went away, e.g. `verify.py run … | tee log` and then Ctrl-C) never stops the run, and from then on the stream
    goes to /dev/null, so neither later lines nor the interpreter's exit flush fail. The TSV and the logs are the
    record; the exit code stays the one the rows give."""
    stream = sys.stdout if stream is None else stream
    try:
        print(text, file=stream, flush=True)
    except OSError:
        with contextlib.suppress(OSError, ValueError):
            null = os.open(os.devnull, os.O_WRONLY)
            try:
                os.dup2(null, stream.fileno())
            finally:
                os.close(null)


def _print_record(lines: list[str]) -> None:
    """Print the lines of patch-compare and carry, which are their only record: unlike _say, a failed write (the reader
    of a pipe went away, a full disk) raises, so the command exits non-zero. Before it raises, stdout is pointed at
    /dev/null, so that the interpreter's exit flush does not fail a second time over what is still buffered."""
    try:
        for line in lines:
            print(line, flush=True)
    except OSError:
        with contextlib.suppress(OSError, ValueError):
            null = os.open(os.devnull, os.O_WRONLY)
            try:
                os.dup2(null, sys.stdout.fileno())
            finally:
                os.close(null)
        raise


class Usage(Exception):
    pass


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Usage(message)


def _parser() -> argparse.ArgumentParser:
    parser = _Parser(prog="verify.py", description="全量验证：Mac 套件、虚拟机套件，结果写在仓库外。")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--suite", required=True, choices=("mac", "linux", "image", "facts", "systemd"))
    run.add_argument("--target", required=True, choices=("mac",) + VMS)
    run.add_argument("--config", choices=("noim", "im", "im-heic"))
    run.add_argument("--base", required=True)
    run.add_argument("--out", required=True)
    run.add_argument("--only")
    sub.add_parser("clean").add_argument("--out")
    sub.add_parser("merge").add_argument("--out", required=True)
    sub.add_parser("omp-gone")
    compare = sub.add_parser("patch-compare")
    for flag in ("--old-base", "--old-tip", "--new-base", "--merged"):
        compare.add_argument(flag, required=True)
    keep = sub.add_parser("carry")
    keep.add_argument("--from", dest="old", required=True)
    keep.add_argument("--platform", required=True)
    keep.add_argument("--out", required=True)
    return parser


def _select(steps: list[Step], only: str) -> list[Step]:
    """--only: the matching steps, plus the gates, the always steps, the wait for the fixture's OMP daemons (OMP_GONE,
    at its place: the last count of a re-run covers the same tail as a whole run's) and the steps they need. A need is
    the nearest step before the one that needs it with that label, as in run_steps. Labels are unique among the steps
    a selection may leave out (RUN-N1); only gates and always steps share one (egress on and off), and every selection
    holds all of those."""
    rx = re.compile(only)
    picked = {i for i, s in enumerate(steps) if rx.search(s.label) or s.gate or s.always or s.label == OMP_GONE}
    needed = set()
    for i in picked:
        for label in steps[i].needs:
            nearest = next((j for j in range(i - 1, -1, -1) if steps[j].label == label), None)
            if nearest is not None:
                needed.add(nearest)
    return [s for i, s in enumerate(steps) if i in picked or i in needed]


def _run(args) -> int:
    root = Path.cwd()
    out = Path(args.out).resolve()
    try:
        if not re.fullmatch(r"[0-9a-f]{40}", args.base):
            raise ValueError("--base 要给 40 位的 sha：%s" % args.base)
        sha = check_frozen(root)
        check_out_name(out, sha)
        steps = suite(args.suite, args.target, args.config, root, args.base)
        if args.only:
            steps = _select(steps, args.only)
    except (ValueError, re.error) as err:
        _say(str(err), sys.stderr)
        return 2
    except KeyError as err:
        _say("没有这个组合：%s %s" % (args.target, err), sys.stderr)
        return 2
    platform = platform_label(args.suite, args.target, args.config)
    os.environ["OPK_VERIFY_OUT"] = str(out)
    _, attempt = run_file(out, platform)
    name = platform.replace("/", "_")
    logdir = out / "logs" / (name if attempt == 1 else "%s.attempt%d" % (name, attempt))
    egress = None
    if args.suite == "mac":
        execute = local_executor(root, logdir)
    else:
        manifest = _git(root, "ls-files", "-s", "-z", text=False).stdout
        (out / "manifest.bin").write_bytes(manifest)
        execute = vm_executor(root, args.target, logdir, manifest)
        egress = vm_egress(root, args.target, logdir)

    def traced(step: Step):
        _say("[开始] " + step.label, sys.stderr)
        return execute(step)

    def report(step: Step, row: tuple[str, str]) -> None:  # one line per step, as it finishes
        _say("[%s] %s（%s）" % (row[0], step.label, row[1]))

    with _interruptible():  # SIGINT, SIGTERM: stop the running step, record the rest, still run the always steps
        rows = run_steps(steps, platform, sha, out, traced, egress, report)
    return exit_code(rows)


def main(argv: list[str] | None = None) -> int:
    try:
        args = _parser().parse_args(argv)
    except Usage as err:
        _say("用法错误：%s" % err, sys.stderr)
        return 2
    if args.command == "merge":
        if not list((Path(args.out) / "runs").glob("*.tsv")):
            _say("%s 下没有可合并的运行结果（runs/*.tsv）" % args.out, sys.stderr)
            return 2
        try:
            counts = merge(Path(args.out))
        except (OSError, ValueError) as err:
            _say(str(err), sys.stderr)
            # What an earlier merge of this directory wrote no longer describes the rows on disk: it goes. The runs
            # files and the logs stay as they are.
            dropped = []
            for name in ("summary.md", "results.tsv"):
                with contextlib.suppress(FileNotFoundError):
                    (Path(args.out) / name).unlink()
                    dropped.append(name)
            if dropped:
                _say("删掉了上次合并写下的 %s：它们已不对应 runs 里的行" % "、".join(dropped), sys.stderr)
            return 2
        _say("  ".join("%s %d" % item for item in counts.items()))
        return 0 if counts["失败"] + counts["没跑"] + counts["缺证据"] + counts["没有运行结果的平台"] == 0 else 1
    if args.command == "omp-gone":  # in a VM, as a step of the suite
        try:
            ok, note = wait_omp_gone()
        except (OSError, subprocess.CalledProcessError) as err:
            ok, note = False, "读不到进程表：%s" % err
        _say(("PASS omp-gone：" if ok else "FAIL omp-gone：") + note)
        return 0 if ok else 1
    if args.command == "clean":
        out = args.out or os.environ.get("OPK_VERIFY_OUT")
        if not out:
            _say("clean 要给 --out，或者设置 OPK_VERIFY_OUT", sys.stderr)
            return 2
        return clean(Path.cwd(), Path(out))
    if args.command in ("patch-compare", "carry"):  # both take the repository in the current directory
        try:
            if args.command == "patch-compare":
                rows = patch_compare(Path.cwd(), args.old_base, args.old_tip, args.new_base, args.merged)
                _print_record(["%s\t%s" % row for row in rows])
                return 0
            sha = _git(Path.cwd(), "rev-parse", "HEAD").stdout.strip()
            _print_record([str(carry(Path(args.old), args.platform, Path(args.out), sha))])
            return 0
        except subprocess.CalledProcessError as err:
            said = err.stderr.decode("utf-8", "replace") if isinstance(err.stderr, bytes) else err.stderr or ""
            _say("git %s 失败：%s" % (" ".join(err.cmd[3:]), said.strip()[-500:]), sys.stderr)
            return 2
        except (OSError, ValueError) as err:
            _say(str(err), sys.stderr)
            return 2
    return _run(args)


if __name__ == "__main__":
    sys.exit(main())
