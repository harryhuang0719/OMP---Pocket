import { locationLabel } from "./quote.ts";
import { msg, uiLocale } from "./locale.ts";
import { $, el, toast, glyph, hhmm } from "./render.ts";
import { compare, type Side } from "./compare.ts";
import {
  type ReviewBook as Book,
  type Round,
  type Issue,
  type Anchor,
  sameVersion,
  sameLocation,
  resultFile,
  approveStats,
  invalidateRound,
  invalidateDraft,
  maxReviewLength,
  sourceLabel,
  corrections,
  combine,
} from "./review-model.ts";
import type { Delivery } from "../src/transfer.ts";

const btn = (k: string) => $<HTMLButtonElement>("accept" + k);
const select = (k: string) => $<HTMLSelectElement>("accept" + k);
const format = (name: string) => name.split(".").pop()?.toLowerCase();
const doneText = (pin: Issue) =>
  pin.editing
    ? msg("编辑中")
    : pin.decision?.kind === "pass"
      ? msg("已通过")
      : pin.decision
        ? msg("再改")
        : msg("待验收");

export function acceptance(o: {
  valid: (b: Book) => boolean;
  active: (b: Book) => boolean;
  save: (b: Book) => void;
  problem: (b: Book) => string;
  title: () => string;
  demo: boolean;
  refresh: (b: Book) => Promise<boolean>;
  read: (b: Book, pin: Issue, item: Delivery, signal: AbortSignal) => Promise<Anchor>;
  openFile: (pin: Issue, item: Delivery) => Promise<unknown>;
  submit: (b: Book, round: Round, text: string) => Promise<void>;
  receipt: (b: Book) => Promise<boolean>;
  discardAttempt: (b: Book) => void;
}) {
  const dialog = $<HTMLDialogElement>("acceptDialog");
  const scroll = $("acceptScroll"),
    sidebar = $("acceptIndex"),
    preview = $("acceptPreview");
  const reason = $<HTMLTextAreaElement>("acceptReason"),
    draft = $<HTMLTextAreaElement>("acceptDraft");
  const prev = btn("Prev"),
    next = btn("Next"),
    approve = btn("Pass"),
    redo = btn("Redo"),
    primary = btn("Primary");
  const match = select("File"),
    jump = select("Jump"),
    batch = select("Round");
  const tabs = Array.from(dialog.querySelectorAll<HTMLButtonElement>("[data-side]"));
  let book: Book | undefined, round: Round | undefined, source: Issue | undefined, result: Anchor | undefined;
  let side: Side = "both",
    compose = false,
    busy = false,
    ime = false,
    confirm = false,
    warning = "",
    seq = 0;
  let reader: AbortController | undefined;
  const valid = () => !!book && !!round && dialog.open && o.valid(book) && book.rounds.includes(round);
  const pending = () => !!book?.attempt && book.attempt.from === round?.link;
  // The same tap target is reused after advancing to another item. Briefly
  // disable it before the next decision, without interpreting Safari's click
  // count (which may include deliberate taps far apart in time).
  let decisionTimer: number | undefined;
  function guardDecision() {
    window.clearTimeout(decisionTimer);
    decisionTimer = window.setTimeout(() => {
      decisionTimer = undefined;
      report();
    }, 275);
  }
  function clean() {
    window.clearTimeout(decisionTimer);
    decisionTimer = undefined;
    seq++;
    reader?.abort();
    reader = undefined;
    book = round = source = result = undefined;
    compose = busy = confirm = ime = false;
    warning = draft.value = reason.value = "";
    sidebar.replaceChildren();
    preview.replaceChildren();
    match.replaceChildren();
    jump.replaceChildren();
    batch.replaceChildren();
    for (const id of [
      "Owner",
      "Source",
      "Place",
      "Instruction",
      "Summary",
      "Status",
      "Count",
      "Length",
      "Position",
    ])
      $("accept" + id).textContent = "";
    $("acceptStale").querySelector("pre")!.textContent = "";
    $("acceptSource").removeAttribute("title");
    dialog.classList.remove("withReason", "composing", "deciding");
  }
  function close() {
    if (dialog.open) dialog.close();
    clean();
  }
  function report() {
    if (!valid()) return;
    const b = book!,
      r = round!,
      n = source!;
    const count = approveStats(r);
    const blocked = !!b.pending || busy || ime;
    const same = !!result && sameVersion(result.file, n.file);
    const missing = !result;
    const edit = !!n.editing;
    const reasonInvalid = !reason.value.trim() || reason.value.length > 600;
    prev.disabled = next.disabled = jump.disabled = !!b.pending;
    prev.disabled ||= r.index === 0;
    next.disabled ||= r.index === r.notes.length - 1;
    batch.disabled = !!b.pending || compose;
    btn("Refresh").disabled = blocked || compose;
    btn("Open").disabled = blocked || !resultFile(n, b.files);
    btn("Forget").disabled = !!b.pending || busy || edit;
    btn("Forget").setAttribute("aria-label", confirm ? msg("确认清除本轮") : msg("结束跟踪"));
    match.disabled = blocked || !b.files || !!b.attempt;
    approve.disabled = blocked || decisionTimer !== undefined || !!b.attempt || (!edit && (missing || same));
    redo.disabled =
      blocked || decisionTimer !== undefined || !!b.attempt || missing || (edit && reasonInvalid);
    approve.textContent = edit ? msg("取消") : n.decision?.kind === "pass" ? msg("撤销通过") : msg("通过");
    redo.textContent = edit ? msg("保留再改") : n.decision?.kind === "redo" ? msg("编辑再改") : msg("再改");
    $("acceptEdit").hidden = !edit;
    reason.readOnly = blocked && !ime;
    const advancing = !confirm && !pending() && !compose && count.open > 0;
    primary.classList.toggle("advance", advancing);
    primary.hidden = advancing && (edit || (!n.decision && count.open === 1));
    dialog.classList.toggle("deciding", advancing && (edit || !n.decision));
    $("acceptControls").hidden = compose;
    dialog.classList.toggle("withReason", edit && !compose);
    btn("Back").hidden = !compose;
    btn("Back").disabled = !!b.pending || busy;
    const summary = $("acceptSummary");
    summary.classList.toggle("warning", !!warning || confirm || pending() || !!o.problem(b));
    summary.textContent =
      warning ||
      (confirm
        ? pending()
          ? msg("只清除待核对记录，不撤销请求。")
          : msg("仅清除本轮，不改文件。")
        : pending()
          ? msg("回执待核对，不会自动重发。")
          : o.problem(b) ||
            (compose
              ? msg("仅发送再改项 · ") + count.redo + msg(" 条")
              : msg("通过 ") + count.pass + msg(" · 再改 ") + count.redo + msg(" · 待定 ") + count.open));
    primary.textContent = b.pending
      ? msg("发送中…")
      : confirm
        ? msg("确认清除")
        : pending()
          ? msg("核对回执")
          : compose
            ? o.demo
              ? msg("模拟发送")
              : msg("发送给原会话")
            : count.open
              ? n.decision
                ? msg("继续验收")
                : msg("下一条")
              : count.redo
                ? msg("整理再改")
                : msg("完成验收");
    const invalid =
      !draft.value.trim() || draft.value.length > maxReviewLength || /^[/／!$^]/.test(draft.value.trim());
    primary.disabled =
      blocked ||
      (!confirm &&
        !pending() &&
        (!!b.attempt || (compose ? !o.active(b) || invalid : edit || (!count.open && !b.files))));
    if (pending() && !b.pending) primary.disabled = busy;
    draft.readOnly = busy || !!b.pending || !!b.attempt;
    $("acceptLength").textContent =
      draft.value.length +
      " / " +
      maxReviewLength +
      (invalid ? msg(" · 请修改草稿") : !o.active(b) ? msg(" · 等待当前任务完成") : "");
    $("acceptLength").classList.toggle("warning", invalid);
  }
  function index() {
    if (!valid()) return;
    const r = round!;
    batch.replaceChildren();
    batch.hidden = book!.rounds.length < 2;
    for (const [i, b] of book!.rounds.entries()) {
      batch.append(new Option(hhmm(b.at) + " · " + b.notes.length + msg(" 条"), String(i), false, b === r));
    }
    const nodes: HTMLElement[] = [];
    jump.replaceChildren();
    for (const [i, n] of r.notes.entries()) {
      const selected = i === r.index;
      jump.append(
        new Option(i + 1 + " / " + r.notes.length + "　" + doneText(n), String(i), false, selected),
      );
      const button = el("button", "acceptRow");
      button.type = "button";
      button.dataset.decision = n.decision?.kind || "open";
      button.setAttribute("aria-current", String(selected));
      button.disabled = !!book?.pending;
      const title = el("span", "acceptRowPlace", locationLabel(n.mark.where, n.file.name));
      const state = el("span", "acceptRowState", doneText(n));
      if (n.decision) state.prepend(glyph(n.decision.kind === "pass" ? "tick" : "annotate"));
      button.append(title, state, el("strong", "", n.text), el("small", "", n.file.name));
      button.onclick = () => void choose(i);
      nodes.push(button);
    }
    sidebar.replaceChildren(...nodes);
    $("acceptPosition").textContent = r.index + 1 + "/" + r.notes.length;
    const selected = nodes[r.index];
    if (selected && sidebar.clientHeight) {
      const above = selected.offsetTop - sidebar.offsetTop;
      if (
        above < sidebar.scrollTop ||
        above + selected.offsetHeight > sidebar.scrollTop + sidebar.clientHeight
      )
        sidebar.scrollTop = above;
    }
  }
  function pick(preferred: Side) {
    if (!source) return;
    side = preferred;
    for (const b of tabs) b.setAttribute("aria-pressed", String(b.dataset.side === side));
    compare(preview, source, result, side);
  }
  function versionOptions(n: Issue, files: Delivery[] | undefined) {
    const choices = (files ?? []).filter(
      (f) => !sameLocation(f, n.file) && format(f.name) === format(n.file.name),
    );
    const bound = n.replacement && resultFile(n, files);
    match.replaceChildren(new Option(msg("同名文件 · ") + n.file.name, ""));
    if (n.replacement && !bound)
      match.append(new Option(msg("未找到 · ") + n.replacement.name, n.replacement.key));
    for (const f of choices) match.append(new Option(sourceLabel(f), f.key));
    match.value = bound?.key ?? n.replacement?.key ?? "";
    $("acceptMatch").hidden = !choices.length && !n.replacement;
  }
  function detail() {
    const b = book!,
      n = source!;
    $("acceptSource").textContent = n.file.name;
    $("acceptSource").title = sourceLabel(n.file);
    $("acceptPlace").textContent = locationLabel(n.mark.where, n.file.name);
    $("acceptInstruction").textContent = n.text;
    $("acceptStatus").textContent = msg("正在核对文件…");
    reason.value = n.edits ?? n.reason ?? n.text;
    versionOptions(n, b.files);
    scroll.scrollTop = 0;
    preview.replaceChildren(el("p", "compareEmpty", msg("正在载入对照…")));
    $("acceptBody").hidden = false;
    $("acceptCompose").hidden = true;
    $("acceptHeading").textContent = msg("改稿验收");
    dialog.classList.remove("composing");
  }
  async function choose(i: number, notice = "") {
    if (!valid() || ime || book!.pending) return;
    const r = round!,
      b = book!;
    if (!r.notes[i]) return;
    const n = r.notes[i];
    if (r.index !== i) {
      r.index = i;
      o.save(b);
    }
    source = n;
    result = undefined;
    reader?.abort();
    const ctrl = (reader = new AbortController()),
      g = ++seq;
    const live = () => seq === g && valid() && !ctrl.signal.aborted;
    busy = true;
    compose = confirm = ime = false;
    warning = notice;
    index();
    detail();
    report();
    const status = $("acceptStatus");
    try {
      if (!(await o.refresh(b))) throw Error("files");
      if (!live()) return;
      if (invalidateRound(r, b.files!)) {
        o.save(b);
        warning = msg("文件又有变化，请复核。");
      }
      const file = resultFile(n, b.files);
      versionOptions(n, b.files);
      if (!file) throw Error("missing");
      const newer = await o.read(b, n, file, ctrl.signal);
      if (!live()) return;
      result = newer;
      const same = sameVersion(file, n.file);
      const label = n.replacement
        ? msg("指定新版 · ") + file.name
        : same
          ? msg("未发现新版")
          : msg("同名新版");
      status.textContent =
        label +
        (same
          ? msg(" · 可刷新或选择其他文件")
          : " · " +
            new Date(file.modified).toLocaleString(uiLocale(), {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }));
      status.classList.toggle("warning", same);
    } catch (e) {
      if (!live()) return;
      const code = e instanceof Error ? e.message : "";
      status.classList.add("warning");
      status.textContent =
        code === "missing"
          ? msg("未找到文件，请指定新版。")
          : code === "location"
            ? msg("原位置已不存在，请打开文件核对。")
            : msg("暂时无法读取，请刷新重试。");
    } finally {
      if (live()) {
        busy = false;
        const both =
          result?.proof?.kind === "cells" ||
          (!result?.proof?.image && !n.proof?.image) ||
          dialog.clientWidth >= 790;
        pick(!result ? "old" : both ? "both" : "new");
        index();
        report();
      }
    }
  }
  // A poll can announce a list that the foreground preview has already read.
  // Refresh its metadata without clearing the image/text or disabling a pending
  // decision. A real replacement still needs a fresh, blocking preview.
  async function updateFiles(b: Book, note: Issue, shown: Anchor) {
    const g = seq,
      previous = b.files;
    const request = o.refresh(b);
    const ticket = b.read;
    const ok = await request;
    // A newer list, another item, or a user action owns the UI now. The action
    // checks versions independently before accepting, sending or finishing.
    if (
      !valid() ||
      b !== book ||
      note !== source ||
      g !== seq ||
      ticket !== b.read ||
      busy ||
      b.pending ||
      b.attempt
    )
      return;
    if (!ok || !b.files) {
      warning = msg("无法核对，请稍后刷新。");
      report();
      return;
    }
    if (compose || note.editing || ime || confirm) {
      warning = msg("文件列表已更新，提交前会重新核对。");
      report();
      return;
    }
    const latest = resultFile(note, b.files);
    if (!latest || !sameVersion(latest, shown.file))
      return choose(round!.index, msg("文件又有变化，请复核。"));
    if (previous?.length === b.files.length && b.files.every((file, i) => previous[i].key === file.key))
      return;
    versionOptions(note, b.files);
    index();
    report();
  }
  function change(r: Round) {
    invalidateDraft(r);
    o.save(book!);
    index();
    report();
  }
  function nextOpen() {
    const r = round!,
      start = r.index;
    for (let k = 1; k <= r.notes.length; k++) {
      const i = (start + k) % r.notes.length;
      if (!r.notes[i].decision || r.notes[i].editing) return void choose(i);
    }
    report();
  }
  async function decide(kind: "pass" | "redo") {
    if (!valid() || busy || !result || ime || book!.attempt) return;
    const b = book!,
      r = round!,
      n = source!,
      checked = result,
      g = seq;
    if (kind === "pass" && sameVersion(n.file, checked.file)) return;
    if (kind === "redo" && (!reason.value.trim() || reason.value.length > 600)) return;
    busy = true;
    warning = "";
    report();
    const ok = await o.refresh(b);
    if (!valid() || g !== seq) return;
    busy = false;
    const latest = resultFile(n, b.files);
    if (!ok || !latest || !sameVersion(latest, checked.file))
      return choose(r.index, msg("文件已变化，请重新核对。"));
    invalidateRound(r, b.files!);
    n.decision = {
      kind,
      checked: { ...checked, file: latest, proof: kind === "redo" ? checked.proof : undefined },
    };
    if (kind === "redo") n.reason = reason.value.trim();
    n.editing = false;
    delete n.edits;
    guardDecision();
    change(r);
    nextOpen();
  }
  function renderDraft() {
    const r = round!;
    const list = corrections(r);
    if (!list.length) return;
    compose = true;
    confirm = ime = false;
    warning = "";
    reader?.abort();
    seq++;
    $("acceptHeading").textContent = msg("再改草稿");
    $("acceptBody").hidden = true;
    $("acceptCompose").hidden = false;
    dialog.classList.add("composing");
    $("acceptCount").textContent =
      msg("只再改 ") + list.length + msg(" 条，已通过 ") + (r.notes.length - list.length) + msg(" 条");
    r.draft ??= combine(list);
    draft.value = r.draft;
    const stale = $<HTMLDetailsElement>("acceptStale");
    stale.hidden = r.staleDraft === undefined;
    stale.open = false;
    stale.querySelector("pre")!.textContent = r.staleDraft ?? "";
    draft.scrollTop = 0;
    o.save(book!);
    report();
  }
  async function primaryAction() {
    if (!valid() || primary.disabled || primary.hidden || busy || book!.pending) return;
    const b = book!,
      r = round!,
      g = seq;
    if (confirm) {
      if (pending()) {
        o.discardAttempt(b);
        confirm = false;
        warning = msg("已清除回执。请先核对原会话。");
        report();
        return;
      }
      b.rounds = b.rounds.filter((x) => x !== r);
      close();
      o.save(b);
      toast(msg("已结束本轮跟踪"));
      return;
    }
    if (pending()) {
      busy = true;
      report();
      const ready = await o.receipt(b);
      if (ready) {
        if (book === b) close();
        return;
      }
      if (g === seq && valid()) {
        busy = false;
        warning = msg("尚未确认，请先核对原会话。");
        report();
      }
      return;
    }
    if (approveStats(r).open && !compose) return nextOpen();
    busy = true;
    warning = "";
    report();
    const ok = await o.refresh(b);
    if (g !== seq || !valid()) return;
    busy = false;
    if (!ok) {
      warning = msg("无法核对，请稍后刷新。");
      report();
      return;
    }
    if (invalidateRound(r, b.files!) || approveStats(r).open) {
      o.save(b);
      return choose(
        r.notes.findIndex((n) => !n.decision || n.editing),
        msg("版本有变，请重新核对。"),
      );
    }
    if (!approveStats(r).redo) {
      b.rounds = b.rounds.filter((x) => x !== r);
      close();
      o.save(b);
      toast(msg("全部通过，已完成本轮验收。"));
      return;
    }
    if (!compose) return renderDraft();
    busy = true;
    report();
    try {
      await o.submit(b, r, draft.value.trim());
      if (g === seq) close();
    } catch (e) {
      if (g !== seq || !valid()) return;
      busy = false;
      if (e instanceof Error && e.message === "reviewChanged")
        return choose(r.index, msg("新版有变化，请重新核对。"));
      warning = pending() ? msg("回执待核对，请勿重复发送。") : o.problem(b) || msg("未发送，草稿已保留。");
      report();
    }
  }
  function open(b: Book, r: Round) {
    if (!o.valid(b) || !b.rounds.includes(r)) return;
    close();
    book = b;
    round = r;
    $("acceptOwner").textContent = o.title() + " · " + hhmm(r.at) + msg(" 提交");
    dialog.showModal();
    $("acceptHeading").focus({ preventScroll: true });
    void choose(r.index);
  }
  function move(by: number) {
    if (!valid() || busy || ime || compose || book?.pending) return;
    const i = round!.index + by;
    if (round?.notes[i]) void choose(i);
  }
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  jump.onchange = () => void choose(Number(jump.value));
  batch.onchange = () => {
    if (valid()) open(book!, book!.rounds[Number(batch.value)]);
  };
  btn("Close").onclick = close;
  btn("Back").onclick = () => {
    if (valid()) void choose(round!.index);
  };
  btn("Refresh").onclick = () => {
    if (valid() && !busy) void choose(round!.index);
  };
  btn("Forget").onclick = () => {
    if (!valid() || busy || book?.pending) return;
    confirm = !confirm;
    warning = "";
    report();
  };
  btn("Open").onclick = () => {
    if (!valid() || !source || busy) return;
    const f = resultFile(source, book!.files),
      pin = source;
    if (f) {
      close();
      void o.openFile(pin, f);
    }
  };
  match.onchange = () => {
    if (!valid() || busy || book!.attempt) return;
    const file = book!.files?.find((x) => x.key === match.value);
    const n = source!;
    for (const pin of round!.notes) {
      if (!sameLocation(pin.file, n.file)) continue;
      pin.replacement = file;
      delete pin.decision;
      // Keep any text the reviewer was typing when selecting the new file.
    }
    change(round!);
    void choose(round!.index);
  };
  approve.onclick = () => {
    if (!valid() || busy || approve.disabled) return;
    const n = source!;
    if (n.editing) {
      n.editing = false;
      delete n.edits;
      reason.blur();
      o.save(book!);
      index();
      report();
      return;
    }
    if (n.decision?.kind === "pass") {
      delete n.decision;
      change(round!);
      return;
    }
    void decide("pass");
  };
  redo.onclick = () => {
    if (!valid() || busy || redo.disabled) return;
    const n = source!;
    if (n.editing) return void decide("redo");
    n.editing = true;
    guardDecision();
    confirm = false;
    warning = "";
    reason.value = n.edits ?? n.reason ?? n.text;
    o.save(book!);
    index();
    report();
    reason.focus();
    reason.select();
    reason.scrollIntoView({ block: "nearest" });
  };
  reason.oninput = () => {
    if (!valid() || !source?.editing) return;
    source.edits = reason.value;
    warning = "";
    confirm = false;
    o.save(book!);
    report();
  };
  draft.oninput = () => {
    if (!valid() || !compose || book?.attempt) return;
    round!.draft = draft.value;
    warning = "";
    confirm = false;
    o.save(book!);
    report();
  };
  for (const input of [draft, reason]) {
    input.addEventListener("compositionstart", () => {
      ime = true;
      report();
    });
    input.addEventListener("compositionend", () => {
      ime = false;
      report();
    });
  }
  for (const t of tabs)
    t.onclick = () => {
      if (valid() && !busy) pick(t.dataset.side as Side);
    };
  primary.onclick = () => void primaryAction();
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement || e.isComposing)
      return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    }
  };
  let touch: { x: number; y: number; top: number } | undefined;
  scroll.addEventListener(
    "touchstart",
    (e) => {
      const p = e.touches[0];
      const target = e.target as Element;
      const grid = target.closest(".compareScroll");
      touch =
        e.touches.length === 1 &&
        p &&
        !(grid && grid.scrollHeight > grid.clientHeight + 4) &&
        !target.closest("textarea,select,button,.magnified")
          ? { x: p.clientX, y: p.clientY, top: scroll.scrollTop }
          : undefined;
    },
    { passive: true },
  );
  scroll.addEventListener(
    "touchend",
    (e) => {
      const t = touch,
        p = e.changedTouches[0];
      touch = undefined;
      if (!t || !p || dialog.clientWidth >= 760 || Math.abs(scroll.scrollTop - t.top) > 8) return;
      const dy = t.y - p.clientY;
      if (
        Math.abs(dy) > 62 &&
        Math.abs(dy) > 1.6 * Math.abs(p.clientX - t.x) &&
        (dy > 0 ? scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 6 : scroll.scrollTop < 6)
      )
        move(dy > 0 ? 1 : -1);
    },
    { passive: true },
  );
  dialog.onclose = () => {
    if (!dialog.open) clean();
  };
  return {
    open,
    close,
    sync() {
      if (!dialog.open) return;
      if (!valid()) return close();
      report();
    },
    changed(b: Book) {
      if (!valid() || b !== book) return;
      // This panel already has a version check in flight. Do not cancel it
      // with a competing background fetch from the room update callback.
      if (busy || b.pending || b.attempt) return true;
      // Output discovery can trail a preview by one scan and include unrelated files.
      // Once every item has a decision, don't disable the final button under a finger.
      // primaryAction refreshes the versions before it can finish or send a follow-up.
      const decided = !approveStats(round!).open && !!b.files;
      if (compose || source?.editing || decided) {
        warning = msg("文件列表已更新，提交前会重新核对。");
        report();
        return true;
      }
      if (source && result) void updateFiles(b, source, result);
      else void choose(round!.index);
      return true;
    },
  };
}
