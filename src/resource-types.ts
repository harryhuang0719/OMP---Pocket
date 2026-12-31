export const idleChoices = [5, 15, 30, 60] as const;
export type IdleMinutes = (typeof idleChoices)[number];
export type HoldReason =
  | "active"
  | "waiting"
  | "busy"
  | "queued"
  | "protected"
  | "attached"
  | "unverified"
  // Idle, and not closed for that yet: nobody has seen its reply. The owner may close it.
  | "unseen"
  | "idle";
// MiB. RSS is not physical footprint; never substitute one for the other.
// Child totals exclude the root itself and separately displayed process trees.
export type MemorySample = {
  memoryMB?: number;
  footprintMB?: number;
  children?: number;
  childMemoryMB?: number;
  childFootprintMB?: number;
  partial?: true;
};
export type ProcessRow = MemorySample & {
  kind: "managed" | "shared" | "workspace" | "lab";
  room?: string;
  key?: string;
  reason: HoldReason;
  idleMs?: number;
  runtimeMs?: number;
  linkedMs?: number;
  // Only background work keeps this window: closing it by hand would end it.
  leftover?: number;
  eligible?: true;
  finishClose?: "running" | "settling";
};
export type ResourcePage = {
  rows: ProcessRow[];
  host?: MemorySample;
  speech?: {
    state: "unavailable" | "idle" | "receiving" | "running" | "stopping";
    current?: MemorySample;
    peakMB?: number;
    peakKind?: "footprint" | "rss";
  };
  // Absent when host discovery is off, null when the setting can't be trusted.
  minutes?: IdleMinutes | null;
  check: string;
  at: number;
};
export type ResourceRequest =
  | { op: "resources"; epoch: number; keep: string[] }
  | { op: "releaseIdle"; epoch: number; check: string; keep: string[] }
  | { op: "idlePolicy"; epoch: number; check: string; minutes: IdleMinutes };
export type ReleaseResult = { closed: number; kept: number; unknown: number };
