"""Update one operator-owned ZIP install. No HTTP endpoint can start this."""

import contextlib
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import stat
import subprocess as sp
import sys
import tempfile
import time
from urllib.request import Request, urlopen
import zipfile

import selfhost
from selfhost import ui
from installer import download, secure_dependencies

MAX_ARCHIVE = 80 * 1024 * 1024
MAX_EXPANDED = 200 * 1024 * 1024
WAIT = 20  # seconds for another start or stop to finish


def number(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"[1-9][0-9]{0,3}\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})", value
    ):
        raise ValueError("Expected a stable OMP Pocket version")
    return tuple(map(int, value.split(".")))


def inspect_release(r):
    tag = r.get("tag_name", "")
    if r.get("draft") or r.get("prerelease") or not tag.startswith("v"):
        raise ValueError("A stable release is required")
    version = tag[1:]
    number(version)
    names = ["OMP-Pocket-" + version + ".zip", "SHA256SUMS"]
    info = {}
    for a in r["assets"]:
        key = a.get("name")
        if key not in names:
            continue
        if (
            key in info
            or not re.fullmatch(r"sha256:[0-9a-f]{64}", a.get("digest") or "")
            or not 0 < a["size"] <= (1024 if key == "SHA256SUMS" else MAX_ARCHIVE)
        ):
            raise ValueError("Invalid release asset")
        info[key] = (a["size"], a["digest"].split(":")[1])
    if len(info) != 2:
        raise ValueError("Expected a release ZIP and SHA256SUMS")
    return version, info


@contextlib.contextmanager
def explained(zh, en):
    """A step that needs GitHub, the package registry or disk space. pocket.py would blame the running service."""
    try:
        yield
    except (OSError, http.client.HTTPException, sp.SubprocessError):
        raise ValueError(ui(zh, en)) from None


def latest(repo, private):
    if private:
        payload = sp.check_output(
            [selfhost.tool("gh"), "api", "repos/" + repo + "/releases/latest"], timeout=45
        )
    else:
        req = Request(
            "https://api.github.com/repos/" + repo + "/releases/latest",
            headers={"User-Agent": "OMP-Pocket-Updater"},
        )
        with urlopen(req, timeout=25) as response:
            payload = response.read(1024 * 1024)
    return inspect_release(json.loads(payload))


def fetch(repo, private, version, assets, folder):
    tag = "v" + version
    name = "OMP-Pocket-" + version + ".zip"
    if private:
        sp.run(
            [
                selfhost.tool("gh"),
                "release",
                "download",
                tag,
                "--repo",
                repo,
                "--dir",
                str(folder),
                "-p",
                name,
                "-p",
                "SHA256SUMS",
            ],
            check=True,
            timeout=300,
        )
    for k, (size, h) in assets.items():
        path = folder / k
        if not private:
            url = "https://github.com/" + repo + "/releases/download/" + tag + "/" + k
            download(url, path, size, h)
        if (
            path.is_symlink()
            or path.stat().st_size != size
            or hashlib.sha256(path.read_bytes()).hexdigest() != h
        ):
            raise ValueError("Unexpected release checksum")
    if (folder / "SHA256SUMS").read_text() != assets[name][1] + "  " + name + "\n":
        raise ValueError("The archive and checksum file do not match")
    return folder / name


def unpack(archive, root):
    seen = set()
    size = 0
    with zipfile.ZipFile(archive) as z:
        if len(z.infolist()) > 4096:
            raise ValueError("Too many files")
        for e in z.infolist():
            parts = e.filename.rstrip("/").split("/")
            if (
                not parts
                or parts[0] != "omp-pocket"
                or any(
                    x in ("", ".", "..", ".git", "node_modules")
                    or "\\" in x
                    or ":" in x
                    or any(ord(c) < 32 for c in x)
                    for x in parts
                )
            ):
                raise ValueError("Invalid ZIP path")
            path = root.joinpath(*parts[1:])
            mode = e.external_attr >> 16
            key = e.filename.rstrip("/").casefold()
            size += e.file_size
            if (
                key in seen
                or size > MAX_EXPANDED
                or (stat.S_IFMT(mode) not in (0, stat.S_IFDIR if e.is_dir() else stat.S_IFREG))
            ):
                raise ValueError("Unexpected ZIP content")
            seen.add(key)
            if e.is_dir():
                path.mkdir(exist_ok=True, parents=True)
            else:
                path.parent.mkdir(exist_ok=True, parents=True)
                with path.open("xb") as dest, z.open(e) as source:
                    shutil.copyfileobj(source, dest)
                path.chmod(0o700 if mode & 0o111 else 0o600)


