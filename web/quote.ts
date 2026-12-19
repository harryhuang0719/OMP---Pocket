import { quantity, msg, isEnglish } from "./locale.ts";
import { $ } from "./render.ts";
import type { Sheet } from "./document.ts";

export type CellRange = { top: number; bottom: number; left: number; right: number };
export type Target = { cells?: CellRange; lines?: { start: number; end: number } };
export type Highlight = { where: string; excerpt?: string; target?: Target };
export type ReadingPlace = { index: number; name?: string; zoom: number; left: number; top: number };
export type Spot = { row: number; col: number };
export const column = (col: number) =>
  (col < 26 ? "" : String.fromCharCode(64 + Math.floor(col / 26))) + String.fromCharCode(65 + (col % 26));
const singleLine = (s: string) => s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
export function quoteExcerpt(h: Highlight, limit = 780) {
  const body = h.excerpt?.replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "").trimEnd() ?? "";
  const cut = body.length > limit ? body.slice(0, limit).replace(/[\ud800-\udbff]$/u, "") + "…" : body;
  return cut
    ? cut
        .split("\n")
        .map((s) => "> " + s)
        .join("\n")
    : "";
}
// Scope markers remain in their original wire format for 1.5.0 reviews.
// Only the presentation changes. Worksheet names and quoted cells are data.
export function locationLabel(where: string, file = ""): string {
  if (!isEnglish()) return where;
  const page = /^第 (\d+) 页$/.exec(where);
  if (page) return "Page " + page[1];
  const line = /^第 (\d+)(?:–(\d+))? 行$/.exec(where);
  if (line) return line[2] ? "Lines " + line[1] + "–" + line[2] : "Line " + line[1];
  const sheet = /^工作表「(.*)」( [A-Z]+\d+(?::[A-Z]+\d+)?)?$/.exec(where);
  if (sheet) {
    if (/\.(?:csv|tsv)$/i.test(file)) return sheet[2]?.trim() || "Table";
    return "Sheet “" + sheet[1] + "”" + (sheet[2] ?? "");
  }
  return where === "正文"
    ? "Document"
    : where === "图片"
      ? "Image"
      : where === "最近回复"
        ? "Latest reply"
        : where;
}
export function quote(source: string, h: Highlight, limit = 780) {
  const cut = quoteExcerpt(h, limit);
  const label = [singleLine(source), singleLine(locationLabel(h.where, source))].filter(Boolean).join(" · ");
  return (isEnglish() ? "[Quote · " + label + "]" : "【引用 · " + label + "】") + (cut ? "\n" + cut : "");
}
export function cellHighlight(sheet: Sheet, one: Spot, two: Spot): Highlight {
  const top = Math.min(one.row, two.row),
    bottom = Math.max(one.row, two.row),
    left = Math.min(one.col, two.col),
    right = Math.max(one.col, two.col);
  const rowId = (i: number) => sheet.rowIds?.[i] ?? i + 1;
  const from = column(left) + rowId(top),
    to = column(right) + rowId(bottom);
  const excerpt: string[] = [];
  for (let i = top; i <= bottom && i < top + 12; i++) {
    const values: string[] = [];
    for (let col = left; col <= right && col < left + 10; col++)
      values.push(singleLine(sheet.rows[i]?.[col] ?? "") || "（空）");
    if (right - left >= 10) values.push("…");
    excerpt.push(values.join(" | "));
  }
  if (bottom - top >= 12) excerpt.push("…");
  return {
    where: "工作表「" + sheet.name + "」 " + from + (from === to ? "" : ":" + to),
    excerpt: excerpt.join("\n"),
  };
}

