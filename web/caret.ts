/** Textarea offsets are UTF-16. Move one grapheme per press, including combined emoji. */
const units =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
export function nextCaret(value: string, from: number, to: number, direction: -1 | 1) {
  const left = Math.max(0, Math.min(value.length, from)),
    right = Math.max(left, Math.min(value.length, to));
  if (left !== right) return direction < 0 ? left : right;
  if ((left === 0 && direction < 0) || (left === value.length && direction > 0)) return left;
  if (units) {
    const segment = units.segment(value).containing(direction < 0 ? left - 1 : left);
    if (segment) return direction < 0 ? segment.index : segment.index + segment.segment.length;
  }
  return direction < 0
    ? left - ([...value.slice(0, left)].at(-1)?.length || 1)
    : left + ([...value.slice(left)][0]?.length || 1);
}
// Keep the caret in the visible lines of a multi-line draft after a programmatic selection.
export function followCaret(
  input: HTMLTextAreaElement,
  index = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd,
) {
  if (!input.clientHeight || input.scrollHeight <= input.clientHeight + 1) return;
  if (index === 0) {
    input.scrollTop = 0;
    return;
  }
  if (index === input.value.length) {
    input.scrollTop = input.scrollHeight;
    return;
  }
  const mirror = document.createElement("div"),
    cs = getComputedStyle(input);
  for (const key of [
    "font",
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "letter-spacing",
    "padding",
    "white-space",
    "tab-size",
    "overflow-wrap",
    "word-break",
    "text-indent",
    "direction",
    "box-sizing",
  ])
    mirror.style.setProperty(key, cs.getPropertyValue(key));
  Object.assign(mirror.style, {
    position: "fixed",
    top: "0",
    left: "0",
    zIndex: "-1",
    visibility: "hidden",
    width: input.clientWidth + "px",
    height: "auto",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    pointerEvents: "none",
  });
  mirror.setAttribute("aria-hidden", "true");
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.append(input.value.slice(0, index), marker, input.value.slice(index));
  document.body.append(mirror);
  const y = marker.offsetTop,
    lh = Number.parseFloat(cs.lineHeight) || 20;
  mirror.remove();
  if (y < input.scrollTop + 2) input.scrollTop = Math.max(0, y - 5);
  else if (y + lh > input.scrollTop + input.clientHeight) input.scrollTop = y + lh - input.clientHeight + 4;
}
export function attachCaret(
  input: HTMLTextAreaElement,
  left: HTMLElement,
  right: HTMLElement,
  isComposing: () => boolean,
) {
  const move = (dir: -1 | 1) => {
    if (input.disabled || isComposing()) return;
    const at = nextCaret(input.value, input.selectionStart, input.selectionEnd, dir);
    input.focus({ preventScroll: true });
    input.setSelectionRange(at, at);
    followCaret(input, at);
  };
  for (const [control, dir] of [
    [left, -1],
    [right, 1],
  ] as const) {
    let id: number | undefined,
      interval: number | undefined,
      repeated = false,
      point: number | undefined;
    const release = () => {
      clearTimeout(id);
      clearInterval(interval);
      point = undefined;
    };
    control.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      // Keep the OS text editor alive through a tap or hold, including during IME composition.
      if (document.activeElement === input) e.preventDefault();
      release();
      repeated = false;
      point = e.pointerId;
      if (control.setPointerCapture)
        try {
          control.setPointerCapture(point);
        } catch {}
      id = window.setTimeout(() => {
        repeated = true;
        move(dir);
        interval = window.setInterval(() => move(dir), 74);
      }, 380);
    };
    control.onpointermove = (e) => {
      if (e.pointerId !== point) return;
      const rect = control.getBoundingClientRect();
      if (
        e.clientX < rect.left - 11 ||
        e.clientX > rect.right + 11 ||
        e.clientY < rect.top - 13 ||
        e.clientY > rect.bottom + 13
      ) {
        repeated = true;
        release();
      }
    };
    for (const key of ["pointerup", "pointercancel", "lostpointercapture"])
      control.addEventListener(key, release);
    control.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    control.onclick = (e) => {
      if (e.detail === 0 || !repeated) move(dir);
      repeated = false;
    };
  }
}
