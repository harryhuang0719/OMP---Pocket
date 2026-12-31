"""Operator-side onboarding for a single computer. Never served by the web app."""

import contextlib
import fcntl
import getpass
import http.client
import json
import os
import re
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import warnings
from pathlib import Path
from urllib.parse import urlsplit

def interface_language(env):
    # Installation prompts use the operator's locale, independently of the phone.
    override = env.get("OMP_POCKET_LANG", "").strip().lower()
    if override in ("zh", "en"):
        return override
    lang = next((env[k] for k in ("LC_ALL", "LC_MESSAGES", "LANG") if env.get(k)), "zh")
    return "zh" if re.match(r"^(zh|cmn|yue)(?:[-_.]|$)", lang, re.I) else "en"


LANGUAGE = interface_language(os.environ)


def ui(zh, en):
    return en if LANGUAGE == "en" else zh


HOME = Path.home()
APP = Path(__file__).resolve().parent.parent
PROFILE_DIR = ".config/omp-pocket"
SEARCH_MARKER = "private-search.enabled"
ROOT = HOME / PROFILE_DIR
SETTINGS = ROOT / "settings.json"
TOKEN = ROOT / "tunnel.token"
INGRESS = ROOT / "pocket.sock"
CONTROL = ROOT / "control.sock"
# Same names as passThroughNames("linux") in src/platform.ts (tests/linux_cli.py compares them).
PASS_THROUGH = (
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
)


def replaced():
    """An update or a rollback renames this folder under the terminal that stands in it. The new program is where it was."""
    was = re.fullmatch(r"\.(.+)\.previous-[0-9a-f]{12}", APP.name)
    new = APP.with_name(was[1]) if was else None
    return new if new and (new / "omp-pocket").is_file() else None


def enter(app):
    """The command that takes a terminal into this folder."""
    if app.parent == HOME and re.fullmatch(r"[\w.-]+", app.name):
        return "cd ~/" + app.name
    return "cd " + shlex.quote(str(app))


def system_name(platform=None):
    name = sys.platform if platform is None else platform
    return "darwin" if name == "darwin" else "linux" if name.startswith("linux") else "other"


SYSTEM = system_name()

def host_label(system=None, kernel=None):
    os_name = SYSTEM if system is None else system
    if os_name == "darwin":
        return "Mac"
    release = os.uname().release if kernel is None else kernel
    return "WSL2" if os_name == "linux" and re.search(r"microsoft|wsl", release, re.I) else "Linux"


def host_ui(zh, en):
    # Call only with fixed product labels. Never translate host data or paths.
    value = ui(zh, en)
    label = host_label()
    if label == "Mac":
        return value
    return re.sub(r"\bMac\b", label, value.replace("your Mac", "your " + label + " host"))



def service_path(system=None):
    if (system or SYSTEM) == "darwin":
        return f"{HOME}/.local/bin:{HOME}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    return f"{HOME}/.local/bin:{HOME}/.bun/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"


def service_env(system=None, environ=None):
    """The whole environment the service runs in. Linux adds the PASS_THROUGH names set non-empty in environ."""
    system = system or SYSTEM
    if system == "darwin":
        return {"HOME": str(HOME), "USER": HOME.name, "PATH": service_path(system), "LANG": "en_US.UTF-8"}
    source = os.environ if environ is None else environ
    env = {"HOME": str(HOME), "USER": HOME.name, "PATH": service_path(system), "LANG": "C.UTF-8"}
    env.update((name, source[name]) for name in PASS_THROUGH if source.get(name))
    return env


PATH = service_path()
ENV = service_env()
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
MISSING = ui("请先按 README 在项目目录运行 ./omp-pocket setup。", "Run ./omp-pocket setup from the project folder first. See the README.")
# spawn() and supervised_start(): control.sock did not answer within 12 s.
STILL_STARTING = ui("服务仍在启动。请稍后运行 ./omp-pocket check 核对。", "Service starting. Run ./omp-pocket check in a moment.")
EXIT_CONFIG = 2
EXIT_RUNNING = 3
EXIT_TEMPFAIL = 75
TMUX_MIN = (3, 2)
TMUX_TOO_OLD = ui("需要 tmux 3.2 或更新版本（Ubuntu 22.04 起自带）。", "Install tmux 3.2 or newer (included with Ubuntu 22.04 and later).")
# The oldest Bun without a published advisory. 1.5.0 lists more fixes without numbers. Checked before each release (docs/QA.md).
BUN_MIN = (1, 4, 5)


class Busy(ValueError):
    """operator.lock is held by another start, stop or setup."""


class Starting(ValueError):
    """The service has started and does not answer yet."""


class Running(ValueError):
    """An endpoint of this profile already answers."""


def private(path, kind=stat.S_ISREG):
    s = path.lstat()
    if (
        not kind(s.st_mode)
        or s.st_uid != os.getuid()
        or s.st_mode & 0o077
        or path.resolve() != path
        or (kind == stat.S_ISREG and s.st_nlink != 1)
    ):
        raise ValueError(ui("请检查文件归属和权限（目录 700，文件 600，不能用链接） ", "Check ownership and permissions (folders 700, files 600, no links) ") + path.name)


def replace(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        try:
            f.write(content)
            f.close()
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)


def is_private(home=None):
    """A different home must never inherit this operator's mode in a check."""
    p = (Path(home) / PROFILE_DIR / "settings.json") if home else SETTINGS
    try:
        private(p)
        return p.stat().st_size <= 16384 and json.loads(p.read_text()).get("network") == "private"
    except (OSError,ValueError,AttributeError,TypeError):
        return False


