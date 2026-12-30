import { expect, test } from "bun:test";
import { COLLAB_PROTO, type HostFrame } from "@oh-my-pi/pi-wire";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { Session, NAME, type Mode, type Outbound } from "../src/session.ts";
import { authorize, HOST, ISSUER } from "../src/access.ts";
import { box, unbox, secret, importKey } from "../src/channel.ts";
import { createService } from "../src/service.ts";

const uuid = () => crypto.randomUUID();
const ID = "isolated-session";
const welcome = (mode: Mode = "control", n = 0, id = ID): HostFrame => ({
  t: "welcome",
  proto: COLLAB_PROTO,
  header: { type: "session", id, cwd: "/sensitive/path", timestamp: "", title: "hidden-title" },
  entryCount: n,
  state: { cwd: "SECRET", participants: [], queuedMessageCount: 0, isStreaming: false },
  agents: [],
  readOnly: mode === "view",
});
function start(mode: Mode = "control", n = 0) {
  const sent: Outbound[] = [];
  const room = new Session(
    "复核",
    mode,
    ID,
    (m) => {
      sent.push(m);
    },
    () => {},
    () => {},
  );
  room.receive(welcome(mode, n));
  return { room, sent };
}
function entry(room: Session, content: any) {
  room.receive({ t: "entry", entry: { id: uuid(), parentId: null, timestamp: "", ...content } });
}
test("empty host snapshot and zero final chunk are legal", () => {
  const { room } = start();
  room.receive({ t: "snapshot-chunk", entries: [], final: true });
  expect(room.live).toBe(true);
});
test("snapshot is ignored and cannot admit writes before it is complete", () => {
  const { room } = start("control", 1);
  expect(() => room.send(uuid(), "followUp", "where")).toThrow("closed");
  room.receive({
    t: "snapshot-chunk",
    entries: [
      {
        type: "message",
        message: { role: "user", content: "private snapshot", timestamp: 2 },
        id: "old",
        parentId: null,
        timestamp: "",
      },
    ],
    final: true,
  });
  expect(room.live).toBeTrue();
  expect(room.snapshot().rows).toHaveLength(0);
});
test("wrong conversation, mismatched permission, duplicate welcome and malformed snapshot terminate access", () => {
  for (const f of [
    welcome("control", 0, "other"),
    welcome("view"),
    { ...welcome(), proto: -1 },
  ] as HostFrame[]) {
    const r = new Session(
      "t",
      "control",
      ID,
      () => {},
      () => {},
      () => {},
    );
    r.receive(f);
    expect(r.ended).toBeTrue();
  }
  const a = start().room;
  a.receive(welcome());
  expect(a.ended).toBeTrue();
  const b = start("control", 2).room;
  b.receive({ t: "snapshot-chunk", entries: [], final: true });
  expect(b.ended).toBeTrue();
});
test("read-only rejects messages and interrupt on the server", () => {
  const { room, sent } = start("view");
  for (const action of ["followUp", "steer", "stop"] as const)
    expect(() => room.send(uuid(), action, "x")).toThrow("view");
  expect(sent).toHaveLength(0);
});
test("only intended text and assistant content are projected", () => {
  const { room } = start();
  for (const message of [
    { role: "developer", content: "SECRET" },
    { role: "user", synthetic: true, content: "SECRET" },
    { role: "toolResult", content: "SECRET" },
    { role: "assistant", stopReason: "error", errorMessage: "SECRET" },
    {
      role: "assistant",
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: "SECRET" },
        { type: "toolCall", arguments: "SECRET" },
        { type: "text", text: "visible" },
      ],
    },
  ]) {
    entry(room, { type: "message", message });
  }
  entry(room, { type: "custom_message", customType: "other", content: "SECRET", display: true });
  const snap = room.snapshot();
  expect(JSON.stringify(snap)).not.toMatch(/SECRET|sensitive|hidden-title/);
  expect(snap.rows.map((r) => r.text)).toEqual(["visible"]);
});
test("long assistant diagrams survive streaming, final delivery and restored history within the row budget", () => {
  const { room } = start();
  const drawing =
    '```svg\n<svg viewBox="0 0 100 100"><desc>' + "内容".repeat(5000) + '</desc><circle r="5"/></svg>\n```';
  room.receive({
    t: "event",
    event: {
      type: "message_update",
      message: {
        role: "assistant",
        content: [{ type: "text", text: drawing }],
        model: "test",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } },
        stopReason: "stop",
        timestamp: Date.now(),
      },
    },
  });
  expect(room.snapshot().stream).toBe(drawing);
  room.fromAgent("assistant", drawing, uuid());
  room.append("assistant", drawing);
  expect(room.snapshot().rows.map((r) => r.text)).toEqual([drawing, drawing]);
  expect(room.snapshot().stream).toBe("");
  room.append("assistant", "```mermaid\n" + "a".repeat(35000));
  room.append("assistant", "x".repeat(6001));
  room.append("tool", drawing);
  const [, , long, plain, receipt] = room.snapshot().rows;
  expect(long.text.indexOf("\n…")).toBe(32000);
  expect(plain.text.indexOf("\n…")).toBe(6000);
  expect(receipt.text.indexOf("\n…")).toBe(6000);
});
test("idempotence and distinct states for sent, observed and mismatched input", () => {
  const { room, sent } = start(),
    tx = uuid();
  expect(room.send(tx, "followUp", "继续").status).toBe("sending");
  expect(room.send(tx, "followUp", "继续").duplicate).toBeTrue();
  expect(() => room.send(tx, "followUp", "different")).toThrow("conflict");
  expect(() => room.send(uuid(), "steer", "another")).toThrow("pending");
  expect(sent).toEqual([{ t: "prompt", text: "继续", followUp: true }]);
  entry(room, {
    type: "custom_message",
    customType: "collab-prompt",
    display: true,
    content: "继续",
    details: { from: NAME },
  });
  expect(room.snapshot().pending).toBeNull();
  expect(room.send(tx, "followUp", "继续").status).toBe("observed");
  expect(() => room.send(uuid(), "steer", "继续")).toThrow("repeat");
  expect(sent).toHaveLength(1);
});
test("follow-up and interruption are distinct operations", () => {
  const { room, sent } = start();
  expect(() => room.send(uuid(), "stop", "")).toThrow("idle");
  room.receive({ t: "event", event: { type: "agent_start" } });
  expect(room.send(uuid(), "followUp", "B").status).toBe("queued");
  expect(room.send(uuid(), "stop", "").status).toBe("requested");
  expect(sent).toEqual([{ t: "abort" }]);
  expect(room.snapshot().saved?.text).toBe("B");
  expect(room.snapshot().pending).toBeNull();
  const b = start();
  b.room.send(uuid(), "steer", "不同指令");
  expect(b.sent).toEqual([{ t: "prompt", text: "不同指令" }]);
});
test("sensitive host UI questions remain on the Mac, no raw answer channel", () => {
  const { room, sent } = start();
  room.receive({ t: "ui-request", request: { reqId: 77, title: "SECRET", kind: "editor" } as any });
  expect(() => room.send(uuid(), "followUp", "L")).toThrow("waiting");
  expect(() => room.send(uuid(), "ui-response" as any, "L")).toThrow("action");
  expect(JSON.stringify(room.snapshot())).not.toContain("SECRET");
  expect(sent).toHaveLength(0);
  room.receive({ t: "ui-request-end", reqId: 77 });
  expect(room.snapshot().waiting).toBeFalse();
});
test("bad text, control characters and oversized input rejected", () => {
  const { room } = start();
  for (const msg of ["", "   ", "X".repeat(2001), "\x00a", "\x1b[0m"])
    expect(() => room.send(uuid(), "followUp", msg)).toThrow("text");
});
test("closed room is unavailable; no mutation after a host switch", () => {
  const { room, sent } = start();
  room.receive({ t: "bye", reason: "changed" });
  expect(() => room.send(uuid(), "followUp", "X")).toThrow("closed");
  expect(sent).toHaveLength(0);
});
test("unconfirmed sends never retry", () => {
  let n = 0;
  const room = new Session(
    "t",
    "control",
    ID,
    () => {
      n++;
      throw Error();
    },
    () => {},
    () => {},
  );
  room.receive(welcome());
  const tx = uuid();
  expect(room.send(tx, "followUp", "A").status).toBe("unknown");
  expect(room.send(tx, "followUp", "A").status).toBe("unknown");
  expect(n).toEqual(1);
});
test("projections stay bounded and suppress duplicate IDs", () => {
  const { room } = start();
  for (let i = 0; i < 74; i++)
    entry(room, { type: "message", id: String(i), message: { role: "user", content: "r" + i } });
  entry(room, { type: "message", id: "73", message: { role: "user", content: "dup" } });
  expect(room.snapshot().rows).toHaveLength(60);
  expect(room.snapshot().rows.at(-1)?.text).toBe("r73");
});
test("application gate rejects wrong audience, identity, issuer, expired tokens, wrong token type, bad signature and wrong Host", async () => {
  const keys = await generateKeyPair("RS256"),
    jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "lab" }] });
  const id = { aud: "a".repeat(64), email: "tester@example.invalid" };
  const allow = authorize(id, jwks);
  const good = {
    iss: ISSUER,
    email: id.email,
    aud: [id.aud],
    sub: "test",
    type: "app",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 120,
  };
  const headers = async (props: Record<string, unknown>) =>
    new Headers({
      host: HOST,
      "cf-access-jwt-assertion": await new SignJWT({ ...good, ...props })
        .setProtectedHeader({ alg: "RS256", kid: "lab" })
        .sign(keys.privateKey),
    });
  expect(await allow(await headers({}))).toBeTrue();
  for (const claims of [
    { email: "other@example.invalid" },
    { iss: "https://invalid.example" },
    { aud: ["other"] },
    { sub: "" },
    { exp: 1 },
    { type: "org" },
    { iat: good.iat + 300 },
  ]) {
    expect(await allow(await headers(claims))).toBeFalse();
  }
  const wrong = await headers({});
  wrong.set("host", "localhost");
  expect(await allow(wrong)).toBeFalse();
  expect(
    await allow(new Headers({ host: HOST, "cf-access-authenticated-user-email": id.email })),
  ).toBeFalse();
  const bad = await headers({});
  bad.set("cf-access-jwt-assertion", bad.get("cf-access-jwt-assertion")! + "a");
  expect(await allow(bad)).toBeFalse();
});
test("JWE channel rejects tamper, and nonexportable per-direction keys reject reflection", async () => {
  const key = await importKey(secret()),
    other = await importKey(secret());
  expect(key.extractable).toBeFalse();
  const wire = await box(key, { text: "secret-body" });
  expect(wire).not.toContain("secret-body");
  expect((await unbox(key, wire)).text).toBe("secret-body");
  await expect(unbox(other, wire)).rejects.toThrow();
  const parts = wire.split(".");
  parts[3] = (parts[3][0] === "Q" ? "X" : "Q") + parts[3].slice(1);
  await expect(unbox(key, parts.join("."))).rejects.toThrow();
});
test("local only, one-use invitation, freshness, replay, cross-origin, revocation and no leaked pairing links", async () => {
  let now = Date.now();
  const a = await createService({ now: () => now });
  const post = (path: string, body: string, extra: Record<string, string> = {}) =>
    fetch(a.origin + path, {
      method: "POST",
      headers: { "Content-Type": "application/jose", Origin: a.origin, ...extra },
      body,
    });
  try {
    const url = await a.issue(),
      key = await importKey(url.split("#")[1]);
    const fromPhone = secret(),
      fromMac = secret(),
      id = uuid();
    const challenge = await box(key, { id, at: now, message: { op: "pair", fromPhone, fromMac } });
    expect((await post("/pair", challenge, { Origin: "https://wrong.invalid" })).status).toBe(403);
    expect((await post("/pair", challenge, { "cf-connecting-ip": "127.0.0.1" })).status).toBe(403);
    expect((await post("/trial", "begin")).status).toBe(404);
    const page = await fetch(a.origin);
    expect(page.headers.get("cache-control")).toContain("no-store");
    expect(await page.text()).not.toContain(url.split("#")[1]);
    const results = await Promise.all([post("/pair", challenge), post("/pair", challenge)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect((await unbox(key, await results.find((r) => r.ok)!.text())).reply).toBe(id);
    const request = async (message: object, t = now) =>
      box(await importKey(fromPhone), { id: uuid(), at: t, message });
    const req = await request({ op: "sync", since: 0 });
    const r = await post("/v1", req);
    expect(r.status).toBe(200);
    expect((await unbox(await importKey(fromMac), await r.text())).value.rooms).toEqual([]);
    expect((await post("/v1", req)).status).toBe(401);
    expect((await post("/v1", await request({ op: "sync", since: 0 }, now - 80000))).status).toBe(401);
    const denied = await post("/v1", await request({ op: "raw", data: "anything" }));
    expect((await unbox(await importKey(fromMac), await denied.text())).error).toBe("action");
    a.revoke();
    expect((await post("/v1", await request({ op: "sync", since: 0 }))).status).toBe(401);
    const next = await a.issue(),
      k2 = await importKey(next.split("#")[1]);
    now += 125000;
    expect(
      (
        await post(
          "/pair",
          await box(k2, { id: uuid(), at: now, message: { op: "pair", fromPhone, fromMac } }),
        )
      ).status,
    ).toBe(401);
  } finally {
    a.close();
  }
});
test("held next turn is released once only after idle; stop and revoke remove an unsent message", async () => {
  const make = () => {
    const r = start();
    r.room.receive({ t: "event", event: { type: "agent_start" } });
    r.room.send(uuid(), "followUp", "delayed");
    expect(r.sent).toHaveLength(0);
    r.room.receive({ t: "event", event: { type: "agent_end" } });
    return r;
  };
  const a = make(),
    b = make(),
    c = make();
  b.room.withdraw();
  c.room.close();
  await Bun.sleep(350);
  expect(a.sent).toEqual([{ t: "prompt", text: "delayed", followUp: true }]);
  expect(b.sent).toHaveLength(0);
  expect(c.sent).toHaveLength(0);
  expect(b.room.snapshot().saved).toBeNull();
});
import { marks, merge, updates, validMarks } from "../src/sync.ts";
test("small updates, truncation and lost-cursor recovery never move rows across rooms", () => {
  const a = start().room,
    b = start().room;
  for (let i = 0; i < 60; i++)
    entry(a, { type: "message", message: { role: "user", content: "示例".repeat(80) + i } });
  const base = [a.snapshot(), b.snapshot()];
  const m = marks(base);
  expect(validMarks(m)).toBeTrue();
  const patch = updates(base, m);
  expect(patch[0].rows).toHaveLength(0);
  expect(merge(base, patch)).toEqual(base);
  expect(Buffer.byteLength(JSON.stringify(patch))).toBeLessThan(Buffer.byteLength(JSON.stringify(base)) / 10);
  entry(a, {
    type: "message",
    message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "more" }] },
  });
  const now = [a.snapshot(), b.snapshot()];
  const d = updates(now, m);
  expect(d[0].rows).toHaveLength(1);
  expect(merge(base, d)).toEqual(now);
  expect(() => merge([], d)).toThrow("resync");
  expect(updates(now, [{ id: a.id, last: uuid() }])[0].rows.length).toBe(60);
  expect(validMarks([{ id: uuid(), last: "plain text" }])).toBeFalse();
});
import { previousTrial } from "../scripts/drain.ts";
import { mkdtempSync, chmodSync, rmSync } from "node:fs";
import { scratchRoot } from "./scratch.mjs";
test("in-flight pilot keeps its encrypted body and identity, private controls stay local, fresh pairing retires it", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-"));
  let forwarded = 0,
    revoked = 0;
  const live = Bun.serve({
    unix: root + "/live.sock",
    async fetch(req) {
      if (
        req.method !== "POST" ||
        new URL(req.url).pathname !== "/v1" ||
        req.headers.get("origin") !== "https://" + HOST ||
        req.headers.get("cf-access-jwt-assertion") !== "test-only" ||
        req.headers.has("cookie") ||
        (await req.text()) !== "opaque"
      )
        return new Response(null, { status: 403 });
      forwarded++;
      return new Response("still opaque");
    },
  });
  const owner = Bun.serve({
    unix: root + "/owner.sock",
    fetch(req) {
      if (new URL(req.url).pathname !== "/revoke" || req.headers.get("host") !== "pocket.local")
        return new Response(null, { status: 403 });
      revoked++;
      return new Response("ok");
    },
  });
  chmodSync(root + "/live.sock", 0o600);
  chmodSync(root + "/owner.sock", 0o600);
  const prior = previousTrial(root);
  const req = (path = "/v1") =>
    new Request("http://localhost" + path, {
      method: "POST",
      body: "opaque",
      headers: { "Cf-Access-Jwt-Assertion": "test-only", cookie: "excluded" },
    });
  try {
    expect((await prior.forward(req("/screen"))).status).toBe(401);
    expect(await (await prior.forward(req())).text()).toBe("still opaque");
    expect(forwarded).toBe(1);
    await prior.retire();
    await prior.retire();
    expect(revoked).toBe(1);
    expect((await prior.forward(req())).status).toBe(401);
    expect(forwarded).toBe(1);
  } finally {
    live.stop(true);
    owner.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

import { nextCaret } from "../web/caret.ts";
test("direction buttons respect grapheme clusters, boundary positions and selection collapse", () => {
  const chars = ["中", "👩🏽‍💻", "e\u0301", "🇨🇳", "\n", "字", "👨‍👩‍👧‍👧", "!"];
  const text = chars.join("");
  let at = 0;
  for (const symbol of chars) {
    const end = at + symbol.length;
    expect(nextCaret(text, at, at, 1)).toBe(end);
    expect(nextCaret(text, end, end, -1)).toBe(at);
    if (symbol.length > 1) {
      expect(nextCaret(text, at + 1, at + 1, 1)).toBe(end);
      expect(nextCaret(text, end - 1, end - 1, -1)).toBe(at);
    }
    at = end;
  }
  expect(nextCaret(text, 1, at, -1)).toBe(1);
  expect(nextCaret(text, 1, at, 1)).toBe(at);
  expect(nextCaret(text, 0, 0, -1)).toBe(0);
  expect(nextCaret(text, at, at, 1)).toBe(at);
  expect(nextCaret("", 0, 0, 1)).toBe(0);
});

import { displayArea, type Frame } from "../web/frame.ts";
import { prepareJournal, publishJournal } from "../src/native-picker.ts";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
  realpathSync,
} from "node:fs";
import { join, basename } from "node:path";

test("installed app distinguishes side indicators, top corner and already-shortened web views", () => {
  const wide: Frame = {
    w: 951,
    h: 669,
    layoutH: 669,
    screenW: 951,
    screenH: 669,
    keyboard: false,
    native: true,
    top: 82,
    bottom: 34,
    right: 84,
    left: 0,
  };
  const sample = displayArea(wide);
  expect([sample.top, sample.right, sample.bottom]).toEqual([0, 84, 0]);
  const inside = displayArea({ ...wide, w: 867, h: 553, layoutH: 553 });
  expect([inside.top, inside.right, inside.bottom]).toEqual([0, 0, 0]);
  const portrait = displayArea({
    ...wide,
    w: 669,
    h: 951,
    screenW: 669,
    screenH: 951,
    layoutH: 951,
    right: 0,
  });
  expect([portrait.top, portrait.band, portrait.bottom]).toEqual([0, 82, 34]);
  const safari = displayArea({ ...wide, native: false });
  expect([safari.top, safari.right, safari.bottom]).toEqual([82, 84, 34]);
  expect(displayArea({ ...wide, native: false, keyboard: true }).bottom).toBe(0);
  const handset = displayArea({
    ...wide,
    w: 382,
    h: 678,
    screenW: 382,
    screenH: 678,
    layoutH: 678,
    right: 0,
    top: 57,
  });
  expect([handset.top, handset.corner]).toEqual([57, false]);
});

test("picker never replaces an existing record or follows an unrelated transcript", () => {
  const home = mkdtempSync(join(scratchRoot(), "opk-picker-"));
  const agent = join(home, ".omp/agent"),
    bucket = join(agent, "sessions", "-");
  const id = crypto.randomUUID(),
    short = id.slice(0, 8),
    item = { id, short, alias: "终端模拟", last: Date.now() };
  const folder = join(home, "Workspaces/OMP-Pocket", short),
    store = join(home, "journals", short);
  try {
    mkdirSync(bucket, { recursive: true, mode: 0o700 });
    const j = prepareJournal(store, folder, item, true)!;
    const link = join(bucket, basename(j.path));
    writeFileSync(link, "keep", { mode: 0o600 });
    expect(() => publishJournal({ home, agent }, j)).toThrow("picker");
    expect(readFileSync(link, "utf8")).toBe("keep");
    unlinkSync(link);
    publishJournal({ home, agent }, j);
    publishJournal({ home, agent }, j);
    expect(realpathSync(link)).toBe(j.path);
    expect(prepareJournal(store, folder, item, false)?.path).toBe(j.path);
    const contents = readFileSync(j.path, "utf8");
    const header = JSON.parse(contents);
    writeFileSync(j.path, JSON.stringify({ ...header, cwd: home }) + "\n");
    expect(() => prepareJournal(store, folder, item, false)).toThrow("picker");
    writeFileSync(j.path, JSON.stringify({ ...header, id: crypto.randomUUID() }) + "\n");
    expect(() => prepareJournal(store, folder, item, false)).toThrow("picker");
    unlinkSync(j.path);
    expect(prepareJournal(store, folder, item, false)).toBeUndefined();
    expect(existsSync(j.path)).toBe(false);
    const other = join(home, "other.jsonl");
    writeFileSync(other, contents);
    symlinkSync(other, j.path);
    expect(() => prepareJournal(store, folder, item, false)).toThrow("picker");
    expect(readFileSync(other, "utf8")).toBe(contents);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

import { KeyboardEdges, matchReturn, portraitExtent } from "../web/frame.ts";
test("portrait separates a missing status area, home indicator, both and an already complete window", () => {
  const expected = { height: 951, head: 82, foot: 0 };
  expect(portraitExtent(669, 869, 951, 0, 0, 34, 0)).toEqual(expected);
  expect(portraitExtent(669, 869, 869, 951, 82, 34, 0)).toEqual(expected);
  expect(portraitExtent(669, 869, 869, 0, 0, 34, 0, true)).toEqual(expected);
  expect(portraitExtent(669, 917, 951, 0, 82, 34, 0)).toEqual({ height: 951, head: 0, foot: 34 });
  expect(portraitExtent(669, 835, 951, 0, 82, 34, 0)).toEqual({ height: 951, head: 82, foot: 34 });
  expect(portraitExtent(669, 951, 951, 0, 82, 34, 0)).toBeUndefined();
});
test("portrait avoids inferring an expanded host for keyboards, different displays and side ribbons", () => {
  expect(portraitExtent(669, 434, 951, 0, 0, 34, 0, true)).toBeUndefined();
  expect(portraitExtent(669, 869, 869, 0, 0, 34, 0)).toBeUndefined();
  expect(portraitExtent(669, 869, 951, 0, 0, 34, 84)).toBeUndefined();
  expect(portraitExtent(669, 869, 951, 0, 51, 0, 0)).toBeUndefined();
  expect(portraitExtent(670, 869, 869, 0, 0, 34, 0, true)).toBeUndefined();
  expect(portraitExtent(390, 745, 827, 0, 0, 34, 0)).toBeUndefined();
  expect(portraitExtent(810, 1020, 1102, 0, 0, 34, 0)).toBeUndefined();
});
test("editing tracks one keyboard through both axes and never reuses its size after editing", () => {
  const edges = new KeyboardEdges();
  expect(edges.fit(669, 951, 572, 0, true)).toBeUndefined();
  expect(edges.fit(669, 951, 254, 0, true)).toBeUndefined();
  expect(edges.fit(951, 669, 374, 84, false)).toBeUndefined();
  expect(edges.fit(669, 951, 254, 0, true)).toEqual({ edge: 572, known: true });
  expect(edges.fit(669, 869, 172, 0, true)).toEqual({ edge: 490, known: true });
  expect(edges.fit(669, 951, 516, 0, true)).toBeUndefined();
  expect(edges.fit(951, 669, 323, 84, false)).toBeUndefined();
  expect(edges.fit(669, 951, 254, 0, true)).toEqual({ edge: 516, known: true });
  expect(edges.fit(669, 869, 172, 0, true)).toEqual({ edge: 434, known: true });
  edges.reset();
  expect(edges.fit(669, 951, 254, 0, true)).toBeUndefined();
  expect(edges.fit(951, 669, 374, 84, false)).toBeUndefined();
  expect(edges.fit(669, 951, 254, 0, true)).toEqual({ edge: 556, known: false });
  expect(edges.fit(666, 951, 434, 0, true)).toBeUndefined();
  expect(edges.fit(385, 609, 124, 0, true)).toBeUndefined();
});
test("Duo return is detected from the actual VH/DVH readings without a cached portrait sample", () => {
  expect(matchReturn(951, 587, undefined, 84, 669, 0)).toBe(669);
  expect(matchReturn(951, 587, { short: 669, long: 847, cap: 0 }, 84, 669, 587)).toBe(669);
  expect(matchReturn(951, 587, undefined, 84, 587, 669)).toBe(669);
  expect(matchReturn(951, 669, undefined, 84, 669, 669)).toBe(0);
  expect(matchReturn(951, 323, undefined, 84, 669, 669)).toBe(0);
  expect(matchReturn(385, 587, undefined, 0, 669, 669)).toBe(0);
});

import { catalogPatch, mergeCatalog, validCatalogId } from "../src/sync.ts";
import { toolBatches } from "../web/history.ts";
import { snippets, patchCounts } from "../web/inspector.ts";
import type { Row } from "../web/render.ts";
test("directory sync includes initial listings, suppresses only acknowledged versions and handles resets", () => {
  const seed = {
    archive: [{ short: "1234abcd", last: 9, active: true, alias: "手机" }],
    desktop: [{ key: "2102afaa-1bcd", alias: "Mac", last: 3, project: "test", state: "live" as const }],
  };
  const first = catalogPatch(seed);
  expect(validCatalogId(first.catalogId)).toBeTrue();
  expect(validCatalogId("123")).toBeFalse();
  const loaded = mergeCatalog(undefined, first);
  const same = catalogPatch(seed, first.catalogId);
  expect(same).toEqual({ catalogId: first.catalogId });
  expect(mergeCatalog(loaded, same)).toBe(loaded);
  expect(() => mergeCatalog(undefined, same)).toThrow("resync");
  const next = catalogPatch({ ...seed, desktop: [] }, first.catalogId);
  expect(next.catalogId).not.toEqual(first.catalogId);
  expect(mergeCatalog(loaded, next).desktop).toEqual([]);
  expect(() => mergeCatalog(loaded, { catalogId: next.catalogId })).toThrow("resync");
  expect(mergeCatalog(loaded, seed)).toMatchObject(seed);
  expect(mergeCatalog(loaded, {}).desktop).toBeUndefined();
  expect(catalogPatch(seed, "0".repeat(32)).desktop).toEqual(seed.desktop);
});
test("native Mac tool receipts reveal duration and status, never arguments or response contents", () => {
  const session = new Session(
    "native",
    "control",
    ID,
    () => {},
    () => {},
    () => {},
    false,
    { macKey: "00000000-0001", project: "test" },
  );
  session.receive(welcome());
  const run = (id: string, flag?: boolean) => {
    session.receive({
      t: "event",
      event: {
        type: "tool_execution_start",
        toolName: "read",
        toolCallId: id,
        args: { private: "ARG_SECRET" },
      },
    });
    session.receive({
      t: "event",
      event: {
        type: "tool_execution_end",
        toolName: "read",
        toolCallId: id,
        result: { data: "OUT_SECRET" },
        isError: flag,
      },
    });
  };
  run("a", false);
  run("b", true);
  run("c");
  const list = session.snapshot().rows;
  expect(list.map((r) => r.role)).toEqual(["tool", "tool", "tool"]);
  expect(list[0].text).toContain("完成");
  expect(list[1].text).toContain("失败");
  expect(list[2].text).toContain("结束");
  expect(JSON.stringify(list)).not.toContain("SECRET");
  expect(toolBatches(list)).toHaveLength(3);
  const peer = start().room;
  peer.receive({
    t: "event",
    event: { type: "tool_execution_end", toolCallId: "lost", toolName: "read", result: null },
  });
  expect(peer.snapshot().rows).toHaveLength(0);
});
test("folding is reversible, respects turns, and keeps every error and unknown status", () => {
  const entries: Row[] = [];
  function add(text: string, role: Row["role"] = "tool") {
    entries.push({ text, role, id: String(entries.length), at: 1 });
  }
  add("read  完成  25 ms");
  add("read  完成  12 ms");
  add("edit  完成  4 ms");
  add("bash  失败  10 ms");
  add("read  完成  1 ms");
  add("read  完成  1 ms");
  add("现在切换", "phone");
  add("read  完成  1 ms");
  add("bash  结束");
  add("read  完成  <1 ms");
  add("bash  完成  99 ms");
  add("edit  完成  9 ms");
  const groups = toolBatches(entries);
  expect(groups[0].rows).toHaveLength(3);
  expect(groups[0].summary).toContain("read ×2");
  expect(groups[0].time).toBe("41 ms");
  expect(groups[1].rows[0].text).toContain("失败");
  expect(groups.at(-1)?.rows).toHaveLength(3);
  expect(groups.at(-1)?.time).toBeUndefined();
  expect(groups.filter((b) => b.summary)).toHaveLength(2);
  expect(groups.flatMap((g) => g.rows)).toEqual(entries);
  expect(toolBatches(entries, false)).toHaveLength(entries.length);
});
test("diagram boundaries agree with the code index without extracting quoted or unfinished examples", () => {
  const svg = '<svg viewBox="0 0 10 10"><circle r="3"/></svg>';
  const code = "```svg\n" + svg + "\n```";
  const message = [
    "````text",
    code,
    "````",
    "  ~~~MMD flow",
    "graph LR",
    "A --> B",
    "  ~~~",
    svg,
    "```svg",
    svg,
  ].join("\r\n");
  const parts = snippets([{ role: "assistant", id: "a", at: 0, text: message }]);
  expect(parts.map(({ lang, text }) => [lang, text])).toEqual([
    ["text", code],
    ["mmd", "graph LR\nA --> B"],
    ["svg", svg],
  ]);
});
test("viewer projects only rendered assistant snippets and explicitly read workspace text", () => {
  const lines: Row[] = [
    { role: "assistant", text: "```diff\n--- a/x.ts\n+++ b/x.ts\n-old\n+new\n+second\n```", id: "aa", at: 3 },
    { role: "phone", text: "```ts\nUSER_ONLY\n```", id: "bb", at: 4 },
    { role: "output", text: "SECRET", id: "cc", at: 5 },
    { role: "command", text: "/read src/read.ts", id: "dd", at: 6 },
    { role: "output", text: "const n=1;", id: "ee", at: 7 },
  ];
  const parts = snippets(lines);
  expect(parts.map((b) => b.title)).toEqual(["src/read.ts", "x.ts"]);
  expect(patchCounts(parts[1].text)).toEqual({ add: 2, remove: 1 });
  expect(JSON.stringify(parts)).not.toContain("SECRET");
  expect(JSON.stringify(parts)).not.toContain("USER_ONLY");
});

import { IdleWindows, GRACE_MS, windowState, type WindowEntry } from "../src/mac-windows.ts";
import { Attachments } from "../src/attachments.ts";
import type { Piece } from "../src/transfer.ts";
test("five observed idle minutes, no sampling gap, host approval, client or draft can be skipped", () => {
  const entry: WindowEntry = {
    key: "12345678-1234",
    token: "1".repeat(32),
    activity: "one",
    attached: false,
    host: {
      sessionId: ID,
      pid: 3210,
      access: "control",
      instanceId: "fixture",
      generation: 1,
      relayConnected: true,
      participants: 1,
      busy: false,
      inputRequired: false,
    },
  };
  const monitor = new IdleWindows();
  const advance = (end: number, start = 0) => {
    let ready: WindowEntry[] = [];
    for (let n = start; n <= end; n += 15000) ready = monitor.eligible([entry], () => false, n);
    return ready;
  };
  expect(advance(GRACE_MS - 15000)).toHaveLength(0);
  expect(advance(GRACE_MS, GRACE_MS)).toEqual([entry]);
  monitor.reset();
  for (let t = 0; t <= GRACE_MS; t += 15000) {
    const result = monitor.eligible([{ ...entry, fileStamp: t }], () => false, t);
    expect(result.length).toBe(t === GRACE_MS ? 1 : 0);
  }
  for (const state of [
    "active",
    "waiting",
    "attached",
    "busy",
    "unknown",
    "extraParticipant",
    "changed",
    "sleep",
  ]) {
    monitor.reset();
    advance(GRACE_MS - 15000);
    const w = { ...entry, host: { ...entry.host } };
    if (state === "waiting") w.host.inputRequired = true;
    if (state === "attached") w.attached = true;
    if (state === "busy") w.host.busy = true;
    if (state === "unknown") w.host.busy = undefined;
    if (state === "extraParticipant") w.host.participants = 2;
    if (state === "changed") w.activity = "different";
    const at = state === "sleep" ? GRACE_MS + 80000 : GRACE_MS;
    expect(monitor.eligible([w], () => state === "active", at)).toHaveLength(0);
    expect(monitor.eligible([entry], () => false, at + 15000)).toHaveLength(0);
  }
  const s = start().room;
  expect(windowState({ ...entry, room: s, host: { ...entry.host, participants: 2 } })).toBe("idle");
  s.receive({ t: "state", state: { cwd: "", participants: [], isStreaming: false, queuedMessageCount: 1 } });
  expect(windowState({ ...entry, room: s, host: { ...entry.host, participants: 2 } })).toBe("busy");
});
test("uploads are room-specific and bounded, read-only guests, expired, canceled and incomplete files fail closed", async () => {
  const storage = new Attachments({ data: "not-used", work: "not-used" });
  const a = start().room,
    b = start().room,
    view = start("view").room;
  const data = Buffer.from("private");
  const q: Piece = {
    op: "upload",
    room: a.id,
    id: crypto.randomUUID(),
    name: "sample.txt",
    offset: 0,
    size: data.length,
    hash: new Bun.CryptoHasher("sha256").update(data).digest("hex"),
    data: data.toString("base64"),
  };
  expect(() => storage.piece(view, { ...q, room: view.id })).toThrow("view");
  expect(() => storage.piece(a, { ...q, size: 16 * 1024 * 1024 + 1 })).toThrow("upload");
  expect(() => storage.piece(a, { ...q, name: "../other.txt" })).toThrow("filename");
  expect(() => storage.piece(a, { ...q, name: ".env" })).toThrow("filename");
  expect(() => storage.piece(a, { ...q, size: 10 })).toThrow("upload");
  expect(storage.piece(a, q).offset).toBe(data.length);
  const fail = () => {
    throw Error("must not dispatch");
  };
  await expect(
    storage.submit(b, crypto.randomUUID(), "followUp", "", [q.id], () => true, fail),
  ).rejects.toThrow("upload");
  await expect(
    storage.submit(a, crypto.randomUUID(), "followUp", "", [q.id], () => false, fail),
  ).rejects.toThrow("upload");
  storage.discard(b.id, [q.id]);
  expect(storage.protected(a.id)).toBeTrue();
  storage.discard(a.id, [q.id]);
  expect(storage.protected(a.id)).toBeFalse();
  storage.piece(a, q);
  storage.clean(() => false);
  expect(storage.protected(a.id)).toBeFalse();
  storage.piece(a, q);
  storage.clear();
  await expect(
    storage.submit(a, crypto.randomUUID(), "followUp", "", [q.id], () => true, fail),
  ).rejects.toThrow("upload");
});

test("what one device uploads or gives up does not depend on another one that sends into the same session", async () => {
  const root = realpathSync(mkdtempSync(join(scratchRoot(), "opk-upload-"))),
    storage = new Attachments({ data: root, work: root }),
    { room } = start(),
    piece = (id: string, text: string, size = text.length): Piece => ({
      op: "upload",
      room: room.id,
      id,
      name: "sample.txt",
      offset: 0,
      size,
      hash: new Bun.CryptoHasher("sha256").update(text).digest("hex"),
      data: Buffer.from(text).toString("base64"),
    }),
    [one, two, three] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  try {
    storage.piece(room, piece(one, "from the phone"));
    storage.piece(room, piece(two, "from the tablet"));
    let given = "";
    const sending = storage.submit(
      room,
      crypto.randomUUID(),
      "followUp",
      "",
      [one],
      () => true,
      (body) => {
        given = body;
        return { status: "sending" };
      },
    );
    // The phone's message is on its way. Meanwhile the tablet thinks better of its file, and takes another.
    storage.discard(room.id, [one, two]);
    storage.piece(room, piece(three, "another one"));
    expect((await sending).status).toBe("sending");
    expect(given).toContain("sample.txt");
    storage.discard(room.id, [three]);
    expect(storage.protected(room.id)).toBeFalse();
    // Four files are as many as one device can have waiting. The other one still has its own four.
    const four = Array.from({ length: 4 }, () => crypto.randomUUID());
    for (const id of four) storage.piece(room, piece(id, id), "phone");
    expect(() => storage.piece(room, piece(three, "one more"), "phone")).toThrow("uploadLimit");
    storage.piece(room, piece(three, "one more"), "tablet");
    storage.discard(room.id, four);
    storage.discard(room.id, [three]);
    // Some device is always connected. What was taken yesterday does not count for ever.
    const day = 86400000,
      taken = (storage as any).accepted as { at: number; size: number }[];
    taken.push({ at: Date.now(), size: 512 * 1024 * 1024 });
    expect(() => storage.piece(room, piece(two, "again"))).toThrow("uploadLimit");
    for (const t of taken) t.at -= day;
    expect(storage.piece(room, piece(two, "again")).offset).toBe(5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { compactKeys, floatingWindow, PhoneKeyboard, TabletKeyboard, visibleWindow } from "../web/frame.ts";

test("phone landscape respects the home indicator and reserves both ends of the display", () => {
  const phone: Frame = {
    w: 874,
    h: 402,
    layoutH: 402,
    screenW: 874,
    screenH: 402,
    native: true,
    keyboard: false,
    left: 62,
    right: 62,
    top: 0,
    bottom: 20,
  };
  const area = displayArea(phone);
  expect([area.left, area.right, area.bottom, area.sideStatus]).toEqual([62, 62, 20, false]);
  expect(displayArea({ ...phone, keyboard: true }).bottom).toBe(0);
  expect(displayArea({ ...phone, left: 0, right: 84 }).sideStatus).toBeTrue();
  expect(displayArea({ ...phone, screenW: 956, left: 0, right: 0 }).sideStatus).toBeFalse();
});
test("a compact input row depends on the remaining editor height and pane width", () => {
  expect(compactKeys(375, 346, true)).toBeFalse();
  expect(compactKeys(402, 443, true)).toBeFalse();
  expect(compactKeys(402, 411, false)).toBeFalse();
  expect(compactKeys(605, 434, true)).toBeTrue();
  expect(compactKeys(750, 58, false)).toBeTrue();
  expect(compactKeys(375, 240, true)).toBeTrue();
});
test("only an inset tablet window reserves space for window controls", () => {
  expect(floatingWindow(375, 756, 1158, 10, 10, 0)).toBeTrue();
  expect(floatingWindow(996, 756, 1158, 32, 10, 0)).toBeTrue();
  expect(floatingWindow(996, 1158, 756, 32, 20, 0)).toBeTrue();
  expect(floatingWindow(1158, 756, 1158, 32, 20, 0)).toBeFalse();
  expect(floatingWindow(375, 375, 667, 20, 0, 0)).toBeFalse();
  expect(floatingWindow(951, 466, 678, 0, 34, 84)).toBeFalse();
});
test("a portrait iPad with a square keyboard viewport is still editing", () => {
  const base = {
    native: true,
    touch: true,
    editing: true,
    w: 834,
    layout: 1210,
    cssH: 1210,
    view: 834,
    top: 0,
    screenW: 834,
    screenH: 1210,
    best: 1210,
    panel: false,
  };
  expect(visibleWindow(base).h).toBe(834);
  expect(visibleWindow(base).keyboard).toBeTrue();
  expect(
    visibleWindow({
      ...base,
      panel: true,
      w: 669,
      view: 669,
      layout: 669,
      screenW: 669,
      screenH: 951,
      cssH: 669,
      best: 951,
    }).h,
  ).toBe(951);
});
test("a stale accessory bar after an iPhone turn uses only measurements from an actual keyboard", () => {
  const keys = new PhoneKeyboard();
  expect(keys.measure(956, 440, 372, 20)).toBeUndefined();
  expect(keys.measure(440, 956, 568, 96)).toBeUndefined();
  const first = keys.measure(956, 440, 372, 20);
  expect(first?.known).toBeFalse();
  expect(first!.edge).toBeLessThanOrEqual(192);
  expect(keys.measure(956, 440, 192, 20)).toBeUndefined();
  expect(keys.measure(440, 956, 568, 96)).toBeUndefined();
  expect(keys.measure(956, 440, 372, 20)).toEqual({ edge: 192, known: true });
  expect(keys.measure(956, 440, 440, 20)).toBeUndefined();
  expect(keys.measure(874, 402, 334, 20)).toBeUndefined();
  keys.endEdit();
  expect(keys.measure(956, 440, 372, 20)).toBeUndefined();
});
test("iPad preserves the first usable keyboard edge only on a matching full-screen turn", () => {
  const keys = new TabletKeyboard();
  expect(keys.turningTo(1210, 834)).toBeFalse();
  expect(keys.measure(834, 1210, 870, 0)).toBeUndefined();
  expect(keys.turningTo(1210, 834)).toBeTrue();
  expect(keys.turningTo(1210, 835)).toBeFalse();
  expect(keys.turningTo(834, 1080)).toBeFalse();
  expect(keys.measure(1210, 834, 406, 250)).toBeUndefined();
  expect(keys.measure(1210, 834, 192, 690)).toEqual({ edge: 406, known: true });
  expect(keys.measure(1210, 834, 193, 4700)).toEqual({ edge: 406, known: true });
  expect(keys.measure(834, 1210, 870, 5100)).toBeUndefined();
  expect(keys.measure(834, 1210, 413, 5490)).toEqual({ edge: 870, known: true });
  expect(keys.measure(834, 1210, 810, 5890)).toBeUndefined();
  expect(keys.measure(834, 1210, 413, 8100)).toBeUndefined();
  keys.reset();
  expect(keys.turningTo(1210, 834)).toBeFalse();
  expect(keys.measure(1210, 834, 406, 9100)).toBeUndefined();
  expect(keys.measure(1210, 834, 192, 9330)).toBeUndefined();
  expect(keys.measure(834, 1080, 760, 9500)).toBeUndefined();
  expect(keys.measure(834, 1080, 310, 9700)).toBeUndefined();
});

test("backgrounded tools retain the window, the task and queued prompts until OMP delivers each result", async () => {
  const { room, sent } = start();
  room.receive({ t: "event", event: { type: "agent_start" } });
  for (const id of ["job-1", "job-2"]) {
    room.receive({
      t: "event",
      event: { type: "tool_execution_start", toolCallId: id, toolName: "bash", args: {} },
    });
    room.receive({
      t: "event",
      event: {
        type: "tool_execution_end",
        toolCallId: id,
        toolName: "bash",
        result: { details: { async: { state: "running", jobId: id, type: "bash" } } },
      },
    });
  }
  room.receive({ t: "event", event: { type: "agent_end" } });
  expect(room.snapshot().background).toBe(2);
  expect(room.snapshot().working).toBeTrue();
  expect(room.taskState.working).toBeTrue();
  expect(room.releasable).toBeFalse();
  const report = (jobId: string, status: string) =>
    entry(room, {
      type: "custom_message",
      customType: "async-result",
      content: "sensitive",
      display: false,
      details: { jobs: [{ jobId, status, label: "private command", type: "bash" }] },
    });
  expect(room.send(uuid(), "followUp", "after")).toEqual({ status: "queued", duplicate: false });
  report("job-2", "completed");
  report("job-z", "completed");
  await Bun.sleep(360);
  expect(room.snapshot().background).toBe(1);
  expect(sent.length).toBe(0);
  expect(JSON.stringify(room.snapshot())).not.toMatch(/sensitive|private command|job-1/);
  room.receive({ t: "event", event: { type: "agent_start" } });
  report("job-1", "completed");
  expect(room.snapshot().working).toBeTrue();
  room.receive({ t: "event", event: { type: "agent_end" } });
  await Bun.sleep(360);
  expect(room.snapshot().working).toBeFalse();
  expect(sent).toEqual([{ t: "prompt", text: "after", followUp: true }]);
  room.close();
});

test("native questions return option indices only, bound to one live host and one dispatch", () => {
  const { room, sent } = start();
  const form = {
    reqId: 9,
    title: "选一个格式",
    kind: "select" as const,
    options: ["表格", { label: "文档", description: "可打印" }],
  };
  room.receive({ t: "ui-request", request: form });
  const id = room.snapshot().question!.id;
  const data = room.readQuestion(id);
  expect(data.kind).toBe("select");
  expect(JSON.stringify(room.snapshot())).not.toContain("可打印");
  for (const value of ["文档", 1.5, 99, -1, {}, [1], null, true])
    expect(() => room.reply(id, value)).toThrow("answer");
  expect(() => room.reply("wrong", 0)).toThrow("resolved");
  room.reply(id, 1);
  expect(sent).toEqual([{ t: "ui-response", reqId: 9, value: "文档" }]);
  expect(() => room.reply(id, 1)).toThrow("answered");
  room.receive({ t: "ui-request-end", reqId: 9 });
  room.receive({ t: "ui-request", request: form });
  expect(room.snapshot().question!.id).not.toBe(id);
  expect(() => room.reply(id, 1)).toThrow("resolved");
  room.receive({ t: "ui-request", request: { ...form, approval: true } });
  expect(room.snapshot().question).toBeUndefined();
  room.close();
  expect(() => room.reply(id, 0)).toThrow("resolved");
  expect(sent.filter((x) => x.t === "ui-response")).toHaveLength(1);
});
test("approvals, sensitive fields, shared viewers, ambiguous and prefilled prompts stay Mac-only", () => {
  const select = { reqId: 7, kind: "select" as const, title: "choose", options: ["A", "B"] };
  const editor = { reqId: 7, kind: "editor" as const, title: "输入名称" };
  for (const request of [
    { ...select, approval: true },
    { ...select, title: "输入密码" },
    { ...select, helpText: "API_KEY" },
    { ...select, options: ["a", " a"] },
    { ...select, options: ["A", "B", { label: "X", description: "access token" }] },
    { ...select, options: [] },
    { ...select, checkedIndices: [4] },
    { ...select, markableCount: 9 },
    { ...editor, prefill: "previous" },
    { ...editor, title: "folder /Users/example/tmp" },
    { ...editor, title: "new\u202euser" },
    { ...editor, title: "one-time code" },
  ]) {
    const { room, sent } = start();
    room.receive({ t: "ui-request", request });
    expect(room.snapshot().waiting).toBe(true);
    expect(room.snapshot().question).toBeUndefined();
    expect(() => room.reply("7", "A")).toThrow("resolved");
    expect(sent).toHaveLength(0);
  }
  const { room } = start("view");
  room.receive({ t: "ui-request", request: select });
  expect(room.snapshot().question).toBeUndefined();
});
test("multi-choice requests update one host selection at a time, editors preserve input and never replay", () => {
  const { room, sent } = start();
  room.receive({
    t: "ui-request",
    request: {
      reqId: 30,
      kind: "select",
      title: "输出格式",
      options: ["A", "B", "完成"],
      selectionMarker: "checkbox",
      markableCount: 2,
      checkedIndices: [1],
    },
  });
  const key = room.snapshot().question!.id;
  expect(room.readQuestion(key)).toMatchObject({ multiple: true, markable: 2, checked: [1] });
  room.reply(key, 2);
  room.receive({ t: "ui-request-end", reqId: 30 });
  room.receive({ t: "ui-request", request: { reqId: 31, kind: "editor", title: "填写标题" } });
  const key2 = room.snapshot().question!.id;
  for (const v of [true, 1, "   ", "\x1b[0m", "password", "a".repeat(2001)])
    expect(() => room.reply(key2, v)).toThrow("answer");
  room.reply(key2, "一行\n两行");
  expect(sent).toEqual([
    { t: "ui-response", reqId: 30, value: "完成" },
    { t: "ui-response", reqId: 31, value: "一行\n两行" },
  ]);
});

test("queued edits require the exact revision and cancel obsolete receipts, ten unsent tasks max", () => {
  const { room, sent } = start();
  room.receive({ t: "event", event: { type: "agent_start" } });
  const ids = Array.from({ length: 10 }, () => uuid());
  ids.forEach((x, i) => expect(room.send(x, "followUp", "预备任务 " + i).status).toBe("queued"));
  const q = room.snapshot().queue!;
  expect(q.items.map((x) => x.id)).toEqual(ids);
  expect(() => room.send(uuid(), "followUp", "full")).toThrow("queueFull");
  expect(() => room.changeQueue(q.revision, { kind: "replace", id: ids[0], text: "/stop" })).toThrow(
    "format",
  );
  expect(() => room.changeQueue(q.revision, { kind: "replace", id: ids[1], text: "  \u0001" })).toThrow(
    "format",
  );
  expect(() => room.changeQueue(q.revision, { kind: "up", id: ids[0] })).toThrow("queueStale");
  let r = room.changeQueue(q.revision, { kind: "down", id: ids[0] }).revision;
  expect(() => room.changeQueue(q.revision, { kind: "remove", id: ids[1] })).toThrow("queueStale");
  r = room.changeQueue(r, { kind: "replace", id: ids[1], text: "修改草稿" }).revision;
  expect(room.receiptFor(ids[1])).toBe("cancelled");
  expect(room.send(ids[1], "followUp", "预备任务 1")).toMatchObject({ duplicate: true, status: "cancelled" });
  expect(room.snapshot().queue?.items[0].text).toBe("修改草稿");
  expect(room.snapshot().queue?.items[1].id).toBe(ids[0]);
  r = room.changeQueue(r, { kind: "remove", id: ids[0] }).revision;
  expect(room.receiptFor(ids[0])).toBe("cancelled");
  expect(sent.length).toBe(0);
  room.changeQueue(r, { kind: "clear" });
  expect(room.snapshot().queue).toBeUndefined();
  room.close();
});

test("follow-ups await a real next turn after an echo, without consuming later work", async () => {
  const { room, sent } = start();
  const event = (type: "agent_start" | "agent_end") => room.receive({ t: "event", event: { type } });
  event("agent_start");
  const one = uuid(),
    two = uuid();
  room.send(one, "followUp", "first");
  room.send(two, "followUp", "second");
  event("agent_end");
  await Bun.sleep(300);
  expect(sent.length).toBe(1);
  entry(room, {
    type: "custom_message",
    customType: "collab-prompt",
    display: true,
    content: "first",
    details: { from: NAME },
  });
  expect(room.receiptFor(one)).toBe("observed");
  await Bun.sleep(350);
  expect(sent.length).toBe(1);
  event("agent_start");
  await Bun.sleep(300);
  expect(sent.length).toBe(1);
  event("agent_end");
  await Bun.sleep(340);
  expect(sent.length).toBe(2);
  expect(sent.map((o) => (o.t === "prompt" ? o.text : o.t))).toEqual(["first", "second"]);
  expect(() => room.changeQueue(2, { kind: "remove", id: two })).toThrow("queueStale");
  room.close();
});
test("queued work pauses after failures, stop and unresolved sends", async () => {
  const cases = ["failed", "stopped", "uncertain"] as const;
  const sessions = cases.map((reason) => {
    const { room, sent } = start();
    room.receive({ t: "event", event: { type: "agent_start" } });
    room.send(uuid(), "followUp", "never issue");
    room.send(uuid(), "followUp", "also held");
    if (reason === "stopped") room.send(uuid(), "stop", "");
    else if (reason === "failed") room.fromAgent("assistant", "", uuid(), "error");
    else room.receive({ t: "error", message: "unknown" } as any);
    room.receive({ t: "event", event: { type: "agent_end" } });
    expect(room.snapshot().queue?.paused).toBe(reason);
    expect(room.releasable).toBeFalse();
    return { room, sent };
  });
  await Bun.sleep(400);
  for (const { room, sent } of sessions) {
    expect(sent.some((s) => s.t === "prompt")).toBeFalse();
    room.withdraw();
    expect(room.snapshot().queue).toBeUndefined();
    room.close();
  }
});

test("cursor paging is isolated and bounded, clear revokes prior anchors, no queue leaks in incremental patches", () => {
  const { room } = start(),
    other = start().room;
  room.append("phone", "earliest");
  for (let i = 0; i < 67; i++) room.append("tool", "check  完成  1 ms");
  const tail = room.snapshot();
  expect(tail.earlier).toBeTrue();
  const anchor = tail.rows[0].id;
  const page = room.earlier(anchor);
  expect(page.rows.length).toBe(8);
  expect(page.rows[0].text).toBe("earliest");
  expect(page.more).toBeFalse();
  expect(() => other.earlier(anchor)).toThrow("historyChanged");
  room.receive({ t: "event", event: { type: "agent_start" } });
  room.send(uuid(), "followUp", "private future work");
  const prior = [room.snapshot()];
  const cursor = marks(prior, true);
  expect(validMarks(cursor)).toBeTrue();
  const patch = updates([room.snapshot()], cursor);
  expect(JSON.stringify(patch)).not.toContain("private future work");
  expect(merge(prior, patch)).toEqual(prior);
  room.withdraw();
  expect(merge(prior, updates([room.snapshot()], cursor))[0].queue).toBeUndefined();
  expect(() => merge([tail], patch)).toThrow("resync");
  room.clearLines();
  expect(() => room.earlier(anchor)).toThrow("historyChanged");
  for (let n = 0; n < 4120; n++) room.append("tool", "check");
  expect(room.snapshot().clipped).toBeTrue();
  room.close();
  other.close();
});

test("lost transport while releasing a queued prompt cannot silently replay it behind a different ID", async () => {
  const tx = uuid(),
    later = uuid();
  let attempts = 0;
  const room = new Session(
    "队列",
    "control",
    ID,
    () => {
      attempts++;
      throw Error("lost");
    },
    () => {},
    () => {},
  );
  room.receive(welcome());
  room.receive({ t: "event", event: { type: "agent_start" } });
  room.send(tx, "followUp", "首条");
  room.send(later, "followUp", "第二条");
  room.receive({ t: "event", event: { type: "agent_end" } });
  await Bun.sleep(360);
  const held = room.snapshot();
  expect(attempts).toBe(1);
  expect(held.queue?.paused).toBe("uncertain");
  expect(held.saved).toMatchObject({ id: tx, uncertain: true });
  expect(() => room.changeQueue(held.queue!.revision, { kind: "replace", id: later, text: "首条" })).toThrow(
    "uncertain",
  );
  expect(room.send(tx, "followUp", "首条")).toMatchObject({ status: "unknown", duplicate: true });
  expect(attempts).toBe(1);
  room.close();
});
