import { excerpt, outlineRow } from "./outline.ts";
import { testRoomLabel } from "./system-copy.ts";
import { isEnglish, localizedLabels, quantity, msg, uiLocale } from "./locale.ts";
import { $, el, glyph, toast } from "./render.ts";
import { waitsFor, waitWord } from "./brief.ts";
import { displayTitle, roomRef, type Organize, type Match } from "../src/shared.ts";
import type { Transport } from "./downloads.ts";
import type { Catalog, Room } from "./ui.ts";
import type { MacRecord } from "../src/commands.ts";

export const desktopState = localizedLabels({
  live: "在线",
  view: "只读",
  saved: "历史",
  held: "待接入",
  unverified: "待核对",
  missing: "目录缺失",
});
type Item = {
  ref?: string;
  project?: string;
  canEdit?: boolean;
  id: string;
  title: string;
  sub: string;
  icon: string;
  flag: string;
  search: string;
  local?: boolean;
  current?: boolean;
  attention?: boolean;
  count?: number;
  choose: () => void;
  exit?: () => HTMLButtonElement | undefined;
};
type Context = {
  rooms: Room[];
  selected: string;
  catalog: Catalog;
  drafts: Map<string, string>;
  unread: Map<string, number>;
  finished: Set<string>;
  offline: boolean;
  locked: boolean;
  canStart: boolean;
};
const stamp = (r: Room) => r.info?.short || r.id.slice(0, 8);
const fold = (s: string) => s.normalize("NFKC").toLocaleLowerCase();
const date = (value: number) =>
  new Date(value).toLocaleDateString(uiLocale(), { month: "2-digit", day: "2-digit" });

