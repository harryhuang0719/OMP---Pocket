"""Optional private IPv4 HTTPS ingress. Deliberately separate from Access deployments."""

from contextlib import closing
import getpass
import http.client
import ipaddress
import json
import os
import secrets
import socket
import ssl
import stat
import subprocess
import sys
import time
import warnings
from pathlib import Path

import selfhost
from selfhost import ui

BLOCKS = tuple(
    ipaddress.ip_network(s) for s in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")
)


def address(value):
    bad = ui("请填写这台主机的内网或 VPN IPv4 地址。", "Enter this host's private LAN or VPN IPv4 address.")
    try:
        ip = ipaddress.IPv4Address(value)
    except (TypeError, ValueError):
        raise ValueError(bad) from None
    if value != str(ip) or not any(
        ip in block and ip not in (block.network_address, block.broadcast_address) for block in BLOCKS
    ):
        raise ValueError(bad)
    return str(ip)


def validate(data):
    host = data["site"]["host"]
    if not isinstance(host, str) or not host.endswith(":8443") or type(data["discoverMac"]) is not bool:
        raise ValueError(ui("请核对内网配置。", "Check private-network settings."))
    address(host[:-5])
    if (
        set(data) != {"site", "network", "discoverMac", "relayPort"}
        or set(data["site"]) != {"host"}
        or data["network"] != "private"
    ):
        raise ValueError(ui("不允许混用两种连接方式。", "Keep the two connection modes separate."))
    if (
        type(data["relayPort"]) is not int
        or not 1024 <= data["relayPort"] <= 65535
        or data["relayPort"] == 8443
    ):
        raise ValueError(ui("请核对本机协作端口。", "Check the collaboration port."))
    return data


def certificate():
    return selfhost.ROOT / "network-data" / "caddy" / "pki" / "authorities" / "local" / "root.crt"


def proxy_document(ip, password_hash, tag, sock):
    import re

    address(ip)
    if not re.fullmatch(r"\$2[aby]\$\d\d\$[a-zA-Z0-9./]{53}", password_hash) or not re.fullmatch(
        "[a-f0-9]{64}", tag
    ):
        raise ValueError(ui("无法创建本机认证设置。", "Unable to prepare the local authenticator."))
    if any(c in str(sock) for c in '{}"$\\\n\r') or not sock.is_absolute():
        raise ValueError(ui("套接字路径包含不支持的字符。", "Unsupported socket path."))
    return f"""{{
  admin off
  auto_https disable_redirects
  default_sni {ip}
  skip_install_trust
  persist_config off
}}
https://{ip}:8443 {{
  bind {ip}
  tls internal
  basic_auth {{
    pocket {password_hash}
  }}
  reverse_proxy {json.dumps("unix/" + str(sock), ensure_ascii=False)} {{
    header_up Host {ip}:8443
    header_up -Authorization
    header_up X-Pocket-Relay {tag}
    header_up X-Pocket-User {{http.auth.user.id}}
    header_up X-Forwarded-Proto https
  }}
}}
"""


