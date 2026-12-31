// "Who is waiting for me": what the parts of this feature say to each other.
// Types and the making of a key. No state, and nothing here reads a file.
import { createHash } from "node:crypto";

export type WaitingSource = "omp" | "codex";
// queued: a message of the owner waits in the agent's own queue for this session.
export type WaitingState = "finished" | "failed" | "question" | "queued";

// One session whose latest reply waits for the owner, as its source offers it.
export type Candidate = {
  // Stands for this reply of this session and for nothing else, see waitingKey().
  key: string;
  source: WaitingSource;
  // Cleaned for a list already: no path, at most 24 characters.
  name: string;
  state: WaitingState;
  // When the reply was finished, in milliseconds.
  at: number;
  // One line of the conclusion, and the question at its end. Both filtered. Left out when
  // there is none or it must not be shown.
  line?: string;
  ask?: string;
  // The source knows by itself that the owner has seen this reply.
  seen?: boolean;
  // A paired device may send a short message to this session.
  canReply?: boolean;
  // The id of the OMP session, to match what a paired device has looked at. It never leaves the host.
  session?: string;
};

// What a list shows of it. `seen`: counted and reminded of no longer, but still waiting.
export type WaitingItem = {
  key: string;
  source: WaitingSource;
  name: string;
  state: WaitingState;
  at: number;
  line?: string;
  ask?: string;
  seen: boolean;
  canReply: boolean;
};

// What a source hands over each time it has looked. "unreadable" says why it cannot tell,
// which is never the same as "nobody waits".
export type Offer = { candidates: Candidate[] } | { unreadable: string };

// What a paired device of this computer sends once rows have been in front of its owner for a
// while: 1 to 32 keys. `seen: false` takes that back, also for a row that being seen has taken off
// the list: one more than a day old, or beyond the twelfth. Other keys that are not among the rows
// this computer sends to devices are left alone. The answer is `{ waiting }`, those rows as they
// are then.
export type WaitingSeen = { op: "waitingSeen"; epoch: number; keys: string[]; seen?: boolean };

// What the control socket and the pages need of the list.
export interface WaitingView {
  // At most 12: those the owner has not seen first, then the newest first. With a source: its rows
  // alone, so that twelve of another source cannot hide them.
  list(source?: WaitingSource): WaitingItem[];
  // How many the owner has not seen yet.
  count(source?: WaitingSource): number;
  // How many rows there are, with or without a place in the list.
  size(source?: WaitingSource): number;
  // These rows were in front of the owner. `seen: false` takes that back, as the undo of
  // "mark all as seen" does. A look that is taken back is a bookmark, never a reason to remind.
  look(keys: readonly string[], seen?: boolean): void;
  // Minutes after which a reply that nobody looked at is worth a reminder. null: reminders are off.
  readonly minutes: number | null;
  // Sources that cannot be read right now, and why.
  notes(): { source: WaitingSource; reason: string }[];
  // The menu bar app has just asked, and this is what it said about the owner.
  reported?(report: MenuReport): void;
}

// What the menu bar app tells with each question. Nothing of it is used before reminders exist.
export type MenuReport = { idle?: number; locked?: boolean; notify?: "allowed" | "denied" | "unknown" };

const shape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isWaitingKey = (value: unknown): value is string =>
  typeof value === "string" && shape.test(value);

// 36 characters of hex and dashes, made from what identifies one reply of one session. A device
// and the menu get this and never the id of a thread, a session or a room.
export function waitingKey(source: WaitingSource, ...parts: string[]) {
  const h = createHash("sha256")
    .update(JSON.stringify(["OMP Pocket waiting 1", source, ...parts]))
    .digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join("-");
}
