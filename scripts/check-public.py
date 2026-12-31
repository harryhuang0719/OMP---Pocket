#!/usr/bin/env python3
"""Check the staged source snapshot or one distribution ZIP without printing matches.

The check is local. It does not inspect Git history, rendered pixels or a host's
configuration. Keep any installation-specific deny list outside the repository.
"""
import argparse
import base64
import binascii
import hashlib
import json
import re
import subprocess
import sys
import unicodedata
import zipfile
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
MAX_FILE = 12 * 1024**2
MAX_TOTAL = 128 * 1024**2
NAMES = re.compile(
    r"(?i)(?:^|/)(?:\.env[^/]*|\.ssh|\.config|\.cloudflared|\.local|\.git|\.omp|\.codex|\.netrc|\.npmrc|"
    r"hosts-v2\.json(?:\..*)?|version-backup\.json(?:\..*)?|private\.caddy|network-data|[^/]*-v2\.(?:key|sealed)(?:\..*)?|"
    r"node_modules|__pycache__|\.DS_Store|Pocket-Out|OMP-Pocket-Inbox|materials-v1|uploads|secrets|credentials|runtime|"
    r"id_(?:rsa|ed25519)[^/]*|connector\.ya?ml|[^/]*-token\.txt|codex-send\.enabled|(?:device|identity|settings|codex|"
    r"projects-v1|intake-v1|library-v1|sessions|daily|credentials|private-install|mcp|tunnel[^/]*)\.json(?:\..*)?|"
    r"[^/]+\.(?:token|pem|key|pfx|p12|har|sqlite\d*(?:-wal|-shm|-journal)?|db|secret|pid|log|jsonl|sock|once|bak|zip|tgz|tar|gz))"
    r"(?:/|$)"
)
PATTERNS = {
    "private key": r"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----",
    "token": r"\b(?:gh[pousr]_[\w]{32,}|github_pat_[\w]{36,}|sk-[\w-]{28,}|AKIA[A-Z0-9]{16}|"
             r"xox[baprs]-[\w-]{18,}|eyJ[\w-]{60,}={0,2}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{12,})",
    "credential assignment": r"""(?i)\b(?:password|api[_-]?key|client[_-]?secret|access[_-]?token|"""
                             r"""private[_-]?key|tunnel[_-]?token|aud|vapidprivatekey)["']?\s*[:=]\s*"""
                             r"""["']?[a-z0-9_+./=-]{28,}""",
    "credentials in URL": r"""(?i)https?://[^/\s'"]+:[^/\s'"]+@""",
    "tunnel address": r"(?i)\b[\w.-]+\.(?:trycloudflare\.com|workers\.dev)\b",
    "operator path": r"/(?:Users|home)/(?!(?:alex|example)(?:\b|/))[\w.-]+",
}
EMAIL = re.compile(r"(?i)[\w.+-]+@([\w.-]+\.[a-z]{2,12})")
# Where a page tells the reader which version to get, to check or to expect.
NUMBER = r"(\d+\.\d+\.\d+)"
STEPS = re.compile("|".join((
    rf"OMP-Pocket-{NUMBER}\.zip", rf"releases/(?:download|tag)/v{NUMBER}", rf"release download v{NUMBER}",
    rf"pocket-update-{NUMBER}", rf"OMP Pocket {NUMBER}", rf"/health`[^\n]*?`{NUMBER}`", rf"`v{NUMBER}`",
)))
CONTACT = "harryhhx@gmail.com"
# The Linux doctor decodes this tiny, fixed HEIC fixture. All other binary files
# still require explicit review. Only permit a single optional ZIP root directory.
HEIC_FIXTURE = "69872ff668058321c651d62463eb8905f95eb1c6ad302f50895a9a0f49339f6c"
ROOT_FILES = {"LICENSE", "README.md", "README.en.md", "package.json", "bun.lock", "omp-pocket",
              "Install Pocket.command", "scripts/install.html", "scripts/toolchain.json", "docs/WORKSPACE.md", "docs/WORKSPACE.en.md",
              "OMP-Pocket.html", "docs/INSTALL.md", "docs/INSTALL.en.md", "docs/LINUX.md", "docs/LINUX.en.md", "scripts/probe.heic", "SECURITY.md",
              "THIRD_PARTY_NOTICES.md", "web/omp/LICENSE"}


