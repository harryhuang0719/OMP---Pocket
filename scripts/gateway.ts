// A private deployment terminates TLS in an owner-run Caddy process.
// Like the Access connector it can forward to pocket.sock only. Its private
// header is installed by the local operator and overwritten at each request.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { privateFolder } from "../src/workspace.ts";
import { privateOrigin } from "../src/work-items.ts";

export function gateway(root: string, host: string) {
  if (!privateOrigin("https://" + host)) throw Error("invalid settings");
  const config = join(root, "private.caddy"),
    key = join(root, "gateway.secret");
  for (const f of [key, config]) {
    const s = lstatSync(f);
    if (
      !s.isFile() ||
      realpathSync(f) !== f ||
      s.uid !== process.getuid?.() ||
      s.nlink !== 1 ||
      s.mode & 0o077 ||
      s.size > 16384
    )
      throw Error("configuration permissions");
  }
  const tag = readFileSync(key);
  if (tag.length !== 64 || !/^[a-f0-9]{64}$/.test(tag.toString("utf8"))) throw Error("invalid settings");
  const binary = Bun.which("caddy");
  if (!binary) throw Error("Caddy missing");
  const data = privateFolder(join(root, "network-data"));
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  const running = () => !!proc && proc.exitCode === null && proc.signalCode === null;
  function start() {
    if (running()) return;
    proc = Bun.spawn([binary!, "run", "--config", config, "--adapter", "caddyfile"], {
      env: { HOME: root, PATH: "/usr/bin:/bin", XDG_DATA_HOME: data, XDG_CONFIG_HOME: data },
      cwd: root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
  }
  async function stop() {
    const p = proc;
    if (!p || !running()) return;
    p.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (proc === p && running()) p.kill("SIGKILL");
    }, 4000);
    try {
      await p.exited;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    allow: async (headers: Headers) => {
      const proof = Buffer.from(headers.get("x-pocket-relay") || "");
      return (
        proof.length === tag.length &&
        timingSafeEqual(proof, tag) &&
        headers.get("host") === host &&
        headers.get("x-forwarded-proto") === "https" &&
        headers.get("x-pocket-user") === "pocket"
      );
    },
    start,
    stop,
    status: () => (running() ? "private" : "stopped"),
  };
}
