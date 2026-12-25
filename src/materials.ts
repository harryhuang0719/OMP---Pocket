import { Database } from "bun:sqlite";
import type { MaterialTotals } from "./project-hub.ts";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { privateFolder } from "./workspace.ts";
import { type Project, type Projects } from "./projects.ts";
import { batchLimit, singleLimit, countLimit, blockSize, bulkSize } from "./transfer.ts";
import { Fault, requireThat } from "./session.ts";
import { CloudIntake } from "./intake.ts";
import {
  type Material,
  type MaterialList,
  type MaterialRequest,
  type Selection,
  type SourceFile,
  validMaterialName,
  maxMaterialNote,
  materialTextLimit,
} from "./material-types.ts";

type Stored = Omit<Material, "history"> & { history: string; hash: string };
type Part = { name: string; bytes: Buffer; used: number; until: number; hash: string; key: string };
const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const hex = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const shape = (m: unknown, keys: string[]) =>
  !!m &&
  typeof m === "object" &&
  !Array.isArray(m) &&
  Object.keys(m).length === keys.length &&
  keys.every((k) => Object.hasOwn(m, k));
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const scope = (p: Project) => p.materialKey ?? p.id;
const allowedCount = (ids: unknown): ids is string[] =>
  Array.isArray(ids) &&
  ids.length > 0 &&
  ids.length <= countLimit &&
  ids.every(uuid) &&
  ids.length === new Set(ids).size;
const maxItems = 500;
const MiB = 1024 * 1024;
const schema = `
 CREATE TABLE IF NOT EXISTS revisions (scope TEXT PRIMARY KEY, seq INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS items (
   id TEXT PRIMARY KEY, scope TEXT NOT NULL, series TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
   hash TEXT NOT NULL, size INTEGER NOT NULL, added INTEGER NOT NULL, used INTEGER NOT NULL, history TEXT NOT NULL, payload BLOB NOT NULL,
   UNIQUE(scope,hash), UNIQUE(scope,series,version));
 CREATE TABLE IF NOT EXISTS cloud (token TEXT PRIMARY KEY, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS changes (tx TEXT PRIMARY KEY, scope TEXT NOT NULL, signature TEXT NOT NULL, receipt TEXT NOT NULL);`;