def validate(data):
    if isinstance(data,dict) and data.get("network") == "private":
        import network
        return network.validate(data)
    site, identity = data["site"], data["identity"]
    host = site["host"]
    parts = host.split(".")
    if (
        len(host) > 253
        or len(parts) < 3
        or not all(map(LABEL.fullmatch, parts))
        or not re.search("[a-z]", parts[-1])
        or parts[-1] in ("example", "invalid", "localhost", "test")
        or ".".join(parts[-2:]) in ("example.com", "example.net", "example.org")
    ):
        raise ValueError(ui("请用自己的完整子域名，不要填示例、路径或端口。", "Use your own full subdomain without a path or port. Example domains won’t work."))
    if not LABEL.fullmatch(site["team"]):
        raise ValueError(ui("团队名只填 .cloudflareaccess.com 前面的一段。", "Enter only the team name before .cloudflareaccess.com."))
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", identity["email"]):
        raise ValueError(ui("请填写 Access 放行的一个完整邮箱。", "Enter one complete email address allowed by Access."))
    if not re.fullmatch("[0-9a-f]{64}", identity["aud"]):
        raise ValueError(ui("请使用 Access 应用的 64 位 AUD，不是 Tunnel ID。", "Use the 64-character Access application AUD. The tunnel ID is different."))
    port = data.get("relayPort", 17864)
    if type(data["discoverMac"]) is not bool or type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError(host_ui("请检查 Mac 会话设置和本机端口。", "Check the Mac session setting and local port."))
    return data


def other_installation():
    """Protect the shared per-user data directory, without opening other profiles."""
    config = ROOT.parent
    if config.is_dir():
        # Older private installations used a namespaced configuration root.
        # Detect just the directory. Never load another installation's settings.
        for scope in config.iterdir():
            if scope == ROOT or scope.is_symlink() or not scope.is_dir():
                continue
            if os.path.lexists(scope / "omp-pocket"):
                return True
    data = HOME / ".local/share/omp-pocket"
    if not SETTINGS.exists() and data.is_dir():
        return any(os.path.lexists(data / n) for n in ("sessions.json", "projects-v1.json", "library-v1.json"))
    return False


def read():
    if not SETTINGS.exists():
        raise ValueError(MISSING)
    private(ROOT, stat.S_ISDIR)
    private(SETTINGS)
    try:
        return validate(json.loads(SETTINGS.read_text()))
    except (KeyError, AttributeError, TypeError, json.JSONDecodeError):
        raise ValueError(ui("settings.json 格式有误。请先从自己的备份还原。", "Invalid settings.json. Restore your backup first.")) from None


def address(data):
    return "https://" + data["site"]["host"] + "/"


def route(data):
    if data.get("network")=="private":
        import network
        return network.steps(data)
    print(ui("手机入口  ", "Phone URL    ") + address(data))
    print(ui("隧道类型  UNIX", "Tunnel type  UNIX"))
    print(ui("URL 路径  ", "URL path     ") + str(INGRESS))
    print(ui("完整形式  unix:", "Full URL     unix:") + str(INGRESS))


def own_bun(root=None):
    """<config folder>/bin/bun, for a computer whose other Bun has to stay as it is. Returns the path and what is
    wrong with it: "mode", "file" or None. The service runs this file, so nobody else may be able to change it."""
    path = (root or ROOT) / "bin/bun"
    if not os.path.lexists(path):
        return None, None
    try:
        s = path.stat()
    except OSError:
        return path, "file"
    if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid():
        return path, "file"
    return path, None if not s.st_mode & 0o022 and os.access(path, os.X_OK) else "mode"


def own_bun_note(root=None):
    """For both doctors: a copy that is there and not used."""
    path, fault = own_bun(root)
    if not fault:
        return None
    name = short(path)
    if fault == "mode":
        return ui(f"  提醒  没有使用 {name}，它的权限不对。请执行 chmod 700 {name}", f"  Note  {name} is not used because of its permissions. Run chmod 700 {name}.")
    return ui(
        f"  提醒  没有使用 {name}，它不是当前用户的文件，或链接已失效。请删掉它，需要时重新放一份。",
        f"  Note  {name} is not used. It is not a file of this user, or its link is broken. Remove it, then add your own copy if you need one.",
    )


def find(name, root=None, which=None):
    """The file of a program, or None. The service, the doctors, the wizard and the updater all ask here, so they agree on Bun."""
    if name == "bun":
        path, fault = own_bun(root)
        if path and not fault:
            return str(path)
    return which(name) if which else shutil.which(name, path=PATH)


def tool(name, system=None):
    binary = find(name)
    if not binary:
        guide = "docs/LINUX.md" if (system or SYSTEM) == "linux" else "README"
        raise ValueError(ui("未找到 " + name + "，请按 " + guide + " 安装。", f"Missing {name}. See {guide} for installation."))
    return binary


# Keep the onboarding guide and doctor aligned with the standalone OMP versions
# checked in a clean home. Other versions receive a warning, not a hard block.
TESTED_OMP = ("19.6.1", "19.7.0", "19.8.6", "19.8.15", "19.8.16", "19.9.1")


def omp_version_hint():
    return ui("  提醒  本机测试覆盖 OMP ", "  Note  Local tests cover OMP ") + ui("、", ", ").join(TESTED_OMP) + ui("。其他版本请先在项目目录运行 bun run omp:check。", ". For other versions, run bun run omp:check from the project folder first.")


def known_omp_version(value):
    label = value.strip().partition(" ")[0].removeprefix("omp/")
    return label in TESTED_OMP


