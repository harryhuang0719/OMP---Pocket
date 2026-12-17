#!/bin/bash
# Host-only test of tests/linux/vm.sh against a fake limactl; no VM is created or started.
# shellcheck disable=SC2016 # single-quoted scripts expand in the fake guest
set -euo pipefail
if [ "$(uname -s)" != Darwin ]; then
  echo "tests/linux/vm_test.sh: vm.sh runs on the macOS host only; run this test there" >&2
  exit 2
fi
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false
HERE=$(cd "$(dirname "$0")" && pwd -P)
WORK=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/opk-vmtest.XXXXXX")" && pwd -P)
trap 'rm -rf "$WORK"' EXIT
fail() {
  echo "FAIL $*" >&2
  exit 1
}

# Fake limactl: one state file per VM ("<vmType> <arch> <mounts> <status> [lab]"; lab: the instance carries
# vm.sh's portForwards rule), a call log, and `shell` runs the command locally with HOME = a fake guest home
# and the umask (002) of a Lima login session.
mkdir -p "$WORK/bin" "$WORK/guestbin" "$WORK/guest/.bun/bin" "$WORK/lima"
cat >"$WORK/bin/limactl" <<'FAKE'
#!/bin/bash
set -euo pipefail
L=$FAKE_LIMA
case "$1" in
  list)
    if [ "${2:-}" = --quiet ]; then
      for f in "$L"/vm-*; do [ -e "$f" ] && basename "$f" | sed 's/^vm-//'; done
      exit 0
    fi
    if [ "${2:-}" = --format ]; then
      [ -e "$L/vm-$4" ] || { echo "unmatched instances" >&2; exit 1; }
      read -r type arch mounts status forwards <"$L/vm-$4"
      case "$3" in
        '{{.Status}}') echo "$status" ;;
        *PortForwards*) if [ "$forwards" = lab ]; then echo '0.0.0.0 false [1 65535] any true;'; else echo; fi ;;
        *) echo "$type $arch $mounts" ;;
      esac
      exit 0
    fi
    echo "NAME STATUS"
    for f in "$L"/vm-*; do [ -e "$f" ] && echo "$(basename "$f" | sed 's/^vm-//') x"; done
    echo "other-vm x" ;;
  create)
    echo "$*" >>"$L/calls"
    forwards=''
    for a; do case $a in --set="$RULE") forwards=' lab' ;; esac; done
    for a; do case $a in --name=*) echo "vz aarch64 0 Stopped$forwards" >"$L/vm-${a#--name=}" ;; esac; done ;;
  start)
    echo "$*" >>"$L/calls"
    sed -i '' 's/ Stopped/ Running/' "$L/vm-$3" ;;
  delete)
    echo "$*" >>"$L/calls"
    rm -f "$L/vm-$4" ;;
  shell)
    shift
    echo "shell $1" >>"$L/calls"
    shift
    umask 002
    export HOME=$FAKE_GUEST PATH="$FAKE_GUESTBIN:$PATH"
    exec "$@" ;;
  *)
    echo "fake limactl: unexpected $*" >&2
    exit 99 ;;
esac
FAKE
printf '#!/bin/sh\n[ "$1" = -n ] && shift\nexec "$@"\n' >"$WORK/guestbin/sudo"
# Fake bun: logs its arguments; prints a header on stderr and a summary line on stdout, as bun install does.
# With FAKE_BUN_HANG set it then creates that file and hangs, as an install that never finishes.
cat >"$WORK/guest/.bun/bin/bun" <<'FAKE'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_LIMA/bun"
mkdir -p node_modules
echo 'bun install v0.0.0 (fake)' >&2
printf '\nChecked 1 install across 1 package (no changes) [1.00ms]\n\n'
if [ -n "${FAKE_BUN_HANG:-}" ]; then : >"$FAKE_BUN_HANG"; exec sleep 600; fi
exit "${FAKE_BUN_RC:-0}"
FAKE
chmod 755 "$WORK/bin/limactl" "$WORK/guestbin/sudo" "$WORK/guest/.bun/bin/bun"
# vm.sh's portForwards rule, word for word: the lab forwards no guest port to this Mac.
# shellcheck disable=SC2089 # the quotes are part of the text vm.sh passes to limactl
RULE='.portForwards = [{"guestIP": "0.0.0.0", "guestIPMustBeZero": false, "guestPortRange": [1, 65535], "proto": "any", "ignore": true}]'
# shellcheck disable=SC2090 # the same
export FAKE_LIMA=$WORK/lima FAKE_GUEST=$WORK/guest FAKE_GUESTBIN=$WORK/guestbin RULE PATH="$WORK/bin:$PATH"

