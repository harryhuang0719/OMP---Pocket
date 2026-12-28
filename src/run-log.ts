import type { Delivery } from "./transfer.ts";

export type CallReceipt = {
  name: string;
  // OMP's own one-line intent for this call. Never the command or its result.
  note?: string;
  at: number;
  end?: number;
  state: "running" | "done" | "ended" | "failed" | "background" | "interrupted";
};
export type RunView = {
  history?: import("./task-history.ts").TaskHistory;
  agents?: import("./assignment.ts").AgentReport;
  start: number;
  steps: number;
  end?: number;
  calls: CallReceipt[];
  files: Pick<Delivery, "key" | "name">[];
  missing?: boolean;
  skipped: number;
  result?: "failed" | "stopped";
};

// Ephemeral metadata for the latest turn only. The host call identifiers
// are local lookup keys and never part of the device projection.
export class RunLog {
  private calls: CallReceipt[] = [];
  private busy = new Map<string, CallReceipt>();
  private skipped = 0;
  private end?: number;
  begin() {
    this.calls = [];
    this.busy.clear();
    this.skipped = 0;
    this.end = undefined;
  }
  start(id: string, name: string, at: number, note?: string) {
    if (this.busy.has(id)) return;
    const label = typeof name === "string" && /^[a-zA-Z0-9_.:-]{1,48}$/.test(name) ? name : "tool";
    const entry: CallReceipt = { name: label, ...(note ? { note } : {}), at, state: "running" };
    this.busy.set(id, entry);
    this.calls.push(entry);
    if (this.calls.length > 80) {
      this.calls.shift();
      this.skipped++;
    }
  }
  finish(id: string, outcome: CallReceipt["state"], at: number) {
    const item = this.busy.get(id);
    if (!item) return;
    this.busy.delete(id);
    item.end = Math.max(at, item.at);
    item.state = outcome;
  }
  get executing() {
    let last: string | undefined;
    for (const call of this.busy.values()) last = call.name;
    return last;
  }
  // The same task goes on after a retry or a background job.
  resume() {
    this.end = undefined;
  }
  stop(at: number) {
    for (const id of this.busy.keys()) this.finish(id, "interrupted", at);
    this.end ??= at;
  }
  snapshot() {
    return {
      calls: this.calls.map((c) => ({ ...c })),
      skipped: this.skipped,
      ...(this.end ? { end: this.end } : {}),
    };
  }
}
