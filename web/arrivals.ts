import { conversation, type Changes, type CountPoint, type Point } from "../src/reading.ts";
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
  count: (point: CountPoint, signal: AbortSignal) => Promise<Changes | undefined>;
}) {
  let tail: string | undefined, previous: Row | undefined, marker: Marker | undefined, base: Base | undefined;
  let request: AbortController | undefined;
  let fromFirst = false,
    empty = false;
  function cancel() {
    request?.abort();
    request = undefined;
  }
  function align(rows: Row[]) {
    tail = rows.at(-1)?.id;
    previous = rows.findLast(conversation) ?? rows.at(-1);
  }
  function clear(rows: Row[] = [], watchEmpty = false) {
    cancel();
    fromFirst = false;
    empty = watchEmpty && !rows.length;
    align(rows);
    marker = undefined;
    base = undefined;
  }
  // If a room was empty when we left, the first reply itself is the
  // checkpoint. It must count once, including after the page is reopened.
  function setCount(point: Point, unread?: Marker) {
    marker = fromFirst ? { first: point.id, count: (unread?.count ?? 0) + 1 } : unread;
    base = marker ? point : undefined;
  }
  function restore(
    point: Point | undefined,
    unread: Marker | undefined,
    through?: string,
    inclusive = false,
  ) {
    clear(o.rows(), true);
    if (!point) return;
    fromFirst = inclusive;
    const gap = through && through !== tail && !o.rows().some((r) => r.id === through);
    if (unread || !gap) setCount(point, unread);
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
  async function summarize(origin: Base | { start: number }, originRoom = "") {
    const c = (request = new AbortController());
    if (!("start" in origin)) base = origin;
    try {
      const checkpoint = "start" in origin ? origin : await resolveBase(origin);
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
        return await summarize(checkpoint, originRoom);
      }
      if ("start" in checkpoint) {
        if (result.initial && result.unread && result.initial.id === result.unread.first) {
          base = result.initial;
          fromFirst = true;
          marker = result.unread;
        }
      } else setCount(checkpoint, result.unread);
      if (i >= 0) {
        align(rows);
        if ("start" in checkpoint && !result.initial) {
          const first = rows.slice(i + 1).find(conversation);
          if (first) {
            fromFirst = true;
            append({ room: originRoom, row: first }, rows, i);
          }
        } else append("start" in checkpoint ? result.initial! : checkpoint, rows, i);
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
  function observe(
    room: string,
    following: boolean,
    window?: { earlier?: boolean; clipped?: boolean; historyRevision?: number },
  ) {
    const rows = o.rows(),
      end = rows.at(-1);
    if (!end) {
      if (tail || base) clear([], true);
      return;
    }
    if (request || end.id === tail) return;
    if (empty) {
      empty = false;
      align(rows);
      if (!following && !window?.clipped) {
        if (window?.earlier) return summarize({ start: window.historyRevision ?? 0 }, room);
        const first = rows.find(conversation);
        if (first) {
          fromFirst = true;
          append({ room, row: first }, rows, -1);
        }
      }
      return;
    }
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
  function fromEmpty(
    room: string,
    window: { earlier?: boolean; clipped?: boolean; historyRevision?: number },
  ) {
    clear([], true);
    return observe(room, false, window);
  }
  return {
    clear,
    restore,
    observe,
    fromEmpty,
    mark: () => marker,
    base: () => base,
    inclusive: () => fromFirst,
  };
}
