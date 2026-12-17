import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { request } from "node:http";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { makeBridge, selectHost } from "../src/collab.ts";
import { launchFixture, pause, until, PROBE, MARKER, PROOF } from "../scripts/fixture.ts";
import { previousTrial } from "../scripts/drain.ts";
import { ownerSocket } from "../src/owner.ts";
import { pilotRoom } from "../scripts/pilot.ts";
import { createService } from "../src/service.ts";
import { authorize, HOST, ISSUER } from "../src/access.ts";
import { enterTrial, call, Refused, Ended } from "../src/channel.ts";
import { isolate } from "../scripts/isolation.ts";

const checks: string[] = [];
function verified(what: string) {
  checks.push(what);
  console.log("OK", what);
}
const tx = () => crypto.randomUUID();
const time = Date.now();
const binary = Bun.which("omp")!;
const version = Bun.spawnSync([binary, "--version"]).stdout.toString().trim();
console.log(version);

function entries(folder: string) {
  const files = Array.from(new Bun.Glob("sessions/*/*.jsonl").scanSync({ cwd: folder, absolute: true }));
  assert.equal(files.length, 1, "expected a single desktop transcript");
  return readFileSync(files[0], "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
}
async function desktop() {
  const bridge = makeBridge();
  const f = await launchFixture(bridge.relay, "control", false);
  try {
    if (process.platform === "darwin") {
      const allowed = join(f.home, "allowed.tmp");
      const digest = join(import.meta.dir, "../package.json");
      const check = isolate(f.home, f.binary, [40001]);
      check.pop();
      const r = Bun.spawnSync(
        [
          ...check,
          "/bin/sh",
          "-c",
          'echo ok > "$1"; if /bin/cat "$2" >/dev/null 2>&1; then exit 2; fi; exit 0',
          "test",
          allowed,
          digest,
        ],
        { cwd: f.cwd, env: f.env },
      );
      assert.equal(r.exitCode, 0);
      assert.equal(readFileSync(allowed, "utf8").trim(), "ok");
      verified("macOS child can write in lab and cannot read real project manifest");
    } else console.log("SKIP 沙箱证明（非 macOS）");
    await until(() => f.saw("Echo Test"), "desktop composer", 15000);
    await pause(350);
    await f.type("记住代号 A17");
    await until(() => f.requests.length === 1, "desktop running");
    await pause(1550);
    await f.type("/collab " + bridge.relay);
    await until(() => bridge.pending() === 1, "manual collab");
    await pause(650);
    const h = selectHost(f, f.child.pid);
    const r = bridge.grant(f, h, "control", "已有会话", true);
    await until(() => r.live, "welcome");
    assert.equal(r.snapshot().rows.length, 0);
    verified("manual attach to a running desktop session with no snapshot on phone");
    const id = tx();
    r.send(id, "followUp", "代号是什么");
    r.send(id, "followUp", "代号是什么");
    await until(
      () =>
        r.snapshot().rows.some((x) => x.role === "assistant" && x.text.includes("A17")) &&
        !r.snapshot().working,
      "preserved context",
    );
    assert.equal(f.requests.length, 2);
    assert.ok(f.requests[1].some((s) => s.includes("记住代号 A17")));
    assert.equal(r.snapshot().rows.filter((v) => v.receipt === id).length, 1);
    verified("preexisting token recalled through original OMP turn and duplicate tx dispatched only once");
    r.send(tx(), "followUp", PROBE);
    await until(() => f.proof() && !r.snapshot().working, "write");
    assert.equal(readFileSync(join(f.cwd, MARKER), "utf8").trim(), PROOF + "-" + f.proof());
    assert.equal(r.snapshot().waiting, false);
    verified("YOLO wrote a real, content-verified marker in the temporary workspace without a UI answer");
    await f.type("第二轮，回到桌面");
    await until(
      () => r.snapshot().rows.some((x) => x.role === "assistant" && x.text.includes("两台设备")),
      "desktop sees phone",
    );
    const all = entries(f.agent);
    const header = all.find((e) => e.type === "session");
    assert.equal(header.id, h.sessionId);
    const order = all.flatMap((e) =>
      e.type === "custom_message" && e.customType === "collab-prompt"
        ? ["phone"]
        : e.message?.role === "user"
          ? ["mac"]
          : e.message?.role === "toolResult" && e.message?.toolName === "write"
            ? ["write"]
            : [],
    );
    assert.deepEqual(order, ["mac", "phone", "phone", "write", "mac"]);
    assert.ok(f.requests.at(-1)?.join(" ").includes("代号是什么"));
    assert.ok(!JSON.stringify(r.snapshot()).includes(f.cwd));
    verified("one OMP JSONL lineage: Mac, phone, phone, write, Mac, and no path exported");
    await f.type("/new");
    await until(() => r.ended, "new retires previous grant");
    assert.throws(() => r.send(tx(), "followUp", "wrong session"), /closed/);
    assert.equal(bridge.sessions.size, 0);
    verified("desktop /new invalidates prior grant without retargeting");
  } finally {
    bridge.close();
    await f.close();
  }
}
async function control() {
  const bridge = makeBridge();
  const f = await launchFixture(bridge.relay, "control", true, "always-ask");
  try {
    await until(() => bridge.pending() === 1, "control relay");
    await pause(750);
    const r = bridge.grant(f, selectHost(f, f.child.pid), "control", "对照", true);
    await until(() => r.live, "approval control live");
    r.send(tx(), "followUp", PROBE);
    await until(() => r.snapshot().waiting, "control should wait");
    assert.equal(f.proof(), null);
    assert(!existsSync(join(f.cwd, MARKER)));
    verified("always-ask negative control requested approval and created no file");
  } finally {
    bridge.close();
    await f.close();
  }
}
async function readOnly() {
  const bridge = makeBridge(),
    f = await launchFixture(bridge.relay, "view");
  try {
    await until(() => bridge.pending() === 1, "view relay");
    await pause(700);
    const h = selectHost(f, f.child.pid);
    assert.throws(() => bridge.grant(f, h, "control", "no"), /view/);
    const r = bridge.grant(f, h, "view", "只读", true);
    await until(() => r.live, "readonly");
    await f.type("进度");
    await until(() => r.snapshot().rows.length >= 2, "view turn");
    assert.throws(() => r.send(tx(), "followUp", "no"), /view/);
    verified("host-published view access cannot grant control and still receives the desktop turn");
  } finally {
    bridge.close();
    await f.close();
  }
}
async function remote() {
  // All signed test requests are routed ONLY over a private Unix socket with a throwaway key.
  const root = mkdtempSync(join(scratchRoot(), "opk-")),
    socket = join(root, "live.sock");
  let target = socket;
  const id = { aud: "a".repeat(64), email: "lab@example.invalid" };
  const key = await generateKeyPair("RS256"),
    jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(key.publicKey)), kid: "local" }] });
  const t = await new SignJWT({ type: "app", email: id.email })
    .setProtectedHeader({ alg: "RS256", kid: "local" })
    .setSubject("lab")
    .setIssuedAt()
    .setExpirationTime("5m")
    .setIssuer(ISSUER)
    .setAudience([id.aud])
    .sign(key.privateKey);
  const lab = pilotRoom();
  const service = await createService({
    lab: true,
    trial: { socket, allow: authorize(id, jwks), ensureRoom: lab.ensureRoom, proof: lab.proof },
  });
  const control = join(root, "owner.sock");
  const desktop = ownerSocket(
    control,
    lab,
    () => ({
      isolated: true,
      expires: Date.now() + 60000,
      paired: service.paired(),
      live: !!lab.session?.live,
      count: 0,
      proof: lab.proof(),
      lastAccess: 0,
      counts: {},
    }),
    () => {
      service.revoke();
      service.bridge.revoke();
    },
  );
  const original = globalThis.fetch;
  const mac = (path: string, method = "GET", extra: Record<string, string> = {}) =>
    original("http://pocket.local" + path, { unix: control, method, headers: extra });

  const captures: string[] = [];
  function unix(path: string, method = "GET", payload = "", token = t, host = HOST) {
    return new Promise<Response>((resolve, reject) => {
      const h: Record<string, string> = {
        Host: host,
        Origin: "https://" + host,
        "Content-Type": "application/jose",
      };
      if (token) h["Cf-Access-Jwt-Assertion"] = token;
      const r = request({ socketPath: target, path, method, headers: h }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d) => parts.push(d));
        res.on("end", () => {
          const v = Buffer.concat(parts).toString();
          if (path === "/v1") captures.push(v);
          resolve(new Response(v, { status: res.statusCode }));
        });
      });
      r.on("error", reject);
      r.end(payload);
    });
  }
  try {
    assert.equal(lstatSync(socket).mode & 0o077, 0);
    assert.equal((await unix("/", "GET", "", "")).status, 403);
    assert.equal((await unix("/trial", "POST", "begin", "bad")).status, 403);
    assert.equal((await unix("/", "GET", "", t, "different.invalid")).status, 403);
    assert.equal((await unix("/pair", "POST", "no")).status, 404);
    assert.equal((await unix("/owner", "POST", "no")).status, 404);
    assert.equal((await unix("/r/1234567890?role=host")).status, 403);
    assert.equal(lab.fixture, undefined);
    assert.ok((await (await unix("/")).text()).includes("omp-trial"));
    verified(
      "private origin: socket mode, authenticated host and clean Access denials before starting any OMP",
    );
    globalThis.fetch = (async (url: string, init: any) => {
      assert.ok(["/trial", "/enter", "/v1"].includes(url));
      if (url === "/v1") captures.push(init.body);
      return unix(url, "POST", init.body);
    }) as any;
    const k = await enterTrial();
    const sync = () => call(k, { op: "sync", since: 0 });
    const initial = await sync();
    const room = initial.rooms[0].id;
    assert.equal(initial.rooms.length, 1);
    assert(initial.rooms[0].lab);
    assert.equal(initial.rooms[0].rows.length, 2);
    assert(!k.out.extractable && !k.input.extractable);
    verified("single-use ECDH-ES enrollment starts only an isolated OMP and imports nonexportable keys");
    const write = { op: "send", room, tx: tx(), action: "followUp", text: PROBE };
    await call(k, write);
    const repeat = await call(k, write);
    assert.equal(repeat.duplicate, true);
    await until(() => lab.proof() && !lab.session?.snapshot().working, "remote marker");
    const result = await sync();
    assert.equal(result.proof, lab.proof());
    assert.equal(result.rooms[0].rows.filter((r: any) => r.receipt === write.tx).length, 1);
    assert(!captures.join("").includes(PROBE));
    assert(!captures.join("").includes("数据导入复核"));
    await assert.rejects(call(k, { ...write, room: tx(), tx: tx() }), Refused);
    verified("sealed requests and responses, verified file receipt, duplicate and wrong-room controls");
    assert.equal((await mac("/screen", "GET", { Origin: "https://invalid.example" })).status, 403);
    assert.equal((await unix("/screen")).status, 404);
    assert.equal((await unix("/mac-code", "POST", "no")).status, 404);
    assert.equal((await mac("/mac-code", "POST")).status, 200);
    await until(
      () =>
        lab.session?.snapshot().rows.some((r) => r.role === "mac" && r.text.startsWith("记住代号 PC-")) &&
        !lab.session?.snapshot().working,
      "Mac marker",
    );
    const hint = (await sync()).rooms[0].rows
      .find((r: any) => r.role === "mac" && r.text.startsWith("记住代号 PC-"))
      .text.split(" ")[1];
    await call(k, { ...write, tx: tx(), text: "代号是什么" });
    await until(
      () =>
        lab.session?.snapshot().rows.some((r) => r.role === "assistant" && r.text.includes(hint)) &&
        !lab.session?.snapshot().working,
      "phone sees mac marker",
    );
    await call(k, { ...write, tx: tx(), text: "记住代号 P29B" });
    await until(
      () =>
        lab.session?.snapshot().rows.some((r) => r.role === "phone" && r.text.includes("P29B")) &&
        !lab.session?.snapshot().working,
      "phone marker",
    );
    await pause(250);
    assert.equal((await mac("/mac-ask", "POST")).status, 200);
    await until(
      () => lab.session?.snapshot().rows.some((r) => r.role === "assistant" && r.text.includes("P29B")),
      "Mac sees phone marker",
    );
    const screen = (await (await mac("/screen")).json()) as any;
    assert.ok(screen.rows.some((r: any) => r.role === "assistant" && r.text.includes("P29B")));
    assert.equal(screen.proof, lab.proof());
    verified("separate Mac-only channel: token recalled in both directions and marker receipts match");
    const newLab = pilotRoom();
    target = join(root, "trial.sock");
    const second = await createService({
      lab: true,
      trial: {
        socket: target,
        allow: authorize(id, jwks),
        ensureRoom: newLab.ensureRoom,
        previous: previousTrial(root),
        proof: newLab.proof,
      },
    });
    try {
      const old = await sync();
      assert.equal(old.rooms[0].id, room);
      assert.equal(old.proof, lab.proof());
      const secondTx = { ...write, tx: tx(), text: "通过同一设备继续核对" };
      await call(k, secondTx);
      await until(
        () => lab.session?.snapshot().rows.some((r) => r.receipt === secondTx.tx),
        "old room preserved",
      );
      assert.equal(newLab.fixture, undefined);
      verified("the original paired client can read and write through an isolated rolling upgrade");
      const replacement = await enterTrial();
      const next = await call(replacement, { op: "sync", since: 0, marks: [] });
      assert.notEqual(next.rooms[0].id, room);
      assert.equal(next.proof, null);
      assert.equal(service.paired(), false);
      await assert.rejects(sync(), Ended);
      await call(replacement, { op: "leave" });
      await assert.rejects(call(replacement, { op: "sync", since: 0 }), Ended);
      verified("second pairing revokes the first device, sign-out revokes the second");
    } finally {
      second.close();
      await newLab.close();
    }
  } finally {
    globalThis.fetch = original;
    desktop.stop(true);
    service.close();
    await lab.close();
    rmSync(root, { force: true, recursive: true });
  }
}
const ops: Record<string, () => Promise<void>> = { desktop, control, readOnly, remote };
if (process.argv[2]) await ops[process.argv[2]]();
else for (const test of Object.values(ops)) await test();
console.log(JSON.stringify({ checks: checks.length, durationMs: Date.now() - time, version }));
