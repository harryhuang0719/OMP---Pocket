#!/bin/bash
# Host side (macOS): the Ubuntu test VMs of the Linux port. The host home is never mounted;
# code goes in with `sync`. Usage: tests/linux/vm.sh create|provision|sync|run|shell|destroy|list
# shellcheck disable=SC2016 # single-quoted scripts below expand inside the VM
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd -P)

die() {
  printf 'vm.sh: %s\n' "$*" >&2
  exit 125
}

template_for() {
  case "${1:-}" in
    opk-2204) echo template:ubuntu-22.04 ;;
    opk-2404) echo template:ubuntu-24.04 ;;
    opk-2604) echo template:ubuntu-26.04 ;;
    *) die "unknown VM '${1:-}' (use opk-2204, opk-2404 or opk-2604)" ;;
  esac
}

# Tests run like a WSL terminal: ~/pocket, umask 022, C.UTF-8, no proxy, user PATH.
GUEST_RUN='cd "$HOME/pocket" 2>/dev/null || { echo "vm.sh: ~/pocket is missing; run tests/linux/vm.sh sync first" >&2; exit 125; }
umask 022
exec env -i HOME="$HOME" USER="$(id -un)" LOGNAME="$(id -un)" SHELL=/bin/bash LANG=C.UTF-8 \
  PATH="$HOME/.local/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin" \
  ${TERM:+TERM="$TERM"} ${XDG_RUNTIME_DIR:+XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"} \
  ${DBUS_SESSION_BUS_ADDRESS:+DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"} "$@"'

GUEST_UNPACK='set -eu
umask 022
new="$HOME/pocket.sync.$$"
mkdir "$new"
tar -x -f - -C "$new"
if [ -d "$HOME/pocket/node_modules" ]; then mv "$HOME/pocket/node_modules" "$new/node_modules"; fi
if [ -e "$HOME/pocket" ]; then mv "$HOME/pocket" "$HOME/pocket.old.$$"; fi
mv "$new" "$HOME/pocket"
rm -rf "$HOME/pocket.old.$$"'

# Either way it says what it did with the dependencies, in one line: installed (with bun's summary line, the last line
# bun printed) or unchanged (with the checksum of package.json and bun.lock that matched node_modules/.opk-deps).
# bun's output goes out as it comes (through tee, into a temporary file the summary line is read from afterwards), so a
# sync that hangs or is stopped still shows what bun said. The guest's /bin/sh may be dash, which has no pipefail: bun's
# exit status leaves the pipeline on file descriptor 4, the only output the command substitution captures; tee writes
# to file descriptor 3, the script's own standard output.
GUEST_DEPS='set -eu
cd "$HOME/pocket"
PATH="$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
if ! command -v bun >/dev/null 2>&1; then echo "vm.sh: bun is not installed yet; skipping bun install"; exit 0; fi
want=$(cat package.json bun.lock | cksum)
if [ "$want" = "$(cat node_modules/.opk-deps 2>/dev/null || true)" ]; then
  echo "vm.sh: dependencies unchanged (cksum $want); skipping bun install"
  exit 0
fi
log=$(mktemp "${TMPDIR:-/tmp}/vm-sh-deps.XXXXXX")
trap "rm -f \"\$log\"" EXIT
trap "exit 129" HUP
trap "exit 130" INT
trap "exit 143" TERM
exec 3>&1
rc=$({ { rc=0; bun install --frozen-lockfile --ignore-scripts 2>&1 || rc=$?; echo "$rc" >&4; } | tee "$log" >&3; } 4>&1)
exec 3>&-
[ "$rc" = 0 ] || exit "${rc:-1}"
printf "%s\n" "$want" >node_modules/.opk-deps
echo "vm.sh: dependencies installed (cksum $want): $(grep "[^[:space:]]" "$log" | tail -n 1)"'

# The lab forwards no guest port to this Mac. Without this rule Lima mirrors every listener on a guest's loopback onto
# the same port here, so a VM could take a port of this Mac's own services (OMP Pocket's 127.0.0.1:17864 among them).
# guestIP 0.0.0.0 with guestIPMustBeZero false matches every bind address. Lima skips an ignore rule with its default
# guestIP 127.0.0.1 for a guest that binds 0.0.0.0 or ::, and with guestIP 0.0.0.0 alone it fills in
# guestIPMustBeZero true, which skips 127.0.0.1; its fallback rule then forwards the port after all (both measured).
FORWARDS='.portForwards = [{"guestIP": "0.0.0.0", "guestIPMustBeZero": false, "guestPortRange": [1, 65535], "proto": "any", "ignore": true}]'
# How `limactl list` shows an instance that carries exactly that one rule.
FORWARDS_FORMAT='{{range .Config.PortForwards}}{{.GuestIP}} {{.GuestIPMustBeZero}} {{.GuestPortRange}} {{.Proto}} {{.Ignore}};{{end}}'
FORWARDS_SHOWN='0.0.0.0 false [1 65535] any true;'

