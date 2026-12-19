import { msg } from "./locale.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";
import type { Earlier, Row } from "../src/transcript.ts";
import { $, toast } from "./render.ts";
import { readAnchor, restoreAnchor } from "./viewport.ts";

type Pages = { rows: Row[]; more: boolean; clipped: boolean; last: string };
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
    button.hidden = true;
  }
  function active() {
    const r = o.current();
    return !!scope && scope === controller() && r?.id === room && !o.hidden(room);
  }
  function rows(r?: Room) {
    if (!r) return [];
    return active() && r.id === room ? (pages.get(r.id)?.rows ?? r.rows) : r.rows;
  }
  function label() {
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
        pages.delete(id);
        continue;
      }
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
  button.onclick = () => void load();
  // Trigger only on user scroll towards the top; resize, IME and reflow never
  // pull the whole session by themselves. The button also covers a short feed.
  for (const event of ["touchstart", "pointerdown", "wheel", "keydown"])
    feed.addEventListener(
      event,
      () => {
        armed = true;
        prev = feed.scrollTop;
      },
      { passive: true },
    );
  feed.addEventListener(
    "scroll",
    () => {
      const top = feed.scrollTop;
      if (armed && top <= 45 && top < prev && !request) {
        armed = false;
        void load();
      }
      prev = top;
    },
    { passive: true },
  );
  return { sync, reset, rows, load };
}
