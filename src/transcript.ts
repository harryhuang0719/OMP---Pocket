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
    const tail = this.rows.splice(Math.max(0, this.rows.length - liveRows));
    for (const r of tail) {
      this.index.delete(r.id);
      this.bytes -= this.cost(r);
    }
  }
  clear() {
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
