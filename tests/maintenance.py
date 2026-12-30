"""Only generated directories and release archives. No network or real installs."""

import ast
import contextlib
import errno
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess as sp
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from urllib.error import URLError

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP / "scripts"))
import hosts
import installer
import network
import selfhost
import updates


# The command line shows no more than this of an error.
SHOWN = int(re.search(r"safe\(e\)\[:(\d+)\]", (APP / "scripts/pocket.py").read_text(encoding="utf-8"))[1])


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

    def test_every_place_shows_the_version_of_the_package(self):
        version, _ = updates.identity(APP)  # the updater refuses a package whose menu app has another version
        self.assertIn(f'" · {version}"', (APP / "web/viewport.ts").read_text(encoding="utf-8"))
        for page in ("Open Pocket.html", "进入手机终端.html"):
            self.assertIn(f"<small>OMP Pocket {version} · ", (APP / page).read_text(encoding="utf-8"), page)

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

        with patch.multiple(selfhost, LANGUAGE="zh", connected=lambda _: False):
            with self.assertRaisesRegex(ValueError, "已换回 1.11.0"):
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

    def test_update_clears_interrupted_downloads_and_only_names_older_copies(self):
        app, config, outside = (self.root / n for n in ("omp-pocket", "config", "outside"))
        config.mkdir(mode=0o700)
        outside.mkdir()
        (outside / "note").write_text("mine")
        updates.unpack(self.bundle("1.11.0"), app)
        stale = self.root / ".pocket-update-ab_12xyz"
        (stale / "candidate").mkdir(parents=True)
        for name in ("OMP-Pocket-2.0.0.zip", "SHA256SUMS"):
            (stale / name).write_text("x")
        # An older copy may hold a file of the owner, and a name alone proves nothing.
        older = ".omp-pocket.previous-" + "a" * 12
        others = [
            older,
            ".other.previous-" + "a" * 12,
            ".omp-pocket.previous-notes",
            ".pocket-update-",
            ".pocket-update-personal",
            "omp-pocket-data",
        ]
        for name in others:
            (self.root / name).mkdir()
            (self.root / name / "file").write_text("x")
        link = self.root / (".omp-pocket.previous-" + "b" * 12)
        link.symlink_to(outside)

        def release(version):
            def fetch(_repo, _private, _version, _assets, folder):
                archive = folder / "app.zip"
                archive.write_bytes(self.bundle(version).read())
                return archive

            return (
                patch.object(updates, "latest", lambda *_: (version, {})),
                patch.object(updates, "fetch", fetch),
                patch.object(updates.sp, "run", lambda *_, cwd, **__: (cwd / "node_modules").mkdir()),
                patch.object(updates.sp, "check_output", lambda *_, cwd, **__: "OMP Pocket " + updates.identity(cwd)[0]),
            )

        with (
            patch.multiple(
                selfhost,
                APP=app,
                ROOT=config,
                HOME=self.root / "home",
                LANGUAGE="zh",
                other_installation=lambda: False,
                read=lambda: None,
                tool=lambda _: "bun",
                connected=lambda _: False,
                starting=lambda _: [],
            ),
            patch.object(updates.sys.stdin, "isatty", lambda: True),
            patch("builtins.input", lambda _: "yes"),
            contextlib.redirect_stdout(io.StringIO()) as told,
        ):
            for args, version, kept in (
                ([], "2.0.0", "1.11.0"),
                ([], "2.1.0", "2.0.0"),
                (["--rollback"], "2.0.0", "2.1.0"),
            ):
                (app / "node_modules").mkdir(exist_ok=True)
                os.chdir(app / "macos" if args else app)
                with contextlib.ExitStack() as stack:
                    for item in release("2.1.0" if version == "2.1.0" else "2.0.0"):
                        stack.enter_context(item)
                    self.assertEqual(updates.update(args, "owner/project", False, lambda: {}), 0)
                self.assertEqual(updates.identity(app)[0], version)
                name = json.loads((config / "version-backup.json").read_text())["name"]
                self.assertEqual(updates.identity(self.root / name)[0], kept)
                # The latest one can be switched back to. The others are listed once, by their full path.
                lines = told.getvalue().splitlines()
                told.seek(0)
                told.truncate()
                self.assertTrue(any(line.endswith(str(self.root / name)) for line in lines))
                # The terminal moved away with the old folder, and nothing runs that wasn't running before.
                self.assertIn(f"这个终端窗口还在旧程序的文件夹里。先运行 cd {app}，再用其他命令。", lines)
                self.assertIn("Pocket 没有在运行。先进入新文件夹，再运行 ./omp-pocket start。", lines)
                copies = sorted(self.root.glob(".omp-pocket.previous-" + "[0-9a-f]" * 12))
                self.assertIn(older, [p.name for p in copies])
                self.assertEqual(
                    [line.strip() for line in lines if line.startswith("  ")],
                    [str(p) for p in copies if p.name != name and not p.is_symlink()],
                )
        self.assertFalse(stale.exists())
        for name in others:
            self.assertEqual((self.root / name / "file").read_text(), "x")
        self.assertTrue(link.is_symlink())
        self.assertEqual((outside / "note").read_text(), "mine")
        self.assertEqual([p.name for p in self.root.glob(".pocket-update-?*")], [".pocket-update-personal"])

    def test_only_a_service_that_does_not_answer_is_a_failed_update(self):
        app, config = self.root / "omp-pocket", self.root / "config"
        config.mkdir(mode=0o700)
        updates.unpack(self.bundle("1.11.0"), app)
        (app / "node_modules").mkdir()
        up, broken, starts = [True], [], []

        def run(argv, cwd, check, **_):
            if argv[-1] != "start":
                (cwd / "node_modules").mkdir()
                return None
            starts.append(updates.identity(cwd)[0])
            up[0] = starts[-1] not in broken
            done = sp.CompletedProcess(argv, 1)  # it also ends with 1 while the tunnel is still connecting
            if check:
                done.check_returncode()
            return done

        def fetch(_repo, _private, version, _assets, folder):
            archive = folder / "app.zip"
            archive.write_bytes(self.bundle(version).read())
            return archive

        def update(version):
            with patch.object(updates, "latest", lambda *_: (version, {})):
                return updates.update([], "owner/project", False, lambda: {})

        with (
            patch.multiple(
                selfhost,
                APP=app,
                ROOT=config,
                HOME=self.root / "home",
                LANGUAGE="zh",
                other_installation=lambda: False,
                read=lambda: None,
                tool=lambda _: "bun",
                connected=lambda path: path == selfhost.CONTROL and up[0],
                starting=lambda _: [],
                halt=lambda _: up.clear() or up.append(False),
            ),
            patch.object(updates, "fetch", fetch),
            patch.object(updates.sp, "run", run),
            patch.object(updates.sp, "check_output", lambda *_, cwd, **__: "OMP Pocket " + updates.identity(cwd)[0]),
            patch.object(updates.sys.stdin, "isatty", lambda: True),
            patch("builtins.input", lambda _: "yes"),
            contextlib.redirect_stdout(io.StringIO()) as told,
        ):
            gone = self.root / "gone"  # the terminal's own folder may have been deleted since
            gone.mkdir()
            os.chdir(gone)
            gone.rmdir()
            self.assertEqual(update("2.0.0"), 0)
            self.assertIn("已切换。", told.getvalue())
            for hint in ("旧程序的文件夹", "没有在运行"):  # called from elsewhere, and it runs again
                self.assertNotIn(hint, told.getvalue())
            self.assertEqual((updates.identity(app)[0], starts, up), ("2.0.0", ["2.0.0"], [True]))
            broken.append("2.1.0")
            with self.assertRaisesRegex(ValueError, "^2.1.0 没有启动，已换回 2.0.0 并重新启动。$"):
                update("2.1.0")
            self.assertEqual((updates.identity(app)[0], starts[1:], up), ("2.0.0", ["2.1.0", "2.0.0"], [True]))
            broken.append("2.0.0")  # and when the old one doesn't come back either
            with self.assertRaisesRegex(ValueError, "^Pocket 没有启动。"):
                update("2.1.0")
            self.assertEqual((updates.identity(app)[0], up), ("2.0.0", [False]))

    def test_nothing_starts_in_a_folder_that_is_being_replaced(self):
        app, config = self.root / "omp-pocket", self.root / "config"
        config.mkdir(mode=0o700)
        updates.unpack(self.bundle("1.11.0"), app)
        (app / "node_modules").mkdir()
        up, broken, seen, slow, leaving = [True], set(), [], [], []  # `slow`: those that do not answer yet

        def free():
            with open(config / "operator.lock", "a") as other:
                try:
                    fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return True
                except BlockingIOError:
                    return False

        def run(argv, cwd, **_):
            if argv[-1] != "start":
                (cwd / "node_modules").mkdir()
                return None
            seen.append(("start " + updates.identity(cwd)[0], free()))
            version = updates.identity(cwd)[0]
            if version == "2.1.0" and version not in broken:
                slow.append(4711)
            up[0] = not slow and version not in broken
            return sp.CompletedProcess(argv, 0 if up[0] else 1)

        def fetch(_repo, _private, version, _assets, folder):
            archive = folder / "app.zip"
            archive.write_bytes(self.bundle(version).read())
            return archive

        def halt(_api):
            seen.append(("stop", free()))
            up[0] = False

        rename = os.rename

        def moved(a, b):
            seen.append(("move", free()))
            rename(a, b)

        with (
            patch.multiple(
                selfhost,
                APP=app,
                ROOT=config,
                HOME=self.root / "home",
                LANGUAGE="zh",
                other_installation=lambda: False,
                read=lambda: None,
                tool=lambda _: "bun",
                connected=lambda path: path == selfhost.CONTROL and up[0],
                starting=lambda _: leaving + slow,
                halt=halt,
            ),
            patch.object(updates, "latest", lambda *_: ("2.0.0", {})),
            patch.object(updates, "fetch", fetch),
            patch.object(updates, "WAIT", 0.3),
            patch.object(os, "rename", moved),
            patch.object(updates.sp, "run", run),
            patch.object(updates.sp, "check_output", lambda *_, cwd, **__: "OMP Pocket " + updates.identity(cwd)[0]),
            patch.object(updates.sys.stdin, "isatty", lambda: True),
            patch("builtins.input", lambda _: "yes"),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            # Another start is under way. The update waits a little, then leaves everything as it is.
            with open(config / "operator.lock", "a") as other:
                fcntl.flock(other, fcntl.LOCK_EX)
                with self.assertRaises(selfhost.Busy):
                    updates.update([], "owner/project", False, lambda: {})
            self.assertEqual((updates.identity(app)[0], up, seen), ("1.11.0", [True], []))
            # The new version does not start. Its folder goes away again with no start in between.
            broken.add("2.0.0")
            with self.assertRaisesRegex(ValueError, "已换回 1.11.0"):
                updates.update([], "owner/project", False, lambda: {})
            self.assertEqual(
                seen,
                [("stop", False), ("move", False), ("move", False), ("start 2.0.0", True)]
                + [("move", False), ("move", False), ("start 1.11.0", True)],
            )
            seen.clear()
            broken.clear()
            self.assertEqual(updates.update([], "owner/project", False, lambda: {}), 0)
            self.assertEqual(seen, [("stop", False), ("move", False), ("move", False), ("start 2.0.0", True)])
            # The old service has closed its sockets and is still on its way out. That is no sign of the new one.
            seen.clear()
            broken.add("2.1.0")
            leaving.append(4710)
            with patch.object(updates, "latest", lambda *_: ("2.1.0", {})), self.assertRaisesRegex(ValueError, "已换回 2.0.0"):
                updates.update([], "owner/project", False, lambda: {})
            self.assertEqual(updates.identity(app)[0], "2.0.0")
            broken.clear()
            # The new version takes longer than a start waits. It runs in its folder, so that stays.
            seen.clear()
            still = re.escape(selfhost.STILL_STARTING)
            with patch.object(updates, "latest", lambda *_: ("2.1.0", {})), self.assertRaisesRegex(ValueError, still):
                updates.update([], "owner/project", False, lambda: {})
            self.assertEqual(seen, [("stop", False), ("move", False), ("move", False), ("start 2.1.0", True)])
            self.assertEqual(updates.identity(app)[0], "2.1.0")
            # And one that systemd has only just started does not answer yet either.
            seen.clear()
            with patch.object(updates, "latest", lambda *_: ("2.2.0", {})), self.assertRaisesRegex(ValueError, still):
                updates.update([], "owner/project", False, lambda: {})
            self.assertEqual((updates.identity(app)[0], seen), ("2.1.0", []))
            # One that was stopped a moment ago is waited for.
            left = iter([[4710], [4710]])
            with (
                patch.object(updates, "latest", lambda *_: ("2.2.0", {})),
                patch.object(selfhost, "starting", lambda _: next(left, [])),
            ):
                self.assertEqual(updates.update([], "owner/project", False, lambda: {}), 0)
            self.assertEqual((updates.identity(app)[0], seen), ("2.2.0", [("move", False), ("move", False)]))
        self.assertTrue(free())

    def test_the_lock_ends_when_the_service_takes_the_place_of_its_start(self):
        config = self.root / "config"
        config.mkdir(mode=0o700)
        code = """import os, pathlib, sys
sys.path.insert(0, sys.argv[1])
import selfhost
selfhost.ROOT, selfhost.other_installation = pathlib.Path(sys.argv[2]), lambda: False
with selfhost.locked():
    print("locked", flush=True)
    sys.stdin.readline()
    os.execve("/bin/sleep", ["sleep", "30"], {})
"""
        start = sp.Popen([sys.executable, "-I", "-c", code, str(APP / "scripts"), str(config)], stdin=sp.PIPE, stdout=sp.PIPE, text=True)
        try:
            self.assertEqual(start.stdout.readline(), "locked\n")
            with open(config / "operator.lock", "a") as lock:
                with self.assertRaises(selfhost.Busy):
                    selfhost.take(lock)
                print(file=start.stdin, flush=True)
                selfhost.take(lock, 10)
            self.assertEqual(start.poll(), None)
        finally:
            start.kill()
            start.communicate()

    def test_a_service_that_does_not_answer_yet_is_seen(self):
        app, other = self.root / "omp-pocket", self.root / "omp-pocket-2"
        for folder in (app, other):
            (folder / "scripts").mkdir(parents=True)
            (folder / "scripts/live.ts").write_text("sleep 30\nexit 0\n")
        (self.root / "bun").write_text('#!/bin/sh\nsleep 30\nexit 0\n')
        (self.root / "bun").chmod(0o700)
        self.assertEqual(selfhost.starting(app), [])
        service = sp.Popen([str(self.root / "bun"), "--no-env-file", str(other / "scripts/live.ts")])
        reader = sp.Popen(["/usr/bin/tail", "-f", str(app / "scripts/live.ts")], stdout=sp.DEVNULL)  # Not a service.
        try:
            for _ in range(50):
                if selfhost.starting(other):
                    break
                time.sleep(0.1)
            self.assertEqual((selfhost.starting(app), selfhost.starting(other)), ([], [service.pid]))
        finally:
            sp.run(["/usr/bin/pkill", "-P", str(service.pid)], check=False)
            for process in (service, reader):
                process.kill()
                process.wait()
        self.assertEqual(selfhost.starting(other), [])

    def test_what_stops_an_update_is_named_and_nothing_has_changed(self):
        app, config = self.root / "omp-pocket", self.root / "config"
        config.mkdir()
        updates.unpack(self.bundle("1.11.0"), app)
        (app / "node_modules").mkdir()
        before, status, answer = updates.fingerprint(app), {}, ["y"]

        def fetch(_repo, _private, version, _assets, folder):
            archive = folder / "app.zip"
            archive.write_bytes(self.bundle(version).read())
            return archive

        def run(argv, cwd, **_):
            (cwd / "node_modules").mkdir()

        def fails(error):
            return lambda *_, **__: (_ for _ in ()).throw(error)

        def update(private=False, *args):
            return updates.update(list(args), "owner/project", private, lambda: status)

        record, kept = config / "version-backup.json", ".omp-pocket.previous-" + "a" * 12
        no_network, no_space = URLError("offline"), OSError(errno.ENOSPC, "full")
        refused = sp.CalledProcessError(1, "tool")
        for language in ("zh", "en"):
            with (
                patch.multiple(
                    selfhost,
                    APP=app,
                    ROOT=config,
                    HOME=self.root / "home",
                    LANGUAGE=language,
                    other_installation=lambda: False,
                    read=lambda: None,
                    tool=lambda _: "tool",
                    connected=lambda path: path == selfhost.CONTROL,
                ),
                patch.object(updates, "latest", lambda *_: ("2.0.0", {})),
                patch.object(updates, "fetch", fetch),
                patch.object(updates.sp, "run", run),
                patch.object(updates.sp, "check_output", lambda *_, cwd, **__: "OMP Pocket " + updates.identity(cwd)[0]),
                patch.object(updates.sys.stdin, "isatty", lambda: True),
                patch("builtins.input", lambda _: answer[0]),
                contextlib.redirect_stdout(io.StringIO()) as told,
            ):
                for where, name, error, private, zh, en in (
                    (updates, "latest", no_network, False, "GitHub", "GitHub"),
                    (updates, "latest", refused, True, "gh auth status", "gh auth status"),
                    (updates, "fetch", no_network, False, "网络和磁盘空间", "network and disk space"),
                    (updates, "unpack", no_space, False, "网络和磁盘空间", "network and disk space"),
                    (updates.sp, "run", refused, False, "网络和磁盘空间", "network and disk space"),
                ):
                    with (
                        self.subTest(name=name, error=error, language=language),
                        patch.object(where, name, fails(error)),
                        self.assertRaisesRegex(ValueError, zh if language == "zh" else en) as caught,
                    ):
                        update(private)
                    self.assertLessEqual(len(str(caught.exception)), SHOWN)
                for busy, command in (({"live": [{}]}, "stop"), ({"live": [{}], "pending": "ABCD1234"}, "reject")):
                    status.update(busy)
                    with self.assertRaisesRegex(ValueError, r"\./omp-pocket " + command) as caught:
                        update()
                    self.assertLessEqual(len(str(caught.exception)), SHOWN)
                    status.clear()
                with (config / "update.lock").open("w") as other:
                    fcntl.flock(other, fcntl.LOCK_EX)
                    with self.assertRaisesRegex(ValueError, "另一个更新" if language == "zh" else "Another update") as caught:
                        update()
                    self.assertLessEqual(len(str(caught.exception)), SHOWN)
                for state, zh, en in (
                    ("never updated", "没有保留上一版", "No earlier version was kept"),
                    ("deleted", "不在了：" + kept, "is gone: " + kept),
                    ("changed", "被改动过", "was changed"),
                    ("half deleted", "被改动过", "was changed"),
                    ("another place", "没有对应的备份", "No matching backup"),
                ):
                    if state != "never updated":
                        where = str(app) if state != "another place" else "/elsewhere/omp-pocket"
                        record.write_text(json.dumps({"app": where, "name": kept, "version": "1.10.0", "hash": "0"}))
                        record.chmod(0o600)
                    if state == "changed":
                        updates.unpack(self.bundle("1.10.0"), self.root / kept)
                    elif state == "half deleted":
                        (self.root / kept / "package.json").unlink()
                    with (
                        self.subTest(state=state, language=language),
                        self.assertRaisesRegex(ValueError, zh if language == "zh" else en) as caught,
                    ):
                        update(False, "--rollback")
                    self.assertLessEqual(len(str(caught.exception)), SHOWN)
                shutil.rmtree(self.root / kept)
                record.unlink()
                self.assertEqual(update(), 1)
                self.assertTrue(told.getvalue().endswith("已取消，没有改动。\n" if language == "zh" else "Canceled. Nothing changed.\n"))
        self.assertEqual(updates.fingerprint(app), before)
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ["config", "omp-pocket"])

    def test_a_refused_stop_names_everything_that_can_keep_pocket_running(self):
        def api(*_, **__):
            raise ValueError("busy")

        for language, words in (
            ("zh", ("任务", "审批", "待发消息", "草稿", "上传", "语音转写", "./omp-pocket pair", "./omp-pocket reject")),
            ("en", ("tasks", "approvals", "queued", "drafts", "uploads", "transcription", "./omp-pocket pair", "./omp-pocket reject")),
        ):
            with (
                patch.multiple(
                    selfhost, LANGUAGE=language, read=lambda: {}, connected=lambda _: True, locked=contextlib.nullcontext
                ),
                self.assertRaises(ValueError) as caught,
            ):
                selfhost.manage("stop", api)
            for word in words:
                self.assertIn(word, str(caught.exception))
            self.assertLessEqual(len(str(caught.exception)), SHOWN)

    def test_no_error_text_is_cut_off(self):
        for path in sorted((APP / "scripts").glob("*.py")):
            for error in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if isinstance(error, ast.Raise):
                    for text in ast.walk(error):
                        if isinstance(text, ast.Constant) and isinstance(text.value, str):
                            self.assertLessEqual(len(text.value), SHOWN, f"{path.name}:{text.lineno}")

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
