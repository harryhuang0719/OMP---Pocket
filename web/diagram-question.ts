import { codeBlocks, diagramKind } from "../src/diagrams.ts";
import type { DiagramMark } from "./diagram-viewer.ts";
import { isEnglish, msg } from "./locale.ts";
import { quote } from "./quote.ts";
import { hhmm, type Row } from "./render.ts";

// Resolve the original fenced source, never a title copied out of the SVG.
// A preview can show just one of several diagrams in the same answer.
export function diagramOrigin(trigger: HTMLButtonElement, row?: Row) {
  if (!row || row.role !== "assistant" || !trigger.isConnected) return;
  const box = trigger.closest<HTMLElement>(".codebox[data-diagram]");
  const source = box?.querySelector("pre")?.textContent;
  if (!box || !source) return;
  const parent = box.closest(".line, article, .article-doc");
  const index = parent?.matches(".line, article")
    ? Array.from(parent.querySelectorAll(".codebox[data-diagram]")).indexOf(box) + 1
    : 0;
  let ordinal = 0;
  let match;
  for (const part of codeBlocks(row.text.replace(/\r\n?/g, "\n"))) {
    const kind = diagramKind(part.name, part.source);
    if (!kind) continue;
    ordinal++;
    if (box.dataset.diagram !== kind || part.source !== source) continue;
    // A standalone preview cannot disambiguate identical repeated figures.
    // The attachment and time still identify the source without guessing.
    if (!index && match) return { kind, ordinal: 0, at: row.at };
    match = { kind, ordinal, at: row.at };
    if (index === ordinal) break;
  }
  return match;
}

export function diagramQuestion(
  origin: { kind: string; ordinal: number; at: number },
  marks: readonly DiagramMark[],
) {
  const en = isEnglish();
  const position = (n: number) => Math.round(n * 1000) / 10 + "%";
  const excerpt = marks
    .map(({ x, y, width, height, note }, i) => {
      const label = en ? `Region ${i + 1}` : `区域 ${i + 1}`;
      const area = `x ${position(x)}–${position(x + width)}, y ${position(y)}–${position(y + height)}`;
      return `${label} (${area})${note.trim() ? ": " + note.trim() : ""}`;
    })
    .join("\n");
  const where = origin.ordinal
    ? (en ? `Diagram ${origin.ordinal}` : `图 ${origin.ordinal}`) + " · " + hhmm(origin.at)
    : hhmm(origin.at);
  const request = marks.some((mark) => mark.note.trim())
    ? msg("请对照附图，按编号逐一回应我的批注。")
    : msg("请解释标注区域的内容及其在整张图中的作用。");
  return quote(origin.kind, { where, excerpt }, 2000) + "\n" + request + "\n";
}
