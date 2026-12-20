import { createHash } from "node:crypto";
import { conversation, pointText, type Point, type Changes, type WindowPage } from "./reading.ts";
import type { Role } from "./session.ts";
export type Row = { id: string; at: number; role: Role; text: string; receipt?: string };
export type Earlier = { rows: Row[]; more: boolean; clipped: boolean };
export const liveRows = 60;

// Keep the encrypted live projection small. Only rows that this exact
// session was permitted to show can be paged; no host path or offset input.
export class Transcript {
  private rows: Row[] = [];
  private bytes = 0;
  private clipped = false;
  private index = new Map<string, number>();
  private start = 0;
  private revision = 0;
  get generation() {
    return this.revision;
  }
  static readonly maxRows = 4096;
  static readonly maxBytes = 6 * 1024 * 1024;
  private cost(r: Row) {
    return Buffer.byteLength(r.text, "utf8") + 128;
  }
  push(r: Row) {
    this.index.set(r.id, this.start + this.rows.length);
    this.rows.push(r);
    this.bytes += this.cost(r);
    while (
      this.rows.length > liveRows &&
      (this.rows.length > Transcript.maxRows || this.bytes > Transcript.maxBytes)
    ) {
      const old = this.rows.shift()!;
      this.index.delete(old.id);
      this.start++;
      this.bytes -= this.cost(old);
      this.clipped = true;
    }
  }
  clearTail() {
    this.revision++;
    const tail = this.rows.splice(Math.max(0, this.rows.length - liveRows));
    for (const r of tail) {
      this.index.delete(r.id);
      this.bytes -= this.cost(r);
    }
  }
  clear() {
    this.revision++;
    this.rows = [];
    this.bytes = 0;
    this.index.clear();
    this.start = 0;
    this.clipped = false;
  }
  get last() {
    return this.rows.at(-1);
  }
  get more() {
    return this.rows.length > liveRows;
  }
  get truncated() {
    return this.clipped;
  }
  tail() {
    return this.rows.slice(-liveRows).map((x) => ({ ...x }));
  }
  private resolve(point: Point, room: string) {
    const known = this.index.get(point.id);
    const same = (r: Row) =>
      r.role === point.role && createHash("sha256").update(pointText(r)).digest("hex") === point.stamp;
    if (known !== undefined) {
      const i = known - this.start;
      return same(this.rows[i]) && this.rows[i].at === point.at ? i : -1;
    }
    // Within one room a missing id means the original is gone. On a native
    // reattach ids may rotate. Never guess between identical messages.
    if (point.room === room || this.clipped || !["phone", "mac", "assistant"].includes(point.role)) return -1;
    let found = -1;
    for (let i = 0; i < this.rows.length; i++) {
      if (!same(this.rows[i])) continue;
      if (found !== -1) return -1;
      found = i;
    }
    return found;
  }
  private changesAfter(previous: number, fromStart = false): Changes {
    const changes: Changes = { through: this.rows.at(-1)!.id };
    if (previous >= 0 || fromStart) {
      for (let i = previous + 1; i < this.rows.length; i++) {
        const row = this.rows[i];
        if (!conversation(row)) continue;
        if (!changes.unread) changes.unread = { first: row.id, count: 0 };
        changes.unread.count++;
      }
    }
    return changes;
  }
  changes(room: string, point: import("./reading.ts").CountPoint): Changes | undefined {
    if ("start" in point) {
      if (this.clipped || point.start !== this.revision || !this.rows.length) return;
      const changes = this.changesAfter(-1, true);
      const first = this.rows.find(conversation);
      if (first)
        changes.initial = {
          room,
          id: first.id,
          at: first.at,
          role: first.role,
          stamp: createHash("sha256").update(pointText(first)).digest("hex"),
        };
      return changes;
    }
    const prior = this.resolve(point, room);
    return prior < 0 ? undefined : this.changesAfter(prior);
  }
  locate(
    room: string,
    point: Point | { after: string },
    seen?: Point,
    keepPosition = false,
  ): WindowPage | undefined {
    const ordinal = "after" in point ? this.index.get(point.after) : undefined;
    let start =
      "after" in point ? (ordinal === undefined ? -1 : ordinal - this.start + 1) : this.resolve(point, room);
    if (start < 0 || start >= this.rows.length) return;
    const previous = seen ? this.resolve(seen, room) : -1;
    const changes = this.changesAfter(previous);
    // While following the tail a single turn can leave hundreds of tool
    // receipts before the first unread answer. Start with that answer.
    if (!keepPosition && previous === start && changes.unread) {
      const first = this.index.get(changes.unread.first);
      if (first !== undefined) start = first - this.start;
    }
    let end = start,
      bytes = 0;
    while (end < this.rows.length && end - start < 40) {
      const cost = this.cost(this.rows[end]);
      if (end > start && bytes + cost > 96 * 1024) break;
      bytes += cost;
      end++;
    }
    return {
      ...changes,
      rows: this.rows.slice(start, end).map((r) => ({ ...r })),
      anchor: this.rows[start].id,
      more: start > 0,
      clipped: this.clipped,
      newer: end < this.rows.length,
    };
  }
  before(cursor: string): Earlier | undefined {
    const position = this.index.get(cursor);
    if (position === undefined) return;
    const end = position - this.start;
    let from = end,
      bytes = 0;
    while (from > 0 && end - from < 40) {
      const cost = this.cost(this.rows[from - 1]);
      if (from < end && bytes + cost > 96 * 1024) break;
      from--;
      bytes += cost;
    }
    return { rows: this.rows.slice(from, end).map((x) => ({ ...x })), more: from > 0, clipped: this.clipped };
  }
}
