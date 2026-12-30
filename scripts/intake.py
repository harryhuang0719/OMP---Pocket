"""Operator on macOS opts into one purpose-built iCloud Drive folder. Never scan the drive."""
from __future__ import annotations
import json
import os
from pathlib import Path
import stat
import tempfile

NAME = "OMP-Pocket-Inbox"


def checked_directory(folder: Path, mask: int = 0o022):
    s = folder.lstat()
    if (not stat.S_ISDIR(s.st_mode) or folder.resolve() != folder
            or s.st_uid != os.getuid() or s.st_mode & mask):
        raise ValueError("Unsafe folder permissions")
    return s


def configure(home: Path, system: str, args: list[str], ui):
    if system != "darwin" or args not in (["on"], ["off"], ["status"]):
        raise ValueError(ui("仅限 Mac。用法 ./omp-pocket intake on|off|status",
                            "Mac only. Use ./omp-pocket intake on|off|status"))
    data = home / ".local" / "share" / "omp-pocket"
    checked_directory(data, 0o077)
    flag = data / "intake-v1.json"
    if flag.is_symlink():
        raise ValueError("Invalid intake settings")
    if flag.exists():
        s = flag.lstat()
        if (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_uid != os.getuid()
                or s.st_mode & 0o077 or s.st_size > 255):
            raise ValueError("Invalid intake settings")
    if args[0] == "off" or (not flag.exists() and args[0] == "status"):
        if args[0] == "off" and flag.exists():
            flag.unlink()
        print(ui("iCloud 收件已关闭。原件与已归档材料保留。",
                 "iCloud intake off. Originals and saved materials are retained."))
        return 0
    base = home / "Library/Mobile Documents/iCloud~is~workflow~my~workflows/Documents"
    try:
        checked_directory(base)
    except (ValueError, OSError):
        raise ValueError(ui("请先在这台 Mac 确认 iCloud 云盘中的「快捷指令」文件夹可用。",
                            "Check the Shortcuts folder in iCloud Drive on this Mac.")) from None
    folder = base / NAME
    existing = flag.exists()
    if args[0] == "on" and not existing and not folder.exists() and not folder.is_symlink():
        folder.mkdir(mode=0o700)
    s = checked_directory(folder)
    config = {"version": 1, "dev": str(s.st_dev), "ino": str(s.st_ino)}
    if existing:
        if json.loads(flag.read_text()) != config:
            raise ValueError(ui("收件夹已变化。核对后先关闭再启用。",
                                "Folder identity changed. Verify the folder before turning intake off and on."))
    else:
        with tempfile.NamedTemporaryFile(dir=data, mode="w", delete=False) as h:
            json.dump(config, h)
            h.flush()
            os.fsync(h.fileno())
        temp = Path(h.name)
        try:
            os.link(temp, flag)
        finally:
            temp.unlink()
    print(ui("收件已启用。iCloud 云盘 → 快捷指令 → ", "Intake on. iCloud Drive → Shortcuts → ") + NAME)
    print(ui("仅手动放入可经 iCloud 同步的副本。在手机上选定项目并确认后才归档。",
             "Add only copies suitable for iCloud. You choose a project on your phone and confirm before import."))
    return 0
