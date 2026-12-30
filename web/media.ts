import { msg } from "./locale.ts";
import { $, el, glyph, formatText, paintCode, tableScroll } from "./render.ts";
import { delimited, readOffice, type DocumentView, type Sheet } from "./document.ts";
import {
  column,
  wireSheet,
  lineHighlight,
  type CellRange,
  type Highlight,
  type ReadingPlace,
} from "./quote.ts";
import { canDecode } from "./pixels.ts";
import { programFile } from "./program.ts";
function button(name: string, icon: string, run: () => void) {
  const b = el("button", "");
  b.type = "button";
  b.title = name;
  b.setAttribute("aria-label", name);
  b.append(glyph(icon));
  b.onclick = run;
  return b;
}
function table(s: Sheet, change: (h: Highlight) => void, select: (fn: ReturnType<typeof wireSheet>) => void) {
  const box = el("div", "sheet-page"),
    n = el("table", "sheet-grid");
  const cols = Math.min(40, Math.max(0, ...s.rows.map((r) => r.length)));
  if (!cols) return el("p", "empty-ref", msg("当前工作表没有可见数据。"));
  const head = n.createTHead().insertRow();
  head.append(el("th", "", "#"));
  for (let i = 0; i < cols; i++) head.append(el("th", "", column(i)));
  const body = n.createTBody();
  s.rows.forEach((r, i) => {
    const row = body.insertRow();
    row.append(el("th", "", String(s.rowIds?.[i] ?? i + 1)));
    for (let j = 0; j < cols; j++) {
      const value = r[j] ?? "";
      const cell = el("td", /^[+\-—]?[\d,.]+%?$/.test(value) ? "numeric" : "", value);
      row.append(cell);
    }
  });
  if (s.clipped) box.append(el("p", "file-note", msg("显示部分数据，完整内容请保存原件。")));
  select(wireSheet(n, s, change));
  box.append(n);
  return box;
}
export async function pdfDocument(file: File, ok: () => boolean) {
  const resolvePdf = (name: string) => new URL("/" + name, location.origin).href;
  const lib = await import(new URL(programFile("pdf.min.mjs"), location.origin).href);
  if (!ok()) throw Error("closed");
  lib.GlobalWorkerOptions.workerSrc = new URL(programFile("pdf.worker.min.mjs"), location.origin).href;
  const bytes = await file.arrayBuffer();
  if (!ok()) throw Error("closed");
  return lib.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    enableXfa: false,
    useWasm: false,
    enableHWA: false,
    disableFontFace: false,
    useSystemFonts: true,
    useWorkerFetch: false,
    cMapPacked: true,
    cMapUrl: resolvePdf("pdf/cmaps/"),
    standardFontDataUrl: resolvePdf("pdf/standard_fonts/"),
    maxImageSize: 24_000_000,
    canvasMaxAreaInBytes: 32000000,
  });
}