function version(db: Database, key: string) {
  return (db.query("SELECT seq FROM revisions WHERE scope=?").get(key) as { seq: number } | null)?.seq ?? 0;
}
function rows(db: Database, key: string) {
  return db
    .query(
      "SELECT id,series,name,version,hash,size,added,used,history FROM items WHERE scope=? ORDER BY added DESC,rowid DESC",
    )
    .all(key) as Stored[];
}
function present({ hash: _, history, ...item }: Stored): Material {
  return { ...item, history: JSON.parse(history) };
}
function snapshot(db: Database, key: string, cloud: boolean): MaterialList {
  return {
    revision: version(db, key),
    items: rows(db, key).map((row) => {
      const x = present(row);
      return { ...x, history: x.history.slice(0, 4), historyCount: x.history.length };
    }),
    cloud,
  };
}
function transaction(
  db: Database,
  key: string,
  device: string,
  request: Extract<MaterialRequest, { kind: "save" | "remove" }>,
  change: () => object,
) {
  const { tx, revision } = request;
  requireThat(uuid(tx) && Number.isSafeInteger(revision) && revision >= 0, 400, "format");
  const signature = hash(JSON.stringify([device, { ...request, epoch: 0 }]));
  return db
    .transaction(() => {
      const prev = db.query("SELECT signature,receipt FROM changes WHERE scope=? AND tx=?").get(key, tx) as {
        signature: string;
        receipt: string;
      } | null;
      if (prev) {
        requireThat(prev.signature === signature, 409, "conflict");
        return JSON.parse(prev.receipt);
      }
      requireThat(revision === version(db, key), 409, "materialsChanged");
      const result = change();
      db.run("INSERT INTO revisions(scope,seq) VALUES (?,1) ON CONFLICT(scope) DO UPDATE SET seq=seq+1", [
        key,
      ]);
      db.run("INSERT INTO changes VALUES (?,?,?,?)", [tx, key, signature, JSON.stringify(result)]);
      db.run("DELETE FROM changes WHERE rowid<=(SELECT max(rowid)-1024 FROM changes)");
      return result;
    })
    .immediate();
}
function safeNote(s: string) {
  return (
    typeof s === "string" &&
    s.length <= maxMaterialNote &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)
  );
}
function source(f: SourceFile) {
  return (
    shape(f, ["id", "via", "as"]) &&
    ["auto", "version", "separate"].includes(f.as) &&
    (f.via === "icloud" ? hex(f.id) : (f.via === "file" || f.via === "text") && uuid(f.id))
  );
}
export class Materials {
  private parts = new Map<string, Part>();
  private cloud: CloudIntake;
  private importing = false;
  constructor(
    private root: string,
    private projects: Projects,
    home: string,
    intake?: CloudIntake,
  ) {
    this.cloud = intake ?? new CloudIntake(root, home);
  }
  private checkFiles(file: string) {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const st = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (st)
        requireThat(
          st.isFile() && st.uid === process.getuid?.() && st.nlink === 1 && !(st.mode & 0o077),
          409,
          "materialStore",
        );
    }
  }
  // Summarize all available shelves in one read. Never initialize a store
  // or inspect filenames, notes, payloads or cloud placeholders for Home.
  totals(projects: Project[]): Map<string, MaterialTotals> {
    const result = new Map<string, MaterialTotals>();
    for (const p of projects) result.set(p.id, { items: 0, versions: 0, updated: 0 });
    const dir = join(this.root, "materials-v1"),
      file = join(dir, "shelf.sqlite");
    if (!projects.length) return result;
    const folder = lstatSync(dir, { throwIfNoEntry: false });
    if (!folder) return result;
    requireThat(
      folder.isDirectory() &&
        folder.uid === process.getuid?.() &&
        !(folder.mode & 0o077) &&
        realpathSync(dir) === dir,
      409,
      "materialStore",
    );
    if (!lstatSync(file, { throwIfNoEntry: false })) return result;
    this.checkFiles(file);
    const db = new Database(file, { readonly: true });
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;");
      const keys = projects.map(scope);
      const look = new Map(projects.map((p) => [scope(p), p.id]));
      const rows = db
        .query(
          "SELECT scope, COUNT(DISTINCT series) AS items, COUNT(*) AS versions, MAX(added) AS updated FROM items WHERE scope IN (" +
            keys.map(() => "?").join(",") +
            ") GROUP BY scope",
        )
        .all(...keys) as (MaterialTotals & { scope: string })[];
      for (const row of rows) {
        const id = look.get(row.scope);
        if (
          id &&
          [row.items, row.versions, row.updated].every((x) => Number.isSafeInteger(x) && x >= 0) &&
          row.items <= row.versions &&
          row.versions <= maxItems &&
          row.updated <= 8_640_000_000_000_000
        )
          result.set(id, { items: row.items, versions: row.versions, updated: row.updated });
      }
      return result;
    } finally {
      db.close();
    }
  }
  private withDb<T>(work: (db: Database) => T) {
    const dir = privateFolder(join(privateFolder(this.root), "materials-v1")),
      file = join(dir, "shelf.sqlite");
    if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    this.checkFiles(file);
    const db = new Database(file, { readwrite: true });
    try {
      db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;");
      db.exec(schema);
      return work(db);
    } finally {
      db.close();
    }
  }
  sweep() {
    for (const [id, p] of this.parts) if (p.until <= Date.now()) this.parts.delete(id);
  }
  clear() {
    this.parts.clear();
  }
  get busy() {
    return this.importing;
  }
  pendingCount() {
    return this.intakeSummary().count;
  }
  // Counts only. Never include filenames or trigger downloads from the board.
  intakeSummary() {
    if (!this.cloud.enabled) return { count: 0, enabled: false };
    const { items, skipped } = this.cloud.list();
    const pending = items.length
      ? this.withDb((db) => {
          const filed = new Set(
            (db.query("SELECT token FROM cloud").all() as { token: string }[]).map((x) => x.token),
          );
          return items.filter((x) => !filed.has(x.id));
        })
      : [];
    return {
      count: pending.length,
      enabled: true,
      remote: pending.filter((x) => x.needsDownload).length,
      skipped,
    };
  }
  private piece(m: Extract<MaterialRequest, { kind: "piece" }>, key: string) {
    const { id, name, size, offset, hash: checksum, data } = m;
    requireThat(
      uuid(id) &&
        validMaterialName(name) &&
        hex(checksum) &&
        typeof data === "string" &&
        data.length <= 4 * Math.ceil(blockSize / 3) &&
        Number.isSafeInteger(size) &&
        size > 0 &&
        size <= singleLimit &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset < size &&
        offset % blockSize === 0,
      400,
      "upload",
    );
    const raw = Buffer.from(data, "base64");
    requireThat(
      raw.length === Math.min(blockSize, size - offset) && raw.toString("base64") === data,
      400,
      "upload",
    );
    this.sweep();
    let part = this.parts.get(id);
    if (!part) {
      requireThat(offset === 0, 409, "upload");
      const reserved = [...this.parts.values()].reduce((n, p) => n + p.bytes.length, 0);
      requireThat(reserved + size <= batchLimit * 2 && this.parts.size < 8, 429, "uploadLimit");
      part = {
        name: name.normalize("NFC"),
        hash: checksum,
        key,
        bytes: Buffer.alloc(size),
        used: 0,
        until: 0,
      };
      this.parts.set(id, part);
    }
    requireThat(
      part.key === key &&
        part.hash === checksum &&
        part.name === name.normalize("NFC") &&
        part.bytes.length === size,
      409,
      "conflict",
    );
    if (part.used === offset) {
      raw.copy(part.bytes, offset);
      part.used += raw.length;
    } else
      requireThat(
        offset < part.used && part.bytes.subarray(offset, offset + raw.length).equals(raw),
        409,
        "conflict",
      );
    part.until = Date.now() + 600000;
    if (part.used === size && hash(part.bytes) !== checksum) {
      this.parts.delete(id);
      throw new Fault(400, "checksum");
    }
    return { offset: part.used };
  }
  private save(
    db: Database,
    key: string,
    m: Extract<MaterialRequest, { kind: "save" }>,
    cache: string,
    cloud: Map<string, { name: string; bytes: Buffer }>,
  ) {
    let total = 0,
      duplicates = 0;
    const kept: string[] = [];
    const now = Date.now();
    for (const f of m.entries) {
      const part = this.parts.get(f.id);
      if (f.via !== "icloud")
        requireThat(
          part && part.key === cache && part.used === part.bytes.length && part.until > Date.now(),
          409,
          "upload",
        );
      const item = f.via === "icloud" ? cloud.get(f.id) : part;
      requireThat(item, 409, "upload");
      const { name, bytes } = item;
      total += bytes.length;
      requireThat(
        validMaterialName(name) && bytes.length > 0 && bytes.length <= singleLimit && total <= batchLimit,
        400,
        "uploadLimit",
      );
      if (f.via === "text") {
        requireThat(/\.txt$/i.test(name) && bytes.length <= materialTextLimit, 400, "format");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        requireThat(!!text.trim() && !text.includes("\0"), 400, "format");
      }
      const digest = hash(bytes),
        all = rows(db, key);
      const old = all.find((x) => x.hash === digest);
      const event = { via: f.via, at: now, note: m.note.trim(), name };
      const id = old?.id ?? randomUUID();
      if (old) {
        const log = [event, ...present(old).history];
        // Bounded history, never drop a user's earlier notes silently.
        requireThat(log.length <= 40, 409, "materialHistory");
        db.run("UPDATE items SET history=?, added=? WHERE id=? AND scope=?", [
          JSON.stringify(log),
          now,
          id,
          key,
        ]);
        duplicates++;
      } else {
        const previous = all.find((x) => x.name.toLowerCase() === name.toLowerCase());
        requireThat(!previous || f.as !== "auto", 409, "materialVersion");
        const family = f.as === "version" && previous ? previous.series : id;
        const number = 1 + Math.max(0, ...all.filter((x) => x.series === family).map((x) => x.version));
        const global = db.query("SELECT coalesce(sum(size),0) AS used FROM items").get() as { used: number };
        requireThat(
          all.length < maxItems &&
            all.reduce((n, x) => n + x.size, 0) + bytes.length <= 512 * MiB &&
            global.used + bytes.length <= 2048 * MiB,
          429,
          "materialQuota",
        );
        db.run("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
          id,
          key,
          family,
          name,
          number,
          digest,
          bytes.length,
          now,
          0,
          JSON.stringify([event]),
          bytes,
        ]);
      }
      if (f.via === "icloud") db.run("INSERT OR REPLACE INTO cloud VALUES (?,?)", [f.id, id]);
      if (!kept.includes(id)) kept.push(id);
    }
    return { kept, duplicates };
  }
  async request(m: MaterialRequest, device: string, active: () => boolean) {
    const fields = (...extra: string[]) => shape(m, ["op", "epoch", "kind", "project", ...extra]);
    requireThat(active(), 409, "stale");
    const p = this.projects.lookup(m.project),
      key = scope(p),
      cache = JSON.stringify([device, m.epoch, m.project]);
    const current = () => active() && this.projects.current(p);
    if (m.kind === "list" && fields()) return this.withDb((db) => snapshot(db, key, this.cloud.enabled));
    if (m.kind === "history" && fields("id") && uuid(m.id)) {
      return this.withDb((db) => {
        const row = db.query("SELECT history FROM items WHERE scope=? AND id=?").get(key, m.id) as {
          history: string;
        } | null;
        requireThat(row, 409, "materialsChanged");
        return { history: JSON.parse(row.history) };
      });
    }
    if (m.kind === "prepareIncoming" && fields("id") && hex(m.id)) {
      const value = await this.cloud.prepare(m.id, current);
      requireThat(current(), 409, "stale");
      return value;
    }
    if (m.kind === "readIncoming" && fields("id", "offset") && hex(m.id)) {
      const value = await this.cloud.preview(m.id, m.offset, current);
      requireThat(current(), 409, "stale");
      return value;
    }
    if (m.kind === "incoming" && fields()) {
      const { items, skipped } = this.cloud.list();
      return this.withDb((db) => {
        const known = new Set(
          (db.query("SELECT token FROM cloud").all() as { token: string }[]).map((x) => x.token),
        );
        return { items: items.map((x) => ({ ...x, filed: known.has(x.id) })), skipped };
      });
    }
    if (m.kind === "piece" && fields("id", "name", "size", "hash", "offset", "data"))
      return this.piece(m, cache);
    if (m.kind === "discard" && fields("ids") && allowedCount(m.ids)) {
      for (const id of m.ids) if (this.parts.get(id)?.key === cache) this.parts.delete(id);
      return { ok: true };
    }
    if (
      m.kind === "read" &&
      fields("id", "offset") &&
      uuid(m.id) &&
      Number.isSafeInteger(m.offset) &&
      m.offset >= 0 &&
      m.offset % bulkSize === 0
    ) {
      return this.withDb((db) => {
        const v = db
          .query("SELECT hash,size,substr(payload,?,?) AS data FROM items WHERE id=? AND scope=?")
          .get(m.offset + 1, bulkSize, m.id, key) as { hash: string; size: number; data: Uint8Array } | null;
        requireThat(
          v && m.offset < v.size && v.data.length === Math.min(v.size - m.offset, bulkSize),
          409,
          "materialsChanged",
        );
        return { key: m.id, checksum: v.hash, offset: m.offset, bytes: v.data };
      });
    }
    if (m.kind === "remove" && fields("tx", "revision", "ids") && allowedCount(m.ids)) {
      return this.withDb((db) =>
        transaction(db, key, device, m, () => {
          // Bun's change count also includes cascading intake markers.
          for (const id of m.ids) {
            requireThat(
              db.query("SELECT id FROM items WHERE id=? AND scope=?").get(id, key),
              409,
              "materialsChanged",
            );
            db.run("DELETE FROM items WHERE id=? AND scope=?", [id, key]);
          }
          return { removed: m.ids.length };
        }),
      );
    }
    if (m.kind === "save" && fields("tx", "revision", "entries", "note")) {
      requireThat(
        uuid(m.tx) &&
          safeNote(m.note) &&
          Array.isArray(m.entries) &&
          m.entries.length > 0 &&
          m.entries.length <= countLimit &&
          m.entries.every(source) &&
          new Set(m.entries.map((x) => x.id)).size === m.entries.length,
        400,
        "format",
      );
      const prior = this.withDb(
        (db) =>
          db.query("SELECT signature,receipt FROM changes WHERE scope=? AND tx=?").get(key, m.tx) as {
            signature: string;
            receipt: string;
          } | null,
      );
      if (prior) {
        requireThat(prior.signature === hash(JSON.stringify([device, { ...m, epoch: 0 }])), 409, "conflict");
        return JSON.parse(prior.receipt);
      }
      requireThat(!this.importing, 409, "busy");
      this.importing = true;
      try {
        const sources = m.entries.filter((f) => f.via === "icloud").map((f) => f.id);
        const cloud = await this.cloud.read(sources, current);
        requireThat(current(), 409, "stale");
        const result = this.withDb((db) =>
          transaction(db, key, device, m, () => this.save(db, key, m, cache, cloud)),
        );
        for (const f of m.entries) if (this.parts.get(f.id)?.key === cache) this.parts.delete(f.id);
        return result;
      } finally {
        this.importing = false;
      }
    }
    throw new Fault(400, "format");
  }
  // Projection for the existing, explicit send path. No file names, versions,
  // project paths or session ownership assertions are accepted from the client.
  select(s: Selection) {
    requireThat(
      shape(s, ["project", "revision", "ids"]) && Number.isSafeInteger(s.revision) && allowedCount(s.ids),
      400,
      "format",
    );
    const project = this.projects.lookup(s.project);
    const key = scope(project);
    const valid = () =>
      this.projects.current(project) && this.withDb((db) => version(db, key) === s.revision);
    requireThat(valid(), 409, "materialsChanged");
    let total = 0;
    const parts = this.withDb((db) =>
      s.ids.map((id) => {
        const f = db
          .query("SELECT name,size,hash,payload FROM items WHERE scope=? AND id=?")
          .get(key, id) as { name: string; size: number; hash: string; payload: Uint8Array } | null;
        requireThat(
          f &&
            validMaterialName(f.name) &&
            f.payload.length === f.size &&
            f.size > 0 &&
            f.size <= singleLimit,
          409,
          "materialsChanged",
        );
        total += f.size;
        requireThat(total <= batchLimit, 400, "uploadLimit");
        const bytes = Buffer.from(f.payload);
        requireThat(hash(bytes) === f.hash, 409, "checksum");
        return { name: f.name, hash: f.hash, bytes };
      }),
    );
    const mark = () =>
      this.withDb((db) =>
        db
          .transaction(() => {
            for (const id of s.ids)
              db.run("UPDATE items SET used=? WHERE id=? AND scope=?", [Date.now(), id, key]);
          })
          .immediate(),
      );
    return { project, parts, valid, mark };
  }
}
