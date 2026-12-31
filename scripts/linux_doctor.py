"""Linux checks behind ./omp-pocket doctor. selfhost.doctor() calls doctor() when SYSTEM == "linux"."""

from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator, Mapping, Optional, Sequence

import linux_service
import selfhost
from selfhost import ui

# Same order as IMAGE_CONVERTERS in src/attachments.ts (tests/linux_cli.py compares them).
IMAGE_CONVERTERS = ("/usr/bin/magick", "/usr/local/bin/magick", "/usr/bin/convert", "/usr/local/bin/convert")
UBUNTU = ("22.04", "24.04", "26.04")
HEIC_PLUGIN = ("24.04", "26.04")
PYTHON_MIN = (3, 10)
SOCKET_LIMIT = 108
WSL_IDLE_TIMEOUT = (2, 5, 7)
WSL_KEEP_RUNNING = (3, 0, 1)
OMP_VARIABLES = ("OMP_PROFILE", "PI_CODING_AGENT_DIR", "PI_CONFIG_DIR")
PASSED = ui(
    "本机依赖检查通过。模型登录和回复需在 OMP 里单独确认。",
    "Local dependency checks passed. Verify sign-in and a reply in OMP separately.",
)
TOOLS = (("bun", "--version"), ("omp", "--version"), ("tmux", "-V"), ("cloudflared", "--version"))


def os_release(root: Path = Path("/")) -> dict:
    for name in ("etc/os-release", "usr/lib/os-release"):
        try:
            text = (root / name).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        info = {}
        for line in text.splitlines():
            key, sep, value = line.partition("=")
            if sep and re.fullmatch(r"[A-Z0-9_]+", key):
                info[key] = value.strip().strip("\"'")
        return info
    return {}


def ubuntu_version(info: Mapping[str, str]) -> Optional[str]:
    return info.get("VERSION_ID") if info.get("ID") == "ubuntu" else None


def imagemagick_install(version_id: Optional[str]) -> str:
    if version_id in HEIC_PLUGIN:
        return "sudo apt install imagemagick libheif-plugin-libde265"
    return "sudo apt install imagemagick"


def shell_umask(proc: Path = Path("/proc"), pid: Optional[int] = None) -> Optional[int]:
    """The umask of the shell that ran ./omp-pocket; pocket.py itself switches to 077 before doctor runs."""
    try:
        text = (proc / str(pid or os.getppid()) / "status").read_text(errors="replace")
    except OSError:
        return None
    found = re.search(r"^Umask:\s+([0-7]{3,4})$", text, re.M)
    return int(found.group(1), 8) if found else None


def _call(run, argv):
    try:
        return run(argv, capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.SubprocessError):
        return None


def wsl_version(run=subprocess.run) -> Optional[tuple]:
    for flag in ("--wsl-version", "--version"):
        p = _call(run, ["/usr/bin/wslinfo", flag])
        m = re.search(r"(\d+)\.(\d+)\.(\d+)", p.stdout or "") if p and p.returncode == 0 else None
        if m:
            return tuple(int(x) for x in m.groups())
    return None


def system_cloudflared(run=subprocess.run) -> bool:
    p = _call(run, ["systemctl", "is-active", "--quiet", "cloudflared.service"])
    return p is not None and p.returncode == 0


def image_converter(root: Path = Path("/"), candidates: Sequence[str] = IMAGE_CONVERTERS) -> Optional[str]:
    for candidate in candidates:
        real = os.path.realpath(root / candidate.lstrip("/"))
        try:
            st = os.stat(real)
        except OSError:
            continue
        if stat.S_ISREG(st.st_mode) and os.access(real, os.X_OK):
            return candidate
    return None


def heic_decodes(converter: str, probe: Path, run=subprocess.run) -> bool:
    return converts(converter, "heic", probe.read_bytes, run)


# A 1×1 grey PNG. The doctor says 照片可用 only after the converter it found has turned this into a JPEG.
PNG_PROBE = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b55"
    "0000000a4944415478da6368000000820081da45083b0000000049454e44ae426082"
)


