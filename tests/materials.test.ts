import { test, expect } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  existsSync,
  renameSync,
  realpathSync,
  rmSync,
  chmodSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  mkdirSync,
  statSync,
  readFileSync,
  unlinkSync,
  truncateSync,
  utimesSync,
} from "node:fs";
import { Materials } from "../src/materials.ts";
import { Projects } from "../src/projects.ts";
import { CloudIntake } from "../src/intake.ts";
import { blockSize, bulkSize } from "../src/transfer.ts";
import { requestLocal, type Download } from "../src/icloud-download.ts";
import { intakeFolder } from "../src/material-types.ts";
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
async function fixture(run: (f: ReturnType<typeof create>) => Promise<void>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pocket-materials-")));
  try {
    await run(create(home));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
function create(home: string) {
  const data = join(home, "data"),
    root = join(home, "Orchid"),
    other = join(home, "Road"),
    cloud = join(home, "Library/Mobile Documents/iCloud~is~workflow~my~workflows/Documents", intakeFolder);
  for (const p of [data, root, other, cloud]) mkdirSync(p, { mode: 0o700, recursive: true });
  const projects = new Projects(data, home);
  const a = projects.local({ action: "add", root })[0].id;
  const b = projects.local({ action: "add", root: other })[0].id;
  const inbox = new CloudIntake(data, home, "darwin");
  const storage = () => new Materials(data, projects, home, inbox);
  const db = storage();
  const call = async (
    req: any,
    project = a,
    service = db,
    writer = "alice",
    active = () => true,
  ): Promise<any> => service.request({ op: "materials", epoch: 4, project, ...req }, writer, active);
  const list = (id = a, store = db) => call({ kind: "list" }, id, store);
  const piece = (bytes: Buffer, name = "Revenue.xlsx", id = randomUUID(), offset = 0) => ({
    kind: "piece",
    id,
    name,
    offset,
    size: bytes.length,
    hash: digest(bytes),
    data: bytes.subarray(offset, offset + blockSize).toString("base64"),
  });
  const upload = async (text: string, name?: string) => {
    const p = piece(Buffer.from(text), name);
    await call(p);
    return p.id;
  };
  const save = (revision: number, id: string, as = "auto", via = "file", note = "") => ({
    kind: "save",
    revision,
    entries: [{ id, as, via }],
    note,
    tx: randomUUID(),
  });
  return { home, cloud, data, root, projects, a, b, call, list, db, storage, piece, upload, save };
}
test("project totals are read-only and version-aware without initializing new storage or exposing names", () =>
  fixture(async ({ projects, db, data, root, a, b, call, save, upload }) => {
    const folder = join(data, "materials-v1"),
      file = join(folder, "shelf.sqlite");
    expect(existsSync(folder)).toBe(false);
    const fresh = { items: 0, versions: 0, updated: 0 };
    expect(db.totals(projects.load()).get(a)).toEqual(fresh);
    expect(existsSync(folder)).toBe(false);
    await call(save(0, await upload("A")));
    await call(save(1, await upload("B"), "version"));
    await call(save(2, await upload("C"), "separate"));
    const change = statSync(file).mtimeMs;
    const index = db.totals(projects.load());
    expect(index.get(a)).toEqual({ items: 2, versions: 3, updated: expect.any(Number) });
    expect(index.get(b)).toEqual(fresh);
    expect([...db.totals([projects.lookup(a)]).keys()]).toEqual([a]);
    expect(statSync(file).mtimeMs).toBe(change);
    const promoted = projects.local({ action: "add", root, name: "Orchid 2", model: "tiny" })[0];
    expect(promoted.id).not.toBe(a);
    expect(db.totals(projects.load()).get(promoted.id)).toEqual(index.get(a));
    projects.local({ action: "remove", name: promoted.name });
    const replacement = projects.local({ action: "add", root })[0];
    expect(db.totals(projects.load()).get(replacement.id)).toEqual(fresh);
    symlinkSync(file, file + "-wal");
    expect(() => db.totals(projects.load())).toThrow("materialStore");
    unlinkSync(file + "-wal");
    chmodSync(file, 0o644);
    expect(() => db.totals(projects.load())).toThrow("materialStore");
  }));
test("shelf survives host restart and verified project changes, never a folder replacement or a new registration", () =>
  fixture(async ({ root, home, projects, a, call, list, storage, upload, save }) => {
    const id = await upload("one");
    const request = save(0, id);
    const receipt = await call(request);
    expect((await call(request, a, storage())).kept).toEqual(receipt.kept);
    await expect(call({ ...request, note: "changed" })).rejects.toThrow("conflict");
    const old = (await list()).items[0];
    const edited = projects.local({ action: "add", root, name: "Orchid 2", model: "tiny" })[0];
    expect(edited.id).not.toBe(a);
    expect(Object.hasOwn(edited, "materialKey")).toBe(false);
    expect((await list(edited.id, storage())).items[0].id).toBe(old.id);
    await expect(list()).rejects.toThrow("projectChanged");
    renameSync(root, join(home, "moved"));
    mkdirSync(root, { mode: 0o700 });
    await expect(list(edited.id)).rejects.toThrow("projectChanged");
    const fresh = projects.local({ action: "add", root })[0];
    expect((await list(fresh.id)).items.length).toBe(0);
  }));
test("independent projects, immutable versions, duplicate notes, separate names, frozen selections and deletion", () =>
  fixture(async ({ a, b, call, list, db, upload, save }) => {
    const first = (await call(save(0, await upload("one"), "auto", "file", "Monday"))).kept[0];
    const selection = { project: a, revision: 1, ids: [first] };
    const checked = db.select(selection);
    expect(checked.parts[0].bytes.toString()).toBe("one");
    checked.mark();
    expect((await list()).items[0].used).toBeGreaterThan(0);
    expect((await call(save(1, await upload("one"), "auto", "file", "Thursday"))).duplicates).toBe(1);
    expect(checked.valid()).toBe(false);
    expect((await list()).items[0].history.map((v: any) => v.note)).toEqual(["Thursday", "Monday"]);
    const id = await upload("two");
    await expect(call(save(2, id))).rejects.toThrow("materialVersion");
    const second = (await call(save(2, id, "version"))).kept[0];
    const third = (await call(save(3, await upload("three"), "separate"))).kept[0];
    expect((await list()).items.map((v: any) => v.version)).toEqual([1, 2, 1]);
    expect(
      db
        .select({ project: a, revision: 4, ids: [first, second, third] })
        .parts.map((x) => x.bytes.toString()),
    ).toEqual(["one", "two", "three"]);
    expect((await list(b)).items).toEqual([]);
    await expect(call({ kind: "read", id: first, offset: 0 }, b)).rejects.toThrow("materialsChanged");
    await expect(
      call({ kind: "remove", ids: [first, randomUUID()], tx: randomUUID(), revision: 4 }),
    ).rejects.toThrow("materialsChanged");
    expect((await list()).items.length).toBe(3);
    await call({ kind: "remove", ids: [second], tx: randomUUID(), revision: 4 });
    expect((await list()).items.length).toBe(2);
    expect(() => db.select({ ...selection, revision: 5, ids: [second] })).toThrow("materialsChanged");
  }));
test("chunks are idempotent, checked, bounded to controller, epoch, project and one atomic batch", () =>
  fixture(async ({ a, b, call, piece, db, save, list }) => {
    const bytes = Buffer.alloc(blockSize + 9, 97),
      p = piece(bytes);
    for (const name of [
      "../x.pdf",
      ".x.zip",
      "x.command",
      "x.pdf\n/stop",
      "untrusted.svg",
      "test\u202efile.pdf",
    ])
      await expect(call({ ...p, name })).rejects.toThrow("upload");
    expect((await call(p)).offset).toBe(blockSize);
    expect((await call(p)).offset).toBe(blockSize);
    await expect(call(p, b)).rejects.toThrow("conflict");
    await expect(call({ ...p, epoch: 5 })).rejects.toThrow("conflict");
    await expect(call(save(0, p.id))).rejects.toThrow("upload");
    await call(piece(bytes, p.name, p.id, blockSize));
    await expect(call(save(0, p.id), a, db, "bob")).rejects.toThrow("upload");
    const req = save(0, p.id);
    await expect(
      call({ ...req, entries: [...req.entries, { ...req.entries[0], id: randomUUID() }] }),
    ).rejects.toThrow("upload");
    expect((await list()).items.length).toBe(0);
    const id = (await call(req)).kept[0];
    expect(digest((await call({ kind: "read", id, offset: 0 })).bytes)).toBe(p.hash);
    const bad = piece(Buffer.from("abc"));
    await expect(call({ ...bad, hash: "1".repeat(64) })).rejects.toThrow("checksum");
    await expect(call({ ...p, path: "/tmp/anywhere" })).rejects.toThrow("format");
    await expect(call({ kind: "list" }, a, db, "alice", () => false)).rejects.toThrow("stale");
  }));
test("opt-in iCloud lists a single bound folder. Explicit import, stale input, links, interrupted write, receipt and unchanged originals", () =>
  fixture(async ({ a, cloud, data, home, call, save, list, db }) => {
    const flag = join(data, "intake-v1.json");
    const file = join(cloud, "Memo.pdf");
    const begin = () => writeFileSync(file, "First", { mode: 0o600 });
    begin();
    const outside = join(home, "Other.pdf");
    writeFileSync(outside, "Skip");
    symlinkSync(outside, join(cloud, "Link.pdf"));
    linkSync(outside, join(cloud, "Hard.pdf"));
    mkdirSync(join(cloud, "dir.pdf"));
    writeFileSync(join(cloud, ".hidden.pdf"), "skip");
    writeFileSync(join(cloud, "run.sh"), "skip");
    expect((await list()).cloud).toBe(false);
    const pending = () => call({ kind: "incoming" });
    await expect(pending()).rejects.toThrow("intakeOff");
    const st = statSync(cloud, { bigint: true });
    writeFileSync(flag, JSON.stringify({ version: 1, dev: String(st.dev), ino: String(st.ino) }), {
      mode: 0o600,
    });
    expect(db.pendingCount()).toBe(1);
    const first = await pending();
    expect(first.items.length).toBe(1);
    expect(first.skipped).toBe(5);
    expect(JSON.stringify(first)).not.toContain(home);
    expect((await list()).items).toEqual([]);
    const obsolete = save(0, first.items[0].id, "auto", "icloud");
    writeFileSync(file, "Second version");
    await expect(call(obsolete)).rejects.toThrow("intakeChanged");
    const current = save(0, (await pending()).items[0].id, "auto", "icloud");
    let n = 0;
    await expect(call(current, a, db, "alice", () => ++n < 3)).rejects.toThrow("stale");
    expect((await list()).items).toEqual([]);
    const receipt = await call(current);
    expect(db.pendingCount()).toBe(0);
    expect((await pending()).items[0].filed).toBe(true);
    expect((await list()).items.length).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("Second version");
    await call({ kind: "remove", ids: receipt.kept, tx: randomUUID(), revision: 1 });
    expect(db.pendingCount()).toBe(1);
    expect((await pending()).items[0].filed).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("Second version");
    unlinkSync(file);
    expect((await call(current)).kept).toEqual(receipt.kept);
    expect((await list()).items).toEqual([]);
    renameSync(cloud, cloud + "-old");
    mkdirSync(cloud);
    await expect(pending()).rejects.toThrow("intakeChanged");
    chmodSync(flag, 0o644);
    expect((await list()).cloud).toBe(false);
  }));

function bind(data: string, cloud: string) {
  const st = statSync(cloud, { bigint: true });
  writeFileSync(
    join(data, "intake-v1.json"),
    JSON.stringify({ version: 1, dev: String(st.dev), ino: String(st.ino) }),
    { mode: 0o600 },
  );
}
function placeholder(path: string) {
  const date = Math.trunc(Date.now() / 1000) + 100;
  writeFileSync(path, "", { mode: 0o600 });
  truncateSync(path, 38551);
  utimesSync(path, date, date);
  expect(statSync(path).blocks).toBe(0);
  return date;
}
test("pending count includes a 38,551-byte cloud placeholder without fetching. Explicit prepare plus pre-filing preview keeps all content unfiled", () =>
  fixture(async ({ data, projects, home, cloud, a, save, call }) => {
    bind(data, cloud);
    const filename = join(cloud, "Forecast 03.xlsx");
    const when = placeholder(filename);
    let requests = 0;
    const bytes = Buffer.alloc(38551, 73);
    const download: Download = async (path) => {
      expect(path).toBe(filename);
      requests++;
      writeFileSync(path, bytes);
      utimesSync(path, when, when);
      return "requested";
    };
    const shelf = new Materials(data, projects, home, new CloudIntake(data, home, "darwin", download));
    const run = (req: any) => call(req, a, shelf);
    expect(shelf.intakeSummary()).toEqual({ enabled: true, count: 1, remote: 1, skipped: 0 });
    const row = (await run({ kind: "incoming" })).items[0];
    expect(row.name).toEqual("Forecast 03.xlsx");
    expect(row.needsDownload).toBe(true);
    await expect(run({ kind: "readIncoming", id: row.id, offset: 0 })).rejects.toThrow("intakePending");
    await expect(run(save(0, row.id, "auto", "icloud"))).rejects.toThrow("intakePending");
    await expect(run({ kind: "prepareIncoming", id: row.id, path: filename })).rejects.toThrow("format");
    expect(requests).toBe(0);
    const response = await run({ kind: "prepareIncoming", id: row.id });
    expect(requests).toBe(1);
    expect(response.ready).toBe(true);
    expect(shelf.intakeSummary()).toEqual({ enabled: true, count: 1, remote: 0, skipped: 0 });
    const copy = await run({ kind: "readIncoming", id: response.id, offset: 0 });
    expect(copy.checksum).toBe(digest(bytes));
    expect(Buffer.from(copy.bytes).equals(bytes)).toBe(true);
    const again = await run({ kind: "prepareIncoming", id: response.id });
    expect(again.ready).toBe(true);
    expect(requests).toBe(1);
    const list = await run({ kind: "list" });
    expect(list.items).toHaveLength(0);
    expect(list.revision).toBe(0);
    expect((await run(save(0, response.id, "auto", "icloud"))).kept.length).toBe(1);
    expect(shelf.pendingCount()).toBe(0);
  }));
test("an iCloud download fails closed for stale controllers, replacements, moves and revoked folders", () =>
  fixture(async ({ data, home, cloud }) => {
    bind(data, cloud);
    const path = join(cloud, "Budget.xlsx");
    placeholder(path);
    let allowed = true,
      started = 0;
    const interrupted = new CloudIntake(data, home, "darwin", async () => {
      started++;
      allowed = false;
      return "requested";
    });
    const id = interrupted.list().items[0].id;
    await expect(interrupted.prepare(id, () => false)).rejects.toThrow("intakeChanged");
    expect(started).toBe(0);
    await expect(interrupted.prepare(id, () => allowed)).rejects.toThrow("stale");
    const replacement = new CloudIntake(data, home, "darwin", async () => {
      renameSync(path, path + ".old");
      writeFileSync(path, Buffer.alloc(38551, 10), { mode: 0o600 });
      return "requested";
    });
    await expect(replacement.prepare(id, () => true)).rejects.toThrow("intakeChanged");
    await expect(replacement.preview(id, 0, () => true)).rejects.toThrow("intakeChanged");
    unlinkSync(path);
    placeholder(path);
    const off = new CloudIntake(data, home, "darwin", async () => {
      unlinkSync(join(data, "intake-v1.json"));
      return "requested";
    });
    await expect(off.prepare(off.list().items[0].id, () => true)).rejects.toThrow("intakeOff");
    expect(statSync(path).blocks).toBe(0);
  }));
test("multi-block intake preview independently verifies the whole version and refuses invalid or replaced ranges", () =>
  fixture(async ({ data, home, cloud }) => {
    bind(data, cloud);
    const path = join(cloud, "Sample.txt"),
      bytes = Buffer.alloc(bulkSize * 2 + 27, 65);
    bytes[bulkSize] = 66;
    bytes[bytes.length - 1] = 67;
    writeFileSync(path, bytes, { mode: 0o600 });
    const shelf = new CloudIntake(data, home, "darwin");
    const id = shelf.list().items[0].id;
    for (const offset of [-1, 1, bulkSize * 3])
      await expect(shelf.preview(id, offset, () => true)).rejects.toThrow("format");
    const first = await shelf.preview(id, 0, () => true),
      second = await shelf.preview(id, bulkSize, () => true),
      third = await shelf.preview(id, 2 * bulkSize, () => true);
    expect(first.checksum).toBeUndefined();
    expect(second.checksum).toBeUndefined();
    expect(third.checksum).toBe(digest(bytes));
    expect(Buffer.concat([first.bytes, second.bytes, third.bytes]).equals(bytes)).toBe(true);
    let n = 0;
    await expect(shelf.preview(id, 2 * bulkSize, () => ++n <= 2)).rejects.toThrow("stale");
    writeFileSync(path, "new");
    await expect(shelf.preview(id, 0, () => true)).rejects.toThrow("intakeChanged");
  }));
test("the macOS download adapter never issues a request for a local non-iCloud file or a stale file identity", () =>
  fixture(async ({ cloud }) => {
    if (process.platform !== "darwin") {
      expect(new CloudIntake(cloud, cloud, "linux").enabled).toBe(false);
      return;
    }
    const path = join(cloud, '样表 ("1").xlsx');
    placeholder(path);
    const s = statSync(path, { bigint: true });
    await expect(requestLocal(path, s)).rejects.toThrow("intakeDownload");
    renameSync(path, path + ".old");
    placeholder(path);
    await expect(requestLocal(path, s)).rejects.toThrow("intakeChanged");
    expect(statSync(path).blocks).toBe(0);
  }));
