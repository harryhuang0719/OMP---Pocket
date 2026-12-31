import { english } from "./english.ts";
import { storage } from "./storage.ts";

// The preference belongs to this browser. Never send it as an OMP command,
// store it in a session, or run a translator over user or model content.
export type Language = "zh" | "en";
export type LanguageChoice = Language | "system";
export const languageKey = "pocket-language-v1";
type Message = keyof typeof english;
export const preference = (value: unknown): LanguageChoice =>
  value === "en" || value === "zh" ? value : "system";
export function resolveLanguage(mode: LanguageChoice, language: string): Language {
  if (mode !== "system") return mode;
  return /^(zh|cmn|yue)(?:[-_]|$)/i.test(language) ? "zh" : "en";
}

function readChoice() {
  try {
    return preference(localStorage.getItem(languageKey));
  } catch {
    return "system";
  }
}
const browserLanguage = () => (typeof window === "undefined" ? "zh" : navigator.language || "zh");
let choice = readChoice(),
  language = resolveLanguage(choice, browserLanguage());
export const isEnglish = () => language === "en";
export const uiLocale = () => (isEnglish() ? "en-US" : "zh-CN");
// Only substitute platform names in Pocket's dictionary. Never rewrite
// arbitrary user names, commands, file paths or terminal output.
let host: import("../src/platform.ts").HostLabel = "Mac";
let refreshStatic: (() => void) | undefined;
export const hostName = () => host;
export function setHostName(value: unknown) {
  if ((value === "Linux" || value === "WSL2" || value === "Mac") && value !== host) {
    host = value;
    refreshStatic?.();
  }
}
function hostMessage(source: Message, text: string) {
  if (host === "Mac") return text;
  if (source.includes("Mac 菜单栏")) {
    const cli = "./omp-pocket project add";
    if (source.endsWith("执行以下命令。") || source.endsWith("运行以下命令。"))
      return isEnglish()
        ? "Register an existing folder from the Pocket directory with this command."
        : "要登记已有文件夹，请在 Pocket 目录运行以下命令。";
    if (source.startsWith("仅创建"))
      return isEnglish()
        ? "Creates an empty folder. Register existing folders with " + cli + "."
        : "仅创建空目录。已有文件夹请在电脑用 " + cli + " 登记。";
    return isEnglish()
      ? "Register existing folders on " + host + " with " + cli + ", then refresh."
      : "在 " + host + " 的 Pocket 目录用 " + cli + " 登记已有目录，再刷新。";
  }
  if (source === "Mac") return host;
  if (isEnglish() && source === "连接我的 Mac") return "Connect to " + host;
  if (isEnglish() && source === "连接你的 Mac") return "Connect to " + host;
  if (isEnglish() && source === "连接 Mac") return "Connect to " + host;
  return text.replace(/\b([Yy]our) Mac\b/g, "$1 " + host + " host").replace(/\bMac\b/g, host);
}
export const msg = (source: Message): string => hostMessage(source, isEnglish() ? english[source] : source);
// Only use with Pocket's own static HTML, command metadata and fixed labels.
export function uiLabel(source: string): string {
  return Object.hasOwn(english, source) ? msg(source as Message) : source;
}
export function localizedLabels<T extends Record<string, string>>(labels: T): Record<keyof T, string> {
  const copy = {} as Record<keyof T, string>;
  for (const [key, value] of Object.entries(labels))
    Object.defineProperty(copy, key, { enumerable: true, get: () => uiLabel(value) });
  return copy;
}

const singular = {
  " 轮": " turn",
  " 个工具": " tool",
  " 个文件": " file",
  " 次工具": " tool call",
  " 次工具 · ": " tool call · ",
  " 次": " call",
  " 次成功调用": " successful call",
  " 行": " line",
  " 份成果": " file",
  " 条批注": " comment",
  " 项后台任务在运行": " background task running",
  " 项": " task",
  " 条会话": " session",
  " 条在线会话": " live session",
  " 份新成果 · 打开预览": " new file · Preview",
  " 步": " step",
} as const;
export function quantity(n: number, unit: keyof typeof singular) {
  return String(n) + (isEnglish() && n === 1 ? singular[unit] : msg(unit));
}

const redraw = new Set<() => void>();
export function onLanguageChange(render: () => void) {
  redraw.add(render);
}

// Dynamic gate messages may change while a device code is pending. Keep just
// their text renderers, not the pairing or sign-in actions.
const gate = new Map<HTMLElement, () => string>();
export function gateText(node: HTMLElement, text: () => string) {
  gate.set(node, text);
  node.textContent = text();
}

// Capture the shipped markup once, before any conversation is mounted.
// A node or attribute subsequently replaced by a renderer belongs to it.
function staticLabels(root: HTMLElement) {
  const bindings: (() => void)[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.matches("script,style")) continue;
    const text = node.textContent ?? "",
      key = text.trim();
    if (!Object.hasOwn(english, key)) continue;
    const target = node;
    let last = text;
    bindings.push(() => {
      if (target.isConnected && target.textContent === last)
        target.textContent = last = text.replace(key, () => uiLabel(key));
    });
  }
  for (const el of document.querySelectorAll(
    "[aria-label],[title],[placeholder],[alt],meta[name=description]",
  )) {
    for (const attr of ["aria-label", "title", "placeholder", "alt", "content"]) {
      const key = el.getAttribute(attr);
      if (!key || !Object.hasOwn(english, key)) continue;
      let last = key;
      bindings.push(() => {
        if (el.isConnected && el.getAttribute(attr) === last) el.setAttribute(attr, (last = uiLabel(key)));
      });
    }
  }
  return () => {
    for (const update of bindings) update();
  };
}

export function installLanguage() {
  const translate = staticLabels(document.body);
  refreshStatic = translate;
  const controls = Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-language]"));
  function apply(mode: LanguageChoice, initial = false) {
    const previous = language;
    choice = mode;
    language = resolveLanguage(mode, browserLanguage());
    document.documentElement.lang = uiLocale();
    for (const button of controls)
      button.setAttribute("aria-pressed", String(button.dataset.language === mode));
    // The push worker has no localStorage. No pairing keys are read or changed.
    if (document.querySelector('meta[name="omp-terminal"]') && (!initial || choice !== "system"))
      void storage("readwrite", (s) => s.put(choice, languageKey)).catch(() => {});
    if (!initial && previous === language) return;
    translate();
    if (!initial) {
      for (const [node, render] of gate) node.textContent = render();
      for (const render of redraw) render();
    }
  }
  for (const button of controls)
    button.onclick = () => {
      const mode = preference(button.dataset.language);
      try {
        localStorage.setItem(languageKey, mode);
      } catch {
        /* Keep this tab usable in private browsing. */
      }
      apply(mode);
    };
  window.addEventListener("languagechange", () => {
    if (choice === "system") apply(choice);
  });
  window.addEventListener("storage", (e) => {
    if (e.key === languageKey || e.key === null) apply(preference(e.newValue));
  });
  apply(choice, true);
}
