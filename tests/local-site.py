"""Private HTTPS smoke test. Requires a caller-supplied Caddy executable.
Uses only a disposable HOME, a loopback binding and an ephemeral login.
No trust-store modification and no live provider or Cloudflare requests.
"""

import base64
from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import ssl
import subprocess as sp
import sys

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "tests"))
import setup
import network


def verify(caddy):
    assert Path(caddy).is_file()
    test = setup.Setup()
    test.setUp()
    running = False
    try:
        base = test.base
        base.mkdir(parents=True, mode=0o700)
        (test.home / ".local/bin/caddy").symlink_to(Path(caddy).resolve())
        (test.home / ".local/bin/cloudflared").unlink()
        ip = "192.168.38.71"
        secret = secrets.token_hex(32)
        password = secrets.token_urlsafe(28)
        http_host = ip + ":8443"
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind(("127.0.0.1", 8443))
        data = network.validate(
            dict(network="private", site={"host": http_host}, relayPort=port, discoverMac=False)
        )

        def private(key, content):
            file = base / key
            file.write_text(content)
            file.chmod(0o600)

        private("settings.json", json.dumps(data))
        private("gateway.secret", secret)
        caddyenv = dict(
            test.env, XDG_DATA_HOME=str(base / "network-data"), XDG_CONFIG_HOME=str(base / "network-data")
        )
        hp = sp.run(
            [caddy, "hash-password", "--algorithm", "bcrypt"],
            env=caddyenv,
            capture_output=True,
            input=password + "\n",
            text=True,
            timeout=20,
            check=True,
        )
        config = network.proxy_document(ip, hp.stdout.strip(), secret, base / "pocket.sock")
        assert "skip_install_trust" in config and "admin off" in config and "  bind " + ip in config
        # Production rejects loopback in the wizard. Only change the listener of this fixture.
        private("private.caddy", config.replace("  bind " + ip, "  bind 127.0.0.1"))
        r = sp.run(
            [caddy, "validate", "--config", str(base / "private.caddy"), "--adapter", "caddyfile"],
            env=caddyenv,
            capture_output=True,
            timeout=30,
        )
        assert r.returncode == 0, "Caddy refused private configuration"
        admin = test.run_cli("hosts add https://another.example.test Office")
        assert "hosts allow" in admin
        assert "Office" in test.run_cli("hosts list")
        test.run_cli("hosts allow https://another.example.test")
        test.run_cli("hosts allow https://any.example.test/path", False)
        test.run_cli("hosts add https://127.0.0.1:8443", False)
        test.run_cli("hosts add https://203.0.113.200:8443", False)
        test.run_cli("hosts add https://10.0.0.7:8443 Studio")
        test.run_cli("hosts remove https://10.0.0.7:8443")
        test.run_cli("hosts deny https://another.example.test")
        assert (base / "hosts-v2.json").stat().st_mode & 0o077 == 0
        private("hosts-v2.json", json.dumps({"version": 2, "name": "Test", "peers": [], "allowed": []}))
        # The URL uses an intentionally unroutable fixture address. Map only
        # this isolated Python client to loopback and keep full TLS verification.
        script = """
import sys, socket,runpy
from pathlib import Path
orig=socket.create_connection
def connect(pair,*args,**kwargs):
    assert pair==('192.168.38.71',8443)
    return orig(('127.0.0.1',8443),*args,**kwargs)
socket.create_connection=connect
sys.argv=['./omp-pocket','start']
runpy.run_path(str(Path.cwd()/'scripts'/'pocket.py'),run_name="__main__")
"""
        code = sp.run(
            [sys.executable, "-I", "-B", "-c", script],
            cwd=root,
            env=test.env,
            input=b"",
            capture_output=True,
            timeout=36,
        )
        running = (base / "control.sock").is_socket()
        assert running and (base / "pocket.sock").is_socket(), "service not started"
        cert = base / "network-data/caddy/pki/authorities/local/root.crt"
        assert cert.is_file(), "private CA missing"

        def read(authorized, method="GET", path="/"):
            tls = ssl.create_default_context(cafile=str(cert))
            with closing(http.client.HTTPSConnection(ip, 8443, context=tls, timeout=10)) as c:
                c.sock = tls.wrap_socket(
                    socket.create_connection(("127.0.0.1", 8443), timeout=10), server_hostname=ip
                )
                headers = {
                    "Host": http_host,
                    "X-Pocket-User": "pocket",
                    "X-Pocket-Relay": "invalid",
                    "Origin": "https://" + http_host,
                    "Content-Type": "application/jose",
                }
                if authorized:
                    headers["Authorization"] = (
                        "Basic " + base64.b64encode(("pocket:" + password).encode()).decode()
                    )
                c.request(method, path, "begin" if method == "POST" else None, headers=headers)
                response = c.getresponse()
                body = response.read()
                assert secret.encode() not in body and password.encode() not in body
                return response.status, body

        assert read(False)[0] == 401
        assert read(False, "POST", "/trial")[0] == 401
        web = read(True)
        assert web[0] == 200 and b"omp-terminal" in web[1], web[0]
        status, body = read(True, "POST", "/trial")
        assert status == 200 and json.loads(body)["host"] == http_host
        assert read(True, "POST", "/v1")[0] == 401
        assert code.returncode == 0, "certificate or login check failed"
        print(
            "PASS private LAN authentication, verified TLS certificate, device challenge, separate controller API and exact host allowlist"
        )
    finally:
        if running:
            test.run_cli("stop")
        test.doCleanups()


if __name__ == "__main__":
    assert len(sys.argv) == 2
    verify(sys.argv[1])
