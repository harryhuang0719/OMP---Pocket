import { arrivals, resolveBase } from "./arrivals.ts";
import { conversation, type Point, type WindowPage, type Changes } from "../src/reading.ts";
import type { Row } from "../src/transcript.ts";
import { msg, isEnglish } from "./locale.ts";
import { $, el, toast } from "./render.ts";
import { pointer, readingStore, validPlace, type Place, type Bookmark } from "./reader-store.ts";
import { readAnchor, restoreAnchor } from "./viewport.ts";
import type { Room, Catalog } from "./ui.ts";
import { revealMatch } from "./history.ts";

const preference = "pocket-remember-position",
  lastKey = "pocket-last-place";
export function rememberPreference() {
  try {
    const v = localStorage.getItem(preference);
    return v === null ? localStorage.getItem("pocket-local-drafts") !== "off" : v === "on";
  } catch {
    return false;
  }
}
export function rememberedRoom(catalog: Catalog, rooms: Room[]) {
  if (!catalog.client?.control || !rememberPreference()) return;
  try {
    const id = localStorage.getItem(lastKey);
    if (id)
      return rooms.find(
        (room) => catalog.library?.reviewScopes?.[room.id]?.id === id && room.access === "control",
      );
  } catch {}
}

export function reading(o: {
  demo: boolean;
  current: () => Room | undefined;
  catalog: () => Catalog;
  rows: () => Row[];
  online: () => boolean;
  pinned: () => boolean;
  hidden: (id: string) => boolean;
  setPosition: () => void;
  latest: () => void;
  keep: () => void;
  locate: (
    point: Point,
    scope: string,
    valid: () => boolean,
    seen?: Point,
    keepPosition?: boolean,
  ) => Promise<WindowPage | undefined>;
  count: (point: Point, id: string, signal: AbortSignal) => Promise<Changes | undefined>;
  prepare: () => void;
}) {
  const feed = $("feed"),
    button = $("rememberReading"),
    store = readingStore();
  const positions = new Map<string, Place>(),
    serial = new Map<string, number>(),
    writes = new Map<string, Promise<void>>();
  let on = rememberPreference(),
    context = "",
    active = "",
    generation = 0,
    touch = 0,
    busy = false,
    timer = 0;
  let resumeAfterPause = false,
    notice = false;
  type Spot = { point: Point; offset: number; portion: number };
  let origin: Spot | undefined;
  let atFirst = false,
    holdFirst = false;
  const node = (id: string) =>
    $("entries").querySelector<HTMLElement>('.line[data-row="' + CSS.escape(id) + '"]');
  const owner = () =>
    o.online() && o.catalog().client?.control ? (o.demo ? "demo" : o.catalog().client!.id) : "";
  const scope = (r?: Room) => {
    if (!owner() || !r || r.lab || r.access !== "control") return "";
    return o.demo ? "demo-" + r.id : (o.catalog().library?.reviewScopes?.[r.id]?.id ?? "");
  };
  const identity = () => (owner() ? JSON.stringify([owner(), o.catalog().client?.epoch]) : "");
  function warn() {
    if (notice || o.demo) return;
    notice = true;
    toast(msg("本机存储不可用，阅读位置仅在本页保留。"));
  }
  if (!o.demo) void store.sweep().catch(() => {});
  const divider = el("button", "unread-divider");
  divider.type = "button";
  divider.id = "unreadDivider";
  // A tall screen may show the entire unread section. The browser clamps
  // the jump to the bottom, but a turn or a keyboard can hide the start.
  // Keep the first message in view only until the reader moves on.
  function holding() {
    return holdFirst && atFirst && divider.isConnected;
  }
  function releaseFirst() {
    holdFirst = false;
  }
  function alignFirst() {
    if (!holding()) return false;
    const compact = feed.clientHeight < 108;
    const start = compact ? (divider.nextElementSibling ?? divider) : divider;
    feed.scrollTop +=
      start.getBoundingClientRect().top - feed.getBoundingClientRect().top - (compact ? 3 : 8);
    return true;
  }
  const ahead = $<HTMLButtonElement>("newMessages"),
    back = $<HTMLButtonElement>("returnPlace");
  const recent = () => o.current()?.rows ?? [];
  const incoming = arrivals({
    rows: recent,
    count: (point, signal) => o.count(point, active, signal),
    changed: () => {
      drawDivider();
      queue();
    },
  });
  function forgetOrigin() {
    origin = undefined;
    back.hidden = true;
  }
  function acknowledge() {
    incoming.clear(recent());
    releaseFirst();
    atFirst = false;
    divider.remove();
    ahead.hidden = true;
    ahead.removeAttribute("aria-label");
    $("newCount").textContent = "";
  }
  function dismiss() {
    acknowledge();
    forgetOrigin();
  }
  divider.onclick = () => {
    acknowledge();
    queue();
  };
  function drawDivider() {
    const mark = incoming.mark();
    back.hidden = !origin;
    if (!mark) {
      divider.remove();
      ahead.hidden = true;
      return;
    }
    const target = node(mark.first);
    const n = mark.count;
    const count = isEnglish() ? n + (n === 1 ? " new message" : " new messages") : n + msg(" 条新消息");
    const short = isEnglish() ? n + " new" : count;
    $("newCount").textContent = short;
    ahead.setAttribute("aria-label", msg("跳到第一条新消息") + " · " + count);
    ahead.title = msg("跳到第一条新消息");
    ahead.hidden = atFirst && !!target;
    if (!target) {
      divider.remove();
      return;
    }
    divider.textContent = count;
    divider.title = msg("收起未读分界线");
    if (divider.nextElementSibling !== target) target.before(divider);
  }
  function clearJobs() {
    manualUntil = 0;
    window.clearTimeout(timer);
    touch++;
    busy = false;
    timer = 0;
  }
  function interrupt() {
    if (busy) clearJobs();
  }
  for (const event of ["pointerdown", "wheel", "keydown", "touchstart"])
    document.addEventListener(event, interrupt, { passive: true, capture: true });
  function reset() {
    clearJobs();
    dismiss();
    incoming.clear();
    generation++;
    active = context = "";
    positions.clear();
    serial.clear();
    writes.clear();
    resumeAfterPause = false;
  }
  function remember() {
    window.clearTimeout(timer);
    const room = o.current(),
      id = scope(room);
    if (
      resumeAfterPause ||
      !on ||
      !room ||
      !id ||
      active !== id ||
      o.hidden(room.id) ||
      busy ||
      o.demo ||
      !feed.clientHeight ||
      identity() !== context ||
      !$("find").hidden
    )
      return;
    const rows = o.rows(),
      seen = room.rows.findLast(conversation) ?? room.rows.at(-1);
    const pending = incoming.base();
    const anchor = !o.pinned() ? readAnchor(feed) : undefined;
    const top = anchor ? rows.find((r) => r.id === anchor.id) : seen;
    if (!top || !seen) return;
    const prev = positions.get(id);
    if (
      prev &&
      prev.point.id === top.id &&
      prev.seen?.id === (pending ? ("row" in pending ? pending.row.id : pending.id) : seen.id) &&
      prev.following === !anchor &&
      prev.offset === (anchor?.offset ?? 0) &&
      prev.portion === (anchor?.portion ?? 0) &&
      Date.now() - prev.time < 60000
    )
      return;
    const gen = generation,
      version = 1 + (serial.get(id) ?? 0),
      device = owner(),
      time = Date.now();
    serial.set(id, version);
    const valid = () => on && generation === gen && serial.get(id) === version;
    const write = async () => {
      const point = await pointer(room.id, top);
      const last = pending
        ? await resolveBase(pending)
        : seen.id === top.id
          ? point
          : await pointer(room.id, seen);
      if (!valid()) return;
      const place = {
        point,
        seen: last,
        following: !anchor,
        offset: anchor?.offset ?? 0,
        portion: anchor?.portion ?? 0,
        time,
      };
      positions.set(id, place);
      await store.write(device, id, place, valid);
    };
    const work = write().catch(() => {
      if (valid()) warn();
    });
    writes.set(id, work);
    void work.then(() => {
      if (writes.get(id) === work) writes.delete(id);
    });
  }
  function queue() {
    if (!active || !on || busy || document.hidden || resumeAfterPause || o.demo) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(remember, 190);
  }
  function clear() {
    const id = scope(o.current());
    clearJobs();
    dismiss();
    incoming.clear();
    if (!id) return;
    positions.delete(id);
    serial.set(id, 1 + (serial.get(id) ?? 0));
    if (!o.demo) void store.forget(id).catch(warn);
  }
  async function find(target: Point, id: string, valid: () => boolean, seen?: Point, keepPosition = false) {
    const room = o.current();
    if (!room || scope(room) !== id || o.hidden(room.id)) return;
    const rows = o.rows(),
      row = rows.find((r) => r.id === target.id);
    if (row) {
      if ((await pointer(room.id, row)).stamp !== target.stamp || row.at !== target.at || !valid()) return;
      const index = seen ? rows.findIndex((r) => r.id === seen.id) : -1;
      if (!seen || (index >= 0 && rows.at(-1)?.id === room.rows.at(-1)?.id)) {
        if (
          seen &&
          ((await pointer(room.id, rows[index])).stamp !== seen.stamp ||
            rows[index].at !== seen.at ||
            !valid())
        )
          return;
        const added = index >= 0 ? rows.slice(index + 1).filter(conversation) : [];
        return {
          anchor: row.id,
          through: room.rows.at(-1)!.id,
          unread: added.length ? { first: added[0].id, count: added.length } : undefined,
        };
      }
    }
    if (o.demo || !valid() || (o.catalog().version ?? 0) < 17) return;
    return o.locate(target, id, valid, seen, keepPosition);
  }
  async function seek(id: string, star?: Bookmark) {
    const room = o.current();
    if (!id || !room || active !== id || scope(room) !== id || o.hidden(room.id)) return;
    if (!star && (!on || o.demo)) return;
    const token = ++touch,
      who = identity();
    const valid = () =>
      touch === token &&
      scope(o.current()) === id &&
      who === identity() &&
      o.current()?.id === room.id &&
      !o.hidden(room.id);
    busy = true;
    try {
      let old: Place | undefined;
      if (!star) {
        await writes.get(id);
        if (!valid()) return;
        const cached = positions.get(id);
        old = cached && validPlace(cached) ? cached : await store.load(owner(), id);
        if (!valid() || !old) return;
      }
      const result = await find(star?.mark ?? old!.point, id, valid, old?.seen, !!old && !old.following);
      if (!valid()) return;
      if (!result) {
        if (star) toast(msg("原消息已不在可读记录中。"));
        return;
      }
      if (!star) {
        incoming.restore(old?.seen, result.unread, result.through);
        atFirst = holdFirst = !!old?.following && !!result.unread;
        drawDivider();
        if (old?.following && !result.unread) {
          o.latest();
          return;
        }
      }
      const target = node(result.anchor);
      if (!target) return;
      revealMatch(target);
      o.setPosition();
      if (star) {
        atFirst = false;
        forgetOrigin();
        drawDivider();
        feed.scrollTop += target.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
        target.classList.add("located");
        window.setTimeout(() => target.classList.remove("located"), 1700);
      } else if (old?.following && divider.isConnected) {
        alignFirst();
      } else if (old)
        restoreAnchor(feed, {
          id: result.anchor,
          offset: old.offset,
          portion: old.portion,
          fallback: feed.scrollTop,
        });
      o.keep();
      return result.anchor;
    } catch {
      if (valid() && star) toast(msg("暂时无法定位，请重试。"));
    } finally {
      if (touch === token) {
        busy = false;
        queue();
      }
    }
  }
  // Keep the previous page in reach without keeping a second transcript
  // or persisting the user's navigation trail.
  async function move(restore = false) {
    const room = o.current(),
      scopeId = scope(room),
      mark = incoming.mark(),
      base = incoming.base();
    const saved = origin;
    if (!room || !scopeId || scopeId !== active || busy || o.hidden(room.id)) return;
    if (!restore && (!base || !mark)) {
      toast(msg("没有新消息"));
      return;
    }
    if (restore && !saved) return;
    const who = identity(),
      token = ++touch;
    busy = true;
    const valid = () =>
      token === touch &&
      who === identity() &&
      active === scopeId &&
      scope(o.current()) === scopeId &&
      o.current()?.id === room.id &&
      !o.hidden(room.id);
    manualUntil = 0;
    o.prepare();
    try {
      const anchor = readAnchor(feed);
      const entry = anchor && o.rows().find((x) => x.id === anchor.id);
      const from =
        !restore && anchor && entry && entry.id !== mark!.first
          ? { point: await pointer(room.id, entry), offset: anchor.offset, portion: anchor.portion }
          : undefined;
      if (!valid()) return;
      let target: HTMLElement | null;
      if (restore) {
        const hit = await find(saved!.point, scopeId, valid);
        if (!valid()) return;
        target = hit ? node(hit.anchor) : null;
      } else {
        target = node(mark!.first);
        if (!target) {
          const point = await resolveBase(base!);
          if (!valid()) return;
          const result = await o.locate(point, scopeId, valid, point);
          if (!valid()) return;
          if (!result?.unread || result.anchor !== result.unread.first) throw Error("historyChanged");
          incoming.restore(point, result.unread, result.through);
          target = node(result.anchor);
        }
      }
      if (!valid()) return;
      if (!target) throw Error("historyChanged");
      revealMatch(target);
      o.setPosition();
      if (restore) {
        forgetOrigin();
        atFirst = false;
        drawDivider();
        restoreAnchor(feed, {
          id: target.dataset.row!,
          offset: saved!.offset,
          portion: saved!.portion,
          fallback: feed.scrollTop,
        });
      } else {
        if (from && !origin) origin = from;
        atFirst = holdFirst = true;
        drawDivider();
        if (!alignFirst())
          feed.scrollTop += target.getBoundingClientRect().top - feed.getBoundingClientRect().top - 8;
      }
      o.keep();
    } catch {
      if (valid()) toast(msg("记录已变化，保留当前可见内容。"));
    } finally {
      if (touch === token) {
        busy = false;
        queue();
      }
    }
  }
  ahead.onclick = () => void move();
  back.onclick = () => void move(true);
  // Scrolling momentum outlasts touchend. A layout change or a jump made
  // by Pocket must never mark messages as read on its own.
  let manualUntil = 0,
    manualTop = 0;
  feed.addEventListener("pointerdown", releaseFirst, { passive: true });
  for (const event of ["wheel", "touchmove", "keydown"])
    feed.addEventListener(
      event,
      () => {
        releaseFirst();
        manualUntil = performance.now() + 1100;
        manualTop = feed.scrollTop;
      },
      { passive: true },
    );
  feed.addEventListener("scrollend", () => {
    if (feed.scrollTop !== manualTop) return;
    moved();
    manualUntil = 0;
  });
  function moved() {
    if (performance.now() > manualUntil || busy) return;
    manualTop = feed.scrollTop;
    if (o.pinned()) {
      acknowledge();
      manualUntil = 0;
      return;
    }
    if (atFirst && divider.isConnected) {
      const gap = divider.getBoundingClientRect().top - feed.getBoundingClientRect().top;
      if (gap > feed.clientHeight || gap < -feed.clientHeight) {
        atFirst = false;
        drawDivider();
      }
    }
  }
  function set(enabled: boolean) {
    on = enabled;
    button.setAttribute("aria-checked", String(on));
    if (!on) {
      clearJobs();
      generation++;
      positions.clear();
      serial.clear();
      writes.clear();
      dismiss();
      incoming.clear();
      if (!o.demo) {
        try {
          localStorage.removeItem(lastKey);
        } catch {}
        void store.forget().catch(warn);
      }
    } else {
      const id = scope(o.current());
      if (id && !o.demo)
        try {
          localStorage.setItem(lastKey, id);
        } catch {}
      queue();
    }
  }
  button.onclick = () => {
    if (!o.demo)
      try {
        localStorage.setItem(preference, on ? "off" : "on");
      } catch {
        warn();
      }
    set(!on);
    toast(on ? msg("本机保留阅读位置 7 天") : msg("已清除本机阅读位置，收藏仍保留"));
  };
  window.addEventListener("storage", (e) => {
    if (!o.demo && e.key === preference) set(rememberPreference());
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      remember();
      resumeAfterPause = true;
    }
  });
  window.addEventListener("pagehide", () => {
    remember();
    resumeAfterPause = true;
  });
  function sync(changed: boolean, fresh: boolean) {
    const who = identity();
    if (who !== context) {
      reset();
      context = who;
    }
    const id = scope(o.current());
    button.hidden = !who || o.demo;
    button.setAttribute("aria-checked", String(on));
    const switched = active !== id;
    if (switched) {
      clearJobs();
      active = id;
      dismiss();
    }
    if (!id) {
      incoming.clear();
      return;
    }
    if (switched) incoming.clear(recent());
    if (switched && document.hidden) resumeAfterPause = true;
    if (switched && on && !o.demo)
      try {
        localStorage.setItem(lastKey, id);
      } catch {}
    if (!document.hidden && (switched || (fresh && resumeAfterPause))) {
      resumeAfterPause = false;
      void seek(id);
    } else if (!document.hidden && !resumeAfterPause && !busy) {
      const before = incoming.mark();
      incoming.observe(o.current()!.id, o.pinned());
      if (before !== incoming.mark()) {
        atFirst = false;
        drawDivider();
        queue();
      } else if (changed) queue();
    }
    if (changed || switched) drawDivider();
  }
  return {
    store,
    owner,
    scope,
    sync,
    reset,
    clear,
    remember,
    queue,
    dismiss,
    seek,
    moved,
    holding,
    releaseFirst,
    alignFirst,
    unread: () => move(),
    drawDivider,
  };
}
