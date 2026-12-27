import { cells } from "./prose.ts";
import { skillEcho } from "../src/commands.ts";
import type { Row } from "../src/transcript.ts";

// The index is ephemeral and only receives the rows that are already in the
// viewer's transcript. Never index a task library, a directory or hidden skill XML.
export type Stop = {
  id: string;
  at: number;
  role: "mac" | "phone" | "assistant";
  text: string;
  more?: Row["more"];
};
export type Turn = { prompt?: Stop; replies: Stop[] };

export function outlineRow({ id, at, role, text, more }: Row): Stop | undefined {
  if (role === "phone" || role === "mac") return { id, at, role, text: skillEcho(text)?.command ?? text };
  if (role === "assistant" && text.trim()) return { id, at, role, text, ...(more ? { more } : {}) };
}

export function turnsFor(rows: Row[]) {
  const result: Turn[] = [];
  let turn: Turn | undefined;
  for (const raw of rows) {
    const item = outlineRow(raw);
    if (!item) continue;
    if (item.role !== "assistant") {
      turn = { prompt: item, replies: [] };
      result.push(turn);
    } else {
      // A page can begin in the middle of a reply. Don't attach that reply
      // to a later prompt. Rebuild the groups when the previous page arrives.
      if (!turn) {
        turn = { replies: [] };
        result.push(turn);
      }
      turn.replies.push(item);
    }
  }
  return result.reverse();
}

export function filterTurns(turns: Turn[], value: string) {
  const q = value.trim().toLowerCase();
  if (!q) return turns;
  return turns.flatMap(({ prompt, replies }) => {
    const matches = replies.filter((r) => r.text.toLowerCase().includes(q));
    if (prompt?.text.toLowerCase().includes(q)) return [{ prompt, replies }];
    return matches.length ? [{ prompt, replies: matches }] : [];
  });
}

// Keep results short even for pasted logs. A hit near the end of a long reply
// should be visible in the preview, and clipping must not split a surrogate pair.
export function excerpt(text: string, value: string, assistant = false) {
  const q = value.trim(),
    needle = q.toLowerCase();
  // The list needs a readable first sentence. The original Markdown remains
  // untouched in the transcript, draft quote and full-text copy.
  if (assistant && !q) {
    const first = text.trimStart().split("\n", 1)[0].trim();
    if (first.startsWith("|") && first.endsWith("|")) text = cells(first)?.join(" · ") || first;
    else if (first && !first.startsWith("```")) text = first.replace(/^#{1,6}\s+/, "");
  }
  let i = q ? text.toLowerCase().indexOf(needle) : -1;
  // On a matching table row show its cells, not the nearby Markdown separator.
  // Use the renderer’s own cell parser so escaped pipes and inline code survive.
  if (assistant && i >= 0 && !q.includes("\n")) {
    const start = text.lastIndexOf("\n", i) + 1;
    const end = text.indexOf("\n", i);
    const line = text.slice(start, end < 0 ? undefined : end).trim();
    if (line.startsWith("|") && line.endsWith("|")) {
      const row = cells(line);
      const display = row?.join(" · ");
      const at = display?.toLowerCase().indexOf(needle) ?? -1;
      if (display && row && row.length > 1 && at >= 0) {
        text = display;
        i = at;
      }
    }
  }
  let from = i <= 24 ? 0 : i - 14,
    to = Math.min(text.length, from + 132);
  if (from && /[\uDC00-\uDFFF]/.test(text[from])) from--;
  if (to < text.length && /[\uDC00-\uDFFF]/.test(text[to])) to++;
  const clean = (s: string) => s.replace(/\s+/g, " ");
  const begin = i < 0 ? from : i,
    end = i < 0 ? from : Math.min(to, i + q.length);
  return {
    before: (from ? "…" : "") + clean(text.slice(from, begin)),
    hit: clean(text.slice(begin, end)),
    after: clean(text.slice(end, to)) + (to < text.length ? "…" : ""),
  };
}