# A throwaway repository: tracked, modified, deleted, untracked and ignored files.
R=$WORK/repo
mkdir -p "$R/tests/linux" "$R/scripts" "$R/dir with space"
cp "$HERE/vm.sh" "$R/tests/linux/vm.sh"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >"$FAKE_LIMA/provision"\nexit 3\n' >"$R/tests/linux/provision.sh"
printf '{\n  "devDependencies": {\n    "playwright": "1.66.0",\n    "prettier": "3.6.2"\n  }\n}\n' >"$R/package.json"
printf 'lock v1\n' >"$R/bun.lock"
printf 'node_modules/\n*.log\n' >"$R/.gitignore"
printf '#!/bin/sh\n' >"$R/omp-pocket"
chmod 755 "$R/omp-pocket"
printf 'old\n' >"$R/scripts/a.py"
printf 'gone\n' >"$R/scripts/deleted.py"
printf 'x\n' >"$R/进入手机终端.html"
printf 'y\n' >"$R/dir with space/Mac 配对.command"
git -C "$R" init -q
git -C "$R" add -A
git -C "$R" -c user.name=t -c user.email=t@example.invalid commit -qm base
printf 'new\n' >"$R/scripts/a.py"
rm "$R/scripts/deleted.py"
printf 'u\n' >"$R/untracked.ts"
printf 'i\n' >"$R/debug.log"
mkdir -p "$FAKE_GUEST/pocket/node_modules/kept"
printf 'k\n' >"$FAKE_GUEST/pocket/node_modules/kept/k.js"
printf 's\n' >"$FAKE_GUEST/pocket/stale.txt"
VM=$R/tests/linux/vm.sh

test_unknown_names_are_refused() {
  local out rc=0
  out=$("$VM" create opk-9999 2>&1) || rc=$?
  [ "$rc" = 125 ] && [[ $out == *"unknown VM 'opk-9999'"* ]] || fail "unknown VM: rc=$rc $out"
  rc=0
  "$VM" destroy other-vm 2>/dev/null || rc=$?
  [ "$rc" = 125 ] && [ ! -e "$FAKE_LIMA/calls" ] || fail "foreign VM touched"
}

test_create_pins_flags_and_is_idempotent() {
  "$VM" create opk-2204 >/dev/null
  "$VM" create opk-2204 >/dev/null
  local want="create --tty=false --name=opk-2204 --vm-type=vz --arch=aarch64 --cpus=4 --memory=6 --disk=40 --mount-none --containerd=none --set=$RULE template:ubuntu-22.04
start --tty=false opk-2204"
  [ "$(cat "$FAKE_LIMA/calls")" = "$want" ] || fail "create calls: $(cat "$FAKE_LIMA/calls")"
}

test_create_refuses_a_vm_with_host_mounts() {
  local out rc=0
  echo "vz aarch64 1 Stopped" >"$FAKE_LIMA/vm-opk-2404"
  out=$("$VM" create opk-2404 2>&1) || rc=$?
  [ "$rc" = 125 ] && [[ $out == *"exists as 'vz aarch64 1'"* ]] || fail "mounted VM accepted: rc=$rc $out"
  ! grep -q 'opk-2404' "$FAKE_LIMA/calls" || fail "mounted VM was started"
}

