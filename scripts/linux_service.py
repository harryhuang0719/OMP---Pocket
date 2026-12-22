"""Linux autostart as a systemd user unit. The macOS menu-bar login item is not involved."""

import os
import pwd
import re
import subprocess
import sys
from pathlib import Path

import selfhost
from selfhost import ui

UNIT_NAME = "omp-pocket.service"
SYSTEMD_RUN = Path("/run/systemd/system")
OSRELEASE = Path("/proc/sys/kernel/osrelease")
# KillMode=process: stop and restart signal only live.ts, which ends cloudflared, RPC and /lab itself;
# the private tmux and native OMP sessions survive, as on macOS (the ssh.service precedent).
# The cost: systemd logs leftover processes at the next start, and after a bun crash cloudflared is
# left behind until serve ends it. No hardening such as ProtectHome or NoNewPrivileges: native sessions
# would inherit it. TimeoutStopSec=8: WSL waits at most 10 s for a distribution to stop, and live.ts
# shuts down in about 6 s.
UNIT = """[Unit]
Description=OMP Pocket
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
Type=exec
ExecStart={start}
ExecReload=/bin/kill -HUP $MAINPID
Restart=on-failure
RestartSec=10
RestartPreventExitStatus=2 3
KillMode=process
TimeoutStopSec=8
SyslogIdentifier=omp-pocket

[Install]
WantedBy=default.target
"""
PLAIN = re.compile(r"[A-Za-z0-9_./+%$-]+")
JOURNAL = ui(
    "请运行 journalctl --user -u omp-pocket 查看原因。", "Check journalctl --user -u omp-pocket for details."
)
# Design 6.4, word for word: what to do when a manually started service is running.
MANUAL_HINT = ui(
    "执行 ./omp-pocket stop 再 start 后改由 systemd 管理",
    "Run ./omp-pocket stop and then ./omp-pocket start to switch to systemd",
)


def unit_path(home):
    return Path(home) / ".config/systemd/user" / UNIT_NAME


def escape_exec_arg(arg):
    if not arg or any(ord(c) < 32 or ord(c) == 127 for c in arg):
        raise ValueError(
            ui("路径含控制字符，不能写进 systemd 单元。", "Control characters are not allowed in systemd paths.")
        )
    text = arg.replace("%", "%%").replace("$", "$$")
    if PLAIN.fullmatch(text):
        return text
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def unit_text(python, app):
    script = Path(app) / "scripts/pocket.py"
    if not os.path.isabs(python) or not script.is_absolute():
        raise ValueError(
            ui(
                "自启需要 Python 和仓库的绝对路径。",
                "Autostart requires absolute paths to Python and the repository.",
            )
        )
    # The executable word of ExecStart is not an argument: systemd never expands $ in it and refuses it quoted
    # with ' or ". Argument escaping (%% and quotes for spaces) still holds there; $, quotes and \ cannot be written.
    if any(c in python for c in "$\"'\\"):
        raise ValueError(
            ui(
                "Python 路径含 $、引号或反斜杠，不能写进 systemd 单元。",
                "Choose a Python path without dollar signs, quotes or backslashes.",
            )
        )
    start = " ".join((escape_exec_arg(python), "-I", escape_exec_arg(str(script)), "serve"))
    return UNIT.format(start=start)


def unit_matches(home, python, app):
    try:
        return unit_path(home).read_text(encoding="utf-8") == unit_text(python, app)
    except (OSError, ValueError, UnicodeDecodeError):
        return False


def python_path():
    if not sys.executable or not os.path.isabs(sys.executable):
        raise ValueError(
            ui(
                "无法确定当前 Python 的路径，请用 ./omp-pocket 运行。",
                "Cannot find the current Python binary. Run ./omp-pocket instead.",
            )
        )
    return sys.executable


def booted(run_dir=SYSTEMD_RUN):
    return run_dir.is_dir()


def systemctl(run, *args):
    return run(["systemctl", "--user", *args], capture_output=True, text=True, timeout=20, stdin=subprocess.DEVNULL)


def reachable(run=subprocess.run):
    return systemctl(run, "show", "--property=Version").returncode == 0


