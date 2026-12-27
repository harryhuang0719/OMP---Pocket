import { $, el } from "./render.ts";
import { msg, onLanguageChange } from "./locale.ts";
import { diagramExport } from "./diagram-export.ts";
import { diagramMarkup, type DiagramMarkup } from "./diagram-markup.ts";

export type DiagramMark = { x: number; y: number; width: number; height: number; note: string };

// The viewer reuses a decoded, isolated image. There is no second render of
// the source and no saved image or zoom state shared between conversations.
export function diagramViewer(o: {
  canAsk: (trigger: HTMLButtonElement) => boolean;
  ask: (trigger: HTMLButtonElement, file: File, marks: readonly DiagramMark[]) => string | undefined;
  staged: () => void;
}) {
  const dialog = $<HTMLDialogElement>("diagramViewer"),
    stage = $("diagramStage"),
    heading = $("diagramHeading"),
    smaller = $<HTMLButtonElement>("diagramSmaller"),
    larger = $<HTMLButtonElement>("diagramLarger"),
    actual = $("diagramActual"),
    fit = $("diagramFit"),
    width = $("diagramWidth");
  let opener: HTMLButtonElement | undefined,
    source: HTMLImageElement | undefined,
    picture: HTMLImageElement,
    mode: "fit" | "width" | "free" = "fit";
  let w = 0,
    h = 0,
    iw = 0,
    ih = 0,
    scale = 1,
    left = 0,
    top = 0,
    whole = 1,
    minimum = 1,
    maximum = 8;
  let anchor = 0;
  const scrollRoots = "#shell #feed, #shell #refScroll, #immersiveScroll";
  const current = () => (dialog.open && opener?.isConnected && source?.isConnected ? source : undefined);
  let markup: DiagramMarkup | undefined;
  const clearExport = diagramExport(dialog, current, () => markup?.marks);
  const toggle = el("button", "", msg("标注"));
  toggle.id = "diagramMarkup";
  toggle.type = "button";
  toggle.ariaPressed = "false";
  $("diagramExport").before(toggle);
  toggle.onclick = () => {
    const trigger = opener;
    if (!trigger || !current()) return close();
    cancel();
    clearExport();
    markup ??= diagramMarkup(dialog, stage, picture, {
      current,
      cancel,
      clearExport,
      canAsk: () => o.canAsk(trigger),
      ask(file, marks) {
        if (!o.canAsk(trigger)) {
          close();
          return;
        }
        const error = o.ask(trigger, file, marks);
        if (error) return error;
        close();
        o.staged();
      },
    });
    toggle.ariaPressed = String(markup.toggle());
  };
  onLanguageChange(() => {
    close();
    toggle.textContent = msg("标注");
  });

  function draw(next: number, x: number, y: number) {
    const dw = iw * next,
      dh = ih * next;
    left = dw <= w ? (w - dw) / 2 : Math.max(w - dw, Math.min(0, x));
    top = dh <= h ? (h - dh) / 2 : Math.max(h - dh, Math.min(0, y));
    if (scale !== next) {
      // Size the vector at its destination resolution, not a magnified thumbnail.
      picture.style.width = dw + "px";
      picture.style.height = dh + "px";
      actual.textContent = Math.max(1, Math.round(next * 100)) + "%";
      smaller.disabled = next <= minimum;
      larger.disabled = next >= maximum;
      scale = next;
    }
    picture.style.transform = `translate(${left}px, ${top}px)`;
    markup?.sync();
    if (fit.ariaPressed !== String(mode === "fit")) fit.ariaPressed = String(mode === "fit");
    if (width.ariaPressed !== String(mode === "width")) width.ariaPressed = String(mode === "width");
  }
  function frame(byWidth: boolean) {
    mode = byWidth ? "width" : "fit";
    draw(byWidth ? Math.min(maximum, w / iw) : whole, 0, 0);
  }
  function zoom(value: number, x = w / 2, y = h / 2) {
    const next = Math.min(maximum, Math.max(minimum, value));
    if (next === scale) return;
    mode = "free";
    draw(next, x - ((x - left) * next) / scale, y - ((y - top) * next) / scale);
  }
  function pan(dx: number, dy: number) {
    if (iw * scale <= w && ih * scale <= h) return;
    draw(scale, left + dx, top + dy);
  }
  dialog.addEventListener("pointerdown", (event) => {
    if (event.target !== stage) cancel();
  });
  smaller.onclick = () => zoom(scale / 1.5);
  larger.onclick = () => zoom(scale * 1.5);
  actual.onclick = () => zoom(1);
  fit.onclick = () => frame(false);
  width.onclick = () => frame(true);

  // Rebase on each change in pointer count. The same point in the drawing
  // stays beneath the pinch midpoint even when both fingers move together.
  const fingers: { id: number; x: number; y: number }[] = [];
  let grabX = 0,
    grabY = 0,
    distance = 0,
    startScale = 1,
    originX = 0,
    originY = 0;
  let tap: PointerEvent | undefined, lastTap: PointerEvent | undefined;
  function begin() {
    const [a, b] = fingers;
    if (!a) return;
    const rect = stage.getBoundingClientRect();
    originX = rect.left;
    originY = rect.top;
    const x = b ? (a.x + b.x) / 2 : a.x;
    const y = b ? (a.y + b.y) / 2 : a.y;
    startScale = scale;
    grabX = (x - originX - left) / scale;
    grabY = (y - originY - top) / scale;
    distance = b ? Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) : 0;
  }
  function cancel() {
    markup?.cancel();
    tap = lastTap = undefined;
    for (const f of fingers) if (stage.hasPointerCapture(f.id)) stage.releasePointerCapture(f.id);
    fingers.length = 0;
    stage.classList.remove("dragging");
  }
  stage.onpointerdown = (e) => {
    if (e.button !== 0 || fingers.length === 2) return;
    stage.setPointerCapture(e.pointerId);
    fingers.push({ id: e.pointerId, x: e.clientX, y: e.clientY });
    if (fingers.length === 1 && markup?.active) markup.start(e);
    else if (fingers.length === 1) tap = e;
    else {
      markup?.cancel();
      tap = lastTap = undefined;
    }
    begin();
  };
  stage.onpointermove = (e) => {
    const point = fingers.find((f) => f.id === e.pointerId);
    if (!point) return;
    point.x = e.clientX;
    point.y = e.clientY;
    if (markup?.drawing) return markup.move(e);
    if (tap && Math.hypot(tap.clientX - point.x, tap.clientY - point.y) < 5) return;
    tap = lastTap = undefined;
    stage.classList.add("dragging");
    const [a, b] = fingers;
    const x = b ? (a.x + b.x) / 2 : a.x;
    const y = b ? (a.y + b.y) / 2 : a.y;
    let next = startScale;
    if (b) {
      next = Math.min(maximum, Math.max(minimum, (startScale * Math.hypot(a.x - b.x, a.y - b.y)) / distance));
      mode = "free";
    }
    draw(next, x - originX - grabX * next, y - originY - grabY * next);
  };
  function end(e: PointerEvent) {
    const i = fingers.findIndex((f) => f.id === e.pointerId);
    if (i < 0) return;
    fingers.splice(i, 1);
    if (markup?.drawing) {
      if (e.type === "pointerup") markup.finish(e);
      else markup.cancel();
      return;
    }
    if (tap && e.type === "pointerup" && e.timeStamp - tap.timeStamp < 350) {
      if (
        lastTap &&
        e.timeStamp - lastTap.timeStamp < 350 &&
        Math.hypot(e.clientX - lastTap.clientX, e.clientY - lastTap.clientY) < 28
      ) {
        if ((mode === "free" && scale > whole * 1.05) || scale === maximum) frame(false);
        else zoom(Math.max(1, scale * 2), e.clientX - originX, e.clientY - originY);
        lastTap = undefined;
      } else lastTap = e;
    } else lastTap = undefined;
    tap = undefined;
    if (fingers.length) begin();
    else stage.classList.remove("dragging");
  }
  stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = end;
  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (fingers.length) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? h : 1;
      if (e.ctrlKey) {
        const box = stage.getBoundingClientRect();
        zoom(scale * Math.exp((-e.deltaY * unit) / 220), e.clientX - box.left, e.clientY - box.top);
      } else if (!e.deltaX && (e.shiftKey || ih * scale <= h)) pan(-e.deltaY * unit, 0);
      else pan(-e.deltaX * unit, -e.deltaY * unit);
    },
    { passive: false },
  );
  dialog.addEventListener("cancel", (e) => {
    if (e.defaultPrevented) return;
    if (fingers.length) cancel();
    else if (markup?.active) {
      if (!markup.escape()) {
        toggle.click();
        toggle.focus({ preventScroll: true });
      }
    } else return;
    e.preventDefault();
  });
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || fingers.length) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    switch (e.key) {
      case "+":
      case "=":
        zoom(scale * 1.5);
        break;
      case "-":
        zoom(scale / 1.5);
        break;
      case "0":
        frame(false);
        break;
      case "1":
        zoom(1);
        break;
      case "ArrowLeft":
        pan(48, 0);
        break;
      case "ArrowRight":
        pan(-48, 0);
        break;
      case "ArrowUp":
        pan(0, 48);
        break;
      case "ArrowDown":
        pan(0, -48);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  function resize() {
    if (!opener || !dialog.open) return;
    // A stream block may move intact into the final row, or disappear on a rewrite.
    if (!current()) return close();
    const sw = stage.clientWidth,
      sh = stage.clientHeight;
    if (!sw || !sh || (sw === w && sh === h)) return;
    cancel();
    const cx = (w / 2 - left) / (scale || 1),
      cy = (h / 2 - top) / (scale || 1);
    w = sw;
    h = sh;
    whole = Math.min(2, w / iw, h / ih);
    minimum = Math.min(1, whole);
    if (mode === "fit") frame(false);
    else {
      const next = mode === "width" ? Math.min(maximum, w / iw) : Math.max(minimum, scale);
      draw(next, w / 2 - cx * next, mode === "width" && top === 0 ? 0 : h / 2 - cy * next);
    }
  }
  const size = new ResizeObserver(resize);
  const changed = new MutationObserver(close);
  function close() {
    if (!opener) return;
    clearExport();
    cancel();
    markup?.dispose();
    markup = undefined;
    toggle.ariaPressed = "false";
    size.disconnect();
    changed.disconnect();
    source = undefined;
    window.removeEventListener("blur", cancel);
    document.removeEventListener("visibilitychange", cancel);
    const trigger = opener;
    opener = undefined;
    dialog.close();
    stage.replaceChildren();
    picture.removeAttribute("src");
    picture.alt = heading.textContent = "";
    const scroll = trigger.closest<HTMLElement>(scrollRoots);
    if (trigger.isConnected && scroll && scroll.clientHeight) {
      const offset = trigger.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      scroll.scrollTop += offset - anchor * scroll.clientHeight;
    }
  }
  $("diagramClose").onclick = close;
  dialog.onclose = () => {
    if (!dialog.open) close();
  };
  document.addEventListener("click", (e) => {
    if (dialog.open || !(e.target instanceof Element)) return;
    const trigger = e.target.closest<HTMLButtonElement>("button.diagram-full");
    const scroll = trigger?.closest<HTMLElement>(scrollRoots);
    const image = trigger?.parentElement?.querySelector<HTMLImageElement>("pocket-diagram img");
    if (!trigger || !image || !scroll) return;
    // Anchor the visible control rather than an already panned inline image.
    anchor = (trigger.getBoundingClientRect().top - scroll.getBoundingClientRect().top) / scroll.clientHeight;
    trigger.focus({ preventScroll: true });
    opener = trigger;
    source = image;
    picture = image.cloneNode(false) as HTMLImageElement;
    iw = image.naturalWidth;
    ih = image.naturalHeight;
    maximum = Math.min(8, 50000 / Math.max(iw, ih));
    w = h = scale = 0;
    mode = "fit";
    heading.textContent = image.alt;
    stage.replaceChildren(picture);
    dialog.showModal();
    resize();
    size.observe(stage);
    size.observe(trigger);
    size.observe(image);
    changed.observe(image, { attributeFilter: ["src"] });
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
  });
  return close;
}
