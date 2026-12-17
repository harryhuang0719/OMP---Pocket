import { msg } from "./locale.ts";
import { $, el, glyph } from "./render.ts";
import { skillRows } from "./skills.ts";
import type { Organize } from "../src/shared.ts";

// Keep the original names for the command. Human-readable hints are search
// aliases only. This panel never adds a skill to the Mac's signed directory.
export function groupedSkills(
  names: string[],
  favorites: string[],
  recent: string[],
  query = "",
  preferred: string[] = [],
  search?: import("../src/shared.ts").PrivateSearch,
) {
  const rows = skillRows(names, query, [...favorites, ...preferred, ...recent], search);
  if (query.trim()) return [{ label: msg("搜索结果"), rows }];
  const saved = new Set(favorites),
    project = new Set(preferred),
    used = new Set(recent);
  return [
    { label: msg("已收藏"), rows: rows.filter((r) => saved.has(r.name)) },
    { label: msg("项目常用"), rows: rows.filter((r) => !saved.has(r.name) && project.has(r.name)) },
    {
      label: msg("最近使用"),
      rows: rows.filter((r) => !saved.has(r.name) && !project.has(r.name) && used.has(r.name)),
    },
    {
      label: saved.size || used.size || project.size ? msg("其他技能") : msg("全部技能"),
      rows: rows.filter((r) => !saved.has(r.name) && !project.has(r.name) && !used.has(r.name)),
    },
  ].filter((group) => group.rows.length);
}

