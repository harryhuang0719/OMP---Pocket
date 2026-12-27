import { codeBlocks, diagramKind } from "../src/diagrams.ts";
import { skillEcho } from "../src/commands.ts";
import type { Row } from "../src/transcript.ts";
import type { Delivery } from "../src/transfer.ts";
import { tables } from "./prose.ts";

export type ResultKind = "diagram" | "table" | "code" | "file";
type Source = { row: Row; prompt: string; turn: number };
export type Result = { title: string; at: number } & (
  | { kind: "file"; file: Delivery; from?: Source }
  | { kind: "diagram" | "table" | "code"; from: Source; block: number; text: string; lang?: string }
);
export type OutputFiles = { files: Delivery[]; origins?: Record<string, string> };

// A turn is local to the loaded window. Never infer a file's source from its
// name or modification time: a verified output key must link it to a reply.
export function collectResults(rows: Row[], outputs?: OutputFiles) {
  const results: Result[] = [];
  const byReply = new Map<string, Delivery[]>();
  for (const file of outputs?.files ?? []) {
    const id = outputs?.origins?.[file.key];
    if (!id) continue;
    const list = byReply.get(id);
    if (list) list.push(file);
    else byReply.set(id, [file]);
  }
  let turn = 0,
    prompt = "";
  for (const row of rows) {
    if (row.role === "phone" || row.role === "mac") {
      turn++;
      prompt = (skillEcho(row.text)?.command ?? row.text).trim().replace(/\s+/g, " ").slice(0, 120);
      continue;
    }
    if (row.role !== "assistant") continue;
    const files = byReply.get(row.id);
    if (!files && !/```|~~~|<svg|\|/.test(row.text)) continue;
    const from = { row, turn, prompt };
    if (files) {
      for (const file of files)
        results.push({ kind: "file", file, from, title: file.name, at: file.modified });
      byReply.delete(row.id);
    }
    const text = row.text.replace(/\r\n?/g, "\n");
    let offset = 0,
      block = 0;
    const grids = (end: number) => {
      if (end <= offset) return;
      for (const table of tables(text.slice(offset, end)))
        results.push({
          kind: "table",
          title: table.header.join(" · "),
          at: row.at,
          from,
          block: block++,
          text: table.source,
        });
    };
    for (const part of codeBlocks(text, 0, true)) {
      grids(part.start);
      offset = part.end;
      if (part.pending) break;
      const diagram = diagramKind(part.name, part.source);
      const lang = part.name.split(/\s+/, 1)[0].toLowerCase().slice(0, 30) || diagram || "text";
      const label =
        diagram === "SVG"
          ? part.source.match(/<title(?:\s[^>]*)?>([^<]{1,160})<\/title>/i)?.[1]
          : diagram
            ? (part.source.match(/^\s*title\s*:?\s+(.+)$/im)?.[1] ??
              part.source.match(/^\s*([a-z][\w-]+)/im)?.[1])
            : lang === "diff" || lang === "patch"
              ? part.source.match(/^\+\+\+ (?:b\/)?([^\t\n]+)/m)?.[1]
              : undefined;
      const title = diagram
        ? [diagram, label].filter(Boolean).join(" · ")
        : label ||
          [part.name || lang, part.source.match(/^\s*([^\n]{1,96})/)?.[1]].filter(Boolean).join(" · ");
      results.push({
        kind: diagram ? "diagram" : "code",
        title: title.slice(0, 160),
        at: row.at,
        from,
        block: block++,
        text: part.source,
        lang,
      });
    }
    grids(text.length);
  }
  for (const file of outputs?.files ?? []) {
    const row = outputs?.origins?.[file.key];
    if (!row || byReply.has(row)) results.push({ kind: "file", file, title: file.name, at: file.modified });
  }
  return results.sort((a, b) => b.at - a.at);
}