def png_converts(converter: str, run=subprocess.run) -> bool:
    return converts(converter, "png", lambda: PNG_PROBE, run)


def converts(converter: str, coder: str, read: Callable[[], bytes], run=subprocess.run) -> bool:
    """Whether the converter turns the bytes `read` returns, decoded as `coder`, into a JPEG (exit 0, output FF D8)."""
    try:
        with tempfile.TemporaryDirectory(prefix="opk-" + coder + "-") as tmp:
            photo, preview = Path(tmp, "photo"), Path(tmp, "preview.jpg")
            photo.write_bytes(read())
            p = run(
                [converter, coder + ":" + str(photo) + "[0]", "JPEG:" + str(preview)],
                env={"PATH": "/usr/bin:/bin", "TMPDIR": tmp, "LC_ALL": "C"},
                cwd=tmp,
                capture_output=True,
                timeout=7.5,
                check=False,
            )
            with open(preview, "rb") as f:
                return p.returncode == 0 and f.read(2) == b"\xff\xd8"
    except (OSError, subprocess.SubprocessError):
        return False


def dir_state(path: Path, uid: int) -> str:
    st = path.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != uid or os.path.realpath(path) != str(path):
        return "foreign"
    return "loose" if st.st_mode & 0o022 else "ok"


def file_state(path: Path, uid: int) -> str:
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != uid:
        return "foreign"
    return "loose" if st.st_mode & 0o022 else "ok"


def omp_variables(environ: Mapping[str, str]) -> list:
    names = [n for n in OMP_VARIABLES if n in environ]
    names += sorted(n for n in environ if n.endswith("_API_KEY"))
    if "XDG_DATA_HOME" in environ:
        data = environ.get("XDG_DATA_HOME") or ""
        if os.path.isabs(data) and Path(data, "omp").exists():
            names.insert(0, "XDG_DATA_HOME")
    return names


def socket_paths(home: Path) -> tuple:
    config = home / ".config/omp-pocket"
    return config / "control.sock", config / "pocket.sock", home / ".local/share/omp-pocket/mac.tmux.sock"


@dataclass
class Machine:
    home: Path
    app: Path
    root: Path = Path("/")
    environ: Mapping[str, str] = field(default_factory=lambda: dict(os.environ))
    run: Callable[..., subprocess.CompletedProcess] = subprocess.run
    which: Optional[Callable[[str], Optional[str]]] = None
    uid: int = field(default_factory=os.getuid)
    python: tuple = tuple(sys.version_info[:3])
    executable: str = sys.executable
    umask: Optional[int] = field(default_factory=shell_umask)
    ask: Optional[Callable[[], Optional[dict]]] = None

    def find(self, name: str) -> Optional[str]:
        which = self.which or (lambda n: shutil.which(n, path=selfhost.service_path("linux")))
        return selfhost.find(name, self.home / selfhost.PROFILE_DIR, which)

    def path(self, absolute: str) -> Path:
        return self.root / absolute.lstrip("/")

    def booted(self) -> bool:
        return linux_service.booted(self.path(str(linux_service.SYSTEMD_RUN)))

    def wsl(self) -> bool:
        return linux_service.wsl(self.path(str(linux_service.OSRELEASE)))


def check_python(m: Machine) -> Iterator[str]:
    if tuple(m.python[:2]) >= PYTHON_MIN:
        yield "  " + "python3".ljust(12) + ".".join(map(str, m.python)) + "  " + m.executable
    else:
        yield ui(
            "  × 请先安装 Python 3.10 或更新版本：sudo apt install python3",
            "  × Install Python 3.10 or later with sudo apt install python3.",
        )


def check_lsof(m: Machine) -> Iterator[str]:
    def usable(p: str) -> bool:
        return os.path.isfile(m.path(p)) and os.access(m.path(p), os.X_OK)

    try:
        selfhost.require_lsof("linux", usable)
    except ValueError as err:
        yield "  × " + str(err)
        return
    yield "  " + "lsof".ljust(12) + selfhost.lsof_path(usable)


