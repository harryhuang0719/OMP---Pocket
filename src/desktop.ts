import { accessSync, constants, statSync } from "node:fs";
import { type Bridge, type Client, type Host, sharedHosts } from "./collab.ts";
import { Fault, Session } from "./session.ts";
import { hostLabel } from "./platform.ts";

// macOS ships /usr/sbin/lsof; Debian and Ubuntu ship /usr/bin/lsof. PATH is never searched.
export const LSOF_CANDIDATES = ["/usr/sbin/lsof", "/usr/bin/lsof"] as const;
// A regular file the current user may execute. Checked on every call, so installing lsof needs no restart.
function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
export function lsofPath(exists: (p: string) => boolean = executable): string | undefined {
  return LSOF_CANDIDATES.find((p) => exists(p));
}
// Only p (process) and n (name) records count; c, f and any other field are ignored.
export function lsofPeers(output: string, port: number, self: number = process.pid) {
  const ids = new Set<number>();
  let pid = 0;
  for (const line of output.split("\n")) {
    if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
    if (pid && pid !== self && line.startsWith("n127.0.0.1:") && line.endsWith("->127.0.0.1:" + port))
      ids.add(pid);
  }
  return ids;
}
const lsofArgs = (port: number) => ["-nP", "-a", "-iTCP@127.0.0.1:" + port, "-sTCP:ESTABLISHED", "-Fpcn"];
let lsofMissing = false;
// Tests only: forget that "lsof unavailable" was already logged in this process.
export function resetLsofWarning() {
  lsofMissing = false;
}
// A session must connect its own collab host to this exact, loopback-only endpoint.
// Do not request links from unrelated Collab hosts, including other users of the same Mac.
export function clients(port: number, find: () => string | undefined = lsofPath) {
  const lsof = find();
  if (!lsof) {
    // Fail closed: no peer is recognised, so nothing is granted.
    if (!lsofMissing) console.error("lsof unavailable");
    lsofMissing = true;
    return new Set<number>();
  }
  const r = Bun.spawnSync([lsof, ...lsofArgs(port)], {
    timeout: 2000,
    stderr: "ignore",
  });
  return lsofPeers(r.stdout.toString(), port);
}
export type ShareStage =
  | "idle"
  | "checking"
  | "ready"
  | "welcoming"
  | "lsof"
  | "owner"
  | "registry"
  | "missing"
  | "changed"
  | "relay"
  | "link"
  | "timeout";
export type ShareStatus = { stage: ShareStage; connected: number; pending: number };

// Registry names can be arbitrary and may include characters spanning two
// UTF-16 code units. Trim by code point and reserve space for the PID.
export function sharedAlias(h: Pick<Host, "pid" | "sessionName" | "cwd">, label = hostLabel()) {
  const clean = (v: unknown) =>
    typeof v === "string" ? v.replace(/[^\p{L}\p{N} _·().-]/gu, " ").trim() : "";
  const name =
    clean(h.sessionName) || clean(typeof h.cwd === "string" ? h.cwd.split("/").pop() : undefined) || "OMP";
  const prefix = label + " · ",
    suffix = " " + String(h.pid);
  return (
    prefix +
    Array.from(name)
      .slice(0, Math.min(21, 36 - prefix.length - suffix.length))
      .join("")
      .trim() +
    suffix
  );
}

export async function peerPids(port: number, signal: AbortSignal) {
  const lsof = lsofPath();
  if (!lsof) throw new Fault(503, "lsof");
  try {
    const proc = Bun.spawn([lsof, ...lsofArgs(port)], {
      stdin: "ignore",
      stderr: "ignore",
      stdout: "pipe",
      timeout: 2000,
      signal,
    });
    const [code, raw] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code !== 0 || signal.aborted) throw new Error();
    return lsofPeers(raw, port);
  } catch {
    throw new Fault(503, "lsof");
  }
}
function reason(err: unknown): ShareStage {
  const code = err instanceof Fault ? err.code : "registry";
  if (code === "lsof" || code === "registry" || code === "link" || code === "relay") return code;
  if (code === "version") return "registry";
  return "changed";
}

