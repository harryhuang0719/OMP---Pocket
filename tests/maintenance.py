"""Only generated directories and release archives. No network or real installs."""

import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess as sp
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP / "scripts"))
import hosts
import installer
import network
import selfhost
import updates


class Maintenance(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()

    def files(self, version="2.0.0", app_id="test"):
        return {
            "omp-pocket": b"#!/bin/sh\necho version",
            "package.json": json.dumps({"version": version}).encode(),
            "macos/Info.plist": plistlib.dumps(
                {"CFBundleShortVersionString": version, "CFBundleIdentifier": app_id}
            ),
        }

    def bundle(self, version="2.0.0", extra=None):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as out:
            for name, raw in self.files(version).items():
                entry = zipfile.ZipInfo("omp-pocket/" + name)
                entry.external_attr = (0o100755 if name == "omp-pocket" else 0o100644) << 16
                out.writestr(entry, raw)
            if extra:
                out.writestr(extra, b"unrelated")
        data.seek(0)
        return data

    def test_edition_and_safe_unpack(self):
        updates.unpack(self.bundle(), self.root / "fresh")
        self.assertEqual(updates.guard(self.root / "fresh"), ("2.0.0", "test"))
        for i, path in enumerate(
            [
                "/root/log",
                "omp-pocket/../other",
                "also/file",
                "omp-pocket/.git/HEAD",
                "omp-pocket/node_modules/postinstall",
            ]
        ):
            with self.assertRaises(ValueError):
                updates.unpack(self.bundle(extra=path), self.root / f"bad-{i}")
        entry = zipfile.ZipInfo("omp-pocket/alias")
        entry.external_attr = 0o120777 << 16
        with self.assertRaises(ValueError):
            updates.unpack(self.bundle(extra=entry), self.root / "link")
        (self.root / "fresh/.git").mkdir()
        with self.assertRaises(ValueError):
            updates.guard(self.root / "fresh")

    def test_release_identity_and_checksum(self):
        version = "2.0.0"
        name = f"OMP-Pocket-{version}.zip"
        raw = self.bundle().getvalue()
        checks = (hashlib.sha256(raw).hexdigest() + "  " + name + "\n").encode()
        sources = {name: raw, "SHA256SUMS": checks}
        record = {
            "tag_name": "v" + version,
            "assets": [
                dict(name=k, digest="sha256:" + hashlib.sha256(v).hexdigest(), size=len(v))
                for k, v in sources.items()
            ],
        }
        tag, assets = updates.inspect_release(record)
        with self.assertRaises(ValueError):
            updates.inspect_release(dict(record, draft=True))
        with self.assertRaises(ValueError):
            updates.inspect_release(dict(record, prerelease=True))
        with self.assertRaises(ValueError):
            updates.inspect_release(dict(record, tag_name="2.0"))
        with self.assertRaises(ValueError):
            updates.inspect_release(dict(record, assets=record["assets"][:1]))
        with self.assertRaises(ValueError):
            updates.number("1.0.0-beta.1")

        def get(url, path, size, digest):
            path.write_bytes(sources[path.name])

        with patch.object(updates, "download", get):
            self.assertEqual(updates.fetch("owner/project", False, tag, assets, self.root).read_bytes(), raw)
            sources[name] = b"bad" + raw[3:]
            with self.assertRaises(ValueError):
                updates.fetch("owner/project", False, tag, assets, self.root)

    def test_upgrade_backup_rollback_and_failed_activation(self):
        path = self.root / "app"
        candidate = self.root / "new"
        data = self.root / "per-user"
        data.mkdir()
        x = data / "identity"
        x.write_text("unchanged")
        updates.unpack(self.bundle("1.11.0"), path)
        updates.unpack(self.bundle(), candidate)
        record = data / "backup.json"

        def failed():
            if updates.identity(path)[0] == "2.0.0":
                raise RuntimeError("test")

        with patch.object(selfhost, "connected", lambda _: False):
            with self.assertRaises(RuntimeError):
                updates.exchange(path, candidate, record, True, failed)
        self.assertEqual(updates.identity(path)[0], "1.11.0")
        self.assertFalse(record.exists())
        old = updates.exchange(path, candidate, record, True, lambda: None)
        self.assertEqual(updates.identity(path)[0], "2.0.0")
        self.assertEqual(updates.fingerprint(old), json.loads(record.read_text())["hash"])
        newer = updates.exchange(path, old, record, False, lambda: None)
        self.assertEqual(updates.identity(path)[0], "1.11.0")
        self.assertEqual(updates.identity(newer)[0], "2.0.0")
        self.assertEqual(x.read_text(), "unchanged")
        (newer / "extra").write_text("unexpected")
        self.assertNotEqual(updates.fingerprint(newer), json.loads(record.read_text())["hash"])

    def test_cached_files_stay_untouched_and_unsafe_backup_never_stops_host(self):
        source = self.root / "app"
        updates.unpack(self.bundle("1.11.0"), source)
        candidate = self.root / "next"
        updates.unpack(self.bundle(), candidate)
        cache = self.root / "cache-tool"
        cache.write_bytes(b"test")
        cache.chmod(0o777)
        modules = source / "node_modules"
        modules.mkdir()
        binary = modules / "tool"
        os.link(cache, binary)
        called = []
        with self.assertRaises(ValueError):
            updates.exchange(
                source,
                candidate,
                self.root / "record",
                True,
                lambda: called.append("start"),
                lambda: called.append("stop"),
            )
        self.assertEqual(called, [])
        installer.secure_dependencies(source)
        self.assertEqual(cache.stat().st_mode & 0o777, 0o777)
        self.assertNotEqual(binary.stat().st_ino, cache.stat().st_ino)
        self.assertEqual(binary.read_bytes(), cache.read_bytes())
        self.assertEqual(binary.stat().st_mode & 0o777, 0o700)
        self.assertEqual(modules.stat().st_mode & 0o777, 0o700)
        checks = updates.fingerprint(source)
        binary.write_bytes(b"changed")
        self.assertNotEqual(checks, updates.fingerprint(source))
        (modules / "unsafe").symlink_to(self.root)
        with self.assertRaises(ValueError):
            installer.secure_dependencies(source)

    def test_backup_write_failure_rolls_back_before_start_and_failed_rename_restarts(self):
        source = self.root / "app"
        next_dir = self.root / "next"
        updates.unpack(self.bundle("1.11.0"), source)
        updates.unpack(self.bundle(), next_dir)
        record = self.root / "old.json"
        record.write_text("original")
        for op in ("rename", "record"):
            calls = []
            actual = (
                patch.object(os, "rename", side_effect=OSError("test"))
                if op == "rename"
                else patch.object(selfhost, "replace", side_effect=OSError("test"))
            )
            with actual, patch.object(selfhost, "connected", lambda _: False):
                with self.assertRaises(OSError):
                    updates.exchange(
                        source,
                        next_dir,
                        record,
                        True,
                        lambda: calls.append("start " + updates.identity(source)[0]),
                        lambda: calls.append("stop"),
                    )
            self.assertEqual(calls, ["stop", "start 1.11.0"])
            self.assertEqual(record.read_text(), "original")
            self.assertTrue(next_dir.exists())

    def test_operators_are_local_and_explicit(self):
        own = "https://console.example.test"
        host = "https://computer.example.test"
        hosts.configure(self.root, own, ["add", host, "Desk"])
        f = self.root / "hosts-v2.json"
        self.assertFalse(f.stat().st_mode & 0o077)
        self.assertEqual(hosts.load(f)["allowed"], [])
        hosts.configure(self.root, own, ["allow", host])
        hosts.configure(self.root, own, ["remove", host])
        self.assertEqual(hosts.load(f)["allowed"], [host])
        hosts.configure(self.root, own, ["deny", host])
        self.assertEqual(hosts.load(f)["allowed"], [])
        for x in [
            own,
            own + "/",
            "https://*.example.test",
            "http://computer.example.test",
            "https://desk.example.test:7000",
            "https://desk.example.test/pocket",
            "https://user@example.test",
            "https://office.example.test?k=1",
            "https://127.0.0.1:8443",
        ]:
            with self.assertRaises(ValueError):
                hosts.configure(self.root, own, ["add", x, "No"])
        f.chmod(0o644)
        with self.assertRaises(ValueError):
            hosts.load(f)

    def test_private_network_is_opt_in_and_fails_closed(self):
        for ip in (
            "0.0.0.0",
            "127.0.0.1",
            "::1",
            "192.168.1.1;",
            "255.255.255.255",
            "203.0.113.7",
            "192.168.025.1",
            "100.128.0.1",
        ):
            with self.assertRaises(ValueError):
                network.address(ip)
        for ip in ("192.168.0.45", "10.1.2.3", "100.97.1.1", "172.31.22.70"):
            data = {
                "network": "private",
                "site": {"host": ip + ":8443"},
                "discoverMac": False,
                "relayPort": 17864,
            }
            self.assertEqual(selfhost.validate(data), data)
            with self.assertRaises(ValueError):
                selfhost.validate(dict(data, identity={}))
        with self.assertRaises(ValueError):
            network.proxy_document("192.168.0.2", "invalid", "unused", self.root / "test")
        with self.assertRaises(ValueError):
            network.validate(dict(data, relayPort=8443))

    def test_installer_pins_all_supported_platforms_and_does_not_reinstall(self):
        for key in ["darwin-arm64", "linux-arm64", "linux-x64"]:
            for info in installer.TOOLS.values():
                asset = info["platforms"][key]
                self.assertRegex(asset["sha256"], r"^[a-f0-9]{64}$")
                self.assertGreater(asset["size"], 2048)
        with (
            patch.object(installer, "present", lambda n: True),
            patch.object(installer, "download", side_effect=AssertionError),
        ):
            for name in installer.TOOLS:
                installer.install_one(name)
        with (
            patch.object(sys.stdin, "isatty", lambda: True),
            patch.object(selfhost, "other_installation", lambda: True),
        ):
            with self.assertRaises(ValueError):
                installer.install([])
            with self.assertRaises(ValueError):
                network.setup()


if __name__ == "__main__":
    unittest.main()
