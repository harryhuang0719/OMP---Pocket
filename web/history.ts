import { commandResult } from "./system-copy.ts";
import { quantity, msg } from "./locale.ts";
import { el, glyph, line, type Pin, type Row } from "./render.ts";
import type { ReplyButton } from "./long-replies.ts";

type Success = { name: string; duration?: number };
// Only hide known, successful receipts. Mixed, failed or unfamiliar output
// remains verbatim in the timeline, including all user and assistant turns.
function completed(row: Row): Success | undefined {
  if (row.role !== "tool") return;
  const parts = /^([A-Za-z0-9_.:-]{1,64})[ \t]+(?:完成|Done)(?:[ \t]+(<1|\d{1,10})[ \t]+ms)?$/.exec(row.text);
  if (!parts) return;
  return { name: parts[1], duration: parts[2] && parts[2] !== "<1" ? Number(parts[2]) : undefined };
}
export type Batch = { rows: Row[]; summary?: string; time?: string };
export function toolBatches(rows: Row[], collapse = true): Batch[] {
  const out: Batch[] = [];
  for (let i = 0; i < rows.length; ) {
    const start = i;
    const counts = new Map<string, number>();
    let sum: number | undefined = 0;
    while (collapse && i < rows.length) {
      const item = completed(rows[i]);
      if (!item) break;
      counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
      sum = sum === undefined || item.duration === undefined ? undefined : sum + item.duration;
      i++;
    }
    if (i === start) i++;
    if (i - start < 3) {
      for (let k = start; k < i; k++) out.push({ rows: [rows[k]] });
      continue;
    }
    const names = [...counts].slice(0, 3).map(([name, n]) => (n > 1 ? name + " ×" + n : name));
    if (counts.size > 3) names.push("…");
    const time = sum === undefined ? undefined : sum >= 1000 ? (sum / 1000).toFixed(1) + " s" : sum + " ms";
    out.push({ rows: rows.slice(start, i), summary: names.join("  "), time });
  }
  return out;
}

function batchElement(b: Batch, rows: HTMLElement[], expanded: Set<string>) {
  const key = b.rows[0].id,
    node = el("div", "batch");
  node.dataset.batch = key;
  const toggle = el("button", "runFold"),
    name = el("span", "runTitle", b.summary);
  toggle.type = "button";
  const details = el("div", "runBody");
  details.append(...rows);
  toggle.append(glyph("chev"), name, el("span", "runCount", quantity(b.rows.length, " 次")));
  if (b.time) toggle.append(el("span", "runTime", b.time));
  toggle.append(glyph("tick"));
  toggle.title = quantity(b.rows.length, " 次成功调用") + (b.time ? msg(" · 累计 ") + b.time : "");
  const set = (show: boolean) => {
    details.hidden = !show;
    toggle.setAttribute("aria-expanded", String(show));
    toggle.setAttribute(
      "aria-label",
      (show ? msg("折叠") : msg("展开")) + " · " + toggle.title + " · " + b.summary,
    );
  };
  set(expanded.has(key));
  toggle.onclick = () => {
    if (details.hidden) expanded.add(key);
    else expanded.delete(key);
    set(details.hidden);
  };
  node.append(toggle, details);
  return node;
}

// Keep code selection, scroll positions and existing DOM when only the last group grows.
export function reconcile(
  root: HTMLElement,
  rows: Row[],
  expanded: Set<string>,
  collapse: boolean,
  pin?: Pin,
  messages?: (row: Row) => void,
  more?: ReplyButton,
) {
  const old = new Map(
    Array.from(root.querySelectorAll<HTMLElement>(".line[data-row]")).map((n) => [n.dataset.row, n]),
  );
  const groups = new Map(
    Array.from(root.querySelectorAll<HTMLElement>(".batch")).map((n) => [n.dataset.batch, n]),
  );
  let cursor = 0;
  const next = toolBatches(rows, collapse).map((b) => {
    const items = b.rows.map((r) => {
      const previous = rows[cursor++ - 1];
      const found = old.get(r.id);
      if (found && found.dataset.replySize === (r.more ? String(r.text.length) : undefined)) return found;
      if (r.role === "output" && previous?.role === "command")
        return line({ ...r, text: commandResult(previous.text, r.text) }, "", false, pin, messages);
      return line(r, "", false, pin, messages, more);
    });
    if (!b.summary) return items[0];
    const prev = groups.get(b.rows[0].id);
    if (
      prev &&
      prev.querySelector(".runBody")?.childElementCount === items.length &&
      items.every((n) => prev.contains(n))
    )
      return prev;
    return batchElement(b, items, expanded);
  });
  const kept = new Set(next);
  for (const n of Array.from(root.children)) if (!kept.has(n as HTMLElement)) n.remove();
  next.forEach((n, i) => {
    if (root.children[i] !== n) root.insertBefore(n, root.children[i] ?? null);
  });
  for (const id of expanded) if (!rows.some((r) => r.id === id)) expanded.delete(id);
}

export function revealMatch(node: HTMLElement) {
  const body = node.closest<HTMLElement>(".runBody");
  if (body?.hidden) body.parentElement?.querySelector<HTMLButtonElement>(".runFold")?.click();
  node.querySelector<HTMLButtonElement>('.reply-fold[aria-expanded="false"]')?.click();
  for (const code of node.querySelectorAll<HTMLElement>(".codebody[hidden]"))
    code.parentElement?.querySelector<HTMLButtonElement>(".codeFold")?.click();
}
