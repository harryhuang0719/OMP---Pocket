import { toolText } from "./system-copy.ts";
import { quantity, msg, isEnglish } from "./locale.ts";
import { appendMath } from "./math.ts";
import { codeBlocks, diagramKind, type Diagram } from "../src/diagrams.ts";
import { diagramSlot } from "./diagram.ts";
import type { Role } from "../src/session.ts";
import type { Row } from "../src/transcript.ts";
import type { ReplyButton } from "./long-replies.ts";
import { blocks, type Block } from "./prose.ts";
import { pieces } from "../src/links.ts";
import { skillEcho } from "../src/commands.ts";
export type { Row };
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
export function glyph(name: string, cls = "") {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(node.namespaceURI, "use");
  use.setAttribute("href", "#" + name);
  node.append(use);
  node.setAttribute("aria-hidden", "true");
  if (cls) node.setAttribute("class", cls);
  return node;
}
function action(title: string, icon: string, run: () => void, cls = "") {
  const btn = el("button", cls);
  btn.type = "button";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.append(glyph(icon));
  btn.onclick = run;
  return btn;
}
export function hhmm(t: number) {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
}
let hide: number;
let watchToast: ResizeObserver | undefined;
export function dismissToast() {
  clearTimeout(hide);
  watchToast?.disconnect();
  $("toast").hidden = true;
}
export function toast(text: string, time = 2300) {
  clearTimeout(hide);
  const node = $("toast"),
    feed = $("feed");
  node.textContent = text;
  node.hidden = false;
  function place() {
    const rect = feed.getBoundingClientRect();
    const visible = rect.width > 120 && rect.bottom > 80;
    node.style.left = visible ? rect.left + rect.width / 2 + "px" : "";
    node.style.maxWidth = visible ? rect.width - 16 + "px" : "";
    node.style.bottom = visible ? "calc(100% - " + (rect.bottom - 10) + "px)" : "";
  }
  // Anchor to the message pane, including when a multi-line draft, an
  // onscreen keyboard or a split preview changes the available height.
  watchToast?.disconnect();
  place();
  watchToast = new ResizeObserver(place);
  watchToast.observe(feed);
  hide = window.setTimeout(() => {
    node.hidden = true;
    watchToast?.disconnect();
    watchToast = undefined;
  }, time);
}
let copyTimer = 0;
export async function copy(text: string) {
  const reader = document.querySelector<HTMLDialogElement>("#immersive[open]");
  function feedback(label: string) {
    if (!reader) return toast(label);
    const status = reader.querySelector<HTMLElement>("#readerFeedback");
    if (!reader.open || !status) return;
    clearTimeout(copyTimer);
    status.textContent = label;
    copyTimer = window.setTimeout(() => (status.textContent = ""), 2300);
  }
  if (!text) return feedback(msg("没有可复制的内容"));
  try {
    await navigator.clipboard.writeText(text);
    feedback(msg("已复制"));
  } catch {
    if (reader && !reader.open) return;
    const t = el("textarea", "clip");
    t.readOnly = true;
    t.value = text;
    const prior = document.activeElement;
    (reader ?? document.body).append(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    t.remove();
    if (reader && prior instanceof HTMLElement) prior.focus({ preventScroll: true });
    feedback(ok ? msg("已复制") : msg("请长按文字复制"));
  }
}
// `files`: this text is a reply of an open session, so the host can look up what it names.
type Budget = { left: number; files: boolean };
export type NamedFile = { path: string; label: string };
function webLink(label: string, url: URL) {
  const link = el("a", "web-link");
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  // Show where it leads unless the words are that address already.
  const start = `${url.protocol}//${url.host}`,
    rest = label.slice(start.length);
  if (!label.toLowerCase().startsWith(start) || !/^(?:[/?#]|$)/.test(rest))
    link.append(" ", el("small", "", url.host));
  return link;
}
function fileLink(label: string, path: string) {
  const link = el("a", "file-link");
  link.setAttribute("role", "button");
  link.tabIndex = 0;
  link.append(glyph("documents"));
  const open = () =>
    link.dispatchEvent(new CustomEvent<NamedFile>("file-named", { bubbles: true, detail: { path, label } }));
  link.onclick = open;
  link.onkeydown = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    open();
  };
  return link;
}
function inline(field: HTMLElement, src: string, budget: Budget, links = true) {
  for (const piece of pieces(src, budget.files, links)) {
    if (typeof piece === "string") appendMath(field, piece, budget);
    else if (piece.kind === "code") field.append(el("code", "", piece.text));
    else if (piece.kind === "bold") {
      const strong = el("strong", "");
      inline(strong, piece.text, budget, links);
      field.append(strong);
    } else {
      const { label, code } = piece,
        web = piece.kind === "web",
        link = web ? webLink(label, piece.url) : fileLink(label, piece.path),
        words = document.createElement("span");
      if (code) words.append(el("code", "", label));
      else inline(words, label, budget, false);
      if (web) link.prepend(...words.childNodes);
      else link.append(...words.childNodes);
      field.append(link);
    }
  }
}
export function paintCode(pre: HTMLElement, src: string, lang: string) {
  // Very large snippets are still selectable and copyable. Avoid building
  // tens of thousands of syntax spans on a phone.
  if (src.length > 60000) {
    pre.textContent = src;
    return;
  }
  if (lang === "diff" || lang === "patch") {
    src.split("\n").forEach((v, i) => {
      if (i) pre.append("\n");
      pre.append(
        el("span", v.startsWith("+") ? "pos" : v.startsWith("-") ? "neg" : v.startsWith("@@") ? "kw" : "", v),
      );
    });
    return;
  }
  if (
    !/^(js|javascript|ts|typescript|tsx|jsx|json|python|py|bash|sh|zsh|sql|rust|go|java|css|rs)$/i.test(lang)
  ) {
    pre.textContent = src;
    return;
  }
  for (const p of src.split(
    /(\/\/[^\n]*|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\b(?:const|return|let|var|function|async|await|class|type|new|if|else|for|while|def|import|export|from|in|as|select|where|try|catch|throw|true|false|null|[0-9]+)\b)/gi,
  )) {
    if (!p) continue;
    if (p.startsWith("//") || p.startsWith("#")) pre.append(el("span", "comment", p));
    else if (/^["'0-9]/.test(p)) pre.append(el("span", "lit", p));
    else if (
      /^[a-z]+$/i.test(p) &&
      /^(const|return|let|var|function|async|await|class|type|new|if|else|for|while|def|import|export|from|in|as|select|where|try|catch|throw|true|false|null)$/i.test(
        p,
      )
    )
      pre.append(el("span", "kw", p));
    else pre.append(p);
  }
}
// A table wider than the page fades out on the side where it goes on.
let widths: ResizeObserver | undefined;
function fade(scroll: Element) {
  const left = scroll.scrollWidth - scroll.clientWidth - scroll.scrollLeft;
  scroll.classList.toggle("more-right", left > 4);
}
export function tableScroll(table: HTMLElement) {
  const scroll = el("div", "table-scroll");
  scroll.tabIndex = 0;
  scroll.onscroll = () => fade(scroll);
  scroll.append(table);
  widths ??= new ResizeObserver((all) => all.forEach((x) => fade(x.target)));
  widths.observe(scroll);
  return scroll;
}
export type Pin = (row: Row, part?: string, lang?: string) => void;
function grid(block: Extract<Block, { kind: "grid" }>, budget: Budget) {
  const table = el("table", "output-grid");
  const head = table.createTHead().insertRow();
  const body = table.createTBody();
  const columns = block.header.length;
  table.classList.toggle("wide", columns > 3);
  const numeric = block.header.map(
    (_, i) =>
      block.rows.length > 0 &&
      block.rows.every((row) => /^[-+−]?[\d.,]+(?:%|\s?(?:ms|s|k|MB|倍|元|次))?$/.test(row[i]) || !row[i]),
  );
  const cell = (row: HTMLTableRowElement, label: string, j: number, header = false) => {
    const n = el(header ? "th" : "td", "");
    const alignment = block.align[j] || (numeric[j] ? "right" : "left");
    n.className = "align-" + alignment;
    if (header) n.scope = "col";
    inline(n, label, budget);
    row.append(n);
  };
  block.header.forEach((v, j) => cell(head, v, j, true));
  for (const values of block.rows) {
    const row = body.insertRow();
    values.forEach((v, j) => cell(row, v, j));
  }
  const scroll = tableScroll(table);
  scroll.setAttribute("role", "region");
  scroll.setAttribute(
    "aria-label",
    msg("表格 · ") + block.header.join(isEnglish() ? ", " : "、").slice(0, 80),
  );
  return scroll;
}
function prose(field: HTMLElement, text: string, budget: Budget) {
  for (const block of blocks(text)) {
    if (block.kind === "grid") field.append(grid(block, budget));
    else if (block.kind === "list") {
      const list = el(block.items[0].number === undefined ? "ul" : "ol", "output-list");
      for (const entry of block.items) {
        const li = el("li", "");
        if (entry.number !== undefined) li.value = entry.number;
        inline(li, entry.text, budget);
        list.append(li);
      }
      field.append(list);
    } else {
      const node =
        block.kind === "title"
          ? el("strong", "heading")
          : block.kind === "quote"
            ? el("blockquote", "output-quote")
            : el("p", "output-p");
      inline(node, block.text, budget);
      field.append(node);
    }
  }
}
type PinCode = (part: string, lang: string) => void;

function addDiagram(kind: Diagram, src: string, title: HTMLElement, body: HTMLElement, pre: HTMLElement) {
  const swap = el("button", "diagram-source", msg("源码"));
  swap.type = "button";
  pre.hidden = true;
  const slot = diagramSlot(kind, src, (img) => {
    const scroll = body.closest<HTMLElement>("#feed, #refScroll, #immersiveScroll");
    const above = scroll && body.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top;
    const before = above ? body.offsetHeight : 0;
    if (img) {
      const zoom = el("button", "diagram-zoom");
      zoom.type = "button";
      zoom.style.setProperty("--drawing-width", img.width + "px");
      zoom.append(img);
      const setZoom = (large: boolean) => {
        zoom.setAttribute("aria-pressed", String(large));
        zoom.title = large ? msg("缩小图表") : msg("放大图表");
        zoom.setAttribute("aria-label", img.alt + " · " + zoom.title);
        slot.scrollTop = slot.scrollLeft = 0;
      };
      setZoom(false);
      zoom.onclick = () => setZoom(zoom.getAttribute("aria-pressed") !== "true");
      slot.replaceChildren(zoom);
      const full = el("button", "diagram-full");
      full.type = "button";
      full.title = msg("全屏看图");
      full.setAttribute("aria-label", full.title);
      full.setAttribute("aria-haspopup", "dialog");
      full.setAttribute("aria-controls", "diagramViewer");
      full.append(glyph("expandPage"));
      slot.after(full);
    } else {
      swap.remove();
      slot.classList.add("diagram-error");
      slot.textContent = msg("图表无法预览，已显示源码。");
      slot.hidden = pre.hidden = false;
    }
    slot.removeAttribute("aria-busy");
    if (above) scroll.scrollTop += body.offsetHeight - before;
    body.dispatchEvent(new Event("diagram-ready", { bubbles: true }));
  });
  slot.setAttribute("aria-busy", "true");
  slot.textContent = msg("正在绘图…");
  swap.onclick = () => {
    if (body.hidden) title.querySelector<HTMLButtonElement>(".codeFold")!.click();
    slot.hidden = pre.hidden;
    pre.hidden = !pre.hidden;
    swap.textContent = pre.hidden ? msg("源码") : msg("看图");
  };
  title.append(swap);
  body.prepend(slot);
}

export function codeBox(src: string, name: string, pin?: PinCode) {
  const kind = diagramKind(name, src);
  const title = el("div", "codehead"),
    box = el("div", "codebox"),
    body = el("div", "codebody"),
    pre = el("pre", "");
  paintCode(pre, src, name);
  const toggle = el("button", "codeFold");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "true");
  toggle.setAttribute("aria-label", kind ? msg("折叠或展开图表") : msg("折叠或展开代码"));
  toggle.append(glyph("chev"), el("span", "", kind || name || "code"));
  if (!kind) toggle.append(el("span", "count", quantity(src.split("\n").length, " 行")));
  toggle.onclick = () => {
    body.hidden = !body.hidden;
    toggle.setAttribute("aria-expanded", String(!body.hidden));
  };
  title.append(toggle);
  body.append(pre);
  if (kind) {
    box.dataset.diagram = kind;
    addDiagram(kind, src, title, body, pre);
  }
  if (pin)
    title.append(
      action(msg("分栏预览这段代码"), "split", () => pin(src, name || kind || "text"), "pin-code"),
    );
  title.append(action(msg("复制代码"), "copy", () => void copy(src), "copy-code"));
  box.append(title, body);
  return box;
}

export function formatText(node: HTMLElement, text: string, pin?: PinCode, preview = false, files = false) {
  const budget = { left: 24, files };
  const normalized = text.replace(/\r\n?/g, "\n");
  let offset = 0;
  for (const { start, end, source, name, pending } of codeBlocks(normalized, 0, preview)) {
    if (start > offset) prose(node, normalized.slice(offset, start), budget);
    if (pending) {
      // A clipped fence is not a standalone example. Don't display path
      // coordinates as prose or offer to copy/pin an incomplete diagram.
      const kind = diagramKind(name, source);
      if (kind) node.append(el("p", "partial-diagram", kind + " · " + msg("加载全文后查看完整图表。")));
      else node.append(el("p", "output-p", normalized.slice(start)));
      return;
    }
    node.append(codeBox(source, name.slice(0, 30), pin));
    offset = end;
  }
  if (offset < normalized.length) prose(node, normalized.slice(offset), budget);
}

// Freeze completed diagrams and keep a single text node for the growing
// suffix. A revised prefix invalidates the old drawing, even with the same id.
export function streamReply(root: HTMLElement, value: string, final?: Element | null) {
  if (!value) {
    // Preserve zoom, scroll and source selection when the final row replaces
    // the partial one. Only the final row owns the pin action and message id.
    if (final?.matches(".assistant") && root.querySelector("[data-diagram]")) {
      const drafts = root.querySelectorAll<HTMLElement>("[data-diagram]");
      final.querySelectorAll<HTMLElement>("[data-diagram]").forEach((box, i) => {
        const draft = drafts[i];
        if (!draft || draft.dataset.diagram !== box.dataset.diagram) return;
        if (box.querySelector("pre")!.textContent !== draft.querySelector("pre")!.textContent) return;
        const pin = box.querySelector(".pin-code");
        if (pin) draft.querySelector(".copy-code")!.before(pin);
        box.replaceWith(draft);
      });
    }
    return root.replaceChildren();
  }
  const text = value.replace(/\r\n?/g, "\n");
  let row = root.firstElementChild as HTMLElement | null;
  if (!row) {
    row = line({ role: "assistant", id: "", at: Date.now(), text: "" }, "", true);
    root.append(row);
  }
  const field = row.querySelector<HTMLElement>(".text")!;
  const previous = row.dataset.full || "";
  let offset = Number(field.dataset.until || 0);
  const reset = !text.startsWith(previous) || (offset > 0 && offset < text.length && text[offset] !== "\n");
  if (reset) {
    field.replaceChildren();
    offset = 0;
  }
  row.dataset.full = text;
  const tail = field.lastChild as Text | null;
  const changed = text.slice(previous.length);
  const waiting = field.hasAttribute("data-receiving");
  if (
    !reset &&
    waiting &&
    !/[`~]/.test(changed) &&
    !text.includes("</svg>", Math.max(0, previous.length - 5))
  )
    return;
  let suffix;
  if (reset || waiting || /[`~>\n]/.test(changed)) {
    field.removeAttribute("data-receiving");
    for (const part of codeBlocks(text, offset, true)) {
      const kind = diagramKind(part.name, part.source);
      if (!kind) continue;
      if (part.pending) {
        // Don't flood the terminal with path coordinates while a drawing is arriving.
        suffix = text.slice(offset, part.start) + kind + " · " + msg("正在绘图…");
        field.setAttribute("data-receiving", "");
        break;
      }
      tail?.remove();
      if (part.start > offset) field.append(text.slice(offset, part.start));
      field.append(codeBox(part.source, part.name));
      offset = part.end;
    }
    field.dataset.until = String(offset);
  }
  suffix ??= text.slice(offset);
  if (tail?.parentNode === field) tail.data = suffix;
  else field.append(document.createTextNode(suffix));
}
const names: Record<Role, string> = {
  get mac() {
    return msg("Mac").toLowerCase();
  },
  phone: "you",
  assistant: "omp",
  command: "",
  tool: "",
  output: "",
  error: "!",
};
export function line(
  row: Row,
  label = "",
  partial = false,
  pin?: Pin,
  messages?: (row: Row) => void,
  more?: ReplyButton,
) {
  const container = el("div", "line " + row.role);
  const time = el("time", "", hhmm(row.at));
  time.dateTime = new Date(row.at).toISOString();
  const prefix = el("button", "prefix", names[row.role]);
  if (!names[row.role])
    prefix.append(glyph(row.role === "command" ? "prompt" : row.role === "tool" ? "sliders" : "newline"));
  prefix.setAttribute("aria-label", msg("复制这行 · ") + names[row.role]);
  prefix.title = msg("复制这条消息");
  prefix.onclick = () => void copy(container.dataset.full ?? row.text);
  const body = el("div", "text");
  const skill = row.role === "phone" || row.role === "mac" ? skillEcho(row.text) : undefined;
  if (skill) {
    body.append(
      el("code", "skill-name", "skill://" + skill.skill),
      document.createTextNode(" " + skill.task),
    );
    container.dataset.full = skill.command;
  } else if (!partial && row.role === "assistant") {
    const long = messages && (row.text.length > 1400 || row.text.split("\n", 25).length >= 25);
    if (row.more) container.dataset.replySize = String(row.text.length);
    const target = long ? el("div", "reply-full") : body;
    formatText(
      target,
      row.text,
      pin ? (v, n) => pin(row, v, n) : undefined,
      !!row.more && row.text.length < row.more.total,
      !!messages,
    );
    if (long) {
      const fold = el("button", "reply-fold");
      fold.type = "button";
      const preview = el("span", "", row.text.replace(/\s+/g, " ").trim().slice(0, 52) + "…");
      const set = (open: boolean) => {
        fold.setAttribute("aria-expanded", String(open));
        fold.setAttribute("aria-label", open ? msg("收起长回复") : msg("展开长回复"));
        fold.replaceChildren(
          glyph("right"),
          el("span", "", open ? msg("收起长回复") : msg("展开回复")),
          el("small", "", row.text.length + msg(" 字符")),
        );
        if (!open) fold.append(preview);
        target.hidden = !open;
      };
      set(true);
      fold.onclick = () => set(target.hidden);
      if (row.more && more) {
        const head = el("div", "reply-actions");
        head.append(fold, more(row));
        target.append(more(row));
        body.append(head, target);
      } else body.append(fold, target);
    }
  } else body.textContent = row.role === "tool" ? toolText(row.text) : row.text;
  if (row.receipt && row.role === "phone") {
    const ok = el("span", "receipt");
    ok.append(glyph("tick"));
    ok.title = msg("已进入会话");
    ok.setAttribute("aria-label", msg("已进入会话"));
    body.append(ok);
  }
  if (label) body.append(el("span", "receipt", " · " + label));
  if (row.role === "tool" && row.text.includes("失败")) container.classList.add("failed");
  if (row.role === "tool" && !row.text.includes("失败")) container.classList.add("succeeded");
  if (
    pin &&
    !partial &&
    (row.role === "assistant" || row.role === "output") &&
    !body.querySelector(".codebox") &&
    (row.text.length > 30 || row.text.includes("\n"))
  ) {
    const btn = action(msg("分栏预览这条输出"), "pin", () => pin(row), "pin-row");
    body.prepend(btn);
  }
  if (messages && ["phone", "mac", "assistant"].includes(row.role) && !partial) {
    const menu = action(msg("消息操作 · ") + names[row.role], "more", () => messages(row), "message-more");
    menu.setAttribute("aria-haspopup", "dialog");
    menu.setAttribute("aria-controls", "messageDialog");
    body.prepend(menu);
  }
  container.append(time, prefix, body);
  container.dataset.row = row.id;
  return container;
}