def setup(default_ip=None):
    if not sys.stdin.isatty() or os.getuid() == 0:
        raise ValueError(
            ui("请在普通用户的本机终端设置。", "Use an interactive terminal as the installation owner.")
        )
    print(
        ui(
            "内网模式只用于你管理的私有网络。需要 Caddy 2、固定内网地址和设备上的证书信任。请勿向公网转发端口。",
            "Use a private network you control. Requires Caddy 2, a stable private address and certificate trust on your device. Do not forward this port to the internet.",
        )
    )
    if selfhost.other_installation() or os.path.lexists(selfhost.SETTINGS):
        raise ValueError(
            ui(
                "已有安装，请保留现有入口。内网模式仅供新安装。",
                "Existing installation detected. Private mode is for new installations only.",
            )
        )
    for binary in ("omp", "tmux", "bun", "caddy"):
        selfhost.tool(binary)
    selfhost.require_bun(selfhost.tool("bun"))
    selfhost.require_lsof()
    ip = address(default_ip or input(ui("本机内网 IP › ", "Local IP › ")).strip())
    print("https://" + ip + ":8443/")
    with socket.socket() as probe:
        try:
            probe.bind((ip, 8443))
        except OSError:
            raise ValueError(
                ui(
                    "地址不属于本机或端口 8443 已被占用。",
                    "Address not on this computer or port 8443 already in use.",
                )
            ) from None
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            pwd = getpass.getpass(
                ui("新建独立密码（最低 16 字符） › ", "Choose a unique password (16+ characters) › ")
            )
            repeat = getpass.getpass(ui("再输入一次 › ", "Repeat › "))
        except getpass.GetPassWarning:
            raise ValueError(ui("当前终端不能隐藏输入。", "A private input prompt is required.")) from None
    if (
        pwd != repeat
        or pwd.strip() != pwd
        or len(pwd) < 16
        or len(pwd.encode()) > 72
        or any(ord(c) < 32 for c in pwd)
    ):
        raise ValueError(
            ui(
                "请核对密码。至少 16 个字符，最多 72 字节，两次输入需一致。",
                "Use matching passwords of at least 16 characters and at most 72 bytes.",
            )
        )
    p = subprocess.run(
        [selfhost.tool("caddy"), "hash-password", "--algorithm", "bcrypt"],
        input=pwd + "\n",
        env=selfhost.ENV,
        capture_output=True,
        timeout=25,
        text=True,
    )
    del pwd, repeat
    if p.returncode:
        raise ValueError(ui("Caddy 校验失败。", "Caddy check failed."))
    tag = secrets.token_hex(32)
    config = proxy_document(ip, p.stdout.strip(), tag, selfhost.INGRESS)
    if input(ui("输入 yes 确认新建内网入口 › ", "Type yes to create the private site › ")).strip() != "yes":
        return 1
    with selfhost.locked():
        if any(
            os.path.lexists(f)
            for f in [
                selfhost.SETTINGS,
                selfhost.INGRESS,
                selfhost.CONTROL,
                selfhost.TOKEN,
                selfhost.ROOT / "private.caddy",
                selfhost.ROOT / "gateway.secret",
            ]
        ):
            raise ValueError(ui("检测到旧配置，未覆盖。", "Existing configuration was left intact."))
        data = validate(
            dict(site=dict(host=ip + ":8443"), network="private", discoverMac=False, relayPort=17864)
        )
        selfhost.replace(selfhost.ROOT / "private.caddy", config.encode())
        selfhost.replace(selfhost.ROOT / "gateway.secret", tag.encode())
        selfhost.replace(selfhost.SETTINGS, json.dumps(data).encode())
    print(
        ui(
            "仅主动分享。下一步执行 ./omp-pocket start，再运行 ./omp-pocket check。",
            "Manual sharing only. Run ./omp-pocket start and then ./omp-pocket check.",
        )
    )
    return 0


def steps(data):
    print(ui("手机入口  ", "Phone URL    ") + selfhost.address(data))
    print(
        ui(
            "内网账号  pocket。使用本机设置的独立密码。",
            "Local login  pocket. Use the password chosen on this host.",
        )
    )
    print(
        ui(
            "只通过可信渠道把此公有根证书安装到自己的设备，切勿复制私钥或整个目录。",
            "Only install this public CA certificate on your own devices via a trusted channel. Never copy a private key or the whole folder.",
        )
    )
    print(certificate())


def check(data):
    host = data["site"]["host"]
    with closing(
        http.client.HTTPSConnection(
            host, timeout=6, context=ssl.create_default_context(cafile=str(certificate()))
        )
    ) as client:
        client.request("GET", "/")
        r = client.getresponse()
        if r.status != 401 or not r.getheader("WWW-Authenticate", "").lower().startswith("basic"):
            raise ValueError(ui("内网入口未要求登录，暂勿配对。", "No login challenge. Do not pair yet."))
    print(
        ui(
            "HTTPS、证书和登录要求已核对，手机还需单独配对。",
            "HTTPS, certificate and sign-in challenge verified. Pair the phone separately.",
        )
    )
    return 0


def ready(api, data):
    for _ in range(35):
        if api().get("connector") == "stopped":
            break
        if certificate().is_file():
            try:
                result = check(data)
                steps(data)
                return result
            except (OSError, ValueError, http.client.HTTPException):
                pass
        time.sleep(0.25)
    raise ValueError(
        ui(
            "内网入口未就绪。请核对 IP、证书、Caddy 和 8443 端口。",
            "Private site not ready. Check Caddy, the IP, certificate and port 8443.",
        )
    )
