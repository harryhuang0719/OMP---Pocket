import { msg } from "./locale.ts";
import { $, el, glyph, toast } from "./render.ts";
import type { LibraryView, Organize, Shortcut } from "../src/shared.ts";
import { parseLine } from "../src/commands.ts";

export function shortcuts(o: {
  view: () => LibraryView;
  allowed: () => boolean;
  list: () => Promise<string[]>;
  change: (c: Organize) => Promise<boolean>;
  select: (s: string) => void;
}) {
  const dialog = $<HTMLDialogElement>("shortcuts"),
    name = $<HTMLInputElement>("shortName"),
    list = $<HTMLSelectElement>("shortSkill"),
    body = $<HTMLInputElement>("shortInstruction"),
    text = $("shortNotice"),
    save = $<HTMLButtonElement>("shortSave");
  let editing = "",
    turn = 0;
  function reset() {
    turn++;
    editing = "";
    name.value = body.value = text.textContent = "";
    name.readOnly = false;
    save.textContent = msg("添加");
    list.selectedIndex = 0;
  }
  function render() {
    const box = $("shortList");
    box.replaceChildren();
    for (const item of o.view().shortcuts) {
      const row = el("div", "shortcut-row"),
        choice = el("button", ""),
        edit = el("button", ""),
        drop = el("button", "");
      choice.type = edit.type = drop.type = "button";
      choice.append(
        el("strong", "", "/" + item.alias),
        el("small", "", item.skill + (item.instruction ? " · " + item.instruction : "")),
      );
      choice.setAttribute("aria-label", msg("填入 /") + item.alias);
      choice.onclick = () => {
        if (!o.allowed()) return;
        const input = $<HTMLTextAreaElement>("input"),
          draft = input.value;
        const command = "/" + item.alias + " " + draft;
        if (/^\s*[/／!$^]/.test(draft) || command.length > input.maxLength) {
          text.textContent = msg("请先处理输入框里的命令或过长草稿。");
          return;
        }
        dialog.close();
        o.select(command);
      };
      edit.setAttribute("aria-label", msg("编辑 /") + item.alias);
      edit.append(glyph("sliders"));
      edit.onclick = () => {
        editing = item.alias;
        name.value = item.alias;
        name.readOnly = true;
        list.value = item.skill;
        body.value = item.instruction;
        save.textContent = msg("更新");
        text.textContent = "";
        body.focus();
      };
      drop.setAttribute("aria-label", msg("移除 /") + item.alias);
      drop.append(glyph("x"));
      drop.onclick = async () => {
        if (!drop.dataset.confirm) {
          drop.dataset.confirm = "yes";
          drop.textContent = msg("移除");
          setTimeout(() => {
            delete drop.dataset.confirm;
            drop.replaceChildren(glyph("x"));
          }, 3500);
          return;
        }
        if (await o.change({ kind: "shortcut", alias: item.alias, skill: "", instruction: "" })) {
          reset();
          render();
        }
      };
      row.append(choice, edit, drop);
      box.append(row);
    }
  }
  async function open() {
    if (!o.allowed()) return toast(msg("请先进入可控制的 Mac 原生会话。"));
    reset();
    list.replaceChildren();
    save.disabled = true;
    const v = turn;
    $("shortList").replaceChildren();
    dialog.showModal();
    text.textContent = msg("读取技能…");
    try {
      const names = await o.list();
      if (v !== turn || !dialog.open || !o.allowed()) return;
      const fav = o.view().favorites;
      for (const n of [...names].sort((a, b) => Number(fav.includes(b)) - Number(fav.includes(a))))
        list.append(new Option(n, n));
      text.textContent = names.length ? "" : msg("未发现可用技能。");
      save.disabled = !names.length;
      render();
    } catch {
      if (v === turn) text.textContent = msg("无法读取技能。请确认连接后再试。");
    }
  }
  $("shortForm").onsubmit = async (e) => {
    e.preventDefault();
    if (!o.allowed() || save.disabled) return;
    const alias = name.value
      .replace(/^[/／]/, "")
      .toLowerCase()
      .trim();
    if (
      !/^[a-z][a-z0-9-]{0,23}$/.test(alias) ||
      (parseLine("/" + alias)?.spec &&
        !((editing === "review" || editing === "accept" || editing === "outline") && alias === editing)) ||
      !list.value
    ) {
      text.textContent = msg("请选择技能，命令名以字母开头，不能覆盖内置命令。");
      return;
    }
    if (!editing && o.view().shortcuts.some((s) => s.alias === alias)) {
      text.textContent = msg("名称已存在，请点下方编辑。");
      return;
    }
    save.disabled = true;
    const ok = await o.change({ kind: "shortcut", alias, skill: list.value, instruction: body.value.trim() });
    save.disabled = false;
    if (!ok) {
      text.textContent = msg("未能保存，请重试。");
      return;
    }
    reset();
    render();
    text.textContent = msg("已保存 /") + alias;
  };
  $("shortClose").onclick = () => dialog.close();
  dialog.onclose = () => {
    reset();
    list.replaceChildren();
    $("shortList").replaceChildren();
  };
  return { open, close: () => dialog.close() };
}
export function expandShortcut(item: Shortcut, task: string) {
  return (
    "/skill " +
    item.skill +
    " " +
    [item.instruction, task.trim()].filter(Boolean).join("\n") +
    (!task.trim() && item.instruction ? " " : "")
  );
}