def identity(path):
    with (path / "macos/Info.plist").open("rb") as source:
        meta = plistlib.load(source)
    manifest = json.loads((path / "package.json").read_text())
    version = manifest["version"]
    number(version)
    if (
        meta.get("CFBundleShortVersionString") != version
        or not (path / "omp-pocket").is_file()
        or not os.access(path / "omp-pocket", os.X_OK)
    ):
        raise ValueError("Inconsistent application version")
    return version, meta["CFBundleIdentifier"]


def guard(app):
    forbidden = [
        Path("/"),
        selfhost.HOME,
        selfhost.ROOT,
        selfhost.HOME / ".local",
        selfhost.HOME / "Workspaces",
    ]
    if (
        app in forbidden
        or app.resolve() != app
        or app in selfhost.ROOT.parents
        or selfhost.ROOT in app.parents
        or not app.is_dir()
        or app.is_mount()
        or any(os.path.lexists(app / k) for k in (".git", ".env", ".ssh", ".config"))
    ):
        raise ValueError(
            ui(
                "请使用独立的解压安装目录。Git 工作副本请从原分支更新。",
                "Use a dedicated ZIP installation. Update Git checkouts from their own branch.",
            )
        )
    for part in (app, app.parent):
        info = part.stat()
        if info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise ValueError(
                ui(
                    "请核对安装目录及上级目录的归属和写入权限。",
                    "Check ownership and write access on both the installation and its parent.",
                )
            )
    return identity(app)


def fingerprint(root):
    # Only this exact backup may be reactivated with --rollback.
    digest = hashlib.sha256()
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if "__pycache__" in rel.parts or p.name == ".DS_Store":
            continue
        info = p.lstat()
        if info.st_uid != os.getuid() or info.st_mode & 0o022 and not p.is_symlink():
            raise ValueError("Check backup file ownership and permissions")
        digest.update(str(rel).encode() + b"\0" + str(info.st_mode).encode() + b"\0")
        if p.is_symlink():
            if root not in p.resolve().parents:
                raise ValueError("Unexpected external link in installation")
            digest.update(os.readlink(p).encode())
        elif p.is_file():
            digest.update(hashlib.sha256(p.read_bytes()).digest())
        elif not p.is_dir():
            raise ValueError("Unexpected backup entry")
    return digest.hexdigest()


def exchange(app, next_dir, record, restart, start, quiesce=None):
    old = app.with_name("." + app.name + ".previous-" + secrets.token_hex(6))
    old_version, new_version = identity(app)[0], identity(next_dir)[0]
    previous = fingerprint(app)
    last_record = record.read_bytes() if record.is_file() else None
    moved = installed = recorded = False
    # Complete every preflight check while the original host is still serving.
    if restart and quiesce:
        quiesce()
    try:
        os.rename(app, old)
        moved = True
        os.rename(next_dir, app)
        installed = True
        selfhost.replace(
            record, json.dumps(dict(app=str(app), name=old.name, version=old_version, hash=previous)).encode()
        )
        recorded = True
        if restart:
            start()
    except BaseException as error:
        # Never swap a directory out from under a started service, or one that is starting.
        if (
            isinstance(error, (selfhost.Busy, selfhost.Starting))
            or selfhost.connected(selfhost.CONTROL)
            or selfhost.connected(selfhost.INGRESS)
        ):
            print(
                ui("请核对运行中服务。原代码保留在", "Check the running service. Previous files preserved at"),
                old,
            )
            raise
        if installed:
            os.rename(app, next_dir)
        if moved:
            os.rename(old, app)
        try:
            if recorded:
                if last_record is None:
                    record.unlink(missing_ok=True)
                else:
                    selfhost.replace(record, last_record)
        finally:
            if restart:
                start()
        if restart and recorded:
            raise ValueError(
                ui(
                    f"{new_version} 没有启动，已换回 {old_version} 并重新启动。",
                    f"{new_version} did not start. {old_version} is back and running.",
                )
            ) from None
        raise
    return old


def tidy(app, keep):
    """With update.lock held: a killed update cleans up nothing. Its folder holds a download and nothing else.
    Older copies of the program may hold a file of the owner, so they are only returned."""
    older = []
    for path in sorted(app.parent.iterdir()):
        info = path.lstat()
        if path.name in keep or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            continue
        if re.fullmatch(re.escape("." + app.name) + r"\.previous-[0-9a-f]{12}", path.name):
            older.append(path)
        elif re.fullmatch(r"\.pocket-update-[a-z0-9_]{8}", path.name) and all(
            re.fullmatch(r"candidate|SHA256SUMS|OMP-Pocket-[\d.]+\.zip", p.name) for p in path.iterdir()
        ):
            shutil.rmtree(path, ignore_errors=True)
    return older


