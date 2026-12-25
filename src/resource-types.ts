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
  | "idle";
export type ProcessRow = {
  kind: "managed" | "shared" | "workspace" | "lab";
  room?: string;
  key?: string;
  reason: HoldReason;
  idleMs?: number;
  memoryMB?: number;
  runtimeMs?: number;
  linkedMs?: number;
  eligible?: true;
};
export type ResourcePage = {
  rows: ProcessRow[];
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
