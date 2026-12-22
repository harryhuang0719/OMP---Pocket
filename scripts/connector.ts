// Only the host operator starts this process. Keep credentials out of arguments,
// the server environment, the web bundle and the OMP processes it launches.
import { lstatSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { HOST, serviceLang, type HostOS } from "../src/platform.ts";

// cloudflared gets a fixed environment: no proxies, no credentials, the service locale.
export function connectorEnv(root: string, os: HostOS = HOST): Record<string, string> {
  return { HOME: root, PATH: "/usr/bin:/bin", LANG: serviceLang(os) };
}
export const RESTART_FIRST_MS = 5000;
export const RESTART_MAX_MS = 60000;
export function nextRestartDelay(previous: number): number {
  return previous > 0 ? Math.min(previous * 2, RESTART_MAX_MS) : RESTART_FIRST_MS;
}
// Set only by `./omp-pocket serve` (systemd). Removed here so native sessions inherit the manual-start environment.
export function takeSupervised(env: Record<string, string | undefined> = process.env): boolean {
  const supervised = env.POCKET_SUPERVISED === "1";
  delete env.POCKET_SUPERVISED;
  return supervised;
}
export type RestartTimers = { set(run: () => void, ms: number): unknown; clear(handle: unknown): void };
export type ConnectorOptions = {
  supervised?: boolean;
  binary?: string;
  timers?: RestartTimers;
  log?: (line: string) => void;
};
const realTimers: RestartTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
export function connector(root: string, options: ConnectorOptions = {}) {
  const token = join(root, "tunnel.token");
  const pidfile = join(root, "connector.pid");
  const binary = options.binary ?? Bun.which("cloudflared");
  if (!binary) throw Error("cloudflared missing");
  const st = lstatSync(token);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || st.mode & 0o077)
    throw Error("private connector configuration required");
  const timers = options.timers ?? realTimers;
  const log = options.log ?? ((line: string) => console.log(line));
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  let stopping = false,
    delay = 0,
    pending: unknown;
  function start() {
    if (pending !== undefined) timers.clear(pending);
    pending = undefined;
    if (proc && proc.exitCode === null && !proc.signalCode) return;
    if (existsSync(pidfile)) unlinkSync(pidfile);
    const child = (proc = Bun.spawn(
      [
        binary!,
        "tunnel",
        "--config",
        join(root, "connector.yml"),
        "--no-autoupdate",
        "--metrics",
        "127.0.0.1:0",
        "--pidfile",
        pidfile,
        "--grace-period",
        "2s",
        "run",
        "--token-file",
        token,
      ],
      {
        cwd: root,
        env: connectorEnv(root),
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    ));
    if (options.supervised) void child.exited.then(() => exited(child));
  }
  // Supervised only: restart after an unexpected exit, never while stopping.
  function exited(child: ReturnType<typeof Bun.spawn>) {
    if (stopping || child !== proc) return;
    if (registered(child)) delay = 0;
    delay = nextRestartDelay(delay);
    log(`Connector exited; restarting in ${delay / 1000} s.`);
    pending = timers.set(() => {
      pending = undefined;
      if (stopping) return;
      try {
        start();
      } catch {
        log("Connector restart failed.");
        exited(child);
      }
    }, delay);
  }
  function registered(child: ReturnType<typeof Bun.spawn>) {
    try {
      return readFileSync(pidfile, "utf8").trim() === String(child.pid);
    } catch {
      return false;
    }
  }
  function status() {
    if (!proc || proc.exitCode !== null || proc.signalCode) return "stopped";
    // cloudflared writes its PID after the first successful edge connection.
    // This is not a substitute for checking DNS, the Access redirect and Safari.
    try {
      if (readFileSync(pidfile, "utf8").trim() === String(proc.pid)) return "registered";
    } catch {}
    return "starting";
  }
  async function stop() {
    stopping = true;
    if (pending !== undefined) timers.clear(pending);
    pending = undefined;
    if (proc && proc.exitCode === null && !proc.signalCode) {
      const child = proc;
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
      await child.exited;
      clearTimeout(timer);
    }
  }
  return { start, status, stop };
}