def update(args, repo, private, api):
    if args not in ([], ["--check"], ["--rollback"]):
        return 2
    app = selfhost.APP
    ver, app_id = identity(app)
    inside = False
    with contextlib.suppress(OSError):  # a terminal can outlive its folder
        inside = app in (Path.cwd(), *Path.cwd().parents)
    rollback = args == ["--rollback"]
    if not rollback:
        with explained(
            "查不到最新版本。请检查网络，" + ("运行 gh auth status 看登录是否有效。" if private else "看能不能打开 GitHub。"),
            "Can't look up the latest version. Check your network and "
            + ("run gh auth status." if private else "access to GitHub."),
        ):
            new, assets = latest(repo, private)
        print(ui("已安装", "Installed"), ver, " · ", ui("稳定版", "Stable"), new)
        if args or number(new) <= number(ver):
            return 0
    if not sys.stdin.isatty() or os.getuid() == 0:
        raise ValueError(selfhost.login_user_hint())
    if selfhost.other_installation():
        raise ValueError(
            ui("请由原维护者更新此安装。", "Ask the maintainer of this installation to update it.")
        )
    guard(app)
    selfhost.read()
    record = selfhost.ROOT / "version-backup.json"
    if os.path.lexists(record):
        selfhost.private(record)
    fd = os.open(selfhost.ROOT / "update.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError(
                ui(
                    "另一个更新还没结束。请先在那个终端窗口完成或取消。",
                    "Another update is still open. Finish or cancel it in its own window first.",
                )
            ) from None
        with tempfile.TemporaryDirectory(dir=app.parent, prefix=".pocket-update-") as d:
            scratch = Path(d)
            if rollback:
                if not os.path.lexists(record):
                    raise ValueError(
                        ui(
                            "没有保留上一版。手动更新的，请把旧文件夹放回原处。",
                            "No earlier version was kept. If you updated by hand, put the old folder back.",
                        )
                    )
                selfhost.private(record)
                data = json.loads(record.read_text())
                name = data["name"]
                if data["app"] != str(app) or not re.fullmatch(
                    re.escape("." + app.name) + r"\.previous-[0-9a-f]{12}", name
                ):
                    raise ValueError(ui("这台电脑上没有对应的备份。", "No matching backup on this computer."))
                next_dir = app.with_name(name)
                if not os.path.lexists(next_dir):
                    raise ValueError(
                        ui(f"上一版的文件夹不在了：{name}", f"The folder of the earlier version is gone: {name}")
                    )
                new = data["version"]
                changed = (
                    "上一版的文件夹被改动过，没有切换。请先核对里面的文件。",
                    "The earlier version's folder was changed. Nothing was switched. Check it.",
                )
                with explained(*changed):
                    if guard(next_dir) != (new, app_id) or fingerprint(next_dir) != data["hash"]:
                        raise ValueError(ui(*changed))
            else:
                next_dir = scratch / "candidate"
                with explained(
                    "新版没有准备好，现在的版本没有改动。请检查网络和磁盘空间，再试一次。",
                    "Nothing changed, the new version isn't ready. Check network and disk space.",
                ):
                    unpack(fetch(repo, private, new, assets, scratch), next_dir)
                    if identity(next_dir) != (new, app_id):
                        raise ValueError("Wrong release or edition")
                    sp.run(
                        [selfhost.tool("bun"), "--no-env-file", "install", "--frozen-lockfile", "--ignore-scripts"],
                        cwd=next_dir,
                        check=True,
                    )
                    secure_dependencies(next_dir)
            candidate_hash = fingerprint(next_dir)
            result = sp.check_output(
                [str(next_dir / "omp-pocket"), "--version"], cwd=next_dir, text=True, timeout=25
            )
            if result.strip() != "OMP Pocket " + new:
                raise ValueError("Release self-check failed")
            if selfhost.connected(selfhost.CONTROL):
                status = api()
                if status.get("pending"):
                    raise ValueError(
                        ui(
                            "有新设备等着绑定。先运行 ./omp-pocket pair 绑定，或 ./omp-pocket reject 拒绝。",
                            "A device is waiting to pair. Run ./omp-pocket pair or ./omp-pocket reject first.",
                        )
                    )
                if status.get("live"):
                    raise ValueError(
                        ui(
                            "还有打开的会话。先运行 ./omp-pocket stop，再更新。",
                            "A session is still open. Run ./omp-pocket stop, then update.",
                        )
                    )
            print(ver, "→", new, app)
            print(
                ui(
                    "将保留旧代码和现有配置。请先备份数据并保存手机草稿。",
                    "Old code and settings are retained. Back up data and save unsent drafts first.",
                )
            )
            print(
                ui(
                    "同时检查本目录的依赖权限，保留共享缓存原样。",
                    "This also secures this installation’s dependencies without changing the shared cache.",
                )
            )
            if input(ui("输入 yes 继续 › ", "Type yes to continue › ")).strip() != "yes":
                print(ui("已取消，没有改动。", "Canceled. Nothing changed."))
                return 1
            # A package installed from a cached tarball can have writable
            # dependency files. Never relax the backup validation for those.
            secure_dependencies(app)
            # From the last check until the new folder is in place, nothing else starts or stops Pocket.
            with selfhost.locked(WAIT) as lock:
                if (
                    guard(app) != (ver, app_id)
                    or identity(next_dir) != (new, app_id)
                    or fingerprint(next_dir) != candidate_hash
                ):
                    raise ValueError("The installation changed during confirmation")
                restart = selfhost.connected(selfhost.CONTROL)
                if not restart and selfhost.connected(selfhost.INGRESS):
                    raise ValueError("The host is still active")
                if not restart:
                    selfhost.stop_guard()
                    # One that was stopped a moment ago closes its sockets before it ends.
                    end = time.monotonic() + WAIT
                    while selfhost.starting(app):
                        if time.monotonic() >= end or selfhost.connected(selfhost.CONTROL):
                            raise ValueError(selfhost.STILL_STARTING)
                        time.sleep(0.1)
                before = set(selfhost.starting(app))

                def stop():
                    current = api()
                    if current.get("live") or current.get("pending"):
                        raise ValueError("Host became busy")
                    selfhost.halt(api)

                def start():
                    fcntl.flock(lock, fcntl.LOCK_UN)  # The command takes it for itself.
                    try:
                        # Exit code 1 also means that it runs and the tunnel is still connecting.
                        try:
                            code = sp.run([str(app / "omp-pocket"), "start"], cwd=app, check=False, timeout=80).returncode
                        except sp.TimeoutExpired:
                            code = 1
                        if code and not selfhost.connected(selfhost.CONTROL):
                            if set(selfhost.starting(app)) - before:
                                raise selfhost.Starting(selfhost.STILL_STARTING)
                            raise ValueError(
                                ui("Pocket 没有启动。请运行 ./omp-pocket doctor。", "Pocket did not start. Run ./omp-pocket doctor.")
                            )
                    except BaseException:
                        selfhost.take(lock, WAIT)  # The folders are put back now.
                        raise

                os.chdir(app.parent)
                old = exchange(app, next_dir, record, restart, start, stop)
            print(ui("已切换。保留的上一版位于", "Switched. Previous installation saved in"), old)
            if inside:
                # The terminal went along with the renamed folder. Its next ./omp-pocket would be the old program.
                there = selfhost.enter(app)
                print(
                    ui(
                        f"这个终端窗口还在旧程序的文件夹里。先运行 {there}，再用其他命令。",
                        f"This terminal is still in the old program folder. Run {there} first, then use other commands.",
                    )
                )
            if not restart:
                print(
                    ui(
                        "Pocket 没有在运行。先进入新文件夹，再运行 ./omp-pocket start。",
                        "Pocket isn't running. Go to the new folder, then run ./omp-pocket start.",
                    )
                )
            older = tidy(app, (old.name, scratch.name))
            if older:
                print(
                    ui(
                        "更早的副本还在。确认里面没有自己的文件，就可以删除：",
                        "Older copies are still there. Delete them if they hold no files of yours:",
                    ),
                    *older,
                    sep="\n  ",
                )
            if selfhost.SYSTEM == "linux":
                print(
                    ui(
                        "若此前启用自启，请重新执行 ./omp-pocket autostart on。",
                        "If you use autostart, run ./omp-pocket autostart on again.",
                    )
                )
            else:
                print(
                    ui(
                        "如使用菜单栏应用，请同步更新对应版本。",
                        "If installed, refresh the menu bar app as well.",
                    )
                )
            return 0
    finally:
        os.close(fd)
