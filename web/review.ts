import { locationLabel } from "./quote.ts";
import { quantity, msg, uiLocale } from "./locale.ts";
import { stateWord } from "./brief.ts";
import { $, el, toast, glyph } from "./render.ts";
import { roomRef, displayTitle } from "../src/shared.ts";
import type { Catalog, Room, Send } from "./ui.ts";
import type { Delivery } from "../src/transfer.ts";
import {
  type Annotation,
  type ReviewBook as Book,
  type ReviewData,
  type Round,
  type Issue,
  invalidateRound,
  approveStats,
  corrections,
  promote,
  roundLimit,
  sameVersion,
  type Anchor,
  sourceLabel,
  bounded,
  combine,
  grouped,
  latestFile,
  versionOf,
  stateText,
  maxReviewLength,
  maxNotes,
} from "./review-model.ts";

import { ReviewVault, sanitizeReview } from "./review-vault.ts";
import { acceptance } from "./accept.ts";
type Screen = "list" | "edit" | "draft";

// Live permissions bind every action to the current controller, epoch,
// room and session. The ordinary chat composer and its draft vault stay separate.
export function reviews(o: {
  current: () => Room | undefined;
  rooms: () => Room[];
  catalog: () => Catalog;
  allowed: () => boolean;
  blocked: () => boolean;
  demo: boolean;
  leaveMenu: () => void;
  command: (q: Send) => Promise<unknown>;
  locate: (pin: Annotation, live: Delivery) => Promise<Anchor | undefined>;
  list: (id: string, signal?: AbortSignal) => Promise<Delivery[]>;
  receipt: (room: string, tx: string) => Promise<string>;
  choose: (id: string) => void;
  read: (b: Book, n: Issue, file: Delivery, signal: AbortSignal) => Promise<Anchor>;
  revisedExamples: (id: string, keys: string[]) => void;
  openFiles: () => void;
  simulate: () => boolean;
}) {
  const dialog = $<HTMLDialogElement>("reviewDialog"),
    bar = $("reviewBar"),
    items = $("reviewList"),
    edit = $("reviewEdit"),
    compose = $("reviewCompose");
  const button = (id: string) => $<HTMLButtonElement>(id);
  const main = button("reviewPrimary"),
    del = button("reviewDelete"),
    field = $<HTMLTextAreaElement>("reviewInput"),
    draft = $<HTMLTextAreaElement>("reviewMessage");
  const note = $("reviewNote"),
    refresh = button("reviewRefresh"),
    chip = button("refNotes"),
    demo = button("reviewDemo");
  const books = new Map<string, Book>();
  let current: Book | undefined,
    mode: Screen = "list",
    target: Anchor | undefined,
    prior: Annotation | undefined,
    busy = false,
    ime = false,
    generation = 0,
    confirm = "",
    warning = "",
    offered = false,
    preparing = false,
    storageProblem = false,
    lastInbox = "";
  const vault = new ReviewVault((conflict) => {
    if (!storageProblem)
      toast(
        conflict
          ? msg("另一页有较新的批注，请复制本页意见再刷新。")
          : msg("本机暂时不能保存批注，请先复制意见。"),
      );
    storageProblem = true;
    actions();
  }, o.demo);
  const full = (r: Room) => o.catalog().library?.reviewScopes?.[r.id];
  function mayPersist(b: Book) {
    return !!b.slot && vault.enabled && !storageProblem;
  }
  function whereSaved(b: Book) {
    return vault.conflicted(b.slot)
      ? msg("另一页有更新，请先复制再刷新。")
      : mayPersist(b)
        ? msg("本机加密保留 24 小时")
        : storageProblem
          ? msg("保存失败，请先复制")
          : msg("仅保留在本页");
  }
  function keep(b: Book) {
    if (books.get(b.room) !== b || !vault.enabled || !b.slot) return Promise.resolve();
    const { notes, message, editor, rounds, attempt } = b;
    b.until = Date.now() + 24 * 3600000;
    const data: ReviewData = { notes, message, editor, rounds, attempt };
    return notes.length || editor || rounds.length || attempt
      ? vault.write(b.slot, data, b.until)
      : vault.erase(b.slot);
  }
  function changed(b: Book) {
    void keep(b);
    paint();
  }
  document.addEventListener("pocket-draft-preference", (e) => {
    const on = (e as CustomEvent<boolean>).detail;
    storageProblem = false;
    vault.preference(on);
    if (on) for (const b of books.values()) if (!b.loading) void keep(b);
    paint();
    actions();
  });
  // An unrelated file can change the output catalog while the user is
  // still editing a draft. Do not replace Send with an actionable stale
  // warning until the background check has actually reported a change.
  const refreshing = new WeakSet<Book>();
  const stamp = (id: string) => o.catalog().library?.outputs?.[id]?.stamp ?? "";
  function identity(r?: Room) {
    const c = o.catalog(),
      p = c.client;
    if (!r || !p?.control || r.lab || r.access !== "control" || (!o.demo && (c.version ?? 0) < 15)) return "";
    return [p.id, p.epoch, r.id, roomRef(r), full(r)?.id ?? ""].join("/");
  }
  const scope = (r?: Room) => (o.allowed() ? identity(r) : "");
  const valid = (b: Book) => !!b.scope && scope(o.current()) === b.scope && books.get(b.room) === b;
  const same = (b: Book, g: number) => g === generation && current === b && valid(b) && dialog.open;
  function ensure(r: Room, id: string) {
    const old = books.get(r.id);
    if (old?.scope === id) return old;
    const b: Book = {
      room: r.id,
      scope: id,
      slot: full(r)?.id ?? "",
      notes: [],
      rounds: [],
      stamp: stamp(r.id),
      read: 0,
    };
    books.set(r.id, b);
    if (vault.enabled && b.slot) {
      b.loading = vault
        .load(b.slot)
        .then((stored) => {
          if (books.get(b.room) !== b || !vault.enabled || !stored) return;
          const room = o.rooms().find((x) => x.id === b.room);
          if (!room || identity(room) !== b.scope) return;
          Object.assign(b, stored.value);
          b.until = stored.until;
          b.restored = true;
          if (b.attempt && room.rows.some((row) => row.receipt === b.attempt!.tx)) {
            promote(b);
            void keep(b);
          }
          if (valid(b) && (b.notes.length || b.rounds.length)) void check(b);
        })
        .finally(() => {
          b.loading = undefined;
          paint();
        });
    }
    return b;
  }
  function book() {
    const r = o.current(),
      id = scope(r);
    return r && id ? ensure(r, id) : undefined;
  }
  function ready(b: Book, r: Round) {
    return (
      o.catalog().library?.reviewScopes?.[b.room]?.ready === r.link ||
      r.notes.some((n) => {
        const item = latestFile(n.replacement ?? n.file, b.files);
        return !!item && !sameVersion(n.file, item);
      })
    );
  }
  function drawInbox() {
    const host = $("acceptInbox"),
      rows: { b: Book; r: Round; name: string; status: string }[] = [];
    for (const room of o.rooms()) {
      const b = books.get(room.id);
      if (!b || !scope(room) || scope(room) !== b.scope) continue;
      for (const r of b.rounds)
        rows.push({
          b,
          r,
          name: displayTitle(o.catalog().library?.marks[roomRef(room)], room.alias),
          status: ready(b, r) ? stateWord("review") : msg("核对改稿"),
        });
    }
    rows.sort((a, b) => b.r.at - a.r.at);
    const signature = JSON.stringify(
      rows.map((x) => [x.b.scope, x.r.link, x.name, x.status, approveStats(x.r)]),
    );
    if (lastInbox === signature) return;
    lastInbox = signature;
    host.hidden = !rows.length;
    host.replaceChildren();
    for (const { name, status, b, r } of rows) {
      const action = el("button", "acceptInboxRow");
      action.type = "button";
      action.dataset.review = r.link;
      const count = approveStats(r).open;
      const when = new Date(r.at).toLocaleTimeString(uiLocale(), {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
      action.append(
        glyph("annotate"),
        el("strong", "", name),
        el("span", "", when + " · " + status + (count ? " " + count : "")),
        glyph("right"),
      );
      action.onclick = () => void link(r.link);
      host.append(action);
    }
  }
  async function link(id: string) {
    if (!id || !o.allowed()) return false;
    await Promise.all([...books.values()].map((b) => b.loading));
    if (!o.allowed()) return false;
    for (const b of books.values()) {
      const r = b.rounds.find((x) => x.link === id),
        room = o.rooms().find((x) => x.id === b.room);
      if (!r || !room || scope(room) !== b.scope) continue;
      if ($<HTMLDialogElement>("center").open) $<HTMLDialogElement>("center").close();
      if (o.current()?.id !== b.room) o.choose(b.room);
      if (valid(b)) showRound(b, r);
      return true;
    }
    // A user can opt out of storage, or return after local expiry. Never
    // recreate a round from server logs or submit anything to recover it.
    const room = o.rooms().find((r) => scope(r) && full(r)?.ready === id);
    if (room) {
      if (o.current()?.id !== room.id) o.choose(room.id);
      if (scope(o.current()) === scope(room)) {
        o.openFiles();
        toast(msg("本机未保留这轮意见，请直接核对文件。"));
        return true;
      }
    }
    return false;
  }
  function originalAttempt(b: Book) {
    return b.attempt && !b.attempt.from && !b.pending ? b.attempt.tx : undefined;
  }
  function removePrivate() {
    generation++;
    current = undefined;
    prior = target = undefined;
    field.value = draft.value = warning = confirm = "";
    preparing = ime = busy = false;
    items.replaceChildren();
    for (const id of [
      "reviewBefore",
      "reviewAfter",
      "reviewFile",
      "reviewPlace",
      "reviewSession",
      "reviewNote",
      "reviewSize",
    ])
      $(id).textContent = "";
  }
  function close() {
    if (dialog.open) dialog.close();
    removePrivate();
  }
  const countBad = (b: Book) => b.notes.filter((n) => versionOf(n, b.files) !== "current").length;
  function paint() {
    const r = o.current(),
      can = !!scope(r),
      b = r && books.get(r.id),
      n = b?.notes.length ?? 0,
      bad = b && countBad(b);
    $("reviewInfo").hidden = !can;
    const attached = can && !!b && valid(b) && (n > 0 || !!b.editor);
    const round = b?.rounds[0];
    const accept = $("acceptBar");
    accept.hidden = !(can && b && valid(b) && round && !attached);
    $("reviewAccept").hidden = !(can && b && valid(b) && round);
    $("reviewResumeEdit").hidden = !(b?.editor && mode === "list" && current === b);
    const count = round ? approveStats(round).open : 0;
    const updated = !!(b && round && ready(b, round));
    accept.classList.toggle("ready", updated);
    accept.querySelector("span")!.textContent = accept.hidden
      ? ""
      : (updated ? stateWord("review") : msg("已提交批注")) +
        (count ? " · " + count + msg(" 条") : msg(" · 已逐条核对"));
    accept.querySelector("strong")!.textContent = updated ? msg("验收") : msg("查看");
    drawInbox();
    bar.hidden = !attached;
    $("reviewLabel").textContent = attached
      ? (b?.editor ? msg("未写完的批注") : quantity(n, " 条批注")) +
        (bad ? " · " + bad + msg(" 条待复核") : b?.restored ? msg(" · 已恢复") : "")
      : "";

    const title = b?.editor
      ? msg("续写")
      : bad
        ? msg("复核原件")
        : b?.message !== undefined
          ? msg("查看草稿")
          : msg("整理为草稿");
    $("reviewBuild").querySelector("span")!.textContent = title;
    bar.classList.toggle("warning", !!bad);
    chip.hidden = !attached || !offered;
    chip.querySelector("span")!.textContent = attached ? String(n) : "";
    chip.title = quantity(n, " 条批注");
    chip.classList.toggle("warning", !!bad);
    $("refAnnotate").hidden = !can || !offered;
  }
  function active(b: Book) {
    const r = o.current();
    return (
      !!r &&
      valid(b) &&
      !o.blocked() &&
      !r.working &&
      !r.waiting &&
      !r.stopping &&
      !r.pending &&
      !r.background &&
      !r.queue &&
      !r.saved
    );
  }
  function actions() {
    const b = current;
    if (!b || !same(b, generation)) return;
    const stale = countBad(b);
    const blank = !b.notes.length;
    let disabled = busy || preparing || !!b.pending || ime;
    let label = "",
      hint = "";
    const uncertain = originalAttempt(b);
    del.hidden = !((mode === "edit" && (prior || b.editor)) || (mode === "draft" && uncertain));
    del.disabled = busy || !!b.pending;
    del.textContent = uncertain
      ? confirm === "discard"
        ? msg("确认清除")
        : msg("清除草稿")
      : confirm === "delete"
        ? msg("确认删除")
        : !prior
          ? msg("舍弃草稿")
          : msg("删除");
    $("reviewBack").hidden = mode === "list";
    button("reviewBack").disabled = busy;
    refresh.hidden = mode === "edit" || blank || o.demo;
    refresh.disabled = busy || !!b.pending;
    demo.hidden = !o.demo || blank || mode !== "list";
    if (mode === "edit") {
      const missing = !!prior && !target;
      disabled ||= !field.value.trim() || missing;
      label = missing
        ? msg("无法确认")
        : prior && target && !sameVersion(target.file, prior.file)
          ? msg("确认用于新版")
          : prior
            ? msg("保存修改")
            : msg("保留批注");
      hint = missing
        ? msg("原位置不可用，删除后可重新标注。")
        : preparing
          ? msg("保留原版中…")
          : whereSaved(b);
    } else if (mode === "draft") {
      const text = draft.value.trim(),
        long = draft.value.length > maxReviewLength,
        invalid = /^[/／!$^]/.test(text);
      $("reviewSize").textContent = draft.value.length + " / " + maxReviewLength;
      $("reviewSize").classList.toggle("warning", long);
      label = stale ? msg("复核原件") : o.demo ? msg("模拟发送") : msg("发送给原会话");
      disabled ||= !stale && (!active(b) || long || invalid || !text || !!uncertain);
      draft.readOnly = busy || !!b.pending || !!uncertain;
      hint = stale
        ? msg("文件状态有变化。")
        : uncertain
          ? msg("回执待核对，请先查看原会话，勿重发。")
          : !active(b)
            ? msg("等待当前任务和队列结束。")
            : long
              ? msg("请缩短草稿。")
              : invalid
                ? msg("请使用普通消息。")
                : o.demo
                  ? msg("仅本地演示")
                  : msg("仅发送文字，不附原件");
    } else {
      label = blank
        ? msg("选择文件")
        : stale
          ? msg("复核原件")
          : b.message !== undefined
            ? msg("查看草稿")
            : msg("整理为草稿");
      hint = blank ? msg("打开文件，点「批注」。") : stale ? stale + msg(" 条待复核") : whereSaved(b);
    }
    if (uncertain) {
      label = mode === "draft" ? msg("核对回执") : msg("查看草稿");
      disabled = busy;
      hint = msg("请先核对原会话，请勿重复发送。");
    }
    if (mode === "list" && b.editor) {
      label = msg("继续编辑");
      hint = whereSaved(b);
    }
    if (b.attempt?.from && !b.pending) {
      label = msg("核对再改");
      hint = msg("请先核对上轮回执。");
    }
    const reading = mode === "draft" && refreshing.has(b) && !b.attempt && !b.pending;
    if (reading) {
      label = msg("核对中…");
      hint = msg("正在核对文件…");
      disabled = true;
      main.setAttribute("aria-busy", "true");
    } else main.removeAttribute("aria-busy");
    if (confirm === "change") label = msg("确认重排草稿");
    main.textContent = b.pending ? msg("发送中…") : busy ? msg("核对中…") : label;
    main.disabled = disabled;
    note.textContent = warning || hint;
    note.classList.toggle("warning", !!warning || (!reading && !!stale) || !!uncertain);
    field.readOnly = busy;
    $("reviewCopy").toggleAttribute("disabled", !!stale || !draft.value.trim() || busy);
  }
  function panel(b: Book, next: Screen) {
    if (!valid(b)) return;
    generation++;
    current = b;
    mode = next;
    warning = confirm = "";
    preparing = ime = busy = false;
    edit.hidden = next !== "edit";
    compose.hidden = next !== "draft";
    items.hidden = next !== "list";
    const r = o.current()!;
    $("reviewHeading").textContent =
      next === "draft" ? msg("修改草稿") : next === "edit" ? msg("添加批注") : msg("文件批注");
    $("reviewSession").textContent =
      (o.demo ? msg("离线示例 · ") : msg("原会话 · ")) +
      displayTitle(o.catalog().library?.marks[roomRef(r)], r.alias);
    $("reviewNum").hidden = next !== "list" || !b.notes.length;
    $("reviewNum").textContent = String(b.notes.length);
    paint();
    if (!dialog.open) {
      o.leaveMenu();
      dialog.showModal();
    }
    $("reviewHeading").focus({ preventScroll: true });
  }
  function rowList(b: Book) {
    if (!same(b, generation) || mode !== "list") return;
    const y = items.scrollTop;
    items.replaceChildren();
    if (!b.notes.length)
      items.append(el("p", "file-note", msg("可在 PDF、幻灯片、表格或代码中留下意见，再整理成一条消息。")));
    for (const group of grouped(b.notes)) {
      const file = group[0].file;
      const head = el("h3", "reviewSource", sourceLabel(file));
      items.append(head);
      for (const pin of group) {
        const state = versionOf(pin, b.files),
          jump = el("button", "goPin"),
          row = el("div", "reviewRow"),
          adjust = el("button", "editPin");
        jump.type = adjust.type = "button";
        const action = state === "changed" ? msg("复核") : state === "missing" ? msg("处理") : msg("编辑");
        row.dataset.state = state;
        const place = el(
          "small",
          "",
          locationLabel(pin.mark.where, pin.file.name) +
            (state === "current" ? "" : " · " + stateText[state]),
        );
        jump.append(place, el("span", "", pin.text));
        jump.title = msg("定位原文");
        adjust.textContent = action;
        adjust.setAttribute("aria-label", action + " · " + locationLabel(pin.mark.where, pin.file.name));
        jump.onclick = () => void openPin(b, pin, false);
        adjust.onclick = () => void openPin(b, pin, true);
        row.append(jump, adjust);
        items.append(row);
      }
    }
    items.scrollTop = y;
    actions();
  }
  async function check(b: Book) {
    const turn = ++b.read;
    const last = stamp(b.room);
    let entries: Delivery[] | undefined;
    try {
      entries = await o.list(b.room, AbortSignal.timeout(8500));
    } catch {}
    if (!valid(b) || b.read !== turn) return false;
    refreshing.delete(b);
    b.files = entries;
    b.stamp = last;
    if (entries && !b.attempt) {
      let invalid = false;
      for (const r of b.rounds) if (invalidateRound(r, entries)) invalid = true;
      if (invalid) void keep(b);
    }
    paint();
    if (current === b) {
      rowList(b);
      actions();
    }
    return !!entries;
  }
  async function list(b: Book, build = false) {
    if (!valid(b)) return;
    panel(b, "list");
    rowList(b);
    actions();
    if (!b.notes.length) return;
    const g = generation;
    busy = true;
    actions();
    const ok = await check(b);
    if (!same(b, g)) return;
    busy = false;
    if (!ok) warning = msg("暂时无法核对，请重试。");
    else if (build && (!countBad(b) || originalAttempt(b))) return composeDraft(b);
    actions();
  }
  function composeDraft(b: Book) {
    if (!valid(b)) return;
    panel(b, "draft");
    b.message ??= combine(b.notes);
    void keep(b);
    draft.value = b.message;
    draft.scrollTop = 0;
    actions();
  }
  function start(b: Book, a?: Anchor, old?: Annotation) {
    if (!valid(b)) return;
    if (!old && b.notes.length >= maxNotes) return toast(msg("已有 32 条批注，请先整理或删除。"));
    if (b.pending || b.attempt) return toast(msg("消息已提交，请先核对回执。"));
    panel(b, "edit");
    prior = old;
    target = a && { ...a, mark: bounded(a.mark) };
    const changed = !!old && (!a || !sameVersion(a.file, old.file));
    $("reviewHeading").textContent = changed
      ? a
        ? msg("复核新版")
        : msg("原位置不可用")
      : old
        ? msg("编辑批注")
        : msg("添加批注");
    $("reviewFile").textContent = sourceLabel((old ?? a)!.file);
    $("reviewPlace").textContent = locationLabel((old ?? a)!.mark.where, (old ?? a)!.file.name);
    const before = $("reviewBefore"),
      after = $("reviewAfter");
    before.hidden = !changed;
    before.textContent = changed
      ? msg("旧版　") + (old?.mark.excerpt || msg("请对照更新后的页面核对意见。"))
      : "";
    after.textContent = a
      ? (changed ? msg("新版　") : "") + (a.mark.excerpt || locationLabel(a.mark.where, a.file.name))
      : "";
    after.hidden = !a || (!changed && !a.mark.excerpt);
    field.value = old?.text ?? "";
    edit.scrollTop = 0;
    actions();
    if (!changed) field.focus({ preventScroll: true });
  }
  async function openPin(b: Book, pin: Annotation, editing: boolean) {
    if (busy || !same(b, generation) || b.pending || !b.notes.includes(pin)) return;
    if (b.editor) {
      toast(msg("请先保留或舍弃未写完的意见。"));
      return resumeEditor(b);
    }
    const g = generation;
    busy = true;
    actions();
    const ok = await check(b);
    if (!same(b, g)) return;
    busy = false;
    const found = latestFile(pin.file, b.files);
    if (!ok) {
      warning = msg("暂时无法定位，请重试。");
      actions();
      return;
    }
    if (!found) {
      start(b, undefined, pin);
      return;
    }
    const changed = !sameVersion(found, pin.file);
    if (editing && !changed) {
      start(b, pin, pin);
      return;
    }
    close();
    const turn = generation;
    let a: Anchor | undefined;
    try {
      a = await o.locate(pin, found);
    } catch {}
    if (!valid(b) || turn !== generation || dialog.open) return;
    if (!a) {
      toast(msg("新文件无法定位原批注，请查看原件。"));
      if (changed) start(b, undefined, pin);
      return;
    }
    if (changed || editing) start(b, a, pin);
  }
  function modify(b: Book, remove = false) {
    if (!same(b, generation) || mode !== "edit" || b.pending || busy || ime || (preparing && !remove)) return;
    const text = field.value.trim();
    if (!remove && (!target || !text || text.length > 600)) return;
    if (remove && !prior && !b.editor) return;
    if (remove && confirm !== "delete") {
      confirm = "delete";
      warning = b.message !== undefined ? msg("删除后将重新整理草稿。") : msg("再点一次删除。");
      actions();
      return;
    }
    if (!remove && b.message !== undefined && b.message !== combine(b.notes) && confirm !== "change") {
      confirm = "change";
      warning = msg("现有草稿改过，保存后会按批注重排。");
      actions();
      return;
    }
    delete b.editor;
    if (remove && !prior) {
      close();
      changed(b);
      return;
    }
    if (remove) b.notes = b.notes.filter((n) => n.id !== prior?.id);
    else if (target) {
      const next = { ...target, text, id: prior?.id ?? crypto.randomUUID() };
      if (prior) b.notes = b.notes.map((n) => (n.id === prior?.id ? next : n));
      else b.notes.push(next);
    }
    b.message = undefined;
    b.restored = false;
    void keep(b);
    const returning = !!prior;
    close();
    paint();
    if (returning) void list(b);
    else {
      toast(msg("已保留 · 共 ") + quantity(b.notes.length, " 条批注"));
      void check(b);
    }
  }
  function title() {
    const r = o.current()!;
    return (
      (o.demo ? msg("离线示例 · ") : msg("原会话 · ")) +
      displayTitle(o.catalog().library?.marks[roomRef(r)], r.alias)
    );
  }
  function keepRound(b: Book) {
    const round = promote(b);
    if (!round) return;
    if (current === b) close();
    changed(b);
    if (valid(b)) void check(b);
    return round;
  }
  async function reconcile(b: Book) {
    const tx = b.attempt?.tx;
    if (!tx || !valid(b) || b.pending) return false;
    const state = await o.receipt(b.room, tx).catch(() => "unreachable");
    if (!valid(b) || b.attempt?.tx !== tx) return false;
    if (state === "observed") {
      const received = !!keepRound(b);
      if (received) toast(msg("Mac 已确认收到。"));
      return received;
    }
    return false;
  }
  // A prepared send is stored as unconfirmed BEFORE dispatch. On timeout,
  // reload or control transfer only a receipt lookup may advance it.
  async function dispatch(b: Book, text: string, from?: Round) {
    if (
      !valid(b) ||
      !active(b) ||
      b.pending ||
      b.attempt ||
      !b.files ||
      !text ||
      text.length > maxReviewLength ||
      /^[/／!$^]/.test(text)
    )
      throw Error("busy");
    if (!from && b.rounds.length >= roundLimit) throw Error("limit");
    const list = from ? corrections(from) : b.notes;
    const keys = [
      ...new Set(
        list.map((n) => {
          const fresh = latestFile(n.file, b.files);
          if (!fresh || !sameVersion(n.file, fresh)) throw Error("reviewChanged");
          return fresh.key;
        }),
      ),
    ];
    if (!keys.length) throw Error("reviewChanged");
    const tx = crypto.randomUUID(),
      request = { tx, link: crypto.randomUUID(), at: Date.now(), from: from?.link };
    b.attempt = request;
    b.pending = tx;
    actions();
    try {
      await keep(b);
      if (vault.conflicted(b.slot)) throw Error("conflict");
      if (!valid(b) || !active(b) || b.attempt !== request) throw Error("stale");
      const res = (await o.command({
        op: "send",
        room: b.room,
        action: "followUp",
        tx,
        text,
        review: keys,
        ...((o.catalog().version ?? 0) >= 16 ? { reviewLink: request.link } : {}),
        epoch: o.catalog().client!.epoch,
      })) as { status?: string } | undefined;
      if (!["sending", "observed", "received"].includes(res?.status ?? "")) throw Error("uncertain");
      if (books.get(b.room) !== b) return;
      if (o.demo) o.revisedExamples(b.room, keys);
      b.pending = undefined;
      keepRound(b);
      if (valid(b)) toast(o.demo ? msg("示例已改好，可以验收") : msg("已交给原会话"));
    } catch (e) {
      if (books.get(b.room) === b) {
        b.pending = undefined;
        const code = e instanceof Error ? e.message : "uncertain";
        if (!["uncertain", "unknown", "closed", "network"].includes(code)) delete b.attempt;
        changed(b);
      }
      throw e;
    } finally {
      if (b.pending === tx) b.pending = undefined;
      if (current === b) actions();
    }
  }
  const verify = acceptance({
    valid,
    active,
    save: changed,
    title,
    demo: o.demo,
    refresh: check,
    problem: (b) => (storageProblem ? whereSaved(b) : ""),
    read: o.read,
    openFile: o.locate,
    submit: (b, r, text) => dispatch(b, text, r),
    receipt: reconcile,
    discardAttempt: (b) => {
      delete b.attempt;
      changed(b);
    },
  });
  function showRound(b: Book, r?: Round) {
    const selected = r ?? b.rounds[0];
    if (!selected || !valid(b)) return toast(msg("这条会话没有待验收的改稿。"));
    if (b.pending) return;
    close();
    o.leaveMenu();
    verify.open(b, selected);
  }
  async function submit(b: Book) {
    if (!valid(b) || busy || b.pending || b.attempt || !active(b)) return;
    const text = draft.value.trim();
    if (!text || text.length > maxReviewLength || /^[/／!$^]/.test(text)) return;
    const g = generation;
    busy = true;
    warning = "";
    actions();
    const ok = await check(b);
    if (!same(b, g)) return;
    busy = false;
    if (!ok) {
      warning = msg("暂时无法核对，请重试。");
      actions();
      return;
    }
    if (countBad(b)) return list(b);
    try {
      await dispatch(b, text);
    } catch (e) {
      if (!same(b, g)) return;
      const code = e instanceof Error ? e.message : "";
      if (code === "reviewChanged") return list(b);
      warning = b.attempt
        ? msg("请先核对回执，勿重发。")
        : code === "conflict"
          ? whereSaved(b)
          : code === "limit"
            ? msg("请先完成或移除一轮验收。")
            : code === "busy"
              ? msg("会话正忙，稍后再发。")
              : msg("未发送，草稿已保留。");
      actions();
    }
  }
  function resumeEditor(b: Book) {
    if (!valid(b) || !b.editor || b.attempt) return;
    const prior = b.editor.id ? b.notes.find((n) => n.id === b.editor!.id) : undefined;
    start(b, b.editor.source, prior);
    field.value = b.editor.text;
    actions();
  }
  function open(build = false, onlyAcceptance = false) {
    const b = book();
    if (!b) return toast(msg("请先进入可控制的工作会话。"));
    const run = () => {
      if (!valid(b)) return;
      if (onlyAcceptance || b.attempt?.from)
        return showRound(
          b,
          b.rounds.find((r) => r.link === b.attempt?.from),
        );
      if (b.editor && (build || !b.notes.length)) return resumeEditor(b);
      if (!b.notes.length && b.rounds.length) return showRound(b);
      void list(b, build);
    };
    if (b.loading) void b.loading.then(run);
    else run();
  }
  async function resolveReceipt(b: Book) {
    if (b.pending || !valid(b) || busy) return;
    const g = generation;
    busy = true;
    actions();
    if (await reconcile(b)) return;
    if (!same(b, g)) return;
    busy = false;
    warning = msg("未能确认，请查看原会话，不会重发。");
    actions();
  }
  function act() {
    const b = current;
    if (!b || !same(b, generation) || main.disabled || busy || ime) return;
    if (b.attempt?.from)
      return showRound(
        b,
        b.rounds.find((r) => r.link === b.attempt?.from),
      );
    if (originalAttempt(b)) {
      if (mode === "draft") return void resolveReceipt(b);
      return composeDraft(b);
    }
    if (mode === "edit") return modify(b);
    if (mode === "list" && b.editor) return resumeEditor(b);
    if (!b.notes.length) {
      close();
      o.openFiles();
      return;
    }
    const stale = b.notes.find((a) => versionOf(a, b.files) !== "current");
    if (stale) {
      if (mode === "list" && b.files) return void openPin(b, stale, true);
      return void list(b);
    }
    if (mode === "draft") void submit(b);
    else void list(b, true);
  }
  function sync() {
    for (const [id, b] of books) {
      const room = o.rooms().find((r) => r.id === id);
      if (!room || identity(room) !== b.scope) {
        books.delete(id);
        continue;
      }
      if (b.until && b.until <= Date.now() && !b.pending && !b.loading) {
        if (vault.enabled && b.slot) void vault.erase(b.slot);
        books.delete(id);
        continue;
      }
      const tx = b.attempt?.tx;
      if (tx && !b.pending && room.rows.some((x) => x.receipt === tx)) keepRound(b);
    }
    for (const room of o.rooms()) {
      const id = scope(room);
      if (id) ensure(room, id);
    }
    if (current && !valid(current)) close();
    verify.sync();
    const s = o.current(),
      b = s && books.get(s.id);
    if (
      b &&
      (b.notes.length || b.rounds.length) &&
      valid(b) &&
      b.stamp !== stamp(b.room) &&
      !busy &&
      !b.pending
    ) {
      b.stamp = stamp(b.room);
      if (!verify.changed(b)) {
        refreshing.add(b);
        b.files = undefined;
        void check(b);
      }
    }
    paint();
    actions();
  }
  function reset() {
    close();
    verify.close();
    books.clear();
    paint();
  }
  button("reviewResumeEdit").onclick = () => {
    if (current) resumeEditor(current);
  };
  button("reviewAccept").onclick = button("acceptBar").onclick = () => open(false, true);
  button("reviewClose").onclick = close;
  button("reviewBack").onclick = () => {
    if (current && !busy) void list(current);
  };
  $("reviewLaunch").onclick = () => open();
  chip.onclick = () => open();
  $("reviewBuild").onclick = () => open(true);
  refresh.onclick = () => {
    if (current && !busy) void list(current);
  };
  main.onclick = act;
  del.onclick = () => {
    if (!current || busy || !valid(current)) return;
    if (!originalAttempt(current)) return modify(current, true);
    if (confirm !== "discard") {
      confirm = "discard";
      warning = msg("清除本轮批注和草稿，已发任务会继续。");
      actions();
      return;
    }
    const b = current;
    delete b.attempt;
    delete b.editor;
    delete b.message;
    b.notes = [];
    close();
    changed(b);
  };
  demo.onclick = () => {
    if (!current || busy || demo.disabled) return;
    if (o.simulate()) void list(current);
  };
  field.oninput = () => {
    if (current && target && mode === "edit" && valid(current) && !current.pending) {
      if (!field.value && !prior) delete current.editor;
      else current.editor = { source: target, id: prior?.id, text: field.value };
      changed(current);
    }
    confirm = warning = "";
    actions();
  };
  draft.oninput = () => {
    if (current && mode === "draft") {
      current.message = draft.value;
      void keep(current);
      warning = "";
      actions();
    }
  };
  for (const ctrl of [field, draft]) {
    ctrl.addEventListener("compositionstart", () => {
      ime = true;
      actions();
    });
    ctrl.addEventListener("compositionend", () => {
      ime = false;
      actions();
    });
  }
  $("reviewCopy").onclick = async () => {
    const g = generation,
      b = current;
    if (!b || countBad(b) || !valid(b) || busy) return;
    try {
      await navigator.clipboard.writeText(draft.value);
      if (same(b, g)) note.textContent = msg("已复制，未发送。");
    } catch {
      if (same(b, g)) {
        draft.select();
        note.textContent = msg("已选中，请复制。");
      }
    }
  };
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (mode === "edit" && !ime && !e.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      act();
    }
  };
  dialog.onclose = () => {
    if (!dialog.open && current) removePrivate();
  };
  return {
    async safeToLeave() {
      const open = [...books.values()].filter(
        (b) => b.pending || b.attempt || b.notes.length || b.rounds.length || b.editor,
      );
      if (!open.length) return true;
      await vault.flush();
      return (
        vault.enabled &&
        !storageProblem &&
        open.every((b) => !!b.slot && !b.pending && !b.attempt && !vault.conflicted(b.slot))
      );
    },
    async sharedCopy(): Promise<ReviewData | undefined> {
      const b = book();
      if (!b) return;
      await b.loading;
      if (!valid(b) || b.pending || b.attempt || vault.conflicted(b.slot)) throw Error("busy");
      if (!b.notes.length && !b.rounds.length && !b.editor) return;
      const { notes, message, rounds, editor } = b;
      return structuredClone({ notes, message, rounds, editor });
    },
    async receiveCopy(value: ReviewData) {
      const b = book();
      if (!b || value.attempt) throw Error("busy");
      const data = sanitizeReview(value);
      await b.loading;
      if (
        !valid(b) ||
        b.pending ||
        b.attempt ||
        b.notes.length ||
        b.rounds.length ||
        b.editor ||
        vault.conflicted(b.slot)
      )
        throw Error("draftConflict");
      Object.assign(b, data);
      b.restored = true;
      changed(b);
      if (valid(b)) void check(b);
    },
    open,
    link,
    accept: () => open(false, true),
    sync,
    reset,
    close() {
      close();
      verify.close();
    },
    offer(v: boolean, label: string) {
      offered = v;
      button("refAnnotate").querySelector("span")!.textContent = label;
      paint();
    },
    add(a: Anchor, snapshot: Promise<Anchor>) {
      const evidence = snapshot.catch(() => undefined);
      const b = book();
      if (!b) return;
      const begin = () => {
        if (!valid(b)) return;
        if (b.editor) {
          toast(msg("请先保留或舍弃未写完的意见。"));
          return resumeEditor(b);
        }
        start(b, a);
        const g = generation,
          draftSource = target;
        if (!same(b, g) || mode !== "edit") return;
        preparing = true;
        actions();
        void evidence.then((full) => {
          if (!same(b, g) || mode !== "edit") {
            if (full && b.editor?.source === draftSource && b.editor && valid(b)) {
              b.editor.source = { ...full, mark: bounded(full.mark) };
              void keep(b);
            }
            return;
          }
          preparing = false;
          if (full) {
            target = { ...full, mark: bounded(full.mark) };
            if (b.editor) {
              b.editor.source = target;
              void keep(b);
            }
          } else warning = msg("只能保留原文定位，未能保存页面缩略图。");
          actions();
        });
      };
      if (b.loading) void b.loading.then(begin);
      else begin();
    },
    holds(id: string) {
      const b = books.get(id);
      return !!(b?.notes.length || b?.editor);
    },
  };
}
