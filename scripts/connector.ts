// Only the Mac operator starts this process. Keep credentials out of arguments,
// the server environment, the web bundle and the OMP processes it launches.
import { lstatSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export function connector(root: string) {
  const token = join(root, "tunnel.token");
  const pidfile = join(root, "connector.pid");
  const binary = Bun.which("cloudflared");
  if (!binary) throw Error("cloudflared missing");
  const st = lstatSync(token);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || st.mode & 0o077)
    throw Error("private connector configuration required");
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  function start() {
    if (proc && proc.exitCode === null && !proc.signalCode) return;
    if (existsSync(pidfile)) unlinkSync(pidfile);
    proc = Bun.spawn(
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
        env: { HOME: root, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    );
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
