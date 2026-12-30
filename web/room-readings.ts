import { arrivals } from "./arrivals.ts";
import { pointer, type Position } from "./reader-store.ts";
import type { Changes, CountPoint } from "../src/reading.ts";
import type { Room } from "./ui.ts";

type Tracker = ReturnType<typeof arrivals>;
type Entry = {
  scope: string;
  room: Room;
  tracker: Tracker;
  loading: boolean;
  restoring: boolean;
};

// These cursors are scoped to the current controller. They reference only
// the rows in the live projection. Nothing here opens a saved session.
export function roomReadings(o: {
  scope: (room: Room) => string;
  selected: () => string;
  load: (scope: string) => Promise<Position | undefined>;
  count: (
    room: string,
    scope: string,
    point: CountPoint,
    signal: AbortSignal,
  ) => Promise<Changes | undefined>;
  changed: (id: string) => void;
}) {
  const entries = new Map<string, Entry>();
  // Up to when this page knows a session whose text is still to come. What is later is new.
  const known = new Map<string, number>();
  let counts = Promise.resolve();
  // Reuse the signed count-only request for gaps. Serialize background
  // lookups so reopening an app cannot fan out one fetch per live room.
  function count(entry: Entry, point: CountPoint, signal: AbortSignal) {
    const request = () => {
      const { room, scope } = entry;
      if (signal.aborted || entries.get(room.id) !== entry || o.scope(room) !== scope) return;
      return o.count(room.id, scope, point, signal);
    };
    if (entry.room.id === o.selected()) return Promise.resolve(request());
    const result = counts.then(request);
    counts = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  function create(room: Room, scope: string): Entry {
    const entry: Entry = {
      scope,
      room,
      loading: false,
      restoring: room.id !== o.selected(),
      tracker: arrivals({
        rows: () => entry.room.rows,
        count: (point, signal) => count(entry, point, signal),
        changed: () => {
          if (entries.get(entry.room.id) === entry) o.changed(entry.room.id);
        },
      }),
    };
    const until = known.get(room.id),
      seen = room.rows.filter((row) => until === undefined || row.at <= until);
    known.delete(room.id);
    entry.tracker.clear(seen.length ? seen : room.rows, true);
    return entry;
  }
  async function restore(entry: Entry) {
    const { id } = entry.room;
    const valid = () =>
      entry.loading &&
      entries.get(id) === entry &&
      entry.scope === o.scope(entry.room) &&
      id !== o.selected();
    entry.restoring = false;
    entry.loading = true;
    try {
      const place = await o.load(entry.scope);
      if (!valid() || !place) return;
      if ("empty" in place) {
        if (place.empty === id && place.revision === (entry.room.historyRevision ?? 0))
          await entry.tracker.fromEmpty(id, entry.room);
        return;
      }
      if (!place.seen) return;
      const seen = place.seen;
      const existing = entry.room.rows.find((row) => row.id === seen.id);
      if (
        existing &&
        (existing.at !== seen.at ||
          existing.role !== seen.role ||
          (await pointer(id, existing)).stamp !== seen.stamp)
      )
        return;
      if (!valid() || !entry.room.rows.length) return;
      // A checkpoint outside the 60-row tail must be verified by the
      // host. An inclusive marker cannot survive a change of row IDs.
      if (place.inclusive && seen.room !== id && !existing) return;
      entry.tracker.restore(seen, undefined, seen.id, !!place.inclusive);
    } catch {
      // Local history is optional. Live changes still work without it.
    } finally {
      if (valid()) {
        entry.loading = false;
        o.changed(id);
      }
    }
  }
  function remove(id: string) {
    entries.get(id)?.tracker.clear();
    entries.delete(id);
  }
  function reset() {
    for (const id of entries.keys()) remove(id);
    known.clear();
    counts = Promise.resolve();
  }
  function sync(rooms: Room[], visible: boolean) {
    const keep = new Set<string>(),
      selected = o.selected();
    for (const id of known.keys()) if (!rooms.some((room) => room.id === id)) known.delete(id);
    for (const room of rooms) {
      if (room.rest !== undefined && !known.has(room.id)) known.set(room.id, room.rest);
      const scope = o.scope(room);
      if (!scope) continue;
      keep.add(room.id);
      let entry = entries.get(room.id);
      if (entry && (entry.scope !== scope || entry.room.historyRevision !== room.historyRevision)) {
        remove(room.id);
        entry = undefined;
      }
      if (!entry) {
        entry = create(room, scope);
        entries.set(room.id, entry);
      }
      entry.room = room;
      if (selected === room.id) {
        entry.loading = entry.restoring = false;
      } else if (visible) {
        entry.tracker.observe(room.id, false, room);
        if (entry.restoring) void restore(entry);
      }
    }
    for (const id of entries.keys()) if (!keep.has(id)) remove(id);
    return entries.get(selected)?.tracker;
  }
  function badges() {
    const values = new Map<string, number>();
    for (const [id, entry] of entries) {
      const mark = entry.tracker.mark();
      if (mark && entry.scope === o.scope(entry.room)) values.set(id, mark.count);
    }
    return values;
  }
  function first(id: string) {
    const entry = entries.get(id);
    if (!entry || o.scope(entry.room) !== entry.scope) return;
    return entry.tracker.mark()?.first;
  }
  return { sync, badges, first, reset };
}