def bun_version(text):
    found = re.match(r"(\d+)\.(\d+)\.(\d+)", text)
    return tuple(map(int, found.groups())) if found else None


def short(path):
    return str(path).replace(str(HOME), "~", 1)


def bun_upgrade(binary):
    """The command that gets Pocket a newer Bun than this copy."""
    own, fault = own_bun()
    if fault == "mode":
        return "chmod 700 " + short(own)
    keg = Path(os.path.realpath(binary)).parent.parent
    try:
        tap = json.loads((keg / "INSTALL_RECEIPT.json").read_text(encoding="utf-8"))["source"]["tap"]
    except (OSError, ValueError, KeyError, TypeError):
        return short(binary) + " upgrade"
    # Homebrew silently skips a tap it doesn't trust and builds from one only with current Command Line Tools.
    return "brew upgrade bun" if tap in (None, "homebrew/core") else "brew uninstall bun && brew install bun"


def bad_bun(binary):
    """Built for another processor, damaged, or a saved web page."""
    name = short(binary)
    return ui(f"{name} 运行不了。请删掉它，再放一份适合这台电脑的。", f"{name} can't run. Delete it, then add the right build.")


def read_bun(binary):
    try:
        p = subprocess.run([binary, "--version"], env=ENV, cwd=HOME, capture_output=True, text=True, timeout=12, check=False)
    except OSError:
        raise ValueError(bad_bun(binary)) from None
    return p.stdout.strip().partition("\n")[0]


def require_bun(binary, found=None):
    # pocket.py prints at most 200 characters of an error.
    found = read_bun(binary) if found is None else found
    version = bun_version(found)
    if version is None or version < BUN_MIN:
        need, now = ".".join(map(str, BUN_MIN)), found[:12] if version else "?"
        raise ValueError(ui(f"需要 Bun {need} 或更新，现为 {now}。请运行 ", f"Bun {need}+ needed, found {now}. Run ") + bun_upgrade(binary))


def bun_note(running):
    """For status and check: a service keeps the Bun it started with until it restarts."""
    try:
        binary = tool("bun")
        found = read_bun(binary)
        require_bun(binary, found)
    except (OSError, subprocess.SubprocessError):
        return None
    except ValueError as e:
        return ui("  提醒  ", "  Note  ") + str(e)
    if isinstance(running, str) and bun_version(running) and running != found:
        return ui(f"  提醒  服务仍在用 Bun {running} 运行，本机已装 {found}。请重启 Pocket 服务。", f"  Note  The service still runs Bun {running}; {found} is installed. Restart the Pocket service.")


# Same order as LSOF_CANDIDATES in src/desktop.ts (tests/linux_cli.py compares them).
LSOF_CANDIDATES = ("/usr/sbin/lsof", "/usr/bin/lsof")
LSOF_MISSING = ui("未找到 lsof，请先执行 sudo apt install lsof。", "Install lsof with sudo apt install lsof.")


def lsof_path(exists=None):
    usable = exists or (lambda p: os.path.isfile(p) and os.access(p, os.X_OK))
    return next((p for p in LSOF_CANDIDATES if usable(p)), None)


def require_lsof(system=None, exists=None):
    if (system or SYSTEM) != "darwin" and not lsof_path(exists):
        raise ValueError(LSOF_MISSING)


# Why Codex or OMP cannot be read, and what to do about it. The codes are those of codexReasons in src/codex.ts and of
# MacCatalog.shared() in src/mac-catalog.ts. {x} is what follows the colon. macos/Waiting.swift says the same, shorter
# where a menu has no room for it; tests/linux_cli.py compares all of them.
REASONS = {
    "codex": {
        "off": ("没有打开", "switched off"),
        "marker": ("开关文件不对，请重新执行 ./omp-pocket codex on", "the switch file is not valid, run ./omp-pocket codex on again"),
        "missing": ("找不到 {x}，打开一次 Codex 就有，还没有就更新 Codex", "{x} is missing, open or update Codex"),
        "kind": ("{x} 不是普通文件", "{x} is not a plain file"),
        "link": ("{x} 是链接，Pocket 不跟着链接走", "{x} is a link, and Pocket does not follow links"),
        "owner": ("{x} 是别的用户的", "{x} belongs to another user"),
        "mode": ("{x} 别人也能改，在终端用 chmod go-w 去掉", "others can change {x}, use chmod go-w"),
        "newer": ("Codex 已换用新的记录文件 {x}，要更新 Pocket", "Codex has moved to {x}, Pocket needs an update"),
        "table": ("请更新 Pocket 和 Codex（{x}）", "update Pocket and Codex ({x})"),
        "column": ("请更新 Pocket 和 Codex（{x}）", "update Pocket and Codex ({x})"),
        "side": (
            "{x} 暂时读不了，打开一次 Codex 通常就好，已经开着就关掉再开",
            "{x} cannot be read right now; opening Codex usually helps, and if it is open, close and open it",
        ),
        "failed": ("{x} 打不开，重开 Codex 试试", "{x} cannot be opened, try to reopen Codex"),
        "slow": ("上次读太久没读完，Pocket 十分钟内会自己再试", "it took too long, Pocket tries again within ten minutes"),
    },
    "omp": {
        "lsof": ("没查出哪些窗口连着 Pocket，稍后会自己再试", "its windows were not found, Pocket tries again by itself"),
        "registry": ("OMP 没有回答，稍后会自己再试", "OMP did not answer, Pocket tries again by itself"),
        "version": ("这个版本还不认识，请更新 Pocket", "this version is not known yet, update Pocket"),
        # The folder of the conversations may be all right and the files in it not. Either way this is true.
        "folder": ("打开的窗口都没有可以读的对话文件，请核对 ~/.omp/agent 的权限", "no access to its conversations, check the permissions in ~/.omp/agent"),
        "failed": ("读窗口时出了错，稍后会自己再试", "reading its windows failed, Pocket tries again by itself"),
    },
}
# The whole codes that are about the folder of Codex itself. The command looks at the folder again and says what is to be
# done about it. "failed" without a file: the look came to none, because the folder may not be read.
CODEX_FOLDER = {
    "missing:folder": ("找不到它的文件夹，重新执行 ./omp-pocket codex on", "its folder is missing, run ./omp-pocket codex on again"),
    "kind:folder": ("它的文件夹变成了一个文件，重新执行 ./omp-pocket codex on", "its folder is now a file, run ./omp-pocket codex on again"),
    "link:folder": ("Codex 的文件夹是链接，重新执行 ./omp-pocket codex on", "its folder is a link, run ./omp-pocket codex on again"),
    "owner:folder": ("它的文件夹是别的用户的，重新执行 ./omp-pocket codex on", "its folder is not yours, run ./omp-pocket codex on again"),
    "failed": ("它的文件夹打不开，重新执行 ./omp-pocket codex on", "its folder will not open, run ./omp-pocket codex on again"),
}