def check_tools(m: Machine, tools: Sequence[tuple] = TOOLS) -> Iterator[str]:
    env = selfhost.service_env("linux", m.environ)
    for name, arg in tools:
        if name=="cloudflared" and selfhost.is_private(m.home):
            name, arg = "caddy", "version"
        if name == "bun" and (note := selfhost.own_bun_note(m.home / selfhost.PROFILE_DIR)):
            yield note
        try:
            binary = m.find(name)
            if not binary:
                raise ValueError(
                    ui("未找到 ", "Missing ")
                    + name
                    + ui("，请按 docs/LINUX.md 安装。", ". Follow docs/LINUX.en.md to install it.")
                )
            p = m.run(
                [binary, arg],
                check=False,
                env=env,
                cwd=m.home,
                timeout=12,
                capture_output=True,
                text=True,
                errors="replace",
            )
            if p.returncode or not p.stdout.strip():
                raise ValueError(ui("无法运行 ", "Cannot run ") + name)
            version = p.stdout.strip().splitlines()[0]
            yield "  " + name.ljust(12) + version[:80] + "  " + binary
            if name == "bun":
                selfhost.require_bun(binary, version)
            if name == "omp":
                with open(binary, "rb") as f:
                    if f.read(2) == b"#!":
                        raise ValueError(
                            ui(
                                "请安装官方独立版 OMP，脚本包装器不适用于隔离测试。",
                                "Install the standalone OMP binary. Script wrappers are incompatible with the isolated test.",
                            )
                        )
                if not selfhost.known_omp_version(version):
                    yield selfhost.omp_version_hint()
            if name == "tmux":
                selfhost.require_tmux(binary)
            if name == "cloudflared":
                h = m.run(
                    [binary, "tunnel", "run", "--help"],
                    check=False,
                    env=env,
                    cwd=m.home,
                    timeout=10,
                    capture_output=True,
                    text=True,
                    errors="replace",
                )
                if h.returncode:
                    raise subprocess.CalledProcessError(h.returncode, h.args)
                if "--token-file" not in h.stdout:
                    raise ValueError(
                        ui(
                            "请按 pkg.cloudflare.com 的源执行 sudo apt-get install cloudflared 更新连接器（需 2025.4.0 或更新）。",
                            "Update cloudflared to 2025.4.0 or later using the pkg.cloudflare.com repository and sudo apt-get install cloudflared.",
                        )
                    )
        except (ValueError, OSError, subprocess.SubprocessError) as err:
            if name == "bun" and isinstance(err, OSError):
                err = ValueError(selfhost.bad_bun(binary))
            yield "  × " + (str(err) if isinstance(err, ValueError) else ui("无法检查 ", "Cannot check ") + name)


def check_packages(m: Machine) -> Iterator[str]:
    try:
        names = list(json.loads((m.app / "package.json").read_text(encoding="utf-8"))["dependencies"])
    except (OSError, ValueError, KeyError, TypeError):
        names = []
    if not names or not all((m.app / "node_modules" / n / "package.json").is_file() for n in names):
        yield ui(
            "  × 请在项目目录执行 bun install --frozen-lockfile --ignore-scripts",
            "  × Run bun install --frozen-lockfile --ignore-scripts in the project folder.",
        )


def check_sockets(m: Machine) -> Iterator[str]:
    if any(len(os.fsencode(p)) >= SOCKET_LIMIT for p in socket_paths(m.home)):
        yield ui(
            "  × 当前用户目录过长，超出本机套接字路径上限（Linux 108 字节）。",
            "  × Your home path exceeds the Linux socket path limit of 108 bytes.",
        )


def check_user(m: Machine) -> Iterator[str]:
    if m.uid == 0:
        yield ui(
            "  提醒  当前是 root。Pocket 要用普通用户运行，setup 会拒绝 root。WSL 默认以 root 登录时，按 docs/LINUX.md「开始前」新建用户并设为默认用户。",
            "  Note  Setup requires a regular user. If WSL starts as root, follow the user setup in docs/LINUX.en.md.",
        )


