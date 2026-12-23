import { localizedLabels, quantity, msg } from "./locale.ts";
import { el, glyph, copy } from "./render.ts";
import { expandPrivate, type SkillDirectory } from "../src/commands.ts";
import type { PrivateSearch } from "../src/shared.ts";

// Only add an alias to names the authenticated OMP actually reported.
// Never read descriptions or tool schemas into the UI.
const hints: Record<string, string> = localizedLabels({
  "project-notes": "项目笔记",
  "code-review": "代码审阅 · Pull request",
  "code-review-tests": "测试覆盖",
  impeccable: "界面设计",
  "research-report": "研究报告",
  "team-doc": "团队文档",
  "team-drive": "团队云盘",
  "team-im": "团队消息",
  "team-sheets": "团队表格",
  "team-base": "团队多维表格",
  "team-calendar": "团队日历",
  "team-mail": "团队邮件",
  "team-wiki": "团队知识库",
  "work-memory": "工作记忆",
});
const normalize = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
export function skillMatch(name: string, filter: string, hint = "") {
  const term = normalize(filter);
  const key = normalize(name);
  if (!term) return 1;
  if (key === term) return 0;
  if (key.startsWith(term)) return 1;
  if (key.includes(term)) return 2;
  if (normalize(hint).includes(term)) return 3;
  return -1;
}

export function skillRows(names: string[], query: string, recent: string[], search?: PrivateSearch) {
  const preferred = [...new Set([...recent, ...(search ? [search.skill] : [])])];
  return names
    .map((name) => {
      const hint =
        name === search?.skill
          ? msg("知识图谱 · /") + search.alias
          : Object.hasOwn(hints, name)
            ? hints[name]
            : name.startsWith("team-")
              ? msg("团队")
              : "";
      const rank = preferred.indexOf(name);
      return { name, hint, score: skillMatch(name, query, hint), rank: rank < 0 ? Infinity : rank };
    })
    .filter((s) => s.score >= 0)
    .sort((a, b) => a.score - b.score || a.rank - b.rank);
}

export function skillCompletion(name: string, draft: string, search?: PrivateSearch) {
  const base = "/skill " + name + " ";
  const current = expandPrivate(draft, search).trimStart();
  const open = /^[/／]skill(?:\s+|:)\S*\s*$/i;
  if (!current || open.test(current) || /^[/／]skill$/i.test(current)) return base;
  // Preserve the task when changing the skill. Other commands stay intact.
  const change = /^[/／]skill(?:\s+|:)\S+\s+([\s\S]+)$/i.exec(current);
  if (change) return base + change[1];
  if (/^[/／!$^]/.test(current)) return;
  return base + draft;
}

export function createLookup(load: (room: string) => Promise<SkillDirectory>) {
  // One in-flight request per active room, never one request per key.
  let cached: { room: string; expires: number; result: Promise<SkillDirectory> } | undefined;
  return {
    read(room: string, refresh = false) {
      if (refresh || !cached || cached.room !== room || cached.expires <= Date.now()) {
        const result = load(room).catch((e) => {
          if (cached?.result === result) cached = undefined;
          throw e;
        });
        cached = { room, expires: Date.now() + 60000, result };
      }
      return cached.result;
    },
    clear() {
      cached = undefined;
    },
  };
}

type Group = "skills" | "servers" | "commands";
type Choice = { name: string; hint: string };
type Actions = {
  search?: PrivateSearch;
  choose: (name: string) => void;
  close: () => void;
  resize: () => void;
  recent: string[];
  favorites: () => string[];
  favorite: (name: string, value: boolean) => Promise<boolean>;
  shortcuts: () => void;
  demo: boolean;
};
function icon(title: string, name: string, run: () => void) {
  const b = el("button", "browse-icon");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.append(glyph(name));
  b.onclick = run;
  return b;
}

