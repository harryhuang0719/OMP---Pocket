import type { Activity } from "./activity.ts";
import type { Session } from "./session.ts";
import type { Delivery } from "./transfer.ts";
import { createHash } from "node:crypto";

// Keep only opaque location/version tokens, common file extensions and the
// initiating device in RAM. All proof and decisions stay with its browser.
type FileMark = Pick<Delivery, "key" | "folder" | "name">;
type Notice = { device: string; link: string };
type Watch = Notice & {
  tx: string;
  at: number;
  keys: Map<string, string>;
  prior: Set<string>;
  types: Set<string>;
  start?: number;
  done?: number;
  ready?: boolean;
};
const address = (f: FileMark) =>
  createHash("sha256")
    .update(JSON.stringify([f.folder, f.name]))
    .digest("hex");
const format = (f: FileMark) => f.name.split(".").at(-1)!.toLowerCase();
const day = 24 * 3600 * 1000;
const settle = 120000;

export class ReviewWatch {
  private pending = new WeakMap<Session, Watch>();
  constructor(private now: () => number = Date.now) {}
  track(s: Session, tx: string, owner: Notice, keys: string[], files: FileMark[]) {
    const filter = new Set(keys);
    const selected = files.filter((f) => filter.has(f.key));
    if (!filter.size || selected.length !== filter.size) return;
    this.pending.set(s, {
      device: owner.device,
      link: owner.link,
      tx,
      at: this.now(),
      keys: new Map(selected.map((f) => [address(f), f.key])),
      prior: new Set(files.map(address)),
      types: new Set(selected.map(format)),
    });
  }
  private valid(s: Session) {
    const w = this.pending.get(s);
    if (
      !w ||
      !s.live ||
      s.ended ||
      s.lab ||
      s.access !== "control" ||
      this.now() - w.at >= day ||
      (!w.ready && w.done !== undefined && this.now() - w.done > settle)
    ) {
      this.pending.delete(s);
      return;
    }
    return w;
  }
  watching(s: Session) {
    const w = this.valid(s);
    return !!w && !w.ready;
  }
  ready(s: Session, device: string) {
    const w = this.valid(s);
    return w?.ready && w.device === device ? w.link : undefined;
  }
  observe(s: Session, e: Activity, files: FileMark[] | undefined) {
    const w = this.valid(s);
    if (!w || s.id !== e.room || e.start < w.at - 1000) return;
    // A later task must never inherit the review notification of this one.
    if (w.start !== undefined && e.start > w.start) {
      this.pending.delete(s);
      return;
    }
    if (w.ready) return;
    if (e.kind === "failed" || e.kind === "stopped") {
      this.pending.delete(s);
      return;
    }
    // A previous job can emit its debounced "finished" just after a new
    // request was dispatched. Observe only a turn tied to an actual receipt.
    if (e.kind !== "finished") {
      w.start = e.start;
      return;
    }
    if (s.receiptFor(w.tx) !== "observed" || w.start === undefined || e.start < w.start - 1000) return;
    w.done ??= this.now();
    return this.scan(s, files, true);
  }
  scan(s: Session, files: FileMark[] | undefined, atCompletion = false): Notice | undefined {
    const w = this.valid(s);
    if (!w || !files || w.done === undefined || w.ready || (!atCompletion && s.busy)) return;
    const candidate = files.some((f) => {
      const path = address(f),
        previous = w.keys.get(path);
      // Renamed files need explicit selection. Never auto-map by similarity.
      return previous !== undefined ? previous !== f.key : !w.prior.has(path) && w.types.has(format(f));
    });
    if (!candidate) return;
    w.ready = true;
    w.prior.clear();
    w.keys.clear();
    w.types.clear();
    return { device: w.device, link: w.link };
  }
}