// One observer per share-only host. A retry can only join an existing
// local OMP host. It never launches a process for a conversation or sends
// a user's prompt. A disconnected, stopped or valid read-only session is
// never upgraded to a writable one.
export function attachShared(bridge: Bridge, client: Client, ignore: (pid: number) => boolean = () => false) {
  const known = new Map<number, Session>();
  const port = Number(new URL(bridge.relay).port);
  const controller = new AbortController(),
    signal = controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let changed = false,
    next = 0,
    misses = 0;
  let stage: ShareStage = "idle",
    lastNote = "",
    published = "";
  const status = (): ShareStatus => {
    let connected = 0,
      joining = 0;
    for (const [pid, s] of known) {
      if (s.ended) known.delete(pid);
      else if (s.live) connected++;
      else joining++;
    }
    const unclaimed = bridge.pending();
    return {
      connected,
      pending: unclaimed + joining,
      stage: unclaimed
        ? stage === "idle" || stage === "ready"
          ? "checking"
          : stage
        : joining
          ? "welcoming"
          : connected
            ? "ready"
            : "idle",
    };
  };
  function publish() {
    if (signal.aborted) return;
    const state = status();
    const key = JSON.stringify(state);
    if (key !== published) {
      published = key;
      bridge.change();
    }
    // Only bounded categories and counts. No aliases, registry records or keys.
    if (!state.pending) {
      misses = 0;
      lastNote = "";
    } else if (
      (misses >= 2 || state.stage === "timeout") &&
      state.stage !== lastNote &&
      !["checking", "welcoming"].includes(state.stage)
    ) {
      lastNote = state.stage;
      console.warn("[pocket-share]", state.stage, "pending", state.pending);
    }
  }
  function schedule(delay: number) {
    if (signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(scan, delay);
    timer.unref();
  }
  async function inspect(): Promise<ShareStage> {
    let expired = false;
    for (const [pid, s] of known) {
      if (s.ended) known.delete(pid);
      else if (s.awaitingWelcome && Date.now() - s.started >= 10000 && bridge.retryWelcome(s)) {
        known.delete(pid);
        expired = true;
      }
    }
    if (expired) return "timeout";
    if (!bridge.pending()) return "idle";
    const pids = await peerPids(port, signal);
    if (![...pids].some((p) => !known.has(p) && !ignore(p))) return "owner";
    const listing = await sharedHosts(client, signal);
    let failure: ShareStage = "missing";
    for (const h of listing) {
      if (signal.aborted || !bridge.pending()) break;
      const eligible = () => !signal.aborted && !known.has(h.pid) && !ignore(h.pid);
      if (!pids.has(h.pid) || !eligible() || (h.access !== "view" && h.access !== "control")) continue;
      try {
        const owns = async () => eligible() && (await peerPids(port, signal)).has(h.pid) && eligible();
        const s = await bridge.grantShared(client, h, sharedAlias(h), signal, owns);
        if (signal.aborted) {
          s.close();
          break;
        }
        s.expires = Date.now() + Session.linkMs;
        known.set(h.pid, s);
      } catch (e) {
        failure = reason(e);
      }
    }
    return bridge.pending() ? failure : "idle";
  }
  function scan(): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    if (running) return running;
    clearTimeout(timer);
    if (Date.now() < next) {
      schedule(next - Date.now());
      return Promise.resolve();
    }
    next = Date.now() + 400;
    changed = false;
    running = inspect()
      .catch(reason)
      .then((result) => {
        if (signal.aborted) return;
        stage = result;
        misses = result === "idle" ? 0 : misses + 1;
        publish();
      })
      .finally(() => {
        running = undefined;
        if (signal.aborted) return;
        const state = status();
        if (changed) schedule(100);
        else if (state.pending)
          schedule(state.stage === "welcoming" ? 700 : Math.min(6000, 400 * 2 ** Math.min(4, misses - 1)));
      });
    return running;
  }
  const wake = () => {
    changed = true;
    if (!running) schedule(100);
  };
  const unwatch = bridge.watchHosts(wake);
  if (bridge.pending()) wake();
  return {
    scan,
    status,
    refresh() {
      if (signal.aborted) return;
      // Coalesce rapid taps, including a tap while a scan is in flight.
      if (!running && status().pending) schedule(0);
    },
    stop() {
      unwatch();
      clearTimeout(timer);
      controller.abort();
      known.clear();
    },
  };
}
