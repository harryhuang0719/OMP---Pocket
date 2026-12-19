import { cells } from "./prose.ts";
import { skillEcho } from "../src/commands.ts";
import type { Row } from "../src/transcript.ts";

// The index is ephemeral and only receives the rows that are already in the
// viewer's transcript. Never index a task library, a directory or hidden skill XML.
export type Stop = { id: string; at: number; role: "mac" | "phone" | "assistant"; text: string };
export type Turn = { prompt?: Stop; replies: Stop[] };

export function turnsFor(rows: Row[]) {
  const result: Turn[] = [];
  let turn: Turn | undefined;
  for (const { id, at, role, text } of rows) {
    if (role === "mac" || role === "phone") {
      const echo = skillEcho(text);
      turn = { prompt: { id, at, role, text: echo?.command ?? text }, replies: [] };
      result.push(turn);
    } else if (role === "assistant" && text.trim()) {
      // A page can begin in the middle of a reply. Don't attach that reply
      // to a later prompt. Rebuild the groups when the previous page arrives.
      if (!turn) {
        turn = { replies: [] };
        result.push(turn);
      }
      turn.replies.push({ id, at, role, text });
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
