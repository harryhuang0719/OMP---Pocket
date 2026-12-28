"""Interactive bootstrap. Only the terminal accepts private credentials."""

import hashlib
import html
import json
import os
import platform
import secrets
import shutil
import stat
import subprocess as sp
import sys
import tarfile
import tempfile
import time
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Lock
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

import selfhost
from selfhost import ui

TOOLS = json.loads((Path(__file__).parent / "toolchain.json").read_text())


def platform_key():
    machine = platform.machine().lower()
    arch = "arm64" if machine in ("arm64", "aarch64") else "x64" if machine in ("amd64", "x86_64") else "other"
    return selfhost.SYSTEM + "-" + arch


def tools(mode):
    return ("bun", "omp", "caddy" if mode == "private" else "cloudflared")


def present(name):
    return selfhost.find(name) is not None


def required(mode):
    pkgs = ["tmux", "qrencode"]
    if selfhost.SYSTEM == "linux" and not selfhost.lsof_path():
        pkgs.append("lsof")
    return [p for p in (*tools(mode), *pkgs) if not present(p) or (p == "lsof" and not selfhost.lsof_path())]


def plan(mode):
    print(ui("主机", "Host"), platform_key(), "·", mode)
    for name in ("bun", "omp", "cloudflared", "caddy", "tmux", "qrencode", "lsof"):
        print("  " + name.ljust(13) + (ui("已安装", "Installed") if present(name) else ui("未安装", "Missing")))
    for name in required(mode):
        if name in TOOLS:
            asset = TOOLS[name]["platforms"].get(platform_key())
            if not asset:
                raise ValueError(
                    ui("请按安装指南手动安装这个平台的工具。", "Install the tools for your platform manually.")
                )
            print("  +", name, TOOLS[name]["tag"], str(round(asset["size"] / 1048576)) + " MiB")
    print(
        ui(
            "可执行文件装入 ~/.local/bin，现有程序保持原样。系统包由本机软件包管理器安装。",
            "Missing binaries go to ~/.local/bin. Existing executables stay in place. System packages use your package manager.",
        )
    )


def download(url, path, size, digest):
    if urlsplit(url).scheme != "https" or size <= 0 or size > 650 * 1024 * 1024:
        raise ValueError("Unexpected release metadata")
    h = hashlib.sha256()
    left = size
    with (
        urlopen(Request(url, headers={"User-Agent": "OMP-Pocket-Installer"}), timeout=60) as source,
        path.open("xb") as dest,
    ):
        if urlsplit(source.geturl()).scheme != "https":
            raise ValueError("HTTPS required")
        while left:
            chunk = source.read(min(1024 * 1024, left))
            if not chunk:
                break
            dest.write(chunk)
            h.update(chunk)
            left -= len(chunk)
        if left or source.read(1) or h.hexdigest() != digest:
            raise ValueError(ui("下载校验失败，已停止。", "Download verification failed. Stopped."))


def executable(name, package, path, output):
    # Only copy one named regular file from the verified release.
    if package.endswith(".zip"):
        with zipfile.ZipFile(path) as archive:
            files = [f for f in archive.infolist() if f.filename.rsplit("/", 1)[-1] == name and not f.is_dir()]
            if len(files) != 1 or files[0].file_size > 850 * 1024 * 1024:
                raise ValueError("Invalid binary archive")
            with archive.open(files[0]) as src:
                shutil.copyfileobj(src, output)
    elif package.endswith((".tgz", ".tar.gz")):
        with tarfile.open(path, "r:gz") as archive:
            files = [f for f in archive if f.isfile() and f.name.rsplit("/", 1)[-1] == name]
            if len(files) != 1 or files[0].size > 850 * 1024 * 1024:
                raise ValueError("Invalid binary archive")
            with archive.extractfile(files[0]) as src:
                shutil.copyfileobj(src, output)
    else:
        with path.open("rb") as src:
            shutil.copyfileobj(src, output)


