// An independent site, an in-memory Access signer and an actual Unix endpoint.
// No Cloudflare account, OMP login, network or persistent browser keys.
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createECDH } from "node:crypto";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { HOST, ISSUER, accessSite, authorize } from "../src/access.ts";
import { enterTrial, AwaitingDevice, newIdentity, call } from "../src/channel.ts";
import { controlSocket } from "../src/console.ts";
import { createService } from "../src/service.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { Session } from "../src/session.ts";

const site = { host: "desk.example.net", team: "my-mac" };
test("host and team accept only DNS labels, never URLs, ports or arbitrary key servers", () => {
  expect(accessSite(site).issuer).toBe("https://my-mac.cloudflareaccess.com");
  for (const host of [
    "",
    "example.net",
    "a..net",
    "a.b.1",
    "127.0.0.1",
    "*." + site.host,
    site.host + ":443",
    "https://" + site.host,
    site.host + "/",
    "-a.b.org",
    "a.b.org@evil",
  ]) {
    expect(() => accessSite({ ...site, host })).toThrow();
  }
  for (const team of ["", "x.y", "fake/..", "evil:8080", "https://remote", "x".repeat(64)]) {
    expect(() => accessSite({ ...site, team })).toThrow();
  }
});

test("self-hosted Access, Origin, browser signature and Mac control stay on the configured site", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-site-"));
  const socket = join(root, "web.sock");
  const admin = join(root, "control.sock");
  const identity = { email: "owner@example.invalid", aud: "c".repeat(64) };
  const keys = await generateKeyPair("RS256");
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "fixture" }] });
  const { host, issuer } = accessSite(site);
  const sign = (iss = issuer, email = identity.email, aud = identity.aud) =>
    new SignJWT({ type: "app", email })
      .setProtectedHeader({ alg: "RS256", kid: "fixture" })
      .setIssuer(iss)
      .setAudience([aud])
      .setSubject("operator")
      .setIssuedAt()
      .setExpirationTime("3m")
      .sign(keys.privateKey);
  const token = await sign();
  const devices = new Devices(root);
  let accountReads = 0,
    audioBytes = 0,
    gate: Promise<void> | undefined;
  const issued = Promise.withResolvers<void>();
  const app = await createService({
    trial: {
      socket,
      host,
      allow: authorize(identity, jwks, site),
      ensureRoom: async () => {
        throw Error("no automatic grants");
      },
      terminal: {
        devices,
        port: 0,
        accounts: {
          async read() {
            accountReads++;
            if (gate) {
              issued.resolve();
              await gate;
            }
            return {
              state: "ok",
              checkedAt: Date.now(),
              accounts: [{ provider: "anthropic", number: 1, plan: "Max 20x", state: "ok", windows: [] }],
            };
          },
          clear() {},
        },
        speech: {
          async transcribe(bytes) {
            audioBytes += bytes.length;
            return "private dictation";
          },
        },
        open: (b) => new Desk(b, { work: join(root, "work"), data: join(root, "data") }),
      },
    },
  });
  let operations = 0;
  const control = controlSocket(admin, app, devices, () => ({}), {
    start: () => operations++,
    stop: () => operations++,
    status: () => "registered",
  });
  const fetchOriginal = globalThis.fetch;
  const get = (path: string, headers: Record<string, string> = {}, body?: string, local = false) =>
    fetchOriginal("http://localhost" + path, {
      unix: local ? admin : socket,
      method: body ? "POST" : "GET",
      body,
      headers: local
        ? { host: "pocket.local", ...headers }
        : {
            host,
            origin: "https://" + host,
            "cf-access-jwt-assertion": token,
            "content-type": "application/jose",
            ...headers,
          },
    });
  try {
    expect(app.origin).toBe("https://" + host);
    const terminal = await get("/");
    expect(terminal.status).toBe(200);
    expect(terminal.headers.get("permissions-policy")).toBe("camera=(), geolocation=(), microphone=(self)");
    expect(terminal.headers.get("content-security-policy")).toContain("media-src blob:");
    const client = await get("/app.js");
    expect(client.headers.get("permissions-policy")).toContain("microphone=()");
    const js = await client.text();
    expect(js).toContain("./omp-pocket pair");
    for (const value of [HOST, ISSUER, identity.email, identity.aud, token]) expect(js).not.toContain(value);
    // The program may stay on the phone, under a name that changes with it. Nothing else may.
    const html = await terminal.text(),
      named = [...html.matchAll(/(?:href|src)="(\/v\/[0-9a-f]{16}\/app\.(?:css|js))"/g)].map((m) => m[1]!);
    expect(named).toHaveLength(2);
    expect(html).not.toMatch(/"\/app\.(css|js)"/);
    for (const path of ["/", "/app.js", "/app.css", "/manifest.webmanifest", "/notify.js"])
      expect((await get(path)).headers.get("cache-control")).toBe("no-store, private");
    for (const path of named) {
      const file = await get(path, { "accept-encoding": "gzip" }),
        plain = await get("/" + path.split("/").at(-1));
      expect(file.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(file.headers.get("vary")).toBe("Accept-Encoding");
      expect(file.headers.get("content-security-policy")).toBe(plain.headers.get("content-security-policy"));
      expect(await file.text()).toBe(await plain.text());
      expect((await get(path, { "cf-access-jwt-assertion": "" })).status).toBe(403);
    }
    // A page that was open during an update asks by the old name. It gets the file, but may not keep it.
    const old = await get("/v/0123456789abcdef/app.js");
    expect(old.status).toBe(200);
    expect(old.headers.get("cache-control")).toBe("no-store, private");
    for (const path of ["/v/0123456789abcdef/", "/v/0123456789abcdef/notify.js", "/v/x/app.js", "/v/app.js"])
      expect((await get(path)).status).toBe(404);
    const lazy = html.match(/name="pocket-files" content="([^"]+)"/)![1]!.split(" ");
    expect(lazy.map((path) => path.split("/").at(-1))).toEqual([
      "mermaid.js",
      "pdf.min.mjs",
      "pdf.worker.min.mjs",
    ]);
    for (const path of lazy) expect((await get(path)).headers.get("cache-control")).toContain("immutable");
    expect((await get(lazy[0]!)).headers.get("content-security-policy")).toBe(
      "default-src 'none'; connect-src 'none'",
    );
    expect((await get("/", { host: HOST })).status).toBe(403);
    for (const jwt of [
      "",
      await sign(ISSUER),
      await sign(issuer, "other@example.invalid"),
      await sign(issuer, identity.email, "d".repeat(64)),
    ])
      expect((await get("/", { "cf-access-jwt-assertion": jwt })).status).toBe(403);
    expect((await get("/trial", { origin: "https://" + HOST }, "begin")).status).toBe(403);
    for (const path of ["/connector", "/shutdown"]) {
      expect((await get(path, {}, '{"confirm":true}')).status).toBe(404);
      expect((await get(path, {}, "{}", true)).status).toBe(409);
      expect((await get(path, { origin: app.origin }, "{}", true)).status).toBe(403);
      expect((await get(path, { "cf-connecting-ip": "192.0.2.1" }, "{}", true)).status).toBe(403);
    }
    expect((await get("/skills", {}, '{"filter":""}')).status).toBe(404);
    expect((await get("/skills", { origin: app.origin }, '{"filter":""}', true)).status).toBe(403);
    expect((await get("/skills", {}, '{"filter":""}', true)).status).toBe(409);
    expect(operations).toBe(0);
    let wrongHost = true;
    globalThis.fetch = (async (url: string, opts: RequestInit) => {
      const res = await get(url, {}, String(opts.body));
      if (url === "/trial" && wrongHost) return Response.json({ ...(await res.json()), host: HOST });
      return res;
    }) as any;
    const key = await newIdentity();
    await expect(enterTrial("", undefined, key)).rejects.toThrow();
    expect(devices.state().pending).toBeNull();
    wrongHost = false;
    const pending = await enterTrial("", undefined, key).catch((e) => e);
    expect(pending).toBeInstanceOf(AwaitingDevice);
    expect(app.canStop()).toBeFalse();
    expect((await get("/approve", {}, JSON.stringify({ code: pending.code }), true)).status).toBe(200);
    const channel = await enterTrial("", undefined, key);
    const snapshot = await call(channel, { op: "sync", since: 0 });
    expect(snapshot.rooms).toEqual([]);
    expect(snapshot.desktop).toBeUndefined();
    expect(app.paired()).toBe(true);
    expect(snapshot.client.control).toBeTrue();
    const tablet = await newIdentity();
    const prompt = await enterTrial("", undefined, tablet).catch((e) => e);
    expect(prompt).toBeInstanceOf(AwaitingDevice);
    expect(
      (await get("/approve", {}, JSON.stringify({ code: prompt.code, add: true, label: "Tablet" }), true))
        .status,
    ).toBe(200);
    const second = await enterTrial("", undefined, tablet);
    const sync = (k: typeof second) => call(k, { op: "sync", since: 0 });
    // Every paired device can act, at the same time. None has to ask for it.
    for (const k of [channel, second])
      expect((await sync(k)).client).toMatchObject({
        control: true,
        connected: 2,
        epoch: snapshot.client.epoch,
      });
    const outcome = (k: typeof second, q: object) =>
      call(k, q).then(
        () => "done",
        (e: Error) => e.message,
      );
    const mutation = { op: "command", line: "/new blocked", room: "", tx: crypto.randomUUID() };
    expect(snapshot.nativeNew).toBeFalse();
    const mobileProject = {
      op: "projectCreate",
      epoch: snapshot.client.epoch,
      tx: crypto.randomUUID(),
      name: "QA",
    };
    await expect(call(channel, mobileProject)).rejects.toThrow("newMode");
    // Registration of existing folders is never a channel operation.
    for (const extra of [{ root: "/tmp" }, { model: "other" }, { skills: ["other"] }, { path: "folder" }])
      await expect(call(channel, { ...mobileProject, ...extra })).rejects.toThrow("format");
    await expect(call(channel, { ...mutation, native: true })).rejects.toThrow("newMode");
    await expect(call(channel, { ...mutation, line: "/isolated", native: true })).rejects.toThrow("format");
    await expect(call(channel, { ...mutation, line: "/mac", native: true })).rejects.toThrow("format");
    expect((await sync(channel)).rooms).toHaveLength(0);
    const review = {
      op: "send",
      action: "followUp",
      review: ["a".repeat(64)],
      text: "synthetic",
      epoch: snapshot.client.epoch,
      room: "synthetic",
      tx: crypto.randomUUID(),
    };
    for (const k of [channel, second]) expect(await outcome(k, review)).toBe("closed");
    await expect(call(channel, { ...review, epoch: review.epoch - 1 })).rejects.toThrow("stale");
    await expect(call(channel, { ...review, path: "not-a-file" })).rejects.toThrow("format");
    await expect(call(second, { op: "files", room: "secret" })).rejects.toThrow("closed");
    // Allowed on both. Where nothing is there to act on, the reason is that and not the device.
    const answers = {
      earlier: "closed",
      queueChange: "closed",
      inbox: "done",
      reviewTask: "recordGone",
      projectCreate: "newMode",
      projects: "newMode",
      question: "view",
      answer: "view",
      preview: "host",
      search: "done",
      health: "profileUnavailable",
      result: "recordGone",
      keepAwake: process.platform === "darwin" ? "done" : "action", // Only a Mac has it.
      download: "format",
      waitingSeen: "done",
    };
    for (const q of [
      { op: "earlier", room: "old", before: crypto.randomUUID(), epoch: snapshot.client.epoch },
      { op: "queueChange", room: "old", revision: 1, edit: { kind: "clear" }, epoch: snapshot.client.epoch },
      { op: "inbox", epoch: snapshot.client.epoch },
      {
        op: "organize",
        change: { kind: "reviewTask", id: crypto.randomUUID(), read: true },
        epoch: snapshot.client.epoch,
      },
      mobileProject,
      { op: "projects", epoch: snapshot.client.epoch },
      { op: "question", epoch: snapshot.client.epoch, key: "old", room: "old" },
      { op: "answer", epoch: snapshot.client.epoch, key: "old", room: "old", choice: 0 },
      { op: "preview", key: "abcdef12" },
      { op: "search", query: "abc", cursor: "" },
      { op: "health", probe: false },
      { op: "result", id: crypto.randomUUID() },
      { op: "organize", change: { kind: "keepAwake", value: true }, epoch: snapshot.client.epoch },
      { op: "download", room: "old", key: "old", offset: 0 },
      { op: "waitingSeen", epoch: snapshot.client.epoch, keys: ["01234567-89ab-cdef-0123-456789abcdef"] },
    ]) {
      const name = "change" in q ? q.change!.kind : q.op,
        wanted = answers[name as keyof typeof answers];
      for (const k of [channel, second]) expect([name, await outcome(k, q)]).toEqual([name, wanted]);
    }
    await Bun.sleep(1050);
    const marker = {
      room: crypto.randomUUID(),
      id: crypto.randomUUID(),
      role: "assistant",
      at: 1,
      stamp: "a".repeat(64),
    };
    for (const query of [
      { op: "locate", room: marker.room, epoch: snapshot.client.epoch, scope: "b".repeat(64), point: marker },
      {
        op: "locate",
        room: marker.room,
        epoch: snapshot.client.epoch,
        scope: "b".repeat(64),
        point: marker,
        mode: "count",
      },
      {
        op: "locate",
        room: marker.room,
        epoch: snapshot.client.epoch,
        scope: "b".repeat(64),
        point: marker,
        seen: marker,
        mode: "place",
      },
      {
        op: "locate",
        room: marker.room,
        epoch: snapshot.client.epoch,
        scope: "b".repeat(64),
        point: { start: 0 },
        mode: "count",
      },
      { op: "runLog", room: marker.room, epoch: snapshot.client.epoch },
    ]) {
      for (const k of [channel, second]) expect(await outcome(k, query)).toBe("closed");
      await expect(call(channel, { ...query, epoch: snapshot.client.epoch - 1 })).rejects.toThrow("stale");
      await expect(call(channel, { ...query, path: "unexpected" })).rejects.toThrow("format");
    }
    const grant = new Session(
      "Fixture",
      "control",
      crypto.randomUUID(),
      () => {},
      app.bridge.change,
      () => app.bridge.sessions.delete(grant.id),
    );
    grant.initManaged({ kind: "workspace", short: "abcdef12" });
    app.bridge.sessions.set(grant.id, grant);
    const automatic = {
      op: "finishClose",
      room: grant.id,
      epoch: snapshot.client.epoch,
      token: "a".repeat(32),
      start: Date.now(),
      enabled: true,
    };
    await expect(call(second, automatic)).rejects.toThrow("notManaged");
    await expect(call(channel, { ...automatic, epoch: automatic.epoch - 1 })).rejects.toThrow("stale");
    await expect(call(channel, { ...automatic, enabled: "yes" })).rejects.toThrow("format");
    await expect(call(channel, { ...automatic, pid: 1 })).rejects.toThrow("format");
    await expect(call(channel, automatic)).rejects.toThrow("notManaged");
    await call(channel, { op: "away", hold: [grant.id] });
    expect(app.prepareStop()).toBeFalse();
    await call(channel, { op: "away", hold: [] });
    expect(app.canStop()).toBeTrue();
    const suffix = "only-on-demand";
    grant.append("assistant", "x".repeat(6000) + suffix);
    const state = await sync(channel);
    expect(JSON.stringify(state)).not.toContain(suffix);
    const row = state.rooms[0].rows[0];
    const read = {
      op: "replyPart",
      room: grant.id,
      epoch: state.client.epoch,
      scope: state.library.reviewScopes[grant.id].id,
      revision: state.rooms[0].historyRevision ?? 0,
      row: row.id,
      offset: row.more.offset,
    };
    const part = { offset: 6000, total: 6000 + suffix.length, text: suffix };
    expect(await call(channel, read)).toEqual(part);
    // The marks and drafts for a session belong to one device, so its scope does too.
    await expect(call(second, read)).rejects.toThrow("stale");
    const mine = { scope: (await sync(second)).library.reviewScopes[grant.id].id };
    expect(await call(second, { ...read, ...mine })).toEqual(part);
    await expect(call(channel, { ...read, epoch: read.epoch - 1 })).rejects.toThrow("stale");
    await expect(call(channel, { ...read, scope: "a".repeat(64) })).rejects.toThrow("stale");
    await expect(call(channel, { ...read, revision: 1 })).rejects.toThrow("historyChanged");
    await expect(call(channel, { ...read, row: crypto.randomUUID() })).rejects.toThrow("historyChanged");
    await expect(call(channel, { ...read, offset: 6001 })).rejects.toThrow("format");
    await expect(call(channel, { ...read, size: 10 })).rejects.toThrow("format");
    expect(grant.journal).toBeUndefined();
    // Keep the same signed request budget even with the extra review cases.
    await Bun.sleep(1050);
    const auth = { room: grant.id, epoch: read.epoch, scope: read.scope };
    const usage = { op: "usage", kind: "accounts", refresh: false, ...auth };
    const data = new Uint8Array(640000).fill(87);
    const recording = {
      op: "voice",
      id: crypto.randomUUID(),
      kind: "part",
      offset: 0,
      total: data.length,
      data,
      ...auth,
    };
    expect(state.voice).toBeTrue();
    expect((await sync(second)).voice).toBeTrue();
    for (const q of [usage, recording]) {
      await expect(call(second, q)).rejects.toThrow("stale");
      await expect(call(channel, { ...q, epoch: q.epoch - 1 })).rejects.toThrow("stale");
      await expect(call(channel, { ...q, scope: "d".repeat(64) })).rejects.toThrow("stale");
      await expect(call(channel, { ...q, command: "not allowed" })).rejects.toThrow("format");
      await expect(call(channel, { ...q, room: crypto.randomUUID() })).rejects.toThrow("closed");
    }
    await expect(call(channel, { ...usage, kind: "reset" })).rejects.toThrow("format");
    expect(accountReads).toBe(0);
    expect(audioBytes).toBe(0);
    expect((await call(channel, usage)).accounts[0].plan).toBe("Max 20x");
    expect((await call(channel, { ...usage, kind: "session" })).source).toBe("unavailable");
    expect(await call(channel, recording)).toEqual({ offset: data.length, text: "private dictation" });
    expect(audioBytes).toBe(data.length);
    for (const k of [channel, second]) {
      const encoded = JSON.stringify(await sync(k));
      expect(encoded).not.toMatch(/private dictation|Max 20x|remainingFraction/);
    }
    expect(grant.journal).toBeUndefined();
    expect(grant.snapshot().rows).toHaveLength(1);
    const unblock = Promise.withResolvers<void>();
    gate = unblock.promise;
    const inProgress = call(channel, { ...usage, refresh: true });
    await issued.promise;
    // A page from before may still ask for control. That takes nothing from the other device.
    expect(await call(second, { op: "take", epoch: snapshot.client.epoch })).toEqual({ status: "control" });
    unblock.resolve();
    expect((await inProgress).accounts[0].plan).toBe("Max 20x");
    const next = { ...read, ...mine };
    for (const [k, q] of [
      [channel, read],
      [second, next],
    ] as const)
      expect(await call(k, q)).toEqual(part);
    grant.clearLines();
    await expect(call(second, next)).rejects.toThrow("historyChanged");
    grant.close();
    await expect(call(second, next)).rejects.toThrow("closed");
    expect((await sync(channel)).rooms).toHaveLength(0);
    // The authorization matrix above + device renewal exceed the one-second
    // request budget. Keep the production limit and start a fresh window.
    await Bun.sleep(1050);
    const [fresh, renewed] = await Promise.all([
      enterTrial("", undefined, key, channel.kid),
      enterTrial("", undefined, tablet, second.kid),
    ]);
    for (const k of [fresh, renewed])
      expect((await sync(k)).client).toMatchObject({ control: true, epoch: snapshot.client.epoch });
    await expect(enterTrial("", undefined, tablet, second.kid)).rejects.toThrow();
    await expect(sync(channel)).rejects.toThrow();
    expect((await get("/forget", {}, JSON.stringify({ id: second.device }), true)).status).toBe(200);
    await expect(sync(renewed)).rejects.toThrow();
    await expect(enterTrial("", undefined, tablet, renewed.kid)).rejects.toThrow();
    expect(devices.state().pending).toBeNull();
    // The other one does not notice.
    expect((await sync(fresh)).client).toMatchObject({
      control: true,
      connected: 1,
      epoch: snapshot.client.epoch,
    });
    expect(app.prepareStop()).toBeTrue();
    expect((await get("/trial", {}, "begin")).status).toBe(503);
    await expect(sync(fresh)).rejects.toThrow();
    app.cancelStop();
    expect((await sync(fresh)).client.control).toBeTrue();
    await app.drain();
    expect(app.stopping()).toBeTrue();
    await expect(sync(fresh)).rejects.toThrow();
  } finally {
    globalThis.fetch = fetchOriginal;
    control.stop(true);
    await app.desk?.shutdown();
    app.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test("a phone that locks without a word gets its result pushed, a phone in use does not", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-lock-"));
  const socket = join(root, "web.sock");
  const identity = { email: "owner@example.invalid", aud: "c".repeat(64) };
  const keys = await generateKeyPair("RS256");
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "fixture" }] });
  const { host, issuer } = accessSite(site);
  const token = await new SignJWT({ type: "app", email: identity.email })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" })
    .setIssuer(issuer)
    .setAudience([identity.aud])
    .setSubject("operator")
    .setIssuedAt()
    .setExpirationTime("3m")
    .sign(keys.privateKey);
  const fetchOriginal = globalThis.fetch;
  let pushes = 0,
    skipped = 0;
  globalThis.fetch = (async (url: string, opts: RequestInit) => {
    if (url.startsWith("https://web.push.apple.com/")) {
      pushes++;
      return new Response(null, { status: 201 });
    }
    return fetchOriginal("http://localhost" + url, {
      unix: socket,
      method: "POST",
      body: String(opts.body),
      headers: {
        host,
        origin: "https://" + host,
        "cf-access-jwt-assertion": token,
        "content-type": "application/jose",
      },
    });
  }) as any;
  const devices = new Devices(root);
  const app = await createService({
    now: () => Date.now() + skipped,
    trial: {
      socket,
      host,
      allow: authorize(identity, jwks, site),
      ensureRoom: async () => {},
      terminal: {
        devices,
        port: 0,
        open: (b) => new Desk(b, { work: join(root, "work"), data: join(root, "data") }),
      },
    },
  });
  try {
    const key = await newIdentity();
    devices.confirm((await enterTrial("", undefined, key).catch((e) => e)).code);
    const phone = await enterTrial("", undefined, key);
    const point = createECDH("prime256v1").generateKeys().toString("base64url");
    await call(phone, {
      op: "push",
      mode: "important",
      subscription: {
        endpoint: "https://web.push.apple.com/fixture-only",
        keys: { p256dh: point, auth: "a".repeat(22) },
      },
    });
    const room = new Session(
      "Fixture",
      "control",
      crypto.randomUUID(),
      () => {},
      app.bridge.change,
      () => {},
    );
    room.initManaged({ kind: "workspace", short: "abcdef12" });
    app.bridge.sessions.set(room.id, room);
    // The same requests as the page: it repeats the revision that it was given.
    let page = await call(phone, { op: "sync", since: 0, marks: [] });
    const look = async (since = page.revision, visible = true) => {
      page = await call(phone, {
        op: "sync",
        since,
        marks: [],
        catalogId: page.catalogId,
        focus: "",
        hold: [],
        visible,
        cursor: page.activityCursor,
      });
    };
    const turn = async () => {
      const seq = page.activityCursor;
      room.receive({ t: "event", event: { type: "agent_start" } } as any);
      await look();
      room.receive({ t: "event", event: { type: "agent_end", messages: [] } } as any);
      return seq + 2;
    };
    const done = await turn();
    while (page.activityCursor < done) await look();
    // Still open a few seconds later: that is when the page has shown it.
    skipped += 4000;
    const last = look();
    await Bun.sleep(100);
    skipped += 12_000;
    await Bun.sleep(1200);
    expect(pushes).toBe(0);
    await turn();
    await last;
    await Bun.sleep(2300);
    // A revision from before a restart of the service proves nothing. After it
    // the phone is silent, and the Mac still takes the page for visible.
    skipped += 4000;
    await look(1e9);
    expect(pushes).toBe(0);
    skipped += 8000;
    await Bun.sleep(1200);
    expect(pushes).toBe(1);
    // Locked with a farewell: at once after a glance, not at all after a look.
    for (const [open, total] of [
      [0, 2],
      [4000, 2],
    ]) {
      const seq = await turn();
      while (page.activityCursor < seq) await look();
      const reading = look();
      await Bun.sleep(100);
      skipped += open;
      await call(phone, { op: "away", hold: [] });
      app.bridge.change();
      await reading;
      await Bun.sleep(1200);
      expect(pushes).toBe(total);
    }
  } finally {
    globalThis.fetch = fetchOriginal;
    app.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test("a console on another site cannot change or test the alerts of this Mac", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-peer-"));
  const socket = join(root, "web.sock"),
    office = "https://office.example.org";
  const identity = { email: "owner@example.invalid", aud: "d".repeat(64) };
  const keys = await generateKeyPair("RS256");
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "fixture" }] });
  const { host, issuer } = accessSite(site);
  const token = await new SignJWT({ type: "app", email: identity.email })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" })
    .setIssuer(issuer)
    .setAudience([identity.aud])
    .setSubject("operator")
    .setIssuedAt()
    .setExpirationTime("3m")
    .sign(keys.privateKey);
  const devices = new Devices(root);
  writeFileSync(
    join(root, "hosts-v2.json"),
    JSON.stringify({ version: 2, name: "", peers: [], allowed: [office] }),
    { mode: 0o600 },
  );
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = ((url: string, opts: RequestInit) =>
    fetchOriginal("http://localhost" + new URL(url).pathname, {
      unix: socket,
      method: "POST",
      body: String(opts.body),
      headers: { host, origin: office, "cf-access-jwt-assertion": token, "content-type": "text/plain" },
    })) as any;
  const app = await createService({
    trial: {
      socket,
      host,
      allow: authorize(identity, jwks, site),
      ensureRoom: async () => {},
      terminal: {
        devices,
        port: 0,
        open: (b) => new Desk(b, { work: join(root, "work"), data: join(root, "data") }),
      },
    },
  });
  try {
    const key = await newIdentity(),
      here = "https://" + host;
    devices.confirm((await enterTrial("", undefined, key, undefined, here).catch((e) => e)).code, true);
    const remote = await enterTrial("", undefined, key, undefined, here);
    for (const q of [
      { op: "push", mode: "off", subscription: null },
      { op: "pushTest" },
      { op: "pushDetail", detail: true },
      { op: "waitingSeen", epoch: 1, keys: ["01234567-89ab-cdef-0123-456789abcdef"] },
    ] as const)
      await expect(call(remote, q)).rejects.toThrow("view");
    // The page of another computer cannot let a further device in, and does not hear of one that asks.
    const { code } = await enterTrial("", undefined, await newIdentity(), undefined, here).catch((e) => e);
    expect(code).toMatch(/^[0-9A-F]{8}$/);
    expect((await call(remote, { op: "sync", since: 0 })).client.asking).toBeUndefined();
    await expect(call(remote, { op: "admit", code, allow: true })).rejects.toThrow("view");
    expect(devices.list()).toHaveLength(1);
  } finally {
    globalThis.fetch = fetchOriginal;
    app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