// Order exists for the life of this page only. No titles, directories or drafts are persisted.
export function recent(o: {
  context: () => Context;
  choose: (id: string) => void;
  openUnread: (id: string) => void;
  firstUnread: (id: string) => string | undefined;
  mac: (m: MacRecord) => void;
  exitAction: (r?: Room, d?: MacRecord) => HTMLButtonElement | undefined;
  hasFiles: (id: string) => boolean;
  resume: (short: string) => void;
  create: () => void;
  refresh: () => Promise<void>;
  beforeOpen: () => void;
  send: Transport;
  manage: (change: Organize) => Promise<boolean>;
  canManage: () => boolean;
  demo: boolean;
  locate: (term: string) => void;
}) {
  const dialog = $<HTMLDialogElement>("recent"),
    query = $<HTMLInputElement>("lookup"),
    list = $("recents"),
    add = $<HTMLButtonElement>("quickNew"),
    refresh = $<HTMLButtonElement>("refreshRecent");
  const modes = $("recentModes"),
    edit = $("editRecord"),
    alias = $<HTMLInputElement>("recordAlias");
  let tab = "recent",
    hits: Match[] = [],
    cursor = "",
    busy = false,
    serial = 0,
    summary = "",
    // Sessions that the host has read for this search, and those still to come. An older host does not say.
    read = 0,
    left: number | undefined,
    // Some records could not be read. The search broke off before its end.
    skipped = false,
    failed = false,
    asking: AbortController | undefined,
    editing = "";
  const marks = () => o.context().catalog.library?.marks ?? {};
  function closeEdit() {
    edit.hidden = true;
    editing = "";
    list.hidden = false;
    query.closest<HTMLElement>(".filter")!.hidden = false;
    modes.hidden = !o.canManage();
  }
  function settings(item: Item) {
    const key = item.ref;
    if (!key || !o.canManage()) return;
    editing = key;
    edit.hidden = false;
    list.hidden = true;
    query.closest<HTMLElement>(".filter")!.hidden = true;
    modes.hidden = true;
    $("recordTitle").textContent = item.title;
    alias.value = marks()[key]?.title || "";
    alias.placeholder = msg("显示名称，留空恢复");
    $("recordPin").textContent = marks()[key]?.pinned ? msg("取消置顶") : msg("置顶");
    $("recordArchive").textContent = marks()[key]?.archived ? msg("取消归档") : msg("归档");
    $("recordClose").focus({ preventScroll: true });
  }
  async function save(change: Organize) {
    const before = editing;
    if (!before) return;
    if ((await o.manage(change)) && editing === before) {
      closeEdit();
      draw(true);
      toast(msg("会话列表已更新"));
    }
  }
  $("recordClose").onclick = closeEdit;
  $("recordForm").onsubmit = (e) => {
    e.preventDefault();
    void save({ kind: "title", ref: editing, title: alias.value });
  };
  $("recordPin").onclick = () => void save({ kind: "pin", ref: editing, value: !marks()[editing]?.pinned });
  $("recordArchive").onclick = () =>
    void save({ kind: "archive", ref: editing, value: !marks()[editing]?.archived });
  function invalidate() {
    serial++;
    // The host reads for seconds. It need not go on for a search that nobody waits for.
    asking?.abort();
    asking = undefined;
    busy = false;
    hits = [];
    cursor = "";
    summary = "";
    read = 0;
    left = undefined;
    skipped = failed = false;
  }
  const t = (zh: string, en: string) => (isEnglish() ? en : zh);
  const progress = () =>
    left === undefined
      ? ""
      : t(`已查 ${read}/${read + left} 个会话`, `${read} of ${read + left} sessions read`);
  const searching = () => [msg("正在搜索消息正文…"), progress()].filter(Boolean).join(" ");
  // The host reads for a few seconds with every request. It is asked again without a tap, until a
  // screenful is found or every session is read.
  async function searchBody(more = false) {
    const q = query.value.trim();
    if (busy || !q || !o.canManage()) return;
    const id = ++serial;
    busy = true;
    if (!more) {
      hits = [];
      cursor = "";
      read = 0;
      left = undefined;
      skipped = false;
    }
    failed = false;
    summary = searching();
    const wanted = hits.length + 32,
      mine = (asking = new AbortController());
    draw();
    try {
      for (let round = 0; ; round++) {
        const data = await page(q, mine.signal);
        if (serial !== id || !o.canManage()) return;
        hits.push(...data.matches);
        cursor = data.cursor;
        skipped ||= !!data.omitted;
        if (typeof data.rest === "number") {
          read += data.done ?? 0;
          left = data.rest;
        }
        if (!cursor || hits.length >= wanted || round >= 63 || o.context().offline) break;
        summary = searching();
        draw();
      }
      summary =
        (hits.length
          ? quantity(hits.length, " 条会话")
          : cursor
            ? t("还没有找到。", "Nothing found yet.")
            : left === undefined
              ? t("没有找到。", "Nothing found.")
              : t(`没有找到。已查全部 ${read} 个会话。`, `Nothing found. All ${read} sessions were read.`)) +
        (skipped ? msg(" · 部分记录不可读取") : "");
      if (more) limit += 32;
    } catch (e) {
      if (id === serial) {
        // The host no longer knows where this search was. It can only begin again.
        if ((e as Error)?.message === "stale") cursor = "";
        failed = true;
        summary = msg("搜索未完成。请稍后重试。");
      }
    } finally {
      if (serial === id) {
        busy = false;
        draw();
      }
    }
  }
  async function page(
    q: string,
    signal: AbortSignal,
  ): Promise<{
    matches: Match[];
    cursor: string;
    omitted: number;
    done?: number;
    rest?: number;
  }> {
    return o.demo
      ? {
          matches: o.context().rooms.flatMap((r) => {
            const x = r.rows.find(
              (row) => ["phone", "mac", "assistant"].includes(row.role) && fold(row.text).includes(fold(q)),
            );
            return x
              ? [{ ref: roomRef(r) || "d:" + r.id, preview: x.text.slice(0, 118), role: "user", at: x.at }]
              : [];
          }),
          cursor: "",
          omitted: 0,
        }
      : await o.send({ op: "search", query: q, cursor }, signal);
  }
  function mode(which: string) {
    tab = which;
    invalidate();
    for (const node of modes.querySelectorAll<HTMLButtonElement>("button"))
      node.setAttribute("aria-pressed", String(node.dataset.list === tab));
    query.placeholder = tab === "body" ? msg("输入关键词后回车搜索") : msg("会话、项目或编号");
    limit = 32;
    draw(true);
    if (tab === "body") {
      if (query.value.trim()) void searchBody();
      else query.focus({ preventScroll: true });
    }
  }
  for (const btn of modes.querySelectorAll<HTMLButtonElement>("button"))
    btn.onclick = () => mode(btn.dataset.list!);
  let order: string[] = [],
    limit = 32;
  const touch = (id: string) => {
    if (id) order = [id, ...order.filter((v) => v !== id)].slice(0, 16);
  };
  function activeItem(r: Room, ctx: Context): Item {
    const read = r.access === "view",
      mac = r.info?.kind === "share",
      current = r.id === ctx.selected,
      count = ctx.unread.get(r.id);
    // Only show a local excerpt in the explicitly opened Unread view.
    // Never open an archive or fetch a page to fill in a missing snippet.
    const first = tab === "unread" && count && o.canManage() ? o.firstUnread(r.id) : undefined;
    const line = first && r.rows.find((row) => row.id === first);
    const entry = line && outlineRow(line);
    const snippet = entry && excerpt(entry.text, "", entry.role === "assistant").after.trim();
    const sub =
      snippet ||
      (mac
        ? [r.info?.windowId ? msg("Mac 后台") : "Mac", read ? msg("只读") : msg("原权限"), r.info?.project]
            .filter(Boolean)
            .join(" · ")
        : r.lab
          ? msg("隔离测试")
          : read
            ? msg("Pocket · 只读")
            : msg("隔离 · YOLO"));
    const held = waitWord(r);
    const flag =
      held ||
      (r.stopping
        ? msg("停止中")
        : r.working
          ? msg("运行中")
          : r.queue?.paused
            ? msg("队列暂停")
            : r.queue?.items.length
              ? msg("待发 ") + r.queue.items.length + msg(" 条")
              : ctx.finished.has(r.id)
                ? msg("已结束")
                : ctx.drafts.get(r.id)?.trim() || o.hasFiles(r.id)
                  ? msg("草稿")
                  : ctx.unread.has(r.id)
                    ? msg("新消息")
                    : current
                      ? msg("当前")
                      : msg("就绪"));
    return {
      id: r.id,
      ref: roomRef(r) || (o.demo ? "d:" + r.id : ""),
      project: r.info?.project || (mac ? "Mac" : msg("隔离工作区")),
      canEdit: !read && !r.lab,
      title: testRoomLabel(r),
      sub:
        count &&
        (held ||
          r.working ||
          r.stopping ||
          r.queue?.items.length ||
          ctx.finished.has(r.id) ||
          ctx.drafts.get(r.id)?.trim() ||
          o.hasFiles(r.id))
          ? flag + " · " + sub
          : sub,
      flag,
      count,
      icon: read ? "eye" : mac ? "pc" : "phoneIcon",
      local: true,
      exit: () => o.exitAction(r),
      current,
      attention: !!waitsFor(r) || !!count,
      search: [stamp(r), r.info?.macKey].join(" "),
      choose: () => {
        if (tab === "unread") o.openUnread(r.id);
        else if (r.id !== o.context().selected) o.choose(r.id);
      },
    };
  }
  function draw(reset = false) {
    if (!dialog.open) return;
    const ctx = o.context(),
      target = fold(query.value.trim()),
      top = reset ? 0 : list.scrollTop;
    const previous = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.id
      : "";
    const online = ctx.rooms.slice().sort((a, b) => {
      const rank = (id: string) => {
        const i = order.indexOf(id);
        return i === -1 ? order.length : i;
      };
      return rank(a.id) - rank(b.id);
    });
    const linked = new Set(online.map((r) => r.info?.macKey).filter(Boolean));
    const desk = (ctx.catalog.desktop ?? []).filter((d) => !linked.has(d.key));
    const macItem = (d: MacRecord): Item => ({
      id: "mac:" + d.key,
      ref: "m:" + d.key,
      project: d.project,
      canEdit: d.state === "saved",
      title: d.alias,
      flag: d.windowId ? msg("后台") : desktopState[d.state],
      exit: () => o.exitAction(undefined, d),
      search: d.key,
      icon: {
        live: "pc",
        view: "eye",
        saved: "clock",
        held: "lock",
        unverified: "refreshIcon",
        missing: "folder",
      }[d.state],
      sub: [
        msg("Mac"),
        d.state === "live" || d.state === "saved" ? msg("原权限") : "",
        d.project,
        d.state === "saved" && d.last ? date(d.last) : "",
      ]
        .filter(Boolean)
        .join(" · "),
      choose: () => o.mac(d),
    });
    const archive = (ctx.catalog.archive ?? []).filter((a) => !a.active);
    let groups: [string, Item[]][] = [
      [msg("最近使用"), online.map((r) => activeItem(r, ctx))],
      [msg("Mac 在线"), desk.filter((d) => d.state === "live" || d.state === "view").map(macItem)],
      [
        msg("已保存的 Pocket"),
        archive.map((a) => ({
          id: "saved:" + a.short,
          ref: "w:" + a.short,
          project: msg("隔离工作区"),
          canEdit: true,
          title: a.alias,
          sub: msg("隔离 · YOLO · ") + date(a.last),
          icon: "clock",
          flag: msg("已存"),
          search: a.short,
          choose: () => o.resume(a.short),
        })),
      ],
      [msg("Mac 历史"), desk.filter((d) => d.state !== "live" && d.state !== "view").map(macItem)],
    ];
    const managed = o.canManage();
    const pending = groups[0][1].filter((x) => x.count);
    const tabButton = $<HTMLButtonElement>("unreadTab");
    tabButton.toggleAttribute("data-active", managed && pending.length > 0);
    tabButton.title = msg("查看未读会话");
    tabButton.setAttribute(
      "aria-label",
      managed && pending.length ? msg("未读") + " · " + quantity(pending.length, " 条会话") : msg("未读"),
    );
    if (!managed) {
      if (editing) closeEdit();
      tab = "recent";
      invalidate();
    }
    modes.hidden = !managed || !!editing;
    const all = groups.flatMap((x) => x[1]);
    const get = (item: Item) => (item.ref ? marks()[item.ref] : undefined);
    for (const item of all) item.title = displayTitle(get(item), item.title);
    if (tab === "unread") {
      const visible = pending.filter((x) => !get(x)?.archived);
      const archived = pending.filter((x) => get(x)?.archived);
      groups = [
        [msg("从第一条新消息读起"), visible],
        [msg("已归档"), archived],
      ];
    } else if (tab === "archived") groups = [[msg("已归档"), all.filter((x) => get(x)?.archived)]];
    else if (tab === "body") {
      const rows = hits.flatMap((h) => {
        const item = all.find((x) => x.ref === h.ref);
        return item ? [{ ...item, sub: h.preview, flag: item.flag }] : [];
      });
      groups = [[summary || msg("对话正文"), rows]];
    } else if (tab === "project") {
      const by = new Map<string, Item[]>();
      for (const item of all)
        if (!get(item)?.archived) {
          const label = /^Mac-[a-f0-9]{8}$/.test(item.project ?? "")
            ? msg("Pocket 原生")
            : item.project || msg("其他");
          const a = by.get(label) ?? [];
          a.push(item);
          by.set(label, a);
        }
      groups = [...by].sort(([a], [b]) => a.localeCompare(b, uiLocale()));
    } else {
      const pinned = all.filter((x) => get(x)?.pinned);
      groups = [
        [msg("置顶"), pinned],
        ...groups.map(([k, items]): [string, Item[]] => [
          k,
          items.filter((x) => !get(x)?.archived && !get(x)?.pinned),
        ]),
      ];
    }
    const fragment = document.createDocumentFragment();
    const sample = $("tryUnreadRooms");
    sample.hidden =
      !o.demo || tab !== "unread" || pending.length > 0 || !!target || !!sample.dataset.used || !!editing;
    if (tab === "body") {
      const search = el("button", "body-go", busy ? msg("正在搜索…") : msg("搜索正文"));
      search.type = "button";
      search.disabled = !target || busy;
      search.onclick = () => void searchBody();
      fragment.append(search);
    }
    let total = 0,
      focusTarget: HTMLElement | undefined;
    for (const [label, items] of groups) {
      let first = true;
      for (const item of items) {
        if (
          tab !== "body" &&
          target &&
          !fold([item.title, item.sub, item.flag, item.search].join(" ")).includes(target)
        )
          continue;
        if (++total > limit) continue;
        if (first) {
          fragment.append(el("h3", "", label));
          first = false;
        }
        const b = el("button", "record"),
          caption = el("span", "rcTitle");
        b.type = "button";
        b.dataset.id = item.id;
        b.disabled = ctx.locked || (!item.local && ctx.offline);
        b.setAttribute("aria-current", String(!!item.current));
        caption.append(el("strong", "", item.title), el("small", "", item.sub));
        b.append(glyph(get(item)?.pinned ? "pin" : item.icon), caption);
        if (item.count) {
          const badge = el("span", "message-count", String(item.count));
          badge.setAttribute("aria-label", item.count + msg(" 条新消息"));
          badge.title = item.count + msg(" 条新消息");
          b.setAttribute("aria-label", [item.title, badge.title, item.sub].filter(Boolean).join(" · "));
          b.append(badge);
        } else {
          b.append(el("span", "rcRight" + (item.attention ? " attention" : ""), item.flag));
        }
        if (tab === "unread") b.append(glyph("right"));
        b.onclick = () => {
          dialog.close();
          item.choose();
          if (tab === "body" && item.local) o.locate(query.value.trim());
        };
        if (previous === item.id) focusTarget = b;
        const exit = tab !== "unread" && item.exit?.();
        const editable = tab !== "unread" && managed && item.ref && item.canEdit;
        if (exit || editable) {
          const strip = el("div", "actionPair");
          strip.append(b);
          if (editable) {
            const more = el("button", "recordMore");
            more.type = "button";
            more.setAttribute("aria-label", msg("管理 ") + item.title);
            more.append(glyph("more"));
            more.onclick = () => settings(item);
            strip.append(more);
          }
          if (exit) strip.append(exit);
          fragment.append(strip);
        } else fragment.append(b);
      }
    }
    if (!total)
      fragment.append(
        el(
          "p",
          "no",
          tab === "body"
            ? summary || msg("搜索可查看的用户消息和最终答复。")
            : tab === "unread" && !target
              ? msg("没有未读消息。")
              : tab === "archived"
                ? msg("暂无归档。")
                : target
                  ? msg("无匹配，试试项目名或编号。")
                  : msg("还没有会话。"),
        ),
      );
    // With results in view, a search that broke off still has to say so.
    if (tab === "body" && failed && total) fragment.append(el("p", "no", summary));
    // While it reads on, the results that are there stay in view and this line says how far it is.
    if (tab === "body" && cursor && (total || !busy)) {
      const more = el(
        "button",
        "moreRecords",
        busy ? searching() : [msg("继续搜索"), progress()].filter(Boolean).join(" · "),
      );
      more.disabled = busy;
      more.onclick = () => void searchBody(true);
      fragment.append(more);
    }
    if (total > limit) {
      const more = el("button", "moreRecords", msg("再显示 ") + Math.min(total - limit, 32) + msg(" 条"));
      more.dataset.id = "more";
      more.onclick = () => {
        limit += 32;
        draw();
        list.querySelectorAll<HTMLButtonElement>(".record")[limit - 32]?.focus({ preventScroll: true });
      };
      fragment.append(more);
    }
    list.replaceChildren(fragment);
    list.scrollTop = top;
    focusTarget?.focus({ preventScroll: true });
    add.hidden = !ctx.canStart;
    add.disabled = ctx.offline || ctx.locked;
    refresh.hidden = !ctx.catalog.desktop;
    refresh.disabled = ctx.offline || refresh.getAttribute("aria-busy") === "true";
  }
  function show(term = "", search = false, body = false, unread = false) {
    if (dialog.open || document.querySelector("dialog[open]")) return;
    o.beforeOpen();
    query.value = term;
    limit = 32;
    closeEdit();
    dialog.showModal();
    mode(o.canManage() && unread ? "unread" : body && o.canManage() ? "body" : "recent");
    (search ? query : $("recentClose")).focus({ preventScroll: true });
  }
  query.oninput = () => {
    if (tab === "body") invalidate();
    limit = 32;
    draw(true);
  };
  refresh.onclick = async () => {
    refresh.disabled = true;
    refresh.setAttribute("aria-busy", "true");
    try {
      await o.refresh();
    } finally {
      refresh.setAttribute("aria-busy", "false");
      draw();
    }
  };
  add.onclick = () => {
    dialog.close();
    o.create();
  };
  $("recentClose").onclick = () => dialog.close();
  $("recentOpen").onclick = () => show();
  $("recentSide").onclick = () => show();
  $("showUnread").onclick = () => show("", false, false, true);
  dialog.onclose = () => {
    if (!dialog.open) {
      invalidate();
      closeEdit();
      query.value = "";
      list.replaceChildren();
    }
  };
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  };
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229 || editing) return;
    if (tab === "body" && e.key === "Enter" && document.activeElement === query) {
      e.preventDefault();
      void searchBody();
      return;
    }
    const matches = Array.from(
      list.querySelectorAll<HTMLButtonElement>(".record:not(:disabled),.moreRecords"),
    );
    const i = matches.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Enter" && document.activeElement === query) {
      e.preventDefault();
      matches[0]?.click();
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      if (e.key === "ArrowUp" && i <= 0) query.focus();
      else matches[Math.min(matches.length - 1, i + (e.key === "ArrowUp" ? -1 : 1))]?.focus();
    }
  };
  return {
    show,
    showUnread: () => show("", false, false, true),
    touch,
    draw,
    reset() {
      order = [];
      dialog.close();
      list.replaceChildren();
      query.value = "";
      invalidate();
      closeEdit();
      $("recordTitle").textContent = "";
      alias.value = "";
      alias.placeholder = "";
    },
  };
}
