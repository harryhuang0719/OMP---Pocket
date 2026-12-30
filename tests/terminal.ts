import { createHash } from "node:crypto";
import { blockSize } from "../src/transfer.ts";
// Run OAuth-free integration checks using the actual CLI against a private fixture and throwaway JWT key.
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  lstatSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { request } from "node:http";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createService } from "../src/service.ts";
import { authorize, HOST, ISSUER } from "../src/access.ts";
import { enterTrial, call, Refused, Ended, AwaitingDevice, newIdentity } from "../src/channel.ts";
import { launchFixture, pause, until, PROBE } from "../scripts/fixture.ts";
import { controlSocket } from "../src/console.ts";
import { Devices } from "../src/devices.ts";
import { Desk } from "../src/desk.ts";
import { Workspace, WORKSPACE_NOTICE } from "../src/workspace.ts";
import { RPC } from "../src/rpc.ts";
import { makeBridge } from "../src/collab.ts";
import { definitions, parseLine } from "../src/commands.ts";
import { findImageConverter } from "../src/attachments.ts";
import { hostOS } from "../src/platform.ts";
const os = hostOS(),
  imaging = os === "darwin" || findImageConverter() !== undefined;
const root = mkdtempSync(join(scratchRoot(), "opk-desk-")),
  socket = join(root, "incoming.sock"),
  control = join(root, "owner.sock");
const user = { aud: "1".repeat(64), email: "qa@example.invalid" };
const keys = await generateKeyPair("RS256"),
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "test" }] });
const jwt = await new SignJWT({ type: "app", email: user.email })
  .setProtectedHeader({ alg: "RS256", kid: "test" })
  .setSubject("test")
  .setIssuedAt()
  .setExpirationTime("5m")
  .setIssuer(ISSUER)
  .setAudience([user.aud])
  .sign(keys.privateKey);
const devices = new Devices(root),
  gate = makeBridge(),
  f = await launchFixture(gate.relay, "control", false);