// A bounded page of results keeps the scroll surface in the transcript.
// The keyboard stays on the composer until a person explicitly taps search.
export function directoryView(data: SkillDirectory, query: string, actions: Actions) {
  const root = el("section", "directory");
  root.setAttribute("aria-label", actions.demo ? msg("技能示例") : msg("Mac 本机技能和工具"));
  const head = el("div", "directory-head"),
    tabs = el("div", "directory-tabs"),
    list = el("div", "directory-list"),
    foot = el("div", "directory-foot");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", msg("工具类型"));
  const finder = el("div", "directory-search"),
    field = el("input", "skill-filter");
  const total = data.skills.length + data.servers.length + data.commands.length;
  field.type = "search";
  field.placeholder = msg("搜索技能、MCP、命令");
  field.setAttribute("aria-label", msg("搜索技能和工具"));
  field.autocapitalize = "off";
  field.autocomplete = "off";
  field.spellcheck = false;
  field.maxLength = 80;
  field.value = query;
  finder.hidden = !query;
  const toggle = icon(msg("搜索技能和工具"), "search", () => {
    if (!finder.hidden) {
      clear();
      return;
    }
    finder.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    field.focus({ preventScroll: true });
    draw();
  });
  toggle.setAttribute("aria-expanded", String(!finder.hidden));
  const names = { skills: msg("技能"), servers: "MCP", commands: "CLI" };
  const keys = Object.keys(names) as Group[];
  let active: Group = "skills",
    page = 0;
  let pageSize = 6;
  function measure() {
    const w = root.clientWidth;
    const view = root.closest<HTMLElement>("#feed");
    if (!w || !view) return false;
    const fs = parseFloat(getComputedStyle(root).fontSize);
    const columns = w >= Math.max(610, fs * 43) ? 3 : w >= Math.max(311, fs * 24) ? 2 : 1;
    const changed = root.dataset.columns !== String(columns);
    if (changed) root.dataset.columns = String(columns);
    root.classList.toggle("short-list", view.clientHeight < 212);
    root.classList.toggle("flat-list", view.clientHeight < 157);
    const available = view.clientHeight - 132 - (finder.hidden ? 0 : 45);
    const rowHeight = columns === 1 ? Math.max(46, fs * 2.8) : Math.max(50, fs * 3.6);
    const rows = Math.max(1, Math.floor(available / rowHeight));
    const size = Math.min(6, columns * rows);
    if (pageSize === size) return changed;
    page = Math.floor((page * pageSize) / size);
    pageSize = size;
    return true;
  }
  const buttons = keys.map((key) => {
    const b = el("button", "directory-tab");
    b.type = "button";
    b.onclick = () => {
      active = key;
      page = 0;
      draw();
    };
    tabs.append(b);
    return b;
  });
  function clear() {
    field.value = "";
    field.blur();
    finder.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus({ preventScroll: true });
    page = 0;
    draw(true);
  }
  const prev = icon(msg("上一页"), "right", () => {
    if (page > 0) {
      page--;
      draw();
    }
  });
  const next = icon(msg("下一页"), "right", () => {
    page++;
    draw();
  });
  const hint = el("span", "directory-hint"),
    range = el("span", "directory-range");
  range.setAttribute("role", "status");
  prev.classList.add("previous");
  const dismiss = icon(msg("收起工具列表"), "x", actions.close);
  head.append(tabs, toggle, dismiss);
  const clearBtn = icon(msg("清空并收起搜索"), "x", clear);
  finder.append(glyph("search"), field, clearBtn);
  foot.append(hint, prev, range, next);
  root.append(head, finder, list, foot);
  const showAll = el("button", "reset-filter", msg("显示全部"));
  showAll.type = "button";
  showAll.onclick = clear;
  let favoriteOrder = "";
  function draw(preferMatches = false) {
    favoriteOrder = JSON.stringify(actions.favorites());
    measure();
    const q = field.value;
    const groups: Record<Group, Choice[]> = {
      skills: skillRows(
        data.skills,
        q,
        [...actions.favorites(), ...(data.projectSkills ?? []), ...actions.recent],
        actions.search,
      ),
      servers: data.servers
        .filter(([name]) => skillMatch(name, q) >= 0)
        .map(([name, n]) => ({ name, hint: quantity(n, " 个工具") })),
      commands: data.commands.filter((name) => skillMatch(name, q) >= 0).map((name) => ({ name, hint: "" })),
    };
    if (preferMatches && !groups[active].length) active = keys.find((k) => groups[k].length) ?? "skills";
    keys.forEach((k, i) => {
      const b = buttons[i],
        count = groups[k].length;
      b.replaceChildren(document.createTextNode(names[k] + " "), el("span", "", String(count)));
      b.setAttribute("aria-pressed", String(k === active));
      b.disabled = !count;
    });
    const choices = groups[active],
      n = choices.length;
    page = Math.max(0, Math.min(page, Math.ceil(n / pageSize) - 1));
    const start = page * pageSize;
    const isSkills = active === "skills";
    list.replaceChildren();
    list.dataset.category = active;
    for (const { name, hint: detail } of choices.slice(start, start + pageSize)) {
      const b = el("button", "directory-item");
      b.type = "button";
      b.setAttribute("aria-label", isSkills ? msg("填入技能 ") + name : msg("复制 ") + name + " " + detail);
      const label = el("span", "entry-name", name);
      b.append(label);
      if (detail) b.append(el("small", "", detail));
      if (!isSkills) b.append(glyph("copy"));
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => {
        if (isSkills) actions.choose(name);
        else void copy(name);
      };
      if (isSkills) {
        const container = el("div", "skill-row"),
          selected = actions.favorites().includes(name);
        const star = icon((selected ? msg("取消收藏 ") : msg("收藏 ")) + name, "favorIcon", async () => {
          if (star.disabled) return;
          star.disabled = true;
          const ok = await actions.favorite(name, !selected);
          if (ok && root.isConnected) draw();
          star.disabled = false;
        });
        star.classList.add("skill-star");
        star.setAttribute("aria-pressed", String(selected));
        container.append(b, star);
        list.append(container);
      } else list.append(b);
    }
    if (!n) {
      const empty = el(
        "div",
        "directory-empty",
        data.sessionOnly
          ? msg("OMP 只列出了会话命令，未标明技能或 MCP 服务。")
          : total
            ? msg("没有匹配的技能或工具")
            : msg("Mac 未报告技能或工具"),
      );
      if (total) empty.append(showAll);
      list.append(empty);
    }
    hint.textContent = data.sessionOnly
      ? msg("仅会话命令，来源未标明")
      : active === "servers"
        ? msg("工具数 · 点选复制")
        : msg("点名称复制");
    if (isSkills) {
      const edit = el("button", "shortcut-open", msg("快捷命令"));
      edit.type = "button";
      edit.onclick = actions.shortcuts;
      hint.replaceChildren(edit);
    }
    foot.hidden = !n;
    prev.hidden = next.hidden = range.hidden = n <= pageSize;
    prev.disabled = !start;
    next.disabled = start + pageSize >= n;
    range.textContent =
      String(start + 1) + (pageSize > 1 ? "–" + Math.min(n, start + pageSize) : "") + " / " + n;
    actions.resize();
  }
  field.oninput = () => {
    page = 0;
    draw(true);
  };
  field.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      clear();
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const first = list.querySelector<HTMLButtonElement>(".directory-item");
      if (first && active === "skills") first.click();
      else first?.focus();
    }
  };
  // Track the actual feed, including software keyboard resizing. Disconnect
  // as soon as the transient output is dismissed or replaced.
  const observer = new ResizeObserver(() => {
    if (!root.isConnected) {
      observer.disconnect();
      return;
    }
    if (measure()) draw();
    else if (field === document.activeElement) actions.resize();
  });
  draw(true);
  observer.observe(root);
  const feed = document.getElementById("feed");
  if (feed) observer.observe(feed);
  return Object.assign(root, {
    refreshLabels() {
      root.setAttribute("aria-label", actions.demo ? msg("技能示例") : msg("Mac 本机技能和工具"));
      tabs.setAttribute("aria-label", msg("工具类型"));
      field.placeholder = msg("搜索技能、MCP、命令");
      field.setAttribute("aria-label", msg("搜索技能和工具"));
      names.skills = msg("技能");
      showAll.textContent = msg("显示全部");
      for (const [button, label] of [
        [toggle, msg("搜索技能和工具")],
        [prev, msg("上一页")],
        [next, msg("下一页")],
        [dismiss, msg("收起工具列表")],
        [clearBtn, msg("清空并收起搜索")],
      ] as const) {
        button.title = label;
        button.setAttribute("aria-label", label);
      }
      draw();
    },
    syncStars() {
      if (favoriteOrder !== JSON.stringify(actions.favorites()) && root.isConnected) draw();
    },
  });
}