def install_one(name):
    if present(name):
        return
    tool = TOOLS[name]
    data = tool["platforms"][platform_key()]
    folder = selfhost.HOME / ".local/bin"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = folder.lstat()
    if (
        folder.resolve() != folder
        or not stat.S_ISDIR(st.st_mode)
        or st.st_uid != os.getuid()
        or st.st_mode & 0o022
    ):
        raise ValueError(
            ui("请核对 ~/.local/bin 归属和写入权限。", "Check ownership and write access to ~/.local/bin.")
        )
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        source = Path(tmp) / "release"
        package = data["asset"]
        print(ui("下载并校验", "Downloading and verifying"), package, flush=True)
        download(
            "https://github.com/" + tool["repo"] + "/releases/download/" + tool["tag"] + "/" + package,
            source,
            data["size"],
            data["sha256"],
        )
        staged = Path(tmp) / name
        with staged.open("xb") as out:
            executable(name, package, source, out)
        staged.chmod(0o700)
        # link fails rather than overwriting an installation created while downloading.
        os.link(staged, folder / name)


def secure_dependencies(app):
    """Keep permissions local to this install, including Bun's cached links."""
    folder = app / "node_modules"
    if not os.path.lexists(folder):
        raise ValueError("Missing dependencies")
    uid = os.getuid()

    def directory(path):
        s = path.lstat()
        if s.st_uid != uid or not stat.S_ISDIR(s.st_mode) or path.is_mount():
            raise ValueError("Check the dependency directory")
        if s.st_mode & 0o077:
            path.chmod(s.st_mode & 0o700)

    if folder.resolve() != folder:
        raise ValueError("Unexpected dependency directory")
    directory(folder)

    def failed(error):
        raise error

    for root, dirs, files in os.walk(folder, followlinks=False, onerror=failed):
        for item in dirs + files:
            path = Path(root) / item
            s = path.lstat()
            if s.st_uid != uid:
                raise ValueError("Check dependency ownership")
            if stat.S_ISLNK(s.st_mode):
                if folder not in path.resolve(strict=True).parents:
                    raise ValueError("Unexpected dependency link")
                continue
            if stat.S_ISDIR(s.st_mode):
                if s.st_mode & 0o022:
                    directory(path)
                continue
            if not stat.S_ISREG(s.st_mode):
                raise ValueError("Unexpected dependency entry")
            if not s.st_mode & 0o022:
                continue
            # A plain chmod could also change Bun's shared cache or another
            # installation on Linux. Copy only the permissive entries.
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
                tmp = Path(temp.name)
                try:
                    with path.open("rb") as source:
                        shutil.copyfileobj(source, temp)
                    temp.flush()
                    os.fchmod(temp.fileno(), s.st_mode & 0o700)
                    os.fsync(temp.fileno())
                    os.replace(tmp, path)
                finally:
                    tmp.unlink(missing_ok=True)


def install_deps(mode):
    missing = required(mode)
    plan(mode)
    packages = [k for k in missing if k not in TOOLS]
    if packages:
        if selfhost.SYSTEM == "darwin":
            command = [selfhost.tool("brew"), "install", *packages]
        else:
            command = ["/usr/bin/sudo", "/usr/bin/apt-get", "install", *packages]
        print(" ".join(command))
    print("bun install --frozen-lockfile --ignore-scripts")
    if input(ui("输入 yes 安装以上依赖 › ", "Type yes to install these dependencies › ")).strip() != "yes":
        return False
    if packages:
        sp.run(command, check=True, cwd=selfhost.HOME)
    for name in tools(mode):
        install_one(name)
    selfhost.require_bun(selfhost.tool("bun"))
    sp.run(
        [selfhost.tool("bun"), "--no-env-file", "install", "--frozen-lockfile", "--ignore-scripts"],
        cwd=selfhost.APP,
        check=True,
    )
    secure_dependencies(selfhost.APP)
    return True


