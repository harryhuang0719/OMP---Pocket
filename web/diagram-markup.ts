import { diagramPNG } from "./diagram-export.ts";
import type { DiagramMark } from "./diagram-viewer.ts";
import { msg } from "./locale.ts";
import { el, glyph } from "./render.ts";

export interface DiagramMarkup {
  readonly marks: readonly DiagramMark[];
  readonly active: boolean;
  readonly drawing: boolean;
  toggle(): boolean;
  sync(): void;
  start(e: PointerEvent): void;
  move(e: PointerEvent): void;
  finish(e: PointerEvent): void;
  cancel(): void;
  escape(): boolean;
  dispose(): void;
}

function button(id: string, text: string) {
  const node = el("button", "", text);
  node.type = "button";
  node.id = id;
  return node;
}

function place(box: HTMLElement, mark: DiagramMark) {
  box.style.left = mark.x * 100 + "%";
  box.style.top = mark.y * 100 + "%";
  box.style.width = mark.width * 100 + "%";
  box.style.height = mark.height * 100 + "%";
}

// One board per open viewer, created only when markup is requested. The image
// and overlay share a transform; all persistent geometry is in image space.
export function diagramMarkup(
  dialog: HTMLDialogElement,
  stage: HTMLElement,
  picture: HTMLImageElement,
  o: {
    current: () => HTMLImageElement | undefined;
    cancel: () => void;
    clearExport: () => void;
    canAsk: () => boolean;
    ask: (file: File, marks: readonly DiagramMark[]) => string | undefined;
  },
): DiagramMarkup {
  const layer = el("div", "diagram-mark-layer"),
    preview = el("div", "diagram-mark-preview"),
    panel = el("div", ""),
    editor = el("div", "diagram-mark-editor"),
    actions = el("div", "diagram-mark-actions"),
    hint = el("span", ""),
    status = el("div", ""),
    picker = el("div", "diagram-mark-picker"),
    region = el("select", ""),
    note = el("input", ""),
    coords = button("diagramCoords", msg("按坐标")),
    undo = button("diagramUndo", msg("撤销")),
    clear = button("diagramClear", msg("清空")),
    ask = button("diagramAsk", msg("追问"));
  const instruction = msg("拖动框选，双指平移或缩放。"),
    pan = msg("双指缩放，拖动查看，双击放大或还原。"),
    limit = msg("最多标注 9 处。请先撤销或清空。");
  layer.ariaHidden = "true";
  stage.append(layer);
  function sync() {
    layer.style.width = picture.style.width;
    layer.style.height = picture.style.height;
    layer.style.transform = picture.style.transform;
  }
  sync();
  panel.id = "diagramMarkTools";
  panel.setAttribute("role", "group");
  panel.ariaLabel = msg("图表标注");
  status.id = "diagramMarkStatus";
  status.setAttribute("role", "status");
  region.id = "diagramRegion";
  region.ariaLabel = msg("标注编号");
  picker.append(region, glyph("chev"));
  note.id = "diagramNote";
  note.placeholder = msg("加一句备注（可选）");
  note.maxLength = 120;
  note.autocomplete = "off";
  note.enterKeyHint = "done";
  coords.title = msg("按整图百分比框选区域");
  coords.ariaPressed = "false";
  coords.setAttribute("aria-description", coords.title);
  ask.title = msg("将标注图和备注加入草稿，不会自动发送。");
  ask.setAttribute("aria-description", ask.title);
  actions.append(coords, undo, clear);
  panel.append(status, editor, actions);

  let marks: DiagramMark[] = [],
    cleared: DiagramMark[] | undefined,
    pending: Promise<unknown> | undefined;
  function invalidate() {
    o.clearExport();
    pending = undefined;
    status.textContent = "";
    ask.disabled = !marks.length;
  }
  const theme = matchMedia("(prefers-color-scheme: dark)");
  function interrupt(event: Event) {
    if (pending && event.target !== ask) invalidate();
  }
  theme.addEventListener("change", interrupt);
  window.addEventListener("pagehide", interrupt);
  window.addEventListener("blur", interrupt);
  document.addEventListener("visibilitychange", interrupt);
  dialog.addEventListener("pointerdown", interrupt);
  dialog.addEventListener("focusin", interrupt);
  function select(index: number) {
    region.selectedIndex = index;
    note.ariaLabel = `#${index + 1} ${msg("备注")}`;
    note.value = marks[index].note;
  }
  region.onchange = () => select(region.selectedIndex);
  note.oninput = () => {
    invalidate();
    marks[region.selectedIndex].note = note.value;
  };
  note.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      region.focus({ preventScroll: true });
    }
  };
  function refresh() {
    invalidate();
    layer.replaceChildren();
    region.replaceChildren();
    marks.forEach((mark, i) => {
      const box = el("div", "diagram-mark"),
        number = el("span", "diagram-mark-number", String(i + 1));
      place(box, mark);
      number.style.left = `clamp(11px, ${box.style.left}, 100% - 11px)`;
      number.style.top = `clamp(11px, ${box.style.top}, 100% - 11px)`;
      layer.append(box, number);
      region.append(el("option", "", "#" + (i + 1)));
    });
    if (marks.length) {
      editor.replaceChildren(picker, note);
      select(marks.length - 1);
    } else {
      note.value = "";
      hint.textContent = cleared ? msg("已清空标注，可撤销。") : instruction;
      editor.replaceChildren(hint);
    }
    undo.disabled = !marks.length && !cleared;
    clear.disabled = !marks.length;
    coords.disabled = marks.length === 9;
    if (coords.disabled) status.textContent = limit;
    coords.ariaPressed = "false";
    if (o.canAsk()) actions.append(ask);
    else ask.remove();
  }
  undo.onclick = () => {
    o.cancel();
    if (cleared) marks = cleared;
    else marks.pop();
    cleared = undefined;
    refresh();
    if (undo.disabled) coords.focus({ preventScroll: true });
  };
  clear.onclick = () => {
    o.cancel();
    cleared = marks;
    marks = [];
    refresh();
    undo.focus({ preventScroll: true });
  };
  function add(mark: DiagramMark) {
    if (marks.length === 9) {
      status.textContent = limit;
      return;
    }
    marks.push(mark);
    cleared = undefined;
    refresh();
  }

  // A non-drag alternative also lets keyboard users mark off-screen regions.
  const form = el("form", "diagram-mark-coords");
  form.noValidate = true;
  function field(title: string, label: string, value: string) {
    const wrapper = el("label", "", title + " %"),
      input = el("input", "");
    input.type = "number";
    input.step = "any";
    input.inputMode = "decimal";
    input.ariaLabel = label;
    input.defaultValue = value;
    wrapper.append(input);
    form.append(wrapper);
    return input;
  }
  const left = field("X", msg("距左边缘 (%)"), "25"),
    top = field("Y", msg("距上边缘 (%)"), "25"),
    width = field(msg("宽"), msg("宽度 (%)"), "50"),
    height = field(msg("高"), msg("高度 (%)"), "50"),
    confirm = button("diagramAdd", msg("添加"));
  confirm.type = "submit";
  form.append(confirm);
  function manual() {
    const x = left.valueAsNumber,
      y = top.valueAsNumber,
      w = width.valueAsNumber,
      h = height.valueAsNumber;
    if (x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 100 && y + h <= 100)
      return { x: x / 100, y: y / 100, width: w / 100, height: h / 100, note: "" };
  }
  function show(mark?: DiagramMark) {
    if (!mark) return preview.remove();
    place(preview, mark);
    if (!preview.isConnected) layer.append(preview);
  }
  coords.onclick = () => {
    o.cancel();
    if (form.isConnected) return refresh();
    invalidate();
    coords.ariaPressed = "true";
    editor.replaceChildren(form);
    ask.disabled = true;
    form.reset();
    show(manual());
    left.focus({ preventScroll: true });
    left.select();
  };
  form.oninput = () => {
    status.textContent = "";
    show(manual());
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const mark = manual();
    if (!mark) {
      status.textContent = msg("区域必须在图内，宽和高都要大于零。");
      return;
    }
    add(mark);
    region.focus({ preventScroll: true });
  };

  let drag: { x: number; y: number; rect: DOMRect } | undefined;
  const unit = (v: number) => Math.max(0, Math.min(1, v));
  function start(e: PointerEvent) {
    const rect = picture.getBoundingClientRect();
    drag = {
      x: unit((e.clientX - rect.left) / rect.width),
      y: unit((e.clientY - rect.top) / rect.height),
      rect,
    };
    preview.remove();
  }
  function rectangle(e: PointerEvent) {
    const { x, y, rect } = drag!;
    const endX = unit((e.clientX - rect.left) / rect.width),
      endY = unit((e.clientY - rect.top) / rect.height);
    const width = Math.abs(x - endX),
      height = Math.abs(y - endY);
    if (width * rect.width < 5 || height * rect.height < 5) return;
    return { x: Math.min(x, endX), y: Math.min(y, endY), width, height, note: "" };
  }
  function cancel() {
    if (!drag) return;
    drag = undefined;
    show(form.isConnected ? manual() : undefined);
  }
  function finish(e: PointerEvent) {
    const mark = rectangle(e);
    cancel();
    if (mark) add(mark);
  }

  ask.onclick = async () => {
    const image = o.current();
    if (!image || pending || !marks.length || !o.canAsk()) return;
    o.cancel();
    o.clearExport();
    ask.disabled = true;
    status.textContent = msg("正在生成 PNG…");
    const result = diagramPNG(image, dialog, marks);
    pending = result;
    let file: File;
    try {
      const png = await result;
      if (pending !== result || o.current() !== image) return;
      if (!png) throw new Error("PNG encoding failed");
      file = new File([png.blob], "diagram-marked.png", { type: "image/png" });
    } catch {
      if (pending === result) status.textContent = msg("无法生成标注图，请重试。");
      return;
    } finally {
      if (pending === result) {
        pending = undefined;
        ask.disabled = false;
      }
    }
    const error = o.ask(file, marks);
    if (error) {
      status.textContent = error;
      ask.focus({ preventScroll: true });
    }
  };
  function hide() {
    invalidate();
    preview.remove();
    stage.classList.remove("marking");
    panel.remove();
    dialog.setAttribute("aria-description", pan);
  }
  return {
    get marks() {
      return marks;
    },
    get active() {
      return panel.isConnected;
    },
    get drawing() {
      return !!drag;
    },
    sync,
    start,
    move: (e) => show(rectangle(e)),
    finish,
    cancel,
    escape() {
      if (form.isConnected) {
        refresh();
        coords.focus({ preventScroll: true });
      } else if (document.activeElement === note) region.focus({ preventScroll: true });
      else if (pending) invalidate();
      else return false;
      return true;
    },
    toggle() {
      if (panel.isConnected) hide();
      else {
        refresh();
        stage.after(panel);
        stage.classList.add("marking");
        dialog.setAttribute("aria-description", instruction);
      }
      return panel.isConnected;
    },
    dispose() {
      theme.removeEventListener("change", interrupt);
      window.removeEventListener("pagehide", interrupt);
      window.removeEventListener("blur", interrupt);
      document.removeEventListener("visibilitychange", interrupt);
      dialog.removeEventListener("pointerdown", interrupt);
      dialog.removeEventListener("focusin", interrupt);
      hide();
    },
  };
}
