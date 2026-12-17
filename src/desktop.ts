import { accessSync, constants, statSync } from "node:fs";
import { type Bridge, type Client, hosts } from "./collab.ts";
import type { Session } from "./session.ts";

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
  const r = Bun.spawnSync([lsof, "-nP", "-a", "-iTCP@127.0.0.1:" + port, "-sTCP:ESTABLISHED", "-Fpcn"], {
    timeout: 2000,
    stderr: "ignore",
  });
  return lsofPeers(r.stdout.toString(), port);
}
export function attachShared(bridge: Bridge, client: Client, ignore: (pid: number) => boolean = () => false) {
  const known = new Map<number, Session>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  function scan() {
    if (stopped) return;
    for (const [pid, s] of known) if (s.ended) known.delete(pid);
    if (!bridge.pending()) return;
    const port = Number(new URL(bridge.relay).port);
    const pids = clients(port);
    if (![...pids].some((p) => !known.has(p) && !ignore(p))) return;
    const listing = hosts(client);
    for (const h of listing) {
      if (!pids.has(h.pid) || known.has(h.pid) || ignore(h.pid) || !h.relayConnected) continue;
      if (h.access !== "view" && h.access !== "control") continue;
      try {
        const meta = h as typeof h & { sessionName?: string; cwd?: string };
        const clean = (v?: string) =>
          (v ?? "")
            .replace(/[^\p{L}\p{N} _·().-]/gu, " ")
            .trim()
            .slice(0, 21)
            .trim();
        const label = clean(meta.sessionName) || clean(meta.cwd?.split("/").pop()) || "OMP";
        const s = bridge.grant(client, h, h.access, "Mac · " + label + " " + String(h.pid));
        s.expires = Date.now() + 12 * 3600000;
        known.set(h.pid, s);
      } catch {
        /* Never broaden the selection on a stale registry or a failed handshake. */
      }
    }
  }
  timer = setInterval(() => {
    try {
      scan();
    } catch {}
  }, 1600);
  timer.unref();
  return {
    scan,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