def enabled(run=subprocess.run):
    if not booted() or not unit_path(selfhost.HOME).is_file():
        return False
    return systemctl(run, "is-enabled", UNIT_NAME).stdout.strip() == "enabled"


def active(run=subprocess.run):
    return systemctl(run, "is-active", UNIT_NAME).stdout.strip()


def user():
    return pwd.getpwuid(os.getuid()).pw_name


def linger(run=subprocess.run):
    r = run(
        ["loginctl", "show-user", user(), "--property=Linger", "--value"],
        capture_output=True,
        text=True,
        timeout=10,
        stdin=subprocess.DEVNULL,
    )
    value = r.stdout.strip()
    return value if r.returncode == 0 and value in ("yes", "no") else None


def enable_linger(run=subprocess.run):
    r = run(
        ["loginctl", "--no-ask-password", "enable-linger", user()],
        capture_output=True,
        text=True,
        timeout=10,
        stdin=subprocess.DEVNULL,
    )
    return r.returncode == 0


def wsl(osrelease=OSRELEASE):
    try:
        return "microsoft" in osrelease.read_text().lower()
    except OSError:
        return False


def distro(environ=os.environ):
    name = environ.get("WSL_DISTRO_NAME", "")
    return name if re.fullmatch(r"[A-Za-z0-9._-]{1,64}", name) else None


def wsl_steps(name):
    target = name or ui("<发行版名>", "<distribution>")
    lines = [
        ui(
            "WSL 常开还要在 Windows 上做三步（Pocket 不改 Windows 设置）：",
            "To keep this WSL distribution available, check three Windows settings. Pocket leaves them unchanged.",
        ),
        ui(
            "1. 关掉空闲关机，二选一：WSL 3.0.1 及以上，在「WSL Settings」里打开「Keep WSL running」；WSL 2.5.7 及以上，在 %UserProfile%\\.wslconfig 的 [general] 节写 instanceIdleTimeout=-1。改完在 PowerShell 执行 wsl --shutdown。更早的 WSL 先运行 wsl --update。",
            "1. Disable idle shutdown. On WSL 3.0.1 or later select Keep WSL running in WSL Settings. On 2.5.7 or later set instanceIdleTimeout=-1 under [general] in %UserProfile%\\.wslconfig. Save all WSL work before running wsl --shutdown in PowerShell. Update older versions with wsl --update.",
        ),
        ui(
            "2. Windows 登录时拉起发行版：在任务计划程序里建一个普通权限的任务，触发器为登录时，并每 10 分钟重复一次；程序填 C:\\Program Files\\WSL\\wslg.exe，参数填 -d ",
            "2. If needed, start the distribution at sign-in. Use a regular Task Scheduler entry for C:\\Program Files\\WSL\\wslg.exe with arguments -d ",
        )
        + target
        + ui(" --exec /bin/true。", " --exec /bin/true."),
        ui(
            "3. 接电源时不睡眠：在 PowerShell 执行 powercfg /change standby-timeout-ac 0 和 powercfg /change hibernate-timeout-ac 0。",
            "3. Review sleep settings while plugged in. Windows sleep also pauses WSL.",
        ),
    ]
    if not name:
        lines.append(
            ui(
                "发行版名可在 PowerShell 运行 wsl -l -v 查看。",
                "Find the distribution name with wsl -l -v in PowerShell.",
            )
        )
    return lines


def unavailable(run=subprocess.run):
    if not booted():
        lines = [
            ui(
                "这台电脑不是由 systemd 启动的（PID 1 不是 systemd），不能设置自启。",
                "Autostart needs systemd as PID 1.",
            )
        ]
        if wsl():
            lines += [
                ui(
                    "WSL 2：用 sudo 编辑 /etc/wsl.conf，写入下面两行，再在 Windows 的 PowerShell 执行 wsl --shutdown，然后重新打开终端（WSL 1 不支持 systemd）：",
                    "On WSL2, add the following lines to /etc/wsl.conf with sudo. Save work in all distributions, run wsl --shutdown in PowerShell and reopen WSL. WSL1 cannot run systemd.",
                ),
                "[boot]",
                "systemd=true",
            ]
        return lines
    if not reachable(run):
        return [
            ui(
                "连不上当前用户的 systemd（systemctl --user）。请在自己的登录终端里运行，不要经 sudo 或 su 切换用户。",
                "Cannot contact systemctl --user. Use a regular login shell without sudo or su.",
            )
        ]
    return None


