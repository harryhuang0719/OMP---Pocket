import type { Diagram } from "../src/diagrams.ts";
import { programFile } from "./program.ts";
import { replyLimit } from "../src/reply-parts.ts";

// Live pages fetch one same-origin worker only on first use. The offline
// demo carries that exact bundle in an inert script data block.
let renderer: Worker | undefined;
function worker() {
  const inline = document.getElementById("mermaidWorker");
  if (!inline) return new Worker(programFile("mermaid.js"));
  const url = URL.createObjectURL(new Blob([inline.textContent!], { type: "text/javascript" }));
  try {
    return new Worker(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Keep just one layout in flight. A slow or broken graph must not block
// typing, the next graph, or a session switch.
let queue = Promise.resolve();
function layout(text: string, slot: HTMLElement): Promise<string | null> {
  const result = queue.then(() => {
    if (!slot.isConnected) return null;
    const job = (renderer ??= worker());
    const { promise, resolve } = Promise.withResolvers<string | null>();
    const stop = () => {
      job.terminate();
      renderer = undefined;
      finish(null);
    };
    const timer = window.setTimeout(stop, 10000);
    function finish(svg: string | null) {
      clearTimeout(timer);
      job.onmessage = job.onerror = job.onmessageerror = null;
      resolve(svg);
    }
    job.onmessage = (event) => finish(event.data);
    job.onmessageerror = job.onerror = stop;
    job.postMessage(text);
    return promise;
  });
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

// An SVG image has its own CSS scope. Give OMP's color tokens the same
// light/dark behavior there without mounting any transcript markup in the UI.
const palette = `:root {
  color: #1b2434; --fg: currentColor; --muted: #526076; --border: #abb6c6; --surface: #eef2f8;
  --accent: #66570e; --success: #147653; --warning: #965700; --error: #ad2c3b;
  --c1: #325d93; --c2: #147653; --c3: #965700; --c4: #6743a1; --c5: #ad2c3b; --c6: #08778a;
}
:root:not([fill]) { fill: currentColor }
@media (prefers-color-scheme: dark) {
  :root {
    color: #e8edf5; --muted: #a0adc1; --border: #586982; --surface: #232b38;
    --accent: #ffe669; --success: #7edbb0; --warning: #ffbd79; --error: #ffaaa3;
    --c1: #afceff; --c2: #7edbb0; --c3: #ffbd79; --c4: #cbbdff; --c5: #ffaaa3; --c6: #78d9e5;
  }
}`;
const ns = "http://www.w3.org/2000/svg";
const shapes = new Set(
  (
    "svg g defs title desc style symbol use rect circle ellipse line polyline polygon path text tspan " +
    "textPath clipPath mask pattern marker linearGradient radialGradient stop"
  ).split(" "),
);
function unsafeStyle(value: string) {
  const css = value.replace(/url\(\s*(['"]?)#[\w.:-]+\1\s*\)/gi, "");
  return /@|\\|\/\*|url\s*\(|image-set\s*\(/i.test(css);
}

function staticDrawing(root: Element) {
  for (const node of root.getElementsByTagName("*")) {
    if (node.namespaceURI !== ns || !shapes.has(node.localName)) return false;
    if (node.localName === "style" && unsafeStyle(node.textContent ?? "")) return false;
    for (const attr of node.attributes) {
      if (/^on|^base$/i.test(attr.localName)) return false;
      if (attr.localName === "href" && !/^#[\w.:-]+$/.test(attr.value)) return false;
      if ((attr.localName === "style" || /url|\\|\/\*/i.test(attr.value)) && unsafeStyle(attr.value))
        return false;
    }
  }
  return true;
}

// Parse as XML in a detached document, never as HTML. Only serialize a
// single static root and only use that serialization as an <img> source.
function image(markup: string, kind: Diagram) {
  const source = markup.trim().replace(/^<\?xml\s[^?]*\?>\s*/, "");
  if (!/^<svg(?=[\s/>])/.test(source) || /<!DOCTYPE|<!ENTITY|<\?/i.test(source)) return;
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${ns}" xmlns:xlink="http://www.w3.org/1999/xlink">${source}</svg>`,
    "image/svg+xml",
  );
  const outer = doc.documentElement,
    root = outer.firstElementChild;
  if (
    doc.querySelector("parsererror") ||
    outer.childElementCount !== 1 ||
    root?.namespaceURI !== ns ||
    root.localName !== "svg"
  )
    return;
  const themed = kind === "Mermaid" || /currentColor|var\(--/i.test(source);
  if (kind === "SVG") {
    if (!staticDrawing(outer)) return;
    if (themed) {
      const style = doc.createElementNS(ns, "style");
      style.textContent = palette;
      root.prepend(style);
    }
  }
  const size = (name: string) => {
    const value = root.getAttribute(name) ?? "";
    return /^(?:\d*\.)?\d+(?:px)?$/.test(value) ? parseFloat(value) : 0;
  };
  const view = root
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (view && (view.length !== 4 || !view.every(Number.isFinite))) return;
  const width = view?.[2] ?? (size("width") || 300),
    height = view?.[3] ?? (size("height") || 150);
  if (!(width > 0 && height > 0 && width <= 50000 && height <= 50000)) return;
  if (!view) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  const img = new Image();
  img.alt = root.querySelector("title")?.textContent?.trim() || root.getAttribute("aria-label") || kind;
  img.draggable = false;
  img.width = Math.ceil(width);
  img.height = Math.ceil(height);
  img.className = themed ? "" : "diagram-paper";
  img.src =
    "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
  return img;
}

// The transcript may contain thousands of earlier rows. Only start work near
// the viewport. A detached, never-opened reply must not stay in the observer.
const pending = new WeakMap<Element, () => void>();
let visible: IntersectionObserver;
export function diagramSlot(kind: Diagram, source: string, show: (img?: HTMLImageElement) => void) {
  if (!visible) {
    visible = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          visible.unobserve(target);
          pending.get(target)?.();
          pending.delete(target);
        }
      },
      { rootMargin: "320px" },
    );
    customElements.define(
      "pocket-diagram",
      class extends HTMLElement {
        connectedCallback() {
          if (pending.has(this)) visible.observe(this);
        }
        disconnectedCallback() {
          visible.unobserve(this);
        }
      },
    );
  }
  const slot = document.createElement("pocket-diagram");
  pending.set(slot, async () => {
    let img;
    try {
      if (source.length <= replyLimit) {
        const svg = kind === "SVG" ? source : await layout(source, slot);
        if (svg && slot.isConnected) {
          img = image(svg, kind);
          await img?.decode();
        }
      }
    } catch {
      // A malformed image or unavailable worker leaves the original code readable.
      img = undefined;
    }
    if (slot.isConnected) show(img);
  });
  return slot;
}