def check_system(m: Machine) -> Iterator[str]:
    info = os_release(m.root)
    name = info.get("PRETTY_NAME") or ui("未知系统", "unknown system")
    if ubuntu_version(info) in UBUNTU:
        yield ui("  系统        ", "  System      ") + name
    else:
        yield (
            ui(
                "  提醒  只在 Ubuntu 22.04、24.04、26.04 上验证过，当前为 ",
                "  Note  Tests cover Ubuntu 22.04, 24.04 and 26.04. You are running ",
            )
            + name
            + ui("。", ".")
        )


def check_wsl(m: Machine) -> Iterator[str]:
    if not m.wsl():
        return
    found = wsl_version(m.run)
    if found is None:
        yield ui(
            "  提醒  读不到 WSL 版本。请在 PowerShell 执行 wsl --version 核对：2.5.7 起可关空闲关机，3.0.1 起有「Keep WSL running」，更早的先 wsl --update。",
            "  Note  WSL version unavailable. Run wsl --version in PowerShell. Use wsl --update for versions before 2.5.7.",
        )
    else:
        text = ".".join(map(str, found))
        if found < WSL_IDLE_TIMEOUT:
            yield (
                ui("  提醒  WSL ", "  Note  WSL ")
                + text
                + ui(
                    " 关不掉空闲关机。请在 PowerShell 执行 wsl --update。",
                    " cannot disable idle shutdown. Run wsl --update in PowerShell.",
                )
            )
        elif found < WSL_KEEP_RUNNING:
            yield (
                ui("  提醒  WSL ", "  Note  WSL ")
                + text
                + ui(
                    "：请确认 %UserProfile%\\.wslconfig 的 [general] 已写 instanceIdleTimeout=-1，改后执行 wsl --shutdown。",
                    " supports instanceIdleTimeout=-1 under [general] in %UserProfile%\\.wslconfig. Save all WSL work before wsl --shutdown.",
                )
            )
        else:
            yield (
                ui("  提醒  WSL ", "  Note  WSL ")
                + text
                + ui(
                    "：请确认已在「WSL Settings」打开「Keep WSL running」，或在 .wslconfig 的 [general] 写 instanceIdleTimeout=-1。",
                    " supports Keep WSL running in WSL Settings. You can also set instanceIdleTimeout=-1 in [general] in .wslconfig.",
                )
            )
    yield ui(
        "  提醒  Pocket 读不到 WSL 的常开设置。登录时拉起发行版、接电源不睡眠两步见 docs/LINUX.md。",
        "  Note  Pocket cannot read Windows power or startup settings. See docs/LINUX.en.md for keeping WSL available.",
    )


def check_autostart(m: Machine) -> Iterator[str]:
    if not m.booted():
        if m.wsl():
            yield ui(
                "  提醒  systemd 没有运行，不能开机自启。请在 /etc/wsl.conf 写入 [boot] systemd=true，再在 PowerShell 执行 wsl --shutdown。",
                "  Note  systemd is off. Set systemd=true under [boot] in /etc/wsl.conf. Save work in all WSL distributions before running wsl --shutdown in PowerShell.",
            )
        else:
            yield ui(
                "  提醒  systemd 没有运行，不能使用 ./omp-pocket autostart。",
                "  Note  Start with systemd to use ./omp-pocket autostart.",
            )
        return
    if not linux_service.reachable(m.run):
        yield ui(
            "  提醒  连不上 systemd 用户管理器，不能开机自启。请在自己的登录终端里运行，不要经 sudo 或 su 切换用户。",
            "  Note  Cannot contact the systemd user manager. Use your own login shell without sudo or su.",
        )
        return
    if not linux_service.enabled(m.run):
        yield ui(
            "  自启        未开启。需要时执行 ./omp-pocket autostart on",
            "  Autostart   Off. Use ./omp-pocket autostart on to enable it.",
        )
        return
    if not linux_service.unit_matches(m.home, m.executable, m.app):
        yield ui(
            "  提醒  自启单元与当前仓库或版本不一致，请重新执行 ./omp-pocket autostart on",
            "  Note  The service unit points to a different folder or version. Run ./omp-pocket autostart on again.",
        )
    elif linux_service.active(m.run) != "active":
        yield ui(
            "  提醒  已开启自启，但服务没有在运行。执行 ./omp-pocket start；日志用 journalctl --user -u omp-pocket 查看。",
            "  Note  Autostart enabled but service stopped. Run ./omp-pocket start and check journalctl --user -u omp-pocket.",
        )
    else:
        yield ui("  自启        已开启，服务运行中", "  Autostart   Enabled, service running")
    linger = linux_service.linger(m.run)
    if linger == "no":
        yield ui(
            "  提醒  未开启 linger（推荐）：执行 loginctl enable-linger，提示无权限时改用 sudo loginctl enable-linger $USER",
            "  Note  Linger is off. Use loginctl enable-linger for unattended startup. If needed, use sudo loginctl enable-linger $USER.",
        )
    elif linger is None:
        yield ui(
            "  提醒  读不到 linger 状态（推荐开启）：执行 loginctl enable-linger，提示无权限时改用 sudo loginctl enable-linger $USER",
            "  Note  Cannot check linger. Use loginctl enable-linger for unattended startup. If needed, use sudo loginctl enable-linger $USER.",
        )


