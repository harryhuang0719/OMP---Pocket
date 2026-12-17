import temml from "temml";

// Formulas share a small, per-message budget. Unsupported TeX, currency and
// oversize expressions stay readable as the original text.
const ns = "http://www.w3.org/1998/Math/MathML";
const elements = new Set(
  "math mrow mo mn mi mtext ms mspace mfrac msqrt mroot msub msup msubsup mover munder munderover mmultiscripts mprescripts none mtable mtr mtd mstyle mpadded mphantom menclose".split(
    " ",
  ),
);
const attributes = new Set(
  "display displaystyle scriptlevel mathvariant stretchy symmetric fence separator form accent accentunder largeop movablelimits lspace rspace width height depth linethickness rowalign columnalign columnspan rowspan notation".split(
    " ",
  ),
);

function formula(src: string, display: boolean) {
  if (
    !src.trim() ||
    src.length > 768 ||
    /\\(?:g?def|[a-z]*command|global|let|futurelet|html\w*|href|url|includegraphics|style|class|require|newenvironment|expandafter|csname)\b/i.test(
      src,
    )
  )
    return;
  try {
    const xml = temml.renderToString(src, {
      displayMode: display,
      throwOnError: true,
      xml: true,
      wrap: "none",
      trust: false,
      strict: true,
      maxSize: [8, 10],
      maxExpand: 96,
    });
    if (xml.length > 32768) return;
    const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
    if (root.localName !== "math") return;
    // Rebuild just the MathML primitives. No HTML, event handlers, links,
    // inline styles or arbitrary library output enter the live document.
    let left = 450;
    function math(node: Element): Element {
      if (--left < 0 || node.namespaceURI !== ns || !elements.has(node.localName)) throw Error("formula");
      const target = document.createElementNS(ns, node.localName);
      for (const a of Array.from(node.attributes)) {
        if (attributes.has(a.name) && /^[a-z0-9 .+%-]{1,64}$/i.test(a.value))
          target.setAttribute(a.name, a.value);
      }
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) target.append(child.textContent || "");
        else if (child.nodeType === Node.ELEMENT_NODE) target.append(math(child as Element));
      }
      return target;
    }
    const span = document.createElement("span");
    span.className = "formula" + (display ? " formula-block" : "");
    span.title = src;
    span.append(math(root));
    return span;
  } catch {
    return;
  }
}

const tokens =
  /(?<!\\)(?:\$\$[\s\S]{1,768}?\$\$|\\\[[\s\S]{1,768}?\\\]|\\\([^\n]{1,768}?\\\)|\$(?![\s$])[^$\n]{1,384}(?<![\s\\])\$(?![\d$]))/g;
export function appendMath(field: HTMLElement, src: string, budget: { left: number }) {
  let from = 0;
  if (budget.left > 0 && /[$\\]/.test(src))
    for (const m of src.matchAll(tokens)) {
      if (budget.left <= 0) break;
      const v = m[0],
        display = v.startsWith("$$") || v.startsWith("\\[");
      const dollar = v.startsWith("$") && !display;
      const inner = dollar ? v.slice(1, -1) : v.slice(2, -2);
      if (dollar && (!/[A-Za-z\\^_+=]/.test(inner) || /^\d[\d,.]*\s+[^=+*^_\\]*$/u.test(inner))) continue;
      budget.left--;
      const math = formula(inner, display);
      if (!math) continue;
      field.append(src.slice(from, m.index), math);
      from = m.index + v.length;
    }
  field.append(src.slice(from));
}