def start_unit(run=subprocess.run):
    systemctl(run, "reset-failed", UNIT_NAME)
    if systemctl(run, "start", UNIT_NAME).returncode:
        raise ValueError(ui("systemd 未能启动服务。", "systemd could not start the service. ") + JOURNAL)


def _status(run):
    state = "enabled" if enabled(run) else "disabled"
    print(state)
    if not selfhost.connected(selfhost.CONTROL):
        parts = [ui("服务未运行", "Service stopped")]
    elif active(run) == "active":
        parts = [ui("服务运行中，由 systemd 托管", "Running under systemd")]
    elif state == "enabled":
        parts = [ui("服务运行中，是手动启动的；", "Started manually. ") + MANUAL_HINT]
    else:
        parts = [ui("服务运行中，是手动启动的", "Started manually")]
    parts.append(
        {
            "yes": ui("linger 已开启", "Linger enabled"),
            "no": ui(
                "linger 未开启（推荐 sudo loginctl enable-linger $USER）",
                "Linger off (optional, use sudo loginctl enable-linger $USER)",
            ),
        }.get(linger(run), ui("linger 状态未知", "Linger status unknown"))
    )
    if wsl():
        parts.append(
            ui(
                "WSL 常开还需在 Windows 上设置，见 docs/LINUX.md",
                "Check Windows startup and WSL settings in docs/LINUX.en.md",
            )
        )
    print(ui("；", ". ").join(parts) + ui("。", "."))
    return 0


def _on(run):
    python = python_path()
    path = unit_path(selfhost.HOME)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    selfhost.replace(path, unit_text(python, selfhost.APP).encode("utf-8"))
    for args in (("daemon-reload",), ("enable", UNIT_NAME)):
        r = systemctl(run, *args)
        if r.returncode:
            print(
                "systemctl --user " + " ".join(args) + ui(" 未成功：", " failed. ") + (r.stderr or "").strip()[:160]
            )
            return 1
    print("enabled")
    print(
        ui(
            "已登记自启：下次开机或登录时由 systemd 启动。现在就启动请执行 ./omp-pocket start。",
            "Autostart enabled for the next boot or sign-in. To start now, run ./omp-pocket start.",
        )
    )
    if selfhost.connected(selfhost.CONTROL) and active(run) != "active":
        print(
            ui("当前服务是手动启动的。", "The current service was started manually. ") + MANUAL_HINT + ui("。", ".")
        )
    if linger(run) != "yes" and not enable_linger(run):
        print(
            ui(
                "（推荐）要在开机后、没人登录时也运行，请执行 sudo loginctl enable-linger $USER。WSL 上可以不开。",
                "To run without a login, use sudo loginctl enable-linger $USER. This is optional on WSL.",
            )
        )
    if wsl():
        for line in wsl_steps(distro()):
            print(line)
    return 0


def _off(run):
    if unit_path(selfhost.HOME).is_file():
        r = systemctl(run, "disable", UNIT_NAME)
        if r.returncode:
            print(
                "systemctl --user disable "
                + UNIT_NAME
                + ui(" 未成功：", " failed. ")
                + (r.stderr or "").strip()[:160]
            )
            return 1
    print("disabled")
    print(
        ui(
            "已取消自启。正在运行的服务不受影响，需要时执行 ./omp-pocket stop。",
            "Autostart disabled. The current service keeps running. Use ./omp-pocket stop to stop it.",
        )
    )
    return 0


def autostart(action, run=subprocess.run):
    if action == "on":
        selfhost.read()
    reason = unavailable(run)
    if reason and action == "status":
        # Status stays two lines; `autostart on` prints the full instructions.
        print("unavailable")
        print(
            reason[0]
            + (
                ui("执行 ./omp-pocket autostart on 查看设置办法。", "Run ./omp-pocket autostart on for help.")
                if len(reason) > 1
                else ""
            )
        )
        return 0
    if reason:
        print("unavailable")
        for line in reason:
            print(line)
        return 1
    return {"status": _status, "on": _on, "off": _off}[action](run)
