import { msg, isEnglish } from "./locale.ts";
import { stateWord } from "./brief.ts";
import type { Question } from "../src/questions.ts";
import { $, el, glyph } from "./render.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";

type Ticket = { room: string; epoch: number; key: string };
type Draft = { key: string; text: string; choice?: number; scroll: number };
type Selection = Extract<Question, { kind: "select" }>;

function nextAction(q: Selection) {
  if (!q.multiple) return -1;
  return q.choices.findIndex(
    ({ label }, i) => i >= q.markable && (label === "Next →" || /^(?:✓ |✔ )?Done selecting$/.test(label)),
  );
}

export function questions(o: {
  current: () => Room | undefined;
  rooms: () => Room[];
  catalog: () => Catalog;
  offline: () => boolean;
  prepare: () => void;
  send: (m: Auxiliary, signal?: AbortSignal) => Promise<unknown>;
}) {
  const button = $<HTMLButtonElement>("questionOpen"),
    dialog = $<HTMLDialogElement>("questionDialog"),
    title = $("questionTitle"),
    why = $("questionWhy"),
    list = $("questionChoices"),
    field = $<HTMLTextAreaElement>("questionText"),
    note = $("questionNote"),
    submit = $<HTMLButtonElement>("questionSend"),
    closer = $("questionClose"),
    scroller = $("questionScroll"),
    type = $("questionType");
  let generation = 0,
    key = "",
    scope = "",
    nextFrame = 0,
    settle = 0;
  let live: Question | undefined, choice: number | undefined;
  let phase: "idle" | "reading" | "ready" | "sending" | "awaiting" | "error" = "idle";
  let reading: AbortController | undefined,
    composing = false,
    editorIME = false;
  // Manual dismissal is scoped to a particular question on this controller.
  // No question, answer, or selected text is stored on disk.
  const deferred = new Map<string, string>();
  const drafts = new Map<string, Draft>();
  function scopeFor(r: Room | undefined) {
    const u = o.catalog().client;
    if (
      !r ||
      !u?.control ||
      r.access !== "control" ||
      r.info?.kind !== "share" ||
      r.stopping ||
      r.lab ||
      o.offline() ||
      (o.catalog().version ?? 0) < 11
    )
      return "";
    return [u.id, u.epoch, r.id].join("/");
  }
  function hasDraft(r: Room) {
    const data = drafts.get(scopeFor(r));
    return (
      !!data &&
      data.key === r.question?.id &&
      !r.question.sent &&
      (!!data.text.trim() || data.choice !== undefined)
    );
  }
  function prune() {
    const valid = new Map(
      o
        .rooms()
        .filter((r) => r.question && !r.question.sent)
        .map((r) => [scopeFor(r), r.question!.id]),
    );
    for (const [k, id] of deferred) if (!k || valid.get(k) !== id) deferred.delete(k);
    for (const [k, data] of drafts) if (!k || valid.get(k) !== data.key) drafts.delete(k);
  }

  function owner() {
    return scopeFor(o.current());
  }
  function ticket(): Ticket | undefined {
    const r = o.current();
    if (!r?.question || !scope || owner() !== scope) return;
    return { room: r.id, epoch: o.catalog().client!.epoch, key: r.question.id };
  }
  const current = (v: number) => v === generation && dialog.open && !!key && key === ticket()?.key;
  function waiting(busy: boolean) {
    dialog.setAttribute("aria-busy", String(busy));
    field.readOnly = busy;
    submit.disabled =
      busy || !live || (live.kind === "editor" ? !field.value.trim() || editorIME : choice === undefined);
    for (const b of list.querySelectorAll("button")) b.disabled = busy;
  }
  function erase() {
    generation++;
    dialog.style.removeProperty("--question-hold");
    reading?.abort();
    reading = undefined;
    clearTimeout(settle);
    settle = 0;
    editorIME = false;
    live = choice = undefined;
    phase = "idle";
    key = "";
    title.textContent = why.textContent = type.textContent = note.textContent = field.value = "";
    why.hidden = true;
    list.replaceChildren();
    field.hidden = true;
    field.readOnly = false;
    submit.textContent = msg("提交回答");
    submit.disabled = true;
    dialog.removeAttribute("aria-busy");
  }
  function dismiss() {
    if (dialog.open) dialog.close();
    erase();
  }
  function close() {
    deferred.clear();
    drafts.clear();
    scope = "";
    cancelAnimationFrame(nextFrame);
    nextFrame = 0;
    dismiss();
  }
  function later() {
    const t = ticket();
    if (t && t.key === key && !o.current()?.question?.sent) {
      deferred.set(scope, key);
      while (deferred.size > 16) deferred.delete(deferred.keys().next().value!);
      if (phase === "ready")
        drafts.set(scope, {
          key,
          text: field.value,
          choice: live?.kind === "select" && live.multiple ? undefined : choice,
          scroll: scroller.scrollTop,
        });
    }
    dismiss();
    sync();
  }
  function canPresent() {
    return (
      !document.hidden &&
      !$("shell").hidden &&
      !composing &&
      !$("drawer").classList.contains("open") &&
      $("station").hidden &&
      !document.querySelector("dialog[open],input:focus,textarea:focus:not(#input)")
    );
  }
  // During a fold, Safari may keep the caret in the DOM but clip the
  // editor behind the fixed footer until the next keystroke. Only move
  // this sheet's scroller, and only while the editor has focus.
  const answerSize = new ResizeObserver(() => {
    if (!dialog.open || field.hidden || field !== document.activeElement) return;
    const view = scroller.getBoundingClientRect(),
      box = field.getBoundingClientRect();
    if (!view.height || !box.height) return;
    if (box.bottom > view.bottom + 1) scroller.scrollTop += box.bottom - view.bottom;
    else if (box.top < view.top - 1) scroller.scrollTop += box.top - view.top;
  });
  for (const node of [scroller, title, field]) answerSize.observe(node);
  function schedule() {
    if (nextFrame || dialog.open || document.hidden || !o.current()?.question) return;
    nextFrame = requestAnimationFrame(() => {
      nextFrame = 0;
      const t = ticket();
      if (t && !o.current()?.question?.sent && deferred.get(scope) !== t.key && canPresent()) void show();
    });
  }
  // OMP may emit ui-request-end and the next ui-request in separate polls.
  // Keep the sheet mounted across that seam. A later prompt always opens
  // independently, even when the next step takes longer than this grace period.
  function bridgeGap() {
    if (settle) return;
    phase = "awaiting";
    waiting(true);
    note.textContent = msg("已提交，等待 Mac 更新…");
    settle = window.setTimeout(() => {
      settle = 0;
      if (dialog.open && phase === "awaiting") {
        if (o.current()?.question?.id === key && !o.current()?.question?.sent) deferred.set(scope, key);
        dismiss();
        schedule();
      }
    }, 900);
  }
  function sync() {
    prune();
    const next = owner();
    if (scope !== next) {
      if (dialog.open || key) dismiss();
      scope = next;
      if (!o.catalog().client?.control) deferred.clear();
    }
    const t = ticket(),
      r = o.current(),
      sent = !!r?.question?.sent;
    button.hidden = !t;
    button.disabled = sent;
    $("questionStatus").textContent = sent ? msg("已提交，等待 Mac 确认") : stateWord("question");
    $("questionGo").textContent = sent ? "" : r && hasDraft(r) ? msg("续答") : msg("回答");

    if (!t || sent) {
      if (dialog.open) {
        // An approval or an unsupported editor is handled only by the host.
        if (scope && r?.working && (sent || !r.waiting) && (phase === "sending" || phase === "awaiting"))
          bridgeGap();
        else dismiss();
      }
      return !!t;
    }
    if (deferred.get(scope) !== t.key) deferred.delete(scope);
    if (dialog.open && key !== t.key) {
      if (document.hidden) {
        dismiss();
        return true;
      }
      const keepPosition = live?.kind === "select" && live.multiple ? scroller.scrollTop : 0;
      void load(t, keepPosition);
    } else if (!dialog.open) schedule();
    return true;
  }

  function draw(q: Question, draft?: Draft) {
    live = q;
    title.textContent = q.title;
    why.textContent = q.why ?? "";
    why.hidden = !q.why;
    phase = "ready";
    field.hidden = q.kind !== "editor";
    if (q.kind === "editor") {
      type.textContent = msg("文字");
      note.textContent = document.querySelector(".path-question:not([hidden])")
        ? isEnglish()
          ? "Draft stays here. Never enter secrets."
          : "本页暂存回答，请勿填写密码或密钥。"
        : msg("仅用于当前问题，请勿填写密码或密钥。");
      field.value = draft?.text ?? "";
      submit.textContent = msg("提交回答");
    } else {
      const advance = nextAction(q);
      choice = advance >= 0 ? advance : undefined;
      type.textContent = q.multiple
        ? msg("多选 · 已选 ") + q.checked.length + (isEnglish() ? "" : msg(" 项"))
        : msg("单选");
      note.textContent = q.multiple
        ? msg("点选项即可更新，勾选以 Mac 回执为准。")
        : document.querySelector(".path-question:not([hidden])")
          ? isEnglish()
            ? "Switching keeps this choice. Submit to send it."
            : "切换会保留选择，提交后才发送。"
          : msg("选好后确认，或点「稍后」继续工作。");
      submit.textContent = advance >= 0 ? msg("下一步") : msg("提交选择");
      for (const [i, { label, detail }] of q.choices.entries()) {
        if (i === advance) continue;
        const toggle = q.multiple && i < q.markable;
        const checked = q.checked.includes(i);
        const b = el("button", "question-option"),
          name = el("span", "");
        b.type = "button";
        b.setAttribute("aria-pressed", "false");
        const display =
          label === "Other (type your own)"
            ? msg("其他 · 自己填写")
            : i >= q.markable && label === "Chat about this"
              ? msg("讨论一下")
              : label;
        name.append(el("strong", "", display));
        // A hint only. Nothing is chosen until the owner taps.
        if (q.pick === i && !/推荐|recommended/i.test(label)) name.append(el("em", "", msg("推荐")));
        if (detail) name.append(el("small", "", detail));
        const number = el("span", "question-number");
        if (toggle) {
          number.classList.add("check");
          b.setAttribute(
            "aria-label",
            display +
              (checked ? msg("，已选中") : msg("，未选中")) +
              (detail ? (isEnglish() ? ", " : "，") + detail : ""),
          );
          b.setAttribute("aria-pressed", String(checked));
          b.classList.add("toggle");
          if (checked) number.append(glyph("tick"));
        } else if (q.multiple) number.append(glyph("right"));
        else number.textContent = String(i + 1);
        b.append(number, name, glyph("tick"));
        const pick = () => {
          if (phase !== "ready" || q !== live) return;
          if (toggle) {
            b.classList.add("changing");
            void respond(i);
            return;
          }
          for (const n of list.querySelectorAll("button:not(.toggle)"))
            n.setAttribute("aria-pressed", String(n === b));
          choice = i;
          submit.textContent = msg("提交选择");
          waiting(false);
        };
        b.onclick = pick;
        list.append(b);
        if (!toggle && draft?.choice === i) pick();
      }
    }
    waiting(false);
  }
  async function load(t: Ticket, scroll = 0) {
    const keepEditor = field === document.activeElement;
    const hold = key ? dialog.getBoundingClientRect().height : 0;
    erase();
    if (hold) dialog.style.setProperty("--question-hold", Math.ceil(hold) + "px");
    key = t.key;
    const run = generation;
    const draft = drafts.get(scope)?.key === key ? drafts.get(scope) : undefined;
    phase = "reading";
    waiting(true);
    note.textContent = msg("正在读取问题…");
    const request = (reading = new AbortController());
    try {
      const q = (await o.send({ op: "question", ...t }, request.signal)) as Question;
      if (!current(run) || phase !== "reading") return;
      if (q.id !== t.key) throw Error("resolved");
      dialog.style.removeProperty("--question-hold");
      draw(q, draft);
      scroller.scrollTop = draft?.scroll ?? (q.kind === "select" && q.multiple ? scroll : 0);
      if (q.kind === "editor" && keepEditor) field.focus({ preventScroll: true });
    } catch {
      if (!current(run) || request.signal.aborted) return;
      dialog.style.removeProperty("--question-hold");
      phase = "error";
      waiting(false);
      if (draft) drafts.set(scope, draft);
      note.textContent = msg("未能读取问题。可稍后再打开，或在 Mac 核对。");
    }
  }
  async function show() {
    const t = ticket();
    if (!t || o.current()?.question?.sent || dialog.open || document.hidden) return;
    deferred.delete(scope);
    o.prepare();
    if (!ticket() || ticket()?.key !== t.key || document.querySelector("dialog[open]")) return;
    dialog.showModal();
    await load(t);
  }
  async function respond(index?: number) {
    const t = ticket(),
      run = generation;
    if (!t || !current(run) || !live || editorIME || phase !== "ready" || o.current()?.question?.sent) return;
    const value = live.kind === "editor" ? field.value : (index ?? choice);
    if (value === undefined || (typeof value === "string" && !value.trim())) return;
    phase = "sending";
    waiting(true);
    note.textContent = index !== undefined ? msg("正在更新选项…") : msg("正在提交…");
    try {
      await o.send({ op: "answer", ...t, choice: value });
      if (current(run)) bridgeGap();
    } catch (e) {
      if (!current(run)) return;
      if (e instanceof Error && e.message === "answer") {
        phase = "ready";
        waiting(false);
        note.textContent = msg("请检查回答，去掉敏感信息、文件路径或特殊字符后再试。");
        return;
      }
      // A lost acknowledgement must never re-send an answer.
      phase = "error";
      dialog.removeAttribute("aria-busy");
      note.textContent = msg("提交状态未确认。请先收起，核对 Mac 状态，回答不会自动重发。");
    }
  }
  field.oninput = () => {
    if (phase === "ready") waiting(false);
  };
  field.addEventListener("compositionstart", () => {
    editorIME = true;
    if (phase === "ready") waiting(false);
  });
  field.addEventListener("compositionend", () => {
    editorIME = false;
    if (phase === "ready") waiting(false);
  });
  document.addEventListener(
    "compositionstart",
    (e) => {
      if (e.target !== field) composing = true;
    },
    true,
  );
  document.addEventListener(
    "compositionend",
    (e) => {
      if (e.target !== field) {
        composing = false;
        schedule();
      }
    },
    true,
  );
  document.addEventListener("visibilitychange", schedule);
  document.addEventListener("focusout", (e) => {
    if (e.target !== field) composing = false;
    schedule();
  });
  document.addEventListener("close", schedule, true);
  new MutationObserver(schedule).observe($("drawer"), { attributeFilter: ["class"] });
  dialog.oncancel = (e) => {
    e.preventDefault();
    later();
  };
  dialog.onclose = () => {
    if (!dialog.open && key) erase();
  };
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (editorIME || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!submit.disabled) void respond();
    }
  };
  closer.onclick = later;
  button.onclick = () => void show();
  submit.onclick = () => void respond();
  // Navigation is never an implicit submission. Match the live form again
  // after reading the next target and leave the existing per-form draft here.
  function canNavigate() {
    return !editorIME && !composing && (!dialog.open || phase === "ready");
  }
  function deferForNavigation(expected?: string) {
    if (!dialog.open) return expected === undefined;
    if (!expected || ticket()?.key !== expected || key !== expected || !canNavigate()) return false;
    later();
    return true;
  }
  return { sync, show, close, hasDraft, deferForNavigation, canNavigate };
}
