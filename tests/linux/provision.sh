#!/bin/sh
# Inside an opk-* Lima VM, as root, via tests/linux/vm.sh provision. Safe to re-run.
# Leaves the VM like a fresh WSL Ubuntu plus the test tools: no zsh, no Homebrew, no en_US.UTF-8.
# shellcheck disable=SC2016 # single-quoted text is for dpkg-query or the inner shell
set -eu
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH

NODE_VERSION=26.0.0 # node --version on the macOS host
BUN_VERSION=1.3.14  # bun --version on the macOS host; @types/bun in package.json
OMP_REF=v19.6.1     # README: curl -fsSL https://omp.sh/install | sh -s -- --binary --ref v19.6.1
CLOUDFLARED_MIN=2025.4.0
CONVERTERS="/usr/bin/magick /usr/local/bin/magick /usr/bin/convert /usr/local/bin/convert"
STATE=/var/lib/opk-provision # remembers a failed Playwright install for later --check runs

die() {
  echo "provision.sh: $*" >&2
  exit 2
}

user='' playwright='' imagemagick=keep check=no
while [ $# -gt 0 ]; do
  case $1 in
    --user) [ $# -ge 2 ] || die "--user needs a value"; user=$2; shift 2 ;;
    --playwright) [ $# -ge 2 ] || die "--playwright needs a value"; playwright=$2; shift 2 ;;
    --imagemagick) imagemagick=yes; shift ;;
    --imagemagick-no-heif) imagemagick=no-heif; shift ;;
    --no-imagemagick) imagemagick=no; shift ;;
    --check) check=yes; shift ;;
    *) die "unknown option: $1" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root"
case $(uname -n) in lima-opk-2204 | lima-opk-2404 | lima-opk-2604) ;; *) die "refusing to run outside an opk-* Lima VM" ;; esac
[ "$(uname -m)" = aarch64 ] || die "the test VMs are arm64"
# shellcheck source=/dev/null
. /etc/os-release
case "$ID $VERSION_ID" in "ubuntu 22.04" | "ubuntu 24.04" | "ubuntu 26.04") ;; *) die "unsupported: $PRETTY_NAME" ;; esac
[ -n "$user" ] && [ "$user" != root ] || die "--user <guest user> is required"
home=$(getent passwd "$user" | cut -d: -f6)
[ -n "$home" ] && [ -d "$home" ] || die "no home directory for $user"
if [ "$imagemagick" = no-heif ] && [ "$VERSION_ID" = 22.04 ]; then
  die "--imagemagick-no-heif: on 22.04 libheif1 itself pulls in libde265; there is no plugin to leave out"
fi
cd /

as_user() {
  runuser -u "$user" -- env HOME="$home" PATH="$home/.local/bin:$home/.bun/bin:/usr/local/bin:/usr/bin:/bin" "$@"
}
apt_get() {
  DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 "$@"
}
# apt-get update, waiting while another process holds an apt lock: DPkg::Lock::Timeout covers the dpkg locks only,
# not /var/lib/apt/lists/lock that Ubuntu's own apt timer takes. One line names the holder; at most 600 s in all. Any
# other failure fails at once with apt's own text.
apt_update() {
  start=$(date +%s) err=$(mktemp) said=''
  while :; do
    rc=0
    apt_get update 2>"$err" || rc=$?
    held=$(grep -m 1 'Could not get lock' "$err" || true)
    waited=$(($(date +%s) - start))
    if [ "$rc" -eq 0 ] || [ -z "$held" ] || [ $((waited + 5)) -gt 600 ]; then
      cat "$err" >&2
      rm -f "$err"
      return "$rc"
    fi
    if [ "$held" != "$said" ]; then
      echo "provision: apt-get update waits (at most 600 s in all): ${held#E: }"
      said=$held
    fi
    sleep 5
  done
}
APT_TIMERS="apt-daily.timer apt-daily-upgrade.timer"
installed() { # installed <dpkg pattern...>: names of installed packages
  dpkg-query -W -f '${db:Status-Abbrev} ${binary:Package}\n' "$@" 2>/dev/null | awk '$1 == "ii" { print $2 }'
}
fetch() { # fetch <file> <url>
  curl -fsSL --retry 3 -o "$1" "$2"
}
verify() { # verify <file> <SHASUMS256.txt> <name listed in it>
  want=$(awk -v n="$3" '$2 == n || $2 == "*" n { print $1 }' "$2")
  have=$(sha256sum "$1" | cut -d' ' -f1)
  [ -n "$want" ] && [ "$want" = "$have" ] || die "checksum mismatch for $3"
}
at_least() { # at_least <text containing a version> <minimum>
  /usr/bin/python3 -I -c 'import re, sys
m = re.search(r"\d+(?:\.\d+)+", sys.argv[1])
have = tuple(int(x) for x in m.group(0).split(".")) if m else ()
sys.exit(have < tuple(int(x) for x in sys.argv[2].split(".")))' "$1" "$2"
}

