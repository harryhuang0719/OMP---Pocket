"""Offline regressions for snapshot checks. No real credentials or user config."""
import importlib.util
import io
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

script = Path(__file__).resolve().parents[1] / "scripts/check-public.py"
spec = importlib.util.spec_from_file_location("public_check", script)
scan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scan)


def package(*entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as out:
        for name in scan.ROOT_FILES:
            fixed = {"package.json": '{"version": "3.4.5"}'}.get(name, "fixture")
            out.writestr("sample/" + name, (scan.ROOT / name).read_bytes() if name.endswith(".heic") else fixed)
        for name, value in entries:
            out.writestr(name, value)
    buf.seek(0)
    return buf


class Distribution(unittest.TestCase):
    def test_local_words_and_percent_encoding(self):
        marker = "temporary" + "-lab-name"
        for text in [marker.upper(), marker.replace("-", "%2D"), marker]:
            self.assertIn("operator deny list", list(scan.issues("README.md", text.encode(), (marker,))))
        self.assertIn("operator deny list", list(scan.issues(marker + ".md", b"", (marker,))))

    def test_only_the_reviewed_linux_probe_and_fixed_vm_paths_are_allowed(self):
        home = b"/home/"
        probe = (script.parent / "probe.heic").read_bytes()
        for prefix in ("", "sample/"):
            self.assertFalse(list(scan.issues(prefix + "scripts/probe.heic", probe)))
            self.assertTrue(list(scan.issues(prefix + "scripts/probe.heic", probe + b"x")))
            self.assertTrue(list(scan.issues(prefix + "scripts/another.heic", probe)))
            self.assertFalse(list(scan.issues(prefix + "tests/linux_cli.py", home + b"opk/")))
            self.assertTrue(list(scan.issues(prefix + "tests/linux_cli.py", home + b"opk-other/")))
            self.assertTrue(list(scan.issues(prefix + "docs/guide.md", home + b"opk/")))
            self.assertTrue(list(scan.issues(prefix + "tests/linux_cli.py", home + b"someone/")))
            self.assertTrue(list(scan.issues(prefix + "src/collab.ts", home + b"linuxbrew/.config/")))
            self.assertTrue(list(scan.issues(prefix + "tests/linux_cli.py", b"user@" + b"1001.service")))

    def test_no_accidental_data(self):
        for name in [".config/app/settings.json", "nested/.env.local", "device.json",
                     "user/Pocket-Out/result.csv", "intake-v1.json", "materials-v1/notes.txt",
                     "OMP-Pocket-Inbox/personal.txt", "shelf.sqlite-wal", "private/key.pem", "profile.sqlite", "a.log",
                     # Another program's own records, and the switch that says where they are.
                     "home/.codex/config.toml", ".codex/state_5.sqlite", "config/codex.json",
                     "config/codex-send.enabled"]:
            self.assertTrue(list(scan.issues(name, b"")), name)
        for text in ["name@" + "personal.org", "aud=" + "a" * 64, "/Users/" + "someone/file",
                     "https://user:" + "pass" + "@service.invalid/", "eyJ" + "a" * 83]:
            self.assertTrue(list(scan.issues("sample.txt", text.encode())))
        self.assertFalse(list(scan.issues("sample.txt", b"person@example.com /Users/alex/")))

    def test_reject_non_files_and_unsafe_archives(self):
        link = zipfile.ZipInfo("sample/link")
        link.external_attr = 0o120777 << 16
        for filename in ["sample/../x", "/absolute", "sample\\tricky", "sample/readme.MD", link]:
            with self.assertRaises(ValueError):
                scan.audit(scan.archived(package((filename, "fixture"))))
        self.assertTrue(scan.audit([])[1])
        self.assertTrue(scan.audit(scan.archived(package(("sample/.env", ""))))[1])
        self.assertFalse(scan.audit(scan.archived(package()))[1])

    def test_install_steps_name_the_version_that_is_released(self):
        def found(path, text):
            return [what for _, what in scan.audit(scan.archived(package(("sample/" + path, text))))[1]]

        steps = [
            "gh release download v{0} \\\n  -p OMP-Pocket-{0}.zip \\",
            "https://example.com/owner/app/releases/download/v{0}/SHA256SUMS",
            "https://example.com/owner/app/releases/tag/v{0}",
            "sha256sum -c SHA256SUMS && unzip -tq OMP-Pocket-{0}.zip",
            "unzip -nq a.zip -d ~/pocket-update-{0}",
            "See `OMP Pocket {0}` before you go on.",
            "Open `/health`. Web and Host both show `{0}`.",
            "| Version | {0} · `v{0}` |",
        ]
        for text in steps:
            self.assertEqual(found("docs/GUIDE.md", text.format("3.4.4")), ["old version in the steps"], text)
            self.assertEqual(found("docs/GUIDE.md", text.format("3.4.5")), [], text)
        # What came with an earlier version, the versions of other programs and the history stay as they are.
        self.assertEqual(found("docs/GUIDE.md", "3.4.4 and later need Bun `1.4.5`. v2.2.2 was tested on WSL2."), [])
        self.assertEqual(found("docs/RELEASE.md", steps[0].format("3.4.4")), [])
        self.assertEqual(found("tests/sample.py", steps[0].format("3.4.4")), [])

    def test_v2_host_state_stays_out_of_source(self):
        for filename in ("tasks-v2.sealed", "relay-v2.key.tmp", "hosts-v2.json", "private.caddy",
                         "version-backup.json", "network-data/index", "gateway.secret"):
            with self.subTest(path=filename):
                self.assertTrue(list(scan.issues("local/" + filename, b"fixture")))

    def test_reject_unreviewed_image_chunks_and_extra_bytes(self):
        blob = (scan.ROOT / "web/omp/favicon-180x180.png").read_bytes()
        self.assertEqual(scan.image_format(blob), "png")
        self.assertIsNone(scan.image_format(blob + b"appended"))
        self.assertIsNone(scan.image_format(blob[:8] + (0).to_bytes(4, "big") + b"eXIf" + blob[8:]))
        self.assertTrue(list(scan.issues("a.webp", b"not an image")))

    def test_scan_index_even_after_working_copy_is_fixed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            subprocess.run(["git", "init", "--quiet"], cwd=root, check=True)
            source = root / "README.md"
            source.write_text("staged value")
            subprocess.run(["git", "add", "README.md"], cwd=root, check=True)
            source.write_text("new value")
            self.assertEqual(list(scan.indexed(root)), [("README.md", b"staged value")])


if __name__ == "__main__":
    unittest.main()
