import { box, unbox } from "../src/channel.ts";
import { pointText, validPoint, type Point } from "../src/reading.ts";
import type { Row } from "../src/transcript.ts";
import { storage } from "./storage.ts";
import { localKey } from "./vault.ts";

export type Bookmark = {
  id: string;
  scope: string;
  ref: string;
  mark: Point;
  sample: string;
  note: string;
  saved: number;
};
export type Place = {
  point: Point;
  seen?: Point;
  inclusive?: true;
  following: boolean;
  portion: number;
  offset: number;
  time: number;
};
export type Position = Place | { empty: string; revision: number; time: number };
const places = "reading-position-v1:",
  stars = "reading-bookmark-v1:";
const range = (prefix: string) => IDBKeyRange.bound(prefix, prefix + "\uffff");
const week = 7 * 86400000;
const scopePattern = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const strings = new TextEncoder();
export async function pointer(room: string, r: Row): Promise<Point> {
  const bytes = await crypto.subtle.digest("SHA-256", strings.encode(pointText(r)));
  return {
    room,
    id: r.id,
    at: r.at,
    role: r.role,
    stamp: Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join(""),
  };
}
export function validPlace(a: Place) {
  return (
    a &&
    validPoint(a.point) &&
    (!a.seen || validPoint(a.seen)) &&
    (a.inclusive === undefined ||
      (a.inclusive === true && !!a.seen && ["assistant", "mac", "phone"].includes(a.seen.role))) &&
    typeof a.following === "boolean" &&
    Number.isFinite(a.portion) &&
    a.portion >= 0 &&
    a.portion <= 1 &&
    Number.isFinite(a.offset) &&
    a.offset >= 0 &&
    a.offset < 10000 &&
    Number.isSafeInteger(a.time) &&
    a.time > Date.now() - week &&
    a.time < Date.now() + 60000
  );
}
export function validPosition(a: Position) {
  if (!a || typeof a !== "object") return false;
  if (!("empty" in a)) return validPlace(a);
  return (
    Object.keys(a).length === 3 &&
    typeof a.empty === "string" &&
    uuid.test(a.empty) &&
    Number.isSafeInteger(a.revision) &&
    a.revision >= 0 &&
    Number.isSafeInteger(a.time) &&
    a.time > Date.now() - week &&
    a.time < Date.now() + 60000
  );
}
function validMark(b: Bookmark) {
  return (
    b &&
    typeof b.id === "string" &&
    uuid.test(b.id) &&
    scopePattern.test(b.scope) &&
    validPoint(b.mark) &&
    ["phone", "assistant", "mac"].includes(b.mark.role) &&
    typeof b.ref === "string" &&
    /^(?:[wm]:[0-9a-f]{8}(?:-[0-9a-f]{4})?)?$/.test(b.ref) &&
    typeof b.note === "string" &&
    b.note.length <= 160 &&
    typeof b.sample === "string" &&
    b.sample.length <= 300 &&
    Number.isSafeInteger(b.saved)
  );
}

// Explicit bookmarks survive app restarts. Automatic positions hold no text,
// expire independently and may be disabled without deleting deliberate saves.
export function readingStore() {
  let key: Promise<CryptoKey> | undefined;
  const secret = () =>
    (key ??= localKey("reader-key-v1").catch((e) => {
      key = undefined;
      throw e;
    }));
  async function seal(slot: string, owner: string, value: Position | Bookmark) {
    return box(await secret(), { slot, owner, value });
  }
  async function read(slot: string, owner: string, body: unknown) {
    if (typeof body !== "string" || body.length > 16000) return;
    const record = await unbox(await secret(), body);
    if (record?.slot === slot && record?.owner === owner) return record.value;
  }
  return {
    async bookmarks(owner: string) {
      const saved = await storage<{ id: string; body: string }[]>("readonly", (s) => s.getAll(range(stars)));
      const list: Bookmark[] = [];
      for (const rec of saved) {
        if (!rec || !uuid.test(rec.id)) continue;
        const b = await read(stars + rec.id, owner, rec.body).catch(() => undefined);
        if (validMark(b) && b.id === rec.id) list.push(b);
      }
      return list.sort((a, b) => b.saved - a.saved);
    },
    async save(owner: string, b: Bookmark, current: () => boolean) {
      if (!validMark(b)) throw Error("invalidBookmark");
      const slot = stars + b.id,
        body = await seal(slot, owner, b);
      if (!current()) return;
      await storage("readwrite", (s) => (current() ? s.put({ id: b.id, body }, slot) : s.get(slot)));
    },
    async remove(id: string) {
      if (uuid.test(id)) await storage("readwrite", (s) => s.delete(stars + id));
    },
    async removeBatch(ids: Set<string>, valid: () => boolean) {
      await storage("readwrite", (s) => {
        const q = s.openCursor(range(stars));
        q.onsuccess = () => {
          const c = q.result;
          if (!c) return;
          if (!valid()) {
            s.transaction.abort();
            return;
          }
          if (ids.has(c.value.id) && c.key === stars + c.value.id) c.delete();
          c.continue();
        };
        return q;
      });
    },
    async load(owner: string, id: string) {
      if (!scopePattern.test(id)) return;
      const slot = places + id;
      const rec = await storage<{ until: number; body: string } | undefined>("readonly", (s) => s.get(slot));
      if (!rec || rec.until <= Date.now()) return;
      const p = await read(slot, owner, rec.body);
      return validPosition(p) && p.time + week === rec.until ? (p as Position) : undefined;
    },
    async write(owner: string, id: string, place: Position, current: () => boolean) {
      if (!scopePattern.test(id) || !validPosition(place)) return;
      const slot = places + id,
        body = await seal(slot, owner, place);
      if (!current()) return;
      await storage("readwrite", (s) =>
        current() ? s.put({ until: place.time + week, body }, slot) : s.get(slot),
      );
    },
    async forget(id?: string) {
      await storage("readwrite", (s) => s.delete(id ? places + id : range(places)));
    },
    async sweep() {
      await storage("readwrite", (s) => {
        const q = s.openCursor(range(places));
        q.onsuccess = () => {
          const c = q.result;
          if (!c) return;
          if (!Number.isSafeInteger(c.value?.until) || c.value.until <= Date.now()) c.delete();
          c.continue();
        };
        return q;
      });
    },
  };
}