def check_service_proxy(m: Machine) -> Iterator[str]:
    """Proxies set only in the terminal (~/.bashrc, or injected by WSL into wsl.exe children) never reach a systemd service."""
    names = [n for n in selfhost.PASS_THROUGH if n.endswith(("_PROXY", "_proxy")) and m.environ.get(n)]
    if not names or not m.booted() or not linux_service.reachable(m.run):
        return
    p = _call(m.run, ["systemctl", "--user", "show-environment"])
    if p is None or p.returncode:
        return
    have = {line.partition("=")[0] for line in p.stdout.splitlines() if "=" in line}
    missing = [n for n in names if n not in have]
    if missing:
        yield (
            ui("  提醒  终端里设置了 ", "  Note  Your shell sets ")
            + ui("、", ", ").join(missing)
            + ui(
                "，开机自启的服务读不到。需要代理时写进 ~/.config/environment.d/ 下的 .conf 文件，执行 systemctl --user daemon-reload，再重启服务。",
                ". The user service cannot see these settings. If needed, add a .conf file in ~/.config/environment.d/, run systemctl --user daemon-reload and restart the service.",
            )
        )


def check_connector_service(m: Machine) -> Iterator[str]:
    if m.booted() and system_cloudflared(m.run):
        yield ui(
            "  提醒  系统级 cloudflared.service 正在运行，它不受 Pocket 管理。请先确认用途。仅为本次重复安装且没有其他用途时才考虑 sudo cloudflared service uninstall",
            "  Note  A system cloudflared.service is already running outside Pocket. Check which tunnel it serves before changing it.",
        )


def check_photos(m: Machine) -> Iterator[str]:
    version = ubuntu_version(os_release(m.root))
    converter = image_converter(m.root)
    probe = m.app / "scripts/probe.heic"
    if not converter:
        yield ui(
            "  提醒  未安装 ImageMagick，手机发来的照片不能交给模型。安装：",
            "  Note  Photos require ImageMagick. Install it with ",
        ) + imagemagick_install(version)
    elif not probe.is_file():
        yield ui(
            "  提醒  缺少 scripts/probe.heic，没有检查 HEIC。请重新解压发布包。",
            "  Note  Cannot test HEIC without scripts/probe.heic. Extract the source package again.",
        )
    elif heic_decodes(converter, probe, m.run):
        yield ui("  照片        ", "  Photos      ") + converter + ui("，可以解 HEIC", " can decode HEIC")
    elif not png_converts(converter, m.run):
        yield (
            ui("  提醒  ", "  Note  ")
            + converter
            + ui(
                " 转不了图片，手机发来的照片不能交给模型。请修好或移走这个文件；需要时安装：",
                " cannot convert photos. Check the installation or reinstall with ",
            )
            + imagemagick_install(version)
        )
    elif version in HEIC_PLUGIN:
        yield ui(
            "  提醒  照片可用，但解不了 iPhone 的 HEIC。安装：sudo apt install libheif-plugin-libde265",
            "  Note  Photos work except iPhone HEIC files. Run sudo apt install libheif-plugin-libde265.",
        )
    else:
        yield ui(
            "  提醒  照片可用，但这台电脑解不了 HEIC，手机发 HEIC 时会提示改用 JPEG 或 PNG。",
            "  Note  This computer cannot decode HEIC. Send JPEG or PNG photos instead.",
        )


