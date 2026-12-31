// Public types shared by the terminal and the signed Mac service. Nothing in
// this projection is a file path, a process identifier or an execution token.
import type { Delivery } from "./transfer.ts";
import type { RoomInfo } from "./session.ts";
import type { WaitingItem } from "./waiting-types.ts";

export type SessionMark = { pinned?: true; archived?: true; title?: string; auto?: string };
export type Shortcut = { alias: string; skill: string; instruction: string };
export type Artifact = "sheet" | "pdf" | "slides" | "document" | "image" | "code" | "file" | "patch";
export type InboxHints = {
  questions: { room: string; key: string; title: string; kind: "select" | "editor" | "multi" }[];
  projects: { name: string; keys: string[]; id: string }[];
  filenames: Record<string, string>;
};
export type Ticket = {
  id: string;
  ref: string;
  room: string;
  kind: "finished" | "failed" | "stopped";
  start: number;
  at: number;
  steps: number;
  count: number;
  reply: boolean;
  unread?: true;
  cut?: true; // Stopped because OMP was closed.
  format?: Artifact;
  row?: string; // Its answer in the open conversation.
};
export type PrivateSearch = { skill: string; alias: string; title: string };
export type LibraryView = {
  reviewScopes?: Record<string, { id: string; ready?: string }>;
  search?: PrivateSearch;
  marks: Record<string, SessionMark>;
  favorites: string[];
  shortcuts: Shortcut[];
  completed: Ticket[];
  keepAwake: boolean;
  awake: boolean;
  outputs?: Record<string, { at: number; count: number; total: number; stamp: string }>;
  storageIssue?: true;
  // As HostBoard.waiting and waitingUnreadable, for the list of things to look at on this computer.
  waiting?: WaitingItem[];
  waitingUnreadable?: true;
};
export type Organize =
  | { kind: "pin" | "archive"; ref: string; value: boolean }
  | { kind: "title"; ref: string; title: string }
  | { kind: "moveFavorite"; first: string; second: string }
  | { kind: "favorite"; skill: string; value: boolean }
  | { kind: "shortcut"; alias: string; skill: string; instruction: string }
  | { kind: "keepAwake"; value: boolean }
  | { kind: "reviewTask"; id: string; read: boolean }
  // Everything new that a page showed. `asked`: questions at the end of a reply.
  | { kind: "caughtUp"; tasks: string[]; asked: { room: string; at: number }[]; value: boolean }
  | { kind: "forgetTask"; id: string };
// Only swap two existing favorites in the observed order. Hidden or
// temporarily unavailable skills keep their slots. Replays are stale.
export function moveFavorite(names: string[], first: string, second: string) {
  const a = names.indexOf(first),
    b = names.indexOf(second);
  if (a < 0 || b <= a) return;
  const result = names.slice();
  result[a] = second;
  result[b] = first;
  return result;
}
export type Match = { ref: string; preview: string; role: "user" | "assistant"; at: number };
export type ReadResult = {
  title: string;
  answer?: string;
  files: Delivery[];
  missing?: boolean;
  // Why it failed and what to do, while the session is open. `until`: when the model is back.
  notice?: string;
  until?: number;
};
export type Diagnostics = {
  linked?: number;
  pending?: number;
  uptime?: number;
  sessionOnly?: true;
  searchTitle?: string;
  // A private search is set up on the computer, but its client is a version this Pocket cannot check.
  searchOutdated?: true;
  version: string;
  omp: string;
  skills?: number;
  services: [string, number][];
  commands: string[];
  awake: boolean;
  keepAwake: boolean;
  error?: string;
  mode: boolean;
  probe?: "ready" | "keyword" | "unavailable" | "unknown";
  reason?: string;
};
export function roomRef(s?: { info?: RoomInfo }) {
  const i = s?.info;
  if (i?.kind === "workspace" && /^[a-f0-9]{8}$/.test(i.short)) return "w:" + i.short;
  if (i?.macKey && /^[a-f0-9]{8}(?:-[a-f0-9]{4})?$/.test(i.macKey)) return "m:" + i.macKey;
  return "";
}
// A number that Pocket gave a session nobody has named yet, sometimes with a topic after it.
export const autoAlias = /^(?:Pocket [0-9a-f]{4}|(?:Mac|WSL2|Linux) [0-9a-f]{6})(?: · (.*))?$/i;
export function displayTitle(mark: SessionMark | undefined, alias: string) {
  return mark?.title || (autoAlias.test(alias) && mark?.auto) || alias;
}
// On a lock screen such a number says nothing.
export function spokenTitle(title: string) {
  const auto = autoAlias.exec(title);
  return auto ? (auto[1] ?? "") : title;
}
export const blankLibrary = (): LibraryView => ({
  marks: {},
  favorites: [],
  shortcuts: [],
  completed: [],
  keepAwake: true,
  awake: false,
});