// One tab stop, keyboard navigation and an explicit second tap for a range.
// Use source row numbers for sparse xlsx worksheets, never displayed offsets.
export function wireSheet(grid: HTMLTableElement, sheet: Sheet, change: (h: Highlight) => void) {
  const rows = grid.tBodies[0]?.rows;
  if (!rows?.length) return;
  let first: Spot | undefined,
    done = false;
  let cursor = rows[0].cells[1];
  if (!cursor) return;
  cursor.tabIndex = 0;
  const cell = (node: EventTarget | null) => {
    const td = node instanceof Element ? node.closest("td") : null;
    return td && td.closest("table") === grid ? td : undefined;
  };
  function move(td: HTMLTableCellElement) {
    cursor.tabIndex = -1;
    cursor = td;
    cursor.tabIndex = 0;
  }
  function select(td: HTMLTableCellElement) {
    const point = { row: (td.parentElement as HTMLTableRowElement).sectionRowIndex, col: td.cellIndex - 1 };
    for (const c of grid.querySelectorAll(".cell-pick")) c.classList.remove("cell-pick");
    move(td);
    if (!first || done) {
      first = point;
      done = false;
    } else if (first.row === point.row && first.col === point.col) {
      first = undefined;
      change({ where: "工作表「" + sheet.name + "」" });
      return;
    } else done = true;
    for (let i = Math.min(first.row, point.row); i <= Math.max(first.row, point.row); i++)
      for (let j = Math.min(first.col, point.col); j <= Math.max(first.col, point.col); j++)
        rows[i].cells[j + 1]?.classList.add("cell-pick");
    const h = cellHighlight(sheet, first, point);
    const a = sheet.rowIds?.[first.row] ?? first.row + 1,
      b = sheet.rowIds?.[point.row] ?? point.row + 1;
    h.target = {
      cells: {
        top: Math.min(a, b),
        bottom: Math.max(a, b),
        left: Math.min(first.col, point.col),
        right: Math.max(first.col, point.col),
      },
    };
    change(h);
  }
  grid.onclick = (e) => {
    const target = cell(e.target);
    if (target && document.getSelection()?.isCollapsed !== false) select(target);
  };
  grid.onkeydown = (e) => {
    const target = cell(e.target);
    if (!target) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select(target);
      return;
    }
    const delta = (
      { ArrowRight: [0, 1], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowUp: [-1, 0] } as Record<
        string,
        number[]
      >
    )[e.key];
    if (!delta) return;
    e.preventDefault();
    const pos = target.cellIndex + delta[1];
    if (pos < 1) return;
    const next = rows[(target.parentElement as HTMLTableRowElement).sectionRowIndex + delta[0]]?.cells[pos];
    if (next) {
      move(next);
      next.focus();
      if (e.shiftKey) {
        if (!first) select(target);
        done = false;
        select(next);
      }
    }
  };
  return (range: CellRange) => {
    const at = (id: number, col: number) => {
      const pos = sheet.rowIds ? sheet.rowIds.indexOf(id) : id - 1;
      return pos >= 0 ? rows[pos]?.cells[col + 1] : undefined;
    };
    const start = at(range.top, range.left),
      end = at(range.bottom, range.right);
    if (!start || !end) return false;
    first = undefined;
    done = false;
    select(start);
    if (start !== end) select(end);
    start.scrollIntoView({ block: "center", inline: "center" });
    return true;
  };
}
export function lineHighlight(value: string, begin: number, last: number): Highlight | undefined {
  const all = value.split("\n");
  if (!Number.isInteger(begin) || !Number.isInteger(last) || begin < 1 || last < begin || last > all.length)
    return;
  return {
    where: "第 " + begin + (begin === last ? "" : "–" + last) + " 行",
    excerpt: all.slice(begin - 1, last).join("\n"),
  };
}
export function selectionIn(root: HTMLElement) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(range.startContainer, range.startOffset);
  const value = range.toString().replace(/\n$/, "");
  const from = prefix.toString().split("\n").length;
  return value ? { value, from, to: from + value.split("\n").length - 1 } : undefined;
}
export function linePicker() {
  const dialog = $<HTMLDialogElement>("lineDialog"),
    start = $<HTMLInputElement>("lineStart"),
    end = $<HTMLInputElement>("lineEnd"),
    body = $("lineBody"),
    done = $<HTMLButtonElement>("lineAdd");
  let selectedText = "",
    current: (() => void) | undefined,
    commit: ((q: string) => void) | undefined;
  function clear() {
    selectedText = "";
    current = commit = undefined;
    start.value = end.value = body.textContent = $("lineName").textContent = "";
  }
  function close() {
    dialog.close();
    clear();
  }
  function show(
    label: string,
    value: string,
    range: ReturnType<typeof selectionIn>,
    onpick: (q: string) => void,
    review?: (h: Highlight) => void,
  ) {
    const count = value.split("\n").length;
    $("lineName").textContent = label + " · " + quantity(count, " 行");
    start.max = end.max = String(count);
    start.value = String(range?.from ?? 1);
    end.value = String(Math.min(count, range?.to ?? count));
    $("lineHeading").textContent = review ? msg("批注代码行") : msg("引用代码行");
    done.textContent = review ? msg("写批注") : msg("加入草稿");
    let chosen: Highlight | undefined;
    commit = review
      ? () => {
          if (chosen) review(chosen);
        }
      : onpick;
    current = () => {
      const h = lineHighlight(value, Number(start.value), Number(end.value));
      chosen = h
        ? { ...h, target: { lines: { start: Number(start.value), end: Number(end.value) } } }
        : undefined;
      done.disabled = !h;
      selectedText = h ? quote(label, h) : "";
      body.textContent = selectedText || msg("行号应在 1 到 ") + count + msg(" 之间，结束行不得小于起始行。");
    };
    current();
    dialog.showModal();
  }
  start.oninput = end.oninput = () => current?.();
  $("lineClose").onclick = close;
  done.onclick = () => {
    if (!dialog.open || !commit || done.disabled) return;
    const text = selectedText;
    // The parent validates the original room and generation once more.
    const run = commit;
    if (!text) return;
    close();
    run(text);
  };
  dialog.onclose = () => {
    if (!dialog.open) clear();
  };
  dialog.onkeydown = (e) => e.stopPropagation();
  return { close, show };
}