def check_qrencode(m: Machine) -> Iterator[str]:
    if not m.find("qrencode"):
        yield ui(
            "  提醒  未安装 qrencode，./omp-pocket address 不显示二维码。安装：sudo apt install qrencode",
            "  Note  To show a QR code with ./omp-pocket address, run sudo apt install qrencode.",
        )


def check_sessions(m: Machine) -> Iterator[str]:
    agent = m.home / ".omp/agent"
    sessions = agent / "sessions"
    if not os.path.lexists(agent):
        return
    state = dir_state(agent, m.uid)
    if state == "foreign":
        yield ui(
            "  提醒  ~/.omp/agent 不属于当前用户或经过链接，手机打不开原生会话。",
            "  Note  ~/.omp/agent is linked or has a different owner. Native sessions are unavailable on your phone.",
        )
        return
    if state == "loose":
        yield ui(
            "  提醒  ~/.omp/agent 组或他人可写，手机打不开原生会话。请执行 chmod go-w ~/.omp/agent",
            "  Note  The agent folder is writable by other users. Check ownership and run chmod go-w ~/.omp/agent to enable native sessions.",
        )
    if not os.path.lexists(sessions):
        return
    states = [dir_state(sessions, m.uid)]
    if states[0] != "foreign":
        for bucket in os.scandir(sessions):
            if bucket.name.startswith(".") or not (bucket.is_symlink() or bucket.is_dir(follow_symlinks=False)):
                continue
            states.append(dir_state(Path(bucket.path), m.uid))
            if states[-1] == "foreign":
                continue
            for entry in os.scandir(bucket.path):
                if entry.name.startswith(".") or not entry.name.endswith(".jsonl"):
                    continue
                if entry.is_symlink() or not entry.is_file(follow_symlinks=False):
                    continue
                states.append(file_state(Path(entry.path), m.uid))
    loose, foreign = states.count("loose"), states.count("foreign")
    if loose:
        line = (
            ui("  提醒  ~/.omp/agent/sessions 下有 ", "  Note  In ~/.omp/agent/sessions, ")
            + str(loose)
            + ui(
                " 个目录或文件组或他人可写，手机上可能看不到其中的会话，或无法新建会话。",
                " entries allow group or public writes. Some sessions may be missing or unavailable on your phone. ",
            )
            + ui(
                "请执行 chmod -R go-w ~/.omp/agent/sessions",
                "Check the permissions before using chmod -R go-w ~/.omp/agent/sessions",
            )
        )
        if m.umask is not None and m.umask & 0o022 != 0o022:
            line += ui(
                "，并在 ~/.profile 里加一行 umask 022，以后新建的会话不会再这样。",
                ". Add umask 022 to ~/.profile to avoid this for future sessions.",
            )
        yield line
    if foreign:
        yield (
            ui("  提醒  ~/.omp/agent/sessions 下有 ", "  Note  In ~/.omp/agent/sessions, ")
            + str(foreign)
            + ui(
                " 个目录或文件不属于当前用户或经过链接，手机打不开其中的会话。",
                " entries are linked or owned by another user. Those sessions are unavailable on your phone.",
            )
        )


def search_enabled(home: Path) -> bool:
    """Check only this installation's opt-in marker, without opening it or another profile."""
    try:
        (home / selfhost.PROFILE_DIR / selfhost.SEARCH_MARKER).lstat()
        return True
    except OSError:
        return False