const app = await createService({
  trial: {
    socket,
    allow: authorize(user, jwks),
    ensureRoom: async () => {
      throw Error("should not admit");
    },
    terminal: {
      port: 0,
      devices,
      open: (b) =>
        new Desk(b, {
          data: join(root, "data"),
          work: join(root, "work"),
          fixture: f,
          model: "pocketlocal/echo-test",
          effort: "off",
        }),
    },
  },
});
const admin = controlSocket(control, app, devices, () => ({}));
function unix(path: string, method = "GET", body = "", owner = false, token = jwt, origin = HOST) {
  return new Promise<Response>((ok, fail) => {
    const h: Record<string, string> = owner
      ? { host: "pocket.local" }
      : {
          host: HOST,
          origin: "https://" + origin,
          "content-type": "application/jose",
          "cf-access-jwt-assertion": token,
        };
    const r = request(
      { socketPath: owner ? control : socket, path, method, headers: h, agent: false },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d) => parts.push(d));
        res.on("end", () => ok(new Response(Buffer.concat(parts), { status: res.statusCode })));
      },
    );
    r.on("error", fail);
    r.end(body);
  });
}
const op = (path: string, obj: object) => unix(path, "POST", JSON.stringify(obj), true);
const tx = () => crypto.randomUUID();
const fetchOrig = globalThis.fetch;
const checks: string[] = [];
function pass(name: string) {
  checks.push(name);
  console.log("PASS", name);
}
try {
  assert.equal(lstatSync(socket).mode & 0o777, 0o600);
  assert.equal(lstatSync(control).mode & 0o777, 0o600);
  assert.equal((await unix("/", "GET", "", false, "")).status, 403);
  assert.equal((await unix("/approve", "POST", "{}")).status, 404);
  assert.equal((await unix("/control")).status, 404);
  assert.equal((await unix("/trial", "POST", "begin", false, jwt, "other.invalid")).status, 403);
  assert.equal((await unix("/pair", "POST", "none")).status, 404);
  assert.ok((await (await unix("/")).text()).includes("omp-terminal"));
  const official = readFileSync(join(import.meta.dir, "../web/omp/favicon.svg"));
  assert.deepEqual(Buffer.from(await (await unix("/omp/favicon.svg")).arrayBuffer()), official);
  assert.equal((await unix("/manifest.webmanifest")).status, 200);
  pass("single-identity Access, private owner endpoint, same origin, pinned SVG and web manifest");
  globalThis.fetch = (async (path: string, i: any) => {
    assert(["/trial", "/enter", "/v1"].includes(path));
    return unix(path, "POST", i.body);
  }) as any;
  await assert.rejects(enterTrial());
  const a = await newIdentity(),
    b = await newIdentity();
  assert(!a.privateKey.extractable);
  const pending = await enterTrial("", undefined, a).catch((e) => e);
  assert(pending instanceof AwaitingDevice);
  assert.equal(pending.code, devices.state().pending);
  assert.equal((await op("/approve", { code: "wrong" })).status, 409);
  assert(!app.paired());
  assert.equal((await op("/approve", { code: pending.code })).status, 200);
  const k = await enterTrial("", undefined, a);
  assert.equal(app.paired(), true);
  const sync = () => call(k, { op: "sync", since: 0, marks: [] });
  assert.deepEqual((await sync()).rooms, []);
  const firstIndex = await sync();
  assert.match(firstIndex.catalogId, /^[a-f0-9]{32}$/);
  const deltaIndex = (catalogId: string) => call(k, { op: "sync", since: 0, marks: [], catalogId });
  const same = await deltaIndex(firstIndex.catalogId);
  assert.equal(same.catalogId, firstIndex.catalogId);
  assert(!("archive" in same) && !("desktop" in same));
  assert.deepEqual((await sync()).archive, []);
  await assert.rejects(deltaIndex("invalid"), Refused);
  const other = await enterTrial("", undefined, b).catch((e) => e);
  assert(other instanceof AwaitingDevice);
  assert(app.paired());
  assert.deepEqual((await sync()).rooms, []);
  assert.equal((await op("/deny", {})).status, 200);
  assert(new Devices(root).state().enrolled);
  pass("new device requires Mac matching, wrong code refused, second request cannot evict the bound phone");
  const command = (room: string, line: string, id: string = tx()) =>
    call(k, { op: "command", room, line, tx: id });
  const send = (room: string, text: string, id: string = tx()) =>
    call(k, { op: "send", room, text, action: "followUp", tx: id });
  const create = tx();
  let selected = (await command("", "/new Case-A", create)).select;
  const duplicate = (await command("", "/new Case-A", create)).select;
  assert.equal(selected, duplicate);
  await assert.rejects(command("", "/new Case-B", create), Refused);
  let data = await sync();
  const refreshed = await deltaIndex(firstIndex.catalogId);
  assert.notEqual(refreshed.catalogId, firstIndex.catalogId);
  assert.deepEqual(refreshed.archive, data.archive);
  assert(!("archive" in (await deltaIndex(refreshed.catalogId))));
  pass("directory cursor is opt-in, unchanged lists omitted, invalid cursor rejected, fresh list on change");
  const short = data.rooms[0].info.short;
  assert(data.rooms[0].info.yolo);
  assert.equal(data.rooms[0].info.kind, "workspace");
  assert.equal(data.rooms[0].info.model, "echo-test");
  assert.equal(data.archive.length, 1);
  assert(!JSON.stringify(data).includes(root));
  pass("new session through encrypted request, one transaction creates one actual OMP process");
  const notices = (rows: any[]) =>
    rows.filter((m: any) => m.role === "tool" && m.text === WORKSPACE_NOTICE).length;
  assert.equal(notices(data.rooms[0].rows), os === "darwin" ? 0 : 1);
  // The service admits 48 requests a second. Where OMP starts in under a second (the Linux VMs),
  // the requests above and those below would otherwise share one window. The same goes further down.
  await pause(1050);
  const before = f.requests.length;
  for (const bad of [
    "/unknown",
    "/logout",
    "/session delete",
    "/session pin",
    "/usage reset",
    "/voice",
    "/settings",
    "/model external/unknown",
    "/commands/../",
    "/read ../../secret",
    "/new ../escape",
    "/resume ../../another",
  ])
    await assert.rejects(command(selected, bad), Refused);
  for (const bad of ["/session delete", "／new", "! echo nope", "@/outside", "  /command"])
    await assert.rejects(send(selected, bad), Refused);
  await command(selected, "/session info");
  await command(selected, "/context");
  const beforeUsage = (await sync()).rooms[0].rows;
  const usage = await command(selected, "/usage");
  assert.match(usage.text, /工作区统计[\s\S]*输入\s+0[\s\S]*输出\s+0/);
  assert.equal((await command(selected, "/usage show")).text, usage.text);
  assert.deepEqual((await sync()).rooms[0].rows, beforeUsage);
  await command(selected, "/tools");
  await command(selected, "/rename 手机目录");
  await command(selected, "/effort");
  const model = await command(selected, "/model");
  assert(model.options.some((v: string) => v === "pocketlocal/echo-test"));
  await command(selected, "/model pocketlocal/echo-test");
  assert.equal((await sync()).rooms[0].alias, "手机目录");
  assert.equal(f.requests.length, before);
  pass(
    "real /session, /context, /usage, /tools, /effort, /model and /rename execute with zero LLM turns; malformed commands stay local",
  );
  await pause(1050);
  const projectProbe = { op: "projectHub", epoch: firstIndex.client.epoch };
  for (const probe of [
    projectProbe,
    { op: "projectHeadings", epoch: projectProbe.epoch, project: "a".repeat(32) },
  ]) {
    await assert.rejects(call(k, probe), /newMode/);
    await assert.rejects(call(k, { ...probe, root: "extra" }), /format/);
    await assert.rejects(call(k, { ...probe, epoch: -1 }), /stale/);
  }
  pass("project metadata is disabled on isolated hosts and checks the exact controller epoch");
  const probeResources = { op: "resources", epoch: firstIndex.client.epoch, keep: [] };
  const memory = await call(k, probeResources);
  assert.equal(memory.rows.length, 1);
  assert.equal(memory.rows[0].kind, "workspace");
  assert.equal(memory.rows[0].room, selected);
  assert(memory.host.memoryMB > 0);
  assert.deepEqual(memory.speech, { state: "unavailable" });
  if (process.platform === "darwin") assert(memory.host.footprintMB > 0 && memory.rows[0].footprintMB > 0);
  assert(!memory.rows[0].eligible && memory.rows[0].memoryMB > 0);
  assert(
    !("minutes" in memory) &&
      !JSON.stringify(memory).includes(root) &&
      !JSON.stringify(memory).includes("pid"),
  );
  await assert.rejects(call(k, { ...probeResources, epoch: -1 }), /stale/);
  await assert.rejects(call(k, { ...probeResources, keep: [2] }), /format/);
  await assert.rejects(call(k, { ...probeResources, key: selected }), /format/);
  await assert.rejects(
    call(k, { op: "releaseIdle", epoch: firstIndex.client.epoch, check: memory.check, keep: [] }),
    /stale/,
  );
  await assert.rejects(
    call(k, { op: "idlePolicy", epoch: firstIndex.client.epoch, check: memory.check, minutes: 15 }),
    /stale/,
  );
  pass("isolated RSS with no process handle or cleanup authority, exact controller epoch and shape");
  await send(selected, "记住代号 ABC83");
  await until(async () => {
    const r = (await sync()).rooms[0];
    return !r.working && r.rows.some((v: any) => v.role === "assistant" && v.text.includes("已记录"));
  }, "real RPC message");
  const write = tx();
  await send(selected, PROBE, write);
  await send(selected, PROBE, write);
  const folder = join(root, "work", short);
  await until(
    () => !!existsSync(join(folder, "omp-pocket-proof.txt")) && !app.bridge.sessions.get(selected)?.busy,
    "real write in workspace",
    18500,
  );
  assert(readFileSync(join(folder, "omp-pocket-proof.txt"), "utf8").startsWith("yolo-local-proof-v1-"));
  await command(selected, "/ls");
  await command(selected, "/read omp-pocket-proof.txt");
  const r = (await sync()).rooms[0];
  assert.equal(r.rows.filter((m: any) => m.role === "tool" && m.text.includes("write")).length, 1);
  const turnsBeforeRead = f.requests.length;
  const report = await call(k, {
    op: "usage",
    kind: "session",
    room: selected,
    refresh: false,
    scope: data.library.reviewScopes[selected].id,
    epoch: data.client.epoch,
  });
  assert.equal(report.source, "workspace");
  assert.equal(report.prompts, 2);
  assert.equal(report.tools, 1);
  assert.equal(report.requests, 3);
  assert.equal(f.requests.length, turnsBeforeRead);
  assert(!JSON.stringify(report).includes(root));
  pass("one workspace write, idempotent retry, /ls and /read scoped to that workspace");
  await pause(1050);
  const sample = readFileSync(join(import.meta.dir, "../web/omp/favicon-192x192.png"));
  const chunk = (id: string, name: string, content: Buffer, offset = 0) => ({
    op: "upload",
    room: selected,
    id,
    name,
    size: content.length,
    hash: createHash("sha256").update(content).digest("hex"),
    offset,
    data: content.subarray(offset, offset + blockSize).toString("base64"),
  });
  const first = tx(),
    second = tx(),
    testData = Buffer.alloc(blockSize + 177, 65);
  await assert.rejects(call(k, chunk(tx(), "../private.txt", sample)), Refused);
  await assert.rejects(call(k, { ...chunk(tx(), "bad.txt", sample), hash: "0".repeat(64) }), Refused);
  await assert.rejects(call(k, chunk(tx(), "late.txt", testData, blockSize)), Refused);
  const beforeFiles = f.requests.length;
  for (const offset of [0, 0, blockSize]) await call(k, chunk(first, "行程表.txt", testData, offset));
  if (imaging) await call(k, chunk(second, "屏幕截图.png", sample));
  else
    await assert.rejects(
      call(k, chunk(second, "屏幕截图.png", sample)),
      (e) => e instanceof Refused && e.message === "imageTool",
    );
  assert.equal(app.desk!.canStop, false, "the operator must not stop the service during an upload");
  assert.equal(f.requests.length, beforeFiles);
  const packet = {
    op: "send",
    room: selected,
    tx: tx(),
    action: "followUp",
    text: "核对两份附件",
    files: imaging ? [first, second] : [first],
  };
  await call(k, packet);
  await call(k, packet);
  await until(
    () => f.requests.length > beforeFiles && !app.bridge.sessions.get(selected)?.busy,
    "native image delivery",
    20000,
  );
  assert.equal(f.requests.length, beforeFiles + 1, "duplicate with attachment dispatches once");
  assert.equal(f.imageCounts.at(-1), imaging ? 1 : 0, "native model receives an actual image block");
  const incoming = join(folder, "attachments");
  assert.equal(readdirSync(incoming).length, 1);
  const upload = join(incoming, readdirSync(incoming)[0]);
  assert(readFileSync(join(upload, "1-行程表.txt")).equals(testData));
  if (imaging) assert(readFileSync(join(upload, "2-屏幕截图.png")).equals(sample));
  else assert.deepEqual(readdirSync(upload), ["1-行程表.txt"]);
  assert(!JSON.stringify(await sync()).includes(sample.toString("base64").slice(0, 70)));
  if (imaging)
    pass(
      "encrypted chunked file + native image, byte-for-byte originals, verified digest, duplicate and path guards",
    );
  else {
    pass(
      "encrypted chunked file, verified digest, duplicate and path guards; photo refused at its first chunk with imageTool",
    );
    console.log("SKIP native image block：没有图片转换工具（ImageMagick）");
  }
  const additional = (await command(selected, "/new Case-B")).select;
  await pause(1050);
  const reviewFile = join(folder, "review-check.csv");
  writeFileSync(reviewFile, "approved,25\n");
  const revision = async () =>
    (await call(k, { op: "files", room: selected })).files.find((q: any) => q.name === "review-check.csv")
      .key;
  const key1 = await revision();
  const reviewSend = {
    op: "send",
    room: selected,
    epoch: (await sync()).client.epoch,
    action: "followUp",
    tx: tx(),
    review: [key1],
    text: "复核已选记录。",
  };
  const beforeReview = f.requests.length;
  await assert.rejects(call(k, { ...reviewSend, room: additional }), /reviewChanged/);
  for (const invalid of [[], ["relative/path"], [key1, key1], ["123"], true, null])
    await assert.rejects(call(k, { ...reviewSend, review: invalid }), Refused);
  await assert.rejects(call(k, { ...reviewSend, action: "steer" }), Refused);
  await assert.rejects(call(k, { ...reviewSend, text: "/new demo" }), Refused);
  await assert.rejects(call(k, { ...reviewSend, epoch: -2 }), /stale/);
  writeFileSync(reviewFile, "replaced,1250\n");
  await assert.rejects(call(k, reviewSend), /reviewChanged/);
  assert.equal(f.requests.length, beforeReview);
  const accepted = { ...reviewSend, review: [await revision()] };
  await call(k, accepted);
  await call(k, accepted);
  await assert.rejects(call(k, { ...accepted, tx: tx(), text: "不自动排队。" }), /busy/);
  await until(
    () => f.requests.length > beforeReview && !app.bridge.sessions.get(selected)?.busy,
    "review receipt",
  );
  assert.equal(f.requests.length, beforeReview + 1);
  assert.equal((await call(k, { op: "receipt", room: selected, tx: reviewSend.tx })).status, "observed");
  unlinkSync(reviewFile);
  await assert.rejects(call(k, { ...accepted, tx: tx() }), /reviewChanged/);
  assert.equal(f.requests.length, beforeReview + 1);
  pass(
    "review messages require exact room, epoch and current originals at dispatch; no queuing or duplicate inference",
  );
  await pause(1050);
  assert.notEqual(additional, selected);
  assert.equal((await sync()).rooms.length, 2);
  await assert.rejects(command(additional, "/read omp-pocket-proof.txt"), Refused);
  await command(selected, "/close");
  await assert.rejects(send(selected, "stale"), Refused);
  const restored = (await command(additional, "/resume " + short)).select;
  assert.notEqual(restored, selected);
  const item = (await sync()).rooms.find((x: any) => x.id === restored);
  assert.equal(item.alias, "手机目录");
  assert.equal(notices(item.rows), os === "darwin" ? 0 : 1);
  assert(item.rows.some((r: any) => r.text.includes("ABC83")));
  assert.equal((await op("/input", { id: restored, text: "代号是什么" })).status, 200);
  await until(async () => {
    const w = (await sync()).rooms.find((r: any) => r.id === restored);
    return w.rows.some((m: any) => m.role === "assistant" && m.text.includes("ABC83")) && !w.working;
  }, "Mac follows phone after resume");
  pass(
    "independent files and conversation IDs, resume preserved context, old handles denied and Mac continued same session",
  );
  const store = join(root, "data", short);
  const journals = readdirSync(store).filter((n) => n.endsWith(".jsonl"));
  assert(journals.length > 0, "OMP journal found");
  for (const name of journals)
    assert(!readFileSync(join(store, name), "utf8").includes(WORKSPACE_NOTICE), "notice stays out of OMP");
  await command(restored, "/clear");
  assert(existsSync(join(folder, "omp-pocket-proof.txt")));
  assert(
    !(await sync()).rooms.find((x: any) => x.id === restored).rows.some((m: any) => m.text.includes("ABC83")),
  );
  pass("/clear resets OMP context without deleting workspace files");
  const ws = new Workspace(folder);
  for (const input of ["../other", "/private/tmp", ".env", ".omp/config.yml", "~/Desktop"]) {
    assert((await ws.run("write", { path: input, content: "no" })).isError);
  }
  symlinkSync(join(root, "device.json"), join(folder, "other.txt"));
  assert((await ws.run("read", { path: "other.txt" })).isError);
  unlinkSync(join(folder, "other.txt"));
  assert(!(await ws.run("write", { path: "app.js", content: "console.log(6 * 7)" })).isError);
  if (os === "darwin") {
    assert.equal((await ws.run("bash", { command: "node app.js" })).text.trim(), "exit 0\n42");
    const outside = join(root, "sibling");
    writeFileSync(outside, "not for child");
    for (const cmd of ["touch ../elsewhere", "cat ../../sibling", "touch .env", "mkdir .omp"])
      assert((await ws.run("bash", { command: cmd })).isError);
    assert(!existsSync(join(root, "work/elsewhere")));
    pass(
      "sandbox permits normal Node programs, rejects path traversal, symlink reads, sibling writes and settings injection",
    );
  } else {
    const listing = readdirSync(folder).sort();
    for (const command of ["node app.js", "touch made-by-bash", "touch ../elsewhere", "mkdir .omp"])
      assert.deepEqual(await ws.run("bash", { command }), { text: "unsupported tool", isError: true });
    assert.deepEqual(readdirSync(folder).sort(), listing);
    assert(!existsSync(join(root, "work/elsewhere")));
    pass("bash is not a workspace tool here: refused as unsupported, no files created; path guards hold");
  }
  const probeId = crypto.randomUUID(),
    probeShort = probeId.slice(0, 8);
  const probe = await RPC.start({
    directory: join(root, "work", probeShort),
    store: join(root, "data", probeShort),
    sessionId: probeId,
    alias: "Linux 分支",
    short: probeShort,
    fixture: f,
    model: "pocketlocal/echo-test",
    effort: "off",
    os: "linux",
    onChange: () => {},
    onClose: () => {},
  });
  try {
    assert.deepEqual(
      probe.session.snapshot().rows.map((m) => [m.role, m.text]),
      [["tool", WORKSPACE_NOTICE]],
    );
  } finally {
    probe.session.close();
    await probe.finish();
  }
  for (const name of readdirSync(join(root, "data", probeShort)).filter((n) => n.endsWith(".jsonl")))
    assert(!readFileSync(join(root, "data", probeShort, name), "utf8").includes(WORKSPACE_NOTICE));
  pass("Linux RPC branch: real OMP accepts five tools without bash; notice shown by Pocket only");
  const c = await newIdentity(),
    t = (await enterTrial("", undefined, c).catch((e) => e)) as AwaitingDevice;
  assert.equal((await op("/approve", { code: t.code })).status, 200);
  await assert.rejects(sync(), Ended);
  const otherKey = await enterTrial("", undefined, c);
  assert.equal((await call(otherKey, { op: "sync", since: 0 })).rooms.length, 2);
  assert.equal((await op("/forget", {})).status, 200);
  await assert.rejects(call(otherKey, { op: "sync", since: 0 }), Ended);
  assert(!new Devices(root).state().enrolled);
  pass("device replacement, owner revocation and persistent public-key removal");
  for (const d of definitions) assert.equal(parseLine("/" + d.name)?.spec, d);
  console.log("PASS", checks.length, "groups;", definitions.length, "unique top-level commands");
} finally {
  globalThis.fetch = fetchOrig;
  admin.stop(true);
  await app.desk?.shutdown();
  app.close();
  gate.close();
  await f.close();
  rmSync(root, { recursive: true, force: true });
}
