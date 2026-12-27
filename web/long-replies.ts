import { replyLimit, replyPartSize } from "../src/reply-parts.ts";
import type { ReplyPart, ReplyRequest } from "../src/reply-parts.ts";
import type { Row } from "../src/transcript.ts";
import type { Room } from "./ui.ts";
import type { Peer } from "./center.ts";
import { el, glyph } from "./render.ts";
import { msg, uiLocale } from "./locale.ts";

type Preview = { source: Row; shown: Row; error?: string };
export type ReplyButton = (row: Row) => HTMLButtonElement;

// The signed compact row remains the source for receipts, bookmarks and
// position pointers. Only the visible conversation gets a local text overlay.
export function longReplies(o: {
  current: () => Room | undefined;
  peer: () => Peer | undefined;
  scope: () => string;
  rows: () => Row[];
  read: (q: ReplyRequest, signal: AbortSignal) => Promise<ReplyPart>;
  repaint: (id: string, button: HTMLButtonElement, expanding: boolean) => void;
}) {
  const previews = new Map<string, Preview>();
  const expanded = new Map<string, Row>();
  let owner = "",
    size = 0;
  let loading: { id: string; job: AbortController; offset: number } | undefined;

  function reset() {
    loading?.job.abort();
    loading = undefined;
    owner = "";
    size = 0;
    previews.clear();
    expanded.clear();
  }
  function grant() {
    const room = o.current(),
      peer = o.peer(),
      scope = o.scope();
    if (!room || room.lab || room.access !== "control" || !peer?.control || !scope) return "";
    return `${room.id}/${room.historyRevision ?? 0}/${peer.id}/${peer.epoch}/${scope}`;
  }
  function forget(id: string) {
    const full = expanded.get(id);
    if (!full) return;
    expanded.delete(id);
    size -= full.text.length;
  }
  function project(rows: Row[]): Row[] {
    if (!previews.size && !rows.some((r) => r.more)) return rows;
    const key = grant();
    if (owner !== key) {
      reset();
      owner = key;
    }
    const present = new Set<string>();
    const view = rows.map((row) => {
      const { more } = row;
      if (!more) return row;
      if (!key || row.role !== "assistant") {
        const { more: _omitted, ...compact } = row;
        return compact;
      }
      present.add(row.id);
      let entry = previews.get(row.id);
      if (
        !entry ||
        entry.source.at !== row.at ||
        entry.source.text !== row.text ||
        entry.source.more?.total !== more.total ||
        entry.source.more.offset !== more.offset
      ) {
        if (loading?.id === row.id) cancel();
        forget(row.id);
        entry = { source: row, shown: { ...row, text: row.text.slice(0, more.offset) } };
        previews.set(row.id, entry);
      }
      return expanded.get(row.id) ?? entry.shown;
    });
    for (const id of previews.keys())
      if (!present.has(id)) {
        forget(id);
        previews.delete(id);
        if (loading?.id === id) {
          loading.job.abort();
          loading = undefined;
        }
      }
    return view;
  }
  function label(button: HTMLButtonElement, id: string, entry: Preview) {
    const total = entry.source.more!.total;
    const progress = loading?.id === id ? loading.offset : 0;
    const full = expanded.has(id);
    const action = progress
      ? msg("取消加载")
      : full
        ? msg("收回全文")
        : entry.error
          ? msg("重试")
          : msg("加载全文");
    const detail = progress
      ? Math.floor((100 * progress) / total) + "%"
      : entry.error || (full ? msg("已加载全文") : total.toLocaleString(uiLocale()) + msg(" 字符"));
    button.dataset.state = progress ? "loading" : full ? "full" : entry.error ? "error" : "preview";
    button.setAttribute("aria-expanded", String(full));
    button.setAttribute("aria-busy", String(!!progress));
    button.firstElementChild!.textContent = action;
    button.lastElementChild!.textContent = detail;
  }
  function refresh(id: string) {
    const entry = previews.get(id);
    if (entry)
      for (const button of document.querySelectorAll<HTMLButtonElement>(
        `button[data-reply-more="${CSS.escape(id)}"]`,
      ))
        label(button, id, entry);
  }
  function cancel() {
    if (!loading) return;
    const { id, job } = loading;
    loading = undefined;
    job.abort();
    refresh(id);
  }
  async function toggle(id: string, button: HTMLButtonElement) {
    const entry = previews.get(id),
      room = o.current(),
      peer = o.peer();
    if (!entry || !room || !peer || !owner || owner !== grant()) return;
    if (loading?.id === id) return cancel();
    if (expanded.has(id)) {
      forget(id);
      o.repaint(id, button, false);
      return;
    }
    cancel();
    const { offset, total } = entry.source.more!;
    const job = new AbortController();
    const valid = () =>
      !job.signal.aborted && loading?.job === job && owner === grant() && previews.get(id) === entry;
    loading = { id, job, offset };
    entry.error = undefined;
    refresh(id);
    const query: ReplyRequest = {
      op: "replyPart",
      room: room.id,
      epoch: peer.epoch,
      scope: o.scope(),
      revision: room.historyRevision ?? 0,
      row: id,
      offset,
    };
    const chunks = [entry.shown.text];
    try {
      if (
        offset !== entry.shown.text.length ||
        offset < 1 ||
        !Number.isSafeInteger(total) ||
        total <= offset ||
        total > replyLimit
      )
        throw Error("historyChanged");
      while (query.offset < total) {
        const part = await o.read({ ...query }, job.signal);
        if (!valid()) return;
        if (
          part?.offset !== query.offset ||
          part.total !== total ||
          typeof part.text !== "string" ||
          !part.text.length ||
          part.text.length > replyPartSize ||
          query.offset + part.text.length > total ||
          (query.offset + part.text.length < total && part.text.length < replyPartSize - 1)
        )
          throw Error("historyChanged");
        chunks.push(part.text);
        query.offset += part.text.length;
        loading.offset = query.offset;
        refresh(id);
      }
      if (
        !valid() ||
        !o.rows().some((r) => r.id === id && r.at === entry.source.at && r.text === entry.source.text)
      )
        return;
      // Never keep expanded text outside the active rights/history window.
      // Bound the current conversation's in-page cache to 1 Mi UTF-16 units.
      while (size + total > 4 * replyLimit) forget(expanded.keys().next().value!);
      expanded.set(id, { ...entry.shown, text: chunks.join("") });
      size += total;
    } catch (e) {
      if (valid())
        entry.error =
          e instanceof Error && ["stale", "closed", "historyChanged", "view", "observer"].includes(e.message)
            ? msg("原文已不可用，请刷新会话。")
            : msg("未加载，已保留预览。");
      return;
    } finally {
      if (loading?.job === job) {
        loading = undefined;
        refresh(id);
      }
    }
    o.repaint(id, button, true);
  }
  const control: ReplyButton = (row) => {
    const button = el("button", "reply-more");
    button.type = "button";
    button.dataset.replyMore = row.id;
    button.append(el("span", ""), glyph("chev"), el("small", ""));
    label(button, row.id, previews.get(row.id)!);
    button.onclick = () => void toggle(row.id, button);
    return button;
  };
  return { project, reset, control };
}
