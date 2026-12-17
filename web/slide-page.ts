// Bounded local PowerPoint page preview. Only layout primitives, explicit
// colours and embedded raster images are read. No links, macros, media, fonts,
// scripts or external resources are opened. Exact rendering belongs to Office.
import { extractParts, xml } from "./document.ts";
import { boundedImage } from "./pixels.ts";
const children = (e: Element | undefined, tag: string) =>
  Array.from(e?.children ?? []).filter((p) => p.localName === tag);
const sub = (e: Element | undefined, tag: string) => children(e, tag)[0];
const one = (e: Document | Element | undefined, tag: string) => e?.getElementsByTagNameNS("*", tag)[0];
const num = (e: Element | undefined, a: string, d = 0) => {
  const v = Number(e?.getAttribute(a) ?? d);
  return Number.isFinite(v) && Math.abs(v) < 1e9 ? v : d;
};
const color = (e: Element | undefined, theme: Map<string, string>, fallback: string) => {
  const direct = one(e, "srgbClr")?.getAttribute("val");
  const scheme = one(e, "schemeClr")?.getAttribute("val");
  return direct && /^[a-f0-9]{6}$/i.test(direct) ? "#" + direct : (theme.get(scheme ?? "") ?? fallback);
};
type Bounds = { x: number; y: number; w: number; h: number };
type MapPoint = { left: number; top: number; sx: number; sy: number };
const safe = (s: string) => s.replace(/[\x00-\x08\x0e-\x1f\x7f]/g, "");

