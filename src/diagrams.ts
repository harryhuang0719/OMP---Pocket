// Even 60 all-CJK replies must fit inside the 6 MiB history budget.
export const diagramLimit = 32000;
export type Diagram = "SVG" | "Mermaid";

export function diagramKind(info: string, source: string): Diagram | undefined {
  const lang = info.trim().split(/\s+/, 1)[0].toLowerCase();
  if (lang === "mermaid" || lang === "mmd") return "Mermaid";
  if (lang === "svg" || lang === "image/svg+xml") return "SVG";
  if ((!lang || lang === "xml") && /^\s*(?:<\?xml\s[^?]*\?>\s*)?<svg(?=[\s/>])/.test(source)) return "SVG";
}

// A partial diagram needs room for its closing fence to arrive. Don't raise
// the limit for ordinary conversation, command output or tool receipts.
export function hasDiagramStart(text: string) {
  return /^ {0,3}(?:(?:`{3,}|~{3,})[ \t]*(?:svg|image\/svg\+xml|mermaid|mmd)(?=\s|$)|<svg(?=[\s/>]))/im.test(
    text,
  );
}

// One grammar for the stream, transcript, and /changes. Skip over other code
// fences intact: an SVG in an HTML example isn't a standalone drawing.
export function* codeBlocks(text: string, from = 0, streaming = false) {
  const tokens = /^ {0,3}(?:(`{3,}|~{3,})([^\n]*)|<svg(?=[\s/>]))|<\/svg>[ \t]*$/gm;
  tokens.lastIndex = from;
  let block: { start: number; name: string; fence: string; content: number } | undefined;
  let hit;
  while ((hit = tokens.exec(text))) {
    const fence = hit[1];
    if (block?.fence) {
      if (!fence || fence[0] !== block.fence[0] || fence.length < block.fence.length || hit[2].trim())
        continue;
      yield {
        start: block.start,
        end: tokens.lastIndex,
        name: block.name,
        source: text.slice(block.content, Math.max(block.content, hit.index - 1)),
      };
      block = undefined;
    } else if (fence) {
      block = { start: hit.index, name: hit[2].trim(), fence, content: tokens.lastIndex + 1 };
    } else if (hit[0].startsWith("</svg>")) {
      if (!block) continue;
      yield {
        start: block.start,
        end: tokens.lastIndex,
        name: "svg",
        source: text.slice(block.start, tokens.lastIndex).trim(),
      };
      block = undefined;
    } else if (!block) {
      block = { start: hit.index, name: "svg", fence: "", content: hit.index };
    }
  }
  if (streaming && block)
    yield {
      start: block.start,
      end: text.length,
      name: block.name,
      source: text.slice(block.content),
      pending: true,
    };
}
