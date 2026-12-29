// Two independent test hosts behind loopback, with separate synthetic Access
// issuers, paired-device stores and rooms. No OMP, public route or user profile.
import { createInterface } from "node:readline";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { scratchRoot } from "./scratch.mjs";
import { accessSite, authorize } from "../src/access.ts";
import { Session } from "../src/session.ts";
import { COLLAB_PROTO, type HostFrame } from "@oh-my-pi/pi-wire";
import { localSpeech } from "../src/speech-engine.ts";
import type { QuotaReport } from "../src/usage-types.ts";
import { createService } from "../src/service.ts";
import { Devices } from "../src/devices.ts";
import { Desk } from "../src/desk.ts";

const scratch = mkdtempSync(join(scratchRoot(), "opk-station-"));
const domain = "example.test";
let serial = 0;
const reading = process.argv.includes("--reading");
const inputs = process.argv.includes("--inputs");
let priorRows: { role: "assistant" | "mac" | "phone"; text: string; at: number }[] = [];
async function make(id: string, name: string, restart?: string) {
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
  const book = reading && id === "home";
  const pocketOut = join(dir, "work", "aa00bb11", "Pocket-Out");
  if (book) {
    mkdirSync(join(dir, "data"), { mode: 0o700, recursive: true });
    mkdirSync(pocketOut, { mode: 0o700, recursive: true });
    const workspace =
      restart === "replace" ? "aa00bb11-a222-4123-9000-112233445566" : "aa00bb11-a111-4123-9000-112233445566";
    writeFileSync(
      join(dir, "data", "sessions.json"),
      JSON.stringify([{ id: workspace, short: "aa00bb11", alias: "Studio build", last: Date.now() }]),
      { mode: 0o600 },
    );
  }
  const testInputs = inputs && id === "home";
  const engine = testInputs && process.env.POCKET_QA_VOICE_WAV ? localSpeech() : undefined;
  if (testInputs && process.env.POCKET_QA_VOICE_WAV && !engine) throw Error("Local ASR unavailable");
  let quotas = 0,
    transcriptions = 0,
    audioBytes = 0,
    interrupted = 0,
    voiceMode = "";
  let elapsed = 0;
  let listening = Promise.withResolvers<void>(),
    aborted = Promise.withResolvers<void>();
  const observed = async (p: Promise<void>) => {
    const timeout = AbortSignal.timeout(7000);
    return {
      ok: await Promise.race([
        p.then(() => true),
        new Promise<boolean>((resolve) =>
          timeout.addEventListener("abort", () => resolve(false), { once: true }),
        ),
      ]),
    };
  };
  const quotaFixture = {
    async read(refresh: boolean): Promise<QuotaReport> {
      ++quotas;
      const now = Date.now();
      return {
        state: refresh ? "stale" : "ok",
        checkedAt: now,
        accounts: [
          {
            provider: "openai-codex",
            number: 1,
            plan: "Plus",
            state: "ok",
            fetchedAt: now,
            windows: [
              {
                unit: "percent",
                meter: "standard",
                durationMs: 604800000,
                remainingFraction: refresh ? 0.61 : 0.07,
                resetsAt: now + 29 * 3600000,
              },
            ],
          },
          {
            provider: "openai-codex",
            number: 2,
            plan: "Team 5x",
            state: "limited",
            fetchedAt: now,
            windows: [
              {
                unit: "percent",
                meter: "standard",
                durationMs: 18000000,
                remainingFraction: 0,
                status: "limited",
                resetsAt: now - 60000,
              },
              { unit: "percent", meter: "standard", durationMs: 604800000, remainingFraction: 0.72 },
            ],
          },
        ],
      };
    },
    clear() {},
  };
  const speechFixture = {
    get pid() {
      return engine?.pid;
    },
    async transcribe(pcm: Uint8Array, signal: AbortSignal) {
      transcriptions++;
      audioBytes = pcm.length;
      if (voiceMode === "fail") {
        voiceMode = "";
        throw Error("voiceFailed");
      }
      if (voiceMode === "hold") {
        listening.resolve();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        ++interrupted;
        aborted.resolve();
        throw Error("voiceFailed");
      }
      return engine ? engine.transcribe(pcm, signal) : "Review the local report.";
    },
  };
  const app = await createService({
    ...(testInputs ? { now: () => Date.now() + elapsed } : {}),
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
        ...(testInputs ? { accounts: quotaFixture } : {}),
        ...(testInputs || book ? { speech: speechFixture } : {}),
        open: (b) => new Desk(b, { data: join(dir, "data"), work: join(dir, "work"), operatorRoot: dir }),
      },
    },
  });
  const sent: string[] = [];
  const together = process.argv.includes("--team") && id === "home";
  const records = new Map<string, string[]>();
  let injectFailure = "",
    dropReceipt = false,
    dropped = 0;
  function delivered(s: Session, text: string) {
    s.fromAgent("phone", text, crypto.randomUUID());
    if (!together) return;
    const answer = "Verified by " + s.alias;
    s.receive({ t: "event", event: { type: "agent_start" } });
    setTimeout(() => {
      if (!s.live || s.ended) return;
      s.fromAgent("assistant", answer, crypto.randomUUID());
      s.receive({ t: "event", event: { type: "agent_end" } });
    }, 600).unref();
  }
  const s = new Session(
    name + " build",
    "control",
    id + "-work",
    (m) => {
      if (m.t === "prompt") {
        sent.push(m.text);
        queueMicrotask(() => delivered(s, m.text));
      }
    },
    app.bridge.change,
    () => app.bridge.sessions.delete(s.id),
  );
  app.bridge.sessions.set(s.id, s);
  if (testInputs) {
    s.receive({
      t: "welcome",
      proto: COLLAB_PROTO,
      header: { id: id + "-work", type: "session", cwd: "", title: "Studio", timestamp: "" },
      entryCount: 0,
      readOnly: false,
      agents: [],
      state: {
        cwd: "",
        queuedMessageCount: 0,
        participants: [],
        isStreaming: false,
        model: { id: "echo-test", provider: "openai-codex" },
        contextUsage: { tokens: 3456, contextWindow: 32000 },
      },
    } as unknown as HostFrame);
    s.receive({
      t: "entry",
      entry: {
        type: "message",
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        parentId: null,
        message: {
          role: "assistant",
          stopReason: "stop",
          content: [{ type: "text", text: "Studio sample" }],
          timestamp: Date.now(),
          usage: { input: 5108, output: 164, cacheRead: 2200, cacheWrite: 0, cost: { total: 0.013 } },
        },
      },
    } as unknown as HostFrame);
  } else
    s.initManaged({ kind: "workspace", short: id === "home" ? "aa00bb11" : "cc22dd33", project: "Mobile" });
  if (book && restart) {
    if (restart === "replace") s.append("assistant", "Unrelated replacement");
    else {
      app.bridge.sessions.delete(s.id);
      for (const row of priorRows) s.append(row.role, row.text, undefined, row.at);
      const decoy = new Session(
        name + " build",
        "control",
        "another-work",
        () => {},
        app.bridge.change,
        () => app.bridge.sessions.delete(decoy.id),
      );
      app.bridge.sessions.set(decoy.id, decoy);
      decoy.initManaged({ kind: "workspace", short: "8888aaaa" });
      decoy.append("assistant", "Another workspace, same title");
    }
  } else if (!testInputs) s.append("assistant", name + " sample");
  let attempts = 0,
    resumed = 0,
    begins = 0;
  records.set(s.alias, sent);
  if (together) {
    for (const [alias, scope] of [
      ["Check results", "bb010203"],
      ["Lead", "cc010203"],
      ["Private viewer", "dd010203"],
    ]) {
      const sent: string[] = [];
      records.set(alias, sent);
      const other = new Session(
        alias,
        alias === "Private viewer" ? "view" : "control",
        scope,
        (m) => {
          if (m.t === "prompt") {
            sent.push(m.text);
            if (injectFailure === alias) throw Error("offline");
            queueMicrotask(() => delivered(other, m.text));
          }
        },
        app.bridge.change,
        () => app.bridge.sessions.delete(other.id),
      );
      app.bridge.sessions.set(other.id, other);
      other.initManaged({ kind: "share", short: scope, project: "Validation" });
      other.append("assistant", "A prior answer must not leak into a summary");
    }
  }
  let offline = false;
  let largeReply: { release: () => void; ready: Promise<void>; fail: boolean } | undefined;
  async function serve(req: Request, route: string) {
    if (offline) return new Response(null, { status: 503 });
    const pass = new Headers({
      host: site.host,
      "accept-encoding": req.headers.get("accept-encoding") ?? "identity",
    });
    if (!req.headers.has("x-test-anonymous")) pass.set("cf-access-jwt-assertion", token);
    for (const key of ["origin", "sec-fetch-mode", "sec-fetch-site", "content-type"])
      if (req.headers.has(key)) pass.set(key, req.headers.get(key)!);
    const count = sent.length;
    const body = req.method === "POST" ? await req.text() : undefined;
    if (book && restart) {
      if (route === "/trial" && body === "begin") begins++;
      if (route === "/trial" && body?.startsWith("resume:") && ++attempts === 1)
        return new Response(null, { status: 503 });
      if (route === "/enter" && ++resumed === 1) return new Response(null, { status: 408 });
    }
    const reply = await fetch("http://localhost" + route, {
      // This relay forwards the original encoding headers. Keep the wire
      // bytes intact so a gzip response is decoded only once by its caller.
      decompress: false,
      unix: socket,
      headers: pass,
      method: req.method,
      body,
      signal: req.signal,
    });
    // Delay only the large encrypted response. A concurrent tiny presence
    // poll must stay online, including when a cancelled reader is unwinding.
    if (route === "/v1" && largeReply) {
      const gate = largeReply;
      const bytes = await reply.arrayBuffer();
      if (bytes.byteLength > 65536) {
        await gate.ready;
        if (gate.fail) return new Response(null, { status: 503 });
      }
      return new Response(bytes, { headers: reply.headers, status: reply.status });
    }
    if (dropReceipt && sent.length > count && route === "/v1" && (body?.length || 0) > 540) {
      dropReceipt = false;
      dropped++;
      offline = true;
      await reply.arrayBuffer();
      await Bun.sleep(420);
      return new Response(null, { status: 503 });
    }
    return new Response(reply.body, { headers: reply.headers, status: reply.status });
  }
  const run = (cmd: string, val: string) => {
    if (cmd === "allow" || cmd === "deny") permit(cmd === "allow");
    if (testInputs && cmd === "voice") {
      voiceMode = val;
      listening = Promise.withResolvers<void>();
      aborted = Promise.withResolvers<void>();
    }
    if (testInputs && cmd === "advance") elapsed += 1500;
    if (testInputs && cmd === "listening") return observed(listening.promise);
    if (testInputs && cmd === "aborted") return observed(aborted.promise);
    if (cmd === "holdPart" || cmd === "failPart") {
      const { promise, resolve } = Promise.withResolvers<void>();
      largeReply = { release: resolve, ready: promise, fail: cmd === "failPart" };
      if (largeReply.fail) resolve();
    }
    if (cmd === "resumePart") {
      largeReply?.release();
      largeReply = undefined;
    }
    if (cmd === "approve" || cmd === "add") {
      devices.confirm(val, cmd === "add", cmd === "add" ? "Tablet" : "Phone");
      app.reconcile();
    }
    if (cmd === "offline" || cmd === "online") {
      offline = cmd === "offline";
      app.bridge.change();
    }
    if (cmd === "busy" || cmd === "idle")
      s.receive({ t: "event", event: { type: cmd === "busy" ? "agent_start" : "agent_end" } });
    if (cmd === "revoke") {
      devices.forget();
      app.revoke();
    }
    if (cmd === "delegates") {
      const lead = [...app.bridge.sessions.values()].find((r) => r.alias === "Lead")!;
      if (val === "start") {
        lead.receive({ t: "event", event: { type: "agent_start" } });
        lead.receive({
          t: "event",
          event: {
            type: "tool_execution_start",
            toolName: "task",
            toolCallId: "demo-task",
            args: { description: "NEVER_DISPLAY" },
          },
        });
        for (const [i, agent] of ["explore", "reviewer"].entries()) {
          lead.receive({
            t: "bus",
            channel: "task:subagent:progress",
            data: {
              parentToolCallId: "demo-task",
              progress: {
                id: "private-task-" + i,
                agent,
                status: i ? "running" : "completed",
                toolCount: 4 + i,
                tokens: 510 + i,
                task: "NEVER_DISPLAY",
                currentTool: "read",
                recentOutput: ["NEVER_DISPLAY"],
              },
            },
          });
        }
      } else {
        lead.receive({
          t: "bus",
          channel: "task:subagent:lifecycle",
          data: { parentToolCallId: "demo-task", id: "private-task-1", status: "completed" },
        });
        lead.receive({
          t: "event",
          event: { type: "tool_execution_end", toolCallId: "demo-task", toolName: "task", result: null },
        });
        lead.receive({ t: "event", event: { type: "agent_end" } });
      }
    }
    if (book && cmd === "publish")
      writeFileSync(join(pocketOut, "report.txt"), decodeURIComponent(val), { mode: 0o600 });
    if (book && cmd === "attach") {
      app.bridge.sessions.set(s.id, s);
      app.bridge.change();
    }
    if (book && cmd === "series") {
      s.append("assistant", "```sql\nSELECT 42 AS archived;\n```");
      for (let i = 1; i <= 72; i++)
        s.append(
          "assistant",
          "Chapter " + i + " — reading anchor\nA unique paragraph for mobile return testing.",
        );
    }
    if (cmd === "lose") dropReceipt = true;
    if (cmd === "interrupt") injectFailure = "Check results";
    if (cmd === "change") s.append("mac", "Desktop update");
    if (cmd === "stream")
      s.receive({
        t: "event",
        event: {
          type: "message_update",
          message: {
            role: "assistant",
            content: [{ type: "text", text: decodeURIComponent(val) }],
            model: "test",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } },
            stopReason: "stop",
            timestamp: Date.now(),
          },
        },
      });
    if (cmd === "reply") s.fromAgent("assistant", decodeURIComponent(val), crypto.randomUUID());
    if (cmd === "state")
      return {
        ...(together ? { dropped, records: Object.fromEntries(records) } : {}),
        ...(testInputs ? { quotas, transcriptions, audioBytes, interrupted, canStop: app.canStop() } : {}),
        ...(book ? { attempts, resumed, begins, room: s.id } : {}),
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
      if (book)
        priorRows = s
          .snapshot()
          .rows.flatMap(({ role, text, at }) =>
            role === "mac" || role === "phone" || role === "assistant" ? [{ role, text, at }] : [],
          );
      await app.drain();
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
    nodes.set(name, await make(name, name === "home" ? "Studio" : "Office", arg || "restart"));
    console.log('{"ok":true}');
  } else console.log(JSON.stringify(await m.run(op, arg)));
}
await close();