test_sync_mirrors_the_worktree_and_keeps_node_modules() {
  local P=$FAKE_GUEST/pocket
  "$VM" sync opk-2204 >/dev/null
  [ "$(cat "$P/scripts/a.py")" = new ] || fail "uncommitted change not synced"
  [ -f "$P/untracked.ts" ] || fail "untracked file not synced"
  [ ! -e "$P/debug.log" ] || fail "ignored file synced"
  [ ! -e "$P/scripts/deleted.py" ] || fail "deleted file synced"
  [ ! -e "$P/stale.txt" ] || fail "stale guest file kept"
  [ -f "$P/进入手机终端.html" ] && [ -f "$P/dir with space/Mac 配对.command" ] || fail "CJK or space names lost"
  [ -x "$P/omp-pocket" ] || fail "executable bit lost"
  [ "$(cat "$P/node_modules/kept/k.js")" = k ] || fail "node_modules not kept"
  [ "$(cat "$FAKE_LIMA/bun")" = "install --frozen-lockfile --ignore-scripts" ] || fail "first sync must install"
  "$VM" sync opk-2204 >/dev/null
  [ "$(wc -l <"$FAKE_LIMA/bun" | tr -d ' ')" = 1 ] || fail "unchanged lockfile reinstalled"
  printf 'lock v2\n' >"$R/bun.lock"
  "$VM" sync opk-2204 >/dev/null
  [ "$(wc -l <"$FAKE_LIMA/bun" | tr -d ' ')" = 2 ] || fail "changed lockfile not reinstalled"
}

test_run_keeps_arguments_exit_code_and_a_clean_environment() {
  local out rc=0
  out=$(HTTPS_PROXY=http://proxy.invalid:1 LC_ALL=en_US.UTF-8 "$VM" run opk-2204 -- sh -c \
    'printf "[%s]" "$@"; printf "|%s|%s|%s|%s|%s" "$PWD" "$LANG" "${HTTPS_PROXY-unset}" "${LC_ALL-unset}" "$(umask)"; exit 7' \
    x "a b" "") || rc=$?
  [ "$rc" = 7 ] || fail "run exit code $rc"
  [ "$out" = "[a b][]|$FAKE_GUEST/pocket|C.UTF-8|unset|unset|0022" ] || fail "run output: $out"
  rc=0
  "$VM" run opk-2204 sh -c true 2>/dev/null || rc=$?
  [ "$rc" = 125 ] || fail "run without -- accepted"
}

test_provision_passes_user_and_pinned_playwright_and_its_status() {
  local rc=0
  "$VM" provision opk-2204 --imagemagick >/dev/null || rc=$?
  [ "$rc" = 3 ] || fail "provision status $rc"
  [ "$(cat "$FAKE_LIMA/provision")" = "--user $(id -un) --playwright 1.66.0 --imagemagick" ] ||
    fail "provision args: $(cat "$FAKE_LIMA/provision")"
}

test_destroy_and_list_touch_only_opk_vms() {
  "$VM" destroy opk-2204
  grep -qx 'delete --tty=false --force opk-2204' "$FAKE_LIMA/calls" || fail "destroy call"
  [ "$("$VM" list)" = "$(printf 'NAME STATUS\nopk-2404 x')" ] || fail "list: $("$VM" list)"
}

# PP-19: every command that enters a VM goes through running_or_die, which refuses an instance without the rule.
test_every_vm_command_requires_the_forward_rule() {
  local out rc vm=opk-2604 how
  how="limactl stop $vm && limactl edit --tty=false --set '$RULE' $vm && limactl start --tty=false $vm"
  echo "vz aarch64 0 Running" >"$FAKE_LIMA/vm-$vm"
  for sub in run sync provision shell; do
    rc=0
    case $sub in
      run) out=$("$VM" run "$vm" -- true 2>&1 </dev/null) || rc=$? ;;
      provision) out=$("$VM" provision "$vm" --check 2>&1 </dev/null) || rc=$? ;;
      *) out=$("$VM" "$sub" "$vm" 2>&1 </dev/null) || rc=$? ;;
    esac
    [ "$rc" = 125 ] && [[ $out == *"vm.sh: $vm may forward guest ports to this Mac"*"$how"* ]] ||
      fail "$sub without the forward rule: rc=$rc $out"
  done
  ! grep -qx "shell $vm" "$FAKE_LIMA/calls" || fail "an instance without the forward rule was entered"
  echo "vz aarch64 0 Running lab" >"$FAKE_LIMA/vm-$vm"
  "$VM" run "$vm" -- true </dev/null || fail "run with the forward rule refused"
  grep -qx "shell $vm" "$FAKE_LIMA/calls" || fail "run with the forward rule did not reach the instance"
  rm "$FAKE_LIMA/vm-$vm"
}