def reason_words(source, reason):
    """A code that is not known here is shown as it is. That still says more than nothing."""
    code, _, what = reason.partition(":")
    words = (CODEX_FOLDER.get(reason) if source == "codex" else None) or REASONS.get(source, {}).get(code)
    if not words:
        return reason
    text = ui(*words)
    name = {"folder": ui("Codex 的文件夹", "the Codex folder"), "": ui("Codex 的记录", "a record of Codex")}.get(what)
    if name and LANGUAGE != "en":
        text = text.replace("{x} ", "{x}")  # Chinese words stand together. The space is for the name of a file.
    return text.replace("{x}", name or what)


CODEX_MARKER = "codex.json"


def codex_marker(root=None):
    """Whether ./omp-pocket codex on left its file here, and the folder in it. None for the folder: the service would
    not take the file either. The same rules as marked() in src/codex.ts."""
    path = (root or ROOT) / CODEX_MARKER
    if not os.path.lexists(path):
        return False, None
    try:
        file = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            s = os.fstat(file)
            if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_uid != os.getuid() or s.st_mode & 0o022 or s.st_size > 4096:
                return True, None
            data = json.loads(os.read(file, 4096).decode())
        finally:
            os.close(file)
        home = data.pop("home")
        if not data and os.path.isabs(home) and ".." not in home.split("/") and not re.search(r"[\x00-\x1f\x7f]", home):
            return True, home
    except (OSError, ValueError, LookupError, TypeError, AttributeError, RecursionError):
        pass
    return True, None


def codex_line(ask=None, root=None):
    """For both doctors. `ask` tells what the running service says, see codex_state() in pocket.py."""
    line = "  " + "Codex".ljust(12)
    on, home = codex_marker(root)
    if not on:
        return line + ui("没有打开。需要时执行 ./omp-pocket codex on", "Off. Run ./omp-pocket codex on if you want it")
    line += ui("已打开", "On")
    try:
        said = {"reason": "marker"} if not home else ask() if ask else None
    except (OSError, ValueError, http.client.HTTPException):
        return line + ui("，服务没有回答", ", but the service did not answer")
    if said is None:
        return line + ui("，服务启动后才能看到", ". Shown once the service runs")
    if not said:
        return line + ui("，正在运行的服务还不会读，请重启或更新 Pocket", ", but the running service does not read it yet. Restart or update Pocket")
    if said.get("readable") is True:
        return line + ui("，可以读", ", can be read")
    why = said.get("reason")
    return line + ui("，读不了", ", cannot be read") + (ui("：", ": ") + reason_words("codex", str(why)) if why else "")


def doctor(ask=None):
    if SYSTEM == "linux":
        import linux_doctor

        return linux_doctor.doctor(ask=ask)
    ok = True
    for name, arg in (
        ("bun", "--version"),
        ("omp", "--version"),
        ("tmux", "-V"),
        ("cloudflared", "--version"),
    ):
        if name == "cloudflared" and is_private():
            name, arg = "caddy", "version"
        if name == "bun" and (note := own_bun_note()):
            print(note)
        try:
            binary = tool(name)
            p = subprocess.run(
                [binary, arg], check=False, env=ENV, cwd=HOME, timeout=12, capture_output=True, text=True
            )
            if p.returncode or not p.stdout.strip():
                raise ValueError(ui("无法运行 ", "Cannot run ") + name)
            version = p.stdout.strip().splitlines()[0]
            print("  " + name.ljust(12) + version[:80] + "  " + binary)
            if name == "bun":
                require_bun(binary, version)
            if name == "omp":
                with open(binary, "rb") as f:
                    if f.read(2) == b"#!":
                        raise ValueError(ui("请安装官方独立版 OMP，脚本包装器不适用于隔离测试。", "Install the standalone OMP binary. Script wrappers are incompatible with the isolated test."))
                if not known_omp_version(version):
                    print(omp_version_hint())
            if name == "cloudflared":
                help_text = subprocess.check_output(
                    [binary, "tunnel", "run", "--help"],
                    env=ENV,
                    cwd=HOME,
                    timeout=10,
                    stderr=subprocess.DEVNULL,
                )
                if b"--token-file" not in help_text:
                    raise ValueError(ui("请用 brew upgrade cloudflared 更新连接器。", "Run brew upgrade cloudflared to update the connector."))
        except (ValueError, OSError, subprocess.SubprocessError) as err:
            if name == "bun" and isinstance(err, OSError):
                err = ValueError(bad_bun(binary))
            print("  ×", err if isinstance(err, ValueError) else ui("无法检查 ", "Cannot check ") + name)
            ok = False
    if not all(
        (APP / "node_modules" / name / "package.json").is_file() for name in ("jose", "@oh-my-pi/pi-wire", "web-push", "pdfjs-dist", "fflate", "temml", "mermaid")
    ):
        print(ui("  × 请在项目目录执行 bun install --frozen-lockfile --ignore-scripts", "  × Run bun install --frozen-lockfile --ignore-scripts in the project folder"))
        ok = False
    if len(os.fsencode(CONTROL)) >= 104:
        print(ui("  × 当前用户目录过长，超出 macOS 的本机套接字路径上限。", "  × Home path too long for a macOS local socket."))
        ok = False
    print(codex_line(ask))
    if ok:
        print(ui("本机依赖检查通过。模型登录和回复需在 OMP 里单独确认。", "Local dependency checks passed. Verify sign-in and a reply in OMP separately."))
    return 0 if ok else 1