forwards_nothing_or_die() {
  [ "$(limactl list --format "$FORWARDS_FORMAT" "$1" 2>/dev/null)" = "$FORWARDS_SHOWN" ] ||
    die "$1 may forward guest ports to this Mac; add the lab's rule (it needs one stop and start): limactl stop $1 && limactl edit --tty=false --set '$FORWARDS' $1 && limactl start --tty=false $1"
}

running_or_die() {
  [ "$(limactl list --format '{{.Status}}' "$1" 2>/dev/null)" = Running ] ||
    die "$1 is not running; start it with tests/linux/vm.sh create $1"
  forwards_nothing_or_die "$1"
}

list_files() {
  git -c core.fsmonitor=false -C "$REPO" ls-files -z -co --exclude-standard |
    while IFS= read -r -d '' f; do
      if [ -e "$REPO/$f" ] || [ -L "$REPO/$f" ]; then printf '%s\0' "$f"; fi
    done
}

cmd_create() {
  local vm=$1 tpl props
  tpl=$(template_for "$vm")
  if limactl list --quiet | grep -qx -- "$vm"; then
    props=$(limactl list --format '{{.VMType}} {{.Arch}} {{len .Config.Mounts}}' "$vm")
    [ "$props" = "vz aarch64 0" ] ||
      die "$vm exists as '$props', not 'vz aarch64 0' (0 = no host mounts); remove it: tests/linux/vm.sh destroy $vm"
    forwards_nothing_or_die "$vm"
  else
    limactl create --tty=false --name="$vm" --vm-type=vz --arch=aarch64 --cpus=4 --memory=6 --disk=40 \
      --mount-none --containerd=none --set="$FORWARDS" "$tpl"
  fi
  if [ "$(limactl list --format '{{.Status}}' "$vm")" != Running ]; then limactl start --tty=false "$vm"; fi
}

SYNC_LIST=''
cmd_sync() {
  local vm=$1
  template_for "$vm" >/dev/null
  running_or_die "$vm"
  # The list comes first: the guest replaces ~/pocket by what arrives, so nothing is sent unless there is a list.
  SYNC_LIST=$(mktemp "${TMPDIR:-/tmp}/opk-sync.XXXXXX")
  trap 'rm -f "$SYNC_LIST"' EXIT
  list_files >"$SYNC_LIST" && [ -s "$SYNC_LIST" ] ||
    die "sync needs a Git checkout of the repository: git ls-files lists no files in $REPO"
  (cd "$REPO" && COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --no-acls --no-fflags --null -T "$SYNC_LIST" -c -f -) |
    limactl shell "$vm" /bin/sh -c "$GUEST_UNPACK"
  limactl shell "$vm" /bin/sh -c "$GUEST_DEPS" </dev/null
}

cmd_provision() {
  local vm=$1 pw rc=0
  shift
  template_for "$vm" >/dev/null
  pw=$(sed -n 's/^ *"playwright": "\([0-9][0-9.]*\)",\{0,1\}$/\1/p' "$REPO/package.json")
  [ -n "$pw" ] || die "package.json must pin an exact playwright version"
  cmd_sync "$vm"
  limactl shell "$vm" /bin/sh -c 'exec sudo -n /bin/sh "$HOME/pocket/tests/linux/provision.sh" --user "$(id -un)" "$@"' \
    sh --playwright "$pw" "$@" </dev/null || rc=$?
  limactl shell "$vm" /bin/sh -c "$GUEST_DEPS" </dev/null
  return "$rc"
}

cmd_run() {
  local vm=$1
  shift
  template_for "$vm" >/dev/null
  [ "${1:-}" = -- ] && [ $# -ge 2 ] || die "usage: tests/linux/vm.sh run <vm> -- <command...>"
  shift
  running_or_die "$vm"
  exec limactl shell "$vm" /bin/sh -c "$GUEST_RUN" sh "$@"
}

main() {
  local sub=${1:-}
  [ $# -gt 0 ] && shift
  case "$sub" in
    create | sync | destroy)
      [ $# -eq 1 ] || die "usage: tests/linux/vm.sh $sub <vm>"
      if [ "$sub" = destroy ]; then
        template_for "$1" >/dev/null
        limactl delete --tty=false --force "$1"
      else
        "cmd_$sub" "$1"
      fi
      ;;
    provision) [ $# -ge 1 ] || die "usage: tests/linux/vm.sh provision <vm> [provision.sh options]"; cmd_provision "$@" ;;
    run) [ $# -ge 1 ] || die "usage: tests/linux/vm.sh run <vm> -- <command...>"; cmd_run "$@" ;;
    shell) [ $# -eq 1 ] || die "usage: tests/linux/vm.sh shell <vm>"; cmd_run "$1" -- bash -i ;;
    list) limactl list | awk 'NR == 1 || $1 ~ /^opk-(2204|2404|2604)$/' ;;
    *) die "usage: tests/linux/vm.sh create|provision|sync|run|shell|destroy|list ..." ;;
  esac
}

main "$@"
