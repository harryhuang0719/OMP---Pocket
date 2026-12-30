import { msg } from "./locale.ts";
import { $, el, glyph, toast } from "./render.ts";
import { skillEcho, skillRequest } from "../src/commands.ts";
import { maxHeld, type Held, type QueueEdit } from "../src/turns.ts";
import type { Auxiliary } from "./center.ts";
import type { Catalog, Room } from "./ui.ts";

export function turns(o: {
  current: () => Room | undefined;
  catalog: () => Catalog;
  offline: () => boolean;
  prepare: () => void;
  send: (v: Auxiliary) => Promise<unknown>;
}) {
  const panel = $<HTMLDialogElement>("turnSheet"),
    list = $("turnList"),
    note = $("turnNote"),
    edit = $("turnEdit"),
    text = $<HTMLTextAreaElement>("turnText"),
    save = $<HTMLButtonElement>("turnSave"),
    resume = $<HTMLButtonElement>("turnResume"),
    clear = $<HTMLButtonElement>("turnClear"),
    cancel = $("turnBack");
  const state = () => o.current()?.queue;
  let scope = "",
    revision = -1,
    epoch = 0,
    generation = 0,
    busy = false,
    selected: Held | undefined,
    confirm = false,
    ime = false;
  const feedback = {
    queueStale: msg("队列已变化，请核对当前顺序。"),
    uncertain: msg("上次操作未确认，请先核对 Mac 记录。"),
    busy: msg("请等待 Mac 处理当前操作。"),
    stale: msg("连接已变化，请再试一次。"),
    input: msg("该内容不能在此会话执行。"),
    format: msg("请检查消息内容或长度。"),
    repeat: msg("队列里已有相同的任务。"),
    waiting: msg("请先处理正在等待的问题。"),
  };
  function identity() {
    const c = o.catalog(),
      s = o.current();
    return s && s.access === "control" && c.client?.control && !o.offline() && (c.version ?? 0) >= 13
      ? [c.client.id, c.client.epoch, s.id].join("/")
      : "";
  }
  function reset() {
    generation++;
    busy = ime = confirm = false;
    epoch = 0;
    scope = "";
    revision = -1;
    selected = undefined;
    text.value = note.textContent = "";
    list.replaceChildren();
    text.disabled = false;
    edit.hidden = true;
    clear.textContent = msg("清空");
    $("turnSkill").textContent = "";
  }
  function close() {
    panel.close();
    reset();
  }
  function hint() {
    const q = state();
    if (!q?.items.length) return msg("本轮运行时，继续发送文字即可排到下一轮。");
    if (q.paused)
      return {
        manual: msg("队列已暂停。核对后点继续。"),
        failed: msg("上一轮失败，请先核对结果。"),
        stopped: msg("本轮已停止，未发出的任务已保留。"),
        uncertain: msg("送达状态不明。请先核对 Mac 上一轮的结果。"),
      }[q.paused];
    return msg("按顺序逐条执行。编辑时会暂停队列。");
  }
  function displayText(p: Held) {
    return skillEcho(p.text)?.command ?? p.text;
  }
  function makeButton(label: string, icon: string, run: () => void, disabled = false) {
    const b = el("button", "turn-act");
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.disabled = disabled || busy;
    b.append(glyph(icon));
    b.onclick = run;
    return b;
  }
  function changed() {
    const queue = state();
    const ok = !!selected && queue?.items.some((p) => p.id === selected!.id);
    const value = text.value.trim(),
      skill = selected && skillEcho(selected.text);
    const raw = skill ? (skillRequest(skill.skill, value)?.text ?? "") : value;
    save.disabled = !ok || busy || ime || !value || raw.length > 2000 || /^[\/／]/.test(raw);
    if (!ok) note.textContent = msg("这条任务已离开队列，请核对会话。编辑内容可手动复制。");
    else if (raw.length > 2000) note.textContent = msg("任务过长，请缩短到 2,000 字符以内。");
    else if (/^[\/／]/.test(raw)) note.textContent = msg("队列仅接受普通消息。");
    else note.textContent = msg("保存后仍暂停。点「继续」才会执行。");
  }
  function draw() {
    const q = state(),
      items = q?.items ?? [];
    revision = q?.revision ?? 0;
    $("turnCount").textContent = items.length + " / " + maxHeld;
    cancel.hidden = edit.hidden = save.hidden = !selected;
    list.hidden = !!selected;
    clear.hidden = resume.hidden = !!selected || !items.length;
    clear.disabled = resume.disabled = busy;
    resume.textContent = q?.paused ? msg("继续") : msg("暂停");
    clear.textContent = confirm ? msg("确认清空") : msg("清空");
    $("turnTitle").textContent = selected ? msg("编辑任务") : msg("待发队列");
    if (selected) {
      changed();
      return;
    }
    note.textContent = confirm ? msg("清空全部待发任务？正在执行的任务不受影响。") : hint();
    const top = list.scrollTop;
    list.replaceChildren();
    if (!items.length) list.append(el("p", "emptyNote", msg("没有待发任务")));
    items.forEach((p, i) => {
      const r = el("div", "turn-row");
      r.dataset.tx = p.id;
      const label = el("button", "turn-label");
      label.type = "button";
      label.disabled = busy;
      label.setAttribute("aria-label", msg("编辑第 ") + (i + 1) + msg(" 条"));
      label.append(el("span", "", String(i + 1)), el("strong", "", displayText(p)));
      label.onclick = () => void changeEditor(p);
      r.append(
        label,
        makeButton(
          msg("上移第 ") + (i + 1) + msg(" 条"),
          "up",
          () => void mutate({ kind: "up", id: p.id }),
          !i,
        ),
        makeButton(
          msg("下移第 ") + (i + 1) + msg(" 条"),
          "down",
          () => void mutate({ kind: "down", id: p.id }),
          i === items.length - 1,
        ),
        makeButton(
          msg("撤回第 ") + (i + 1) + msg(" 条"),
          "x",
          () => void mutate({ kind: "remove", id: p.id }),
        ),
      );
      list.append(r);
    });
    list.scrollTop = top;
  }
  function sync() {
    const q = state();
    $("turnInfo").hidden = !identity();
    if (!panel.open) return;
    if (scope !== identity()) {
      close();
      return;
    }
    if (!busy && (q?.revision ?? 0) !== revision) {
      confirm = false;
      draw();
    }
  }
  async function mutate(action: QueueEdit) {
    const r = o.current(),
      before = revision,
      gen = generation;
    if (!r || !panel.open || busy || !scope || scope !== identity()) return false;
    if (before !== state()?.revision) {
      draw();
      note.textContent = feedback.queueStale;
      return false;
    }
    busy = true;
    confirm = false;
    draw();
    text.disabled = true;
    note.textContent = msg("正在更新…");
    let error = "",
      ok = false;
    try {
      const res = (await o.send({
        op: "queueChange",
        room: r.id,
        epoch,
        revision: before,
        edit: action,
      })) as { revision: number };
      // HTTP and the active sync can arrive in either order. Never edit the
      // next item at a given position using a response from an older list.
      for (
        let i = 0;
        i < 40 && gen === generation && scope === identity() && state()?.revision === before;
        i++
      )
        await new Promise((resolve) => window.setTimeout(resolve, 50));
      if (gen !== generation || scope !== identity()) return false;
      ok = res.revision > before && state()?.revision !== before;
      if (!ok) error = msg("更新尚未确认，请先核对队列。");
    } catch (e) {
      const reason = e instanceof Error ? e.message : "";
      error = Object.hasOwn(feedback, reason)
        ? feedback[reason as keyof typeof feedback]
        : msg("未确认更新。请核对队列，操作不会自动重试。");
    } finally {
      if (gen === generation && scope === identity()) {
        busy = text.disabled = false;
        if (ok && action.kind === "replace") {
          selected = undefined;
          text.value = "";
        }
        draw();
        if (error) note.textContent = error;
        if (ok && "id" in action && ["up", "down"].includes(action.kind)) {
          const row = Array.from(list.children).find((n) => (n as HTMLElement).dataset.tx === action.id);
          row?.scrollIntoView({ block: "nearest" });
        }
      }
    }
    return ok;
  }
  async function changeEditor(p: Held) {
    const gen = generation;
    if (!state()?.paused && !(await mutate({ kind: "pause" }))) return;
    if (gen !== generation || !panel.open || !state()?.items.some((x) => x.id === p.id) || !state()?.paused)
      return;
    selected = p;
    const skill = skillEcho(p.text);
    $("turnSkill").textContent = skill ? "/skill " + skill.skill : "";
    $("turnSkill").hidden = !skill;
    text.value = skill?.task ?? p.text;
    draw();
    text.focus({ preventScroll: true });
    text.setSelectionRange(text.value.length, text.value.length);
  }
  function open() {
    if (!identity() || panel.open) return toast(msg("请先打开一条可写会话。"));
    o.prepare();
    reset();
    scope = identity();
    epoch = o.catalog().client!.epoch;
    panel.showModal();
    draw();
  }
  function back() {
    if (busy) return;
    selected = undefined;
    text.value = "";
    confirm = false;
    draw();
  }
  async function saveEdit() {
    if (!selected || busy || ime || save.disabled) return;
    const { id } = selected,
      waits = () => !!state()?.paused && selected?.id === id && state()!.items.some((p) => p.id === id);
    // Another device may have let the queue go on. What is saved here still waits for "resume".
    if (!state()?.paused && !(await mutate({ kind: "pause" }))) return;
    if (!waits()) return;
    const skill = skillEcho(selected.text),
      value = text.value.trim();
    void mutate({
      kind: "replace",
      id: selected.id,
      text: skill ? skillRequest(skill.skill, value)!.text : value,
    });
  }
  $("turnInfo").onclick = () => {
    $<HTMLDialogElement>("info").close();
    open();
  };
  clear.onclick = () => {
    if (confirm) void mutate({ kind: "clear" });
    else {
      confirm = true;
      draw();
    }
  };
  resume.onclick = () => void mutate({ kind: state()?.paused ? "resume" : "pause" });
  save.onclick = saveEdit;
  cancel.onclick = back;
  $("turnClose").onclick = close;
  panel.onclose = () => {
    if (!panel.open) reset();
  };
  panel.oncancel = (e) => {
    if (selected) {
      e.preventDefault();
      back();
    }
  };
  text.oninput = changed;
  text.addEventListener("compositionstart", () => {
    ime = true;
    changed();
  });
  text.addEventListener("compositionend", () => {
    ime = false;
    changed();
  });
  panel.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      saveEdit();
    }
  };
  function peek(r: Room) {
    const q = r.queue!;
    const b = el("button", "turn-peek");
    b.type = "button";
    b.id = "turnOpen";
    b.onclick = open;
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-controls", "turnSheet");
    b.append(
      glyph("list"),
      el("strong", "", (q.paused ? msg("已暂停") : msg("排队中")) + " · " + q.items.length),
      el("span", "", displayText(q.items[0])),
      glyph("right"),
    );
    return b;
  }
  return { open, sync, peek, close };
}