def check_mcp(m: Machine) -> Iterator[str]:
    """src/knowledge.ts enables the optional provider only when trustedFile() accepts mcp.json: a regular file of this user that
    is its own realpath, with one link and no group or other write. Otherwise it is simply not registered and the phone
    shows no entry for it. Check permissions only after a local opt-in."""
    if not search_enabled(m.home):
        return
    path = m.home / ".omp/agent/mcp.json"  # the service's HOME, no PI_CODING_AGENT_DIR (it is not passed through)
    try:
        st = path.lstat()
    except (FileNotFoundError, NotADirectoryError):
        return
    if (
        not stat.S_ISREG(st.st_mode)
        or st.st_uid != m.uid
        or os.path.realpath(path) != str(path)
        or st.st_nlink != 1
    ):
        yield (
            ui(
                "  提醒  ~/.omp/agent/mcp.json 不是当前用户独有的普通文件（属主不同、经过链接或有硬链接），这台电脑上已启用的私人检索不会出现在手机上。",
                "  Note  ~/.omp/agent/mcp.json is linked or owned by another user. The optional search provider is unavailable on your phone.",
            )
        )
    elif st.st_mode & 0o022:
        yield (
            ui(
                "  提醒  ~/.omp/agent/mcp.json 组或他人可写，这台电脑上已启用的私人检索不会出现在手机上。请执行 chmod go-w ~/.omp/agent/mcp.json",
                "  Note  Other users can write to ~/.omp/agent/mcp.json. To use the optional search provider, run chmod go-w ~/.omp/agent/mcp.json.",
            )
        )


def check_codex(m: Machine) -> Iterator[str]:
    yield selfhost.codex_line(m.ask, m.home / selfhost.PROFILE_DIR)


def check_windows_drive(m: Machine) -> Iterator[str]:
    if any(re.match(r"/mnt/[A-Za-z](/|$)", str(p)) for p in (m.app, m.home)):
        yield ui(
            "  提醒  仓库或主目录在 Windows 盘（/mnt/盘符）上，过不了 Pocket 的权限检查。请放到 Linux 文件系统，例如 ~/omp-pocket。",
            "  Note  Keep Pocket and your home on the Linux filesystem, for example ~/omp-pocket. Windows drives under /mnt/ can fail permission checks.",
        )


def check_windows_projects(m: Machine) -> Iterator[str]:
    """Session buckets of projects on a Windows drive whose root is group- or world-writable (DrvFs without metadata)."""
    try:
        entries = list(os.scandir(m.home / ".omp/agent/sessions"))
    except (FileNotFoundError, NotADirectoryError):
        return
    count = 0
    for entry in entries:
        # OMP names the bucket of a path outside HOME after the path: /mnt/c/x -> --mnt-c-x--.
        drive = re.match(r"--mnt-([a-z])-", entry.name)
        if not drive or not entry.is_dir(follow_symlinks=False):
            continue
        try:
            mode = m.path("/mnt/" + drive.group(1)).stat().st_mode
        except OSError:
            continue
        if mode & 0o022:
            count += 1
    if count:
        yield (
            ui("  提醒  有 ", "  Note  ")
            + str(count)
            + ui(
                " 组会话的项目在 Windows 盘（/mnt/盘符）上，手机上不能在这些目录里新建会话。要在手机上用，请把项目放到 Linux 文件系统，例如 ~/work。",
                " session groups use folders on a Windows drive under /mnt/. Move their projects into Linux, for example ~/work, to create sessions on your phone.",
            )
        )


def check_variables(m: Machine) -> Iterator[str]:
    names = omp_variables(m.environ)
    if names:
        yield (
            ui("  提醒  终端里设置了 ", "  Note  Your shell sets ")
            + ui("、", ", ").join(names)
            + ui(
                "。Pocket 启动的 OMP 看不到这里的会话和登录，请改用 omp 自己的登录和默认目录。",
                ". Pocket uses the default OMP directory and login. Check them if your sessions or account are missing.",
            )
        )