def login_user_hint():
    if SYSTEM == "linux":
        return ui("请使用普通 Linux 用户，不要加 sudo。", "Run as a regular Linux user without sudo.")
    return ui("请使用当前 Mac 登录用户，不要加 sudo。", "Run as the current Mac user without sudo.")


def take(lock, wait=0):
    """Take the opened operator.lock, after at most `wait` seconds."""
    end = time.monotonic() + wait
    while True:
        try:
            return fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if time.monotonic() >= end:
                raise Busy(ui("另一个启动或配置操作正在进行，请稍后再试。", "Another setup or start operation is running. Try again later.")) from None
        time.sleep(0.1)


@contextlib.contextmanager
def locked(wait=0):
    if other_installation():
        raise ValueError(ui("检测到原有部署，不会覆盖。请先核对原安装和数据备份。", "Existing setup detected. Check your installation and backups first."))
    if os.getuid() == 0:
        raise ValueError(login_user_hint())
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    private(ROOT, stat.S_ISDIR)
    with open(ROOT / "operator.lock", "a") as lock:
        take(lock, wait)
        yield lock


def connected(path):
    if not os.path.lexists(path):
        return False
    private(path, stat.S_ISSOCK)
    with socket.socket(socket.AF_UNIX) as probe:
        probe.settimeout(2)
        try:
            probe.connect(str(path))
            return True
        except (FileNotFoundError, ConnectionRefusedError):
            return False


def setup(prefill=None):
    if is_private():
        raise ValueError(ui("请保留现有内网配置。","Keep the existing private network configuration."))
    if other_installation():
        raise ValueError(ui("检测到原有部署，不会写入新配置。请先核对原安装和数据备份。", "Existing installation found. Check your setup and backups before writing new settings."))
    if os.getuid() == 0:
        raise ValueError(login_user_hint())
    if not sys.stdin.isatty():
        raise ValueError(ui("请直接在终端运行 ./omp-pocket setup，不要用管道传入令牌。", "Run ./omp-pocket setup in Terminal. Never pipe the token."))
    if doctor():
        return 1
    with locked():
        if connected(CONTROL) or connected(INGRESS):
            raise ValueError(ui("请等任务结束，执行 ./omp-pocket stop，再重新配置。", "Wait for tasks to finish, run ./omp-pocket stop, then retry setup."))
        old = read() if SETTINGS.exists() else {}

        def ask(prompt, default=""):
            return input(prompt + (" [" + default + "]" if default else "") + " › ").strip() or default

        site = dict(old.get("site", {}))
        identity = dict(old.get("identity", {}))
        if prefill and not old:
            for k in ("host","team"):
                if prefill.get(k):site[k]=prefill[k]
            for k in ("email","aud"):
                if prefill.get(k):identity[k]=prefill[k]
        host = ask(ui("Pocket 子域名", "Pocket subdomain"), site.get("host", "")).lower().removeprefix("https://").removesuffix("/")
        team = ask(ui("Zero Trust 团队名", "Zero Trust team name"), site.get("team", "")).lower()
        team = team.removeprefix("https://").removesuffix("/").removesuffix(".cloudflareaccess.com")
        email = ask(ui("Access 放行的邮箱", "Allowed Access email"), identity.get("email", "")).lower()
        aud = ask(ui("Access 应用 AUD", "Access application AUD"), identity.get("aud", "")).lower()
        data = validate(
            {
                **old,
                "site": {"host": host, "team": team},
                "identity": {"email": email, "aud": aud},
                "discoverMac": False,
            }
        )
        if (ROOT / "device.json").exists() and any(data[k] != old.get(k) for k in ("identity", "site")):
            raise ValueError(ui("切换站点或身份前，请先用旧配置启动并执行 ./omp-pocket revoke，再停服。", "Before changing site or identity, start the existing setup, run ./omp-pocket revoke, then stop the service."))
        print(ui("手机 /new 会在独立目录自动执行工具（YOLO）。", "On your phone, /new runs tools automatically in a separate folder (YOLO)."))
        print(host_ui("允许列出 Mac 会话后，已绑定设备还能预览历史、按原生权限续聊。", "Listing Mac sessions also lets paired devices preview history and resume with native permissions."))
        choice = ask(
            host_ui("允许列出 Mac 在线和历史会话？输入 y 允许，n 仅接主动分享", "List live and saved Mac sessions? y to allow, n for shared sessions only"),
            "y" if old.get("discoverMac") else "n",
        )
        if choice.lower() not in ("y", "n"):
            raise ValueError(ui("仅接受 y 或 n。未更新配置。", "Enter y or n. Settings unchanged."))
        data["discoverMac"] = choice.lower() == "y"
        keep = TOKEN.exists() and bool(old)
        if keep:
            private(TOKEN)
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            try:
                token = getpass.getpass(
                    ui("Tunnel 令牌（隐藏输入", "Tunnel token (hidden input") + (ui("，回车沿用", ", Return to keep") if keep else "") + ui("）› ", ") › ")
                ).strip()
            except getpass.GetPassWarning:
                raise ValueError(ui("无法关闭终端回显，已取消。", "Could not hide input. Setup canceled.")) from None
        if not (keep and not token) and not re.fullmatch(r"eyJ[A-Za-z0-9+/=_-]{60,4093}", token):
            raise ValueError(ui("请只粘贴以 eyJ 开头的 Tunnel 令牌，勿粘贴整条命令。未更新配置。", "Paste just the tunnel token starting with eyJ. Settings unchanged."))
        route(data)
        print(ui("请先在 Access 为此域名配置仅限上述邮箱的 Allow 策略。", "First restrict this hostname to your email in the Access Allow policy."))
        if ask(ui("已核对并保存？输入 yes 继续", "Checked and ready to save? Type yes to continue")) != "yes":
            print(ui("已取消，未保存配置。", "Canceled. Settings unchanged."))
            return 1
        if token:
            replace(TOKEN, token.encode("ascii"))
        replace(ROOT / "connector.yml", b"no-autoupdate: true\n")
        replace(SETTINGS, json.dumps(data, indent=2).encode())
        print(ui("已保存到本机。下一步执行 ./omp-pocket start，再回 Cloudflare 添加 UNIX 路由。", "Saved locally. Run ./omp-pocket start and add the UNIX route in Cloudflare."))
        return 0


