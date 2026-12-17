"""Operator-side onboarding for a single Mac. Never served by the web app."""

import contextlib
import fcntl
import getpass
import http.client
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import warnings
from pathlib import Path
from urllib.parse import urlsplit

HOME = Path.home()
APP = Path(__file__).resolve().parent.parent
ROOT = HOME / ".config/omp-pocket"
SETTINGS = ROOT / "settings.json"
TOKEN = ROOT / "tunnel.token"
INGRESS = ROOT / "pocket.sock"
CONTROL = ROOT / "control.sock"
PATH = f"{HOME}/.local/bin:{HOME}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ENV = {"HOME": str(HOME), "USER": HOME.name, "PATH": PATH, "LANG": "en_US.UTF-8"}
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
MISSING = "请先按 README 在项目目录运行 ./omp-pocket setup。"


def private(path, kind=stat.S_ISREG):
    s = path.lstat()
    if (
        not kind(s.st_mode)
        or s.st_uid != os.getuid()
        or s.st_mode & 0o077
        or path.resolve() != path
        or (kind == stat.S_ISREG and s.st_nlink != 1)
    ):
        raise ValueError("请检查文件归属和权限（目录 700，文件 600，不能用链接） " + path.name)


def replace(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        try:
            f.write(content)
            f.close()
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)


def validate(data):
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
        raise ValueError("请用自己的完整子域名，不要填示例、路径或端口。")
    if not LABEL.fullmatch(site["team"]):
        raise ValueError("团队名只填 .cloudflareaccess.com 前面的一段。")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", identity["email"]):
        raise ValueError("请填写 Access 放行的一个完整邮箱。")
    if not re.fullmatch("[0-9a-f]{64}", identity["aud"]):
        raise ValueError("请使用 Access 应用的 64 位 AUD，不是 Tunnel ID。")
    port = data.get("relayPort", 17864)
    if type(data["discoverMac"]) is not bool or type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError("请检查 Mac 会话设置和本机端口。")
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
        raise ValueError("settings.json 格式有误。请先从自己的备份还原。") from None


def address(data):
    return "https://" + data["site"]["host"] + "/"


def route(data):
    print("手机入口  " + address(data))
    print("隧道类型  UNIX")
    print("URL 路径  " + str(INGRESS))
    print("完整形式  unix:" + str(INGRESS))


def tool(name):
    binary = shutil.which(name, path=PATH)
    if not binary:
        raise ValueError("未找到 " + name + "，请按 README 安装。")
    return binary


# Keep the onboarding guide and doctor aligned with the standalone OMP versions
# checked in a clean home. Other versions receive a warning, not a hard block.
TESTED_OMP = ("19.6.1", "19.7.0")


def known_omp_version(value):
    label = value.strip().partition(" ")[0].removeprefix("omp/")
    return label in TESTED_OMP


def doctor():
    ok = True
    for name, arg in (
        ("bun", "--version"),
        ("omp", "--version"),
        ("tmux", "-V"),
        ("cloudflared", "--version"),
    ):
        try:
            binary = tool(name)
            p = subprocess.run(
                [binary, arg], check=False, env=ENV, cwd=HOME, timeout=12, capture_output=True, text=True
            )
            if p.returncode or not p.stdout.strip():
                raise ValueError("无法运行 " + name)
            version = p.stdout.strip().splitlines()[0]
            print("  " + name.ljust(12) + version[:80] + "  " + binary)
            if name == "omp":
                with open(binary, "rb") as f:
                    if f.read(2) == b"#!":
                        raise ValueError("请安装官方独立版 OMP，脚本包装器不适用于隔离测试。")
                if not known_omp_version(version):
                    print("  提醒  本机测试覆盖 OMP " + "、".join(TESTED_OMP) + "。其他版本请先在项目目录用 bun run lab 验证收发。")
            if name == "cloudflared":
                help_text = subprocess.check_output(
                    [binary, "tunnel", "run", "--help"],
                    env=ENV,
                    cwd=HOME,
                    timeout=10,
                    stderr=subprocess.DEVNULL,
                )
                if b"--token-file" not in help_text:
                    raise ValueError("请用 brew upgrade cloudflared 更新连接器。")
        except (ValueError, OSError, subprocess.SubprocessError) as err:
            print("  ×", err if isinstance(err, ValueError) else "无法检查 " + name)
            ok = False
    if not all(
        (APP / "node_modules" / name / "package.json").is_file() for name in ("jose", "@oh-my-pi/pi-wire", "web-push", "pdfjs-dist", "fflate", "temml")
    ):
        print("  × 请在项目目录执行 bun install --frozen-lockfile --ignore-scripts")
        ok = False
    if len(os.fsencode(CONTROL)) >= 104:
        print("  × 当前用户目录过长，超出 macOS 的本机套接字路径上限。")
        ok = False
    if ok:
        print("本机依赖检查通过。模型登录和回复需在 OMP 里单独确认。")
    return 0 if ok else 1


