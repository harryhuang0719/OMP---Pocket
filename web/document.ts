import { msg } from "./locale.ts";
import { Unzip, UnzipInflate, strFromU8 } from "fflate";

export type Sheet = { name: string; rows: string[][]; clipped: boolean; rowIds?: number[] };
export type Part = { path?: string; name: string; blocks: (string | string[][])[] };
export type DocumentView = { kind: "sheets"; sheets: Sheet[] } | { kind: "slides" | "word"; parts: Part[] };
const rowLimit = 300,
  colLimit = 40,
  cellLimit = 600;
export function delimited(text: string, sep: string): Sheet {
  const rows: string[][] = [];
  let row: string[] = [],
    quoted = false,
    field = "",
    clipped = false;
  function cell() {
    if (row.length < colLimit) row.push(field.slice(0, cellLimit));
    else clipped = true;
    field = "";
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (quoted || !field) quoted = !quoted;
      else field += c;
    } else if (!quoted && c === sep) cell();
    else if (!quoted && (c === "\r" || c === "\n")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      cell();
      rows.push(row);
      row = [];
      if (rows.length >= rowLimit) {
        clipped ||= i < text.length - 1;
        break;
      }
    } else if (field.length < cellLimit) field += c;
    else clipped = true;
  }
  if (field || row.length) {
    cell();
    rows.push(row);
  }
  return { rows, name: "数据", clipped };
}
export function xml(data: Uint8Array) {
  const text = strFromU8(data);
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw Error("xml");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw Error("xml");
  return doc;
}
const elements = (node: Document | Element, name: string) =>
  Array.from(node.getElementsByTagNameNS("*", name));
const textOf = (e: Element) =>
  elements(e, "t")
    .map((t) => t.textContent ?? "")
    .join("");