export async function slidePage(bytes: Uint8Array, path: string, valid: () => boolean) {
  const tag = /^ppt\/slides\/slide(\d+)\.xml$/.exec(path)?.[1];
  if (!tag) return;
  const files = extractParts(
    bytes,
    new RegExp(
      "^ppt/(?:presentation\\.xml|theme/theme1\\.xml|slides/(?:slide" +
        tag +
        "\\.xml|_rels/slide" +
        tag +
        "\\.xml\\.rels))$",
    ),
  );
  const get = (s: string) => (files[s] ? xml(files[s]) : undefined);
  const doc = get(path),
    tree = one(doc, "spTree");
  if (!doc || !tree) return;
  const size = one(get("ppt/presentation.xml"), "sldSz");
  const width = num(size, "cx", 12192000),
    height = num(size, "cy", 6858000);
  if (width < 1 || height < 1 || width / height > 4 || width / height < 0.35) return;
  const scale = Math.min(1560 / width, 1400 / height);
  const c = document.createElement("canvas");
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const ctx = c.getContext("2d")!;
  const theme = new Map<string, string>([
    ["bg1", "#ffffff"],
    ["tx1", "#172030"],
  ]);
  for (const item of Array.from(one(get("ppt/theme/theme1.xml"), "clrScheme")?.children ?? [])) {
    theme.set(item.localName, color(item, theme, item.localName.startsWith("lt") ? "#ffffff" : "#172030"));
  }
  const refs = new Map<string, string>();
  for (const rel of Array.from(
    get("ppt/slides/_rels/slide" + tag + ".xml.rels")?.documentElement.children ?? [],
  )) {
    const t = rel.getAttribute("Target") ?? "",
      id = rel.getAttribute("Id");
    if (
      id &&
      rel.getAttribute("TargetMode") !== "External" &&
      /^(?:\.\.\/|\/ppt\/)media\/[\w-]+\.(?:jpe?g|png|webp)$/i.test(t)
    ) {
      refs.set(id, t.startsWith("/") ? t.slice(1) : "ppt/" + t.slice(3));
    }
  }
  const images = new Set<string>();
  for (const blip of Array.from(doc.getElementsByTagNameNS("*", "blip")).slice(0, 48)) {
    const target = refs.get(blip.getAttribute("r:embed") ?? "");
    if (target) images.add(target);
  }
  let pics: Record<string, Uint8Array> = {};
  if (images.size)
    try {
      pics = extractParts(
        bytes,
        new RegExp("^(?:" + [...images].map((x) => x.replaceAll(".", "\\.")).join("|") + ")$"),
      );
    } catch {
      /* the text remains available if media exceeds the normal Office limits */
    }
  ctx.fillStyle = color(one(doc, "bgPr"), theme, "#ffffff");
  ctx.fillRect(0, 0, c.width, c.height);
  let remaining = 600,
    painted = 0,
    characters = 48000;
  function text(node: Element, r: Bounds) {
    const paragraphs = children(node, "p");
    const pad = Math.min(6, r.w * 0.05, r.h * 0.08);
    const boxStyle = sub(node, "bodyPr");
    let y = r.y + pad;
    const lines: { body: string; size: number; font: string; color: string; align: CanvasTextAlign }[] = [];
    for (const p of paragraphs) {
      if (characters <= 0 || lines.length > 90) break;
      const rr = one(p, "rPr") ?? one(p, "defRPr") ?? one(p, "endParaRPr");
      const size = Math.max(7, Math.min(165, (num(rr, "sz", 1500) / 100) * 12700 * scale));
      const font = (rr?.getAttribute("b") === "1" ? "bold " : "") + size + "px system-ui, sans-serif";
      const align = sub(p, "pPr")?.getAttribute("algn");
      const body = safe(
        Array.from(p.getElementsByTagNameNS("*", "t"))
          .map((t) => t.textContent)
          .join(""),
      ).slice(0, Math.min(2400, characters));
      characters -= body.length;
      ctx.font = font;
      const push = (line: string) =>
        lines.push({
          body: line,
          size,
          font,
          color: color(sub(rr, "solidFill"), theme, "#172030"),
          align: align === "ctr" ? "center" : align === "r" ? "right" : "left",
        });
      let line = "";
      for (const ch of body) {
        if (line && ctx.measureText(line + ch).width > r.w - 2 * pad) {
          push(line);
          line = "";
          if (lines.length > 90) break;
        }
        line += ch;
      }
      if (line) push(line);
    }
    const spare = Math.max(0, r.h - 2 * pad - lines.reduce((h, l) => h + l.size * 1.18, 0));
    const anchor = boxStyle?.getAttribute("anchor");
    if (anchor === "ctr") y += spare / 2;
    if (anchor === "b") y += spare;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.textBaseline = "top";
    for (const l of lines) {
      ctx.font = l.font;
      ctx.fillStyle = l.color;
      ctx.textAlign = l.align;
      ctx.fillText(l.body, r.x + (l.align === "center" ? r.w / 2 : l.align === "right" ? r.w - pad : pad), y);
      y += l.size * 1.18;
    }
    ctx.restore();
    painted += lines.length;
  }
  function table(tbl: Element, r: Bounds) {
    const rows = children(tbl, "tr").slice(0, 100);
    const heights = rows.map((row) => Math.max(1, num(row, "h", 1)));
    const cols = children(sub(tbl, "tblGrid"), "gridCol").map((x) => Math.max(1, num(x, "w", 1)));
    const ht = heights.reduce((a, b) => a + b, 0),
      wt = cols.reduce((a, b) => a + b, 0);
    let y = r.y;
    for (const [i, row] of rows.entries()) {
      const cells = children(row, "tc").slice(0, 50);
      const h = (r.h * heights[i]) / ht;
      let x = r.x;
      for (const [j, cell] of cells.entries()) {
        const w = r.w * (wt ? (cols[j] ?? 0) / wt : 1 / cells.length);
        ctx.fillStyle = color(one(sub(cell, "tcPr"), "solidFill"), theme, i ? "#ffffff" : "#edf0f4");
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "#c3ccd6";
        ctx.lineWidth = 0.75;
        ctx.strokeRect(x, y, w, h);
        const tx = sub(cell, "txBody");
        if (tx) text(tx, { x, y, w, h });
        x += w;
      }
      y += h;
    }
  }
  async function walk(parent: Element, m: MapPoint, depth: number) {
    if (depth > 8) return;
    for (const sh of Array.from(parent.children)) {
      if (!valid() || --remaining < 0) return;
      const props = sub(sh, "spPr") ?? sub(sh, "grpSpPr");
      const transform = sub(props, "xfrm") ?? sub(sh, "xfrm");
      const off = sub(transform, "off"),
        ext = sub(transform, "ext");
      if (!off || !ext) continue;
      const x = m.left + num(off, "x") * m.sx,
        y = m.top + num(off, "y") * m.sy;
      const w = num(ext, "cx") * m.sx,
        h = num(ext, "cy") * m.sy;
      if (Math.max(Math.abs(x), Math.abs(y), Math.abs(w), Math.abs(h)) > 50000 || w < 0 || h < 0) continue;
      if (sh.localName === "grpSp") {
        const ex = sub(transform, "chExt"),
          of = sub(transform, "chOff");
        const sx = w / num(ex, "cx"),
          sy = h / num(ex, "cy");
        if (sx > 0 && sy > 0 && Number.isFinite(sx + sy))
          await walk(sh, { left: x - num(of, "x") * sx, top: y - num(of, "y") * sy, sx, sy }, depth + 1);
        continue;
      }
      ctx.save();
      const angle = num(transform, "rot") / 60000;
      if (angle) {
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate((angle * Math.PI) / 180);
        ctx.translate(-x - w / 2, -y - h / 2);
      }
      const r = { x, y, w, h };
      const fill = sub(props, "solidFill"),
        ln = sub(props, "ln"),
        tbl = one(sh, "tbl");
      if (fill) {
        ctx.fillStyle = color(fill, theme, "transparent");
        ctx.fillRect(x, y, w, h);
        painted++;
      }
      if (ln && sub(ln, "solidFill")) {
        ctx.strokeStyle = color(ln, theme, "#6b7482");
        ctx.lineWidth = Math.max(0.6, Math.min(30, num(ln, "w", 12700) * scale));
        if (sh.localName === "cxnSp") {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + w, y + h);
          ctx.stroke();
        } else ctx.strokeRect(x, y, w, h);
      }
      if (sh.localName === "pic") {
        const link = refs.get(one(sh, "blip")?.getAttribute("r:embed") ?? "");
        const pic = link && pics[link];
        if (link && pic && boundedImage(pic.subarray(0, 65536))) {
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(pic)], {
              type: "image/" + (link.endsWith(".jpg") ? "jpeg" : link.split(".").at(-1)),
            }),
          );
          try {
            const image = new Image();
            image.src = url;
            await image.decode();
            if (valid()) {
              ctx.drawImage(image, x, y, w, h);
              painted++;
            }
          } catch {
            /* unsupported images are skipped */
          } finally {
            URL.revokeObjectURL(url);
          }
        }
      }
      if (tbl) table(tbl, r);
      const body = sub(sh, "txBody");
      if (body) text(body, r);
      ctx.restore();
    }
  }
  await walk(tree, { left: 0, top: 0, sx: scale, sy: scale }, 0);
  if (valid() && painted) return c;
  c.width = c.height = 0;
}