@contextlib.contextmanager
def locked():
    if other_installation():
        raise ValueError("检测到原有部署，不会覆盖。请先核对原安装和数据备份。")
    if os.getuid() == 0:
        raise ValueError("请使用当前 Mac 登录用户，不要加 sudo。")
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    private(ROOT, stat.S_ISDIR)
    with open(ROOT / "operator.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("另一个启动或配置操作正在进行，请稍后再试。") from None
        yield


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


def setup():
    if other_installation():
        raise ValueError("检测到原有部署，不会写入新配置。请先核对原安装和数据备份。")
    if os.getuid() == 0:
        raise ValueError("请使用当前 Mac 登录用户，不要加 sudo。")
    if not sys.stdin.isatty():
        raise ValueError("请直接在 Mac 终端运行 ./omp-pocket setup，不要用管道传入令牌。")
    if doctor():
        return 1
    with locked():
        if connected(CONTROL) or connected(INGRESS):
            raise ValueError("请等任务结束，执行 ./omp-pocket stop，再重新配置。")
        old = read() if SETTINGS.exists() else {}

        def ask(prompt, default=""):
            return input(prompt + (" [" + default + "]" if default else "") + " › ").strip() or default

        site = old.get("site", {})
        identity = old.get("identity", {})
        host = ask("Pocket 子域名", site.get("host", "")).lower().removeprefix("https://").removesuffix("/")
        team = ask("Zero Trust 团队名", site.get("team", "")).lower()
        team = team.removeprefix("https://").removesuffix("/").removesuffix(".cloudflareaccess.com")
        email = ask("Access 放行的邮箱", identity.get("email", "")).lower()
        aud = ask("Access 应用 AUD", identity.get("aud", "")).lower()
        data = validate(
            {
                **old,
                "site": {"host": host, "team": team},
                "identity": {"email": email, "aud": aud},
                "discoverMac": False,
            }
        )
        if (ROOT / "device.json").exists() and any(data[k] != old.get(k) for k in ("identity", "site")):
            raise ValueError("切换站点或身份前，请先用旧配置启动并执行 ./omp-pocket revoke，再停服。")
        print("手机 /new 会在独立目录自动执行工具（YOLO）。")
        print("允许列出 Mac 会话后，已绑定设备还能预览历史、按原生权限续聊。")
        choice = ask(
            "允许列出 Mac 在线和历史会话？输入 y 允许，n 仅接主动分享",
            "y" if old.get("discoverMac") else "n",
        )
        if choice.lower() not in ("y", "n"):
            raise ValueError("仅接受 y 或 n。未更新配置。")
        data["discoverMac"] = choice.lower() == "y"
        keep = TOKEN.exists() and bool(old)
        if keep:
            private(TOKEN)
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            try:
                token = getpass.getpass(
                    "Tunnel 令牌（隐藏输入" + ("，回车沿用" if keep else "") + "）› "
                ).strip()
            except getpass.GetPassWarning:
                raise ValueError("无法关闭终端回显，已取消。") from None
        if not (keep and not token) and not re.fullmatch(r"eyJ[A-Za-z0-9+/=_-]{60,4093}", token):
            raise ValueError("请只粘贴以 eyJ 开头的 Tunnel 令牌，勿粘贴整条命令。未更新配置。")
        route(data)
        print("请先在 Access 为此域名配置仅限上述邮箱的 Allow 策略。")
        if ask("已核对并保存？输入 yes 继续") != "yes":
            print("已取消，未保存配置。")
            return 1
        if token:
            replace(TOKEN, token.encode("ascii"))
        replace(ROOT / "connector.yml", b"no-autoupdate: true\n")
        replace(SETTINGS, json.dumps(data, indent=2).encode())
        print("已保存到本机。下一步执行 ./omp-pocket start，再回 Cloudflare 添加 UNIX 路由。")
        return 0


def start(api, data):
    for path in (SETTINGS, TOKEN, ROOT / "connector.yml"):
        private(path)
    if connected(CONTROL):
        if api()["connector"] == "stopped":
            api("/connector", confirm=True)
    else:
        if connected(INGRESS):
            raise ValueError("已有入口正在运行。请稍后用 ./omp-pocket check 核对。")
        # Only remove this profile's owner-only refused sockets, never a live endpoint.
        for path in (CONTROL, INGRESS):
            if os.path.lexists(path):
                private(path, stat.S_ISSOCK)
                path.unlink()
        for name in ("omp", "cloudflared", "tmux"):
            tool(name)
        port = data.get("relayPort", 17864)
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                raise ValueError(f"回环端口 {port} 已占用。请检查是否已有另一个 Pocket 服务。") from None
        proc = subprocess.Popen(
            [tool("bun"), "--no-env-file", str(APP / "scripts/live.ts")],
            env=ENV,
            cwd=ROOT,
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        for _ in range(120):
            if proc.poll() is not None:
                raise ValueError("服务未启动。请运行 ./omp-pocket doctor 并检查目录权限。")
            if connected(CONTROL):
                break
            time.sleep(0.1)
        else:
            raise ValueError("服务仍在启动。请稍后运行 ./omp-pocket check 核对。")
    route(data)
    for _ in range(60):
        state = api()["connector"]
        if state == "registered":
            print("隧道已连接过 Cloudflare。请在控制台确认 Healthy 并配置路由。")
            return 0
        if state == "stopped":
            raise ValueError("连接器已退出。请检查 Tunnel 令牌和网络，排除后重新运行 start。")
        time.sleep(0.2)
    print("本机已启动，隧道仍在连接。请在 Cloudflare 检查状态，稍后运行 ./omp-pocket check。")
    return 1


def check(api, data):
    if not connected(CONTROL) or not connected(INGRESS):
        raise ValueError("本机入口未运行。请执行 ./omp-pocket start。")
    state = api()
    print("本机服务正常，" + ("设备已绑定。" if state["enrolled"] else "尚未绑定设备。"))
    if state["connector"] != "registered":
        raise ValueError("隧道尚未注册。请先确认 Cloudflare 的连接状态，再执行 ./omp-pocket start。")
    host = data["site"]["host"]
    web = http.client.HTTPSConnection(host, timeout=10)
    try:
        # Fresh request, no cookies or identity headers. Never follow or print a login redirect.
        web.request("GET", "/", headers={"Accept": "text/html"})
        response = web.getresponse()
        where = urlsplit(response.getheader("Location", ""))
    except (OSError, http.client.HTTPException, ValueError):
        raise ValueError("公网检测失败。请检查 DNS、证书和 Mac 网络。") from None
    finally:
        web.close()
    team = data["site"]["team"] + ".cloudflareaccess.com"
    if (
        response.status in (301, 302, 303, 307, 308)
        and where.scheme == "https"
        and where.netloc == team
        and where.path.startswith("/cdn-cgi/access/login/")
    ):
        print("已跳到自己的 Access 登录页。请在手机登录，确认可打开 Pocket 并完成配对。")
        return 0
    raise ValueError(
        f"未确认 Access 登录跳转（HTTP {response.status}）。先检查团队名、域名和策略，暂勿配对。"
    )


def phone_steps():
    print("要收系统通知，在 Safari 打开共享菜单，点「添加到主屏幕」。iPad 可先点「查看更多」。")
    print("开启「作为网页 App 打开」并点「添加」，再从新图标进入。")
    print("点「申请设备编号」，在 Mac 项目目录运行 ./omp-pocket pair。只用网页也可直接配对。")


def show_qr(url):
    if qr := shutil.which("qrencode", path=PATH):
        print("下方二维码只包含手机网址。", flush=True)
        subprocess.run([qr, "-t", "ANSIUTF8", "-m", "4", url], check=False, env=ENV, timeout=5)
    phone_steps()


def manage(action, api):
    data = read()
    if action == "address":
        route(data)
        show_qr(address(data))
        return 0
    if action == "check":
        return check(api, data)
    with locked():
        if action in ("login", "start"):
            return start(api, data)
        if action == "stop":
            if not connected(CONTROL):
                if connected(INGRESS):
                    raise ValueError("入口仍在运行，未强行结束进程。")
                print("本机服务已停止。")
                return 0
            try:
                api("/shutdown", confirm=True)
            except ValueError as e:
                if str(e) == "busy":
                    raise ValueError("仍有任务、待审批或上传，未停服。请先处理。") from None
                raise
            for _ in range(150):
                if not CONTROL.exists() and not INGRESS.exists():
                    print("本机服务已停止。已保存的记录、文件和设备信任保留。")
                    return 0
                time.sleep(0.1)
            raise ValueError("正在停止。请稍后运行 ./omp-pocket status 核实。")
    raise ValueError("未知操作。")
