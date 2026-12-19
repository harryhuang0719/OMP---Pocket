import { msg, uiLabel } from "./locale.ts";
import { $, el, glyph } from "./render.ts";

const rows = [
  ["create", "新建会话", "plus"],
  ["findBtn", "查找", "search"],
  ["refToggle", "分栏预览", "split"],
  ["dockCommand", "命令", "shellIcon"],
  ["dockSkills", "常用技能", "favorIcon"],
  ["dockMac", "Mac 会话", "pc"],
  ["dockTasks", "任务中心", "notifyIcon"],
  ["dockCopy", "复制回复", "copy"],
  ["dockBooks", "消息收藏", "bookmarkIcon"],
];
const defaults = rows.map((x) => x[0]),
  key = "pocket-right-tools-v1";
type Item = { id: string; show: boolean };
const fresh = () => defaults.map((id) => ({ id, show: true }));
export function railOrder(value: unknown): Item[] | undefined {
  if (
    !Array.isArray(value) ||
    (value.length !== defaults.length &&
      !(value.length === defaults.length - 1 && value.every((x) => x?.id !== "dockBooks"))) ||
    value.some((x) => !x || !defaults.includes(x.id) || typeof x.show !== "boolean") ||
    new Set(value.map((x) => x.id)).size !== value.length
  )
    return;
  return value.map(({ id, show }) => ({ id, show }));
}
export function rightTools(measure: () => void) {
  const sheet = $<HTMLDialogElement>("railDialog"),
    nav = $("toolsNav"),
    list = $("railOrder"),
    note = $("railNote");
  let pref: Item[] | undefined,
    slots = 0,
    draft: Item[] = [];
  try {
    pref = railOrder(JSON.parse(localStorage.getItem(key) ?? "null"));
    if (pref && pref.length < defaults.length) pref.push({ id: "dockBooks", show: true });
  } catch {}
  function paint() {
    nav.classList.toggle("personal", !!pref);
    (pref ?? fresh()).forEach(({ id, show }, i) => {
      $(id).classList.toggle("rail-muted", !show);
      $(id).style.setProperty("--rail-order", String(i));
    });
    limit(slots);
  }
  // The "More" entry always stays reachable, including the smallest cover display.
  function limit(count: number) {
    slots = count;
    const priorities: Record<string, number> = {
      openInfo: 1,
      dockCommand: 2,
      findBtn: 3,
      create: 4,
      dockTasks: 5,
      dockMac: 9,
      dockCopy: 9,
      refToggle: 6,
      dockSkills: 8,
      dockBooks: 7,
    };
    const visible = pref?.filter((x) => x.show && !$(x.id).hidden).map((x) => x.id);
    // In landscape the status cluster and the lower system gesture handle
    // leave room for six actions and More. The task center has its own entry.
    const ribbon = (visible ?? defaults).filter((id) => id !== "dockTasks" && !$(id).hidden);
    const overflow = new Set(ribbon.slice(6));
    for (const b of Array.from(nav.children)) {
      const i = visible && b.id !== "openInfo" ? visible.indexOf(b.id) + 2 : (priorities[b.id] ?? 9);
      b.classList.toggle("cover-overflow", count > 0 && i > count);
      b.classList.toggle("ribbon-overflow", overflow.has(b.id));
    }
  }
  paint();
  new MutationObserver(() => {
    limit(slots);
  }).observe(nav, { attributes: true, attributeFilter: ["hidden"], subtree: true });
  function draw() {
    list.replaceChildren();
    // The host shows either the Mac picker or the copy shortcut. Never
    // advertise a switch for a control the device cannot see in this mode.
    const visible = draft
      .map((_, i) => i)
      .filter((i) => !["dockCopy", "dockMac", "dockBooks"].includes(draft[i].id) || !$(draft[i].id).hidden);
    visible.forEach((i, position) => {
      const { id, show } = draft[i];
      const [, title, icon] = rows.find((r) => r[0] === id)!;
      const row = el("div", "rail-edit"),
        on = el("button", "rail-show");
      const name = uiLabel(title);
      on.type = "button";
      on.setAttribute("role", "switch");
      on.setAttribute("aria-checked", String(show));
      on.setAttribute("aria-label", name);
      on.append(glyph(icon), el("span", "", name), glyph("tick"));
      on.onclick = () => {
        draft[i].show = !draft[i].show;
        on.setAttribute("aria-checked", String(draft[i].show));
      };
      row.dataset.tool = id;
      row.append(on);
      for (const n of [-1, 1]) {
        const arrow = el("button", "rail-move");
        const j = position + n;
        arrow.type = "button";
        arrow.disabled = j < 0 || j >= visible.length;
        arrow.append(glyph(n < 0 ? "up" : "down"));
        arrow.setAttribute("aria-label", (n < 0 ? msg("上移") : msg("下移")) + name);
        arrow.onclick = () => {
          if (arrow.disabled) return;
          const other = visible[j];
          [draft[i], draft[other]] = [draft[other], draft[i]];
          draw();
          const target = list.children[j].children[n < 0 ? 1 : 2] as HTMLButtonElement;
          (target.disabled ? list.children[j].querySelector("button")! : target).focus({
            preventScroll: true,
          });
          list.children[j].scrollIntoView({ block: "nearest" });
          note.textContent = name + " · " + msg("已移到第 ") + (j + 1) + msg(" 位");
        };
        row.append(arrow);
      }
      list.append(row);
    });
  }
  $("railSettings").onclick = () => {
    $<HTMLDialogElement>("info").close();
    draft = pref?.map((x) => ({ ...x })) ?? fresh();
    draw();
    note.textContent = msg("点名称切换显示，用箭头排序。仅在此设备生效。");
    sheet.showModal();
    list.scrollTop = 0;
  };
  $("railReset").onclick = () => {
    draft = fresh();
    draw();
    list.scrollTop = 0;
    note.textContent = msg("点完成恢复默认布局。");
  };
  $("railCancel").onclick = () => sheet.close();
  $("railSave").onclick = () => {
    pref = draft.every((x, i) => x.id === defaults[i] && x.show) ? undefined : draft;
    try {
      if (pref) localStorage.setItem(key, JSON.stringify(pref));
      else localStorage.removeItem(key);
    } catch {}
    paint();
    sheet.close();
    measure();
  };
  sheet.onkeydown = (e) => e.stopPropagation();
  return { limit };
}