def field(key, zh, en, example):
    return (
        "<label>"
        + html.escape(ui(zh, en))
        + '<input type="text" name="'
        + key
        + '" maxlength="254" placeholder="'
        + example
        + '" autocomplete="off" spellcheck="false"></label>'
    )


def render(route):
    card = []
    for name in ("omp", "bun", "tmux", "qrencode", "cloudflared", "caddy"):
        card.append(
            "<span><b>" + name + "</b><small>" + ui("已安装", "Ready") + "</small></span>"
            if present(name)
            else "<span><b>" + name + "</b><small>" + ui("缺少", "Missing") + "</small></span>"
        )
    fields = "".join(
        (
            field("host", "Pocket 网址", "Pocket hostname", "pocket.example.com"),
            field("team", "Access 团队名", "Access team", "example"),
            field("email", "允许登录的邮箱", "Allowed email", "you@example.com"),
            field(
                "aud",
                "Access 应用 AUD",
                "Access application AUD",
                ui("64 位应用标识", "64 hexadecimal characters"),
            ),
        )
    )
    glossary = {
        "LANG": ui("zh-CN", "en"),
        "ROUTE": route,
        "TITLE": ui("连接自己的电脑", "Connect your computer"),
        "LEAD": ui(
            "任务在这台电脑上运行。手机配对后，可以查看进度、回答问题和验收成果。",
            "Work runs on this computer. Pair your phone to answer questions and review results.",
        ),
        "PLATFORM": html.escape(platform_key()),
        "STATUS": "".join(card),
        "HOW": ui("选择手机连接方式", "Choose how to connect"),
        "PUBLIC": ui("自己的域名", "Your own domain"),
        "ACCESS": ui(
            "Cloudflare Access 和 Tunnel。可用蜂窝网络访问。",
            "Cloudflare Access and Tunnel. Works away from home.",
        ),
        "PRIVATE": ui("局域网或 VPN", "LAN or VPN"),
        "NETWORK": ui(
            "使用固定内网地址和 Caddy。手机需要信任本机根证书。",
            "Use a stable private IP and Caddy. Your device needs to trust the local CA.",
        ),
        "SITE": fields,
        "LAN": field("ip", "本机内网或 VPN 地址", "Host LAN or VPN address", "192.168.1.10"),
        "HINT": ui(
            "表单可留空，稍后在终端填写。隧道令牌和密码只在终端输入。",
            "You can fill these fields later in Terminal. Enter passwords and tunnel tokens only there.",
        ),
        "GO": ui("在终端核对并安装", "Review in Terminal"),
    }
    template = (Path(__file__).parent / "install.html").read_text()
    for k, v in glossary.items():
        template = template.replace("{{" + k + "}}", v)
    return template.encode("utf8")


