import { scoped as scopeVisit } from "./sites.ts";
import { isEnglish, quantity, msg } from "./locale.ts";
import type { Catalog, Room } from "./ui.ts";
import { roomRef, type Ticket } from "../src/shared.ts";
import type { Activity } from "../src/activity.ts";
import { asks, resultKind, stateWord, waitsFor } from "./brief.ts";
import { $ } from "./render.ts";

// A summary is computed from authorized metadata at sync time. Store a
// timestamp only, never a question, session name, result or attachment.
type ReturnWindow = { at: number; idle: ReadonlySet<string> };
// How a sentence about each state ends in English. In Chinese it is the word itself.
const ends = {
  question: "needs a reply",
  approval: "needs approval",
  waiting: "needs you",
  finished: "is done",
  failed: "failed",
  stopped: "was stopped",
  cut: "was interrupted",
};
type Found = { kind: keyof typeof ends; room: string; ref: string; at: number };
function gather(since: number, tasks: Ticket[], events: Activity[], rooms: Room[], window?: ReturnWindow) {
  // The Mac debounces the end of a task. A user coming back in that
  // interval may already see an idle room before its receipt is recorded.
  // Only admit late receipts for work begun before the return.
  const within = (e: Activity | Ticket) =>
    e.at > since &&
    (!window ||
      e.at <= window.at ||
      (e.kind !== "waiting" && e.start < window.at && window.idle.has(e.room) && e.at <= window.at + 3000));
  const key = (e: Activity | Ticket) => e.room + "/" + e.start;
  // What OMP adds to a result it already reported is no second result.
  const known = new Set(events.filter((e) => e.adds).map(key)),
    byId = new Map<string, Room>(rooms.map((s) => [s.id, s])),
    waiting = new Map<string, Found>(),
    ended: Found[] = [];
  let files = 0;
  for (const t of tasks) {
    if (!within(t) || known.has(key(t))) continue;
    known.add(key(t));
    ended.push({ kind: resultKind(t), room: t.room, ref: t.ref, at: t.at });
    files += t.count;
  }
  for (const e of events) {
    const r = byId.get(e.room);
    if (!r || !within(e)) continue;
    const found = { room: r.id, ref: roomRef(r), at: e.at },
      need = r.waiting && waitsFor(r);
    if (e.kind === "waiting" && need) waiting.set(r.id, { ...found, kind: need });
    if ((e.kind !== "finished" && e.kind !== "failed" && e.kind !== "stopped") || known.has(key(e))) continue;
    known.add(key(e));
    ended.push({ ...found, kind: e.kind });
  }
  ended.sort((a, b) => b.at - a.at);
  for (const r of rooms) {
    if (!asks(r)) continue;
    const last = ended.find(
      (x) =>
        x.kind === "finished" &&
        x.at >= (r.askedAt ?? 0) &&
        (x.room === r.id || (!!x.ref && x.ref === roomRef(r))),
    );
    if (last) last.kind = "question";
  }
  return { found: [...waiting.values(), ...ended], files };
}
export function awayCounts(...from: Parameters<typeof gather>) {
  const { found, files } = gather(...from),
    count = (kind: Found["kind"]) => found.filter((x) => x.kind === kind).length;
  const done = count("finished"),
    failed = count("failed"),
    stopped = count("stopped"),
    cut = count("cut");
  return { waiting: found.length - done - failed - stopped - cut, done, failed, stopped, cut, files };
}
export function awayLabel(counts: ReturnType<typeof awayCounts>) {
  return [
    counts.waiting ? counts.waiting + msg(" 条待处理") : "",
    counts.failed ? counts.failed + msg(" 项失败") : "",
    counts.cut ? counts.cut + msg(" 项中断") : "",
    counts.stopped ? counts.stopped + msg(" 项停止") : "",
    counts.done ? counts.done + msg(" 项完成") : "",
    counts.files ? quantity(counts.files, " 份成果") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function cutName(name: string, room: number) {
  let width = 0,
    kept = "";
  for (const c of name) {
    width += c > "\u2e7f" ? 2 : 1;
    if (width > room) return kept.trimEnd() + "…";
    kept += c;
  }
  return name;
}
// The session that needs its owner first, by name. Without a name, how many of each.
// The name stands apart, because it is the only part that may be cut.
export function awayText(
  since: number,
  tasks: Ticket[],
  events: Activity[],
  rooms: Room[],
  name: (room: string, ref: string) => string,
  window?: ReturnWindow,
): string[] {
  const { found } = gather(since, tasks, events, rooms, window);
  const rank = (x: Found) =>
    x.kind === "finished" || x.kind === "stopped" ? 2 : x.kind === "failed" || x.kind === "cut" ? 1 : 0;
  const [first, ...rest] = found.sort((a, b) => rank(a) - rank(b) || b.at - a.at);
  if (!first) return [];
  const whom = name(first.room, first.ref);
  if (!whom) return [msg("离开期间 · ") + awayLabel(awayCounts(since, tasks, events, rooms, window))];
  const gap = isEnglish() || /\w$/.test(whom) ? " " : "";
  return isEnglish()
    ? [
        "While you were away: ",
        whom,
        gap + ends[first.kind] + (rest.length ? ", " + rest.length + " more" : ""),
      ]
    : [
        "离开期间：",
        whom,
        gap + stateWord(first.kind) + (rest.length ? "，另有 " + rest.length + " 项" : ""),
      ];
}
export function returnDigest(o: {
  open: () => void;
  demo: boolean;
  name: (room: string, ref: string) => string;
}) {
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
    latest = 0,
    news: string[] = [];
  // The name gives way until the whole sentence fits into its two lines.
  function fit() {
    line.textContent = news.join("");
    for (let room = 40; room > 4 && line.scrollHeight > line.clientHeight + 1; room -= 4)
      line.textContent = news.map((part, i) => (i === 1 ? cutName(part, room) : part)).join("");
  }
  new ResizeObserver(fit).observe(banner);
  function clear() {
    banner.hidden = summary.hidden = true;
    news = [];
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
    // It only comes up right after the return. As long as it stands there, it follows what
    // the owner does about it.
    const fresh = !!recent && now <= recent.at + 4000;
    if (recent && (fresh || news.length) && from > 0 && now - from < 7 * 86400000) {
      const before = news.join("");
      news = awayText(from, c.library?.completed ?? [], c.activity ?? [], rooms, o.name, recent);
      summary.hidden = !news.length;
      if (!news.length) banner.hidden = true;
      else if (fresh && !$("center").hasAttribute("open")) banner.hidden = false;
      // The page looks about once a second. A screen reader should not start again each time.
      if (news.join("") !== before) {
        summary.textContent = news.join("");
        fit();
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
