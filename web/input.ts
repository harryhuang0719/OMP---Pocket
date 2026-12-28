import { msg, uiLabel } from "./locale.ts";
import { hubVersion } from "../src/project-hub.ts";
import { attachCaret } from "./caret.ts";
import { skillRows } from "./skills.ts";
import { $, el } from "./render.ts";
import {
  definitions,
  legacyShortcut,
  parseLine,
  type Archive,
  type MacRecord,
  type CommandSpec,
} from "../src/commands.ts";
import type { Room } from "./ui.ts";
export type Candidate = {
  name: string;
  desc: string;
  value: string;
  kind?: "complete" | "argument" | "use" | "pick" | "run" | "fill";
  long?: boolean;
};
export function editor(actions: {
  current: () => Room | undefined;
  models: () => string[];
  command: (line: string) => Promise<void>;
  send: () => void;
  attached: () => boolean;
  resize: () => void;
  scopes: () => boolean;
  control: () => boolean;
  projects: () => boolean;
  voice: () => boolean;
  demo: boolean;
  version: () => number;
  canReturn: () => boolean;
  canAdvance: () => boolean;
  canQuote: () => boolean;
  canListUnread: () => boolean;
  nativeNew: () => boolean;
  skillNames: () => Promise<string[]>;
  canBrowse: () => boolean;
  closeSkills: () => boolean;
  recentSkills: string[];
  book: () => import("../src/shared.ts").LibraryView;
  archive: () => Archive[];
  desktop: () => MacRecord[] | undefined;
  relay: () => string | undefined;
  rooms: () => Room[];
  history: () => string[];
  draft: () => void;
  stop: () => void;
  copy: () => void;
  find: () => void;
  cls: () => void;
}) {
  const input = $<HTMLTextAreaElement>("input"),
    box = $("menu"),
    choices = $("choices");
  let items: Candidate[] = [],
    position = -1,
    history = -1,
    old = "",
    composing = false,
    triggered = 0,
    explicit = false;
  const name = (v: string) => v.toLocaleLowerCase().trim();
  let searchId = 0;
  function dismiss() {
    searchId++;
    box.classList.remove("skill-options");
    box.hidden = true;
    $("dockCommand").setAttribute("aria-expanded", "false");
    position = -1;
    items = [];
    choices.replaceChildren();
    input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-expanded", "false");
    explicit = false;
  }
  function mark(n: number, scroll = true) {
    if (!items.length) return;
    position = (n + items.length) % items.length;
    Array.from(choices.children).forEach((v, i) => {
      v.classList.toggle("active", i === position);
      v.setAttribute("aria-selected", String(i === position));
    });
    const active = choices.children[position] as HTMLElement;
    input.setAttribute("aria-activedescendant", active.id);
    if (scroll) {
      const y = active.getBoundingClientRect(),
        b = choices.getBoundingClientRect();
      if (y.top < b.top) choices.scrollTop += y.top - b.top;
      if (y.bottom > b.bottom) choices.scrollTop += y.bottom - b.bottom;
    }
  }
  function show(title: string, rows: Candidate[], force = false, empty = msg("未找到命令。按 Esc 返回。")) {
    box.classList.toggle("skill-options", title === msg("技能"));
    if (title !== msg("技能")) searchId++;
    items = rows;
    box.hidden = false;
    $("dockCommand").setAttribute("aria-expanded", "true");
    explicit = force;
    position = -1;
    input.setAttribute("aria-expanded", "true");
    $("menuScope").textContent = title + " · " + rows.length;
    $("menuSkills").hidden = !(actions.canBrowse() && (title === msg("命令") || title === msg("保留草稿")));
    $("menuHint").textContent = force ? msg("↑↓ 选择　↵ 确认") : msg("Tab 补全　↵ 执行");
    choices.replaceChildren();
    if (!rows.length) {
      choices.append(el("p", "none", empty));
      return;
    }
    const doc = document.createDocumentFragment();
    rows.forEach((row, i) => {
      const b = el("button", "option" + (row.long ? " long" : ""));
      b.id = "opt-" + i;
      b.setAttribute("role", "option");
      b.type = "button";
      b.tabIndex = -1;
      b.append(el("b", "", row.name), el("small", "", row.desc));
      if (title === msg("技能")) b.setAttribute("aria-label", msg("填入技能 ") + row.name);
      b.onclick = () => accept(i, true);
      b.addEventListener("mousedown", (e) => e.preventDefault());
      doc.append(b);
    });
    choices.append(doc);
    choices.scrollTop = 0;
    mark(0, false);
  }
  function fill(text: string, withMenu = true) {
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    actions.draft();
    actions.resize();
    if (withMenu) suggest();
    else dismiss();
    input.focus({ preventScroll: true });
  }
  function accept(i: number, execute: boolean) {
    const opt = items[i];
    if (!opt) return;
    if (opt.kind === "fill" || opt.kind === "complete") {
      if (opt.value === "/skill " && input.value.trim() && !/^[/／]/.test(input.value.trimStart())) {
        dismiss();
        void actions.command("/skills");
        return;
      }
      fill(opt.value, opt.kind === "complete");
      return;
    }
    if (!execute && opt.kind !== "pick") {
      fill(opt.value, false);
      return;
    }
    dismiss();
    if (opt.kind === "pick" || execute) {
      void actions.command(opt.value);
      return;
    }
    fill(opt.value, false);
  }
  // Both menus must agree, including when the input already holds a draft.
  const getCommands = () => {
    const s = actions.current(),
      kind = s?.info?.kind,
      host = actions.scopes(),
      controller = actions.control(),
      control = controller && host,
      writable = control && s?.access === "control",
      browse = actions.canBrowse(),
      aliases = browse ? actions.book().shortcuts : [],
      version = actions.demo ? Infinity : actions.version();
    return definitions.filter(({ name, group }) => {
      if (aliases.length && legacyShortcut(name) && aliases.some((v) => v.alias === name)) return false;
      switch (name) {
        case "usage":
          return !!s;
        case "voice":
          return actions.voice();
        case "skills":
        case "skill":
        case "shortcut":
          return browse;
        case "back":
          return actions.canReturn();
        case "next":
          return actions.canAdvance();
        case "project":
          return actions.projects();
        case "materials":
          return actions.projects() && version >= 22;
        case "hub":
          return actions.projects() && version >= hubVersion;
        case "search":
        case "bookmarks":
        case "new":
        case "lab":
          return control;
        case "isolated":
          return control && actions.nativeNew();
        case "resume":
          return host;
        case "mac":
          return control && (!!actions.desktop() || !!actions.relay());
        case "attach":
          return host;
        case "history":
        case "copy":
        case "find":
        case "cls":
        case "pin":
        case "split":
        case "unpin":
        case "changes":
        case "outline":
        case "reader":
        case "artifacts":
          return !!s;
        case "get":
        case "review":
        case "accept":
        case "relay":
        case "unread":
          return writable && !s.lab;
        case "progress":
          return writable && !s.lab && version >= 17;
        case "quote":
          return actions.canQuote();
        case "context":
        case "model":
        case "session":
        case "tools":
        case "effort":
          return !!s && controller;
        case "close":
          return control && !!s;
        case "handoff":
          return writable && kind === "workspace" && !!actions.desktop() && !actions.demo;
        case "steer":
        case "stop":
          return writable && s.working && !s.stopping;
        case "cancel":
          return writable && !!s.queue?.items.length;
        case "proof":
        case "slow":
          return controller && !!s?.lab;
        case "queue":
          return writable && !s.lab;
        case "agents":
        case "hosts":
        case "home":
        case "recover":
        case "tasks":
        case "notify":
        case "resources":
        case "health":
          return host;
      }
      return group === "screen" || (writable && (group === "all" || group === kind));
    });
  };
  function describe(c: CommandSpec) {
    if (c.name === "new")
      return actions.nativeNew() ? msg("Mac 原生 · 本机技能与 MCP") : msg("隔离工作区 · YOLO");
    if (c.name === "mac" && !actions.desktop()) return msg("仅主动分享");
    if (actions.current()?.info?.kind !== "workspace") {
      if (c.name === "model") return msg("查看当前模型（只读）");
      if (c.name === "effort") return msg("查看当前推理强度（只读）");
      if (c.name === "tools") return actions.canBrowse() ? msg("查看主机工具目录") : msg("查看会话工具说明");
    }
    return uiLabel(c.desc);
  }
  const allUnread = () => ({
    name: "/unread all",
    desc: msg("查看未读会话"),
    value: "/unread all",
    kind: "run" as const,
  });
  function list(filter = "", force = false) {
    const text = name(filter);
    const matches = getCommands()
      .filter((c) => c.name !== "command" || !!text)
      .map((c) => {
        const terms = [c.name, ...c.aliases];
        const score = terms.some((n) => n === text)
          ? 0
          : c.name.startsWith(text)
            ? 1
            : terms.some((n) => n.startsWith(text))
              ? 1.5
              : terms.some((n) => n.includes(text)) ||
                  c.desc.includes(text) ||
                  describe(c).toLowerCase().includes(text)
                ? 2
                : 3;
        return { score, c };
      })
      .filter((x) => x.score < 3)
      .sort((a, b) => a.score - b.score);
    const rows = matches.map(({ c }) => {
      const arg = c.hint.startsWith("<");
      return {
        name: "/" + c.name + (c.hint === "[名称]" || c.hint.startsWith("<") ? " " + uiLabel(c.hint) : ""),
        desc: describe(c),
        value: "/" + c.name + (arg ? " " : ""),
        kind: (arg ? "complete" : "run") as Candidate["kind"],
      };
    });
    if (
      actions.canListUnread() &&
      (!text || "unread all".includes(text) || name(msg("查看未读会话")).includes(text))
    ) {
      const index = rows.findIndex((x) => x.value === "/unread");
      rows.splice(index < 0 ? rows.length : index + 1, 0, allUnread());
    }
    if (actions.canBrowse()) {
      const search = actions.book().search;
      if (search && [search.skill, search.alias, search.title.toLowerCase()].some((s) => s.includes(text))) {
        const entry = {
          name: "/" + search.alias + msg(" <任务>"),
          desc: search.title,
          value: "/" + search.alias + " ",
          kind: "complete" as const,
        };
        if (text) rows.unshift(entry);
        else rows.push(entry);
      }
      const custom = actions
        .book()
        .shortcuts.filter((t) => t.alias.includes(text) || t.skill.includes(text))
        .sort((a, b) => Number(b.alias === text) - Number(a.alias === text))
        .map((t) => ({
          name: "/" + t.alias,
          desc: t.skill + msg(" · 快捷命令"),
          value: "/" + t.alias + " ",
          kind: "complete" as const,
        }));
      if (text && custom.some((s) => s.name === "/" + text)) rows.unshift(...custom);
      else rows.push(...custom);
    }
    show(msg("命令"), rows, force);
  }
  function sessions(filter = "", force = true) {
    const options: Candidate[] = [];
    const live = actions.rooms();
    for (const s of live)
      options.push({
        name: s.alias,
        desc: (s.working ? msg("忙 · ") : "") + (s.info?.short || s.id.slice(0, 8)),
        kind: "pick",
        value: "/resume " + s.id,
        long: true,
      });
    for (const a of actions.archive().filter((x) => !x.active))
      options.push({
        name: a.alias,
        desc: msg("已保存 · ") + a.short,
        kind: "pick",
        value: "/resume " + a.short,
        long: true,
      });
    for (const entry of actions.desktop() ?? [])
      options.push({
        name: entry.alias,
        desc:
          msg("Mac") +
          " · " +
          {
            live: msg("在线"),
            view: msg("只读"),
            held: msg("占用"),
            unverified: msg("待核对"),
            missing: msg("目录缺失"),
            saved: msg("已存"),
          }[entry.state] +
          " · " +
          entry.key,
        value: "/mac " + entry.key,
        kind: "pick",
        long: true,
      });
    show(
      msg("会话"),
      options.filter((x) => name(x.name + " " + x.desc).includes(name(filter))),
      force,
      msg("暂无会话。使用 /new 新建。"),
    );
  }
  function models(filter = "", force = true) {
    const r = actions.current();
    const selected = r?.info?.provider + "/" + r?.info?.model;
    const choices = actions
      .models()
      .filter((x) => x.toLowerCase().includes(filter.toLowerCase()))
      .map((x) => ({
        name: (x === selected ? "* " : "") + x.split("/").slice(1).join("/"),
        desc: x.split("/")[0],
        value: "/model " + x,
        kind: "pick" as const,
        long: true,
      }));
    show(msg("可选模型"), choices, force, msg("未匹配模型，继续输入或按 Esc 取消。"));
  }
  function matchSkills(value: string, filter: string) {
    const id = ++searchId,
      room = actions.current()?.id;
    function valid() {
      return (
        id === searchId &&
        room === actions.current()?.id &&
        input.value.trimStart() === value &&
        !composing &&
        actions.canBrowse()
      );
    }
    show(msg("技能"), [], false, msg("正在读取 Mac 技能…"));
    $("menuHint").textContent = msg("Tab 填入");
    void actions
      .skillNames()
      .then((names) => {
        if (!valid()) return;
        const rows = skillRows(
          names,
          filter,
          [...actions.book().favorites, ...actions.recentSkills],
          actions.book().search,
        ).map(({ name, hint }) => ({
          name,
          desc: hint,
          value: "/skill " + name + " ",
          kind: "fill" as const,
        }));
        show(
          msg("技能"),
          rows,
          false,
          names.length ? msg("未匹配到技能，可继续输入或按 Esc。") : msg("Mac 尚未报告技能。"),
        );
        $("menuHint").textContent = msg("Tab 或 ↵ 填入");
      })
      .catch(() => {
        if (valid()) show(msg("技能"), [], false, msg("未能读取。用 /skills 重试，或直接输入完整任务。"));
      });
  }
  function suggest() {
    if (composing) return;
    const v = input.value.trimStart();
    if (!v.startsWith("/") && !v.startsWith("／")) {
      dismiss();
      return;
    }
    const skill = /^[/／]skill(?:[ \t]+|:)([^\s:]*)$/i.exec(v);
    if (skill && actions.canBrowse()) {
      matchSkills(v, skill[1]);
      return;
    }
    const c = parseLine(v);
    if (!c) {
      dismiss();
      return;
    }
    if (/^[/／]unread\s/i.test(v) && actions.canListUnread() && "all".startsWith(c.args.toLowerCase())) {
      show(msg("命令"), [allUnread()]);
      return;
    }
    if (/^[/／](?:command|commands|help)\s/i.test(v)) {
      list(c.args, true);
      return;
    }
    if (/^[/／](?:mac|desktop)\s/i.test(v)) {
      const rows = (actions.desktop() || []).filter((i) =>
        name(i.alias + " " + i.project + " " + i.key).includes(name(c.args)),
      );
      show(
        msg("Mac"),
        rows.map((i) => ({
          name: i.alias,
          desc: i.project + " · " + i.key,
          value: "/mac " + i.key,
          kind: "pick",
          long: true,
        })),
        false,
        actions.desktop() ? msg("未找到 Mac 会话。") : msg("仅主动分享") + " · /attach",
      );
      return;
    }
    if (/^[/／](?:resume|sessions)\s/i.test(v)) {
      sessions(c.args, false);
      return;
    }
    if (/^[/／](?:model|models|switch)\s/i.test(v) && actions.models().length) {
      models(c.args, false);
      return;
    }
    if (/^[/／](?:effort|thinking)\s/i.test(v) && actions.current()?.info?.kind === "workspace") {
      const options = ["off", "low", "medium", "high", "xhigh", "max", "persistent"];
      show(
        msg("推理强度"),
        options
          .filter((x) => x.startsWith(c.args))
          .map((x) => ({
            name: x,
            desc: actions.current()?.info?.effort === x ? msg("当前") : "",
            value: "/effort " + x,
            kind: "pick",
          })),
      );
      return;
    }
    if (/\s/.test(v)) {
      dismiss();
      return;
    }
    list(v.slice(1));
  }
  function historyMove(step: number) {
    if (!box.hidden) {
      mark(position + step);
      return;
    }
    const rows = actions.history();
    if (!rows.length) return;
    if (history < 0) {
      if (step > 0) return;
      old = input.value;
    }
    history = Math.max(-1, Math.min(rows.length - 1, history - step));
    fill(history < 0 ? old : rows[history], false);
  }
  function complete() {
    if (composing) return;
    if (!box.hidden && items[position]) {
      const choice = items[position];
      if (choice.kind === "fill" || choice.value === "/skill ") return accept(position, false);
      fill(choice.value + (choice.kind === "run" && parseLine(choice.value)?.spec?.hint ? " " : ""), false);
    } else if (!input.value) fill("/");
    else if (input.value.startsWith("/")) suggest();
    else insert("  ");
  }
  function insert(extra: string) {
    const start = input.selectionStart,
      end = input.selectionEnd;
    if (input.value.length + extra.length - (end - start) > input.maxLength) return;
    input.setRangeText(extra, start, end, "end");
    input.focus({ preventScroll: true });
    history = -1;
    actions.draft();
    actions.resize();
    suggest();
  }
  function escape() {
    if (composing) return;
    if (!box.hidden) {
      dismiss();
      return;
    }
    if (actions.closeSkills()) return;
    if (input.value.startsWith("/") || input.value.startsWith("／")) {
      fill("", false);
      return;
    }
    input.blur();
  }
  function submit() {
    if (composing || performance.now() < triggered) return;
    const raw = input.value.trim();
    const c = parseLine(raw);
    if (!box.hidden && box.classList.contains("skill-options") && !items.length) return;
    if (!box.hidden && box.classList.contains("skill-options") && items.length && position >= 0) {
      accept(position, false);
      return;
    }
    if (!box.hidden && items.length && (explicit || (position >= 0 && keyMoved) || (!raw && position >= 0))) {
      accept(position, true);
      return;
    }
    if (!raw && !actions.attached()) return;
    if (c) {
      dismiss();
      void actions.command(raw);
      return;
    }
    dismiss();
    actions.send();
  }
  let keyMoved = false;
  function arrow(delta: number) {
    if (!box.hidden) keyMoved = true;
    historyMove(delta);
  }
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    triggered = performance.now() + 55;
    actions.draft();
    actions.resize();
    suggest();
  });
  input.oninput = () => {
    history = -1;
    keyMoved = false;
    actions.draft();
    actions.resize();
    suggest();
  };
  input.onkeydown = (e) => {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      escape();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      complete();
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      if (
        !box.hidden ||
        (!input.value.includes("\n") &&
          (!input.value || history >= 0 || input.selectionStart === input.value.length))
      ) {
        e.preventDefault();
        arrow(e.key === "ArrowUp" ? -1 : 1);
      }
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === "c" && input.selectionStart === input.selectionEnd) {
      e.preventDefault();
      if (input.value) fill("", false);
      else actions.stop();
    }
    if (e.ctrlKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      actions.cls();
    }
    if (e.ctrlKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      actions.find();
    }
  };
  $("composer").onsubmit = (e) => {
    e.preventDefault();
    submit();
  };
  $("closeMenu").onclick = dismiss;
  $("menuSkills").onclick = () => {
    if (!actions.canBrowse()) return dismiss();
    dismiss();
    const v = input.value.trim();
    if (/^[/／](?:(?:command|commands|help)(?:\s.*)?|ski(?:lls?)?)?$/i.test(v)) fill("", false);
    void actions.command("/skills");
  };
  $("keys").addEventListener("mousedown", (e) => e.preventDefault());
  $("slash").onclick = () => {
    if (input.value) insert("/");
    else fill("/");
  };
  $("tabKey").onclick = complete;
  attachCaret(input, $("leftKey"), $("rightKey"), () => composing);
  $("kbdDown").onclick = () => {
    dismiss();
    input.blur();
  };
  $("upKey").onclick = () => arrow(-1);
  $("downKey").onclick = () => arrow(1);
  $("lineKey").onclick = () => insert("\n");
  $("escapeKey").onclick = escape;
  $("copyKey").onclick = actions.copy;
  return {
    dismiss,
    list,
    getCommands,
    describe,
    sessions,
    models,
    show,
    fill,
    reset() {
      dismiss();
      history = -1;
      keyMoved = false;
    },
    get open() {
      return !box.hidden;
    },
  };
}
