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
import { join, isAbsolute, basename, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { type Session, requireThat, Fault } from "./session.ts";
import { bulkSize, deliveryLimit, type Delivery } from "./transfer.ts";
import type { SavedTask } from "./library.ts";
import type { JournalSource } from "./records.ts";
import { HOST, type HostOS } from "./platform.ts";
import { givesPath, outputFormats, privatePath, readings } from "./links.ts";
type Source = Pick<Session, "id" | "lab" | "info" | "access" | "live" | "ended">;

// `given` is the same folder as OMP spells it, for the absolute paths in its replies.
const homeDir = new WeakMap<Source, { root: string; given: string; dev: number; ino: number }>();
// A native project's path is learned from the verified Collab host only.
// Never put it on a snapshot, or accept a path supplied by the browser.
export function bindProject(room: Source, cwd: string | undefined) {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || room.lab || room.access !== "control") return;
  try {
    // macOS Collab can report /tmp while the canonical path is /private/tmp.
    // Resolve the trusted project once. Never resolve an outbox or a file through a link.
    const root = realpathSync(cwd),
      st = lstatSync(root);
    if (st.isDirectory()) homeDir.set(room, { root, given: resolve(cwd), dev: st.dev, ino: st.ino });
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
function folderOf(room: Source, work: string) {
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
  return { base, given: workspace ? base : native!.given, workspace };
}
function catalog(room: Source, work: string, os: HostOS) {
  const { base, workspace } = folderOf(room, work);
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
            !outputFormats.test(name) ||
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
const fold = (path: string) => path.normalize("NFC").toLowerCase();
// A file one reply names. The name decides first: outside the session's folder, hidden or
// called like a key is refused before the disk is looked at.
function namedFile(room: Source, work: string, path: string, os: HostOS, home: string): LocalFile {
  const { base, given } = folderOf(room, work);
  const forms = readings(path);
  requireThat(forms.length, 415, "linkType");
  // A session above the home folder would open everything on this computer.
  requireThat(base === home || !(home + "/").startsWith(base.replace(/\/?$/, "/")), 403, "linkOutside");
  const inside = forms.flatMap((form) => {
    const target = resolve(base, form.startsWith("~/") ? join(home, form.slice(2)) : form);
    const top = [base, given].find((dir) => target.startsWith(dir + "/"));
    return top ? [target.slice(top.length + 1)] : [];
  });
  requireThat(inside.length, 403, "linkOutside");
  const closed = (rel: string) => privatePath(rel) || (base === home && /^library(?:\/|$)/i.test(rel));
  requireThat(!inside.some(closed), 403, "linkPrivate");
  for (const rel of new Set(inside)) {
    let real: string, st: Stats;
    try {
      real = realpathSync(join(base, rel));
      st = lstatSync(real);
    } catch {
      continue;
    }
    // Same path, letter case aside: no link on the way, not even to a file inside. The folder
    // itself has to be exactly this one: "alpha" can be another folder than "Alpha".
    requireThat(real.startsWith(base + "/") && fold(real) === fold(join(base, rel)), 403, "linkOutside");
    const place = real.slice(base.length + 1);
    requireThat(!closed(place), 403, "linkPrivate");
    requireThat(!st.isFile() || st.size <= deliveryLimit, 413, "linkSize");
    if (!ordinary(st)) continue;
    // An iCloud placeholder. Reading it here would hold up every session until it has arrived.
    requireThat(os !== "darwin" || st.blocks > 0, 409, "linkCloud");
    const name = basename(real);
    return {
      name,
      dir: dirname(real),
      path: real,
      key: deliveryKey(room.id, name, st, os),
      size: st.size,
      modified: Math.floor(st.mtimeMs),
      folder: place.slice(0, Math.max(0, place.length - name.length - 1)),
    };
  }
  requireThat(inside.length === forms.length, 403, "linkOutside");
  throw new Fault(404, "linkGone");
}
const visible = ({ path, dir, ...item }: LocalFile): Delivery => item;
export class Deliveries {
  private indices = new WeakMap<Source, LocalFile[]>();
  private opened = new WeakMap<Source, Map<string, LocalFile>>();
  private past = new Map<string, { source: Source; expires: number }>();
  observe(room: Session) {
    const entries = catalog(room, this.work, this.os);
    return entries.map((x) => ({ key: x.key, folder: x.folder, modified: x.modified, name: x.name }));
  }
  recover(task: SavedTask, item: JournalSource) {
    if (!task.outputs.length) return [];
    // Another device may be reading from it.
    const source = this.past.get(task.id)?.source ?? this.source(task, item);
    const entries = catalog(source, this.work, this.os).filter((f) => task.outputs.includes(f.key));
    this.indices.set(source, entries);
    this.remember(task.id, source);
    return entries.map(visible);
  }
  private remember(id: string, source: Source) {
    this.past.delete(id);
    if (this.past.size > 12) this.past.delete(this.past.keys().next().value!);
    this.past.set(id, { source, expires: Date.now() + 300000 });
  }
  private source(task: SavedTask, item: JournalSource) {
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
    return source;
  }
  // The phone repeats a path from a reply. Any other path is answered like a missing file.
  named(room: Session, row: string, path: string) {
    folderOf(room, this.work);
    requireThat(room.gives(row, path), 404, "linkGone");
    return this.open(room, path);
  }
  // The same for the saved reply of a task whose session may be closed.
  namedPast(task: SavedTask, item: JournalSource, answer: string, path: string) {
    requireThat(givesPath(answer, path), 404, "linkGone");
    const source = this.past.get(task.id)?.source ?? this.source(task, item);
    const file = this.open(source, path);
    this.remember(task.id, source);
    return file;
  }
  opens(id: string, key: string) {
    const view = this.past.get(id);
    return !!view && !!this.opened.get(view.source)?.has(key);
  }
  private open(room: Source, path: string) {
    const file = namedFile(room, this.work, path, this.os, this.home);
    const files = this.opened.get(room) ?? new Map<string, LocalFile>();
    this.opened.set(room, files);
    files.delete(file.key);
    files.set(file.key, file);
    if (files.size > 64) files.delete(files.keys().next().value!);
    return visible(file);
  }
  pastFile(id: string, key: string, offset: number, valid: () => boolean) {
    const view = this.past.get(id);
    requireThat(view && Date.now() < view.expires, 410, "recordGone");
    return this.read(view.source, key, offset, () => {
      const now = this.past.get(id);
      return valid() && now?.source === view.source && now.expires > Date.now();
    });
  }
  constructor(
    private work: string,
    private os: HostOS = HOST,
    private home = homedir(),
  ) {}
  list(room: Session) {
    const entries = catalog(room, this.work, this.os);
    this.indices.set(room, entries);
    return entries.map(visible);
  }
  async read(room: Source, key: string, offset: number, valid: () => boolean) {
    requireThat(room.live && room.access === "control" && !room.lab, 403, "view");
    const f = this.indices.get(room)?.find((x) => x.key === key) ?? this.opened.get(room)?.get(key);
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
