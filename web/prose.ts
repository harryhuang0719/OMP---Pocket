// A small, non-HTML transcript grammar. Plain text is always the fallback.
// A code block is split off by the renderer before any of these rules run.
type Alignment = "left" | "right" | "center" | "";
type Table = { kind: "grid"; align: Alignment[]; header: string[]; rows: string[][] };
type List = { kind: "list"; items: { text: string; number?: number }[] };
type Text = { kind: "paragraph" | "quote" | "title"; text: string };
export type Block = Table | Text | List;

export function cells(line: string) {
  const result: string[] = [];
  let value = "";
  const input = line.trim();
  let pipes = 0,
    trailing = false;
  for (const match of input.matchAll(/\\[\\|]|`[^`\n]+`|\||[^|`\\]+|./gu)) {
    const part = match[0];
    trailing = part === "|";
    if (trailing) {
      if (match.index !== 0) result.push(value.trim());
      value = "";
      pipes++;
      if (result.length > 48) return;
    } else value += part === "\\|" ? "|" : part;
  }
  if (!pipes) return;
  if (!trailing) result.push(value.trim());
  return result;
}
function readTable(lines: string[], i: number): Table | undefined {
  const line = lines[i],
    rule = lines[i + 1];
  if (!rule || !line.includes("|") || !rule.includes("|") || !/^[\t |:-]+$/.test(rule)) return;
  const header = cells(line),
    columns = cells(rule);
  if (
    !header?.some(Boolean) ||
    !columns ||
    columns.length !== header.length ||
    !columns.every((s) => /^:?-{2,}:?$/.test(s))
  )
    return;
  const align: Alignment[] = columns.map((s) =>
    s.endsWith(":") ? (s.startsWith(":") ? "center" : "right") : s.startsWith(":") ? "left" : "",
  );
  const rows: string[][] = [];
  for (let n = i + 2; n < lines.length; n++) {
    const row = cells(lines[n]);
    // Don't drop malformed values or the next line of terminal output.
    if (!row || row.length !== header.length) break;
    rows.push(row);
  }
  return { kind: "grid", align, header, rows };
}
// Keep escaped pipes, alignment and inline markup intact when a result is
// opened on its own. The caller has already excluded fenced examples.
export function* tables(text: string) {
  if (!text.includes("|") || !text.includes("--")) return;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const table = readTable(lines, i);
    if (!table) continue;
    const end = i + table.rows.length + 2;
    yield { header: table.header, source: lines.slice(i, end).join("\n") };
    i = end - 1;
  }
}
const item = /^ {0,3}(?:[-*+]|\s?(\d{1,6})[.)])[\t ]+(.+)$/;
const heading = /^#{1,6}[\t ]+(.+)$/;
const quote = /^ {0,3}>[\t ]?(.*)$/;
export function blocks(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const result: Block[] = [];
  let plain: string[] = [];
  function flush() {
    if (plain.length) result.push({ kind: "paragraph", text: plain.join("\n") });
    plain = [];
  }
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const table = readTable(lines, i);
    if (table) {
      flush();
      result.push(table);
      i += 2 + table.rows.length;
      continue;
    }
    const h = line.match(heading);
    if (h) {
      flush();
      result.push({ kind: "title", text: h[1] });
      i++;
      continue;
    }
    if (quote.test(line)) {
      flush();
      const values = [];
      while (i < lines.length && quote.test(lines[i])) values.push(lines[i++].replace(quote, "$1"));
      result.push({ kind: "quote", text: values.join("\n") });
      continue;
    }
    const first = line.match(item);
    if (first) {
      flush();
      const items: List["items"] = [];
      while (i < lines.length) {
        const hit = lines[i].match(item);
        if (!hit || !!hit[1] !== !!first[1]) break;
        items.push({ text: hit[2], ...(hit[1] ? { number: Number(hit[1]) } : {}) });
        i++;
      }
      result.push({ kind: "list", items });
      continue;
    }
    plain.push(line);
    i++;
  }
  flush();
  return result;
}
