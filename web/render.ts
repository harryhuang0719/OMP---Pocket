import { toolText } from "./system-copy.ts";
import { quantity, msg, isEnglish } from "./locale.ts";
import { appendMath } from "./math.ts";
import type { Role } from "../src/session.ts";
import { blocks, type Block } from "./prose.ts";
import { skillEcho } from "../src/commands.ts";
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
export function toast(text: string) {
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
  }, 2300);
}
export async function copy(text: string) {
  if (!text) {
    toast(msg("没有可复制的内容"));
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(msg("已复制"));
  } catch {
    const t = el("textarea", "clip");
    t.readOnly = true;
    t.value = text;
    document.body.append(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    t.remove();
    toast(ok ? msg("已复制") : msg("请长按文字复制"));
  }
}
function inline(field: HTMLElement, src: string, budget: { left: number }) {
  const segments = src.split(/(`[^`\n]{1,240}`|\*\*[^*\n]{1,240}\*\*)/g);
  for (const chunk of segments) {
    if (chunk.startsWith("`") && chunk.endsWith("`") && chunk.length > 2)
      field.append(el("code", "", chunk.slice(1, -1)));
    else if (chunk.startsWith("**") && chunk.endsWith("**") && chunk.length > 4)
      field.append(el("strong", "", chunk.slice(2, -2)));
    else appendMath(field, chunk, budget);
  }
}
export function paintCode(pre: HTMLElement, src: string, lang: string) {
  const raw = src.split("\n");
  if (lang === "diff" || lang === "patch") {
    raw.forEach((v, i) => {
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
export type Pin = (row: Row, part?: string, lang?: string) => void;
function grid(block: Extract<Block, { kind: "grid" }>, budget: { left: number }) {
  const scroll = el("div", "table-scroll");
  scroll.setAttribute("role", "region");
  scroll.setAttribute(
    "aria-label",
    msg("表格 · ") + block.header.join(isEnglish() ? ", " : "、").slice(0, 80),
  );
  scroll.tabIndex = 0;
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
  scroll.append(table);
  return scroll;
}
function prose(field: HTMLElement, text: string, budget: { left: number }) {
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
export function formatText(node: HTMLElement, text: string, pin?: (part: string, lang: string) => void) {
  const budget = { left: 24 };
  // Always construct DOM nodes, never execute markup or load remote media from a transcript.
  const blocks = text.replace(/\r\n?/g, "\n").split(/^```([^\n`]*)\n([\s\S]*?)^```[ \t]*$/gm);
  blocks.forEach((block, i) => {
    if (i % 3 === 0) {
      prose(node, block.replace(/^\n+|\n+$/g, ""), budget);
      return;
    }
    if (i % 3 !== 1) return;
    const src = blocks[i + 1].replace(/\n$/, "");
    const name = block.trim().slice(0, 30);
    const title = el("div", "codehead");
    const n = src.split("\n").length;
    const box = el("div", "codebox"),
      body = el("div", "codebody");
    const pre = el("pre", "");
    paintCode(pre, src, name);
    const toggle = el("button", "codeFold");
    toggle.setAttribute("aria-expanded", "true");
    toggle.setAttribute("aria-label", msg("折叠或展开代码"));
    toggle.append(glyph("chev"), el("span", "", name || "code"), el("span", "count", quantity(n, " 行")));
    toggle.onclick = () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
    };
    title.append(toggle);
    if (pin) title.append(action(msg("分栏预览这段代码"), "split", () => pin(src, name), "pin-code"));
    title.append(action(msg("复制代码"), "copy", () => void copy(src), "copy-code"));
    body.append(pre);
    box.append(title, body);
    node.append(box);
  });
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
export type Row = { id: string; at: number; role: Role; text: string; receipt?: string };
export function line(row: Row, label = "", partial = false, pin?: Pin, messages?: (row: Row) => void) {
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
    const target = long ? el("div", "reply-full") : body;
    formatText(target, row.text, pin ? (v, n) => pin(row, v, n) : undefined);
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
      body.append(fold, target);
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
