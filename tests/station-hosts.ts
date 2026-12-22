// Two independent test hosts behind loopback, with separate synthetic Access
// issuers, paired-device stores and rooms. No OMP, public route or user profile.
import { createInterface } from "node:readline";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { scratchRoot } from "./scratch.mjs";
import { accessSite, authorize } from "../src/access.ts";
import { Session } from "../src/session.ts";
import { createService } from "../src/service.ts";
import { Devices } from "../src/devices.ts";
import { Desk } from "../src/desk.ts";

const scratch = mkdtempSync(join(scratchRoot(), "opk-station-"));
const domain = "example.test";
let serial = 0;
async function make(id: string, name: string) {
  const site = { host: id + "." + domain, team: "mock-" + id },
    dir = join(scratch, id);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const keys = await generateKeyPair("RS256"),
    kid = "test";
  const identity = { email: "operator@example.invalid", aud: "a".repeat(64) };
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid }] });
  const token = await new SignJWT({ type: "app", email: identity.email })
    .setProtectedHeader({ alg: "RS256", kid })
    .setSubject("test")
    .setIssuedAt()
    .setIssuer(accessSite(site).issuer)
    .setAudience([identity.aud])
    .setExpirationTime("12m")
    .sign(keys.privateKey);
  const devices = new Devices(dir);
  const socket = join(dir, "station-" + ++serial + ".sock");
  function permit(allow: boolean) {
    writeFileSync(
      join(dir, "hosts-v2.json"),
      JSON.stringify({
        version: 2,
        name,
        peers: id === "home" ? [{ origin: "https://office.example.test", name: "Office" }] : [],
        allowed: id === "office" && allow ? ["https://home.example.test"] : [],
      }),
      { mode: 0o600 },
    );
  }
  permit(true);
  const app = await createService({
    trial: {
      socket,
      host: site.host,
      allow: authorize(identity, jwks, site),
      ensureRoom: async () => {
        throw Error("not available");
      },
      terminal: {
        port: 0,
        devices,
        open: (b) => new Desk(b, { data: join(dir, "data"), work: join(dir, "work"), operatorRoot: dir }),
      },
    },
  });
  const sent: string[] = [];
  const s = new Session(
    name + " build",
    "control",
    id + "-work",
    (m) => {
      if (m.t === "prompt") {
        sent.push(m.text);
        queueMicrotask(() => s.fromAgent("phone", m.text, crypto.randomUUID()));
      }
    },
    app.bridge.change,
    () => app.bridge.sessions.delete(s.id),
  );
  app.bridge.sessions.set(s.id, s);
  s.initManaged({ kind: "workspace", short: id === "home" ? "aa00bb11" : "cc22dd33", project: "Mobile" });
  s.append("assistant", name + " sample");
  let offline = false;
  async function serve(req: Request, route: string) {
    if (offline) return new Response(null, { status: 503 });
    const pass = new Headers({ host: site.host });
    if (!req.headers.has("x-test-anonymous")) pass.set("cf-access-jwt-assertion", token);
    for (const key of ["origin", "sec-fetch-mode", "sec-fetch-site", "content-type"])
      if (req.headers.has(key)) pass.set(key, req.headers.get(key)!);
    const reply = await fetch("http://localhost" + route, {
      unix: socket,
      headers: pass,
      method: req.method,
      body: req.method === "POST" ? await req.text() : undefined,
      signal: req.signal,
    });
    return new Response(reply.body, { headers: reply.headers, status: reply.status });
  }
  const run = (cmd: string, val: string) => {
    if (cmd === "allow" || cmd === "deny") permit(cmd === "allow");
    if (cmd === "approve" || cmd === "add") {
      devices.confirm(val, cmd === "add", cmd === "add" ? "Tablet" : "Phone");
      app.reconcile();
    }
    if (cmd === "offline" || cmd === "online") offline = cmd === "offline";
    if (cmd === "busy" || cmd === "idle")
      s.receive({ t: "event", event: { type: cmd === "busy" ? "agent_start" : "agent_end" } });
    if (cmd === "revoke") {
      devices.forget();
      app.revoke();
    }
    if (cmd === "state")
      return {
        live: s.live,
        sent,
        paired: devices.list().length,
        queue: s.snapshot().queue,
        background: app.bridge.sessions.size,
      };
    return { ok: true };
  };
  return {
    serve,
    run,
    shutdown: async () => {
      await app.desk?.shutdown();
      app.close();
    },
  };
}
const nodes = new Map([
  ["home", await make("home", "Studio")],
  ["office", await make("office", "Office")],
]);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 38,
  maxRequestBodySize: 1100 * 1024,
  async fetch(req, srv) {
    if (req.headers.get("host") !== "127.0.0.1:" + srv.port) return new Response(null, { status: 403 });
    const path = new URL(req.url).pathname;
    const match = /^\/(home|office)(\/.*)$/.exec(path);
    if (!match || !nodes.has(match[1])) return new Response(null, { status: 404 });
    try {
      return await nodes.get(match[1])!.serve(req, match[2]);
    } catch {
      return new Response(null, { status: 502 });
    }
  },
});
console.log("READY " + server.port);
const input = createInterface({ input: process.stdin, terminal: false });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  server.stop(true);
  await Promise.all([...nodes.values()].map((q) => q.shutdown()));
  rmSync(scratch, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGTERM", () => void close());
process.on("SIGINT", () => void close());
setTimeout(() => void close(), 600000).unref();
for await (const line of input) {
  const [op, name, arg] = line.split(" ");
  if (op === "end") break;
  const m = nodes.get(name)!;
  if (op === "restart") {
    nodes.delete(name);
    await m.shutdown();
    nodes.set(name, await make(name, name === "home" ? "Studio" : "Office"));
    console.log('{"ok":true}');
  } else console.log(JSON.stringify(m.run(op, arg)));
}
await close();