function column(ref: string) {
  const letters = /^([A-Z]+)\d+$/.exec(ref)?.[1] ?? "";
  return [...letters].reduce((v, c) => 26 * v + c.charCodeAt(0) - 64, 0) - 1;
}
// Read selected Office XML parts locally. No markup, remote relationships,
// formulas, VBA, external links, fonts or embedded objects are executed.
export function extractParts(bytes: Uint8Array, key: RegExp) {
  let budget = 16 * 1024 * 1024,
    count = 0,
    entries = 0;
  const files: Record<string, Uint8Array> = Object.create(null);
  const unzip = new Unzip((entry) => {
    if (++entries > 4096) throw Error("limit");
    if (!key.test(entry.name)) return;
    if (++count > 260 || files[entry.name] || (entry.originalSize ?? 0) > 6 * 1024 * 1024)
      throw Error("limit");
    let size = 0;
    const parts: Uint8Array[] = [];
    entry.ondata = (error, part, final) => {
      if (error) throw error;
      size += part.byteLength;
      budget -= part.byteLength;
      if (size > 6 * 1024 * 1024 || budget < 0) throw Error("limit");
      if (part.length) parts.push(part.slice());
      if (final) {
        const combined = new Uint8Array(size);
        let offset = 0;
        for (const p of parts) {
          combined.set(p, offset);
          offset += p.length;
        }
        files[entry.name] = combined;
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  for (let i = 0; i < bytes.length; i += 4096)
    unzip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  return files;
}
export function readOffice(bytes: Uint8Array, ext: string): DocumentView {
  const key =
    ext === "xlsx"
      ? /^xl\/(?:_rels\/workbook\.xml\.rels|workbook\.xml|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/
      : ext === "pptx"
        ? /^ppt\/(?:_rels\/presentation\.xml\.rels|presentation\.xml|slides\/slide\d+\.xml)$/
        : /^word\/document.xml$/;
  const files = extractParts(bytes, key);
  const get = (name: string) => xml(files[name]);
  function parts(prefix: string, docName: string, tag: string, pattern: RegExp) {
    const ordered = new Map<string, string>();
    if (files[prefix + "/" + docName + ".xml"] && files[prefix + "/_rels/" + docName + ".xml.rels"]) {
      const links = new Map(
        elements(get(prefix + "/_rels/" + docName + ".xml.rels"), "Relationship")
          .filter((v) => v.getAttribute("TargetMode") !== "External")
          .map((v) => [v.getAttribute("Id"), v.getAttribute("Target")]),
      );
      for (const entry of elements(get(prefix + "/" + docName + ".xml"), tag)) {
        if (["hidden", "veryHidden"].includes(entry.getAttribute("state") ?? "")) continue;
        const rel =
          entry.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ??
          entry.getAttributeNS("http://purl.oclc.org/ooxml/officeDocument/relationships", "id") ??
          entry.getAttribute("r:id");
        const target = rel ? links.get(rel) : undefined;
        if (!target) continue;
        if (target.includes(":") || target.includes("\\") || target.startsWith("//")) continue;
        const pieces = target.startsWith("/") ? [] : [prefix];
        for (const part of target.split("/")) {
          if (!part || part === ".") continue;
          if (part === "..") {
            if (!pieces.length) throw Error("rel");
            pieces.pop();
          } else pieces.push(part);
        }
        const path = pieces.join("/");
        if (pattern.test(path) && files[path])
          ordered.set(path, (entry.getAttribute("name") || "").slice(0, 80));
      }
    } else {
      for (const path of Object.keys(files)
        .filter((k) => pattern.test(k))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true })))
        ordered.set(path, "");
    }
    if (!ordered.size) throw Error("empty");
    return [...ordered.entries()];
  }
  if (ext === "xlsx") {
    const strings = files["xl/sharedStrings.xml"]
      ? elements(get("xl/sharedStrings.xml"), "si").map(textOf)
      : [];
    const styles = files["xl/styles.xml"] ? get("xl/styles.xml") : undefined;
    const formats = new Map([
      ["9", "0%"],
      ["10", "0.00%"],
    ]);
    if (styles)
      for (const fmt of elements(styles, "numFmt"))
        formats.set(fmt.getAttribute("numFmtId") ?? "", fmt.getAttribute("formatCode") ?? "");
    const xfs = styles
      ? Array.from(elements(styles, "cellXfs")[0]?.children ?? []).map((x) =>
          formats.get(x.getAttribute("numFmtId") ?? ""),
        )
      : [];
    function formatted(text: string, fmt?: string) {
      if (!fmt || !text || !Number.isFinite(Number(text))) return text;
      const positive = fmt.split(";")[0];
      const pct = /^0(?:\.(0{1,6}))?%$/.exec(positive);
      if (pct) return (Number(text) * 100).toFixed(pct[1]?.length ?? 0) + "%";
      if (/^"FY "00\\[AE]$/.test(positive)) return "FY " + text.padStart(2, "0") + positive.at(-1);
      return text;
    }
    let available = 40000;
    const sheets: Sheet[] = [];
    for (const [path, label] of parts("xl", "workbook", "sheet", /^xl\/worksheets\/sheet\d+\.xml$/)) {
      const rowNodes = elements(get(path), "row");
      let clipped = rowNodes.length > rowLimit;
      const rows: string[][] = [],
        rowIds: number[] = [];
      for (const rn of rowNodes.slice(0, rowLimit)) {
        if (rn.getAttribute("hidden") === "1") continue;
        const row: string[] = [];
        for (const c of elements(rn, "c")) {
          const col = c.hasAttribute("r") ? column(c.getAttribute("r")!) : row.length;
          if (col < 0 || col >= colLimit) {
            clipped = true;
            continue;
          }
          const type = c.getAttribute("t");
          const raw = elements(c, "v")[0]?.textContent ?? "";
          const value =
            type === "s"
              ? (strings[Number(raw)] ?? "")
              : type === "inlineStr"
                ? textOf(c)
                : type === "b"
                  ? raw === "1"
                    ? "TRUE"
                    : "FALSE"
                  : raw || (elements(c, "f").length ? "—" : "");
          if (value.length > cellLimit) clipped = true;
          row[col] = (
            !type || type === "n" ? formatted(value, xfs[Number(c.getAttribute("s") ?? 0)]) : value
          ).slice(0, cellLimit);
        }
        if ((available -= Math.max(1, row.length)) < 0) {
          clipped = true;
          break;
        }
        if (row.length) {
          rows.push(row);
          rowIds.push(Number(rn.getAttribute("r")) || rows.length);
        }
      }
      sheets.push({ name: label || "工作表 " + (sheets.length + 1), rows, clipped, rowIds });
      if (available <= 0) break;
    }
    return { kind: "sheets", sheets };
  }
  function extract(d: Document, limit: number) {
    const blocks: Part["blocks"] = [];
    const stack: Element[] = [d.documentElement];
    while (stack.length && limit > 0 && blocks.length < 1200) {
      const n = stack.pop()!;
      if (n.localName === "tbl") {
        const grid = elements(n, "tr")
          .slice(0, 140)
          .map((row) =>
            elements(row, "tc")
              .slice(0, 40)
              .map((cell) => elements(cell, "p").map(textOf).join(" ").trim().slice(0, 500)),
          );
        for (const row of grid) for (const value of row) limit -= 1 + value.length;
        if (grid.length) blocks.push(grid);
      } else if (n.localName === "p") {
        const label = textOf(n).trim().slice(0, limit);
        if (label) {
          blocks.push(label);
          limit -= label.length;
        }
      } else for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
    }
    if (stack.length) blocks.push(msg("… 其余内容请保存原件查看。"));
    return blocks;
  }
  if (ext === "pptx") {
    const pages = parts("ppt", "presentation", "sldId", /^ppt\/slides\/slide\d+\.xml$/);
    return {
      kind: "slides",
      parts: pages.map(([path], i) => ({
        path,
        name: "第 " + (i + 1) + " 页",
        blocks: extract(get(path), 16000),
      })),
    };
  }
  const blocks = extract(get("word/document.xml"), 120000);
  if (!blocks.length) throw Error("empty");
  return { kind: "word", parts: [{ name: "正文", blocks }] };
}
