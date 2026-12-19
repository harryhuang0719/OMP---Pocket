import { expandPrivate, parseLine, skillDraft, skillRequest } from "../src/commands.ts";
import type { PrivateSearch } from "../src/shared.ts";
import type { Row } from "../src/transcript.ts";
import { msg } from "./locale.ts";
import { outlineRow, type Stop } from "./outline.ts";
import { quote } from "./quote.ts";
import { hhmm } from "./render.ts";

// Selection is local to one open outline. Resolve against the authorized
// snapshot at the moment of use. Do not transfer a partial or changed set.
export function orderedSelection(rows: Row[], chosen: ReadonlyMap<string, Stop>): Stop[] | undefined {
  if (!chosen.size) return [];
  const result: Stop[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const pick = chosen.get(row.id);
    if (!pick) continue;
    if (seen.has(row.id) || pick.id !== row.id) return;
    seen.add(row.id);
    const now = outlineRow(row);
    if (!now || now.at !== pick.at || now.role !== pick.role || now.text !== pick.text) return;
    result.push(now);
  }
  if (result.length === chosen.size) return result;
}

export function author(row: Pick<Stop, "role">) {
  return row.role === "assistant" ? msg("OMP 回复") : row.role === "mac" ? msg("Mac 输入") : msg("我的消息");
}
function localDay(at: number) {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

export function citationPlan(rows: Stop[], draft: string, maximum: number, search?: PrivateSearch) {
  const sameDay = rows.every((r) => localDay(r.at) === localDay(rows[0].at));
  const parts = rows.map((r) => ({
    source: author(r),
    where: (sameDay ? "" : localDay(r.at) + " ") + hhmm(r.at),
    excerpt: r.text,
  }));
  const render = (cap: number) => parts.map((p) => quote(p.source, p, cap)).join("\n\n");
  // Copy always has the complete messages, never the shortened composer text.
  const full = render(Infinity);
  function block(reason: string) {
    return { full, insert: "", value: "", shortened: false, reason };
  }
  if (!rows.length) return block("");
  let capacity = maximum;
  if (/^\s*[/／!$^]/u.test(draft)) {
    const cmd = parseLine(expandPrivate(draft, search));
    const request = cmd && skillDraft(draft, search) ? skillRequest(cmd.name, cmd.args) : undefined;
    if (!cmd || !request?.task) return block(msg("请先处理输入框中的命令。"));
    // The host also limits the expanded skill prompt to 2000 characters.
    capacity = Math.min(maximum, maximum + draft.length - request.text.length);
  }
  const head = draft && !draft.endsWith("\n") ? draft + "\n" : draft;
  const left = capacity - head.length;
  let insert = full;
  if (insert.length > left) {
    // A shared ceiling keeps a long reply from crowding out a shorter one.
    // Fit the actual quote delimiters, newlines, and per-message ellipses.
    let lo = 24,
      hi = Math.max(0, left) + 1;
    if (lo >= hi || render(lo).length > left) return block(msg("草稿空间不足。可复制全文，或少选几条。"));
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (render(mid).length <= left) lo = mid;
      else hi = mid;
    }
    insert = render(lo);
  }
  const value = head + insert + (insert.length < left ? "\n" : "");
  return { full, insert, value, shortened: insert !== full, reason: "" };
}
