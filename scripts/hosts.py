"""Owner-only console configuration. No device enrollment, tokens or HTTP proxy."""

import fcntl
import json
import os
import re
import stat
import unicodedata
import selfhost
from selfhost import ui

URL = re.compile(r"https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")


def origin(s):
    text = s.strip().lower().removesuffix("/")
    if text.startswith("https://") and text.endswith(":8443"):
        import network

        network.address(text[8:-5])
        return text
    if len(text) > 261 or not URL.fullmatch(text):
        raise ValueError(
            ui(
                "请填写完整的 HTTPS 站点地址，不含路径、端口、参数或登录信息。",
                "Use the HTTPS site origin without a path, port, query or sign-in details.",
            )
        )
    return text


def label(s):
    s = s.strip()
    if not 1 <= len(s) <= 32 or not all(unicodedata.category(c)[0] in "LN" or c in " ._·()-" for c in s):
        raise ValueError(
            ui(
                "名称需为 1 至 32 个字母、汉字、数字、空格或常用标点。",
                "Use 1–32 letters, numbers, spaces or simple punctuation.",
            )
        )
    return s


def load(path):
    if not os.path.lexists(path):
        return {"version": 2, "name": "", "peers": [], "allowed": []}
    selfhost.private(path)
    try:
        if path.stat().st_size > 16384:
            raise ValueError
        value = json.loads(path.read_text())
        if (
            value["version"] != 2
            or not isinstance(value["allowed"], list)
            or not isinstance(value["peers"], list)
        ):
            raise ValueError
        return {
            "version": 2,
            "name": label(value["name"]) if value["name"] else "",
            "peers": [{"origin": origin(x["origin"]), "name": label(x["name"])} for x in value["peers"]],
            "allowed": [origin(x) for x in value["allowed"]],
        }
    except (ValueError, TypeError, KeyError, AttributeError):
        raise ValueError(
            ui("主机设置损坏，请检查 hosts-v2.json。", "Check the hosts-v2.json configuration.")
        ) from None


def configure(base, site, args):
    selfhost.private(base, stat.S_ISDIR)
    op = args[0] if args else "list"
    here = origin(site)
    path = base / "hosts-v2.json"
    if os.getuid() == 0:
        raise ValueError(selfhost.login_user_hint())
    fd = os.open(base / "hosts-v2.lock", os.O_NOFOLLOW | os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        data = load(path)
        if op == "list" and len(args) <= 1:
            print(data["name"] or ui("本机", "This host"), here)
            for peer in data["peers"]:
                print("  →", peer["name"], peer["origin"])
            for a in data["allowed"]:
                print("  ←", a)
            if not data["peers"] and not data["allowed"]:
                print(
                    ui(
                        "独立运行。如要添加另一台电脑，请在这里用 hosts add，再到对方电脑执行 hosts allow。",
                        "Standalone. Use hosts add here, then hosts allow on the other host.",
                    )
                )
            return 0
        if op == "name" and len(args) == 2:
            data["name"] = label(args[1])
        elif (op == "add" and len(args) in (2, 3)) or (op in ("allow", "remove", "deny") and len(args) == 2):
            target = origin(args[1])
            if target == here:
                raise ValueError(ui("请填写另一台主机的地址。", "Choose a different computer."))
            if op in ("add", "remove"):
                peers = [x for x in data["peers"] if x["origin"] != target]
                if op == "add":
                    name = label(args[2] if len(args) == 3 else target[8:].split(".")[0][:32])
                    if any(x["name"] == name for x in peers):
                        raise ValueError(ui("这个名称已用于另一台电脑。", "Choose a unique name."))
                    peers.append({"origin": target, "name": name})
                data["peers"] = peers
            else:
                data["allowed"] = [x for x in data["allowed"] if x != target]
                if op == "allow":
                    data["allowed"].append(target)
            if max(len(data["peers"]), len(data["allowed"])) > 8:
                raise ValueError(ui("同一方向最多 8 台。", "Up to 8 sites per direction."))
        else:
            print("./omp-pocket hosts list | name <name> | add <https://site> [name] | remove <https://site>")
            print("./omp-pocket hosts allow <https://site> | deny <https://site>")
            return 2
        selfhost.replace(path, json.dumps(data, ensure_ascii=False, indent=2).encode())
        if op == "add":
            print(
                ui(
                    "在目标电脑上运行下方命令，然后刷新原图标，从「主机」连接。",
                    "On the target run the command below. Reload the console and open Hosts.",
                )
            )
            print("./omp-pocket hosts allow " + here)
        if op == "allow":
            print(
                ui(
                    "已允许此控制台发起连接。仍需原有访问验证和单独的设备配对。",
                    "This console may connect. Existing site access and separate device pairing still apply.",
                )
            )
        if op in ("remove", "deny"):
            print(
                ui(
                    "请在目标电脑用 devices 核对设备，按需 revoke。仅移除入口不会撤销已配对设备。",
                    "Review devices on the target. Removing a shortcut does not revoke a paired device.",
                )
            )
        print(ui("主机设置已保存。", "Host settings saved."))
        return 0
    finally:
        os.close(fd)
