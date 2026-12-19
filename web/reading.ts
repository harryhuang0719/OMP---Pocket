import { conversation, type Point, type WindowPage } from "../src/reading.ts";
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
  ) => Promise<WindowPage | undefined>;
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
    notice = false,
    marking: { first: string; count: number } | undefined;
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
  function dismiss() {
    marking = undefined;
    divider.remove();
  }
  divider.onclick = dismiss;
  function drawDivider() {
    if (!marking) return;
    const target = node(marking.first);
    if (!target) {
      divider.remove();
      return;
    }
    const n = marking.count;
    divider.textContent = isEnglish()
      ? n + (n === 1 ? " new message" : " new messages")
      : msg("离开后新增 ") + n + msg(" 条消息");
    divider.title = msg("收起未读分界线");
    if (divider.nextElementSibling !== target) target.before(divider);
  }
  function clearJobs() {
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
    const anchor = !o.pinned() ? readAnchor(feed) : undefined;
    const top = anchor ? rows.find((r) => r.id === anchor.id) : seen;
    if (!top || !seen) return;
    const prev = positions.get(id);
    if (
      prev &&
      prev.point.id === top.id &&
      prev.seen?.id === seen.id &&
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
      const last = seen.id === top.id ? point : await pointer(room.id, seen);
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
    if (!id) return;
    positions.delete(id);
    serial.set(id, 1 + (serial.get(id) ?? 0));
    if (!o.demo) void store.forget(id).catch(warn);
  }
  async function find(target: Point, id: string, valid: () => boolean, seen?: Point) {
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
          unread: added.length ? { first: added[0].id, count: added.length } : undefined,
        };
      }
    }
    if (o.demo || !valid() || (o.catalog().version ?? 0) < 17) return;
    return o.locate(target, id, valid, seen);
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
      const result = await find(star?.mark ?? old!.point, id, valid, old?.seen);
      if (!valid()) return;
      if (!result) {
        if (star) toast(msg("原消息已不在可读记录中。"));
        return;
      }
      if (!star) {
        marking = result.unread;
        drawDivider();
        if (old?.following && !marking) {
          o.latest();
          return;
        }
      }
      const target = node(result.anchor);
      if (!target) return;
      revealMatch(target);
      o.setPosition();
      if (star) {
        feed.scrollTop += target.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
        target.classList.add("located");
        window.setTimeout(() => target.classList.remove("located"), 1700);
      } else if (old?.following && divider.isConnected) {
        feed.scrollTop += divider.getBoundingClientRect().top - feed.getBoundingClientRect().top - 10;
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
    if (!id) return;
    if (switched && document.hidden) resumeAfterPause = true;
    if (switched && on && !o.demo)
      try {
        localStorage.setItem(lastKey, id);
      } catch {}
    if (!document.hidden && (switched || (fresh && resumeAfterPause))) {
      resumeAfterPause = false;
      void seek(id);
    } else if (changed) queue();
    if (changed || switched) drawDivider();
  }
  return { store, owner, scope, sync, reset, clear, remember, queue, dismiss, seek };
}
