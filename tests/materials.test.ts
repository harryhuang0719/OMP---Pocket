import { test, expect } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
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
} from "node:fs";
import { Materials } from "../src/materials.ts";
import { Projects } from "../src/projects.ts";
import { CloudIntake } from "../src/intake.ts";
import { blockSize } from "../src/transfer.ts";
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
