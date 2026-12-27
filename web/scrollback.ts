import type { Point, Changes, WindowPage } from "../src/reading.ts";
import { msg } from "./locale.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";
import type { Earlier, Row } from "../src/transcript.ts";
import { $, toast } from "./render.ts";
import { readAnchor, restoreAnchor } from "./viewport.ts";

type Pages = { rows: Row[]; more: boolean; clipped: boolean; last: string; detached?: boolean };
export function scrollback(o: {
  current: () => Room | undefined;
  catalog: () => Catalog;
  rooms: () => Room[];
  online: () => boolean;
  hidden: (id: string) => boolean;
  unpin: () => void;
  paint: () => void;
  keep: () => void;
  send: (q: Auxiliary, signal?: AbortSignal) => Promise<unknown>;
}) {
  const pages = new Map<string, Pages>(),
    feed = $("feed"),
    forward = $<HTMLButtonElement>("loadLater"),
    button = $<HTMLButtonElement>("loadEarlier");
  let scope = "",
    request: AbortController | undefined,
    room = "",
    prev = 0,
    armed = false;
  function controller() {
    const c = o.catalog();
    return c.client?.control && (c.version ?? 0) >= 13 && o.online()
      ? [c.client.id, c.client.epoch].join("/")
      : "";
  }
  function cancel() {
    request?.abort();
    request = undefined;
    prev = 0;
    armed = false;
  }
  function reset() {
    cancel();
    scope = room = "";
    pages.clear();
    button.hidden = forward.hidden = true;
    feed.classList.remove("past-window");
  }
  function active() {
    const r = o.current();
    return !!scope && scope === controller() && r?.id === room && !o.hidden(room);
  }
  function rows(r?: Room) {
    if (!r) return [];
    return active() && r.id === room ? (pages.get(r.id)?.rows ?? r.rows) : r.rows;
  }
  const detached = () => active() && !!pages.get(room)?.detached;
  function label() {
    forward.hidden = !detached();
    forward.disabled = !!request;
    feed.classList.toggle("past-window", !forward.hidden);
    if (!forward.hidden) $("jump").hidden = false;
    const r = o.current(),
      state = pages.get(room);
    const more = state?.more ?? r?.earlier,
      cut = state?.clipped ?? r?.clipped;
    button.hidden = !active() || !r?.rows.length || (!more && !cut);
    button.disabled = !!request || !more;
    button.textContent = request
      ? msg("读取中…")
      : more
        ? msg("加载更早的记录")
        : msg("已到本次可读范围的开头");
  }
  // Capture a page before a rolling 60-row update replaces the row
  // under the reader. A reset or a different grant invalidates that page.
  function beforeSync(next: Room[], catalog: Catalog, pinned: boolean) {
    const old = o.current();
    const grant = (c: Catalog, id: string) => c.library?.reviewScopes?.[id]?.id;
    const prior = o.catalog();
    const sameController =
      catalog.client?.control &&
      prior.client?.control &&
      catalog.client.id === prior.client.id &&
      catalog.client.epoch === prior.client.epoch;
    const sameHistory = (a: Room, b?: Room) =>
      !!b &&
      a.id === b.id &&
      a.historyRevision === b.historyRevision &&
      a.access === b.access &&
      grant(catalog, a.id) === grant(prior, a.id);
    for (const [id] of pages) {
      const before = o.rooms().find((r) => r.id === id);
      if (
        !sameController ||
        !before ||
        !sameHistory(
          before,
          next.find((r) => r.id === id),
        )
      ) {
        if (room === id) cancel();
        pages.delete(id);
      }
    }
    if (
      !old ||
      !sameController ||
      pinned ||
      !active() ||
      !old.rows.length ||
      old.access !== "control" ||
      !grant(prior, old.id) ||
      (catalog.version ?? 0) < 18
    )
      return;
    const live = next.find((r) => r.id === old.id);
    if (!live?.earlier || !sameHistory(old, live) || !live.rows.length || old.rows[0].id === live.rows[0].id)
      return;
    const last = old.rows.at(-1)!.id;
    const p = pages.get(old.id) ?? {
      rows: old.rows.slice(),
      more: !!old.earlier,
      clipped: !!old.clipped,
      last,
    };
    if (!live.rows.some((row) => row.id === p.last)) p.detached = true;
    pages.set(old.id, p);
    while (pages.size > 4) pages.delete(pages.keys().next().value!);
  }
  function sync() {
    const r = o.current(),
      who = controller();
    if (who !== scope) {
      reset();
      scope = who;
    }
    if (room !== r?.id) {
      cancel();
      room = r?.id || "";
    }
    for (const [id, p] of pages) {
      const live = o.rooms().find((s) => s.id === id);
      if (!live?.rows.length || o.hidden(id)) {
        pages.delete(id);
        continue;
      }
      const last = live.rows.at(-1)!.id;
      if (last === p.last) continue;
      const start = live.rows.findIndex((x) => x.id === p.last);
      // Never splice unrelated snapshots after a clear or a missed cursor.
      if (start < 0) {
        if (p.detached) continue;
        pages.delete(id);
        continue;
      }
      p.detached = false;
      p.rows.push(...live.rows.slice(start + 1));
      p.last = last;
      if (p.rows.length > 4096) {
        p.rows = p.rows.slice(-4096);
        p.clipped = true;
        p.more = false;
      }
    }
    label();
  }
  async function load() {
    const r = o.current(),
      before = rows(r)[0]?.id;
    if (!r || !before || !active() || request || button.disabled || button.hidden) return;
    const expected = scope,
      owner = room;
    const c = (request = new AbortController());
    const valid = () =>
      !c.signal.aborted && request === c && expected === scope && owner === room && active();
    if (!pages.has(owner)) {
      pages.set(owner, {
        rows: r.rows.slice(),
        more: !!r.earlier,
        clipped: !!r.clipped,
        last: r.rows.at(-1)!.id,
      });
      while (pages.size > 4) pages.delete(pages.keys().next().value!);
    }
    label();
    try {
      const page = (await o.send(
        { op: "earlier", room: owner, before, epoch: o.catalog().client!.epoch },
        c.signal,
      )) as Earlier;
      if (!valid()) return;
      const p = pages.get(owner);
      if (!p || p.rows[0]?.id !== before) return;
      const old = new Set(p.rows.map((r) => r.id));
      if (
        !Array.isArray(page.rows) ||
        page.rows.some((x) => old.has(x.id)) ||
        (!page.rows.length && page.more)
      )
        throw Error("historyChanged");
      const saved = readAnchor(feed),
        offset = feed.scrollTop,
        height = feed.scrollHeight;
      p.rows.unshift(...page.rows);
      p.more = page.more;
      p.clipped = page.clipped;
      request = undefined;
      o.unpin();
      o.paint();
      if (saved && document.querySelector('#entries [data-row="' + CSS.escape(saved.id) + '"]'))
        restoreAnchor(feed, saved);
      else feed.scrollTop = offset + feed.scrollHeight - height;
      prev = feed.scrollTop;
      armed = false;
      o.keep();
    } catch (e) {
      if (!valid()) return;
      if (e instanceof Error && e.message === "historyChanged") {
        const p = pages.get(owner);
        if (p) {
          p.more = false;
          p.clipped = true;
        }
        toast(msg("记录已变化，保留当前可见内容。"));
      } else toast(msg("更早的记录未加载，点一下重试。"));
    } finally {
      if (request === c) {
        request = undefined;
        label();
      }
    }
  }
  // A seek loads one bounded window. Don't splice the live tail onto a
  // non-contiguous page. Join only at an observed row id, or on "Latest".
  function join(p: Pages) {
    const tail = o.current()?.rows ?? [];
    const index = tail.findIndex((r) => r.id === p.last);
    p.detached = index < 0;
    if (index >= 0) {
      p.rows.push(...tail.slice(index + 1));
      p.last = tail.at(-1)!.id;
    }
  }
  // A discontinuous sync can skip the entire live window. Count from
  // the verified checkpoint without changing pages or fetching any text.
  async function count(
    target: string,
    id: string,
    point: import("../src/reading.ts").CountPoint,
    signal: AbortSignal,
  ) {
    const who = controller();
    const valid = () =>
      !!who &&
      !signal.aborted &&
      who === controller() &&
      o.catalog().library?.reviewScopes?.[target]?.id === id &&
      !o.hidden(target) &&
      o.rooms().some((r) => r.id === target && !r.lab && r.access === "control");
    if (!id || !valid() || (o.catalog().version ?? 0) < ("start" in point ? 19 : 18)) return;
    const result = (await o.send(
      { op: "locate", room: target, scope: id, epoch: o.catalog().client!.epoch, point, mode: "count" },
      signal,
    )) as Changes;
    if (valid()) return result;
  }
  async function locate(
    point: Point | { after: string },
    id: string,
    valid: () => boolean,
    seen?: Point,
    keepPosition = false,
  ) {
    if (!active() || !valid() || !id) return;
    const first = "after" in point ? pages.get(room) : undefined;
    const owner = room,
      who = scope;
    request?.abort();
    const c = (request = new AbortController());
    label();
    try {
      const page = (await o.send(
        {
          op: "locate",
          room,
          scope: id,
          epoch: o.catalog().client!.epoch,
          point,
          ...(seen ? { seen } : {}),
          ...(keepPosition && seen && (o.catalog().version ?? 0) >= 18 ? { mode: "place" as const } : {}),
        },
        c.signal,
      )) as WindowPage;
      if (request !== c || !active() || room !== owner || who !== scope || !valid()) return;
      if (
        !page?.rows?.length ||
        page.rows.length > 40 ||
        page.anchor !== page.rows[0].id ||
        new Set(page.rows.map((r) => r.id)).size !== page.rows.length
      )
        throw Error("historyChanged");
      const last = page.rows.at(-1)!.id;
      if ("after" in point) {
        if (!first?.detached || pages.get(owner) !== first || first.last !== point.after) return;
        const existing = new Set(first.rows.map((r) => r.id));
        if (page.rows.some((r) => existing.has(r.id))) throw Error("historyChanged");
        first.rows.push(...page.rows);
        first.last = last;
        join(first);
        if (first.rows.length > 4096) {
          first.rows = first.rows.slice(-4096);
          first.clipped = true;
          first.more = false;
        }
      } else {
        const p = { rows: page.rows.slice(), last, more: page.more, clipped: page.clipped };
        join(p);
        pages.set(owner, p);
        while (pages.size > 4) pages.delete(pages.keys().next().value!);
      }
      request = undefined;
      o.unpin();
      o.paint();
      armed = false;
      prev = feed.scrollTop;
      o.keep();
      return page;
    } finally {
      if (request === c) request = undefined;
      label();
    }
  }
  function loadNext() {
    const p = pages.get(room),
      owner = room;
    const id = o.catalog().library?.reviewScopes?.[room]?.id;
    if (!p?.detached || request || !id) return;
    void locate({ after: p.last }, id, () => room === owner && detached()).catch(() => {
      if (owner === room && active()) toast(msg("记录已变化，保留当前可见内容。"));
    });
  }
  forward.onclick = loadNext;
  function latest() {
    if (!detached()) return;
    cancel();
    pages.delete(room);
    o.paint();
  }
  button.onclick = () => void load();
  // One page per gesture in either direction. A resize, IME or a
  // programmatic jump must not start walking the entire transcript.
  let forwardIntent = false;
  let dragY: number | undefined;
  function arm(forward = false) {
    armed = true;
    prev = feed.scrollTop;
    forwardIntent = forward;
  }
  feed.addEventListener("pointerdown", () => arm(), { passive: true });
  feed.addEventListener(
    "touchstart",
    (e) => {
      dragY = e.touches[0]?.clientY;
      arm();
    },
    { passive: true },
  );
  feed.addEventListener(
    "touchmove",
    (e) => {
      const y = e.touches[0]?.clientY;
      if (dragY !== undefined && y !== undefined && Math.abs(dragY - y) > 8) forwardIntent = dragY > y;
    },
    { passive: true },
  );
  feed.addEventListener("wheel", (e) => arm(e.deltaY > 0), { passive: true });
  feed.addEventListener("keydown", (e) =>
    arm(e.target === feed && ["PageDown", "End", "ArrowDown", " "].includes(e.key)),
  );
  feed.addEventListener("scrollend", () => {
    // A pending scroll still belongs to the new gesture. WebKit may
    // finish an earlier jump after scrollTop changed but before "scroll".
    if (feed.scrollTop !== prev) return;
    armed = false;
    forwardIntent = false;
  });
  feed.addEventListener(
    "scroll",
    () => {
      const top = feed.scrollTop;
      if (armed && top <= 45 && top < prev && !request) {
        armed = false;
        void load();
      } else if (
        armed &&
        forwardIntent &&
        top > prev &&
        feed.scrollHeight - feed.clientHeight - top <= 70 &&
        detached() &&
        !request
      ) {
        forwardIntent = armed = false;
        loadNext();
      }
      prev = top;
    },
    { passive: true },
  );
  return {
    beforeSync,
    sync,
    reset,
    rows,
    load,
    more: () => !button.hidden && !button.disabled,
    count,
    locate,
    latest,
    detached,
  };
}
