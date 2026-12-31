// The dashboard projection never contains a prompt, file path or device key.
// Its one-line notes have passed outward() in prose.ts.
import type { WaitingItem } from "./waiting-types.ts";
export type HostSettings = { name: string; peers: { origin: string; name: string }[]; allowed: string[] };
export function privateOrigin(value: string) {
  const m = /^https:\/\/(\d{1,3}(?:\.\d{1,3}){3}):8443$/.exec(value);
  if (!m) return false;
  const parts = m[1].split(".").map(Number);
  if (parts.some((n) => n > 255) || parts.join(".") !== m[1]) return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
export function validOrigin(name: unknown): name is string {
  if (typeof name === "string" && privateOrigin(name)) return true;
  if (
    typeof name !== "string" ||
    name.length > 261 ||
    !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)
  )
    return false;
  try {
    return new URL(name).origin === name;
  } catch {
    return false;
  }
}
export type HostCard = {
  id: string;
  name: string;
  platform: string;
  version: string;
  free: number;
  total: number;
  sessions: number;
  background: number;
  control: boolean;
  native: boolean;
  discovery: boolean;
};
export type DashboardItem = {
  id: string;
  room: string;
  ref: string;
  title: string;
  project?: string;
  state:
    | "saved"
    | "question"
    | "approval"
    | "queued"
    | "paused"
    | "working"
    | "ready"
    | "finished"
    | "failed"
    | "stopped";
  at: number;
  steps: number;
  files: number;
  unread?: boolean;
  queue?: number;
  waitingKey?: string;
  step?: import("./brief.ts").Step;
  note?: string;
  why?: import("./brief.ts").Reason;
  until?: number;
  // A finished row whose reply still waits for the owner.
  asks?: true;
  cut?: true; // Stopped because OMP was closed.
  tool?: string;
  agents?: import("./assignment.ts").AgentCounts;
  topic?: string;
};
export type HostBoard = {
  host: HostCard;
  items: DashboardItem[];
  recoverable: number;
  alerts: number;
  pickupRooms?: string[];
  issue?: boolean;
  // Sessions of another agent on that computer whose latest reply waits for the owner.
  // Left out by a computer that does not watch one.
  waiting?: WaitingItem[];
  // That computer watches them and cannot read them right now, which is not the same as nobody
  // waiting. Why, it says on its own screen only.
  waitingUnreadable?: true;
};
export type WorkState =
  | "unsent"
  | "held"
  | "sending"
  | "observed"
  | "running"
  | "waiting"
  | "uncertain"
  | "failed"
  | "stopped"
  | "finished"
  | "dismissed";
export type Checkpoint = {
  history?: import("./task-history.ts").TaskHistory;
  id: string;
  state: WorkState;
  at: number;
  created: number;
  steps: number;
  ref: string;
  label: string;
  room?: string;
  attached: boolean;
  text?: string;
  order?: number;
  group?: string;
  ticket?: string;
};
export type RecoveryPage = { revision: string; unavailable: boolean; items: Checkpoint[] };
export type DeviceChoice = { id: string; label: string };
export type DraftOffer = {
  id: string;
  sender: string;
  expires: number;
  draft: boolean;
  review: boolean;
  size: number;
};