export function reader(
  body: HTMLElement,
  valid: () => boolean,
  change: (h?: Highlight) => void,
  saved?: ReadingPlace,
  controls?: { pages: HTMLElement; scroll: HTMLElement },
) {
  let selectCells: ((range: CellRange) => boolean) | undefined;
  let index = saved?.index ?? 0,
    zoomLevel = saved?.zoom ?? 1,
    sheetName = saved?.name,
    initial = true;
  const restore = () => {
    if (!initial) return;
    initial = false;
    if (!saved) return;
    const v = index;
    requestAnimationFrame(() => {
      if (ok() && v === index) {
        scroll.scrollLeft = saved.left;
        scroll.scrollTop = saved.top;
      }
    });
  };
  const pages = controls?.pages ?? $("refPages"),
    scroll = controls?.scroll ?? $("refScroll");
  let dispose = () => {},
    done = false,
    copyText = "",
    pageRevision = 0;
  const ok = () => !done && valid();
  function close() {
    done = true;
    pageRevision++;
    dispose();
    dispose = () => {};
  }
  function pager(
    count: number,
    show: (i: number) => void | Promise<void | false>,
    labels?: string[],
    zoom?: () => void,
  ) {
    const ctrl = el("select", "reader-select");
    ctrl.setAttribute("aria-label", labels ? msg("选择工作表") : msg("跳到指定页"));
    const set = (at: number) => {
      index = Math.max(0, Math.min(count - 1, at));
      prev.disabled = index === 0;
      next.disabled = index === count - 1;
      ctrl.value = String(index);
      sheetName = labels?.[index];
      change();
      scroll.scrollTop = scroll.scrollLeft = 0;
      return show(index);
    };
    const prev = button(msg("上一页"), "right", () => set(index - 1));
    prev.className = "previous";
    const next = button(msg("下一页"), "right", () => set(index + 1));
    for (let i = 0; i < count; i++) ctrl.append(new Option(labels?.[i] ?? i + 1 + " / " + count, String(i)));
    ctrl.onchange = () => set(Number(ctrl.value));
    pages.replaceChildren(prev, ctrl, next);
    if (zoom) {
      const plus = el("button", "zoom-page", msg("放大"));
      plus.type = "button";
      plus.onclick = () => {
        zoom();
        set(index);
        plus.textContent = zoomLevel === 1 ? msg("放大") : msg("适应");
      };
      pages.append(plus);
    }
    pages.hidden = !zoom && count < 2;
    const named = saved?.name ? labels?.indexOf(saved.name) : -1;
    return set(named !== undefined && named >= 0 ? named : (saved?.index ?? 0));
  }
  function content(view: DocumentView) {
    if (view.kind === "sheets") {
      pager(
        view.sheets.length,
        (i) => {
          const sheet = view.sheets[i];
          selectCells = undefined;
          body.replaceChildren(
            table(
              sheet,
              (h) => {
                if (ok() && index === i) change(h);
              },
              (fn) => {
                selectCells = fn;
              },
            ),
          );
          change({ where: "工作表「" + sheet.name + "」" });
          restore();
        },
        view.sheets.map((x) => x.name),
      );
    } else {
      pager(view.parts.length, (i) => {
        const p = view.parts[i];
        const note = el(
          "p",
          "file-note",
          view.kind === "slides" ? msg("幻灯片文字 · 版式请查看原件") : msg("文档正文 · 版式请查看原件"),
        );
        const node = el("div", "text word-view");
        if (!p.blocks.length) node.textContent = msg("此页没有可提取的正文。");
        for (const [index, chunk] of p.blocks.entries()) {
          if (typeof chunk === "string")
            node.append(el(index === 0 && view.kind === "slides" ? "strong" : "p", "", chunk));
          else {
            const grid = el("table", "output-grid wide");
            for (const [i, row] of chunk.entries()) {
              const tr = grid.insertRow();
              for (const value of row)
                tr.append(el(i === 0 ? "th" : "td", /^[\d,.-]+%?$/.test(value) ? "align-right" : "", value));
            }
            node.append(tableScroll(grid));
          }
        }
        body.replaceChildren(note, node);
        change({ where: view.kind === "slides" ? "第 " + (i + 1) + " 页" : "正文" });
        restore();
      });
    }
  }
  async function pdf(file: File) {
    const loading = await pdfDocument(file, ok);
    let render: any,
      obs: ResizeObserver | undefined,
      timer = 0,
      canvas: HTMLCanvasElement | undefined;
    dispose = () => {
      clearTimeout(timer);
      obs?.disconnect();
      render?.cancel();
      void loading.destroy().catch(() => {});
      if (canvas) {
        canvas.width = canvas.height = 0;
      }
    };
    loading.onPassword = () => {
      if (ok()) body.textContent = msg("此 PDF 需要密码，请保存原件后打开。");
      void loading.destroy().catch(() => {});
    };
    const doc = await loading.promise;
    if (!ok()) return;
    let ratio = zoomLevel,
      active = 0,
      prior = 0;
    async function draw(i: number) {
      if (!ok()) return;
      const stamp = ++pageRevision;
      active = i;
      render?.cancel();
      const page = await doc.getPage(i + 1);
      if (!ok() || stamp !== pageRevision) {
        page.cleanup();
        return;
      }
      const initial = page.getViewport({ scale: 1 });
      const w = Math.max(120, scroll.clientWidth - 18);
      const base = (w * ratio) / initial.width;
      const factor = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt(3600000 / (base * base * initial.width * initial.height)),
        5400 / (base * initial.height),
      );
      if (!Number.isFinite(factor) || factor <= 0) throw Error("page");
      const vp = page.getViewport({ scale: base * factor });
      if (canvas) {
        const place = el("div", "pdf-loading");
        place.style.width = Math.round(w * ratio) + "px";
        place.style.height = Math.round(vp.height / factor) + "px";
        place.setAttribute("aria-label", msg("重新绘制第 ") + (i + 1) + msg(" 页"));
        canvas.replaceWith(place);
        canvas.width = canvas.height = 0;
        canvas = undefined;
      }
      const next = el("canvas", "pdf-page");
      next.width = Math.ceil(vp.width);
      next.height = Math.ceil(vp.height);
      next.style.width = Math.round(w * ratio) + "px";
      next.setAttribute("aria-label", msg("第 ") + (i + 1) + msg(" 页，共 ") + doc.numPages + msg(" 页"));
      try {
        const job = page.render({ canvas: next, viewport: vp, annotationMode: 0 });
        render = job;
        await job.promise;
        if (!ok() || stamp !== pageRevision) return;
        body.replaceChildren(next);
        canvas = next;
        change({ where: "第 " + (i + 1) + " 页" });
        restore();
      } catch (e) {
        if (ok() && stamp === pageRevision && !String(e).includes("cancel")) throw e;
      } finally {
        if (next !== canvas) next.width = next.height = 0;
        page.cleanup();
      }
    }
    function run(i: number) {
      return draw(i).catch(() => {
        if (ok()) body.textContent = msg("这一页无法显示，可翻页或保存原件。");
        return false as const;
      });
    }
    const initialPage = await pager(
      Math.min(2000, doc.numPages),
      run,
      undefined,
      () => (zoomLevel = ratio = ratio === 1 ? 1.9 : 1),
    );
    if (initialPage === false || !ok()) return false;
    prior = scroll.clientWidth;
    obs = new ResizeObserver(() => {
      if (!ok() || !scroll.clientWidth || Math.abs(scroll.clientWidth - prior) < 3) return;
      prior = scroll.clientWidth;
      clearTimeout(timer);
      timer = window.setTimeout(() => run(active), 135);
    });
    obs.observe(scroll);
  }
  async function open(file: File, url: string) {
    const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
    if (file.type.startsWith("image/") || ["heic", "heif", "avif"].includes(extension)) {
      if (!(await canDecode(file)) || !ok()) throw Error("large-image");
      const pic = el("img", "reader-picture");
      dispose = () => {
        pic.onerror = null;
        pic.removeAttribute("src");
      };
      pic.alt = file.name;
      pic.src = url;
      pic.onerror = () => {
        if (ok()) body.textContent = msg("此设备无法显示这张图，请保存原件。");
      };
      const zoom = el("button", "photo-zoom");
      zoom.type = "button";
      zoom.setAttribute("aria-label", msg("切换图片缩放"));
      zoom.onclick = () => zoom.classList.toggle("magnify");
      zoom.append(pic);
      body.replaceChildren(zoom);
      change({ where: "图片" });
      // A downloaded but undecodable image is not a viewed result.
      await pic.decode();
      return;
    }
    if (extension === "pdf") {
      if (file.size > 24 * 1024 * 1024) throw Error("size");
      if ((await file.slice(0, 5).text()) !== "%PDF-" || !ok()) throw Error("format");
      return pdf(file);
    }
    if (["xlsx", "docx", "pptx"].includes(extension)) {
      if (file.size > 24 * 1024 * 1024) throw Error("size");
      const data = await file.arrayBuffer();
      if (ok()) content(readOffice(new Uint8Array(data), extension));
      return;
    }
    if (extension === "zip") {
      body.textContent = msg("压缩包可直接保存。");
      return false;
    }
    const limit = 192 * 1024;
    const text = await file.slice(0, limit).text();
    if (!ok()) return;
    if (text.includes("\x00")) throw Error("format");
    if (["csv", "tsv"].includes(extension)) {
      const sheet = delimited(text, extension === "csv" ? "," : "\t");
      sheet.clipped ||= file.size > limit;
      content({ kind: "sheets", sheets: [sheet] });
      return;
    }
    const node = el("div", "text article-doc");
    if (file.size > limit) node.append(el("p", "file-note", msg("预览内容已截短，请保存原件查看全文。")));
    if (/^html?$/.test(extension))
      node.append(el("p", "file-note", msg("网页文件在这里只显示源码。要看排版，请保存或分享后打开。")));
    if (extension === "md") formatText(node, text);
    else if (extension === "txt") node.append(document.createTextNode(text));
    else {
      const pre = el("pre", "");
      if (text.length < 60000) paintCode(pre, text, extension);
      else pre.textContent = text;
      node.append(pre);
    }
    copyText = text;
    body.replaceChildren(node);
    change({ where: "正文" });
    restore();
  }
  return {
    open,
    close,
    copy: () => copyText,
    locate(original: Highlight, place: ReadingPlace) {
      if (!ok() || place.name !== sheetName || (!place.name && place.index !== index)) return false;
      const target = original.target;
      if (target?.cells) return selectCells?.(target.cells) ?? false;
      if (target?.lines) {
        const article = body.querySelector("pre");
        const { start, end } = target.lines;
        const next = article && lineHighlight(copyText, start, end);
        if (!next || !article) return false;
        change({ ...next, target });
        const line = parseFloat(getComputedStyle(article).lineHeight);
        const scrollTo = article.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
        if (Number.isFinite(line)) scroll.scrollTop += scrollTo + line * (start - 1) - 12;
        return true;
      }
      return true;
    },
    place: (): ReadingPlace =>
      initial && saved
        ? saved
        : { index, name: sheetName, zoom: zoomLevel, left: scroll.scrollLeft, top: scroll.scrollTop },
  };
}
