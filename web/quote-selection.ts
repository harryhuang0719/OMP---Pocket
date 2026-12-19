import { $, glyph } from "./render.ts";
import { msg } from "./locale.ts";
import { type Stop, outlineRow } from "./outline.ts";
import { orderedSelection, citationPlan } from "./selection.ts";
import type { Row } from "../src/transcript.ts";
import type { PrivateSearch } from "../src/shared.ts";

export type QuoteAccess = {
  allowed: () => boolean;
  search: () => PrivateSearch | undefined;
  fill: (value: string) => void;
};

export function quoteSelection(
  o: QuoteAccess & {
    rows: () => Row[];
    redraw: () => void;
    close: () => void;
  },
) {
  const sheet = $<HTMLDialogElement>("outlineSheet"),
    toggle = $<HTMLButtonElement>("outlineToggle"),
    actions = $("quoteActions"),
    review = $<HTMLButtonElement>("quoteReview"),
    preview = $<HTMLTextAreaElement>("quotePreview"),
    label = $("quoteCount"),
    insert = $<HTMLButtonElement>("quoteAdd"),
    copy = $<HTMLButtonElement>("quoteCopy"),
    status = $("quoteStatus"),
    editor = $<HTMLTextAreaElement>("input");
  const chosen = new Map<string, Stop>();
  let active = false,
    reviewing = false,
    manual = false,
    revision = 0,
    stale = false;
  let notice = 0,
    countLabel = "";

  function reset() {
    revision++;
    chosen.clear();
    active = reviewing = manual = stale = false;
    window.clearTimeout(notice);
    actions.hidden = preview.hidden = status.hidden = true;
    sheet.classList.remove("choosing", "quote-preview");
    $("outlineName").textContent = msg("对话目录");
    status.textContent = preview.value = label.textContent = "";
    toggle.setAttribute("aria-pressed", "false");
    review.setAttribute("aria-expanded", "false");
  }
  function plan() {
    if (!o.allowed()) return;
    const picked = orderedSelection(o.rows(), chosen);
    if (!picked) {
      chosen.clear();
      revision++;
      reviewing = manual = false;
      stale = true;
      return;
    }
    return citationPlan(picked, editor.value, editor.maxLength, o.search());
  }
  function paint(turnsLabel = countLabel) {
    countLabel = turnsLabel;
    $("outlineCount").textContent = countLabel;
    toggle.hidden = !o.allowed();
    if (toggle.hidden && active) reset();
    sheet.classList.toggle("choosing", active);
    toggle.textContent = active ? msg("取消") : msg("多选");
    toggle.setAttribute("aria-pressed", String(active));
    actions.hidden = !active;
    if (!active) return;
    const result = plan();
    const count = chosen.size;
    if (reviewing) $("outlineCount").textContent = msg("已选 ") + count;
    review.disabled = copy.disabled = !count;
    insert.disabled = !result?.value;
    label.textContent = reviewing ? msg("返回") : msg("已选 ") + count;
    review.setAttribute("aria-expanded", String(reviewing));
    review.setAttribute("aria-label", reviewing ? msg("返回多选") : msg("预览已选消息") + " · " + count);
    insert.textContent = result?.shortened ? msg("引用摘录") : msg("引用到草稿");
    sheet.classList.toggle("quote-preview", reviewing);
    $("outlineName").textContent = reviewing ? msg("引用预览") : msg("对话目录");
    preview.hidden = !reviewing;
    const body = reviewing && result ? (manual ? result.full : result.insert || result.full) : "";
    if (preview.value !== body) preview.value = body;
    const text = manual
      ? msg("请长按文字复制")
      : stale
        ? msg("记录已更新，请重新选择。")
        : result?.reason || (result?.shortened ? msg("草稿仅放摘录，复制保留全文。") : "");
    status.hidden = !text;
    status.textContent = text;
  }
  function begin(id?: string) {
    reset();
    if (o.allowed()) {
      active = true;
      if (id) {
        const raw = o.rows().find((r) => r.id === id);
        const row = raw && outlineRow(raw);
        if (row) chosen.set(row.id, row);
      }
    }
  }
  function style(button: HTMLButtonElement, row: Stop) {
    const on = chosen.has(row.id);
    button.setAttribute("aria-pressed", String(on));
    let circle = button.querySelector<HTMLElement>(".quote-check");
    if (!circle) {
      circle = document.createElement("span");
      circle.className = "quote-check";
      circle.setAttribute("aria-hidden", "true");
      circle.append(glyph("tick"));
      button.prepend(circle);
    }
  }
  function bind(button: HTMLButtonElement, row: Stop, go: () => void) {
    if (!active) {
      button.onclick = go;
      return;
    }
    style(button, row);
    button.onclick = () => {
      if (!active || !o.allowed() || !sheet.open) return;
      revision++;
      stale = false;
      if (chosen.has(row.id)) chosen.delete(row.id);
      else chosen.set(row.id, row);
      style(button, row);
      paint();
    };
  }
  function returnToList() {
    revision++;
    reviewing = manual = false;
    paint();
    review.focus({ preventScroll: true });
  }
  function cancel() {
    if (reviewing) {
      returnToList();
      return true;
    }
    if (!active) return false;
    reset();
    o.redraw();
    toggle.focus({ preventScroll: true });
    return true;
  }
  toggle.onclick = () => {
    if (active) {
      reset();
    } else begin();
    o.redraw();
  };
  review.onclick = () => {
    if (reviewing) return returnToList();
    if (!chosen.size || !plan()) return o.redraw();
    reviewing = true;
    paint();
    preview.scrollTop = 0;
    preview.focus({ preventScroll: true });
  };
  insert.onclick = () => {
    if (!active || !sheet.open) return;
    const result = plan();
    if (!result?.value) return o.redraw();
    o.close();
    o.fill(result.value);
  };
  copy.onclick = async () => {
    if (!active || !sheet.open) return;
    const result = plan();
    if (!result?.full) return o.redraw();
    const token = ++revision;
    try {
      await navigator.clipboard.writeText(result.full);
      if (token !== revision || !sheet.open || !o.allowed()) return;
      window.clearTimeout(notice);
      status.hidden = false;
      status.textContent = msg("已复制");
      notice = window.setTimeout(() => {
        if (active && sheet.open) paint();
      }, 1800);
    } catch {
      if (token !== revision || !sheet.open || !o.allowed()) return;
      reviewing = manual = true;
      paint();
      preview.focus({ preventScroll: true });
      preview.select();
    }
  };
  return { reset, paint, begin, bind, cancel };
}
