import { delimited, readOffice, type Sheet } from "./document.ts";
import { pdfDocument } from "./media.ts";
import { cellHighlight, column, lineHighlight, type Highlight, type ReadingPlace } from "./quote.ts";
import { canDecode } from "./pixels.ts";
import { slidePage } from "./slide-page.ts";
import { bounded, type Anchor, type Evidence } from "./review-model.ts";

// A page-sized preview at most. Don't serialize the downloaded file or send
// captures to the Mac in the annotations prompt.
function thumbnail(source: HTMLCanvasElement | HTMLImageElement) {
  const w = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const h = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  if (!w || !h) return;
  const canvas = document.createElement("canvas");
  try {
    let scale = Math.min(1, 1550 / Math.max(w, h));
    for (const quality of [0.9, 0.8, 0.72, 0.65]) {
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", quality);
      if (data.startsWith("data:image/jpeg;base64,") && data.length <= 360000) return data;
      scale *= 0.75;
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function cellProof(sheet: Sheet, mark: Highlight) {
  const r = mark.target?.cells;
  if (!r) {
    if (mark.where !== "工作表「" + sheet.name + "」") throw Error("location");
  } else if (r.left < 0 || r.right < r.left || r.right >= 40 || r.top < 1 || r.bottom < r.top)
    throw Error("location");
  const pos = (n: number) => (sheet.rowIds ? sheet.rowIds.indexOf(n) : n - 1);
  const top = r ? pos(r.top) : 0,
    bottom = r ? pos(r.bottom) : sheet.rows.length - 1;
  const cols = Math.max(0, ...sheet.rows.map((x) => x.length));
  const left = r?.left ?? 0,
    right = r?.right ?? cols - 1;
  if (top < 0 || bottom < top || bottom >= sheet.rows.length || !cols || right >= cols)
    throw Error("location");
  const cells: NonNullable<Evidence["cells"]> = [];
  for (let i = top; i <= bottom && i < top + 12; i++) {
    for (let j = left; j <= right && j < left + 10; j++) {
      cells.push({ key: column(j) + (sheet.rowIds?.[i] ?? i + 1), value: sheet.rows[i]?.[j] ?? "" });
    }
  }
  let next = mark;
  if (r) {
    const span = cellHighlight(sheet, { row: top, col: left }, { row: bottom, col: right });
    if (span.where !== mark.where) throw Error("location");
    next = bounded({ ...span, target: mark.target });
  }
  const proof: Evidence = {
    kind: "cells",
    cells,
    clipped: sheet.clipped || bottom - top >= 12 || right - left >= 10,
  };
  return { mark: next, proof };
}
async function pdfPage(file: File, place: ReadingPlace, valid: () => boolean) {
  if (file.size > 24 * 1024 * 1024 || (await file.slice(0, 5).text()) !== "%PDF-") throw Error("page");
  const loading = await pdfDocument(file, valid);
  loading.onPassword = () => void loading.destroy().catch(() => {});
  const canvas = document.createElement("canvas");
  try {
    const doc = await loading.promise;
    if (!valid() || place.index < 0 || place.index >= Math.min(doc.numPages, 2000)) throw Error("location");
    const page = await doc.getPage(place.index + 1);
    const natural = page.getViewport({ scale: 1 });
    const scale = 1550 / Math.max(natural.width, natural.height);
    if (!(scale > 0 && Number.isFinite(scale)) || !valid()) throw Error("page");
    const viewport = page.getViewport({ scale });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport, annotationMode: 0 }).promise;
    const image = thumbnail(canvas);
    if (!image || !valid()) throw Error("page");
    return image;
  } finally {
    canvas.width = canvas.height = 0;
    await loading.destroy().catch(() => {});
  }
}
export async function capture(
  file: File,
  base: Anchor,
  valid: () => boolean,
  canvas?: HTMLCanvasElement,
): Promise<Anchor> {
  const { place } = base;
  let mark = bounded(base.mark),
    proof: Evidence;
  const ext = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  if (!valid()) throw Error("closed");
  if (ext === "pdf") {
    if (mark.where !== "第 " + (place.index + 1) + " 页") throw Error("location");
    const image = (canvas && thumbnail(canvas)) || (await pdfPage(file, place, valid));
    proof = { kind: "page", image };
  } else if (["xlsx", "pptx", "docx", "csv", "tsv"].includes(ext)) {
    if (file.size > 24 * 1024 * 1024 && ext !== "csv" && ext !== "tsv") throw Error("size");
    const limit = 192 * 1024;
    const view =
      ext === "csv" || ext === "tsv"
        ? {
            kind: "sheets" as const,
            sheets: [delimited(await file.slice(0, limit).text(), ext === "csv" ? "," : "\t")],
          }
        : readOffice(new Uint8Array(await file.arrayBuffer()), ext);
    if (view.kind === "sheets") {
      const sheets = view.sheets.filter((s) => s.name === place.name);
      if (sheets.length !== 1) throw Error("location");
      if ((ext === "csv" || ext === "tsv") && file.size > limit) sheets[0].clipped = true;
      ({ mark, proof } = cellProof(sheets[0], mark));
    } else {
      const part = view.parts[place.index];
      const slide = view.kind === "slides";
      if (!part || mark.where !== (slide ? "第 " + (place.index + 1) + " 页" : "正文"))
        throw Error("location");
      const value = part.blocks
        .map((b) => (typeof b === "string" ? b : b.map((row) => row.join(" | ")).join("\n")))
        .join("\n");
      proof = { kind: slide ? "slide" : "text", text: value.slice(0, 6000), clipped: value.length > 6000 };
      if (slide && part.path) {
        const page = await slidePage(new Uint8Array(await file.arrayBuffer()), part.path, valid).catch(
          () => undefined,
        );
        if (page) {
          proof.image = thumbnail(page);
          proof.approximate = true;
          page.width = page.height = 0;
        }
      }
    }
  } else if (
    file.type.startsWith("image/") ||
    ["png", "jpg", "jpeg", "heic", "webp", "gif", "heif", "avif"].includes(ext)
  ) {
    if (!(await canDecode(file))) throw Error("size");
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const image = thumbnail(img);
      if (!image) throw Error("picture");
      proof = { kind: "picture", image };
    } finally {
      URL.revokeObjectURL(url);
    }
  } else {
    const value = await file.slice(0, 192 * 1024).text();
    if (value.includes("\u0000") || ext === "zip") throw Error("format");
    const at = mark.target?.lines;
    const body = at ? lineHighlight(value, at.start, at.end) : { where: "正文", excerpt: value };
    if (!body || body.where !== mark.where) throw Error("location");
    const text = body.excerpt ?? "";
    proof = {
      kind: "text",
      text: text.slice(0, 6000),
      clipped: text.length > 6000 || (!at && file.size > 192 * 1024),
    };
    if (at) mark = bounded({ ...body, target: mark.target });
  }
  if (!valid()) throw Error("closed");
  return { file: base.file, place, mark, proof };
}
