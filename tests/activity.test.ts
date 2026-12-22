import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  linkSync,
  readdirSync,
} from "node:fs";
import { scratchRoot } from "./scratch.mjs";
import { randomBytes, createECDH, createHash } from "node:crypto";
import { ActivityLog, type Activity } from "../src/activity.ts";
import { Devices } from "../src/devices.ts";
import { PushRegistry, subscription } from "../src/push.ts";
import { Deliveries, bindProject } from "../src/deliveries.ts";
import { Session } from "../src/session.ts";
import { marks, merge, updates } from "../src/sync.ts";
import { bulkSize } from "../src/transfer.ts";
const noop = () => {};
const fake = () => new Session("Private title", "control", crypto.randomUUID(), noop, noop, noop);
const point = () => createECDH("prime256v1").generateKeys().toString("base64url");
function add(dev: Devices, p = point()) {
  const ticket = dev.admission(p);
  if (ticket.trusted) throw Error();
  dev.confirm(ticket.code, true, "iPad");
  return dev.list().at(-1)!.id;
}
test("legacy key is read unchanged, added devices expire and revoke independently", () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-keys-"));
  try {
    let now = 400;
    const legacy = { point: point(), expires: now + 1000 };
    const file = join(root, "device.json");
    writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
    const dev = new Devices(root, () => now);
    expect(dev.admission(legacy.point).trusted).toBeTrue();
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(legacy));
    expect(() => dev.admission(point(), true)).toThrow();
    expect(dev.state().pending).toBeNull();
    const other = add(dev),
      keep = add(dev);
    add(dev);
    expect(() => add(dev)).toThrow("deviceLimit");
    dev.deny();
    dev.forget(other);
    expect(dev.trusted(keep)).toBeTrue();
    const fresh = new Devices(root, () => now);
    expect(fresh.list()).toHaveLength(3);
    now += 1100;
    expect(fresh.list()).toHaveLength(2);
    expect(fresh.trusted(other)).toBeFalse();
    expect(fresh.trusted(keep)).toBeTrue();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("progress is throttled, approval edges are distinct, idle snapshots never trigger a false success", () => {
  let now = 0;
  const log: Activity[] = [];
  const feed = new ActivityLog(
    (e) => log.push(e),
    () => now,
  );
  const state = { ...fake().taskState, live: true };
  const step = (delta: number) => {
    now += delta;
    feed.sample([state]);
  };
  step(20);
  expect(log).toHaveLength(0);
  state.working = true;
  step(1);
  state.steps = 5;
  step(89999);
  expect(log.map((e) => e.kind)).toEqual(["started"]);
  step(1);
  step(100000);
  step(80000);
  expect(log.map((e) => e.kind)).toEqual(["started", "progress", "progress"]);
  state.waiting = true;
  step(40);
  step(200000);
  state.waiting = false;
  step(10);
  state.working = false;
  step(1);
  step(1200);
  step(90000);
  expect(log.slice(-3).map((e) => e.kind)).toEqual(["waiting", "resumed", "finished"]);
  for (const kind of ["failed", "stopped"] as const) {
    state.working = true;
    step(1);
    state.result = kind;
    state.working = false;
    step(1);
    step(1000);
    expect(log.at(-1)?.kind).toBe(kind);
  }
  feed.sample([]);
  expect(feed.list()).toHaveLength(0);
});
test("VAPID push uses encrypted bodies, restricted destinations, per-device modes and foreground suppression", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-push-"));
  try {
    const dev = new Devices(root);
    const id = add(dev);
    const sub = {
      endpoint: "https://web.push.apple.com/QAtoken",
      keys: { auth: randomBytes(16).toString("base64url"), p256dh: point() },
    };
    for (const endpoint of [
      "https://localhost/path",
      "https://web.push.apple.com.invalid/path",
      "http://web.push.apple.com/abc",
      "https://web.push.apple.com@local/abc",
      "https://web.push.apple.com:81/push",
    ]) {
      expect(() => subscription({ ...sub, endpoint })).toThrow();
    }
    let status = 201;
    const seen: RequestInit[] = [];
    const registry = new PushRegistry(dev, "mobile.example.net", async (_url, init) => {
      seen.push(init);
      return new Response(null, { status });
    });
    const conf = registry.configure(id, "important", sub);
    expect(conf.key).toHaveLength(87);
    expect(statSync(join(root, "notifications.secret")).mode & 0o777).toBe(0o600);
    const notify = (kind: Activity["kind"], active = false) =>
      registry.notify(
        { kind, room: crypto.randomUUID(), seq: 4, start: 0, at: 1234, steps: 3 },
        () => active,
      );
    notify("progress");
    notify("waiting", true);
    expect(seen).toHaveLength(0);
    await registry.test(id);
    expect(seen).toHaveLength(1);
    const req = seen[0],
      headers = new Headers(req.headers);
    expect(headers.get("content-encoding")).toBe("aes128gcm");
    expect(headers.get("authorization")).toStartWith("vapid ");
    expect(req.redirect).toBe("error");
    expect(Buffer.from(req.body as Uint8Array).toString()).not.toContain('"kind"');
    const reloaded = new PushRegistry(dev, "mobile.example.net", async () => new Response(null, { status }));
    expect(reloaded.config(id).key).toBe(conf.key);
    registry.configure(id, "all", sub);
    notify("progress");
    notify("waiting");
    await Bun.sleep(2);
    expect(seen).toHaveLength(3);
    const notice = { device: id, link: crypto.randomUUID() };
    registry.ready(crypto.randomUUID(), notice, () => true);
    registry.ready(crypto.randomUUID(), { ...notice, device: "unknown" }, () => false);
    expect(seen).toHaveLength(3);
    registry.ready(crypto.randomUUID(), notice, () => false);
    await Bun.sleep(5);
    expect(seen).toHaveLength(4);
    expect(Buffer.from(seen[3].body as Uint8Array).toString()).not.toContain(notice.link);
    status = 410;
    notify("finished");
    await Bun.sleep(2);
    expect(registry.config(id).mode).toBe("off");
    dev.forget(id);
    reloaded.prune();
    expect(reloaded.config(id).mode).toBe("off");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("streaming reconstructs every suffix and recovers on edits and cursor mismatch", () => {
  const s = fake();
  s.append("phone", "任务");
  const base = s.snapshot();
  let current = [base],
    delta = false;
  for (const stream of ["消息", "消息＋🧑‍💻", "消息＋🧑‍💻\n第二行", "不同前缀", ""]) {
    const patch = updates([{ ...base, stream }], marks(current, true));
    if (patch[0].appendTo) {
      delta = true;
      expect(() => merge([{ ...base, stream: "bad" }], patch)).toThrow("resync");
    }
    current = merge(current, patch);
    expect(current[0].stream).toBe(stream);
  }
  expect(delta).toBeTrue();
});
test("output files are limited to the active workspace or explicit project outbox and remain unchanged across chunks", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-return-"));
  try {
    const dir = join(root, "12345678"),
      sub = join(dir, "Pocket-Out");
    mkdirSync(sub, { recursive: true, mode: 0o700 });
    const session = fake();
    session.live = true;
    session.updateInfo({ short: "12345678", kind: "workspace" });
    const data = randomBytes(bulkSize + 33);
    const target = join(sub, "成果.xlsx");
    writeFileSync(target, data);
    writeFileSync(join(dir, "readme.md"), "test");
    writeFileSync(join(root, "private.pdf"), "secret");
    symlinkSync(join(root, "private.pdf"), join(dir, "link.pdf"));
    linkSync(join(root, "private.pdf"), join(dir, "hard.pdf"));
    for (const name of [".keys.txt", "run.command", "bad.html", "a.svg", "script.app"])
      writeFileSync(join(dir, name), "no");
    const files = new Deliveries(root),
      list = files.list(session);
    expect(list.map((f) => f.name).sort()).toEqual(["readme.md", "成果.xlsx"]);
    expect(JSON.stringify(list)).not.toContain(root);
    const id = list.find((f) => f.name.endsWith("xlsx"))!.key;
    const a = await files.read(session, id, 0, () => true),
      b = await files.read(session, id, bulkSize, () => true);
    expect(Buffer.compare(Buffer.concat([a.bytes, b.bytes]), data)).toBe(0);
    expect(b.checksum).toBe(createHash("sha256").update(data).digest("hex"));
    await expect(files.read(session, "../private.pdf", 0, () => true)).rejects.toThrow();
    await expect(files.read(session, id, 0, () => false)).rejects.toThrow();
    writeFileSync(target, "changed");
    await expect(files.read(session, id, bulkSize, () => true)).rejects.toThrow();
    const native = fake();
    native.live = true;
    bindProject(native, dir);
    expect(files.list(native).map((x) => x.name)).toEqual(["成果.xlsx"]);
    const viewer = new Session("只读", "view", crypto.randomUUID(), noop, noop, noop);
    viewer.live = true;
    expect(() => files.list(viewer)).toThrow("view");
    expect(readdirSync(root)).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worker renders fixed lock-screen copy only and never follows a supplied URL", async () => {
  const handlers: Record<string, (e: any) => void> = {};
  const events: Array<{ title: string; body: string; data: { room: string } }> = [],
    destinations: string[] = [],
    posts: unknown[] = [];
  const pref = { language: "zh-CN", selected: "system" };
  let active = false;
  let clicked = false;
  const script = readFileSync(join(import.meta.dir, "../web/notify.js"), "utf8");
  const win = {
    url: "https://pocket.example.org/",
    async focus() {
      active = true;
    },
    postMessage(data: unknown) {
      posts.push(data);
    },
  };
  runInNewContext(script, {
    URL,
    setTimeout,
    clearTimeout,
    self: {
      navigator: pref,
      indexedDB: {
        open(name: string) {
          expect(name).toBe("omp-pocket-local");
          const open: any = {
            result: {
              close() {},
              transaction(store: string, mode: string) {
                expect([store, mode]).toEqual(["keys", "readonly"]);
                return {
                  objectStore: () => ({
                    get: (key: string) => {
                      expect(key).toBe("pocket-language-v1");
                      const request: any = { result: pref.selected };
                      queueMicrotask(() => request.onsuccess());
                      return request;
                    },
                  }),
                };
              },
            },
          };
          queueMicrotask(() => open.onsuccess());
          return open;
        },
      },
      addEventListener(name: string, fn: (e: any) => void) {
        handlers[name] = fn;
      },
      location: { origin: "https://pocket.example.org" },
      registration: {
        async showNotification(title: string, body: any) {
          events.push({ title, ...body });
        },
      },
      clients: {
        async matchAll() {
          return active ? [win] : [];
        },
        async openWindow(url: string) {
          destinations.push(url);
        },
      },
    },
  });
  expect(handlers.fetch).toBeUndefined();
  const room = crypto.randomUUID();
  const invoke = async (name: string, fields: object) => {
    let result: Promise<unknown> | undefined;
    handlers[name]({ ...fields, waitUntil: (p: Promise<unknown>) => (result = p) });
    await result;
  };
  for (const kind of ["test", "progress", "waiting", "failed", "finished", "stopped"]) {
    await invoke("push", {
      data: {
        json: () => ({
          kind,
          room,
          minutes: 3,
          text: "REDACT",
          title: "REDACT",
          url: "https://example.invalid/",
        }),
      },
    });
  }
  expect(events).toHaveLength(6);
  expect(events[1].body).toContain("3 分钟");
  expect(JSON.stringify(events)).not.toContain("REDACT");
  const click = (which: string) =>
    invoke("notificationclick", {
      notification: {
        close() {
          clicked = true;
        },
        data: { room: which },
      },
    });
  await click(room);
  await click("https://example.invalid/");
  expect(destinations).toEqual(["/#task=" + room, "/#task="]);
  expect(clicked).toBeTrue();
  active = true;
  await click(room);
  expect(posts).toEqual([{ type: "pocket-task", room }]);
  const target = crypto.randomUUID();
  await invoke("push", {
    data: { json: () => ({ room, kind: "review", target, text: "REDACT", filename: "REDACT" }) },
  });
  expect(events.at(-1)?.body).toBe("改稿已返回，待你验收");
  expect(JSON.stringify(events)).not.toContain("REDACT");
  const report = events.at(-1) as unknown as { data: { room: string } };
  await click(report.data.room);
  expect(posts.at(-1)).toEqual({ type: "pocket-task", room: target });
  active = false;
  await click(report.data.room);
  expect(destinations.at(-1)).toBe("/#task=" + target);
  pref.selected = "en";
  await invoke("push", {
    data: { json: () => ({ kind: "progress", minutes: 5, room, title: "PRIVATE", lang: "zh" }) },
  });
  expect(events.at(-1)?.body).toBe("Task in progress · 5 min elapsed");
  pref.language = "en-US";
  pref.selected = "zh";
  await invoke("push", { data: { json: () => ({ kind: "review", room, body: "PRIVATE", lang: "en" }) } });
  expect(events.at(-1)?.body).toBe("改稿已返回，待你验收");
  pref.selected = "system";
  await invoke("push", { data: { json: () => ({ kind: "review", room, body: "PRIVATE" }) } });
  expect(events.at(-1)?.body).toBe("Revision ready for review");
  expect(JSON.stringify(events)).not.toContain("PRIVATE");
});
