import { $, el, glyph, hhmm, toast } from "./render.ts";
import { msg, uiLocale } from "./locale.ts";
import { displayTitle, roomRef } from "../src/shared.ts";
import { outlineRow, excerpt } from "./outline.ts";
import { pointer, type Bookmark } from "./reader-store.ts";
import type { reading } from "./reading.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Row } from "../src/transcript.ts";

export function bookmarks(o: {
  demo: boolean;
  reader: ReturnType<typeof reading>;
  current: () => Room | undefined;
  rooms: () => Room[];
  catalog: () => Catalog;
  rows: () => Row[];
  choose: (id: string) => void;
  before: () => void;
  quote: (id: string) => void;
  resume: (ref: string) => void;
}) {
  const panel = $<HTMLDialogElement>("books"),
    list = $("bookList"),
    edit = $("bookEdit"),
    filter = $<HTMLInputElement>("bookFilter"),
    project = $<HTMLSelectElement>("bookProject"),
    text = $<HTMLTextAreaElement>("bookNote"),
    sample = $("bookSample"),
    label = $("bookHint"),
    save = $<HTMLButtonElement>("bookSave"),
    remove = $<HTMLButtonElement>("bookRemove"),
    heading = $("bookTitle");
  const clear = $<HTMLButtonElement>("bookClear");
  const { scope, owner, store } = o.reader;
  let saved: Bookmark[] = [],
    who = "",
    epoch = 0,
    revision = 0,
    loading = false,
    editing: Bookmark | undefined,
    original: Row | undefined,
    writing = false,
    fromList = false,
    signature = "",
    changing = false;
  let pending: { item: Bookmark; until: number } | undefined;
  const live = (item: Bookmark) => o.rooms().find((r) => scope(r) === item.scope);
  const name = (r: Room) => displayTitle(o.catalog().library?.marks[roomRef(r)], r.alias);
  const group = (r: Room) => r.info?.project || (r.info?.kind === "workspace" ? msg("独立工作区") : name(r));
  const keyFor = (s?: Room) => s && scope(s);
  function closed(item: Bookmark) {
    if (!item.ref) return;
    if (item.ref.startsWith("w:")) {
      const entry = o.catalog().archive?.find((e) => "w:" + e.short === item.ref && !e.active);
      if (entry) return { title: entry.alias, project: msg("独立工作区"), action: msg("恢复工作区") };
    } else {
      const entry = o.catalog().desktop?.find((e) => "m:" + e.key === item.ref && e.state === "saved");
      if (entry) return { title: entry.alias, project: entry.project, action: msg("预览历史") };
    }
  }
  const rowById = (id: string) => o.rows().find((r) => r.id === id);
  const get = (id: string) => saved.find((item) => item.scope === keyFor(o.current()) && item.mark.id === id);
  const canUse = () => !!owner() && owner() === who;
  function resetEdit() {
    writing = false;
    editing = original = undefined;
    edit.hidden = true;
    save.disabled = remove.disabled = false;
    text.value = sample.textContent = label.textContent = "";
  }
  let confirmUntil = 0,
    confirmTimer = 0;
  function disarm() {
    window.clearTimeout(confirmTimer);
    confirmUntil = 0;
    clear.textContent = msg("清空本机收藏");
    clear.disabled = false;
    delete clear.dataset.confirm;
  }
  clear.onclick = async () => {
    if (!canUse() || loading || !saved.length || writing) return;
    if (confirmUntil < Date.now()) {
      clear.dataset.confirm = "true";
      clear.textContent = msg("再次点按，移除所有本机收藏");
      confirmUntil = Date.now() + 4500;
      confirmTimer = window.setTimeout(disarm, 4500);
      return;
    }
    const ver = revision;
    const ids = new Set(saved.map((b) => b.id));
    const valid = () => ver === revision && canUse();
    clear.disabled = true;
    try {
      if (!o.demo) await store.removeBatch(ids, valid);
      if (!valid()) return;
      pending = undefined;
      saved = saved.filter((b) => !ids.has(b.id));
      paint();
      render();
      toast(msg("本机收藏已清空"));
    } catch {
      if (valid()) toast(msg("移除失败，请重试。"));
    } finally {
      if (valid()) disarm();
    }
  };
  function blank() {
    panel.classList.remove("from-hold");
    disarm();
    clear.hidden = true;
    resetEdit();
    filter.value = "";
    project.replaceChildren();
    list.replaceChildren();
    $("bookTools").hidden = list.hidden = true;
  }
  function close() {
    if (panel.open) panel.close();
    blank();
  }
  panel.addEventListener("close", () => {
    if (!panel.open) blank();
  });
  function reset() {
    ++revision;
    close();
    saved = [];
    who = signature = "";
    epoch = 0;
    loading = false;
    pending = undefined;
    paint();
  }
  function paint() {
    const picks = new Set(saved.filter((b) => b.scope === scope(o.current())).map((b) => b.mark.id));
    for (const line of $("entries").querySelectorAll<HTMLElement>(".line[data-row]")) {
      line.classList.toggle("bookmarked", picks.has(line.dataset.row!));
    }
    $("dockBooks").classList.toggle(
      "has-books",
      saved.some((b) => !!live(b)),
    );
  }
  function setBusy(value: boolean) {
    writing = value;
    save.disabled = remove.disabled = value;
  }
  function drawer(title: string) {
    o.before();
    heading.textContent = title;
    if (!panel.open) panel.showModal();
  }
  function render() {
    if (!panel.open || !edit.hidden || !canUse()) return;
    const y = list.scrollTop;
    const visible = saved.flatMap((item) => {
      const r = live(item),
        old = r ? undefined : closed(item);
      if (!r && !old) return [];
      return [{ item, r, old, title: r ? name(r) : old!.title, group: r ? group(r) : old!.project }];
    });
    const was = project.value;
    project.replaceChildren(new Option(msg("全部项目"), ""));
    for (const g of [...new Set(visible.map((x) => x.group))].sort()) project.add(new Option(g, g));
    if (was && visible.some((item) => item.group === was)) project.value = was;
    project.hidden = project.length <= 2;
    const q = filter.value.trim().toLowerCase();
    const content = document.createDocumentFragment();
    for (const { item, r, old, title, group: g } of visible) {
      if (project.value && project.value !== g) continue;
      if (q && ![title, g, ...(r ? [item.sample, item.note] : [])].join(" ").toLowerCase().includes(q))
        continue;
      const row = el("div", "book-row");
      const link = el("button", "book-open");
      link.type = "button";
      const stamp = new Date(item.mark.at);
      const day = stamp.toLocaleDateString(uiLocale(), { month: "numeric", day: "numeric" });
      const top = el("span", "book-meta");
      top.append(
        glyph("bookmarkIcon"),
        el("span", "", title),
        el("time", "", day + " " + hhmm(item.mark.at)),
      );
      link.append(top);
      if (r) {
        if (item.note) link.append(el("strong", "book-note", item.note));
        const preview = el("span", "book-excerpt", item.sample);
        link.append(preview);
        link.onclick = () => void jump(item, false);
      } else {
        link.append(el("span", "book-excerpt", old!.action + " · " + msg("接入后查看收藏")));
        link.onclick = () => {
          if (!canUse() || !closed(item)) return;
          pending = { item, until: Date.now() + 90000 };
          close();
          o.resume(item.ref);
        };
      }
      row.append(link);
      if (r) {
        const buttons = el("div", "book-row-actions");
        const cite = el("button", "", msg("引用")),
          change = el("button", "", msg("编辑备注"));
        cite.type = change.type = "button";
        cite.onclick = () => void jump(item, true);
        change.onclick = () => showEdit(item, undefined, true);
        buttons.append(cite, change);
        row.append(buttons);
      }
      content.append(row);
    }
    if (!content.childNodes.length)
      content.append(
        el(
          "p",
          "book-empty",
          loading
            ? msg("读取中…")
            : visible.length
              ? msg("没有匹配的收藏。")
              : saved.length
                ? msg("接入原会话后可查看对应收藏。")
                : msg("长按消息或点「…」收藏提问和回复。"),
        ),
      );
    list.replaceChildren(content);
    list.scrollTop = y;
    clear.hidden = !saved.length || loading || !!filter.value || !!project.value;
  }
  function show(value = "") {
    if (!canUse()) return;
    disarm();
    pending = undefined;
    resetEdit();
    fromList = true;
    filter.value = value;
    $("bookTools").hidden = list.hidden = false;
    drawer(msg("消息收藏"));
    render();
    list.scrollTop = 0;
  }
  async function jump(item: Bookmark, cite: boolean) {
    const r = live(item);
    if (!r || !canUse()) return;
    close();
    if (o.current()?.id !== r.id) o.choose(r.id);
    const id = await o.reader.seek(item.scope, item);
    if (!id || !canUse() || scope(o.current()) !== item.scope) return;
    if (cite) o.quote(id);
    // Remapped native handles can now be used for the on-screen indicator.
    if (id !== item.mark.id) {
      const line = rowById(id);
      if (line && live(item) === r) {
        const mark = await pointer(r.id, line);
        if (!canUse() || !saved.includes(item) || scope(o.current()) !== item.scope) return;
        item.mark = mark;
        paint();
      }
    }
  }
  function showEdit(item: Bookmark, row?: Row, back = false) {
    if (!canUse() || !live(item) || writing) return;
    disarm();
    clear.hidden = true;
    fromList = back;
    original = row;
    editing = item;
    const exists = saved.some((b) => b.id === item.id);
    $("bookTools").hidden = list.hidden = true;
    edit.hidden = false;
    remove.hidden = !exists;
    sample.textContent = item.sample;
    text.value = item.note;
    label.textContent = o.demo ? msg("演示收藏仅保留在本页。") : msg("备注和摘录仅在此设备加密保存。");
    drawer(exists ? msg("编辑收藏") : msg("收藏消息"));
  }
  async function add(row: Row) {
    const room = o.current(),
      key = scope(room),
      ver = revision;
    const line = outlineRow(row);
    if (!room || !key || !line || !canUse()) return;
    if (loading) await ready;
    const mark = await pointer(room.id, row);
    if (!canUse() || ver !== revision || scope(o.current()) !== key || rowById(row.id)?.text !== row.text)
      return;
    const previous =
      get(row.id) ??
      saved.find(
        (b) =>
          b.scope === key && b.mark.at === mark.at && b.mark.stamp === mark.stamp && b.mark.room !== room.id,
      );
    showEdit(
      previous ?? {
        id: crypto.randomUUID(),
        scope: key,
        ref: roomRef(room),
        saved: Date.now(),
        mark,
        sample: excerpt(line.text, "", line.role === "assistant").after || line.text.slice(0, 120),
        note: "",
      },
      row,
    );
  }
  function back() {
    if (editing && fromList) {
      resetEdit();
      heading.textContent = msg("消息收藏");
      $("bookTools").hidden = list.hidden = false;
      render();
    } else close();
  }
  async function write(drop: boolean) {
    const item = editing,
      ver = revision;
    if (!item || !canUse() || writing) return;
    const next = { ...item, note: text.value.trim(), saved: Date.now() };
    const valid = () =>
      ver === revision &&
      canUse() &&
      !!live(item) &&
      (!original || rowById(original.id)?.text === original.text);
    if (!valid()) {
      close();
      return;
    }
    setBusy(true);
    try {
      if (!o.demo) {
        if (drop) await store.remove(item.id);
        else await store.save(who, next, valid);
      }
      if (!valid()) return;
      saved = saved.filter((b) => b.id !== item.id);
      if (!drop) saved.unshift(next);
      setBusy(false);
      paint();
      back();
      toast(drop ? msg("已移除收藏") : msg("已收藏到本机"));
    } catch {
      if (!valid()) return;
      setBusy(false);
      label.textContent = msg("保存失败，请检查本机存储后重试。");
    }
  }
  $("bookClose").onclick = back;
  panel.oncancel = (e) => {
    e.preventDefault();
    back();
  };
  save.onclick = () => void write(false);
  remove.onclick = () => void write(true);
  filter.oninput = project.onchange = () => {
    disarm();
    list.scrollTop = 0;
    render();
  };
  let ready = Promise.resolve();
  function sync(changed: boolean) {
    const device = owner(),
      control = o.catalog().client?.epoch ?? 0;
    if (who !== device || epoch !== control) {
      reset();
      who = device;
      epoch = control;
      if (device && !o.demo) {
        const version = revision;
        loading = true;
        ready = store
          .bookmarks(device)
          .then((items) => {
            if (revision === version && canUse()) saved = items;
          })
          .catch(() => {
            if (version === revision) toast(msg("本机收藏暂时不可用。"));
          })
          .finally(() => {
            if (version === revision) {
              loading = false;
              paint();
              render();
            }
          });
      }
    }
    $("bookInfo").hidden = $("dockBooks").hidden = !device;
    if (!device) return;
    const next = o
      .rooms()
      .map((r) => r.id + ":" + scope(r) + ":" + r.alias)
      .join("/");
    if (changed || next !== signature) {
      if (editing && (!live(editing) || (original && rowById(original.id)?.text !== original.text))) close();
      paint();
      render();
      signature = next;
    }
    if (pending) {
      if (pending.until < Date.now()) pending = undefined;
      else if (scope(o.current()) === pending.item.scope && !changing) {
        const savedItem = pending.item;
        pending = undefined;
        changing = true;
        void jump(savedItem, false).finally(() => {
          changing = false;
        });
      }
    }
  }
  // Keep native selection, links, code and tables available. A moving finger
  // is scrolling, not a request to bookmark the line.
  const root = $("entries");
  let press = 0,
    held: HTMLElement | undefined,
    px = 0,
    py = 0;
  let releaseTimer = 0;
  function release() {
    if (!panel.classList.contains("from-hold")) return;
    window.clearTimeout(releaseTimer);
    releaseTimer = window.setTimeout(() => panel.classList.remove("from-hold"), 85);
  }
  const cancel = () => window.clearTimeout(press);
  for (const evt of ["pointerup", "touchend", "touchcancel"])
    document.addEventListener(evt, release, { capture: true, passive: true });
  panel.addEventListener("selectstart", (event) => {
    if (panel.classList.contains("from-hold")) event.preventDefault();
  });
  root.addEventListener(
    "pointerdown",
    (event) => {
      cancel();
      held = undefined;
      if (event.pointerType !== "touch" || !event.isPrimary || !canUse()) return;
      const hit = event.target as HTMLElement;
      if (hit.closest("a,button:not(.prefix),code,pre,table,input,textarea")) return;
      const target = hit.closest<HTMLElement>(".line[data-row]");
      const row = target && rowById(target.dataset.row!);
      if (!row || !target || !outlineRow(row)) return;
      px = event.clientX;
      py = event.clientY;
      press = window.setTimeout(() => {
        if (!target.isConnected || document.querySelector("dialog[open]")) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return;
        held = target;
        panel.classList.add("from-hold");
        window.clearTimeout(releaseTimer);
        releaseTimer = window.setTimeout(() => panel.classList.remove("from-hold"), 1250);
        void add(row);
      }, 480);
    },
    { passive: true },
  );
  root.addEventListener(
    "pointermove",
    (e) => {
      if (Math.hypot(e.clientX - px, e.clientY - py) > 9) cancel();
    },
    { passive: true },
  );
  for (const name of ["pointercancel", "pointerup", "pointerleave"])
    root.addEventListener(name, cancel, { passive: true });
  root.addEventListener(
    "click",
    (e) => {
      if (held && held.contains(e.target as Node)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      held = undefined;
    },
    true,
  );
  return { show, add, sync, reset, has: (id: string) => !!get(id) };
}