def prepare(data, system=None):
    """The start checks, run under locked(). True when control.sock already answers."""
    local = data.get("network") == "private"
    files=(SETTINGS,ROOT/"gateway.secret",ROOT/"private.caddy") if local else (SETTINGS,TOKEN,ROOT/"connector.yml")
    for path in files:
        private(path)
    if connected(CONTROL):
        return True
    if connected(INGRESS):
        raise Running(ui("已有入口正在运行。请稍后用 ./omp-pocket check 核对。", "Already running. Confirm with ./omp-pocket check."))
    # Only remove this profile's owner-only refused sockets, never a live endpoint.
    for path in (CONTROL, INGRESS):
        if os.path.lexists(path):
            private(path, stat.S_ISSOCK)
            path.unlink()
    for name in ("omp", "caddy" if local else "cloudflared", "tmux"):
        tool(name)
    require_lsof(system)
    require_bun(tool("bun"))
    if (system or SYSTEM) == "linux":
        require_tmux(tool("tmux"))
    port = data.get("relayPort", 17864)
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            raise ValueError(ui(f"回环端口 {port} 已占用。请检查是否已有另一个 Pocket 服务。", f"Local port {port} is in use. Check for another Pocket service.")) from None
    return False


def tmux_version(text):
    found = re.match(r"tmux (?:next-)?(\d+)\.(\d+)", text)
    return (int(found[1]), int(found[2])) if found else None


def require_tmux(binary):
    p = subprocess.run([binary, "-V"], env=ENV, cwd=HOME, capture_output=True, text=True, timeout=5, check=False)
    version = tmux_version(p.stdout.strip())
    if version is None or version < TMUX_MIN:
        raise ValueError(TMUX_TOO_OLD)


def processes(command):
    """PIDs of the user's processes whose command line has this expression."""
    ps = shutil.which("ps", path="/bin:/usr/bin")
    if not ps:
        return []
    done = subprocess.run([ps, "-axww", "-o", "pid=,uid=,command="], capture_output=True, text=True, errors="replace")
    ours = re.compile(r"(?:^|[ /])(?:" + command + r")(?: |$)")
    found = (line.split(None, 2) for line in done.stdout.splitlines())
    return [int(row[0]) for row in found if len(row) == 3 and row[1] == str(os.getuid()) and ours.search(row[2])]


def leftovers(root):
    """PIDs of tunnel and proxy processes of this profile. Only meaningful while no service runs."""
    return processes(
        "cloudflared tunnel --config " + re.escape(str(root / "connector.yml"))
        + "|caddy run --config " + re.escape(str(root / "private.caddy"))
    )


def starting(app):
    """PIDs of the service in this folder and of its guard. They are there seconds before the service answers."""
    return processes(re.escape("--no-env-file " + str(app / "scripts/live.ts")))


def end_leftovers(root):
    """A service that was killed leaves its connector running. A second one would join it with every restart."""
    ended = leftovers(root)
    for sign, tries in ((signal.SIGTERM, 40), (signal.SIGKILL, 10)):
        for pid in set(ended) & set(leftovers(root)):
            try:
                os.kill(pid, sign)
            except ProcessLookupError:
                pass
        for _ in range(tries):
            if not leftovers(root):
                return ended
            time.sleep(0.1)
    return ended


def stop_guard():
    import guard

    return guard.stop_waiting(ROOT)


def restart_note(root):
    """For status: when the service last ended by itself and was started again."""
    import guard

    at = guard.read(root / guard.RECORD).get("last")
    if type(at) is not int:
        return None
    return ui("自动重启  ", "Restarted    ") + time.strftime("%m-%d %H:%M", time.localtime(at)) + ui(
        "   Pocket 当时意外退出", "   Pocket had ended unexpectedly")


