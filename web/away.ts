import { scoped as scopeVisit } from "./sites.ts";
import { quantity, msg } from "./locale.ts";
import type { Catalog, Room } from "./ui.ts";
import type { Ticket } from "../src/shared.ts";
import type { Activity } from "../src/activity.ts";
import { $ } from "./render.ts";

// A summary is computed from authorized metadata at sync time. Store a
// timestamp only, never a question, session name, result or attachment.
type ReturnWindow = { at: number; idle: ReadonlySet<string> };
export function awayCounts(
  since: number,
  tasks: Ticket[],
  events: Activity[],
  rooms: Room[],
  window?: ReturnWindow,
) {
  // The Mac debounces the end of a task. A user coming back in that
  // interval may already see an idle room before its receipt is recorded.
  // Only admit late receipts for work begun before the return.
  const within = (e: Activity | Ticket) =>
    e.at > since &&
    (!window ||
      e.at <= window.at ||
      (e.kind !== "waiting" && e.start < window.at && window.idle.has(e.room) && e.at <= window.at + 3000));
  const counts = { waiting: 0, done: 0, failed: 0, stopped: 0, files: 0 };
  const byId = new Map<string, Room>(rooms.map((s) => [s.id, s])),
    known = new Set<string>(),
    waiting = new Set<string>();
  const key = (id: string, start: number) => id + "/" + start;
  for (const t of tasks) {
    if (!within(t) || known.has(key(t.room, t.start))) continue;
    known.add(key(t.room, t.start));
    if (t.kind === "finished") counts.done++;
    else counts[t.kind]++;
    counts.files += t.count;
  }
  for (const e of events) {
    if (!within(e) || !byId.has(e.room)) continue;
    if (e.kind === "waiting" && byId.get(e.room)?.waiting) waiting.add(e.room);
    if (!["finished", "failed", "stopped"].includes(e.kind) || known.has(key(e.room, e.start))) continue;
    known.add(key(e.room, e.start));
    if (e.kind === "finished") counts.done++;
    if (e.kind === "failed") counts.failed++;
    if (e.kind === "stopped") counts.stopped++;
  }
  counts.waiting = waiting.size;
  return counts;
}
export function awayLabel(counts: ReturnType<typeof awayCounts>) {
  return [
    counts.waiting ? counts.waiting + msg(" 条待处理") : "",
    counts.failed ? counts.failed + msg(" 项失败") : "",
    counts.stopped ? counts.stopped + msg(" 项停止") : "",
    counts.done ? counts.done + msg(" 项完成") : "",
    counts.files ? quantity(counts.files, " 份成果") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function returnDigest(o: { open: () => void; demo: boolean }) {
  const banner = $("returnDigest"),
    line = $("sinceText"),
    summary = $("sinceSummary");
  let device = "",
    seen = 0,
    from = 0,
    active = false,
    hidden = document.hidden,
    lastWrite = 0,
    offline = false;
  let recent: ReturnWindow | undefined,
    latest = 0;
  function clear() {
    banner.hidden = summary.hidden = true;
    line.textContent = summary.textContent = "";
    from = 0;
    recent = undefined;
  }
  function slot() {
    return scopeVisit("pocket-visit-v1:" + device);
  }
  function remember() {
    if (!device || !seen || o.demo) return;
    try {
      localStorage.setItem(slot(), String(seen));
      lastWrite = seen;
    } catch {}
  }
  function departed() {
    if (!hidden) {
      remember();
      hidden = true;
    }
    clear();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) departed();
  });
  window.addEventListener("pagehide", departed);
  window.addEventListener("pageshow", () => {
    if (!document.hidden && hidden) active = true;
  });
  $("dismissDigest").onclick = clear;
  $("openDigest").onclick = () => o.open();
  function reset() {
    clear();
    device = "";
    latest = from = seen = lastWrite = 0;
    active = false;
    hidden = document.hidden;
    offline = false;
  }
  function sync(c: Catalog, rooms: Room[], online: boolean) {
    const peer = c.client,
      now = c.serverTime;
    if (!peer?.control || (c.version ?? 0) < 14) {
      reset();
      return;
    }
    if (!online) {
      offline = true;
      departed();
      return;
    }
    if (!now || !Number.isSafeInteger(now) || o.demo) return;
    if (device !== peer.id) {
      reset();
      device = peer.id;
      try {
        const stored = Number(localStorage.getItem(slot()));
        if (Number.isSafeInteger(stored) && stored > 0 && stored < now) seen = stored;
      } catch {}
      active = true;
    }
    if (now <= latest) return;
    latest = now;
    if (document.hidden) {
      departed();
      return;
    }
    // Never consume the old cached response just because a modal re-rendered.
    const returned = (active || hidden || offline) && now > seen;
    if (returned) {
      from = seen;
      recent = { at: now, idle: new Set(rooms.filter((r) => !r.working && !r.waiting).map((r) => r.id)) };
      active = hidden = offline = false;
    }
    if (recent && now <= recent.at + 4000 && from > 0 && now - from < 7 * 86400000) {
      const desc = awayLabel(awayCounts(from, c.library?.completed ?? [], c.activity ?? [], rooms, recent));
      if (desc) {
        line.textContent = msg("离开期间 · ") + desc;
        summary.textContent = line.textContent;
        summary.hidden = false;
        if (!$("center").hasAttribute("open")) banner.hidden = false;
      }
    }
    seen = Math.max(seen, now);
    if (!lastWrite || seen - lastWrite >= 4500) remember();
  }
  return {
    sync,
    reset,
    clear,
    hideBar() {
      banner.hidden = true;
    },
  };
}
