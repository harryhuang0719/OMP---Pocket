import { msg, onLanguageChange } from "./locale.ts";
import { $, el, glyph } from "./render.ts";
import type { DiagramMark } from "./diagram-viewer.ts";

function drawMarks(
  context: CanvasRenderingContext2D,
  dialog: HTMLDialogElement,
  marks: readonly DiagramMark[],
) {
  const { width, height } = context.canvas;
  const style = getComputedStyle(dialog),
    ink = style.getPropertyValue("--on-accent"),
    highlight = style.getPropertyValue("--accent-bg");
  const unit = Math.min(4, Math.max(1, Math.sqrt(width * height) / 300));
  const radius = Math.min(unit * 10, width / 2, height / 2);
  context.lineJoin = "round";
  for (const mark of marks) {
    const x = mark.x * width,
      y = mark.y * height,
      w = mark.width * width,
      h = mark.height * height;
    context.globalAlpha = 0.12;
    context.fillStyle = highlight;
    context.fillRect(x, y, w, h);
    context.globalAlpha = 1;
    context.strokeStyle = ink;
    context.lineWidth = unit * 4;
    context.strokeRect(x, y, w, h);
    context.strokeStyle = highlight;
    context.lineWidth = unit * 2;
    context.strokeRect(x, y, w, h);
  }
  // Keep numbers inside the original image even when a box touches an edge.
  context.font = `bold ${radius * 1.3}px system-ui, sans-serif`;
  context.textBaseline = "middle";
  context.textAlign = "center";
  context.lineWidth = unit;
  context.strokeStyle = ink;
  marks.forEach((mark, i) => {
    const x = Math.max(radius, Math.min(width - radius, mark.x * width)),
      y = Math.max(radius, Math.min(height - radius, mark.y * height));
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = highlight;
    context.fill();
    context.stroke();
    context.fillStyle = ink;
    context.fillText(String(i + 1), x, y);
  });
}

// The source is the already decoded, isolated SVG, never the zoomed stage.
// Limit a backing store to 16 MiB and keep either edge within 4096 pixels.
export async function diagramPNG(
  image: HTMLImageElement,
  dialog: HTMLDialogElement,
  marks?: readonly DiagramMark[],
) {
  const w = image.naturalWidth,
    h = image.naturalHeight;
  const scale = Math.min(3, 4096 / Math.max(w, h), Math.sqrt(4194304 / (w * h)));
  const canvas = document.createElement("canvas");
  const width = (canvas.width = Math.max(1, Math.floor(w * scale))),
    height = (canvas.height = Math.max(1, Math.floor(h * scale)));
  try {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return;
    const paper = image.classList.contains("diagram-paper") ? image : dialog;
    context.fillStyle = getComputedStyle(paper).backgroundColor;
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    if (marks?.length) drawMarks(context, dialog, marks);
    const { promise, resolve } = Promise.withResolvers<Blob | null>();
    canvas.toBlob(resolve, "image/png");
    const blob = await promise;
    if (blob?.size) return { blob, width, height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function diagramExport(
  dialog: HTMLDialogElement,
  current: () => HTMLImageElement | undefined,
  marks: () => readonly DiagramMark[] | undefined,
) {
  const close = $("diagramClose"),
    actions = el("div", "diagram-actions"),
    trigger = el("button", ""),
    label = el("span", "");
  trigger.id = "diagramExport";
  trigger.type = "button";
  trigger.ariaExpanded = "false";
  trigger.append(glyph("saveIcon"), label);
  close.before(actions);
  actions.append(trigger, close);
  let panel: HTMLElement | undefined, url: string | undefined;

  function dismiss() {
    if (!panel) return;
    panel.remove();
    panel = undefined;
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    trigger.ariaExpanded = "false";
    trigger.removeAttribute("aria-controls");
  }
  function localize() {
    dismiss();
    label.textContent = msg("导出");
    trigger.ariaLabel = trigger.title = msg("导出整图为 PNG");
  }
  localize();
  onLanguageChange(localize);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", dismiss);
  window.addEventListener("pagehide", dismiss);
  function outside(event: Event) {
    const target = event.target as Node;
    if (panel && !panel.contains(target) && !trigger.contains(target)) dismiss();
  }
  dialog.addEventListener("pointerdown", outside);
  dialog.addEventListener("focusin", outside);
  dialog.oncancel = (event) => {
    if (!panel) return;
    event.preventDefault();
    dismiss();
    trigger.focus({ preventScroll: true });
  };

  trigger.onclick = async () => {
    if (panel) return dismiss();
    const image = current();
    if (!image) return;
    const menu = el("div", ""),
      status = el("span", "", msg("正在生成 PNG…"));
    menu.id = "diagramExportMenu";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-labelledby", trigger.id);
    status.setAttribute("role", "status");
    menu.append(status);
    panel = menu;
    trigger.after(menu);
    trigger.setAttribute("aria-controls", menu.id);
    trigger.ariaExpanded = "true";
    const valid = () => panel === menu && current() === image;
    let result;
    try {
      result = await diagramPNG(image, dialog, marks());
      if (!valid()) return;
      if (!result) throw new Error("PNG encoding failed");
      url = URL.createObjectURL(result.blob);
    } catch {
      if (valid()) status.textContent = msg("无法生成 PNG，请重新打开导出菜单。");
      return;
    }
    const { blob, width, height } = result;
    const dimensions = `${width} × ${height} px`;
    status.textContent = dimensions;
    const save = el("a", "", msg("保存 PNG"));
    save.href = url;
    save.download = "diagram.png";
    save.rel = "noopener noreferrer";
    save.onclick = (event) => {
      if (!valid()) event.preventDefault();
      else status.textContent = dimensions;
    };
    menu.append(save);

    // Encode on disclosure, so write/share can run synchronously from a fresh tap.
    const copy = el("button", "", msg("复制图片")),
      share = el("button", "", msg("分享"));
    copy.type = share.type = "button";
    if (
      typeof navigator.clipboard?.write === "function" &&
      typeof ClipboardItem === "function" &&
      ClipboardItem.supports?.("image/png") !== false
    )
      menu.append(copy);
    if (typeof navigator.share === "function" && typeof navigator.canShare === "function") {
      const file = new File([blob], save.download, { type: blob.type });
      if (navigator.canShare({ files: [file] })) {
        menu.append(share);
        share.onclick = () => send(file);
      }
    }
    copy.onclick = () => send();
    async function send(file?: File) {
      if (!valid() || copy.disabled) return;
      copy.disabled = share.disabled = true;
      status.textContent = dimensions;
      try {
        if (file) await navigator.share({ files: [file] });
        else {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          if (valid()) status.textContent = msg("已复制");
        }
      } catch (error) {
        if (!valid()) return;
        if (!file) status.textContent = msg("复制失败，请保存 PNG。");
        else if ((error as Error)?.name === "AbortError") status.textContent = msg("未分享，可保存 PNG。");
        else status.textContent = msg("分享失败，请保存 PNG。");
      } finally {
        if (valid()) copy.disabled = share.disabled = false;
      }
    }
  };
  return dismiss;
}
