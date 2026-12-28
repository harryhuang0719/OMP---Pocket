import type { Desk } from "./desk.ts";
import type { Tasks } from "./tasks.ts";
import { requireThat, type Session } from "./session.ts";
import { roles, type Assignment, type Target, type TeamView } from "./assignment.ts";
import { displayTitle, roomRef } from "./shared.ts";
import { protectedInput } from "./knowledge.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const shape = (value: unknown, keys: string[]): value is Record<string, any> =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((k) => Object.hasOwn(value, k));
const validBody = (text: unknown): text is string =>
  typeof text === "string" &&
  text.length <= 1800 &&
  text.trim() === text &&
  text.length > 0 &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text) &&
  !/^[!$\/／^]/u.test(text) &&
  !/(?:^|\s)@(?:[./~\\]|file:)/.test(text);

export function parseAssignment(raw: unknown): Assignment {
  requireThat(
    shape(raw, ["id", "title", "parts"]) &&
      typeof raw.id === "string" &&
      uuid.test(raw.id) &&
      typeof raw.title === "string" &&
      raw.title.trim() === raw.title &&
      /^[\p{L}\p{N} ._·()（）-]{1,40}$/u.test(raw.title) &&
      Array.isArray(raw.parts) &&
      raw.parts.length >= 2 &&
      raw.parts.length <= 4,
    400,
    "teamPlan",
  );
  requireThat(!protectedInput(raw.title), 403, "singleOnly");
  const parts = raw.parts.map((p: unknown) => {
    requireThat(
      shape(p, ["room", "mark", "role", "text"]) &&
        typeof p.room === "string" &&
        uuid.test(p.room) &&
        typeof p.mark === "string" &&
        /^[a-f0-9]{64}$/.test(p.mark) &&
        roles.includes(p.role) &&
        validBody(p.text),
      400,
      "teamPlan",
    );
    requireThat(!protectedInput(p.text), 403, "singleOnly");
    return { room: p.room, mark: p.mark, role: p.role, text: p.text };
  });
  requireThat(new Set(parts.map((p) => p.room)).size === parts.length, 400, "teamPlan");
  const result = { id: raw.id, title: raw.title, parts };
  // Keep the signed body inside the existing 24k envelope, including
  // multi-byte text and JSON escaping. No special bulk upload route.
  requireThat(Buffer.byteLength(JSON.stringify(result)) <= 15000, 400, "teamPlan");
  return result;
}
export function teamView(desk: Desk, book: Tasks, device: string): TeamView {
  const marks = desk.organizer.view(true).marks;
  const targets: Target[] = [];
  for (const s of desk.bridge.sessions.values()) {
    if (!s.live || s.ended || s.lab || s.access !== "control" || !s.info || s.info.kind === "lab") continue;
    targets.push({
      id: s.id,
      mark: s.assignmentMark,
      label: displayTitle(marks[roomRef(s)], s.alias),
      short: s.info.short,
      project: s.info.project,
      kind: s.info.kind,
      reason: s.needsInput ? "waiting" : desk.assignable(s) ? undefined : "busy",
      ...(s.asks ? { asks: true as const } : {}),
      agents: s.agentReport(),
    });
  }
  return {
    targets,
    groups: book.groups(device, desk.bridge.sessions.values()),
    unavailable: book.unavailable,
  };
}

// One host, one controller, no implicit new windows or background retries.
// There is intentionally no await from the final checks through the last send.
export function dispatchTeam(
  desk: Desk,
  book: Tasks,
  device: string,
  raw: unknown,
  active: () => boolean,
  owner: () => string,
) {
  const plan = parseAssignment(raw);
  requireThat(active() && owner() === device, 409, "stale");
  const duplicate = book.previous(device, plan);
  if (duplicate) return duplicate;
  const sessions = plan.parts.map((part) => {
    const s = desk.bridge.sessions.get(part.room);
    requireThat(
      s?.live && !s.ended && s.access === "control" && !s.lab && s.info && s.info.kind !== "lab",
      403,
      "view",
    );
    requireThat(s.assignmentMark === part.mark, 409, "stale");
    desk.validateAssignment(s, part.text);
    return s;
  });
  requireThat(new Set(sessions.map((s) => s.workScope)).size === sessions.length, 400, "teamPlan");
  for (const s of sessions) s.journal ??= book.bind(s, owner);
  const valid = () => active() && owner() === device;
  return book.assign(
    device,
    plan,
    sessions,
    (s: Session, id, text) => {
      requireThat(valid() && s.assignmentMark === plan.parts[sessions.indexOf(s)].mark, 409, "stale");
      desk.validateAssignment(s, text);
      const reply = desk.dispatchAssignment(s, id, text);
      requireThat(reply.status !== "unknown", 409, "uncertain");
    },
    valid,
  );
}
