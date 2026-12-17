import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { join, isAbsolute, basename } from "node:path";
import { type Session, requireThat, Fault } from "./session.ts";
import { bulkSize, deliveryLimit, type Delivery } from "./transfer.ts";
import type { SavedTask } from "./library.ts";
import type { JournalSource } from "./records.ts";
import { HOST, type HostOS } from "./platform.ts";
type Source = Pick<Session, "id" | "lab" | "info" | "access" | "live" | "ended">;

const supported =
  /\.(pdf|png|jpe?g|webp|gif|heic|heif|avif|docx|xlsx|pptx|md|txt|csv|tsv|zip|json|py|tsx?|jsx?|swift|go|rs|css|sql)$/i;
const homeDir = new WeakMap<Source, { root: string; dev: number; ino: number }>();
// A native project's path is learned from the verified Collab host only.
// Never put it on a snapshot, or accept a path supplied by the browser.
export function bindProject(room: Source, cwd: string | undefined) {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || room.lab || room.access !== "control") return;
  try {
    // macOS Collab can report /tmp while the canonical path is /private/tmp.
    // Resolve the trusted project once. Never resolve an outbox or a file through a link.
    const root = realpathSync(cwd),
      st = lstatSync(root);
    if (st.isDirectory()) homeDir.set(room, { root, dev: st.dev, ino: st.ino });
  } catch {}
}
function ordinary(st: Stats) {
  return (
    st.isFile() && st.nlink === 1 && st.uid === process.getuid?.() && st.size > 0 && st.size <= deliveryLimit
  );
}
type LocalFile = Delivery & { path: string; dir: string };
// Keys are saved in the task library. On Linux they leave out st_dev,
// which a WSL disk can change across a restart.
export function deliveryKey(
  room: string,
  name: string,
  st: Pick<Stats, "dev" | "ino" | "ctimeMs" | "size" | "mtimeMs">,
  os: HostOS = HOST,
) {
  const fields =
    os === "linux"
      ? [room, name, st.ino, st.ctimeMs, st.size, st.mtimeMs]
      : [room, name, st.dev, st.ino, st.ctimeMs, st.size, st.mtimeMs];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
function catalog(room: Source, work: string, os: HostOS) {
  requireThat(room.live && !room.ended, 410, "closed");
  requireThat(!room.lab && room.access === "control", 403, "view");
  const short = room.info?.short ?? "";
  const workspace = room.info?.kind === "workspace";
  const native = homeDir.get(room);
  if (!workspace && native) {
    const meta = lstatSync(native.root);
    requireThat(meta.isDirectory() && meta.dev === native.dev && meta.ino === native.ino, 409, "noProject");
  }
  const base = workspace && /^[0-9a-f]{8}$/.test(short) ? join(work, short) : native?.root;
  requireThat(base, 409, "noProject");
  const out: LocalFile[] = [];
  for (const dir of [...(workspace ? [base] : []), join(base, "Pocket-Out")]) {
    try {
      if (realpathSync(dir) !== dir) continue;
      const folder = lstatSync(dir);
      if (!folder.isDirectory() || folder.uid !== process.getuid?.()) continue;
      const walker = opendirSync(dir);
      try {
        for (let i = 0; i < 4096; i++) {
          const f = walker.readSync();
          if (!f) break;
          const name = f.name;
          if (
            !f.isFile() ||
            !supported.test(name) ||
            /^[.\s]/.test(name) ||
            /[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/.test(name)
          )
            continue;
          const path = join(dir, name);
          try {
            const st = lstatSync(path);
            if (ordinary(st))
              out.push({
                name,
                dir,
                path,
                key: deliveryKey(room.id, name, st, os),
                // Stable across a reattachment. A hint only, never a download key.
                revision: deliveryKey("version", name, st, os),
                size: st.size,
                modified: Math.floor(st.mtimeMs),
                folder: dir === base ? "" : "Pocket-Out",
              });
          } catch {}
        }
      } finally {
        walker.closeSync();
      }
    } catch {}
  }
  return out.sort((a, b) => b.modified - a.modified).slice(0, 100);
}
export class Deliveries {
  private indices = new WeakMap<Source, LocalFile[]>();
  private past = new Map<string, { source: Source; expires: number }>();
  observe(room: Session) {
    const entries = catalog(room, this.work, this.os);
    return entries.map((x) => ({ key: x.key, folder: x.folder, modified: x.modified, name: x.name }));
  }
  recover(task: SavedTask, item: JournalSource) {
    if (!task.outputs.length) return [];
    const workspace = item.ref.startsWith("w:");
    const source: Source = {
      id: task.room as Session["id"],
      lab: false,
      live: true,
      ended: false,
      access: "control",
      info: { kind: workspace ? "workspace" : "share", short: item.ref.slice(2) },
    };
    if (!workspace) bindProject(source, item.cwd);
    const entries = catalog(source, this.work, this.os).filter((f) => task.outputs.includes(f.key));
    this.indices.set(source, entries);
    if (this.past.size > 12) this.past.delete(this.past.keys().next().value!);
    this.past.set(task.id, { source, expires: Date.now() + 300000 });
    return entries.map(({ path, dir, ...visible }) => visible);
  }
  pastFile(id: string, key: string, offset: number, valid: () => boolean) {
    const view = this.past.get(id);
    requireThat(view && Date.now() < view.expires, 410, "recordGone");
    return this.read(
      view.source,
      key,
      offset,
      () => valid() && this.past.get(id) === view && view.expires > Date.now(),
    );
  }
  constructor(
    private work: string,
    private os: HostOS = HOST,
  ) {}
  list(room: Session) {
    const entries = catalog(room, this.work, this.os);
    this.indices.set(room, entries);
    return entries.map(({ path, dir, ...visible }) => visible);
  }
  async read(room: Source, key: string, offset: number, valid: () => boolean) {
    requireThat(room.live && room.access === "control" && !room.lab, 403, "view");
    const f = this.indices.get(room)?.find((x) => x.key === key);
    requireThat(
      f && Number.isSafeInteger(offset) && offset >= 0 && offset < f.size && offset % bulkSize === 0,
      409,
      "changed",
    );
    let fd = -1;
    try {
      requireThat(realpathSync(f.dir) === f.dir, 409, "changed");
      fd = openSync(f.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const check = () => {
        const st = fstatSync(fd);
        requireThat(
          valid() &&
            room.live &&
            ordinary(st) &&
            realpathSync(f.path) === f.path &&
            deliveryKey(room.id, basename(f.path), st, this.os) === key &&
            deliveryKey(room.id, f.name, lstatSync(f.path), this.os) === key,
          409,
          "changed",
        );
      };
      check();
      const bytes = new Uint8Array(Math.min(bulkSize, f.size - offset));
      requireThat(readSync(fd, bytes, 0, bytes.length, offset) === bytes.length, 409, "changed");
      let checksum: string | undefined;
      if (offset + bytes.length === f.size) {
        const hash = createHash("sha256"),
          scratch = Buffer.allocUnsafe(bulkSize);
        for (let p = 0; p < f.size; p += bulkSize) {
          const len = Math.min(bulkSize, f.size - p);
          requireThat(readSync(fd, scratch, 0, len, p) === len, 409, "changed");
          hash.update(scratch.subarray(0, len));
          if (p && p % (4 * bulkSize) === 0) {
            await Bun.sleep(0);
            check();
          }
        }
        checksum = hash.digest("hex");
      }
      check();
      return { key, offset, bytes, checksum };
    } catch {
      throw new Fault(409, "changed");
    } finally {
      if (fd >= 0) closeSync(fd);
    }
  }
}
