import { conversation, type Changes, type Point } from "../src/reading.ts";
import type { Row } from "../src/transcript.ts";
import { pointer } from "./reader-store.ts";

type Base = Point | { room: string; row: Row };
export function resolveBase(base: Base) {
  return "row" in base ? pointer(base.room, base.row) : Promise.resolve(base);
}
type Marker = NonNullable<Changes["unread"]>;

// The last received row is a transport cursor. The last acknowledged
// message is a reading boundary. Receiving more pages must not advance it.
export function arrivals(o: {
  changed: () => void;
  rows: () => Row[];
  count: (point: Point, signal: AbortSignal) => Promise<Changes | undefined>;
}) {
  let tail: string | undefined, previous: Row | undefined, marker: Marker | undefined, base: Base | undefined;
  let request: AbortController | undefined;
  function cancel() {
    request?.abort();
    request = undefined;
  }
  function align(rows: Row[]) {
    tail = rows.at(-1)?.id;
    previous = rows.findLast(conversation) ?? rows.at(-1);
  }
  function clear(rows: Row[] = []) {
    cancel();
    align(rows);
    marker = undefined;
    base = undefined;
  }
  function restore(point: Point | undefined, unread: Marker | undefined, through?: string) {
    clear(o.rows());
    if (!point) return;
    if (unread) {
      base = point;
      marker = unread;
    }
    // A newer sync may have arrived while the page was in flight.
    if (through && through !== tail) {
      const rows = o.rows(),
        index = rows.findIndex((r) => r.id === through);
      if (index < 0) void summarize(point);
      else append(point, rows, index);
    }
  }
  function append(origin: Base, rows: Row[], index: number) {
    const added = rows.slice(index + 1).filter(conversation);
    if (!added.length) return;
    base = origin;
    marker = { first: marker?.first ?? added[0].id, count: (marker?.count ?? 0) + added.length };
  }
  async function summarize(origin: Base) {
    const c = (request = new AbortController());
    base = origin;
    try {
      const checkpoint = await resolveBase(origin);
      if (request !== c) return;
      const sentAt = o.rows().at(-1)?.id;
      const result = await o.count(checkpoint, c.signal);
      if (request !== c) return;
      if (!result) {
        if (!marker) base = undefined;
        return;
      }
      const rows = o.rows();
      const i = rows.findIndex((r) => r.id === result.through);
      // A second full batch can arrive before this response. Coalesce
      // those updates into one recount from the original point. A quiet
      // client never polls, even if the host is ahead of its last sync.
      if (i < 0 && rows.length && rows.at(-1)?.id !== sentAt) {
        align(rows);
        void summarize(checkpoint);
        return;
      }
      marker = result.unread;
      base = marker ? checkpoint : undefined;
      if (i >= 0) {
        align(rows);
        append(checkpoint, rows, i);
      } else tail = result.through;
    } catch {
      // If the checkpoint was lost or the request was interrupted,
      // keep the user's place. Do not estimate counts from a partial tail.
      if (request === c) {
        align(o.rows());
        if (!marker) base = undefined;
      }
    } finally {
      if (request === c) {
        request = undefined;
        o.changed();
      }
    }
  }
  function observe(room: string, following: boolean) {
    const rows = o.rows(),
      end = rows.at(-1);
    if (!end) {
      clear();
      return;
    }
    if (request || end.id === tail) return;
    if (!previous || !tail || (following && !base)) {
      align(rows);
      return;
    }
    const origin = base ?? { room, row: previous };
    const index = rows.findIndex((r) => r.id === tail);
    align(rows);
    if (index < 0) {
      void summarize(origin);
      return;
    }
    append(origin, rows, index);
  }
  return { clear, restore, observe, mark: () => marker, base: () => base };
}