def wizard(launch=True):
    # One local POST from a one-use, unguessable path. No scripts, CORS or secrets.
    route = "/" + secrets.token_urlsafe(24)
    answers = []
    submitted = Event()
    guard = Lock()
    done = ui(
        "请回终端核对安装计划。可以关闭此页面。",
        "Return to Terminal to review the plan. You can close this page.",
    )

    class Handler(BaseHTTPRequestHandler):
        timeout = 6

        def log_message(self, *args):
            pass

        def send(self, status, body=b""):
            self.send_response(status)
            for k, v in (
                ("Content-Type", "text/html; charset=utf-8"),
                ("Cache-Control", "no-store"),
                ("Referrer-Policy", "same-origin"),
                (
                    "Content-Security-Policy",
                    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
                ),
                ("X-Content-Type-Options", "nosniff"),
                ("Content-Length", str(len(body))),
            ):
                self.send_header(k, v)
            self.end_headers()
            if body:
                self.wfile.write(body)

        def do_GET(self):
            if self.path != route or self.headers.get("Host") != host:
                return self.send(404)
            self.send(200, render(route))

        def do_POST(self):
            if (
                self.path != route
                or self.headers.get("Host") != host
                or self.headers.get("Origin") != origin
                or self.headers.get_content_type() != "application/x-www-form-urlencoded"
            ):
                return self.send(403)
            try:
                size = int(self.headers.get("Content-Length", ""))
                if not 0 < size <= 4500:
                    raise ValueError()
                data = parse_qs(self.rfile.read(size).decode("ascii"), max_num_fields=7, strict_parsing=True)
                if any(
                    len(v) != 1
                    or k not in {"host", "team", "email", "aud", "mode", "ip"}
                    or len(v[0]) > 254
                    or any(ord(x) < 32 or ord(x) == 127 for x in v[0])
                    for k, v in data.items()
                ):
                    raise ValueError()
                if data["mode"][0] not in ("private", "public"):
                    raise ValueError()
            except (KeyError, ValueError, UnicodeError):
                return self.send(400)
            with guard:
                if answers:
                    return self.send(409)
                self.send(
                    200,
                    (
                        "<meta charset=utf-8><title>OMP Pocket</title><p style='font:20px system-ui;margin:10vw'>"
                        + done
                        + "</p>"
                    ).encode(),
                )
                answers.append({k: v[0].strip() for k, v in data.items()})
                submitted.set()

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        host = "127.0.0.1:" + str(server.server_port)
        origin = "http://" + host
        print(ui("仅在这台电脑打开", "Open on this computer only"), origin + route, flush=True)
        if launch:
            webbrowser.open(origin + route)
        server.timeout = 0.25
        start = time.monotonic()
        while not submitted.is_set() and time.monotonic() - start < 600:
            server.handle_request()
    if not answers:
        raise ValueError(ui("向导已过期，可重新运行。", "Wizard expired. Run it again."))
    return answers[0]


def install(args):
    if args in (["--plan"], ["--plan", "private"]):
        plan("private" if len(args) > 1 else "public")
        if present("bun") and (note := selfhost.bun_note(None)):
            print(note)
        return 0
    if args not in ([], ["--terminal"]):
        return 2
    if not sys.stdin.isatty() or os.getuid() == 0:
        raise ValueError(selfhost.login_user_hint())
    if selfhost.other_installation() or os.path.lexists(selfhost.SETTINGS):
        raise ValueError(
            ui(
                "检测到已有安装。请用 update --check 检查更新。",
                "Existing installation detected. Use update --check.",
            )
        )
    if present("bun"):  # Say it before any question and any download.
        selfhost.require_bun(selfhost.tool("bun"))
    if args or (selfhost.SYSTEM == "linux" and not (os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY"))):
        answer = (
            input(ui("选择 cloud 或 private [cloud] › ", "Choose cloud or private [cloud] › ")).strip()
            or "cloud"
        )
        if answer not in ("cloud", "private"):
            return 2
        choices = {"mode": "private" if answer == "private" else "public"}
    else:
        choices = wizard()
    if not install_deps(choices["mode"]):
        return 1
    print(
        ui(
            "请用本机终端的 omp login 登录，运行 omp 测试回复。",
            "Run omp login and check a response with omp in a terminal.",
        )
    )
    if input(ui("现在打开 OMP 登录？[y/N] › ", "Open OMP sign-in now? [y/N] › ")).strip().lower() == "y":
        sp.run([selfhost.tool("omp"), "login"], check=True, cwd=selfhost.HOME, env=selfhost.ENV)
    if choices["mode"] == "private":
        import network

        code = network.setup(choices.get("ip"))
    else:
        code = selfhost.setup(choices)
    if code:
        return code
    if input(ui("输入 yes 启动服务 › ", "Type yes to start Pocket › ")).strip() != "yes":
        print("./omp-pocket start")
        return 0
    from pocket import api

    active = selfhost.manage("start", api)
    if not active:
        selfhost.show_qr(selfhost.address(selfhost.read()))
    return active
