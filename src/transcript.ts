import { createHash } from "node:crypto";
import { conversation, pointText, type Point, type Changes, type WindowPage } from "./reading.ts";
import { givesPath } from "./links.ts";
import { compactText, projectReply, replyPartSize, type ReplyPart } from "./reply-parts.ts";
import type { Role } from "./session.ts";
export type Row = {
  id: string;
  at: number;
  role: Role;
  text: string;
  receipt?: string;
  more?: { offset: number; total: number };
};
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
  // Separate FIFO: a long answer may lose its expansion, never its visible
  // row or reading position. Neither the suffix nor its buffer lives on Row.
  private replies = new Map<string, { offset: number; bytes: Buffer }>();
  private replyBytes = 0;
  private forgetReply(id: string) {
    const reply = this.replies.get(id);
    if (!reply) return;
    this.replyBytes -= reply.bytes.length;
    this.replies.delete(id);
  }
  record(role: Role, body: string, at: number, receipt: string | undefined, expandable: boolean) {
    const id = crypto.randomUUID();
    const reply = expandable && role === "assistant" ? projectReply(body) : undefined;
    const compact = reply?.text ?? compactText(body, role === "assistant");
    // A sliced string can pin the entire host message even after FIFO eviction.
    const text = compact === body ? body : Buffer.from(compact, "utf16le").toString("utf16le");
    if (reply?.more) {
      const { offset } = reply.more;
      const bytes = Buffer.from(body.slice(offset), "utf16le");
      while (this.replyBytes + bytes.length > Transcript.maxBytes)
        this.forgetReply(this.replies.keys().next().value!);
      this.replies.set(id, { offset, bytes });
      this.replyBytes += bytes.length;
    }
    this.push({ id, role, at, text, receipt });
  }
  // Whether this reply, as far as the owner can read it, names the file.
  gives(id: string, path: string) {
    const row = this.rows[(this.index.get(id) ?? -1) - this.start];
    if (row?.role !== "assistant") return false;
    const reply = this.replies.get(id);
    const text = reply ? row.text.slice(0, reply.offset) + reply.bytes.toString("utf16le") : row.text;
    return givesPath(text, path);
  }
  has(id: string) {
    return this.index.has(id);
  }
  // One of the last replies, by its words.
  recent(test: (text: string) => boolean) {
    let left = 30;
    for (let i = this.rows.length - 1; i >= 0 && left; i--)
      if (this.rows[i].role === "assistant" && left-- && test(this.rows[i].text)) return this.rows[i].id;
  }
  hasReply(id: string) {
    return this.replies.has(id);
  }
  replyPart(id: string, offset: number): ReplyPart | undefined {
    const reply = this.replies.get(id);
    if (!reply) return;
    const { bytes } = reply;
    const target = (offset - reply.offset) * 2;
    if (target < 0 || target >= bytes.length) return;
    // Only accept a cursor produced by the preceding page. There are at
    // most eight boundaries; inspect code units, not the intervening text.
    let start = 0;
    while (start <= target) {
      let end = Math.min(start + 2 * replyPartSize, bytes.length);
      if (end < bytes.length) {
        const high = bytes.readUInt16LE(end - 2),
          low = bytes.readUInt16LE(end);
        if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) end -= 2;
      }
      if (start === target)
        return {
          offset,
          total: reply.offset + bytes.length / 2,
          text: bytes.toString("utf16le", start, end),
        };
      start = end;
    }
  }
  private project(row: Row): Row {
    const copy = { ...row };
    const reply = this.replies.get(row.id);
    if (reply) copy.more = { offset: reply.offset, total: reply.offset + reply.bytes.length / 2 };
    return copy;
  }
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
      this.forgetReply(old.id);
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
      this.forgetReply(r.id);
      this.bytes -= this.cost(r);
    }
  }
  clear() {
    this.revision++;
    this.rows = [];
    this.bytes = 0;
    this.index.clear();
    this.replies.clear();
    this.replyBytes = 0;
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
    return this.rows.slice(-liveRows).map((r) => this.project(r));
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
      rows: this.rows.slice(start, end).map((r) => this.project(r)),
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
    return {
      rows: this.rows.slice(from, end).map((r) => this.project(r)),
      more: from > 0,
      clipped: this.clipped,
    };
  }
}
