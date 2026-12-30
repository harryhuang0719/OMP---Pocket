import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { restoreIdleView } from "../scripts/upgrade-view.ts";
import { openSessions } from "../scripts/open-sessions.ts";
import assert from "node:assert/strict";
import { makeBridge, hosts } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { GRACE_MS } from "../src/mac-windows.ts";
import { launchFixture, pause, until } from "../scripts/fixture.ts";
import { stopTmux } from "./tmux.ts";
import { findImageConverter } from "../src/attachments.ts";
import { hostOS } from "../src/platform.ts";
import type { Piece } from "../src/transfer.ts";
const imaging = hostOS() === "darwin" || findImageConverter() !== undefined;
const b = makeBridge(),
  f = await launchFixture(b.relay, "control", true, "yolo", true);
const port = Number(new URL(b.relay).port);
const data = join(f.home, ".local/share/omp-pocket");
const make = (bridge: ReturnType<typeof makeBridge>) =>
  new Desk(bridge, {
    data,
    work: join(f.home, "Workspaces/OMP-Pocket"),
    mac: f,
    fixture: f,
    discoverMac: true,
    picker: { agent: f.agent, home: f.home },
    model: "pocketlocal/echo-test",
  });
let d = make(b),
  bridge = b;
try {
  await until(() => f.saw("Echo Test") && b.pending() > 0, "first terminal");
  await f.type("记住代号 CAT930");
  await until(() => f.requests.length > 0, "original answer");
  await pause(1500);
  await f.type("/new");
  await pause(1500);
  const item = (await d.macList())!.find((row) => row.state === "saved");
  assert(item);
  await assert.rejects(
    d.command("", crypto.randomUUID(), "/mac " + item.key, () => true, false),
    /previewRequired/,
  );
  const view = await d.preview(item.key, () => true);
  await assert.rejects(
    d.command("", crypto.randomUUID(), "/mac " + item.key, () => true, crypto.randomUUID()),
    /stale/,
  );
  const created = await d.command("", crypto.randomUUID(), "/mac " + item.key, () => true, view.sessionId);
  const source = bridge.sessions.get(created.select!)!;
  assert(source?.info?.windowId);
  await pause(600);
  const old = source.info.windowId;
  const before = source.snapshot().rows;
  const metadata = before.map((v) => ({ at: v.at, role: v.role }));
  const hashes = before.map((v) => new Bun.CryptoHasher("sha256").update(v.text).digest("hex"));
  await d.shutdown();
  b.close();
  await pause(700);
  bridge = makeBridge(() => {}, port);
  d = make(bridge);
  await until(() => bridge.pending() >= 2, "both native windows reconnect", 20000);
  await until(
    async () => {
      await pause(400);
      await d.command("", crypto.randomUUID(), "/mac");
      const listed = (await d.macList())!;
      return listed.some((r) => r.windowId) && listed.some((r) => r.state === "live" && !r.windowId);
    },
    "registered roles after reconnect",
    18000,
  );
  const rows = (await d.macList())!;
  assert.equal(rows.filter((x) => x.windowId).length, 1);
  assert.equal(rows.filter((x) => !x.windowId && x.state === "live").length, 1);
  const native = hosts(f).find((h) => h.sessionId === view.sessionId)!;
  await assert.rejects(
    d.restoreGuest(item.key, { pid: native.pid, id: native.sessionId, access: "view" }),
    /stale/,
  );
  const local = join(data, "upgrade-view.once");
  writeFileSync(
    local,
    JSON.stringify([
      {
        short: item.key,
        liveHost: { pid: native.pid, id: native.sessionId, access: native.access },
        contentHashes: hashes,
        meta: metadata,
        prefix: [],
        insertions: [{ at: Date.now(), position: before.length, role: "tool", text: "read  完成  6 ms" }],
      },
    ]),
    { mode: 0o600, flag: "wx" },
  );
  await restoreIdleView(data, d);
  assert(!existsSync(local));
  let second = bridge.sessions.get(d.selected)!;
  assert(second.live && second.info?.windowId);
  assert(second.snapshot().rows.some((x) => x.text.includes("CAT930")));
  assert.equal(second.snapshot().rows.at(-1)?.text, "read  完成  6 ms");
  const pane = second.info.windowId;
  assert.equal(old, pane);
  // Killed: nothing is said to OMP or written down at the end. Ten seconds later another Pocket is
  // there, and the same running OMP is back on the phone without a tap.
  const asked = f.requests.length,
    lines = second.snapshot().rows.filter((r) => r.role === "assistant").length,
    record = openSessions(data, d, { every: 200 });
  const book = join(data, "open-sessions.json");
  await until(() => existsSync(book) && readFileSync(book, "utf8").includes(item.key), "record");
  record.abandon();
  await d.shutdown();
  bridge.close();
  await pause(10_000);
  bridge = makeBridge(() => {}, port);
  d = make(bridge);
  const since = performance.now(),
    again = openSessions(data, d);
  await until(() => bridge.sessions.get(d.selected)?.live, "the open session", 60000);
  again.abandon();
  second = bridge.sessions.get(d.selected)!;
  assert(second?.live && second.info?.windowId === pane && second.info.macKey === item.key);
  assert.equal(second.snapshot().rows.filter((r) => r.role === "assistant").length, lines);
  assert.equal(f.requests.length, asked);
  console.log(
    `PASS the open session is back ${Math.round((performance.now() - since) / 1000)} s after a crash`,
  );
  await pause(650);
  const reply = crypto.randomUUID();
  const img = readFileSync(join(import.meta.dir, "../web/omp/favicon-192x192.png"));
  const photo: Piece = {
    op: "upload",
    room: second.id,
    id: reply,
    name: "sample.png",
    size: img.length,
    hash: new Bun.CryptoHasher("sha256").update(img).digest("hex"),
    offset: 0,
    data: img.toString("base64"),
  };
  if (imaging) {
    d.piece(photo);
    await d.attach(second.id, crypto.randomUUID(), "followUp", "检查示例图片", [reply], () => true);
    await until(() => f.imageCounts.at(-1) === 1 && !second.busy, "Mac Collab image receipt", 23000);
    assert(second.snapshot().rows.some((x) => x.role === "phone" && x.text.includes("sample.png")));
    console.log(
      "PASS protected history, both windows reconnect after relay restart, Mac Collab delivers a native image",
    );
  } else {
    assert.throws(
      () => d.piece(photo),
      (e: any) => e.status === 503 && e.code === "imageTool",
    );
    // Keep one attachment turn, as on macOS, so the idle timing below is unchanged.
    const note = Buffer.from("示例说明"),
      noteId = crypto.randomUUID(),
      before = f.requests.length;
    d.piece({
      ...photo,
      id: noteId,
      name: "sample.txt",
      size: note.length,
      hash: new Bun.CryptoHasher("sha256").update(note).digest("hex"),
      data: note.toString("base64"),
    });
    await d.attach(second.id, crypto.randomUUID(), "followUp", "检查示例说明", [noteId], () => true);
    await until(() => f.requests.length > before && !second.busy, "Mac Collab file receipt", 23000);
    assert.equal(f.imageCounts.at(-1), 0);
    assert(second.snapshot().rows.some((x) => x.role === "phone" && x.text.includes("sample.txt")));
    console.log(
      "PASS protected history, both windows reconnect after relay restart, Mac Collab delivers a file; photo refused with imageTool",
    );
    console.log("SKIP Mac Collab native image：没有图片转换工具（ImageMagick）");
  }
  d.presence("", []);
  const plan = d.resources(new Set());
  const preview = plan.targets.find((t) => t.token === pane)!;
  assert(preview, "eligible managed window");
  assert.equal(plan.page.minutes, 5);
  assert.equal(
    d.resources(new Set([second.id])).targets.some((t) => t.token === pane),
    false,
  );
  assert.deepEqual(
    await d.releaseIdle([{ ...preview, activity: "expired-preview" }], new Set(), () => true),
    { closed: 0, kept: 1, unknown: 0 },
  );
  d.presence(second.id, []);
  assert.deepEqual(await d.releaseIdle([preview], new Set(), () => true), { closed: 0, kept: 1, unknown: 0 });
  await assert.rejects(
    (d as any).desktop.park(item.key, pane, () => true, true),
    /kept/,
  );
  d.presence("", [second.id]);
  assert.deepEqual(await d.releaseIdle([preview], new Set(), () => true), { closed: 0, kept: 1, unknown: 0 });
  assert(second.live, "stale, viewed and draft-held windows survive bulk release");
  await assert.rejects(
    (d as any).desktop.park(item.key, pane, () => true, true),
    /kept/,
  );
  d.presence("", []);
  const start = Date.now(),
    manual = process.env.REAL_IDLE === "1";
  const run = (elapsed: number) => (d as any).desktop.background(start + elapsed);
  await pause(650);
  run(0);
  for (let i = 15000; i <= GRACE_MS + 60000; i += 15000) {
    if (manual) await pause(15000);
    if (i === 120000) {
      // Model the journal metadata refresh witnessed on a real idle host.
      const { savedSessions } = await import("../src/mac-catalog.ts");
      const { utimesSync } = await import("node:fs");
      const file = savedSessions(f.agent).get(view.sessionId);
      assert(file);
      utimesSync(file.file, new Date(), new Date());
    }
    if (i <= GRACE_MS) assert(second.live, "never released before the grace period");
    run(i);
    await pause(i >= GRACE_MS ? 1300 : 10);
    if (!second.live) break;
  }
  await until(() => second.ended, "idle native window released", 6000);
  assert.equal(d.selected, "", "closed guest cannot remain selected");
  assert(
    hosts(f).some((h) => h.pid === f.child.pid),
    "original desktop TUI still running",
  );
  await d.command("", crypto.randomUUID(), "/mac");
  assert((await d.macList())!.some((r) => r.key === item.key && r.state === "saved"));
  console.log(
    "PASS selected and draft-protected hosts survive; idle managed window released; history retained; desktop survived",
    manual ? "wall clock" : "advanced idle timestamps",
    Date.now() - start,
  );
} finally {
  await d.shutdown();
  bridge.close();
  stopTmux(join(data, "mac.tmux.sock"));
  await f.close();
}