REQUIRED = (check_python, check_lsof, check_tools, check_packages, check_sockets)
HINTS = (
    check_user,
    check_system,
    check_wsl,
    check_autostart,
    check_service_proxy,
    check_connector_service,
    check_photos,
    check_qrencode,
    check_sessions,
    check_mcp,
    check_codex,
    check_windows_drive,
    check_windows_projects,
    check_variables,
)


def reason(err: Exception) -> str:
    if isinstance(err, subprocess.TimeoutExpired):
        return ui("超时", "timed out")
    return getattr(err, "strerror", None) or type(err).__name__


def summary(m: Optional[Machine] = None) -> int:
    """A local, allowlisted prerequisite summary. Never echo a probe's text."""
    m = m or Machine(home=selfhost.HOME, app=selfhost.APP)
    try:
        version = json.loads((m.app / "package.json").read_text(encoding="utf-8")).get("version")
    except (OSError, ValueError, AttributeError):
        version = None
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", version):
        version = "?"
    try:
        ubuntu = ubuntu_version(os_release(m.root))
    except OSError:
        ubuntu = None
    system = "Ubuntu " + ubuntu if ubuntu in UBUNTU else "Linux"
    arch = os.uname().machine
    if arch not in ("x86_64", "aarch64", "arm64"):
        arch = "?"
    if m.wsl():
        system = "WSL · " + system
    ok, blocked, review = [], [], []

    def inspect(label: str, check: Callable, required: bool):
        # The normal doctor may include paths and tool output. Reduce each
        # check to a status and print only fixed labels that we supply here.
        try:
            messages = list(check(m))
            failed = any(line.startswith("  ×") for line in messages)
            warning = any(line.startswith(("  Note ", "  提醒")) for line in messages)
        except (OSError, ValueError, subprocess.SubprocessError):
            failed, warning = required, not required
        if failed and required:
            blocked.append(label)
        elif failed or warning:
            review.append(label)
        else:
            ok.append(label)

    inspect("Python", check_python, True)
    inspect("lsof", check_lsof, True)
    for tool in TOOLS:
        label="caddy" if tool[0]=="cloudflared" and selfhost.is_private(m.home) else tool[0]
        inspect(label, lambda machine: check_tools(machine, (tool,)), True)
    inspect(ui("项目依赖", "dependencies"), check_packages, True)
    inspect(ui("套接字路径", "socket length"), check_sockets, True)
    inspect("ImageMagick/HEIC", check_photos, False)
    inspect("qrencode", check_qrencode, False)
    if m.uid == 0:
        review.append(ui("普通用户", "regular user"))
    if ubuntu not in UBUNTU:
        review.append(ui("系统版本", "distribution"))
    if not m.booted():
        review.append("systemd")
    if next(check_windows_drive(m), None):
        review.append(ui("Linux 目录", "Linux folder"))

    print(f"OMP Pocket {version} · {system} · {arch}")
    for title, items in (
        (ui("需处理", "Blocked"), blocked),
        (ui("请核对", "Review"), review),
        (ui("通过", "Passed"), ok),
    ):
        if items:
            print(title + "  " + " · ".join(items))
    print(ui("仅检查本机依赖。登录、配对和常开状态未测。",
             "Local checks only. Sign-in, pairing and uptime were not tested."))
    return 1 if blocked else 0


def doctor(m: Optional[Machine] = None, ask: Optional[Callable] = None) -> int:
    m = m or Machine(home=selfhost.HOME, app=selfhost.APP, ask=ask)
    ok = True
    for check in REQUIRED + HINTS:
        # Each line is printed as the check yields it: a check that fails part-way keeps the lines it already had.
        try:
            for line in check(m):
                print(line, flush=True)
                ok = ok and not line.startswith("  ×")
        except (OSError, subprocess.SubprocessError) as err:
            mark = "  × " if check in REQUIRED else ui("  提醒  ", "  Note  ")
            line = mark + ui("有一项检查没能完成：", "A check could not finish. Reason — ") + reason(err)
            print(line, flush=True)
            ok = ok and not line.startswith("  ×")
    if ok:
        print(PASSED)
    return 0 if ok else 1
