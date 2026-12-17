import { locationLabel } from "./quote.ts";
import { msg } from "./locale.ts";
import { el } from "./render.ts";
import type { Anchor, Evidence } from "./review-model.ts";

export type Side = "old" | "new" | "both";
const value = (s: string | undefined) => (s === undefined ? "—" : s || msg("（空）"));

function grid(a: Evidence, b: Evidence, side: Side) {
  const table = el("table", "compareGrid"),
    head = table.createTHead().insertRow();
  const left = new Map(a.cells?.map((x) => [x.key, x.value])),
    right = new Map(b.cells?.map((x) => [x.key, x.value]));
  for (const title of [
    msg("位置"),
    ...(side !== "new" ? [msg("原版")] : []),
    ...(side !== "old" ? [msg("新版")] : []),
  ])
    head.append(el("th", "", title));
  const rows = table.createTBody();
  let changed = 0;
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const row = rows.insertRow(),
      before = left.get(key),
      after = right.get(key);
    row.append(el("th", "", key));
    if (side !== "new") row.append(el("td", "", value(before)));
    if (side !== "old") row.append(el("td", "", value(after)));
    if (before !== after) {
      changed++;
      row.className = "diffValue";
      row.cells[0].append(el("span", "", msg("变")));
    }
  }
  const block = el("div", "compareCells");
  const wrap = el("div", "compareScroll");
  wrap.tabIndex = 0;
  wrap.append(table);
  block.append(
    wrap,
    el(
      "small",
      "compareHint",
      (changed ? changed + msg(" 处值有变化") : msg("所示值未变")) +
        (a.clipped || b.clipped ? msg(" · 仅显示部分区域") : "") +
        msg(" · 按地址核对，插行后请检查位置"),
    ),
  );
  return block;
}

function imageOf(e?: Evidence) {
  return e?.image && e.image.length <= 360000 && e.image.startsWith("data:image/jpeg;base64,")
    ? e.image
    : undefined;
}
function frame(label: string, anchor?: Anchor, other?: Anchor) {
  const card = el("section", "comparePage");
  const e = anchor?.proof,
    src = imageOf(e);
  card.append(el("div", "compareLabel", label));
  if (!anchor) {
    card.append(el("p", "compareEmpty", msg("新版暂不可用")));
    return card;
  }
  if (src) {
    const shell = el("div", "comparePhoto");
    const button = el("button", "");
    button.type = "button";
    button.setAttribute("aria-label", label + msg(" · 点击放大"));
    const img = el("img", "");
    img.alt = label + " · " + locationLabel(anchor.mark.where, anchor.file.name);
    img.src = src;
    button.append(img);
    button.onclick = () => {
      const zoom = shell.classList.toggle("magnified");
      button.setAttribute("aria-label", label + (zoom ? msg(" · 恢复大小") : msg(" · 点击放大")));
    };
    shell.append(button);
    card.append(shell);
  }
  const text = e?.text || (!src ? anchor.mark.excerpt : "");
  if (text) {
    const rendered = el("pre", "compareText");
    const otherLines = new Set((other?.proof?.text ?? "").split("\n"));
    const parts = text.split("\n");
    for (const [i, s] of parts.entries()) {
      const v = el("span", other?.proof?.text && s && !otherLines.has(s) ? "changedText" : "", s);
      rendered.append(v);
      if (i !== parts.length - 1) rendered.append("\n");
    }
    if (src) {
      const detail = el("details", "compareWords");
      detail.append(el("summary", "", msg("查看页面文字")), rendered);
      card.append(detail);
    } else card.append(rendered);
  } else if (!src) card.append(el("p", "compareEmpty", msg("此位置没有可比较的预览。")));
  if (e?.kind === "slide")
    card.append(
      el(
        "small",
        "compareHint",
        src ? msg("幻灯片简图 · 图表和版式请核对原件") : msg("仅提取本页正文 · 版式请核对原件"),
      ),
    );
  if (e?.clipped) card.append(el("small", "compareHint", msg("摘录已截短，请核对完整文件。")));
  return card;
}
export function compare(root: HTMLElement, source: Anchor, latest: Anchor | undefined, side: Side) {
  const older = source.proof,
    newer = latest?.proof;
  root.dataset.side = side;
  if (older?.kind === "cells" && newer?.kind === "cells") {
    root.replaceChildren(grid(older, newer, side));
    return;
  }
  const wrap = el("div", "compareFrames");
  if (side !== "new") wrap.append(frame(msg("原版"), source, latest));
  if (side !== "old") wrap.append(frame(msg("新版"), latest, source));
  root.replaceChildren(wrap);
}