def identity(path):
    return unicodedata.normalize("NFC", path).casefold()


def valid_path(name):
    return (
        not any(c in name for c in "\\:")
        and all(s not in ("", ".", "..") for s in name.split("/"))
        and not any(unicodedata.category(c).startswith("C") for c in name)
    )


def indexed(root=ROOT):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.DEVNULL)
    if Path(git("rev-parse", "--show-toplevel").decode().strip()).resolve() != root:
        raise ValueError("wrong root")
    total = 0
    proc = subprocess.Popen(["git", "cat-file", "--batch"], cwd=root, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    with proc:
        try:
            for record in git("ls-files", "--stage", "-z").split(b"\0"):
                if not record:
                    continue
                header, path = record.split(b"\t", 1)
                mode, sha, stage = header.split()
                if mode not in (b"100644", b"100755") or stage != b"0":
                    raise ValueError("non-regular or unmerged entry")
                proc.stdin.write(sha + b"\n")
                proc.stdin.flush()
                actual, kind, size = proc.stdout.readline().split()
                n = int(size)
                total += n
                if actual != sha or kind != b"blob" or n > MAX_FILE or total > MAX_TOTAL:
                    raise ValueError("invalid object")
                blob = proc.stdout.read(n)
                if len(blob) != n or proc.stdout.read(1) != b"\n":
                    raise ValueError("short read")
                yield path.decode(), blob
        finally:
            proc.stdin.close()
    if proc.returncode:
        raise ValueError("git object read failed")


def archived(path):
    with zipfile.ZipFile(path) as archive:
        total = 0
        for item in archive.infolist():
            total += item.file_size
            kind = (item.external_attr >> 16) & 0o170000
            name = item.filename.removesuffix("/") if item.is_dir() else item.filename
            if not valid_path(name) or item.flag_bits & 1 or item.orig_filename != item.filename:
                raise ValueError("unsafe archive entry")
            if item.file_size > MAX_FILE or total > MAX_TOTAL:
                raise ValueError("archive above review limit")
            if item.is_dir() and kind in (0, 0o040000) and not item.file_size:
                continue
            if kind not in (0, 0o100000) or item.is_dir():
                raise ValueError("non-file in source archive")
            yield name, archive.read(item)


def image_format(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        at = 8
        while at + 12 <= len(data):
            n = int.from_bytes(data[at:at + 4], "big")
            kind = data[at + 4:at + 8]
            if kind not in {b"IHDR", b"PLTE", b"IDAT", b"IEND", b"sRGB", b"gAMA", b"cHRM", b"tRNS"}:
                return None
            end = at + n + 12
            if end > len(data) or binascii.crc32(data[at + 4:end - 4]) != int.from_bytes(data[end-4:end], "big"):
                return None
            if kind == b"IEND":
                return "png" if n == 0 and end == len(data) else None
            at = end
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        if int.from_bytes(data[4:8], "little") + 8 != len(data):
            return None
        at = 12
        while at + 8 <= len(data):
            if data[at:at + 4] not in {b"VP8 ", b"VP8L", b"VP8X", b"ALPH"}:
                return None
            n = int.from_bytes(data[at + 4:at + 8], "little")
            at += 8 + n + (n & 1)
        if at == len(data) and at > 12:
            return "webp"
    return None


def issues(path, data, extra=()):
    if not valid_path(path) or NAMES.search(path):
        yield "sensitive or unsafe path"
    if re.fullmatch(r"(?:[^/]+/)?scripts/probe\.heic", path):
        if hashlib.sha256(data).hexdigest() != HEIC_FIXTURE:
            yield "unreviewed HEIC fixture"
        text = path
    elif path.lower().endswith((".png", ".webp")):
        if image_format(data) != path.rsplit(".", 1)[1].lower():
            yield "image metadata or unknown image format"
        text = path
    else:
        try:
            text = path + "\n" + data.decode()
        except UnicodeDecodeError:
            yield "unreviewed binary"
            return
        if "\0" in text:
            yield "binary content"
        for embedded in re.findall(r"data:image/(?:png|webp);base64,([A-Za-z0-9+/=]+)", text):
            if not image_format(base64.b64decode(embedded, validate=True)):
                yield "embedded image metadata"
    plain = unquote(text)
    # Linuxbrew's standard prefix and the two disposable VM users are literals in
    # specific source files. Never exempt a general /home path or a test directory.
    fixture = re.fullmatch(r"(?:[^/]+/)?tests/(linux_cli|linux/checks)\.py", path)
    brew = re.fullmatch(r"(?:[^/]+/)?(?:src/collab|tests/linux\.test)\.ts", path)
    for what, pattern in PATTERNS.items():
        def hit(value):
            if what == "operator path":
                if fixture:
                    value = re.sub(r"/home/(opk|tester|linuxbrew)(?=[/\\\"'\s]|$)", "", value)
                elif brew:
                    value = re.sub(r"/home/(?:linuxbrew)/\.linuxbrew/bin(?=\")", "", value)
            return re.search(pattern, value)
        if hit(text) or (text != plain and hit(plain)):
            yield what
    for m in EMAIL.finditer(plain):
        if fixture and re.fullmatch(r"user@1001\.service", m.group()) and plain[m.end():].startswith("/app.slice/"):
            continue
        domain = m.group(1).lower()
        if (m.group().lower() != CONTACT and domain not in ("example.com", "example.org", "example.net")
                and not domain.endswith((".invalid", ".example", ".test"))
                and not (path.endswith("macos/build.sh") and domain == "2x.png")):
            yield "non-example email"
            break
    if extra:
        normalized = identity(plain)
        if any(term in normalized for term in extra):
            yield "operator deny list"


def outdated(version, path, data):
    """A page that sends the reader to another version than this one. The history of versions may."""
    if not re.fullmatch(r"(?:[^/]+/)?(?:README(?:\.en)?|docs/(?!RELEASE\.md)[^/]+)\.md", path):
        return False
    return any(next(filter(None, m.groups())) != version for m in STEPS.finditer(data.decode(errors="replace")))


def audit(items, extra=()):
    seen, files, failures, pages, version = set(), set(), [], [], None
    for name, data in items:
        if identity(name) in seen:
            raise ValueError("duplicate path")
        seen.add(identity(name))
        files.add(name)
        for issue in issues(name, data, extra):
            # Use ordinal numbers so paths in an untrusted ZIP cannot leak identifiers.
            failures.append((len(seen), issue))
        if name.endswith(".md"):
            pages.append((len(seen), name, data))
        elif re.fullmatch(r"(?:[^/]+/)?package\.json", name):
            version = json.loads(data).get("version")
    failures += [(n, "old version in the steps") for n, name, data in pages if outdated(version, name, data)]
    root = {""}
    if files and all("/" in name for name in files):
        root = {name.split("/", 1)[0] + "/" for name in files}
    if len(root) != 1 or not {next(iter(root)) + n for n in ROOT_FILES} <= files:
        failures.append((0, "missing expected source or license files"))
    return len(seen), failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", type=Path, help="Check a source ZIP in place instead of Git's index")
    parser.add_argument("--deny-file", type=Path, help="Local file outside the repo with one literal per line")
    args = parser.parse_args()
    try:
        extra = ()
        if args.deny_file:
            path = args.deny_file.resolve(strict=True)
            if path.is_relative_to(ROOT) or not path.is_file() or path.stat().st_size > 65536:
                raise ValueError("use a short deny file outside the repository")
            extra = tuple(identity(x.strip()) for x in path.read_text().splitlines() if x.strip())
        n, failed = audit(archived(args.zip) if args.zip else indexed(), extra)
        for index, label in failed:
            print(f"Entry {index} — {label}", file=sys.stderr)
        print(f"{n} entries checked, {len(failed)} findings. Review images and history separately.")
        return int(bool(failed))
    except (OSError, ValueError, subprocess.SubprocessError, RuntimeError, zipfile.BadZipFile):
        print("Unable to verify the full snapshot. Check input paths, file types and sizes.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