test_create_refuses_an_instance_without_the_forward_rule() {
  local out rc=0 vm=opk-2604
  echo "vz aarch64 0 Stopped" >"$FAKE_LIMA/vm-$vm"
  out=$("$VM" create "$vm" 2>&1) || rc=$?
  [ "$rc" = 125 ] && [[ $out == *"vm.sh: $vm may forward guest ports to this Mac"* ]] ||
    fail "existing instance without the forward rule accepted: rc=$rc $out"
  ! grep -qx "start --tty=false $vm" "$FAKE_LIMA/calls" || fail "instance without the forward rule was started"
  echo "vz aarch64 0 Stopped lab" >"$FAKE_LIMA/vm-$vm"
  "$VM" create "$vm" >/dev/null || fail "existing instance with the forward rule refused"
  grep -qx "start --tty=false $vm" "$FAKE_LIMA/calls" || fail "instance with the forward rule not started"
  rm "$FAKE_LIMA/vm-$vm"
}

# CTRL-2: no file list (not a Git checkout, or nothing listed), nothing sent; the guest's ~/pocket stays as it was.
test_sync_without_a_file_list_sends_nothing() {
  local out rc before calls vm=opk-2604 copy=$WORK/no-git empty=$WORK/no-files
  echo "vz aarch64 0 Running lab" >"$FAKE_LIMA/vm-$vm"
  mkdir "$WORK/tmp"
  before=$(ls -laRi "$FAKE_GUEST/pocket"; find "$FAKE_GUEST/pocket" -type f -exec cat {} + | cksum)
  calls=$(cat "$FAKE_LIMA/calls")
  cp -R "$R" "$copy"
  rm -rf "$copy/.git"
  mkdir -p "$empty/tests/linux"
  cp "$HERE/vm.sh" "$empty/tests/linux/vm.sh"
  git -C "$empty" init -q
  printf '*\n' >"$empty/.git/info/exclude"
  for dir in "$copy" "$empty"; do
    rc=0
    out=$(GIT_CEILING_DIRECTORIES=$WORK TMPDIR=$WORK/tmp "$dir/tests/linux/vm.sh" sync "$vm" 2>&1) || rc=$?
    [ "$rc" = 125 ] && [[ $out == *"vm.sh: sync needs a Git checkout of the repository: git ls-files lists no files in $dir"* ]] ||
      fail "sync from $dir: rc=$rc $out"
  done
  [ "$(cat "$FAKE_LIMA/calls")" = "$calls" ] || fail "a sync without a file list called limactl: $(cat "$FAKE_LIMA/calls")"
  [ "$(ls -laRi "$FAKE_GUEST/pocket"; find "$FAKE_GUEST/pocket" -type f -exec cat {} + | cksum)" = "$before" ] ||
    fail "a sync without a file list changed the guest's ~/pocket"
  TMPDIR=$WORK/tmp "$VM" sync "$vm" >/dev/null || fail "sync from the checkout failed"
  [ -z "$(ls -A "$WORK/tmp")" ] || fail "file list left behind: $(ls -A "$WORK/tmp")"
  rm "$FAKE_LIMA/vm-$vm"
}