playwright_failed=no
if [ "$check" = no ]; then
  cloud-init status --wait >/dev/null 2>&1 || true
  # No package upgrade by Ubuntu's own timers in the middle of a suite. Masking an active timer leaves it failed and
  # the system degraded, hence reset-failed.
  # shellcheck disable=SC2086 # one unit per word
  systemctl mask --now $APT_TIMERS
  # shellcheck disable=SC2086 # one unit per word
  systemctl reset-failed $APT_TIMERS
  apt_update
  # libatomic1: node v26 linux-arm64 links libatomic.so.1; the 22.04 and 24.04 cloud images lack it
  # fonts-dejavu-core: the test browsers draw canvas text with the generic families (system-ui, sans-serif), and
  # Playwright's WebKit paints no glyph of a Type 1 font; on 22.04 ImageMagick's recommended packages bring gsfonts,
  # and without another font the generic families resolve to its Type 1 fonts
  apt_get install -y python3 tmux lsof unzip curl openssl qrencode git ca-certificates xz-utils iptables libatomic1 \
    fonts-dejavu-core

  if [ -f /etc/locale.gen ]; then sed -i 's/^en_US\.UTF-8 UTF-8/# en_US.UTF-8 UTF-8/' /etc/locale.gen; fi
  localedef --delete-from-archive en_US.utf8 2>/dev/null || true
  printf 'LANG=C.UTF-8\n' >/etc/default/locale

  install -d -m 0755 /usr/share/keyrings
  fetch /usr/share/keyrings/cloudflare-main.gpg https://pkg.cloudflare.com/cloudflare-main.gpg
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
    >/etc/apt/sources.list.d/cloudflared.list
  apt_update
  apt_get install -y cloudflared

  case $imagemagick in
    yes | no-heif)
      if [ "$imagemagick" = yes ] && [ "$VERSION_ID" != 22.04 ]; then heif=libheif-plugin-libde265; else heif=''; fi
      # shellcheck disable=SC2086 # $heif is empty or one package name
      apt_get install -y -o APT::Install-Recommends=true imagemagick $heif
      if [ "$imagemagick" = no-heif ]; then
        pkgs=$(installed libheif-plugin-libde265)
        # shellcheck disable=SC2086 # one name per word
        [ -z "$pkgs" ] || apt_get purge -y $pkgs
      fi
      ;;
    no)
      pkgs=$(installed 'imagemagick*' libheif-plugin-libde265)
      # shellcheck disable=SC2086 # one name per word
      [ -z "$pkgs" ] || apt_get purge -y $pkgs
      apt_get autoremove --purge -y
      ;;
  esac

  if [ "$(/usr/local/bin/node --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
    echo "provision: installing node v$NODE_VERSION"
    tmp=$(mktemp -d)
    file=node-v$NODE_VERSION-linux-arm64.tar.xz
    fetch "$tmp/$file" "https://nodejs.org/dist/v$NODE_VERSION/$file"
    fetch "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
    verify "$tmp/$file" "$tmp/SHASUMS256.txt" "$file"
    rm -rf "/opt/node-v$NODE_VERSION"
    mkdir -p "/opt/node-v$NODE_VERSION"
    tar -xJf "$tmp/$file" -C "/opt/node-v$NODE_VERSION" --strip-components=1 --no-same-owner
    for b in node npm npx; do ln -sfn "/opt/node-v$NODE_VERSION/bin/$b" "/usr/local/bin/$b"; done
    rm -rf "$tmp"
  fi

  if [ "$(as_user "$home/.bun/bin/bun" --version 2>/dev/null || true)" != "$BUN_VERSION" ]; then
    echo "provision: installing bun $BUN_VERSION"
    tmp=$(mktemp -d)
    file=bun-linux-aarch64.zip
    fetch "$tmp/$file" "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/$file"
    fetch "$tmp/SHASUMS256.txt" "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/SHASUMS256.txt"
    verify "$tmp/$file" "$tmp/SHASUMS256.txt" "$file"
    unzip -q "$tmp/$file" -d "$tmp"
    chmod -R a+rX "$tmp"
    as_user mkdir -p "$home/.bun/bin"
    as_user install -m 0755 "$tmp/bun-linux-aarch64/bun" "$home/.bun/bin/bun"
    rm -rf "$tmp"
  fi

  if ! as_user "$home/.local/bin/omp" --version 2>/dev/null | grep -qF "${OMP_REF#v}"; then
    echo "provision: installing omp $OMP_REF"
    tmp=$(mktemp -d)
    fetch "$tmp/install.sh" https://omp.sh/install
    chmod -R a+rX "$tmp"
    as_user sh -c 'cd "$HOME" && exec sh "$1" --binary --ref "$2"' sh "$tmp/install.sh" "$OMP_REF"
    rm -rf "$tmp"
  fi

  if [ -n "$playwright" ]; then
    mkdir -p "$STATE"
    if npx --yes "playwright@$playwright" install-deps chromium webkit &&
      as_user sh -c 'cd "$HOME" && exec npx --yes "playwright@$1" install chromium webkit' sh "$playwright"; then
      rm -f "$STATE/playwright-failed"
    else
      echo "$playwright" >"$STATE/playwright-failed"
    fi
  fi
fi
if [ -e "$STATE/playwright-failed" ]; then playwright_failed=yes; fi

fails=0
item() { # item <label> <detail> <command...>: passes when the command succeeds
  label=$1 detail=$2
  shift 2
  if "$@" >/dev/null 2>&1; then
    printf 'ok    %-12s %s\n' "$label" "$detail"
  else
    printf 'FAIL  %-12s %s\n' "$label" "$detail"
    fails=$((fails + 1))
  fi
}
none_of() { # none_of <path...>: no path exists
  for p; do if [ -e "$p" ]; then return 1; fi; done
}

item system "$PRETTY_NAME $(uname -m)" true
v=$(/usr/bin/python3 --version 2>/dev/null || echo missing)
item python3 "/usr/bin/python3: $v (>= 3.10)" at_least "$v" 3.10
v=$(tmux -V 2>/dev/null || echo missing)
item tmux "$v (>= 3.2)" at_least "$v" 3.2
if [ -e /usr/sbin/lsof ]; then s=present; else s=absent; fi
item lsof "/usr/bin/lsof; /usr/sbin/lsof $s" test -x /usr/bin/lsof
for t in unzip curl openssl qrencode git xz; do item "$t" "$(command -v "$t" || echo missing)" command -v "$t"; done
v=$(iptables -V 2>/dev/null || echo "iptables missing"); v6=$(ip6tables -V 2>/dev/null || echo "ip6tables missing")
item iptables "$v; $v6" sh -c 'iptables -V && ip6tables -V'
v=$(/usr/local/bin/node --version 2>/dev/null || echo missing)
item node "$v (want v$NODE_VERSION)" test "$v" = "v$NODE_VERSION"
v=$(as_user "$home/.bun/bin/bun" --version 2>/dev/null || echo missing)
item bun "$v (want $BUN_VERSION)" test "$v" = "$BUN_VERSION"
v=$(as_user "$home/.local/bin/omp" --version 2>/dev/null | head -n 1)
item omp-elf "$home/.local/bin/omp is a Linux binary" /usr/bin/python3 -I -c \
  'import sys; sys.exit(open(sys.argv[1], "rb").read(4) != b"\x7fELF")' "$home/.local/bin/omp"
item omp "${v:-missing} (want ${OMP_REF#v})" sh -c 'printf "%s\n" "$1" | grep -qF "$2"' sh "$v" "${OMP_REF#v}"
v=$(cloudflared --version 2>/dev/null | head -n 1)
item cloudflared "${v:-missing} (>= $CLOUDFLARED_MIN)" at_least "$v" "$CLOUDFLARED_MIN"
item token-file "cloudflared tunnel run --help lists --token-file" sh -c \
  'cloudflared tunnel run --help 2>&1 | grep -q -- --token-file'
item no-zsh "$(command -v zsh || echo absent)" none_of /bin/zsh /usr/bin/zsh
v=$(for t in $APT_TIMERS; do printf '%s %s; ' "$t" "$(systemctl is-enabled "$t" 2>&1 || true)"; done)
# shellcheck disable=SC2086 # one unit per word
item apt-timers "${v%; } (want masked)" sh -c 'for t; do [ "$(systemctl is-enabled "$t" 2>/dev/null)" = masked ] || exit 1; done' \
  sh $APT_TIMERS
item locale "$(tr '\n' ' ' </etc/default/locale)| $(locale -a | tr '\n' ' ')" sh -c \
  '! locale -a | grep -qix "en_us\.utf-\{0,1\}8" && grep -qx "LANG=C.UTF-8" /etc/default/locale'
# The test browsers draw canvas text with the generic families; Playwright's WebKit paints no glyph of a Type 1 font.
FAMILIES="sans-serif serif monospace"
v='fc-match missing; '
if command -v fc-match >/dev/null 2>&1; then
  v=$(for f in $FAMILIES; do printf '%s: %s; ' "$f" "$(fc-match -f '%{family[0]} (%{fontformat})' "$f" 2>&1)"; done)
fi
# shellcheck disable=SC2086 # one family per word
item fonts "${v%; }" sh -c 'command -v fc-match || exit 1
for f; do t=$(fc-match -f "%{fontformat}" "$f") || exit 1; [ "$t" != "Type 1" ] || exit 1; done' sh $FAMILIES
im=$(for c in $CONVERTERS; do if [ -e "$c" ]; then printf '%s ' "$c"; fi; done)
plugin=$(installed libheif-plugin-libde265)
de265=$(installed libde265-0)
state="${im:-no converter}; plugin: ${plugin:-none}; libde265: ${de265:-none}"
case $imagemagick in
  yes) item imagemagick "$state" sh -c '[ -n "$1" ] && { [ -n "$2" ] || { [ "$4" = 22.04 ] && [ -n "$3" ]; }; }' \
    sh "$im" "$plugin" "$de265" "$VERSION_ID" ;;
  no-heif) item imagemagick "$state" sh -c '[ -n "$1" ] && [ -z "$2" ]' sh "$im" "$plugin" ;;
  no)
    # shellcheck disable=SC2086 # one path per word
    item imagemagick "$state" none_of $CONVERTERS
    ;;
  keep) printf 'info  %-12s %s\n' imagemagick "$state" ;;
esac
if [ -n "$playwright" ]; then
  cache=$home/.cache/ms-playwright
  # shellcheck disable=SC2012 # browser directory names are plain
  detail="$playwright; install failed: $playwright_failed; $(ls "$cache" 2>/dev/null | tr '\n' ' ')"
  if [ "$playwright_failed" = yes ]; then
    # Not counted: only the browser suites need Playwright, and task 17 gates them separately.
    printf 'WARN  %-12s %s\n' playwright "$detail"
  else
    item playwright "$detail" sh -c 'ls -d "$1"/chromium-* "$1"/webkit-*' sh "$cache"
  fi
fi
printf 'info  %-12s %s\n' linger "$(loginctl show-user "$user" -p Linger 2>&1 || true)"
if [ "$fails" -eq 0 ]; then
  echo "provision check: ok"
else
  echo "provision check: FAILED ($fails)"
  exit 1
fi