export function quickSkills(o: {
  room: () => string;
  allowed: () => boolean;
  load: (id: string, refresh: boolean) => Promise<{ skills: string[]; projectSkills?: string[] }>;
  favorites: () => string[];
  search: () => import("../src/shared.ts").PrivateSearch | undefined;
  recent: string[];
  change: (edit: Organize) => Promise<boolean>;
  choose: (name: string, close: () => void) => string | undefined;
  tools: () => void;
  shortcuts: () => void;
  prepare: () => void;
}) {
  const dialog = $<HTMLDialogElement>("quickSkills"),
    filter = $<HTMLInputElement>("quickFilter"),
    list = $("quickList"),
    note = $("quickNotice"),
    sort = $<HTMLButtonElement>("quickSort"),
    closeBtn = $("quickClose");
  let turn = 0,
    owner = "",
    projectSkills: string[] = [],
    names: string[] = [],
    editing = false,
    saving = false,
    loaded = false;
  let revision = "",
    composing = false,
    commitUntil = 0;
  function notice(value = "") {
    note.textContent = value;
    note.hidden = !value;
  }
  function clear() {
    turn++;
    projectSkills = [];
    names = [];
    composing = false;
    commitUntil = 0;
    loaded = editing = false;
    revision = owner = filter.value = "";
    list.replaceChildren();
    list.scrollTop = 0;
    notice();
    sort.hidden = true;
    sort.setAttribute("aria-pressed", "false");
    sort.textContent = msg("排序");
    dialog.classList.remove("sorting");
  }
  function close() {
    dialog.close();
    clear();
  }
  const valid = (t: number) => t === turn && dialog.open && owner === o.room() && o.allowed();
  function update() {
    if (!dialog.open) return;
    if (!valid(turn)) return close();
    if (loaded && !saving && revision !== JSON.stringify(o.favorites())) draw();
  }
  async function change(edit: Organize, name: string, selector: string, t: number) {
    if (!valid(t) || saving) return;
    if (edit.kind === "favorite" && edit.value && o.favorites().length >= 32)
      return notice(msg("已收藏 32 个技能，请先取消一个收藏。"));
    saving = true;
    notice();
    list.setAttribute("aria-busy", "true");
    let ok = false;
    try {
      ok = await o.change(edit);
    } finally {
      list.removeAttribute("aria-busy");
      saving = false;
    }
    if (!valid(t)) return update();
    draw();
    if (!ok) notice(msg("保存失败，请重新打开面板后再试。"));
    if (document.activeElement !== filter) {
      const row = Array.from(list.querySelectorAll<HTMLElement>(".quick-row")).find(
        (r) => r.dataset.name === name,
      );
      const control =
        row?.querySelector<HTMLButtonElement>(selector + ":not(:disabled)") ??
        row?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      if (editing || !filter.value) {
        control?.focus({ preventScroll: true });
        // Adding a favorite moves it to the first row. Reset scroll anchoring
        // too, so its section label doesn't disappear behind the search bar.
        if (ok && edit.kind === "favorite" && edit.value && !filter.value) list.scrollTop = 0;
        else row?.scrollIntoView({ block: "nearest" });
      }
    }
  }
  function control(label: string, icon: string, cls: string) {
    const btn = el("button", cls);
    btn.type = "button";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.append(glyph(icon));
    return btn;
  }
  function draw() {
    const t = turn;
    const favorites = o.favorites();
    revision = JSON.stringify(favorites);
    const existing = favorites.filter((n) => names.includes(n));
    if (existing.length < 2) editing = false;
    const query = filter.value.trim();
    sort.hidden = !!query || existing.length < 2;
    sort.textContent = editing ? msg("完成") : msg("排序");
    sort.setAttribute("aria-pressed", String(editing));
    dialog.classList.toggle("sorting", editing);
    const fragment = document.createDocumentFragment();
    const groups = groupedSkills(names, favorites, o.recent, query, projectSkills, o.search());
    for (const { label, rows } of editing ? groups.slice(0, 1) : groups) {
      if (!rows.length) continue;
      const section = el("section", "");
      section.setAttribute("aria-label", label);
      const head = el("h3", "", label);
      head.append(el("span", "", String(rows.length)));
      section.append(head);
      rows.forEach(({ name, hint }, i) => {
        const row = el("div", "quick-row");
        row.dataset.name = name;
        const title = el("span", "quick-text");
        title.append(el("strong", "", name));
        if (hint) title.append(el("small", "", hint));
        if (editing) {
          row.append(title);
          for (const up of [true, false]) {
            const neighbor = existing[i + (up ? -1 : 1)];
            const cls = up ? "move-up" : "move-down";
            const key = control((up ? msg("上移 ") : msg("下移 ")) + name, up ? "up" : "down", cls);
            key.disabled = !neighbor;
            key.onclick = () => {
              if (neighbor && editing)
                void change(
                  { kind: "moveFavorite", first: up ? neighbor : name, second: up ? name : neighbor },
                  name,
                  "." + cls,
                  t,
                );
            };
            row.append(key);
          }
        } else {
          const item = el("button", "quick-pick");
          item.type = "button";
          item.setAttribute("aria-label", msg("填入技能 ") + name);
          item.append(title);
          item.onclick = () => {
            if (!valid(t) || !names.includes(name)) return;
            const error = o.choose(name, close);
            if (error) notice(error);
          };
          const selected = favorites.includes(name);
          const star = control(
            (selected ? msg("取消收藏 ") : msg("收藏 ")) + name,
            "favorIcon",
            "skill-star",
          );
          star.setAttribute("aria-pressed", String(selected));
          star.onclick = () =>
            void change({ kind: "favorite", skill: name, value: !selected }, name, ".skill-star", t);
          row.append(item, star);
        }
        section.append(row);
      });
      fragment.append(section);
    }
    if (!fragment.childElementCount) {
      const label = el("div", "quick-empty", query ? msg("没有匹配的技能") : msg("Mac 暂未报告可用技能"));
      const reset = el("button", "", query ? msg("清空搜索") : msg("重试"));
      reset.type = "button";
      reset.onclick = () => (query ? search("") : void load());
      label.append(reset);
      fragment.append(label);
    }
    list.replaceChildren(fragment);
  }
  function search(value: string) {
    notice();
    filter.value = value;
    list.scrollTop = 0;
    if (loaded) draw();
  }
  async function load() {
    const t = ++turn;
    const refresh = loaded;
    loaded = false;
    list.replaceChildren();
    sort.hidden = true;
    notice(msg("正在读取技能…"));
    try {
      const result = await o.load(owner, refresh);
      if (!valid(t)) return;
      names = Array.from(new Set(result.skills));
      projectSkills = result.projectSkills ?? [];
      loaded = true;
      notice();
      draw();
    } catch {
      if (!valid(t)) return;
      notice(msg("未能读取技能，请检查与 Mac 的连接。"));
      const retry = el("button", "quick-retry", msg("重试"));
      retry.type = "button";
      retry.onclick = () => void load();
      list.append(retry);
    }
  }
  function open() {
    if (!o.allowed() || dialog.open) return;
    o.prepare();
    clear();
    owner = o.room();
    dialog.showModal();
    closeBtn.focus({ preventScroll: true });
    void load();
  }
  sort.onclick = () => {
    if (saving) return;
    editing = !editing;
    list.scrollTop = 0;
    notice();
    draw();
  };
  filter.addEventListener("compositionstart", () => {
    composing = true;
  });
  filter.addEventListener("compositionend", () => {
    composing = false;
    commitUntil = performance.now() + 55;
    search(filter.value);
  });
  filter.oninput = () => {
    if (!composing) search(filter.value);
  };
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && e.target === filter && performance.now() < commitUntil) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (editing) sort.click();
      else if (filter.value) search("");
      else close();
    } else if (
      !editing &&
      (e.key === "ArrowUp" || e.key === "ArrowDown") &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey
    ) {
      const choices = Array.from(list.querySelectorAll<HTMLButtonElement>(".quick-pick"));
      const index = choices.findIndex((b) => b === e.target);
      if (!choices.length || (index === -1 && e.target !== filter && e.target !== closeBtn)) return;
      e.preventDefault();
      const next =
        e.key === "ArrowDown"
          ? Math.min(index + 1, choices.length - 1)
          : index < 0
            ? choices.length - 1
            : index - 1;
      const target = choices[next] ?? filter;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && e.target === filter) {
      e.preventDefault();
      if (filter.value.trim()) list.querySelector<HTMLButtonElement>(".quick-pick")?.click();
    }
  };
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  };
  dialog.onclose = () => {
    if (!dialog.open) clear();
  };
  closeBtn.onclick = close;
  $("quickAll").onclick = () => {
    if (valid(turn)) {
      close();
      o.tools();
    }
  };
  $("quickShortcuts").onclick = () => {
    if (valid(turn)) {
      close();
      o.shortcuts();
    }
  };
  return { open, close, update };
}