# PP-10: sync says what it did with the dependencies, in one line either way.
test_sync_says_whether_it_installed_the_dependencies() {
  local out rc=0 sum vm=opk-2604 lines
  echo "vz aarch64 0 Running lab" >"$FAKE_LIMA/vm-$vm"
  sum=$(cat "$R/package.json" "$R/bun.lock" | cksum)
  out=$("$VM" sync "$vm" 2>&1)
  [ "$(grep '^vm.sh: dependencies' <<<"$out")" = "vm.sh: dependencies unchanged (cksum $sum); skipping bun install" ] ||
    fail "unchanged dependencies: $out"
  lines=$(wc -l <"$FAKE_LIMA/bun")
  printf 'lock v3\n' >"$R/bun.lock"
  out=$(FAKE_BUN_RC=4 "$VM" sync "$vm" 2>&1) || rc=$?
  if [ "$rc" != 4 ] || [[ $out != *"Checked 1 install"* ]] || grep -q '^vm.sh: dependencies' <<<"$out"; then
    fail "failed install: rc=$rc $out"
  fi
  sum=$(cat "$R/package.json" "$R/bun.lock" | cksum)
  out=$("$VM" sync "$vm" 2>&1)
  [ "$(wc -l <"$FAKE_LIMA/bun")" -eq $((lines + 2)) ] || fail "a failed install was recorded as done"
  [[ $out == *"bun install v0.0.0 (fake)"* ]] || fail "bun's output not shown: $out"
  [ "$(grep '^vm.sh: dependencies' <<<"$out")" = \
    "vm.sh: dependencies installed (cksum $sum): Checked 1 install across 1 package (no changes) [1.00ms]" ] ||
    fail "installed dependencies: $out"
  rm "$FAKE_LIMA/vm-$vm"
}

# VM-N1: bun's output reaches the caller while bun runs; a sync stopped from outside has shown what bun said so far.
test_sync_shows_bun_output_before_bun_has_finished() {
  local vm=opk-2604 out=$WORK/streamed.txt hang=$WORK/bun.hang pid stamp _
  echo "vz aarch64 0 Running lab" >"$FAKE_LIMA/vm-$vm"
  stamp=$(cat "$FAKE_GUEST/pocket/node_modules/.opk-deps")
  printf 'lock v4\n' >"$R/bun.lock"
  set -m # its own process group, so the whole sync can be stopped from outside
  FAKE_BUN_HANG=$hang "$VM" sync "$vm" >"$out" 2>&1 </dev/null &
  pid=$!
  set +m
  for _ in $(seq 100); do [ -e "$hang" ] && break; sleep 0.1; done
  [ -e "$hang" ] || { kill -TERM -- "-$pid" 2>/dev/null; fail "the fake bun never ran: $(cat "$out")"; }
  for _ in $(seq 30); do grep -q 'Checked 1 install' "$out" && break; sleep 0.1; done
  kill -TERM -- "-$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  grep -q 'Checked 1 install' "$out" || fail "bun's output was held back while bun ran: $(cat "$out")"
  ! grep -q '^vm.sh: dependencies' "$out" || fail "a stopped install was reported: $(cat "$out")"
  [ "$(cat "$FAKE_GUEST/pocket/node_modules/.opk-deps")" = "$stamp" ] || fail "a stopped install wrote the stamp"
  rm "$FAKE_LIMA/vm-$vm"
}

for t in test_unknown_names_are_refused test_create_pins_flags_and_is_idempotent \
  test_create_refuses_a_vm_with_host_mounts test_sync_mirrors_the_worktree_and_keeps_node_modules \
  test_run_keeps_arguments_exit_code_and_a_clean_environment \
  test_provision_passes_user_and_pinned_playwright_and_its_status test_destroy_and_list_touch_only_opk_vms \
  test_every_vm_command_requires_the_forward_rule test_create_refuses_an_instance_without_the_forward_rule \
  test_sync_without_a_file_list_sends_nothing test_sync_says_whether_it_installed_the_dependencies \
  test_sync_shows_bun_output_before_bun_has_finished; do
  "$t"
  echo "PASS $t"
done
echo "vm_test: all passed"
