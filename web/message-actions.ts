import { msg } from "./locale.ts";
import { $, copy, hhmm, type Row } from "./render.ts";
import { quote } from "./quote.ts";
import { skillDraft, skillEcho } from "../src/commands.ts";
export function messageActions(o: {
  search: () => import("../src/shared.ts").PrivateSearch | undefined;
  current: () => string;
  allowed: () => boolean;
  visible: () => Row[];
  prepare: () => void;
  fill: (v: string) => void;
  select: (id: string) => void;
  read: (row: Row) => void;
  canSave: () => boolean;
  bookmark: (row: Row) => void;
  has: (id: string) => boolean;
}) {
  const dialog = $<HTMLDialogElement>("messageDialog"),
    body = $("messageBody"),
    note = $("messageNote"),
    input = $<HTMLTextAreaElement>("input");
  const reuse = $<HTMLButtonElement>("messageReuse"),
    cite = $<HTMLButtonElement>("messageCite");
  let entry: Row | undefined,
    owner = "",
    plain = "";
  function clear() {
    entry = undefined;
    owner = plain = note.textContent = body.textContent = "";
  }
  function close() {
    dialog.close();
    clear();
  }
  function valid() {
    return (
      !!entry &&
      owner === o.current() &&
      o.visible().some((r) => r.id === entry?.id && r.text === entry?.text)
    );
  }
  function sync() {
    if (!dialog.open) return;
    if (!valid() || !o.allowed()) {
      close();
      return;
    }
  }
  function open(row: Row) {
    if (!o.allowed() || dialog.open) return;
    o.prepare();
    entry = row;
    owner = o.current();
    const assistant = row.role === "assistant";
    $("messageRead").hidden = !assistant;
    $("messageBookmark").hidden = !o.canSave();
    $("bookmarkLabel").textContent = o.has(row.id) ? msg("编辑收藏") : msg("收藏消息");
    plain = assistant ? row.text : (skillEcho(row.text)?.command ?? row.text);
    $("messageHeading").textContent =
      (assistant ? msg("OMP 回复") : row.role === "mac" ? msg("Mac 输入") : msg("我的消息")) +
      " · " +
      hhmm(row.at);
    $("reuseLabel").textContent = assistant ? msg("重新生成回复") : msg("重新编辑");
    body.textContent = plain.length > 460 ? plain.slice(0, 460) + "…" : plain;
    note.textContent = assistant
      ? msg("会先把重答要求放进草稿，发送后生成一条新回复。")
      : msg("编辑后手动发送为新消息，保留原记录。附件需重新选择。");
    dialog.showModal();
  }
  function use(edit: boolean) {
    if (!valid() || !entry || !o.allowed()) return close();
    const draft = input.value;
    if (edit && draft.trim()) {
      note.textContent = msg("原草稿已保留。请先处理草稿，或选择引用。");
      return;
    }
    if (!edit && /^\s*[/／!$^]/u.test(draft) && !skillDraft(draft, o.search())) {
      note.textContent = msg("请先处理输入框中的命令。");
      return;
    }
    const from =
      entry.role === "assistant" ? msg("OMP 回复") : entry.role === "mac" ? msg("Mac 输入") : msg("我的消息");
    let value = (draft ? draft + "\n" : "") + quote(from, { where: hhmm(entry.at), excerpt: plain }) + "\n";
    if (edit) {
      if (entry.role !== "assistant") value = plain;
      else {
        const rows = o.visible(),
          i = rows.findIndex((r) => r.id === entry!.id);
        const prior = rows.slice(0, i).findLast((r) => r.role === "phone" || r.role === "mac");
        const prompt = prior ? (skillEcho(prior.text)?.command ?? prior.text) : plain;
        value =
          msg("请参考已有结果，重新回答这条问题。不要重复执行写入或外发操作。\n") +
          quote(prior ? msg("原问题") : msg("原回复"), { where: hhmm((prior ?? entry).at), excerpt: prompt });
      }
    }
    if (value.length > input.maxLength) {
      note.textContent = msg("内容超出输入长度，请复制需要的部分。");
      return;
    }
    close();
    o.fill(value);
  }
  $("messageRead").onclick = () => {
    if (entry?.role !== "assistant" || !valid() || !o.allowed()) return close();
    const target = entry;
    close();
    o.read(target);
  };
  $("messageBookmark").onclick = () => {
    if (!entry || !valid() || !o.allowed() || !o.canSave()) return close();
    const target = entry;
    close();
    o.bookmark(target);
  };
  $("messageSelect").onclick = () => {
    if (!entry || !valid() || !o.allowed()) return close();
    const id = entry.id;
    close();
    o.select(id);
  };
  $("messageCopy").onclick = () => {
    if (valid()) {
      const v = plain;
      close();
      void copy(v);
    }
  };
  reuse.onclick = () => use(true);
  cite.onclick = () => use(false);
  $("messageClose").onclick = close;
  dialog.onclose = () => {
    if (!dialog.open) clear();
  };
  dialog.onkeydown = (e) => e.stopPropagation();
  return { open, sync, close };
}
