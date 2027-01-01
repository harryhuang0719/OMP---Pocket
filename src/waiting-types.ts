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
  // The id of the session at its source: the OMP session, or the thread of Codex. It matches what a
  // paired device has looked at, and ties an alert to its session. It never leaves the host.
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
  // The menu bar app has displayed reminders for these keys.
  confirm?(keys: readonly string[]): void;
  // The keys of the replies this computer should remind of now: at most 32, the newest first.
  remind?(): string[];
  // After how many minutes a reply is worth a reminder, null for never. Answers what holds then.
  setMinutes?(value: number | null): number | null;
  // For the command line, on macOS only.
  remindState?(): RemindState | undefined;
}

// What the menu bar app tells with each question. Only a body with both `idle` and `locked` is a
// report about the owner. `idle`: seconds since the owner's last input.
export type MenuReport = { idle?: number; locked?: boolean; notify?: "allowed" | "denied" | "unknown" };

// Whether the owner sits at this computer, as far as it can tell.
export type Owner = "here" | "away" | "unknown";

// What becomes of an alert that may rest while the owner is at this computer.
export type Fate = "hold" | "send" | "drop";

// The reminders, what is known of the menu bar app (none: nothing asks; old: one that tells nothing
// of the owner), and where the owner is as far as this computer can tell: while that is unknown,
// alerts rest as if he were here. It never leaves the computer.
export type RemindState = {
  minutes: number | null;
  menu: "none" | "old" | "unknown" | "allowed" | "denied";
  owner: Owner;
};

// A reply of Codex that has just come into the list and that nobody has seen. It is told once, so
// that paired devices can be rung. `code` stands for its session, `key` for this reply.
export type FreshReply = {
  code: string;
  key: string;
  // Never a message of the owner's own that waits in a queue: nobody has to be told of that.
  state: Exclude<WaitingState, "queued">;
  at: number;
  name: string;
  line?: string;
  ask?: string;
};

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

// What stands for one session in an alert: as opaque as a key, and the same for every reply of the
// session. That of an OMP session stays on this computer. That of a Codex thread is also the room of
// its alerts, so a device and the push service see it: it says nothing without the id of the thread.
export const sessionCode = (source: WaitingSource, session: string) =>
  waitingKey(source, source === "omp" ? "session" : "thread", session);
