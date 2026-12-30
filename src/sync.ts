import type { Session } from "./session.ts";
// `rest`: the text of this session comes later. It is not empty: the time is that of its last row.
export type View = ReturnType<Session["snapshot"]> & { rest?: number };
type Mark = { id: string; last: string; prefix?: string; queueRev?: number };
type Patch = View & { base?: string; appendTo?: string; reuseQueue?: number };

// A consistency check for the encrypted projection, never an authorization token.
// Both sides count UTF-16 code units, including partial surrogate pairs.
export function streamMark(s: string) {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    a = Math.imul(a ^ n, 16777619);
    b = Math.imul(b, 33) ^ n;
  }
  return s.length + "." + (a >>> 0).toString(16) + "." + (b >>> 0).toString(16);
}

// The client keeps only the last 60 projected messages. Cursor mismatch falls back to a
// fresh phone projection, never to the raw host snapshot. No text is placed in the cursor.
export function marks(rooms: View[], incremental = false): Mark[] {
  return rooms.flatMap((r) =>
    r.rows.length
      ? [
          {
            id: r.id,
            last: r.rows.at(-1)!.id,
            ...(incremental && r.queue ? { queueRev: r.queue.revision } : {}),
            ...(incremental && r.stream ? { prefix: streamMark(r.stream) } : {}),
          },
        ]
      : [],
  );
}
export function validMarks(data: unknown): data is Mark[] {
  return (
    Array.isArray(data) &&
    data.length <= 12 &&
    data.every(
      (m) =>
        m &&
        typeof m === "object" &&
        Object.keys(m).every((k) => ["id", "last", "queueRev", "prefix"].includes(k)) &&
        (!("queueRev" in m) || (Number.isSafeInteger(m.queueRev) && m.queueRev >= 0)) &&
        (!("prefix" in m) ||
          (typeof m.prefix === "string" && /^\d{1,5}\.[0-9a-f]{1,8}\.[0-9a-f]{1,8}$/.test(m.prefix))) &&
        typeof m.id === "string" &&
        typeof m.last === "string" &&
        /^[a-f0-9-]{36}$/.test(m.id) &&
        /^[a-f0-9-]{36}$/.test(m.last),
    )
  );
}
export function updates(rooms: View[], known: Mark[]): Patch[] {
  return rooms.map((r) => {
    const mark = known.find((c) => c.id === r.id),
      base = mark?.last;
    const anchor = base ? r.rows.findIndex((x) => x.id === base) : -1;
    if (anchor < 0) return r;
    const prefix = mark?.prefix,
      n = prefix ? parseInt(prefix, 10) : 0;
    const patch: Patch = { ...r, base, rows: r.rows.slice(anchor + 1) };
    if (r.queue && mark?.queueRev === r.queue.revision) {
      patch.reuseQueue = r.queue.revision;
      delete patch.queue;
      if (patch.pending?.status === "queued") patch.pending = null;
    }
    if (prefix && n > 0 && n <= r.stream.length && streamMark(r.stream.slice(0, n)) === prefix)
      return { ...patch, appendTo: prefix, stream: r.stream.slice(n) };
    return patch;
  });
}
// A page that opens waits for the session it shows, not for the text of all of them. It asks again at
// once until none is left. Every answer brings at least one of them, `first` before the others.
export function portion(rooms: Patch[], first: string, limit = 64 * 1024): Patch[] {
  const whole = new Set<string>(),
    missing = rooms.filter((r) => !r.base && r.rows.length);
  for (const r of missing.sort((a, b) => Number(b.id === first) - Number(a.id === first))) {
    const size = JSON.stringify([r.rows, r.stream]).length;
    if (whole.size && size > limit) continue;
    whole.add(r.id);
    limit -= size;
  }
  return rooms.map((r) =>
    missing.includes(r) && !whole.has(r.id) ? { ...r, rows: [], stream: "", rest: r.rows.at(-1)!.at } : r,
  );
}
// What the page shows. After a lost connection the old text stays until the new one is there.
export function fill(rooms: View[], before: View[]): View[] {
  return rooms.map((r) => {
    const old = r.rest === undefined ? undefined : before.find((b) => b.id === r.id);
    if (!old?.rows.length || old.historyRevision !== r.historyRevision) return r;
    const { rest: _, ...now } = r;
    return { ...now, rows: old.rows, stream: r.working ? old.stream : "" };
  });
}
export function merge(previous: View[], patches: Patch[]): View[] {
  return patches.map(({ base, appendTo, reuseQueue, ...r }) => {
    if (!base) return r;
    const prior = previous.find((v) => v.id === r.id);
    if (!prior || prior.rows.at(-1)?.id !== base) throw new Error("resync");
    if (reuseQueue !== undefined) {
      if (!prior.queue || prior.queue.revision !== reuseQueue) throw Error("resync");
      r.queue = prior.queue;
      if (!r.pending && !prior.queue.paused) r.pending = prior.queue.items[0] ?? null;
    }
    if (appendTo && streamMark(prior.stream) !== appendTo) throw Error("resync");
    return {
      ...r,
      stream: appendTo ? prior.stream + r.stream : r.stream,
      rows: [...prior.rows, ...r.rows].slice(-60),
    };
  });
}

import type { Archive, MacRecord } from "./commands.ts";

type Directory = { archive: Archive[]; desktop?: MacRecord[]; library?: import("./shared.ts").LibraryView };
export type CatalogPage = Partial<Directory> & { catalogId?: string };
export const validCatalogId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{32}$/.test(v);

// This version applies to the public projection only. A cursor is never an
// authorization grant. Opening an entry still goes through the live Desk checks.
export function catalogPatch(directory: Directory, known?: string): CatalogPage {
  const catalogId = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(directory))
    .digest("hex")
    .slice(0, 32);
  return known === catalogId ? { catalogId } : { catalogId, ...directory };
}
export function mergeCatalog(previous: CatalogPage | undefined, packet: CatalogPage): CatalogPage {
  const { catalogId, archive, desktop, library } = packet;
  // A host predating the extension always returns a full directory.
  if (catalogId === undefined) return { archive, desktop };
  if (!validCatalogId(catalogId)) throw Error("resync");
  if (Array.isArray(archive)) return { catalogId, archive, desktop, ...(library ? { library } : {}) };
  if (
    !previous ||
    previous.catalogId !== catalogId ||
    !Array.isArray(previous.archive) ||
    desktop !== undefined
  )
    throw Error("resync");
  return previous;
}