def spawn():
    stop_guard()
    end_leftovers(ROOT)
    proc = subprocess.Popen(
        [sys.executable, "-I", str(APP / "scripts/guard.py"), str(ROOT), "operator.lock", "own", "--",
         tool("bun"), "--no-env-file", str(APP / "scripts/live.ts")],
        env=ENV,
        cwd=ROOT,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(120):
        if proc.poll() is not None:
            raise ValueError(ui("服务未启动。请运行 ./omp-pocket doctor 并检查目录权限。", "Service failed to start. Run ./omp-pocket doctor and check folder permissions."))
        if connected(CONTROL):
            break
        time.sleep(0.1)
    else:
        raise ValueError(STILL_STARTING)


def confirm_tunnel(api, data):
    if data.get("network")=="private":
        import network
        return network.ready(api,data)
    route(data)
    for _ in range(60):
        state = api()["connector"]
        if state == "registered":
            print(ui("隧道已连接过 Cloudflare。请在控制台确认 Healthy 并配置路由。", "Tunnel connected to Cloudflare. Check for Healthy and configure the route."))
            return 0
        if state == "stopped":
            raise ValueError(ui("连接器已退出。请检查 Tunnel 令牌和网络，排除后重新运行 start。", "Connector exited. Verify your tunnel token and network, then run start again."))
        time.sleep(0.2)
    print(ui("本机已启动，隧道仍在连接。请在 Cloudflare 检查状态，稍后运行 ./omp-pocket check。", "Local service ready. Tunnel connecting. Check Cloudflare and run ./omp-pocket check in a moment."))
    return 1


def resume_connector(api):
    """A service that already runs: start its connector again if it has stopped. start() and supervised_start()."""
    if api()["connector"] == "stopped":
        api("/connector", confirm=True)


def start(api, data):
    if prepare(data):
        resume_connector(api)
    else:
        spawn()
    return confirm_tunnel(api, data)


def orphan_connector(proc=Path("/proc"), uid=None):
    """Linux: PID of a live cloudflared of this profile left behind by a crashed live.ts."""
    try:
        pid = int((ROOT / "connector.pid").read_bytes()[:32])
    except (OSError, ValueError):
        return None
    entry = proc / str(pid)
    try:
        if pid <= 1 or entry.stat().st_uid != (os.getuid() if uid is None else uid):
            return None
        args = (entry / "cmdline").read_bytes().split(b"\0")
    except OSError:
        return None
    want = [b"--config", os.fsencode(ROOT / "connector.yml")]
    return pid if any(args[i : i + 2] == want for i in range(len(args) - 1)) else None


def exited(entry):
    """A /proc/<pid> entry that is gone or a zombie."""
    try:
        return (entry / "stat").read_bytes().rsplit(b")", 1)[1].split()[0] == b"Z"
    except (OSError, IndexError):
        return True


def stop_orphan(proc=Path("/proc"), kill=os.kill, sleep=time.sleep):
    pid = orphan_connector(proc)
    if pid is None:
        return None
    try:
        kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return None
    for _ in range(30):
        if exited(proc / str(pid)):
            print(ui("已结束上次遗留的连接器进程。", "Stopped the connector left by the previous service."), file=sys.stderr)
            return pid
        sleep(0.1)
    print(ui("上次遗留的连接器进程未在 3 秒内退出，继续启动。", "The previous connector did not exit within three seconds. Continuing startup."), file=sys.stderr)
    return pid


def serve(execve=os.execve, system=None):
    """systemd entry point: the start checks under operator.lock, then become live.ts in place."""
    try:
        data = read()
        with locked():
            if prepare(data, system):
                raise Running(ui("已有实例在运行（可能是手动启动的）。要改由 systemd 管理，先执行 ./omp-pocket stop。", "A service is already running. Run ./omp-pocket stop before switching to systemd."))
            if (system or SYSTEM) == "linux":
                stop_orphan()
            bun = tool("bun")
            os.chdir(ROOT)
            sys.stdout.flush()
            sys.stderr.flush()
            # Same signal state that Popen(restore_signals=True) gives a manual start.
            signal.signal(signal.SIGPIPE, signal.SIG_DFL)
            signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
            # The lock ends with this program. From then on the service is in the list of processes, see starting().
            execve(bun, [bun, "--no-env-file", str(APP / "scripts/live.ts")], {**ENV, "POCKET_SUPERVISED": "1"})
    except Busy as e:
        print(e, file=sys.stderr)
        return EXIT_TEMPFAIL
    except Running as e:
        print(e, file=sys.stderr)
        return EXIT_RUNNING
    except ValueError as e:
        print(e, file=sys.stderr)
        return EXIT_CONFIG
    except (FileNotFoundError, PermissionError, NotADirectoryError, IsADirectoryError) as e:
        print(ui("服务未启动（", "Service failed to start (") + type(e).__name__ + ui("）。请运行 ./omp-pocket doctor 并检查目录权限。", "). Run ./omp-pocket doctor and check folder permissions."), file=sys.stderr)
        return EXIT_CONFIG
    except (OSError, subprocess.SubprocessError) as e:
        print(ui("服务暂未启动（", "Service start delayed (") + type(e).__name__ + ui("），稍后重试。", "). Try again shortly."), file=sys.stderr)
        return EXIT_TEMPFAIL


def supervised_start(api, data, run=None):
    """Linux with the unit enabled: the start checks, then systemd runs serve. Never call systemctl under the lock."""
    import linux_service

    run = run or subprocess.run
    with locked():
        running = prepare(data)
    if running:
        resume_connector(api)
        return confirm_tunnel(api, data)
    linux_service.start_unit(run)
    for n in range(120):
        if connected(CONTROL):
            break
        if n % 10 == 9 and linux_service.active(run) in ("failed", "inactive"):
            raise ValueError(ui("服务未启动。", "Service failed to start. ") + linux_service.JOURNAL)
        time.sleep(0.1)
    else:
        raise ValueError(STILL_STARTING)
    return confirm_tunnel(api, data)


def check(api, data):
    if not connected(CONTROL) or not connected(INGRESS):
        raise ValueError(ui("本机入口未运行。请执行 ./omp-pocket start。", "Local service offline. Run ./omp-pocket start."))
    state = api()
    print(ui("本机服务正常，", "Service ready. ") + (ui("设备已绑定。", "Device paired.") if state["enrolled"] else ui("尚未绑定设备。", "No device paired.")))
    if note := bun_note(state.get("bun")):
        print(note)
    if data.get("network")=="private":
        import network
        return network.check(data)
    if state["connector"] != "registered":
        raise ValueError(ui("隧道尚未注册。请先确认 Cloudflare 的连接状态，再执行 ./omp-pocket start。", "Tunnel not registered. Check Cloudflare first, then run ./omp-pocket start."))
    host = data["site"]["host"]
    web = http.client.HTTPSConnection(host, timeout=10)
    try:
        # Fresh request, no cookies or identity headers. Never follow or print a login redirect.
        web.request("GET", "/", headers={"Accept": "text/html"})
        response = web.getresponse()
        where = urlsplit(response.getheader("Location", ""))
    except (OSError, http.client.HTTPException, ValueError):
        raise ValueError(ui("公网检测失败。请检查 DNS、证书和本机网络。", "Unable to reach the site. Check DNS, TLS and your network.")) from None
    finally:
        web.close()
    team = data["site"]["team"] + ".cloudflareaccess.com"
    if (
        response.status in (301, 302, 303, 307, 308)
        and where.scheme == "https"
        and where.netloc == team
        and where.path.startswith("/cdn-cgi/access/login/")
    ):
        print(ui("已跳到自己的 Access 登录页。请在手机登录，确认可打开 Pocket 并完成配对。", "Access login redirect verified. Sign in on your phone and pair the device."))
        return 0
    raise ValueError(
        ui(f"未确认 Access 登录跳转（HTTP {response.status}）。先检查团队名、域名和策略，暂勿配对。", f"Access redirect unconfirmed (HTTP {response.status}). Check the team, host and policy before pairing.")
    )


def phone_steps():
    print(ui("要收系统通知，在 Safari 打开共享菜单，点「添加到主屏幕」。iPad 可先点「查看更多」。", "For push alerts, tap Share → Add to Home Screen in Safari. On iPad, tap More first."))
    print(ui("开启「作为网页 App 打开」并点「添加」，再从新图标进入。", "Enable Open as Web App, tap Add, then launch the new icon."))
    print(ui("屏幕上会显示设备编号，在电脑的项目目录运行 ./omp-pocket pair 核对。只用网页就点「申请设备编号」。", "The screen shows a device code. Run ./omp-pocket pair in the Pocket project folder to confirm it. To pair a Safari tab instead, tap Request device code."))


def show_qr(url):
    if qr := shutil.which("qrencode", path=PATH):
        print(ui("下方二维码只包含手机网址。", "This QR code contains only the phone URL."), flush=True)
        subprocess.run([qr, "-t", "ANSIUTF8", "-m", "4", url], check=False, env=ENV, timeout=5)
    phone_steps()


def still_busy():
    return ui(
        "没有停止。请先处理任务、审批、待发消息和手机上的草稿，等上传和语音转写结束。有新设备等着绑定时，运行 ./omp-pocket pair 或 ./omp-pocket reject。",
        "Not stopped. Finish tasks, approvals, queued messages and drafts on the phone. Wait for uploads and transcription. "
        "If a device is waiting, run ./omp-pocket pair or ./omp-pocket reject.",
    )


def halt(api):
    """Stop the service. The caller holds operator.lock."""
    if not connected(CONTROL):
        if connected(INGRESS):
            raise ValueError(ui("入口仍在运行，未强行结束进程。", "Endpoint still running. No process was forced to quit."))
        stop_guard()  # It may be about to start the service again.
        end_leftovers(ROOT)
        print(ui("本机服务已停止。", "Local service stopped."))
        return 0
    try:
        api("/shutdown", confirm=True)
    except ValueError as e:
        if str(e) == "busy":
            raise ValueError(still_busy()) from None
        raise
    for _ in range(150):
        if not CONTROL.exists() and not INGRESS.exists():
            print(ui("本机服务已停止。已保存的记录、文件和设备信任保留。", "Local service stopped. History, files and device trust are preserved."))
            return 0
        time.sleep(0.1)
    raise ValueError(ui("正在停止。请稍后运行 ./omp-pocket status 核实。", "Stopping. Check with ./omp-pocket status in a moment."))


def manage(action, api):
    data = read()
    if action == "address":
        route(data)
        show_qr(address(data))
        return 0
    if action == "check":
        return check(api, data)
    if action in ("login", "start") and SYSTEM == "linux":
        import linux_service

        if linux_service.enabled():
            return supervised_start(api, data)
    with locked():
        if action in ("login", "start"):
            return start(api, data)
        if action == "stop":
            return halt(api)
    raise ValueError(ui("未知操作。", "Unknown action."))
