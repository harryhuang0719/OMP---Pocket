import { version as webVersion } from "../package.json";
import { shareGuide } from "./share-guide.ts";
import { station } from "./station.ts";
import { pickup } from "./pickup.ts";
import { scoped, activeSite, siteName } from "./sites.ts";
import { usageVersion } from "../src/usage-types.ts";
import { able, type FinishView } from "../src/lifecycle.ts";
import { usageCenter } from "./usage.ts";
import { voiceComposer } from "./voice.ts";
import { appendDictation, transcribeVoice } from "./voice-transfer.ts";
import { testRoomLine, testRoomLabel } from "./system-copy.ts";
import {
  localizedLabels,
  quantity,
  msg,
  installLanguage,
  gateText,
  onLanguageChange,
  uiLocale,
  uiLabel,
  isEnglish,
} from "./locale.ts";
import { lastPlace, reading, rememberedAway, rememberedRoom } from "./reading.ts";
import { otherVersion } from "./program.ts";
import { conversation } from "../src/reading.ts";
import { bookmarks } from "./bookmarks.ts";
import { timeline } from "./timeline.ts";
import { turns } from "./queue.ts";
import { maxHeld } from "../src/turns.ts";
import { conversationNavigation } from "./navigator.ts";
import { scrollback } from "./scrollback.ts";
import { messageActions } from "./message-actions.ts";
import { projects } from "./projects.ts";
import { questions } from "./questions.ts";
import { attachments } from "./uploads.ts";
import { shortcuts, expandShortcut } from "./shortcuts.ts";
import {
  roomRef,
  displayTitle,
  blankLibrary,
  moveFavorite,
  type LibraryView,
  type Organize,
} from "../src/shared.ts";
import { createLookup, directoryView, skillCompletion } from "./skills.ts";
import { rowsInFront, seenRows } from "./alerts.ts";
import { createCenter, type Auxiliary, type Peer } from "./center.ts";
import { recovery } from "./vault.ts";
import type { Activity } from "../src/activity.ts";
import { recent, desktopState } from "./recent.ts";
import { quickSkills } from "./quick-skills.ts";
import { shortReplies } from "./short-replies.ts";
import { reconcile, revealMatch } from "./history.ts";
import { followCaret } from "./caret.ts";
import { viewport, readAnchor, restoreAnchor, type Anchor } from "./viewport.ts";
import { reference } from "./reference.ts";
import type { Action } from "../src/session.ts";
import type { View } from "../src/sync.ts";
import {
  parseLine,
  legacyShortcut,
  expandPrivate,
  skillDraft,
  skillRequest,
  skillEcho,
  testSlow,
  testWrite,
  type Archive,
  type MacRecord,
  type CmdReply,
} from "../src/commands.ts";
import { $, el, line, streamReply, toast, copy, glyph, hhmm } from "./render.ts";
import { activityLine, approvalLine, closedLine, noteLine, stateWord, waitsFor, waitWord } from "./brief.ts";
import { editor } from "./input.ts";
import { diagramViewer } from "./diagram-viewer.ts";
import { immersive } from "./immersive.ts";
import { diagramOrigin, diagramQuestion } from "./diagram-question.ts";
import { longReplies } from "./long-replies.ts";
export { $ };
export type Room = View & { asks?: true };
export type Send =
  | {
      op: "send";
      room: string;
      tx: string;
      action: Action;
      text: string;
      files?: string[];
      materials?: import("../src/material-types.ts").Selection;
      review?: string[];
      reviewLink?: string;
      epoch?: number;
    }
  | import("../src/transfer.ts").Piece
  | { op: "discard"; room: string; ids: string[] }
  | { op: "preview"; key: string }
  | { op: "park"; key: string; token: string; room?: string; endWork?: true }
  | { op: "command"; room: string; tx: string; line: string; confirm?: string; native?: true };
export type Catalog = {
  hostVersion?: string;
  voice?: boolean;
  named?: boolean;
  finishClose?: FinishView;
  serverTime?: number;
  desktop?: MacRecord[];
  archive?: Archive[];
  relay?: string;
  sharing?: import("../src/desktop.ts").ShareStatus;
  // Sessions whose OMP was closed. They come back when OMP opens them again.
  awaited?: { ref: string; at: number; id?: string }[];
  selected?: string;
  version?: number;
  nativeNew?: boolean;
  library?: import("../src/shared.ts").LibraryView;
  catalogId?: string;
  activity?: Activity[];
  client?: Peer;
};
export const errors: Record<string, string> = localizedLabels({
  taskStorage: "主机未能安全保存记录。本次未投递，请检查存储。",
  taskChanged: "记录已变化，请刷新恢复中心后核对。",
  taskLimit: "请先清理一些过期任务。",
  protectedQueue: "受保护的指令需在当前会话直接发送。",
  view: "当前会话只读。",
  shortcut: "命令名只用字母、数字和短横线，且不能与内置命令重名。",
  library: "Mac 无法写入设置，请核对数据目录权限。",
  unknownSkill: "未在 Mac 找到该技能，请刷新技能列表。",
  newMode: "Mac 已调整新建模式，请刷新确认后再创建。",
  profileUnavailable: "暂时无法读取 Mac 的 OMP 配置，请稍后再试。",
  previewRequired: "请刷新 Mac 列表，先预览再继续。",
  upload: "附件没有上传完整，请重新发送。",
  uploadLimit: "附件超过容量限制，请减少文件或压缩后重试。",
  materialsChanged: "材料清单已更新。请移除附件，再从材料库选取。",
  resumeUpload: "上传暂时中断，联网后点发送继续。",
  checkFile: "请先核对 Mac 是否已收到附件。不会自动重发。",
  observer: "这台设备还没有配对。",
  filename: "请换用简短、非隐藏的文件名。",
  checksum: "文件校验未通过，请重新选择。",
  cancelUpload: "已取消上传，附件和文字仍保留在草稿中。",
  image: "图片无法读取，请改用 JPEG 或 PNG。",
  imageTool:
    "这台电脑缺少图片转换工具，照片不能发给模型。请在电脑上运行 ./omp-pocket doctor 查看安装命令，或去掉照片后再发。",
  notManaged: "仅能关闭由 Pocket 启动的后台窗口。",
  macAttached: "Mac 正在使用这个窗口，已保留。",
  kept: "会话有草稿或正在处理操作，请先处理。",
  keptThere: "另一台设备在这个会话里还有没发出的内容，请先在那台设备上发出或清空。",
  macExit: "暂未确认窗口关闭，刷新列表后再检查。",
  waiting: "请先处理 Mac 上的提示。",
  pending: "上条消息还在等待 Mac 确认。",
  queueFull: "待发队列已满，请先处理一条任务。",
  queueStale: "队列已变化，请核对最新顺序。",
  conflict: "请求号与此前的内容不一致。",
  repeat: "刚刚已发过相同内容。",
  closed: "原会话已断开，请重新选择。",
  budget: "请求较多，稍后重试。",
  idle: "当前没有运行中的任务。",
  text: "请输入 1 至 2000 字。",
  action: "此操作不可用。",
  uncertain: "结果待确认，请核对已有记录。不会自动重发。",
  unknown: "暂时无法操作。",
  name: "名称须为 1–34 个汉字、字母、数字、空格，或 _ . - ()。",
  alias: "已有同名会话。",
  model: "未找到该模型。用 /model 查看当前可用模型。",
  effort: "当前模型不支持这个推理强度。",
  busy: "当前任务尚未结束，请稍后重试。",
  starting: "正在准备另一条会话。",
  session: "找不到这条 Pocket 会话，请输入 /resume。",
  missing: "会话目录不可用，已停止恢复。",
  host: "这条操作由 Mac 原会话控制，请在原终端执行。",
  command: "命令不可用。输入 /command 查看可用命令。",
  args: "参数不正确，请查看命令提示。",
  max: "已有 6 条工作会话运行。可 /close 一条空闲会话，之后用 /resume 恢复。",
  nothing: "没有等待发送的消息。",
  path: "只可查看当前工作目录中的普通文本和文件夹。",
  input: "请用普通文字描述任务。文件路径请写成工作目录下的相对路径。",
  omp_rejected: "OMP 未接受该命令，请检查参数或当前会话状态。",
  timeout: "OMP 响应超时，请先核对会话状态。",
  unavailable: "当前 OMP 版本未提供这条命令。",
  lab: "请先 /lab 进入隔离测试。",
  start: "Mac 启动 OMP 超时。",
  macHeld: "这条记录正由 Mac 持有。若是旧窗口，请在原 OMP 执行 /collab ws://127.0.0.1:17864。",
  macMissing: "原工作目录已移动或不存在，请先在 Mac 处理。",
  macPolicy: "未能确认原会话权限，未接入。",
  macNotFound: "找不到对应的 Mac 会话，请刷新列表。",
  macStarting: "Mac 正在打开会话。稍后刷新，或在电脑用 omp-pocket mac 查看。",
  macStart: "Mac 会话启动未完成，请在电脑检查 OMP。",
  tmux: "Mac 缺少 tmux，无法恢复历史会话。",
  desktop: "Mac 的 OMP 正在使用此会话。请先在 Mac 切换会话，或在原窗口用 /collab 主动分享。",
  picker: "Mac 会话目录暂不可用。已保留原记录。",
  lease: "无法核对 Mac 写入状态，请稍后再试。",
  mismatch: "主机状态已变化，操作已停止。",
});
const roomKind = (r: Room) => r.info?.kind ?? (r.lab ? "lab" : "share");
const compactNumber = (n: number) =>
  n >= 1000000
    ? (n / 1e6).toFixed(1) + "m"
    : n > 999
      ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + "k"
      : String(n);
const state = (r: Room) =>
  waitWord(r) ||
  (r.background
    ? msg("后台运行")
    : r.stopping
      ? msg("停止中")
      : r.tool
        ? (r.info?.executing ?? msg("工具运行中"))
        : r.working
          ? msg("运行中")
          : r.queue?.paused
            ? msg("队列暂停")
            : r.queue?.items.length
              ? msg("待发 ") + r.queue.items.length + msg(" 条")
              : r.pending
                ? msg("待回执")
                : r.leftover
                  ? quantity(r.leftover, " 项后台任务在运行")
                  : msg("就绪"));
// What goes on in the background, in the agent's own words if it gave any.
const inBackground = (r: Room, count: number, max = 160) => {
  const names = (r.backgroundWork ?? []).map((name) =>
    [...name].length > max
      ? [...name]
          .slice(0, max - 1)
          .join("")
          .trimEnd() + "…"
      : name,
  );
  if (!names.length) return;
  return names.join(isEnglish() ? ", " : "、") + (count > names.length ? " · " + quantity(count, " 项") : "");
};
const stamp = (r: Room) => r.info?.short ?? r.id.slice(0, 8);
export function createUI(
  send: (q: Send) => Promise<CmdReply | void>,
  leave: () => void,
  demo = false,
  onPresence = () => {},
  request: (q: Auxiliary, signal?: AbortSignal) => Promise<any> = async () => {
    throw Error("unavailable");
  },
) {
  installLanguage();
  function dismissReading() {
    closeDiagram();
    article.close();
  }
  const feed = $("feed"),
    input = $<HTMLTextAreaElement>("input"),
    info = $<HTMLDialogElement>("info"),
    handoff = $<HTMLDialogElement>("handoff"),
    leaveRoom = $<HTMLDialogElement>("leaveRoom"),
    confirmLeave = $<HTMLButtonElement>("confirmLeave");
  let closingId = "",
    releasingId = "",
    keptFor = "";
  const expanded = new Map<string, Set<string>>();
  let fold = true;
  try {
    fold = localStorage.getItem("pocket-fold-tools") !== "off";
  } catch {}
  const foldOption = $("foldTools");
  foldOption.setAttribute("aria-checked", String(fold));
  foldOption.onclick = () => {
    layout.keep();
    fold = !fold;
    try {
      localStorage.setItem("pocket-fold-tools", fold ? "on" : "off");
    } catch {}
    foldOption.setAttribute("aria-checked", String(fold));
    if (fold) expanded.clear();
    lastRows = "";
    render();
    layout.measure();
  };
  let readAfterSend = true;
  try {
    readAfterSend = localStorage.getItem("pocket-read-after-send") !== "0";
  } catch {}
  const syncReading = () => $("autoRead").setAttribute("aria-checked", String(readAfterSend));
  syncReading();
  $("autoRead").onclick = () => {
    readAfterSend = !readAfterSend;
    try {
      localStorage.setItem("pocket-read-after-send", readAfterSend ? "1" : "0");
    } catch {}
    syncReading();
  };
  const daily = !!document.querySelector('meta[name="omp-terminal"]'),
    remote = !!document.querySelector('meta[name="omp-trial"]'),
    canStart = daily || demo;
  const models = new Map<string, string[]>();
  const drafts = new Map<string, string>(),
    selections = new Map<string, [number, number, HTMLTextAreaElement["selectionDirection"]]>(),
    notices = new Map<string, string>(),
    submitted = new Set<string>(),
    restored = new Set<string>();
  const uncertain = new Map<string, string>();
  const historyMap = new Map<string, string[]>(),
    cleared = new Map<string, Set<string>>();
  let proof: string | null = null,
    rooms: Room[] = [],
    selected = "",
    offline = false,
    lab = false,
    immediate = false,
    pinned = true;
  let lastList = "",
    lastRows = "",
    lastStream = "",
    lastPending = "",
    ready = false,
    focused = "",
    startLock = false;
  const defaultFont = 12;
  let catalog: Catalog = {},
    font: number = defaultFont;
  const anchors = new Map<string, Anchor>();
  const busyRooms = new Set<string>(),
    finished = new Set<string>();
  const latest = new Map<string, string>(),
    unread = new Map<string, number>();
  const filter = $<HTMLInputElement>("roomFilter");
  const current = () => rooms.find((r) => r.id === selected);
  const sandboxLibrary = blankLibrary();
  const book = () => catalog.library ?? sandboxLibrary;
  async function manage(change: Organize) {
    if (!center.allowed() || offline) {
      toast(offline ? msg("请先重新连接。") : errors.observer);
      return false;
    }
    try {
      if (demo) {
        const data = sandboxLibrary;
        if (change.kind === "reviewTask") {
          const t = data.completed.find((t) => t.id === change.id);
          if (!t) return false;
          if (change.read) delete t.unread;
          else t.unread = true;
        }
        if (change.kind === "caughtUp") {
          for (const t of data.completed)
            if (change.tasks.includes(t.id)) t.unread = !change.value || undefined;
          for (const r of rooms)
            if (change.asked.some((q) => q.room === r.id && q.at === r.askedAt))
              r.asks = !change.value || undefined;
        }
        if (change.kind === "forgetTask") data.completed = data.completed.filter((t) => t.id !== change.id);
        if (change.kind === "moveFavorite") {
          const order = moveFavorite(data.favorites, change.first, change.second);
          if (!order) return false;
          data.favorites = order;
        }
        if (change.kind === "favorite")
          data.favorites = change.value
            ? [change.skill, ...data.favorites.filter((n) => n !== change.skill)]
            : data.favorites.filter((n) => n !== change.skill);
        if (change.kind === "shortcut") {
          data.shortcuts = data.shortcuts.filter((x) => x.alias !== change.alias);
          if (change.skill)
            data.shortcuts.push({
              alias: change.alias,
              skill: change.skill,
              instruction: change.instruction,
            });
        }
        if ("ref" in change) {
          const m = (data.marks[change.ref] ??= {});
          if (change.kind === "pin") {
            m.pinned = change.value || undefined;
            if (change.value) m.archived = undefined;
          } else if (change.kind === "archive") {
            m.archived = change.value || undefined;
            if (change.value) m.pinned = undefined;
          } else if (change.kind === "title") m.title = change.title.trim() || undefined;
        }
        catalog.library = data;
      } else {
        const epoch = catalog.client?.epoch;
        if (!catalog.client?.control || epoch === undefined) return false;
        const reply = await request({ op: "organize", change, epoch });
        if (!catalog.client?.control || catalog.client?.epoch !== epoch) return false;
        if (catalog.library?.search?.skill !== reply.library.search?.skill) directory.clear();
        catalog = { ...catalog, library: reply.library };
      }
      lastList = "";
      render();
      return true;
    } catch (e) {
      toast(errors[errorCode(e)] ?? msg("未能保存，请重新连接后核对。"));
      return false;
    }
  }
  let notifiedVersion = "";
  function heldRooms() {
    return rooms
      .filter(
        (r) =>
          !!drafts.get(r.id)?.trim() ||
          files.has(r.id) ||
          submitted.has(r.id) ||
          // Taken back, and not in the field again yet.
          (r.saved && !r.saved.uncertain && !restored.has(r.saved.id)) ||
          (r.id !== releasingId && (refs.holds(r.id) || inquiry.hasDraft(r) || vault.reserved(r))),
      )
      .map((r) => r.id);
  }
  const seen = seenRows({
    demo,
    catalog: () => catalog,
    online: () => !offline,
    front: rowsInFront,
    request,
    replace: (waiting) => {
      if (demo) sandboxLibrary.waiting = waiting;
      else catalog = { ...catalog, library: { ...book(), waiting } };
      render();
    },
  });
  document.addEventListener("visibilitychange", seen.again);
  const center = createCenter({
    seen,
    keep: () => Array.from(new Set([...heldRooms(), ...(selected ? [selected] : [])])),
    records: () => workbench.show("work"),
    answer: () => void inquiry.show(),
    read: (id, row) => {
      if (selected !== id) choose(id);
      requestAnimationFrame(() => {
        if (selected !== id) return;
        jumpRow({ id: row });
      });
    },
    shows: (room, row) => {
      const at = room.rows.findIndex((r) => r.id === row);
      return (
        at >= 0 &&
        !cleared.get(room.id)?.has(row) &&
        !room.rows.slice(at).some((r) => r.role === "phone" || r.role === "mac")
      );
    },
    followInbox: (row, mode, open) => workbench.followInbox(row, mode, open),
    inboxLayout: () => workbench.inboxLayout(),
    hasDraft: (r) => inquiry.hasDraft(r),
    online: () => !offline,
    showQueue: () => queueUI.open(),
    openProject: (id) => void folders.open(id),
    demoStart: () => {
      if (demo) document.dispatchEvent(new CustomEvent("demo-inbox", { detail: sandboxLibrary }));
    },
    rooms: () => rooms,
    current,
    catalog: () => catalog,
    choose,
    demo,
    send: request,
    manage,
    result: (t, fast) => refs.task(t, fast),
    preview: (file, ready) => refs.file(file, ready),
    dismiss: () => {
      dismissReading();
      dismissPrivate();
      beforePanel();
      for (const id of [
        "recent",
        "info",
        "questionDialog",
        "turnSheet",
        "railDialog",
        "projectDialog",
        "lineDialog",
        "reviewDialog",
        "acceptDialog",
        "messageDialog",
        "books",
        "traceSheet",
        "outlineSheet",
        "quickSkills",
        "historyPreview",
        "shortcuts",
        "leaveRoom",
        "handoff",
      ])
        $<HTMLDialogElement>(id).close();
    },
  });
  const vault = recovery({
    active: () => (!offline && center.allowed() ? current() : undefined),
    input,
    put: (text, pos) => {
      // Draft recovery is an editor action, not a jump to the live tail.
      const anchor = pinned ? undefined : readAnchor(feed);
      input.value = text;
      input.setSelectionRange(pos, pos);
      draft();
      resize();
      if (anchor) {
        restoreAnchor(feed, anchor);
        layout.keep();
      }
    },
    lookup: async (room, tx) => (await request({ op: "receipt", room, tx })).status,
    changed: () => answerShort(),
  });

  try {
    // Old builds wrote 13 or 14 on every first visit, even without a size selection.
    // Store future overrides separately. Keep explicit out-of-default legacy sizes.
    const override = localStorage.getItem("pocket-text-size");
    const legacy = Number(localStorage.getItem("pocket-font"));
    const f = override === null ? ([13, 14].includes(legacy) ? defaultFont : legacy) : Number(override);
    if (Number.isInteger(f) && f >= 11 && f <= 18) font = f;
    for (const key of ["times", "wrap"])
      document.body.classList.toggle(key, localStorage.getItem("pocket-" + key) === "1");
  } catch {}
  function prefs(rememberSize = false) {
    const pos = !pinned ? readAnchor(feed) : undefined;
    document.documentElement.style.setProperty("--fs", font + "px");
    $("fontSize").textContent = font + "px";
    $("fontSize").setAttribute("aria-label", msg("当前 ") + font + msg(" 像素，点按恢复 12 像素"));
    $<HTMLButtonElement>("larger").disabled = font === 18;
    $<HTMLButtonElement>("smaller").disabled = font === 11;
    $("timeBtn").setAttribute("aria-pressed", String(document.body.classList.contains("times")));
    $("wrapBtn").setAttribute("aria-pressed", String(document.body.classList.contains("wrap")));
    try {
      if (rememberSize) localStorage.setItem("pocket-text-size", String(font));
      for (const key of ["times", "wrap"])
        localStorage.setItem("pocket-" + key, document.body.classList.contains(key) ? "1" : "0");
    } catch {}
    if (pinned) pin();
    else if (pos) {
      restoreAnchor(feed, pos);
      layout.keep();
    }
  }
  const canQueueMore = (s: Room | undefined) => !!s?.queue?.items.length && (catalog.version ?? 0) >= 13;
  const unconfirmed = (s: Room) => !!s.pending && !(s.pending.status === "queued" && canQueueMore(s));
  // A message can wait behind one that OMP has not begun with. Another device may have written that.
  const sending = (s: Room) =>
    unconfirmed(s) &&
    (demo || immediate || s.pending!.status !== "sending" || (catalog.version ?? 0) < able.everyone);
  function draft() {
    if (!!drafts.get(selected)?.trim() !== !!input.value.trim()) onPresence();
    if (drafts.get(selected) !== input.value && (drafts.has(selected) || !!input.value))
      void vault.write(current(), input.value);
    drafts.set(selected, input.value);
    answerShort();
  }
  const shortAnswers = shortReplies({
    room: () => selected,
    text: () => input.value,
    fill: (text) => {
      // An open list of commands would make Send run a command.
      editorUI.dismiss();
      fillDraft(text);
    },
  });
  // OMP has said its last word and waits for the owner, who has nothing of their own on the way: no
  // words in the field, no draft to take back, no file, no message that is not confirmed yet.
  function answerShort() {
    const s = current();
    shortAnswers.sync(
      !!s &&
        !offline &&
        center.allowed() &&
        s.access !== "view" &&
        !$("composer").hidden &&
        !(s.working || s.waiting || s.stopping || s.pending || s.queue || s.rest !== undefined) &&
        !(s.saved && !restored.has(s.saved.id)) &&
        !uncertain.has(selected) &&
        !files.has(selected) &&
        !submitted.has(selected) &&
        shortAnswers.free() &&
        !vault.reserved(s) &&
        visibleRows().at(-1)?.role === "assistant",
    );
  }
  const files = attachments({
    current,
    enabled: () => center.allowed() && canStart && (demo || (catalog.version ?? 0) >= 6),
    resume: (room, ids) =>
      daily && (catalog.version ?? 0) >= 7 ? request({ op: "resumeUpload", room, ids }) : undefined,
    send,
    change: () => {
      resize();
      switcher.draw();
      onPresence();
      answerShort();
    },
  });
  let previousInputWidth = 0,
    previousInputHeight = 0,
    previousInputText = "",
    previousInputMode = "";
  function resize() {
    const s = current();
    // Keep long drafts readable with a hardware keyboard as well. Decide from
    // the work pane, not the textarea, to avoid oscillating across a wrap.
    files.show();
    const paneWidth = $("workspace").clientWidth;
    const oneLine = paneWidth - (paneWidth >= 745 ? 414 : 364) - 116;
    const chars = input.value;
    const estimate = chars.length * 9 + (chars.match(/[^\x00-\x7f]/g)?.length ?? 0) * 7;
    document.body.classList.toggle(
      "long-draft",
      !!chars && (chars.includes("\n") || estimate > Math.max(110, oneLine)),
    );
    const width = input.clientWidth;
    const mode =
      ["type-mode", "shallow", "tiny"].map((k) => +document.body.classList.contains(k)).join("") +
      +$("shell").classList.contains("laptop");
    if (width !== previousInputWidth || input.value !== previousInputText || previousInputMode !== mode) {
      const oldScroll = input.scrollTop;
      if (!input.value || (!input.value.includes("\n") && input.value.length * 22 + 14 <= width)) {
        input.classList.remove("multiline");
        input.style.height = "44px";
      } else {
        input.style.height = "0";
        input.classList.remove("multiline");
        const contentHeight = input.scrollHeight;
        if (contentHeight > 45) input.classList.add("multiline");
        input.style.height = Math.max(44, contentHeight > 45 ? input.scrollHeight : contentHeight) + "px";
      }
      previousInputWidth = width;
      previousInputText = input.value;
      previousInputMode = mode;
      input.scrollTop = oldScroll;
      previousInputHeight = input.clientHeight;
      if (previousInputHeight > 0) followCaret(input);
    }
    const isCmd = /^\s*[/／]/.test(input.value);
    $<HTMLButtonElement>("send").disabled =
      (!center.allowed() && !isCmd) ||
      (!input.value.trim() && !files.has(selected)) ||
      (files.has(selected) && !isCmd && (!!s?.working || !!s?.pending)) ||
      (!isCmd && (!s || s.access !== "control" || s.waiting || s.stopping || sending(s))) ||
      offline ||
      startLock ||
      submitted.has(selected);
    $("trialButtons").hidden =
      !s?.lab ||
      (!daily && !remote) ||
      s.working ||
      !!s.queue ||
      !!s.pending ||
      s.access === "view" ||
      offline ||
      !!input.value ||
      submitted.has(selected);
    if (s?.saved) {
      $<HTMLButtonElement>("restore").disabled = !!input.value;
      $("restore").textContent = input.value ? msg("请先处理现有草稿") : msg("放回输入框");
    }
    if (!$("recover").hidden)
      $<HTMLButtonElement>("recoverUse").disabled =
        !!input.value && $("recoverUse").textContent === msg("恢复");
    document.body.classList.toggle("drafting", !!input.value);
    const height = $("workspace").getBoundingClientRect().height || innerHeight;
    const base = $("composer").parentElement?.parentElement?.getBoundingClientRect().height || 105;
    const budget = Math.max(44, height - base - (document.body.classList.contains("tiny") ? 8 : 50));
    document.body.style.setProperty("--composer-height", base + "px");
    document.body.style.setProperty("--options-height", Math.floor(budget) + "px");
    if (pinned) pin();
  }
  const followThreshold = 38;
  let lastFeedTop = 0;
  feed.addEventListener("diagram-ready", () => {
    if (pinned && feed.scrollTop >= lastFeedTop - 1) pin();
  });
  function syncFeedPosition() {
    if (layout.changing()) return;
    lastFeedTop = feed.scrollTop;
    const atEnd = !older.detached() && feed.scrollHeight - lastFeedTop - feed.clientHeight < followThreshold;
    pinned = atEnd && !reader.holding();
    if (pinned) $("jumpLabel").textContent = msg("最新");
    layout.keep();
    $("jump").hidden = atEnd;
    reader.moved();
    reader.queue();
  }
  function pin() {
    older.latest();
    pinned = true;
    feed.scrollTop = feed.scrollHeight;
    lastFeedTop = feed.scrollTop;
    $("jump").hidden = true;
    $("jumpLabel").textContent = msg("最新");
  }
  function drawer(open: boolean) {
    $("drawer").classList.toggle("open", open);
    $("scrim").hidden = !open;
    $("openDrawer").setAttribute("aria-expanded", String(open));
    $("workspace").inert = open;
    $("notices").inert = open;
    $("actionRail").inert = open;
    $("reference").inert = open;
    if (!open && filter.value && !layout.hasRail()) {
      filter.value = "";
      filterList();
    }
    if (open) {
      editorUI.dismiss();
      input.blur();
      $("closeDrawer").focus({ preventScroll: true });
    } else $("openDrawer").focus({ preventScroll: true });
  }
  type Draft = { value: string; selection: [number, number, HTMLTextAreaElement["selectionDirection"]] };
  type ResumeTarget = { device: string; scope: string; ref: string; draft?: Draft };
  // The session that was on this page until its OMP was closed.
  let gone: { ref: string; scope?: string; draft?: Draft } | undefined;
  function closed() {
    const { ref, at } = catalog.awaited?.find((a) => a.ref === gone?.ref) ?? {};
    if (!ref || !at || current()) return;
    const record = catalog.desktop?.find((r) => "m:" + r.key === ref),
      name = displayTitle(catalog.library?.marks[ref], record?.alias ?? msg("这个会话")),
      cut = catalog.library?.completed.some((t) => t.cut && t.ref === ref && t.at === at);
    return { title: name + msg("已在 Mac 上关闭"), help: closedLine(at, !!cut, true) };
  }
  // Local unsent plain text only, never credentials, attachments, uncertain
  // deliveries, shell commands, approvals or queued actions.
  function plainDraft(room: Room): Draft | undefined {
    if (
      input.value &&
      !/^\s*[/／!$^]/.test(input.value) &&
      !files.has(selected) &&
      !submitted.has(selected) &&
      !uncertain.has(selected) &&
      !room.pending &&
      !room.saved
    )
      return {
        value: input.value,
        selection: [input.selectionStart, input.selectionEnd, input.selectionDirection],
      };
  }
  function putBack(room: Room, draft?: Draft) {
    if (!draft || drafts.has(room.id) || room.saved || room.pending) return;
    drafts.set(room.id, draft.value);
    selections.set(room.id, draft.selection);
    void vault.write(room, draft.value);
  }
  let resuming: ResumeTarget | undefined,
    resumeTimer = 0;
  function cancelResume() {
    clearTimeout(resumeTimer);
    resuming = undefined;
  }
  function choose(id: string, waiting = false) {
    if (!waiting) cancelResume();
    const hadPage = ready && !$("shell").hidden && selected !== id;
    if (id !== selected) {
      dismissReading();
      dismissPrivate();
    }
    refs.switchTo(selected, id);
    if (selected !== id) {
      reader.remember();
      const carry = !selected && !!id && !!input.value && !drafts.get(id) && !/^\s*[/／]/.test(input.value);
      if (selected) {
        if (!pinned) {
          const a = readAnchor(feed);
          if (a) anchors.set(selected, a);
        } else anchors.delete(selected);
      }
      draft();
      if (input.value)
        selections.set(selected, [input.selectionStart, input.selectionEnd, input.selectionDirection]);
      else selections.delete(selected);
      if (carry) {
        drafts.set(id, input.value);
        selections.set(id, [input.selectionStart, input.selectionEnd, input.selectionDirection]);
        drafts.delete("");
        selections.delete("");
      }
      input.value = drafts.get(id) || "";
      const cursor = selections.get(id);
      if (cursor) input.setSelectionRange(...cursor);
      previousInputWidth = 0;
    }
    layout.reset();
    selected = id;
    if (id) gone = undefined;
    switcher.touch(id);
    if (hadPage) onPresence();
    finished.delete(id);
    immediate = false;
    pinned = !anchors.has(id);
    lastList = lastRows = lastStream = lastPending = "";
    sessionStorageSafe("last", id);
    $("stream").replaceChildren();
    $("pending").replaceChildren();
    $("clientOut").replaceChildren();
    editorUI.reset();
    navigation.reset();
    if (info.open) info.close();
    if ($("drawer").classList.contains("open")) drawer(false);
    render();
    if (hadPage) layout.onSelection();
    const position = anchors.get(id);
    if (position) {
      pinned = false;
      restoreAnchor(feed, position);
      $("jump").hidden = false;
      layout.keep();
    } else pin();
  }
  function message(text: string, err = false, cmd = "") {
    const n = $("clientOut");
    n.replaceChildren();
    if (cmd) n.append(line({ id: "local", at: Date.now(), role: "command", text: cmd }));
    n.append(line({ id: "result", at: Date.now(), role: err ? "error" : "output", text }));
    pin();
  }
  function history() {
    const before = (current()?.rows ?? [])
      .filter((r) => r.role === "phone" || r.role === "command")
      .map((r) => skillEcho(r.text)?.command ?? r.text)
      .reverse();
    return [...new Set([...(historyMap.get(selected) ?? []), ...before])].slice(0, 60);
  }
  function remember(text: string) {
    historyMap.set(selected, [text, ...history().filter((t) => t !== text)].slice(0, 60));
  }
  function enter() {
    vault.clear(current());
    input.value = "";
    drafts.delete(selected);
    selections.delete(selected);
    onPresence();
    editorUI.reset();
    resize();
  }
  function clearScreen() {
    cancelResume();
    dismissReading();
    dismissPrivate();
    reader.clear();
    navigation.reset();
    refs.clearFor(selected);
    cleared.set(selected, new Set((current()?.rows ?? []).map((r) => r.id)));
    $("clientOut").replaceChildren();
    lastRows = "";
    render();
    pin();
  }
  function copyLast() {
    const t = visibleRows().findLast((r) => r.role === "assistant");
    void copy(t?.text ?? "");
  }
  const recentSkills: string[] = [];
  function canBrowse() {
    const s = current();
    return (
      canStart &&
      !!s &&
      (demo || s.info?.kind === "share") &&
      !s.lab &&
      s.access === "control" &&
      center.allowed() &&
      !offline
    );
  }
  const directory = createLookup(async (room) => {
    if (room !== selected || !canBrowse()) throw Error("view");
    const response = await send({ op: "command", room, tx: crypto.randomUUID(), line: "/skills" });
    if (!response?.directory) throw Error("profileUnavailable");
    return response.directory;
  });
  const shortMenu = shortcuts({
    view: book,
    allowed: canBrowse,
    change: manage,
    list: async () => (await directory.read(selected)).skills,
    select: (text) => {
      closeSkills();
      editorUI.fill(text, false);
    },
  });
  function closeSkills() {
    if (!$("clientOut").querySelector(".directory,.directory-wait")) return false;
    $("clientOut").replaceChildren();
    if (pinned) pin();
    return true;
  }
  function rememberSkill(name: string) {
    const last = recentSkills.indexOf(name);
    if (last >= 0) recentSkills.splice(last, 1);
    recentSkills.unshift(name);
    recentSkills.length = Math.min(recentSkills.length, 6);
  }
  function fillSkill(name: string, before?: () => void) {
    if (!canBrowse()) return errors.view;
    const value = skillCompletion(name, input.value, book().search);
    if (value === undefined) return msg("保留了原命令。请先处理输入框中的内容。");
    if (value.length > input.maxLength) return msg("草稿过长，请缩短后再选择技能。");
    before?.();
    closeSkills();
    rememberSkill(name);
    editorUI.fill(value, false);
    pin();
  }
  function useSkill(name: string) {
    const error = fillSkill(name);
    if (error) toast(error);
  }
  function canUseProjects() {
    return (
      canStart &&
      !offline &&
      center.allowed() &&
      (demo || (!!catalog.nativeNew && (catalog.version ?? 0) >= 11))
    );
  }
  const folders = projects({
    stage: (id, items) => files.stage(id, items),
    hasFiles: (id) => files.has(id) || submitted.has(id),
    current,
    demo,
    rooms: () => rooms,
    catalog: () => catalog,
    prepare: beforePanel,
    pick: openMacRecord,
    hub: (id) => workbench.hub({ id }),
    leaveHub: () => {
      if (workbench.inHub()) workbench.hide();
    },
    refreshHub: () => workbench.refreshHub(),
    choose,
    send: request,
    available: canUseProjects,
    launch: async (project, title, epoch) => {
      if (startLock || submitted.has(selected)) throw new Error("busy");
      startLock = true;
      render();
      try {
        const tx = crypto.randomUUID();
        const result = await request({ op: "project", id: project.id, title, tx, epoch });
        if (!result?.select || !center.allowed() || (!demo && epoch !== catalog.client?.epoch))
          throw Error("uncertain");
        workbench.launchFromHub("", project.id)?.(result.select);
        if (rooms.some((r) => r.id === result.select)) choose(result.select);
        else focused = result.select;
        return result.select as string;
      } finally {
        startLock = false;
        if (!$("shell").hidden) render();
      }
    },
  });
  const quoteAccess = {
    search: () => book().search,
    fill: (v: string) => editorUI.fill(v, false),
    allowed: () => !!current() && current()?.access === "control" && center.allowed() && !offline && canStart,
  };
  function questionSource(trigger: HTMLButtonElement) {
    if (!quoteAccess.allowed() || current()?.lab || (!demo && (catalog.version ?? 0) < 6)) return;
    const preview = trigger.closest("#refOutput") ? refs.diagramRow() : undefined;
    const id =
      preview?.id ??
      trigger.closest<HTMLElement>("#entries .line.assistant[data-row], #immersiveScroll article[data-row]")
        ?.dataset.row;
    if (!id) return;
    const row = visibleRows().find((entry) => entry.id === id);
    if (!row || (preview && row.text !== preview.text)) return;
    return diagramOrigin(trigger, row);
  }
  const closeDiagram = diagramViewer({
    canAsk: (trigger) => !!questionSource(trigger),
    ask(trigger, file, marks) {
      const origin = questionSource(trigger);
      if (!origin || !marks.length) return msg("原消息已不在可读记录中。");
      if (submitted.has(selected) || startLock || uncertain.has(selected))
        return msg("请先核对当前操作的回执。");
      const prior = input.value;
      if (/^\s*[/／!$^]/u.test(prior)) return msg("请先处理输入框里的命令。");
      const next = prior + (prior && !prior.endsWith("\n") ? "\n" : "") + diagramQuestion(origin, marks);
      if (next.length > input.maxLength) return msg("草稿太长，请先缩短。");
      const issue = files.stageDiagram(selected, file);
      if (issue) return issue;
      immediate = false;
      editorUI.fill(next, false);
    },
    staged() {
      article.close();
      refs.hide();
      input.focus({ preventScroll: true });
      toast(msg("标注图和问题已加入草稿，尚未发送。"));
    },
  });
  const replies = longReplies({
    current,
    peer: () => catalog.client,
    scope: () => reader.scope(current()),
    rows: compactRows,
    read: request,
    repaint(id, button, expanding) {
      const root = button.closest<HTMLElement>("#feed, #refScroll, #immersiveScroll");
      const focused = document.activeElement === button;
      const anchor = readAnchor(feed);
      const top = feed.scrollTop;
      // Expansion changes a row's height, not the amount already read.
      // Follow pixel offset inside that row, rather than its old percentage.
      if (root === feed || anchor?.id === id) {
        reader.releaseFirst();
        pinned = false;
      }
      render();
      if (!pinned && anchor) {
        if (anchor.id !== id) restoreAnchor(feed, anchor);
        else if (expanding) feed.scrollTop = top;
        else restoreAnchor(feed, { ...anchor, portion: 0 });
        $("jump").hidden = feed.scrollHeight - feed.scrollTop - feed.clientHeight < followThreshold;
        layout.keep();
      }
      if (focused && root?.isConnected) {
        const target = root.querySelector<HTMLElement>(`[data-reply-more="${CSS.escape(id)}"]`);
        (target ?? root).focus({ preventScroll: true });
      }
    },
  });
  const article = immersive({
    current: () => selected,
    rows: visibleRows,
    more: replies.control,
    font: () => font,
    setFont: (value) => {
      font = value;
      prefs(true);
    },
    jump: jumpRow,
    closeDiagram,
  });
  const messages = messageActions({
    ...quoteAccess,
    current: () => selected,
    visible: visibleRows,
    prepare: beforePanel,
    select: (id: string) => navigation.outline("", { id }),
    read: article.open,
    canSave: () => !!reader.scope(current()),
    has: (id) => marks.has(id),
    bookmark: (row) => {
      const original = compactRows().find((r) => r.id === row.id);
      if (original) void marks.add(original);
    },
  });
  const queueUI = turns({
    current,
    catalog: () => catalog,
    offline: () => offline,
    prepare: beforePanel,
    send: request,
  });
  const inquiry = questions({
    current,
    rooms: () => rooms,
    catalog: () => catalog,
    offline: () => offline,
    prepare: beforePanel,
    send: request,
  });
  const quick = quickSkills({
    search: () => book().search,
    room: () => selected,
    allowed: canBrowse,
    load: (room, refresh) => directory.read(room, refresh),
    recent: recentSkills,
    favorites: () => book().favorites,
    choose: fillSkill,
    change: manage,
    tools: () => void command("/skills", true),
    shortcuts: () => void shortMenu.open(),
    prepare: beforePanel,
  });
  $("dockSkills").onclick = quick.open;
  $("quickInfo").onclick = () => {
    info.close();
    quick.open();
  };
  async function browseSkills(raw: string, filter: string, preserve: boolean) {
    if (!center.allowed()) return center.open();
    if (offline) return toast(msg("正在重连 Mac，请稍后重试。"));
    if (!canBrowse()) return toast(errors.view);
    if (filter.length > 80 || /[\r\n]/.test(filter)) return toast(msg("请输入 80 字以内的单行关键词。"));
    $("toast").hidden = true;
    const room = selected;
    if (!preserve) {
      remember(raw);
      enter();
    }
    beforePanel();
    const target = $("clientOut"),
      head = line({ id: "local", role: "command", at: Date.now(), text: raw });
    const pending = el("p", "directory-wait", msg("正在读取技能…"));
    pending.setAttribute("role", "status");
    target.replaceChildren(head, pending);
    pin();
    try {
      const data = await directory.read(room);
      if (!pending.isConnected || selected !== room) return;
      if (!canBrowse()) {
        target.replaceChildren();
        return;
      }
      const panel = directoryView(data, filter, {
        search: book().search,
        choose: useSkill,
        close: closeSkills,
        recent: recentSkills,
        favorites: () => book().favorites,
        favorite: (skill, value) => manage({ kind: "favorite", skill, value }),
        shortcuts: () => void shortMenu.open(),
        demo,
        resize: () => {
          if (pinned) pin();
          const field = document.activeElement;
          if (field?.matches(".skill-filter")) {
            const r = field.getBoundingClientRect(),
              f = feed.getBoundingClientRect();
            const first = $("clientOut")
              .querySelector(".directory-item,.directory-empty")
              ?.getBoundingClientRect();
            const bottom = Math.min(
              f.bottom,
              (visualViewport?.height ?? innerHeight) + (visualViewport?.offsetTop ?? 0),
            );
            // When a short keyboard frame arrives WebKit can scroll to the
            // field alone. Leave a complete first result under it for a tap.
            const room = r.top - f.top - 2;
            if (room < 0) feed.scrollTop += room;
            else if ((first?.bottom ?? r.bottom) > bottom - 4)
              feed.scrollTop += Math.min(room, (first?.bottom ?? r.bottom) - bottom + 4);
          }
        },
      });
      pending.replaceWith(panel);
      if (pinned) pin();
    } catch (e) {
      if (!pending.isConnected || selected !== room) return;
      pending.textContent = errors[errorCode(e)] || msg("未能读取技能。");
      const retry = el("button", "retry-skills", msg("重试"));
      retry.type = "button";
      retry.onclick = () => void browseSkills(raw, filter, true);
      pending.append(retry);
      if (pinned) pin();
    }
  }
  const editorUI = editor({
    current,
    models: () => models.get(selected) || [],
    command: (line) =>
      command(
        line,
        !!input.value.trim() &&
          (!/^[/／]/.test(input.value.trimStart()) || (line === "/skills" && input.value.trim() !== line)) &&
          /^[/／]/.test(line.trimStart()),
      ),
    attached: () => files.has(selected),
    send: () => void deliver(immediate ? "steer" : "followUp"),
    resize,
    scopes: () => canStart,
    canReturn: () => workbench.canReturn(),
    canAdvance: () => workbench.canAdvance(),
    canListUnread: () => !offline && center.allowed() && !book().shortcuts.some((t) => t.alias === "unread"),
    canQuote: quoteAccess.allowed,
    control: () => !offline && center.allowed(),
    demo,
    projects: canUseProjects,
    version: () => catalog.version ?? 0,
    voice: () => !offline && !!currentGrant(),
    nativeNew: () => !!catalog.nativeNew,
    canBrowse,
    closeSkills,
    recentSkills,
    book,
    skillNames: async () => (await directory.read(selected)).skills,
    archive: () => catalog.archive || [],
    desktop: () => catalog.desktop,
    relay: () => catalog.relay,
    rooms: () => rooms,
    history,
    draft,
    stop: () => {
      if (current()?.working) void deliver("stop");
    },
    copy: copyLast,
    find: () => find(""),
    cls: clearScreen,
  });
  function beforePanel() {
    editorUI.dismiss();
    input.blur();
    if ($("drawer").classList.contains("open")) drawer(false);
  }
  const activeHost = () =>
    demo
      ? msg("本地演示")
      : siteName(activeSite) || (activeSite ? new URL(activeSite).hostname : location.hostname);
  function currentGrant() {
    const room = current(),
      client = catalog.client;
    if (!canStart || !room || room.lab || room.access !== "control" || !client?.control) return;
    const scope = demo ? "demo-" + room.id : catalog.library?.reviewScopes?.[room.id]?.id;
    if (scope) return { room: room.id, scope, epoch: client.epoch };
  }
  function grantKey() {
    const grant = currentGrant();
    return grant
      ? JSON.stringify([
          activeSite,
          catalog.client?.id,
          grant.room,
          grant.scope,
          grant.epoch,
          current()?.historyRevision ?? 0,
        ])
      : "";
  }
  const consumption = usageCenter({
    current,
    demo,
    host: activeHost,
    available: () => demo || (catalog.version ?? 0) >= usageVersion,
    grant: () => (offline ? "" : grantKey()),
    async read(kind, refresh, signal) {
      const grant = currentGrant();
      if (offline || !grant) throw Error("stale");
      return request({ op: "usage", kind, ...grant, refresh }, signal);
    },
  });
  const speech = voiceComposer({
    demo,
    currentHost: activeHost,
    grant: grantKey,
    place: () => roomRef(current()) || selected,
    supported: () => !!catalog.voice && !demo,
    needsUpdate: () => (catalog.version ?? 0) < able.finish,
    online: () => !offline,
    async transcribe(pcm, signal) {
      const grant = currentGrant(),
        owner = grantKey();
      if (!grant || !catalog.voice || demo || (catalog.version ?? 0) < able.finish)
        throw Error("voiceChanged");
      if (offline) throw Error("offline");
      return transcribeVoice(pcm, grant, signal, request, () => !offline && owner === grantKey());
    },
    insert(text) {
      // A draft stays on this device. It needs neither a connection nor control.
      if (startLock || submitted.has(selected) || uncertain.has(selected) || files.busy(selected))
        return msg("请先核对当前操作的回执。");
      let combined: string;
      try {
        combined = appendDictation(input.value, text, input.maxLength);
      } catch (error) {
        if (errorCode(error) === "voiceLong") return msg("加入后超过 2,000 字，请缩短转写内容。");
        if (errorCode(error) === "voiceCommand") return msg("语音只能加入普通消息。请先处理命令或文件引用。");
        return msg("请核对转写文字。");
      }
      immediate = false;
      editorUI.reset();
      fillDraft(combined);
      toast(msg("语音已加入草稿，尚未发送。"));
    },
  });
  function dismissPrivate() {
    consumption.close();
    speech.leave();
  }
  function openPrivate(name: "usage" | "voice") {
    if (!current()) return toast(msg("请先选择会话"));
    if (name === "voice" && (!currentGrant() || offline))
      return toast(offline ? msg("请先重新连接。") : errors.view);
    if (info.open) info.close();
    beforePanel();
    if (name === "voice") speech.open();
    else consumption.open();
  }
  $("usageInfo").onclick = () => openPrivate("usage");
  $("voiceInfo").onclick = $("voiceKey").onclick = () => openPrivate("voice");
  const older = scrollback({
    current,
    catalog: () => catalog,
    rooms: () => rooms,
    online: () => !offline,
    hidden: (id) => cleared.has(id),
    send: request,
    unpin: () => {
      pinned = false;
    },
    paint: () => {
      lastRows = "";
      render();
    },
    keep: () => layout.keep(),
  });
  function compactRows() {
    const selectedRoom = current();
    const hidden = cleared.get(selected);
    const page = older.rows(selectedRoom);
    const rows = hidden ? page.filter((row) => !hidden.has(row.id)) : page;
    return selectedRoom?.lab ? rows.map(testRoomLine) : rows;
  }
  function visibleRows(): Room["rows"] {
    return replies.project(compactRows());
  }
  function jumpRow(row: { id: string }, block?: number) {
    reader.releaseFirst();
    const n = Array.from($("entries").querySelectorAll<HTMLElement>(".line[data-row]")).find(
      (item) => item.dataset.row === row.id,
    );
    if (!n) return toast(msg("该内容已不在当前可见记录中"));
    reader.arrive();
    revealMatch(n);
    const target =
      block === undefined ? n : (n.querySelectorAll<HTMLElement>(".codebox, .table-scroll")[block] ?? n);
    pinned = false;
    feed.scrollTop += target.getBoundingClientRect().top - feed.getBoundingClientRect().top - 8;
    layout.keep();
    n.classList.add("located");
    window.setTimeout(() => n.classList.remove("located"), 1500);
  }
  const cover = new ResizeObserver(([entry]) => {
    const menuHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
    feed.style.setProperty("--cover-feed", Math.ceil(menuHeight) + "px");
  });
  cover.observe($("menu"), { box: "border-box" });
  const layout = viewport({
    pinned: () => pinned,
    pin,
    reflow: resize,
    closeDrawer: () => drawer(false),
    alignFirst: (): boolean => reader.alignFirst(),
  });
  const navigation = conversationNavigation({
    quote: quoteAccess,
    dismiss: () => editorUI.dismiss(),
    rows: visibleRows,
    load: older.load,
    unpin: () => {
      reader.releaseFirst();
      pinned = false;
    },
    keep: () => layout.keep(),
    pin: () => {
      reader.dismiss();
      pin();
    },
  });
  const { find, closeFind } = navigation;
  function openReading(kind: "reader" | "artifacts", query = "") {
    if (!current()) return toast(msg("请先选择会话"));
    if (offline) return toast(msg("请先重新连接。"));
    if (info.open) info.close();
    beforePanel();
    if (kind === "reader") article.open();
    else refs.collection(query);
  }
  $("readerInfo").onclick = () => openReading("reader");
  $("artifactsInfo").onclick = () => openReading("artifacts");
  $("outlineInfo").onclick = () => {
    info.close();
    navigation.outline();
  };
  const reader = reading({
    demo,
    rooms: () => rooms,
    badges: (counts) => {
      if (counts.size === unread.size && [...counts].every(([id, n]) => unread.get(id) === n)) return;
      unread.clear();
      for (const [id, n] of counts) unread.set(id, n);
      if (!$("shell").hidden) showList();
    },
    current,
    catalog: () => catalog,
    rows: compactRows,
    online: () => !offline,
    pinned: () => pinned,
    hidden: (id) => cleared.has(id),
    keep: () => layout.keep(),
    locate: older.locate,
    count: older.count,
    prepare: () => {
      editorUI.dismiss();
      navigation.reset();
    },
    latest: pin,
    setPosition: () => {
      pinned = false;
      $("jump").hidden = false;
    },
  });
  const marks = bookmarks({
    demo,
    reader,
    current,
    rooms: () => rooms,
    catalog: () => catalog,
    rows: compactRows,
    choose,
    before: beforePanel,
    quote: (id) => navigation.outline("", { id }),
    resume: resumeRef,
  });
  const trace = timeline({
    current,
    allowed: quoteAccess.allowed,
    catalog: () => catalog,
    send: request,
    dismiss: beforePanel,
    preview: (f) => refs.file(f),
    center: () => center.open(),
    demo,
  });
  $("dockBooks").onclick = () => marks.show();
  $("bookInfo").onclick = () => {
    info.close();
    marks.show();
  };
  function resumeRef(ref: string) {
    const attached = rooms.find((r) => roomRef(r) === ref);
    if (attached) return choose(attached.id);
    if (ref.startsWith("w:")) return void command("/resume " + ref.slice(2), true);
    const entry = catalog.desktop?.find((r) => "m:" + r.key === ref);
    if (entry) return openMacRecord(entry);
    toast(msg("会话当前不可接续，请刷新列表。"));
  }
  const refs = reference({
    choose,
    rooms: () => rooms,
    current,
    rows: visibleRows,
    command: send,
    jump: jumpRow,
    more: older.more,
    earlier: older.load,
    continuation: replies.control,
    blocked: () => offline || startLock || submitted.has(selected),
    layout,
    send: request,
    demo,
    resume: resumeRef,
    forget: (id) => manage({ kind: "forgetTask", id }),
    insert: (text) => {
      if (!current() || current()?.access !== "control" || offline || !center.allowed()) return;
      const draft = input.value;
      if (draft.includes(text)) return toast(msg("内容已在草稿里。"));
      if (/^\s*[/／!$^]/.test(draft) && !skillDraft(draft, book().search))
        return toast(msg("请先处理输入框里的命令。"));
      const v = draft + (draft ? "\n" : "") + text;
      if (v.length > input.maxLength) return toast(msg("草稿太长，请先缩短。"));
      editorUI.fill(
        v +
          ((text.startsWith("【引用") || text.startsWith("[Quote")) && v.length < input.maxLength
            ? "\n"
            : ""),
        false,
      );
    },
    allowed: () => center.allowed() && !offline,
    catalog: () => catalog,
    leaveMenu: () => {
      editorUI.dismiss();
      input.blur();
    },
    leaveReading: () => dismissReading(),
  });
  $("reviewInfo").onclick = () => {
    info.close();
    refs.review.open();
  };
  $("viewFiles").onclick = () => {
    info.close();
    refs.files();
  };
  let onlyManaged = false;
  let browseMac = false,
    fetchingMac = false;
  function shortDate(t: number) {
    const date = new Date(t),
      now = new Date();
    const digits = (n: number) => String(n).padStart(2, "0");
    if (date.getFullYear() !== now.getFullYear())
      return digits(date.getFullYear() % 100) + "/" + digits(date.getMonth() + 1);
    return date.toDateString() === now.toDateString()
      ? digits(date.getHours()) + ":" + digits(date.getMinutes())
      : digits(date.getMonth() + 1) + "/" + digits(date.getDate());
  }
  const dateFor = (n: number) =>
    n
      ? new Intl.DateTimeFormat(uiLocale(), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(n)
      : "";

  function filterList() {
    const query = filter.value.trim().toLocaleLowerCase();
    for (const group of ["rooms", "archive", "desktopRows"]) {
      for (const item of $(group).querySelectorAll<HTMLElement>(".room")) {
        item.hidden =
          !!query &&
          !((item.textContent || "") + " " + (item.dataset.search || "")).toLocaleLowerCase().includes(query);
      }
    }
    const old = $("archive").querySelectorAll(".room:not([hidden])").length;
    const now = $("rooms").querySelectorAll(".room:not([hidden])").length;
    const mac = $("desktopRows").querySelectorAll(".room:not([hidden])").length;
    $("noRoom").hidden = !(query && (browseMac ? !mac : !old && !now));
    $("archiveTitle").hidden = !old;
    $("roomCount").textContent = String(now);
  }
  function listMode(mac: boolean, reset = true) {
    browseMac = !!(mac && catalog.desktop);
    if (!browseMac && onlyManaged) {
      onlyManaged = false;
      desktopRows();
    }
    $("sourceSwitch").hidden = !catalog.desktop;
    $("dockMac").setAttribute("aria-pressed", String(browseMac));
    $("pocketTab").setAttribute("aria-pressed", String(!browseMac));
    $("macTab").setAttribute("aria-pressed", String(browseMac));
    $("pocketRooms").hidden = browseMac;
    $("macRooms").hidden = !browseMac;
    $("newSide").hidden = browseMac || !canStart;
    $("filterBar").hidden =
      !browseMac && rooms.length + (catalog.archive ?? []).filter((i) => !i.active).length < 2;
    if (reset || $("filterBar").hidden) filter.value = "";
    filter.placeholder = browseMac ? msg("名称、项目或编号") : msg("搜索会话");
    if (reset) $("roomScroll").scrollTop = 0;
    $("dockMac").hidden = !catalog.desktop;
    $("dockCopy").hidden = !!catalog.desktop;
    filterList();
  }
  async function refreshMac() {
    if (!catalog.desktop || demo || offline || fetchingMac) return;
    fetchingMac = true;
    const btn = $<HTMLButtonElement>("refreshMac");
    btn.disabled = true;
    try {
      await send({ op: "command", room: selected, tx: crypto.randomUUID(), line: "/mac" });
      if (onlyManaged) void loadUsage();
    } catch {
      toast(msg("Mac 列表刷新失败。"));
    } finally {
      fetchingMac = false;
      btn.disabled = false;
    }
  }
  const sharing = shareGuide({
    catalog: () => catalog,
    rooms: () => rooms,
    online: () => !offline,
    check: (epoch) => request({ op: "shareCheck", epoch }),
    select: choose,
  });
  function showShare() {
    beforePanel();
    sharing.show();
    pin();
  }
  function openMac() {
    if (!catalog.desktop) return showShare();
    editorUI.dismiss();
    input.blur();
    listMode(true);
    if (!layout.hasRail()) drawer(true);
    void refreshMac();
  }
  $("pocketTab").onclick = () => listMode(false);
  $("macTab").onclick = $("dockMac").onclick = openMac;
  $("refreshMac").onclick = () => void refreshMac();
  $("manualShare").onclick = () => {
    if ($("drawer").classList.contains("open")) drawer(false);
    void command("/attach", true);
  };
  const peek = $<HTMLDialogElement>("historyPreview"),
    proceed = $<HTMLButtonElement>("continueHistory");
  let pendingKey = "",
    pendingToken = "";
  async function previewHistory(record: MacRecord) {
    if (!center.allowed()) return center.open();
    if (offline || startLock || peek.open) return;
    beforePanel();
    pendingKey = record.key;
    pendingToken = "";
    $("historyName").textContent = record.alias;
    $("historyProject").textContent = record.project + msg(" · 历史预览");
    const list = $("historyLines");
    list.replaceChildren(el("p", "waiting-list", msg("正在读取最近的对话…")));
    proceed.disabled = true;
    peek.showModal();
    $("dismissHistory").focus({ preventScroll: true });
    try {
      const res = await send({ op: "preview", key: record.key });
      if (!peek.open || pendingKey !== record.key || !center.allowed()) return;
      if (!res?.token || !res.entry || res.entry.key !== record.key || !Array.isArray(res.preview))
        throw Error("stale");
      pendingToken = res.token;
      const rows = res.preview.map((e) => {
        const line = el("div", "historyLine");
        line.append(
          el("b", e.role === "mac" ? "host" : "agent", e.role === "mac" ? msg("Mac").toLowerCase() : "omp"),
          el("span", "", e.text),
        );
        return line;
      });
      list.replaceChildren(...rows);
      if (!rows.length) list.append(el("p", "waiting-list", msg("暂无可预览的文字。")));
      list.scrollTop = list.scrollHeight;
      proceed.disabled = false;
    } catch (e) {
      if (peek.open && pendingKey === record.key)
        list.replaceChildren(
          el("p", "waiting-list", errors[errorCode(e)] || msg("记录状态变化，请刷新列表。")),
        );
    }
  }
  $("dismissHistory").onclick = () => peek.close();
  peek.addEventListener("close", () => {
    if (!peek.open) {
      pendingKey = "";
      pendingToken = "";
      $("historyLines").replaceChildren();
      $("historyName").textContent = $("historyProject").textContent = "";
    }
  });
  proceed.onclick = () => {
    if (!pendingKey || proceed.disabled || startLock || offline) return;
    const key = pendingKey,
      token = pendingToken;
    proceed.disabled = true;
    peek.close();
    const visit = workbench.launchFromHub(key);
    void command("/mac " + key, true, token, visit);
  };
  let parking: { key: string; token: string; alias: string } | undefined;
  function exitAction(room?: Room, record?: MacRecord) {
    const key = room?.info?.macKey ?? record?.key,
      token = room?.info?.windowId ?? record?.windowId;
    const alias = room?.alias ?? record?.alias ?? "";
    if (!canStart || (!room && !token)) return;
    const b = el("button", "quickExit" + (token ? " park" : ""));
    b.type = "button";
    b.title = token ? msg("关闭 Pocket 后台窗口") : msg("退出这条会话");
    b.setAttribute("aria-label", b.title + " · " + alias);
    b.append(glyph("x"));
    b.onclick = () => {
      $<HTMLDialogElement>("recent").close();
      beginExit(room, token && key ? { key, token, alias } : undefined);
    };
    return b;
  }

  function openMacRecord(entry: MacRecord) {
    const live = rooms.find((r) => r.info?.macKey === entry.key);
    if (live) {
      workbench.launchFromHub(entry.key)?.(live.id);
      choose(live.id);
      return;
    }
    const item = catalog.desktop?.find((d) => d.key === entry.key);
    if (!item) return toast(errors.macNotFound);
    if (item.state === "missing") return toast(errors.macMissing);
    if (item.state === "unverified") {
      void refreshMac();
      return toast(msg("刚才未能核对写入状态。正在刷新，请确认后再选。"));
    }
    if (item.state === "held") {
      if ($("drawer").classList.contains("open")) drawer(false);
      void command("/attach", true);
      return;
    }
    if (item.state === "saved") return void previewHistory(item);
    void command("/mac " + item.key, true, "", workbench.launchFromHub(item.key));
  }
  const switcher = recent({
    context: () => ({
      rooms,
      selected,
      catalog,
      drafts,
      unread,
      finished,
      canStart,
      offline,
      locked: startLock || submitted.has(selected),
    }),
    choose,
    firstUnread: reader.first,
    openUnread: (id) => {
      const room = rooms.find((r) => r.id === id);
      if (!room || !reader.scope(room) || !unread.has(id)) return;
      if (id !== selected) choose(id);
      void reader.unread(true);
    },
    mac: openMacRecord,
    exitAction,
    hasFiles: (id) => files.has(id),
    resume: (short) => void command("/resume " + short, true),
    create: () => void command("/new", true),
    refresh: refreshMac,
    beforeOpen: beforePanel,
    manage,
    send: request,
    locate: (term) => {
      find(term);
      $<HTMLInputElement>("query").blur();
    },
    canManage: () => center.allowed() && (!!catalog.library || demo),
    demo,
  });
  let usage = new Map<string, import("../src/mac-windows.ts").WindowUsage>();
  let usageRequest = 0;
  async function loadUsage() {
    const gen = ++usageRequest,
      epoch = catalog.client?.epoch;
    if (
      !onlyManaged ||
      offline ||
      !center.allowed() ||
      demo ||
      epoch === undefined ||
      (catalog.version ?? 0) < 11
    )
      return;
    try {
      const result = (await request({ op: "windows", epoch })) as {
        windows: import("../src/mac-windows.ts").WindowUsage[];
      };
      if (
        gen !== usageRequest ||
        !onlyManaged ||
        !center.allowed() ||
        epoch !== catalog.client?.epoch ||
        offline
      )
        return;
      usage = new Map(result.windows.map((x) => [x.token, x]));
      desktopRows();
      filterList();
    } catch {
      if (gen === usageRequest && onlyManaged) toast(msg("暂时无法核对后台状态，请刷新。"));
    }
  }
  $("managedOnly").onclick = () => {
    onlyManaged = !onlyManaged;
    usage.clear();
    void loadUsage();
    filter.value = "";
    desktopRows();
    filterList();
    $("roomScroll").scrollTop = 0;
  };
  function desktopRows() {
    const cards = catalog.desktop ?? [];
    const connected = rooms.filter((s) => s.info?.macKey);
    const all = [
      ...connected.map((s) => ({
        key: s.info!.macKey!,
        alias: s.alias,
        project: s.info?.project || msg("Mac"),
        state: s.access === "view" ? ("view" as const) : ("live" as const),
        last: 0,
        windowId: s.info?.windowId,
      })),
      ...cards
        .filter(
          (row) =>
            (!book().marks["m:" + row.key]?.archived || !!row.windowId) &&
            !connected.some((s) => s.info?.macKey === row.key),
        )
        .sort(
          (a, b) =>
            Number(!!book().marks["m:" + b.key]?.pinned) - Number(!!book().marks["m:" + a.key]?.pinned),
        ),
    ];
    const live = all.filter((i) => i.state === "live" || i.state === "view").length;
    $("macCount").textContent = String(live);
    $("macCount").title = msg("在线（含 Pocket 后台），不含历史记录");
    $("macCount").setAttribute("aria-label", quantity(live, " 条在线会话"));
    const managed = all.filter((row) => !!row.windowId);
    if (!managed.length) onlyManaged = false;
    $("managedOnly").hidden = !managed.length;
    $("managedOnly").setAttribute("aria-pressed", String(onlyManaged));
    $("managedOnly").title = onlyManaged ? msg("显示全部 Mac 会话") : msg("仅看由 Pocket 启动的窗口");
    $("managedCount").textContent = String(managed.length);
    const history = all.filter((row) => row.state === "saved" || row.state === "missing").length;
    const other = all.length - live - history;
    $("macSummary").textContent =
      live + msg(" 在线 · ") + history + msg(" 历史") + (other ? " · " + other + msg(" 待核对") : "");
    const list = (onlyManaged ? managed : all).map((entry) => {
      const b = el("button", "room mac-record");
      const active = connected.find((r) => r.info?.macKey === entry.key);
      b.dataset.state = entry.state;
      b.dataset.search = entry.key + " " + entry.project;
      b.setAttribute("aria-current", String(!!active && active.id === selected));
      const label = el("span", "room-data"),
        meta = el("span", "room-detail");
      const stamp =
        entry.state === "saved"
          ? entry.alias.startsWith(entry.project + " ·")
            ? "#" + entry.key
            : dateFor(entry.last)
          : entry.windowId
            ? msg("Pocket 后台")
            : desktopState[entry.state];
      meta.textContent = stamp + (entry.alias.startsWith(entry.project + " ·") ? "" : " · " + entry.project);
      label.append(el("b", "", displayTitle(book().marks["m:" + entry.key], entry.alias)), meta);
      if (onlyManaged && entry.windowId && usage.has(entry.windowId) && center.allowed() && !offline) {
        const row = usage.get(entry.windowId)!;
        const state = active?.waiting ? "waiting" : active?.working ? "busy" : row.state;
        const text = {
          busy: msg("运行中"),
          waiting: (active && waitWord(active)) || stateWord("waiting"),
          attached: msg("Mac 已接入"),
          active: msg("当前使用"),
          protected: msg("保留中"),
          idle:
            msg("空闲 ") +
            Math.floor(row.idleMs / 60000) +
            msg("分") +
            Math.floor((row.idleMs / 1000) % 60) +
            msg("秒"),
        }[state];
        const hint = el(
          "span",
          "room-detail resource-use",
          text + (row.memoryMB ? " · " + row.memoryMB + " MB" : ""),
        );
        hint.title = msg("上次刷新时，OMP 主进程的驻留内存");
        label.append(hint);
      }
      b.append(
        glyph(
          entry.state === "saved"
            ? "clock"
            : entry.state === "live"
              ? "pc"
              : entry.state === "view"
                ? "eye"
                : "lock",
        ),
        label,
      );
      b.title = entry.project + " · " + entry.key + " · " + desktopState[entry.state];
      b.onclick = () => openMacRecord(entry);
      const exit = exitAction(active, entry);
      if (!exit) return b;
      const cell = el("div", "room-wrap");
      cell.append(b, exit);
      return cell;
    });
    $("desktopRows").replaceChildren(...list);
    if (!list.length) $("desktopRows").append(el("p", "waiting-list", msg("暂无 Mac 记录")));
  }
  filter.oninput = filterList;
  filter.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      filter.value = "";
      filterList();
    } else if (e.key === "Enter" && !e.isComposing)
      $(browseMac ? "desktopRows" : "pocketRooms")
        .querySelector<HTMLButtonElement>(".room:not([hidden])")
        ?.click();
  };
  function showList() {
    const key = JSON.stringify([
      selected,
      rooms.map((r) => [r.id, r.alias, state(r), unread.get(r.id), finished.has(r.id)]),
      catalog.client?.control,
      catalog.client?.epoch,
      catalog.catalogId ?? [catalog.archive, catalog.desktop],
      offline,
      startLock,
      submitted.has(selected),
    ]);
    if (key === lastList) return;
    lastList = key;
    const list = rooms
      .slice()
      .sort((a, b) => Number(!!book().marks[roomRef(b)]?.pinned) - Number(!!book().marks[roomRef(a)]?.pinned))
      .map((r) => {
        const row = el("div", "room-wrap");
        const button = el("button", "room");
        button.setAttribute("aria-current", String(r.id === selected));
        button.classList.toggle("held", !!waitWord(r));
        const source =
          r.access === "view"
            ? msg("只读")
            : r.lab
              ? msg("测试")
              : r.info?.windowId
                ? msg("后台")
                : roomKind(r) === "share"
                  ? msg("Mac")
                  : "";
        const label = el("b", "", displayTitle(book().marks[roomRef(r)], testRoomLabel(r)));
        const status = el("span", "room-detail");
        status.append(
          el("span", "room-origin", source),
          el("span", "room-state", state(r)),
          el("span", "room-id", "#" + stamp(r)),
        );
        const dot = el(
          "i",
          waitsFor(r) ? "attention" : r.working ? "running" : unread.has(r.id) ? "unread" : "normal",
        );
        dot.setAttribute("aria-hidden", "true");
        const txt = el("span", "room-data");
        txt.append(label, status);
        button.append(dot, txt);
        const count = unread.get(r.id);
        if (count && r.id !== selected) {
          const badge = el("span", "message-count", String(count));
          badge.setAttribute("aria-hidden", "true");
          button.append(badge);
        }
        button.setAttribute(
          "aria-label",
          [label.textContent, source, state(r), stamp(r), count ? count + msg(" 条新消息") : ""]
            .filter(Boolean)
            .join(" · "),
        );
        button.onclick = () => choose(r.id);
        row.append(button);
        const exit = exitAction(r);
        if (exit) row.append(exit);
        return row;
      });
    $("rooms").replaceChildren(...list);
    if (!list.length) $("rooms").append(el("p", "waiting-list", msg("暂无在线会话")));
    const archived =
      catalog.archive
        ?.filter((r) => !r.active && !book().marks["w:" + r.short]?.archived)
        .sort(
          (a, b) =>
            Number(!!book().marks["w:" + b.short]?.pinned) - Number(!!book().marks["w:" + a.short]?.pinned),
        ) ?? [];
    $("archive").replaceChildren(
      ...archived.map((r) => {
        const b = el("button", "room"),
          d = el("span", "room-data");
        d.append(
          el("b", "", displayTitle(book().marks["w:" + r.short], r.alias)),
          el("span", "room-detail", "#" + r.short + " · " + shortDate(r.last)),
        );
        b.append(glyph("clock"), d);
        b.onclick = () => void command("/resume " + r.short, true);
        return b;
      }),
    );
    const waiting = rooms.filter((r) => waitsFor(r) && r.id !== selected).length;
    let total = 0;
    for (const [id, n] of unread) if (id !== selected) total += n;
    const action = waiting ? waiting + msg(" 待处理") : finished.size ? finished.size + msg(" 已结束") : "";
    const messages = total ? total + msg(" 条新消息") : "";
    const label = [action, messages].filter(Boolean).join(" · ");
    $("unread").hidden = !label;
    $("unread").textContent = total ? (total > 99 ? "99+" : String(total)) : "";
    $("unread").setAttribute("aria-hidden", "true");
    $("openDrawer").setAttribute("aria-label", [msg("切换会话"), label].filter(Boolean).join(" · "));
    const showUnread = $("showUnread");
    showUnread.hidden = !unread.size || offline;
    const allCount = total + (unread.get(selected) ?? 0);
    showUnread.querySelector("b")!.textContent = String(allCount);
    showUnread.setAttribute("aria-label", msg("查看未读会话") + " · " + allCount + msg(" 条新消息"));
    const button = $("recentOpen");
    button.querySelector("i")!.hidden = !label;
    button.querySelector("span")!.textContent = action || messages || msg("最近");
    button.title = label ? msg("最近会话 · ") + label : msg("最近会话");
    button.setAttribute("aria-label", button.title);
    if ($("activityStatus").textContent !== label) $("activityStatus").textContent = label;
    const title = (label ? label + " · " : "") + "OMP Pocket";
    if (document.title !== title) document.title = title;
    switcher.draw();
    desktopRows();
    listMode(browseMac, false);
    const single = String(rooms.length + archived.length <= 1);
    if ($("shell").dataset.single !== single) {
      $("shell").dataset.single = single;
      layout.schedule();
    }
    if ($("filterBar").hidden) filter.value = "";
    filterList();
  }
  function render(fresh = false) {
    const opening = $("shell").hidden;
    $("shell").hidden = false;
    $("gate").hidden = true;
    const s = current(),
      kind = s ? roomKind(s) : "home",
      read = !center.allowed() || s?.access === "view";
    const canAdd = center.allowed() && canStart && !offline && !startLock;
    const native = !!catalog.nativeNew;
    const make = native ? msg("新建 Mac 原生会话") : msg("新建隔离工作会话");
    $("newLabel").textContent = native ? msg("新建 Mac 会话") : msg("新建会话");
    $("newHint").textContent = native ? msg("本机技能和 MCP · 沿用 Mac 权限") : msg("独立目录 · YOLO");
    $("newSideLabel").textContent = native ? msg("新建 Mac") : msg("新建");
    $("startIsolated").hidden = $("isolatedInfo").hidden = !native;
    $("quickInfo").hidden = $("dockSkills").hidden = $("skillsInfo").hidden = !canBrowse();
    if (offline || !center.allowed()) {
      usage.clear();
      usageRequest++;
    }
    $("startMac").hidden = !catalog.desktop && !!catalog.relay;
    $("startShare").hidden = !!catalog.desktop || !catalog.relay;
    sharing.sync();
    folders.sync();
    messages.sync();
    $("entries").classList.toggle("no-reply", !!read || offline || !canStart);
    quick.update();
    if (canBrowse())
      $("clientOut").querySelector<ReturnType<typeof directoryView>>(".directory")?.syncStars();
    if (!center.allowed() && peek.open) peek.close();
    $("viewFiles").hidden = !s;
    if (!canBrowse()) {
      if ($<HTMLDialogElement>("shortcuts").open) shortMenu.close();
      $("menuSkills").hidden = true;
      directory.clear();
      if ($("clientOut").querySelector(".directory,.directory-wait")) $("clientOut").replaceChildren();
      if ($("menu").classList.contains("skill-options")) editorUI.dismiss();
    }
    $<HTMLButtonElement>("isolatedInfo").disabled = !canAdd;
    for (const id of ["create", "quickNew"]) {
      $(id).setAttribute("aria-label", make);
      $(id).title = make;
    }
    $("name").textContent = s ? displayTitle(book().marks[roomRef(s)], testRoomLabel(s)) : "OMP Pocket";
    $("macDot").className = offline ? "offline" : "";
    $("workspace").dataset.kind = kind;
    const words = offline ? msg("重连中") : s ? state(s) : msg("Mac 在线"),
      left = (!offline && s?.leftover) || 0,
      behind = !!left && words === quantity(left, " 项后台任务在运行");
    // The header of a phone has room for a few letters. The whole sentence is the title.
    $("hostState").textContent = !behind
      ? words
      : isEnglish()
        ? left + " in background"
        : "后台 " + left + " 项";
    $("hostState").title = words;
    $("hostState").classList.toggle("held", !!s && !offline && !!waitWord(s));
    $("hostState").classList.toggle("left", behind);
    $("source").textContent = demo
      ? msg("离线演示")
      : offline
        ? msg("Mac 离线")
        : lab
          ? msg("隔离测试")
          : msg("Mac 在线");
    $("promptPath").textContent = "";
    $("promptPath").hidden = true;
    $("shortId").textContent = s ? "#" + stamp(s) : "";
    $("mode").hidden = !s;
    $("dot").className = offline ? "idle" : s?.waiting ? "wait" : s?.working ? "busy" : "";
    $("mode").textContent = !s
      ? ""
      : read
        ? msg("只读")
        : s.lab
          ? "LAB · YOLO"
          : s.info?.yolo || (demo && kind === "workspace")
            ? native
              ? msg("隔离 · YOLO")
              : "YOLO"
            : msg("Mac").toUpperCase();
    $("mode").className = read
      ? "readonly"
      : s?.lab
        ? "test"
        : s?.info?.yolo || (demo && kind === "workspace")
          ? "yolo"
          : "inherited";
    $("mode").title = kind === "share" ? msg("执行权限跟随 Mac 原会话") : msg("当前会话权限");
    const badge = $("mode"),
      shortMode = badge.textContent?.split(" · ");
    badge.classList.toggle("long-mode", !!shortMode && shortMode.length > 1);
    badge.dataset.compact = shortMode?.at(-1) ?? "";
    for (const id of ["create", "newSide"]) {
      $(id).hidden = !canStart || (id === "newSide" && browseMac);
      $<HTMLButtonElement>(id).disabled = !canAdd;
    }
    showList();
    const plan = s && catalog.finishClose?.[s.id];
    const later = finishChoice(s);
    $("traceFinish").hidden = !later;
    const choice = plan ? msg("管理自动关闭") : msg("本轮成功后关闭后台");
    if (later) $("traceFinish").querySelector("span")!.textContent = choice;
    if (info.open) exitLabel(s);
    if (leaveRoom.open) reviewLeave();
    $("composer").hidden = !canStart && (!s || read);
    $("keys").hidden = $("composer").hidden;
    // OMP waits for a background job: it can still be stopped or written to.
    const parked = !!s?.background && !s.resumes;
    $("busyActions").hidden = !s?.working || parked || read || offline;
    $("queue").parentElement!.hidden = !!s?.waiting;
    if (!s?.working || parked || s.waiting) immediate = false;
    $("shell").classList.toggle("in-turn", !!s?.working);
    $("shell").classList.toggle("has-input", !!(s?.pending || s?.queue));
    $("queue").setAttribute("aria-pressed", String(!immediate));
    $("steer").setAttribute("aria-pressed", String(immediate));
    $<HTMLButtonElement>("stop").disabled = !!s?.stopping || submitted.has(selected);
    input.placeholder = offline
      ? msg("离线 · 草稿保留")
      : startLock
        ? msg("正在打开会话…")
        : !s
          ? msg("/new 或 /command")
          : read
            ? msg("只读 · /command")
            : s.waiting
              ? s.question && center.allowed()
                ? s.question.sent
                  ? msg("等待 Mac 确认")
                  : msg("请点击上方回答")
                : msg("等待 Mac 处理")
              : unconfirmed(s)
                ? msg("等待原会话确认")
                : canQueueMore(s) && !immediate
                  ? (s.queue?.paused ? msg("加入暂停队列") : msg("加入队列")) +
                    " · " +
                    s.queue?.items.length +
                    "/" +
                    maxHeld
                  : s.working
                    ? immediate
                      ? msg("补充当前任务")
                      : msg("输入下一轮消息")
                    : msg("消息或 / 命令");
    $("receipt").hidden = !s?.lab || !proof;
    $("receipt").textContent = proof ? msg("文件已核验 · ") + proof : "";
    $("probe").textContent = proof ? msg("再次写入") : msg("测试 YOLO 写入");
    $("model").textContent = s?.info?.model || (!s ? "" : s.lab ? "echo-test" : msg("Mac"));
    $("effort").textContent = s?.info?.effort || "";
    const tokens = s?.info?.tokens,
      capacity = s?.info?.window;
    const known = !!capacity && tokens !== undefined;
    $("usage").textContent = capacity
      ? (known ? compactNumber(tokens) : "—") + "/" + compactNumber(capacity)
      : msg("用量");
    $("usage").title = known
      ? msg("上下文 ") +
        tokens.toLocaleString(uiLocale()) +
        " / " +
        capacity.toLocaleString(uiLocale()) +
        " tokens"
      : msg("用量中心");
    $("usageKey").hidden = $("usageInfo").hidden = !s;
    $("usageKey").setAttribute("aria-label", msg("用量中心") + (known ? " · " + $("usage").title : ""));
    $("voiceInfo").hidden = offline || !currentGrant();
    $("voiceKey").hidden = $("voiceInfo").hidden || (!demo && !catalog.voice);
    consumption.sync();
    speech.sync();
    const load = known ? Math.min(100, (100 * tokens) / capacity) : 0;
    $("meter").style.width = load + "%";
    $("meter").className = load >= 88 ? "hot" : load >= 70 ? "warm" : "";
    $("modelKey").title = s?.info?.model || msg("命令列表");
    // The physical status strip accepts paint, but the system receives its taps.
    // Keep this a text-only readout. The actual buttons stay below the strip.
    $("stripSource").textContent = $("source").textContent;
    $("stripModel").textContent = $("model").textContent;
    $("stripEffort").textContent = $("effort").textContent;
    $("stripUsage").textContent = $("usage").textContent;
    $("deviceStrip").style.setProperty("--progress", load + "%");
    $("hint").textContent = demo
      ? msg("演示")
      : s?.info?.lastMs
        ? (s.info.lastMs / 1000).toFixed(1) + "s"
        : "";
    queueUI.sync();
    const canAnswer = inquiry.sync();
    const banner = offline
      ? msg("网络中断，正在重连。草稿保留在本页。")
      : resuming && !s
        ? msg("正在恢复之前的会话…")
        : s?.waiting && !canAnswer
          ? s.now?.approve
            ? approvalLine(s.now.approve.tool, s.now.approve.doing) + msg("。请到 Mac 上核对命令后再批准。")
            : s.info?.macKey
              ? msg("请在 Mac 原窗口处理。后台会话可用 omp-pocket mac 查看。")
              : msg("原会话等待交互，请在 Mac 处理。")
          : "";
    $("banner").hidden = !banner;
    $("banner").textContent = banner;
    older.sync();
    const rows = visibleRows();
    const empty = !s || (!rows.length && !s.working && !s.pending);
    $("empty").hidden = !empty;
    $("welcomeMark").hidden = !!s;
    $("starters").hidden = !!s || !canStart;
    const away = closed(),
      coming = s?.rest !== undefined;
    const emptyTitle = $("empty").querySelector("strong")!;
    const emptyHelp = $("empty").querySelector("p")!;
    emptyTitle.textContent = coming
      ? msg("读取记录…")
      : s
        ? cleared.has(s.id)
          ? msg("已清屏")
          : kind === "share"
            ? msg("已接入 Mac")
            : ""
        : away
          ? away.title
          : canStart
            ? ""
            : msg("暂无共享会话");
    emptyTitle.hidden = !emptyTitle.textContent;
    emptyHelp.textContent = away
      ? away.help
      : coming
        ? ""
        : s?.info?.macKey
          ? s.access === "view"
            ? msg("此 Mac 会话只读。")
            : msg("输入任务，或用 /skills 查看本机技能。")
          : kind === "share"
            ? msg("仅显示接入后的消息。")
            : s?.info?.kind === "workspace" && !demo
              ? msg("隔离工作区 · 不加载 Mac 技能。交接用 /handoff。")
              : !s && !canStart
                ? msg("请从 Mac 主动分享。")
                : "";
    emptyHelp.hidden = !emptyHelp.textContent;
    const key = JSON.stringify(rows.map((r) => (r.more ? r.id + ":" + r.text.length : r.id)));
    const changed = lastRows !== key;
    if (changed) {
      let open = expanded.get(selected);
      if (!open) expanded.set(selected, (open = new Set()));
      reconcile($("entries"), rows, open, fold, refs.pin, messages.open, replies.control);
      lastRows = key;
    }
    const peer = catalog.client;
    navigation.sync(
      JSON.stringify([selected, s?.access, peer?.id, peer?.epoch, peer?.control, offline]),
      changed,
      rows,
    );
    $("outlineInfo").hidden = !s;
    $("artifactsInfo").hidden = $("readerInfo").hidden = !s || offline;
    if (changed) article.sync();
    $("outlineFromFind").hidden = !s;
    const writing = s?.stream || "",
      said = writing ? undefined : s?.now?.said;
    // What OMP says between tools stays in place until the next sentence or the reply.
    const stream = said ? "\0" + s!.id + said.at : writing;
    if (lastStream !== stream) {
      if (said || lastStream.startsWith("\0")) $("stream").replaceChildren();
      if (said) {
        const note = line({ role: "assistant", id: "", at: said.at, text: said.text });
        note.querySelector(".text")!.append(el("small", "", msg("过程") + " " + hhmm(said.at)));
        $("stream").append(note);
      } else streamReply($("stream"), writing, changed && !writing ? $("entries").lastElementChild : null);
      lastStream = stream;
    }
    $("stream").hidden = !stream;
    $("stream").classList.toggle("said", !!said);
    const doing = activityLine(s?.now),
      // The step stays in view while OMP waits for a command it started.
      waits = !s?.now?.step && s?.background;
    $("progress").hidden = !s?.working || s.waiting || offline;
    $("progressLabel").textContent = s?.stopping
      ? msg("正在停止…")
      : waits
        ? s.resumes
          ? inBackground(s, waits)
            ? msg("OMP 在等：") + inBackground(s, waits)
            : msg("OMP 在等后台任务 · ") + quantity(waits, " 项")
          : msg("Mac 后台运行中 · ") + quantity(waits, " 项")
        : doing
          ? doing
          : s?.tool
            ? msg("执行 ") + (s.info?.executing || msg("工具")) + " …"
            : writing
              ? msg("正在生成回复")
              : msg("OMP 正在处理…");
    if (plan && !s?.stopping)
      $("progressLabel").textContent = msg("已设成功后关闭") + " · " + $("progressLabel").textContent;
    $("progressMore").textContent =
      waits || s?.stopping || s?.now?.retry || !(s?.background || s?.backgroundWork?.length)
        ? ""
        : " · " + msg("后台还在跑");
    const p = s?.pending,
      pk = (p ? p.id + p.status : "") + (s?.queue && !read ? "q" + s.queue.revision : "");
    if (lastPending !== pk) {
      $("pending").replaceChildren();
      if (p && (!s?.queue || p.status !== "queued") && p.text)
        $("pending").append(
          line(
            { role: "phone", id: p.id, text: p.text, at: p.at },
            p.status === "queued" ? msg("排队中") : p.status === "unknown" ? msg("待核对") : msg("发送中"),
          ),
        );
      if (s?.queue && !read) $("pending").append(queueUI.peek(s));
      lastPending = pk;
    }
    $("pending").hidden = !p?.text && !(s?.queue && !read);
    const statusCode = notices.get(selected);
    const notice = statusCode
      ? errors[statusCode] || errors.uncertain
      : noteLine(s?.notice, s?.until) ||
        (plan?.state === "settling"
          ? msg("本轮已完成。离开会话且没有草稿后，后台将关闭。可用 /close 取消。")
          : "");
    $("notice").hidden = !notice;
    $("notice").textContent = notice;
    const saved = s?.saved;
    $("saved").hidden = !saved || restored.has(saved.id);
    $("savedText").textContent = saved
      ? (saved.uncertain ? msg("送达待核对 · ") : msg("已撤下，未发送 · ")) + saved.text
      : "";
    $("restore").hidden = !!saved?.uncertain;
    answerShort();
    center.sync();
    reader.sync(changed, fresh);
    marks.sync(changed);
    trace.sync();
    vault.paint();
    refs.update(changed);
    workbench.sync();
    if (opening) layout.measure();
    resize();
  }
  function update(rs: Room[], test: boolean, verified: string | null = null, meta: Catalog = {}) {
    // WebKit may move the viewport before dispatching scroll. Check the offset
    // before changing the DOM, so a poll cannot take a reader back to the end.
    // A taller transcript alone is not evidence of an upward scroll.
    if (pinned && selected && feed.scrollTop < lastFeedTop && feed.clientHeight) syncFeedPosition();
    older.beforeSync(rs, meta, pinned);
    const previousClient = catalog.client;
    if (
      previousClient &&
      (!meta.client ||
        previousClient.id !== meta.client.id ||
        previousClient.epoch !== meta.client.epoch ||
        previousClient.control !== meta.client.control)
    ) {
      dismissReading();
      refs.clearResults();
      relay.cancel();
      files.clearSaved();
      if (leaveRoom.open) leaveRoom.close();
      // The list may contain a private excerpt or search query.
      switcher.reset();
      unread.clear();
      anchors.clear();
    }
    const old = current(),
      next = rs.find((r) => r.id === old?.id);
    if (
      old &&
      (old.access !== next?.access ||
        old.historyRevision !== next?.historyRevision ||
        catalog.library?.reviewScopes?.[old.id]?.id !== meta.library?.reviewScopes?.[old.id]?.id)
    ) {
      dismissReading();
      refs.clearResults();
    }
    if (old && next && old.historyRevision !== next.historyRevision) {
      reader.clear();
      anchors.delete(old.id);
      pinned = true;
    }
    const initialCount = rooms.length;
    const lost =
      old && !next && !old.lab && old.access === "control" && roomRef(old)
        ? {
            ref: roomRef(old),
            scope: catalog.library?.reviewScopes?.[old.id]?.id,
            draft: plainDraft(old),
          }
        : undefined;
    for (const r of rs) {
      const delivered = files.delivered(r);
      if (delivered !== undefined) {
        notices.delete(r.id);
        if (drafts.get(r.id) === delivered) {
          drafts.delete(r.id);
          vault.clear(r);
          if (r.id === selected && input.value === delivered) input.value = "";
        }
      }
      if (
        notices.get(r.id) === "uncertain" &&
        r.rows.some((x) => x.receipt && x.receipt === uncertain.get(r.id))
      ) {
        notices.delete(r.id);
        uncertain.delete(r.id);
      }
      const id = r.rest === undefined ? (r.rows.findLast(conversation)?.id ?? "") : latest.get(r.id);
      if (
        r.id === selected &&
        latest.has(r.id) &&
        latest.get(r.id) !== id &&
        id &&
        !pinned &&
        (!center.allowed() || r.lab || r.access !== "control")
      )
        $("jumpLabel").textContent = msg("新消息");
      // Save only transitions. A snapshot loaded on entry must never be
      // mistaken for a newly completed task, even on a reconnect.
      if (r.working || r.pending || r.waiting || r.stopping) {
        if (r.working) busyRooms.add(r.id);
        finished.delete(r.id);
      } else if (busyRooms.delete(r.id) && r.id !== selected) {
        finished.add(r.id);
      }
      if (id !== undefined) latest.set(r.id, id);
    }
    for (const id of latest.keys())
      if (!rs.some((r) => r.id === id)) {
        unread.delete(id);
        uncertain.delete(id);
        latest.delete(id);
        busyRooms.delete(id);
        finished.delete(id);
        anchors.delete(id);
        expanded.delete(id);
        files.drop(id);
        drafts.delete(id);
        selections.delete(id);
        historyMap.delete(id);
        models.delete(id);
      }
    // The session comes back under another id, or not at all. What was transcribed for it goes into its
    // draft while it still is the one on the page.
    if (current() && !rs.some((r) => r.id === selected)) {
      const before = input.value;
      // Typed since the connection was lost.
      if (resuming && lost) resuming.draft = lost.draft;
      speech.leave();
      const kept = resuming ?? lost;
      if (kept && input.value !== before && (kept.draft || !before))
        kept.draft = { value: input.value, selection: [input.value.length, input.value.length, "none"] };
    }
    proof = verified;
    rooms = rs;
    lab = test;
    offline = false;
    const previousSearch = catalog.library?.search?.skill;
    catalog = demo ? { ...meta, library: sandboxLibrary } : meta;
    if (meta.hostVersion && meta.hostVersion !== webVersion && meta.hostVersion !== notifiedVersion) {
      notifiedVersion = meta.hostVersion;
      otherVersion();
      toast(
        isEnglish()
          ? "Host version changed. Save your draft and reload."
          : "主机版本已变化，请保存草稿后刷新。",
      );
    }
    if (previousSearch !== catalog.library?.search?.skill) directory.clear();
    if (previousSearch && previousSearch !== catalog.library?.search?.skill) {
      closeSkills();
      shortMenu.close();
      quick.close();
      editorUI.dismiss();
      recentSkills.length = 0;
      // A list of projects that is open still names the skill.
      const again = $<HTMLButtonElement>("projectReload");
      if ($<HTMLDialogElement>("projectDialog").open && !again.hidden && !again.disabled) again.click();
      $("probeSearch").hidden = true;
      $("probeSearch").textContent = "";
      $("statusLines").replaceChildren();
    }
    vault.sync(meta.client?.id, rs);
    if (focused && rooms.some((r) => r.id === focused)) {
      const id = focused;
      focused = "";
      ready = true;
      choose(id);
      return;
    }
    // A verified channel renewal can precede a restored host's room list.
    // Never switch to a decoy room while the old workspace is reattaching.
    if (
      resuming &&
      (current() || !meta.client?.control || meta.client.id !== resuming.device || (!selected && input.value))
    )
      cancelResume();
    if (selected && !current()) {
      drafts.delete(selected);
      selections.delete(selected);
      notices.delete(selected);
      historyMap.delete(selected);
      input.value = "";
      if (!resuming) {
        gone = meta.client?.control ? lost : undefined;
        return choose("");
      }
    }
    // Pocket has started again in the meantime, and the OMP of that session is gone.
    if (resuming && meta.awaited?.some((a) => a.ref === resuming!.ref)) {
      gone = { ref: resuming.ref, scope: resuming.scope, draft: resuming.draft };
      return choose("");
    }
    if (resuming) {
      const target = resuming;
      const matches = rs.filter(
        (room) =>
          !room.lab &&
          room.access === "control" &&
          roomRef(room) === target.ref &&
          meta.library?.reviewScopes?.[room.id]?.id === target.scope,
      );
      if (matches.length === 1) {
        const room = matches[0];
        putBack(room, target.draft);
        return choose(room.id);
      }
      if (matches.length > 1) {
        cancelResume();
        toast(msg("未自动打开会话，请从列表中选择。"));
      }
      if (selected) return choose("", !!resuming);
      return render(true);
    }
    if (!ready) {
      ready = true;
      const stored = sessionStorageSafe("last");
      // A gateway upgrade rotates channel handles but keeps the selected OMP workspace.
      const target =
        rooms.find((x) => x.id === stored) ??
        rememberedRoom(catalog, rooms) ??
        ((gone = rememberedAway(catalog)) ? undefined : (rooms.find((x) => x.id === meta.selected) ?? rs[0]));
      if (target) {
        choose(target.id);
        return;
      }
    }
    if (gone && !selected) {
      const back = rs.filter(
        (r) =>
          roomRef(r) === gone!.ref &&
          r.access === "control" &&
          !r.lab &&
          meta.library?.reviewScopes?.[r.id]?.id === gone!.scope,
      );
      if (!meta.client?.control) gone = undefined;
      else if (back.length === 1 && !input.value && !startLock) {
        putBack(back[0], gone.draft);
        return choose(back[0].id);
      }
    }
    if (!selected && rs.length === 1 && initialCount === 0 && !input.value && !startLock && !closed())
      choose(rs[0].id);
    else render(true);
  }
  function sessionStorageSafe(key: string, val?: string) {
    try {
      if (val !== undefined) sessionStorage.setItem(scoped("opk-" + key), val);
      return sessionStorage.getItem(scoped("opk-" + key));
    } catch {
      return null;
    }
  }
  function errorCode(e: unknown) {
    return e instanceof Error ? e.message : "unknown";
  }
  async function deliver(action: Action, raw = action === "stop" ? "" : input.value, text = raw) {
    if (!center.allowed()) return center.open();
    const s = current();
    if (!s) {
      toast(msg("请用 /new 新建会话或输入 /resume"));
      return;
    }
    if (s.access !== "control") {
      toast(errors.view);
      return;
    }
    if (offline || submitted.has(s.id) || startLock) return;
    if (s.background && !s.resumes && action !== "followUp")
      return toast(msg("后台任务请在 Mac 的原生 OMP 中处理。"));
    if (action !== "stop" && files.has(s.id)) {
      if (s.working || s.waiting || s.stopping || s.pending || s.queue || action !== "followUp")
        return toast(msg("请等当前任务结束后发送附件。"));
      if (/^\s*[/／!$^]/.test(text)) return toast(msg("附件只能随普通消息或技能任务发送。"));
      const id = s.id;
      submitted.add(id);
      notices.delete(id);
      render();
      try {
        await files.post(id, text, crypto.randomUUID(), raw);
        if (drafts.get(id) === raw) vault.clear(s);
        if (drafts.get(id) === raw) drafts.delete(id);
        if (selected === id && input.value === raw) {
          if (raw.trim()) remember(raw);
          enter();
          reader.dismiss();
          pin();
          if (readAfterSend && layout.largeKeyboard()) input.blur();
        }
      } catch (e) {
        const code = errorCode(e);
        if (rooms.some((r) => r.id === id)) notices.set(id, Object.hasOwn(errors, code) ? code : "uncertain");
      } finally {
        submitted.delete(id);
        if (!$("shell").hidden) render();
      }
      return;
    }
    if (action === "followUp" && (s.queue?.items.length ?? 0) >= maxHeld) return toast(errors.queueFull);
    if (action !== "stop" && (!raw.trim() || s.waiting || s.stopping || sending(s))) {
      if (raw.trim())
        toast(
          s.waiting
            ? s.question
              ? msg("请先处理上方的问题。")
              : msg("请先在 Mac 上完成待处理操作。")
            : s.pending
              ? msg("已有排队消息，请等回执或先撤回。")
              : msg("正在停止本轮，草稿已保留。"),
        );
      return;
    }
    const tx = crypto.randomUUID();
    const pendingSave = action === "stop" ? undefined : vault.write(s, raw, tx);
    submitted.add(s.id);
    notices.delete(s.id);
    $("clientOut").replaceChildren();
    if (action !== "stop") {
      if (
        readAfterSend &&
        layout.largeKeyboard() &&
        action === "followUp" &&
        !s.working &&
        !raw.startsWith("/")
      )
        input.blur();
      remember(raw);
      enter();
      immediate = false;
      reader.dismiss();
      pin();
    }
    render();
    try {
      if (pendingSave) await pendingSave;
      await send({ op: "send", room: s.id, tx, action, text });
      if (action !== "stop") vault.acknowledge(s, tx);
    } catch (e) {
      const code = errorCode(e);
      const observed = rooms.find((x) => x.id === s.id)?.rows.some((x) => x.receipt === tx);
      if (action !== "stop") {
        if (!observed && (code === "uncertain" || code === "closed")) {
          uncertain.set(s.id, tx);
          vault.uncertain(s, tx, raw);
        } else vault.acknowledge(s, tx);
      }
      if (!observed) {
        notices.set(s.id, Object.hasOwn(errors, code) ? code : "uncertain");
        if (code !== "uncertain" && code !== "closed" && raw && !drafts.get(s.id)) {
          drafts.set(s.id, raw);
          void vault.write(s, raw);
          if (selected === s.id && !input.value) input.value = raw;
        }
      }
    } finally {
      submitted.delete(s.id);
      if (!$("shell").hidden) render();
    }
  }
  async function command(raw: string, preserve = false, confirmed = "", opened?: (room: string) => void) {
    let c = parseLine(expandPrivate(raw, canBrowse() ? book().search : undefined));
    // Keep pre-existing skill shortcuts usable. The session menu still opens each panel.
    if (c && (!c.spec || legacyShortcut(c.name)) && canBrowse()) {
      const alias = book().shortcuts.find((t) => t.alias === c?.name);
      if (alias) {
        const expanded = expandShortcut(alias, c.args);
        if (!c.args) {
          editorUI.fill(expanded, false);
          return;
        }
        c = parseLine(expanded);
      }
    }
    // Keep pre-existing personal /inbox shortcuts editable and callable.
    // The optional spelling only opens the panel when no shortcut matched.
    if (c && !c.spec && c.name === "inbox" && !c.args) c = parseLine("/tasks");
    if (!c?.spec) {
      message(msg("未知命令。输入 /command 查看命令表。"), true, raw);
      return;
    }
    const { name, args } = c,
      s = current(),
      room = selected;
    if (name === "usage" || name === "voice") {
      if (args && !(name === "usage" && args.toLowerCase() === "show")) return toast(errors.args);
      if (!s) return toast(msg("请先选择会话"));
      if (name === "voice" && (!currentGrant() || offline))
        return toast(offline ? msg("请先重新连接。") : errors.view);
      if (!preserve) enter();
      return openPrivate(name);
    }
    if (s && s.info?.kind !== "workspace" && args && (name === "model" || name === "effort"))
      return toast(msg("请在原 OMP 窗口切换模型或推理强度。"));
    if (
      args &&
      ["context", "tools", "stop", "cancel", "clear", "close", "fresh", "disconnect"].includes(name)
    )
      return toast(errors.args);
    if (["close", "handoff", "clear", "disconnect"].includes(name) && files.has(selected))
      return toast(msg("请先发送或移除草稿附件。"));
    if (name === "back" || name === "next") {
      if (args) {
        toast(isEnglish() ? "This navigation command takes no arguments." : "导航命令不需要参数。");
        return;
      }
      if (!preserve) enter();
      if (!workbench.canReturn())
        return toast(
          isEnglish() ? "Open an item from Home or Project hub first." : "请先从工作台或项目打开一条记录。",
        );
      if (name === "back") return workbench.returnToList();
      if (!workbench.canAdvance())
        return toast(
          isEnglish() ? "No more items in this visit. Use /back." : "这轮没有下一项了。用 /back 返回。",
        );
      return workbench.nextItem();
    }
    if (["home", "hosts", "recover", "relay", "agents", "team"].includes(name) && !args) {
      if (!preserve) enter();
      if (name === "relay") return void relay.open();
      if (name === "agents" || name === "team") return workbench.show("team");
      return workbench.show(name === "recover" ? "work" : name === "hosts" ? "hosts" : "home");
    }
    if (name === "close" && !args && s?.info?.macKey && s.info.windowId) {
      if (!center.allowed()) return center.open();
      if (!preserve) {
        remember(raw);
        enter();
      }
      beginExit(s);
      return;
    }
    if (name === "skill") {
      if (!s || s.lab || (!demo && s.info?.kind !== "share")) {
        message(
          catalog.nativeNew
            ? msg("此会话保持隔离。用 ＋ 或 /new 新建 Mac 会话，再发送技能任务。")
            : catalog.desktop
              ? msg("当前会话未加载 Mac 技能。请用 /mac 接入可写的原生 OMP 后重试。")
              : msg("仅主动分享") + " · /attach",
          true,
          raw,
        );
        return;
      }
      if (s.access !== "control") return toast(errors.view);
      if (!center.allowed()) return center.open();
      const req = skillRequest(name, args);
      if (!args) {
        editorUI.fill("/" + name + " ", name === "skill");
        return;
      }
      if (!req) return toast(msg("请输入技能名称，用 /skills 查看。"));
      if (!req.task) {
        editorUI.fill("/skill " + req.skill + " ", false);
        return;
      }
      if (req.text.length > 2000) return toast(msg("技能任务过长，请缩短后发送。"));
      if (demo) {
        if (!preserve) enter();
        message(msg("离线演示 · ") + req.skill + msg("，没有调用本机工具。"), false, raw);
        return;
      }
      rememberSkill(req.skill);
      return deliver(
        immediate ? "steer" : "followUp",
        input.value.trim() === raw ? input.value : raw,
        req.text,
      );
    }
    if (name === "skills" && s && !s.lab && (demo || s.info?.kind === "share"))
      return browseSkills(raw, args, preserve);
    if (name === "skills") {
      if (!preserve) enter();
      message(
        demo
          ? msg("演示模式不会访问本机技能。")
          : catalog.nativeNew
            ? msg("此会话保持隔离。用 ＋ 或 /new 新建 Mac 会话，或用 /mac 接续。")
            : catalog.desktop
              ? msg("当前会话未加载 Mac 技能和 MCP。用 /mac 接入原生 OMP 后再试。")
              : msg("仅主动分享") + " · /attach",
        false,
        raw,
      );
      return;
    }
    if (name === "hub") {
      if (!preserve) enter();
      return workbench.hub({ text: args, current: !args });
    }
    if (name === "materials") {
      if (!preserve) enter();
      return void folders.open(undefined, true);
    }
    if (name === "project") {
      if (!preserve) enter();
      return void folders.open();
    }
    if (name === "shortcut") {
      if (!center.allowed()) return center.open();
      if (!canBrowse()) return toast(msg("请先进入可控制的 Mac 原生会话。"));
      if (!preserve) enter();
      return void shortMenu.open();
    }
    if (name === "search") {
      if (!center.allowed()) return center.open();
      if (!preserve) enter();
      switcher.show(args, true, true);
      return;
    }
    if (name === "accept") {
      if (args) return toast(msg("输入 /accept 打开改稿验收。"));
      if (!preserve) enter();
      beforePanel();
      refs.review.accept();
      return;
    }
    if (name === "review") {
      if (args) return toast(msg("输入 /review 打开文件批注。"));
      if (!preserve) enter();
      beforePanel();
      refs.review.open();
      return;
    }
    if (
      name === "tasks" ||
      name === "get" ||
      name === "notify" ||
      name === "health" ||
      name === "resources"
    ) {
      if (name === "resources" && args) return toast(errors.args);
      if (!preserve) enter();
      center.open(name);
      return;
    }
    if (name === "reader" || name === "artifacts") {
      if (name === "reader" && args) return toast(errors.args);
      if (!preserve) enter();
      return openReading(name, args);
    }
    if (name === "recent" || name === "focus" || name === "changes") {
      if (!preserve) enter();
      if (name === "recent") switcher.show(args);
      if (name === "focus") toast(layout.toggleFocus() ? msg("专注模式已打开") : msg("已恢复常规布局"));
      if (name === "changes") {
        if (!s) return toast(msg("请先选择会话"));
        refs.codes(/^[/／]diff(?:\s|$)/i.test(raw.trim()) ? "diff" : "all");
      }
      return;
    }
    if (["pin", "split", "unpin", "viewport"].includes(name)) {
      if (!preserve) enter();
      if (name === "pin") refs.pinLatest();
      if (name === "unpin") refs.hide();
      if (name === "viewport")
        message([$("viewInfo").textContent, $("viewInfo").title].filter(Boolean).join("\n"), false, raw);
      if (name === "split") {
        if (args) refs.files();
        else refs.toggle();
      }
      return;
    }
    if (name === "mac" && (!args || !catalog.desktop)) {
      if (!preserve) enter();
      openMac();
      return;
    }
    if (name === "handoff") {
      if (args) return toast(errors.args);
      if (!preserve && /^[/／](?:handoff)$/i.test(input.value.trim())) enter();
      beginHandoff();
      return;
    }
    if (name === "command") {
      fillCommand(args);
      return;
    }
    if (name === "unread") {
      if (args.toLowerCase() === "all") {
        if (offline || !center.allowed()) return toast(offline ? msg("请先重新连接。") : errors.observer);
        if (!preserve) enter();
        switcher.showUnread();
        return;
      }
      if (args) return toast(errors.args);
      if (!quoteAccess.allowed() || current()?.lab)
        return toast(offline ? msg("请先重新连接。") : errors.view);
      if (!preserve) enter();
      await reader.unread();
      return;
    }
    if (name === "bookmarks" || name === "progress") {
      if (offline || !center.allowed()) return toast(offline ? msg("请先重新连接。") : errors.observer);
      if (name === "progress" && args) return toast(errors.args);
      if (!preserve) enter();
      if (name === "bookmarks") marks.show(args);
      else trace.open();
      return;
    }
    if (name === "outline" || name === "quote") {
      if (name === "quote" && !quoteAccess.allowed())
        return toast(offline ? msg("请先重新连接。") : errors.view);
      if (!preserve) enter();
      navigation.outline(args, name === "quote" ? {} : undefined);
      return;
    }
    if (name === "find") {
      if (!preserve) enter();
      find(args);
      return;
    }
    if (name === "resume" && !args) {
      if (!preserve) enter();
      editorUI.sessions();
      return;
    }
    if (name === "history") {
      const rows = history();
      if (!preserve) enter();
      editorUI.show(
        msg("历史"),
        rows.map((t) => ({ name: t.slice(0, 65), desc: msg("填入"), value: t, kind: "fill", long: true })),
        true,
        msg("暂无历史输入"),
      );
      return;
    }
    if (name === "copy") {
      if (!preserve) enter();
      copyLast();
      return;
    }
    if (name === "cls") {
      if (!preserve) enter();
      clearScreen();
      return;
    }
    if (name === "disconnect") {
      if (!preserve) enter();
      leave();
      return;
    }
    if (name === "attach") {
      if (!preserve) enter();
      if (!catalog.relay)
        return message(
          msg("在 Mac 的 OMP 中使用本机分享地址。离线或测试界面不会接管电脑。"),
          false,
          "/attach",
        );
      return showShare();
    }
    if (name === "font" || name === "time" || name === "wrap") {
      if (name === "font") {
        const next = Number(args);
        if (args && (!Number.isInteger(next) || next < 11 || next > 18)) {
          toast(msg("字号范围为 11 到 18"));
          return;
        }
        if (args) font = next;
        toast(msg("字号 ") + font + "px");
      } else document.body.classList.toggle(name === "time" ? "times" : "wrap");
      if (!preserve) enter();
      prefs(name === "font" && !!args);
      return;
    }
    if (name === "queue" && !args && (catalog.version ?? 0) >= 13) {
      if (!preserve) enter();
      queueUI.open();
      return;
    }
    if (name === "stop" || name === "queue" || name === "steer") {
      if (name === "stop") {
        if (!s?.working) {
          toast(errors.idle);
          return;
        }
        enter();
        await deliver("stop");
        return;
      }
      if (!args) {
        toast(msg("请在命令后输入消息"));
        return;
      }
      if (/^[/／]/.test(args)) {
        toast(msg("命令不能排成普通消息"));
        return;
      }
      await deliver(name === "queue" ? "followUp" : "steer", args);
      return;
    }
    if (!confirmed && args && (name === "mac" || name === "resume")) {
      const key = args.toLowerCase(),
        saved = catalog.desktop?.filter(
          (item) => item.state === "saved" && (item.key === key || item.key.startsWith(key + "-")),
        );
      if (saved?.length === 1 && !(name === "resume" && catalog.archive?.some((r) => r.short === key))) {
        if (!preserve) enter();
        await previewHistory(saved[0]);
        return;
      }
    }
    if (name === "mac" && args) {
      const open = rooms.find((r) => r.info?.macKey === args);
      if (open) {
        if (!preserve) enter();
        choose(open.id);
        return;
      }
    }
    if (name === "resume" && args) {
      const target = rooms.find((r) => r.id === args || stamp(r) === args);
      if (target) {
        if (!preserve && input.value.trim().startsWith("/")) enter();
        choose(target.id);
        return;
      }
    }
    if (!s && !["new", "isolated", "resume", "lab", "mac"].includes(name)) {
      toast(msg("先选择会话，或执行 /new"));
      return;
    }
    if (name === "proof" || name === "slow") {
      if (!s?.lab) return toast(errors.lab);
      await deliver("followUp", name === "proof" ? testWrite : testSlow);
      return;
    }
    if (c.spec.hint.startsWith("<") && !args) {
      editorUI.fill("/" + name + " ", false);
      return;
    }
    if (!canStart) {
      if (s && ["model", "session", "effort", "context", "tools"].includes(name) && !args) {
        if (!preserve) enter();
        message(
          [
            s.alias,
            s.info?.model,
            s.info?.effort,
            s.info?.window ? (s.info.tokens ?? "—") + " / " + s.info.window + " tokens" : "",
            s.lab ? msg("write · 隔离测试") : msg("Mac 共享"),
          ]
            .filter(Boolean)
            .join("\n"),
          false,
          raw,
        );
        return;
      }
      toast(errors.host);
      return;
    }
    if (offline || startLock || submitted.has(selected)) return;
    if (!center.allowed()) return center.open();
    const start = ["new", "isolated", "resume", "lab", "close", "mac"].includes(name);
    if (!preserve) {
      remember(raw);
      enter();
    }
    if ($("drawer").classList.contains("open")) drawer(false);
    submitted.add(room);
    notices.delete(room);
    startLock = start;
    message(
      name === "close"
        ? msg("正在退出会话…")
        : name === "mac"
          ? msg("正在接入 Mac…")
          : start
            ? msg("正在切换会话…")
            : msg("执行中…"),
      false,
      raw,
    );
    render();
    try {
      const result = await send({
        op: "command",
        room,
        tx: crypto.randomUUID(),
        line: raw,
        ...(name === "new" && catalog.nativeNew ? { native: true as const } : {}),
        ...(confirmed ? { confirm: confirmed } : {}),
      });
      if (result?.select !== undefined) {
        if (name === "close") {
          // Retire this exact grant immediately. A tap arriving before the next
          // poll must never reselect an already detached guest.
          rooms = rooms.filter((r) => r.id !== room);
          toast(msg("已退出当前会话"));
        }
        opened?.(result.select);
        focused = result.select;
        if (!focused || rooms.some((r) => r.id === focused)) {
          const target = focused;
          focused = "";
          choose(target);
        }
      }
      if (room === selected) {
        $("clientOut").replaceChildren();
        if (result?.text) message(result.text, false, raw);
        if (result?.options?.length && name === "model" && !args) {
          models.set(room, result.options);
          editorUI.fill("/model ", false);
          editorUI.models();
        }
        pin();
      }
    } catch (e) {
      const code = errorCode(e);
      if (room === selected) message(errors[code] || errors.uncertain, true, raw);
    } finally {
      startLock = false;
      submitted.delete(room);
      if (!$("shell").hidden) render();
    }
  }
  function fillCommand(filter = "") {
    editorUI.fill(filter ? "/command " + filter : "/", false);
    editorUI.list(filter, true);
  }
  $("sessionMeta").onclick = () => $("openInfo").click();
  $("sessionMeta").onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      $("openInfo").click();
    }
  };
  $("dockCopy").onclick = copyLast;
  $("dockCommand").onpointerdown = (e) => e.preventDefault();
  $("dockCommand").onclick = () => {
    if (editorUI.open) {
      editorUI.dismiss();
      return;
    }
    // Touch browsing should not summon a keyboard just to tap /context.
    if (input.value.trim() && !/^[/／]/.test(input.value.trimStart())) {
      const ids = [
        "context",
        "usage",
        "voice",
        "session",
        "tools",
        "recent",
        "changes",
        "focus",
        "history",
        "resume",
        "viewport",
        "copy",
        "wrap",
        "time",
        "pin",
        "split",
        "unpin",
      ];
      const available = editorUI.getCommands();
      const options = ids.flatMap((key) => {
        const cmd = available.find((c) => c.name === key);
        return cmd
          ? [
              {
                name: "/" + cmd.name,
                value: "/" + cmd.name,
                desc: editorUI.describe(cmd),
                kind: "run" as const,
              },
            ]
          : [];
      });
      if (!offline && center.allowed() && !book().shortcuts.some((t) => t.alias === "unread")) {
        options.splice(1, 0, {
          name: "/unread all",
          desc: msg("查看未读会话"),
          value: "/unread all",
          kind: "run",
        });
      }
      editorUI.show(msg("保留草稿"), options, true);
    } else editorUI.list(input.value.trim().slice(1), true);
    resize();
  };
  $("probe").onclick = () => void deliver("followUp", testWrite);
  $("slow").onclick = () => void deliver("followUp", testSlow);
  $("restore").onclick = () => {
    const saved = current()?.saved;
    if (!saved || saved.uncertain || input.value) return;
    restored.add(saved.id);
    editorUI.fill(saved.text, false);
    render();
  };
  $("queue").onclick = () => {
    immediate = false;
    render();
  };
  $("steer").onclick = () => {
    immediate = true;
    render();
  };
  $("stop").onclick = () => void deliver("stop");
  $("foldSessions").onclick = () => drawer(true);
  $("foldNext").onclick = pin;
  $("foldFind").onclick = () => find("");
  $("foldPin").onclick = () => refs.pinLatest();
  $("miniKeys").onpointerdown = (e) => e.preventDefault();
  $("miniKeys").onclick = () => {
    input.focus({ preventScroll: true });
    layout.toggleKeys();
  };
  $("copyReply").onclick = () => {
    info.close();
    copyLast();
  };
  $("kbdDown").onpointerdown = (e) => e.preventDefault();
  document.addEventListener("keydown", (e) => {
    if (
      e.key.toLowerCase() !== "k" ||
      !(e.ctrlKey || e.metaKey) ||
      document.querySelector("dialog[open]") ||
      $("shell").hidden
    )
      return;
    e.preventDefault();
    switcher.show("", true);
  });
  feed.onscroll = syncFeedPosition;
  $("openDrawer").onclick = () => {
    if (layout.hasRail() && $("shell").classList.contains("book")) {
      if (!$("filterBar").hidden) filter.focus({ preventScroll: true });
      else $("newSide").focus({ preventScroll: true });
      return;
    }
    if (!layout.toggleDock()) drawer(true);
  };
  $("modelKey").onclick = () => {
    if (input.value) {
      $("openInfo").click();
      return;
    }
    if (current()) void command("/model", true);
    else fillCommand();
  };
  $("usageKey").onclick = () => openPrivate("usage");
  $("closeDrawer").onclick = $("scrim").onclick = () => drawer(false);
  for (const b of document.querySelectorAll<HTMLElement>("[data-start]"))
    b.onclick = () => void command(b.dataset.start!, true);
  $("create").onclick = $("newSide").onclick = () => void command("/new", true);
  $("isolatedInfo").onclick = () => {
    info.close();
    void command("/isolated", true);
  };
  $("skillsInfo").onclick = () => {
    info.close();
    void command("/skills", true);
  };
  function beginHandoff() {
    const s = current();
    if (!s || s.info?.kind !== "workspace" || demo || !daily)
      return toast(msg("仅手机新建的工作会话可以交接。"));
    if (input.value.trim() || files.has(selected)) return toast(msg("请先处理输入框中的草稿。"));
    if (s.working || s.waiting || s.pending || s.queue || s.stopping || submitted.has(s.id))
      return toast(errors.busy);
    if (info.open) info.close();
    input.blur();
    editorUI.dismiss();
    const short = stamp(s),
      resume = "/resume " + short;
    $("handoffTitle").textContent = msg("交给 Mac 继续");
    $("handoffText").textContent = msg("暂停「") + s.alias + msg("」的手机控制，记录和文件保留。");
    $("handoffCode").querySelector("code")!.textContent = resume;
    $("handoffCode").onclick = () => void copy(resume);
    const confirm = $<HTMLButtonElement>("confirmHandoff");
    confirm.disabled = false;
    confirm.textContent = msg("交给 Mac");
    confirm.onclick = async () => {
      if (current()?.id !== s.id || input.value.trim() || offline || startLock || submitted.has(s.id))
        return handoff.close();
      confirm.disabled = true;
      submitted.add(s.id);
      startLock = true;
      try {
        const reply = await send({ op: "command", room: s.id, tx: crypto.randomUUID(), line: "/handoff" });
        if (reply?.status !== "handoff") throw Error("unknown");
        if (!handoff.open) return;
        $("handoffTitle").textContent = msg("可以在 Mac 继续");
        $("handoffText").textContent = (isEnglish() ? "“" : "「") + s.alias + msg("」已保存，点按复制命令。");
        confirm.textContent = msg("完成");
        confirm.onclick = () => handoff.close();
      } catch (e) {
        $("handoffText").textContent = errors[errorCode(e)] || errors.uncertain;
        confirm.textContent = msg("返回");
        confirm.onclick = () => handoff.close();
      } finally {
        confirm.disabled = false;
        startLock = false;
        submitted.delete(s.id);
        if (!$("shell").hidden) render();
      }
    };
    handoff.showModal();
  }
  $("handoffBtn").onclick = beginHandoff;
  $("copyResume").onclick = () => {
    const s = current();
    if (s) void copy("/resume " + stamp(s));
  };
  $("cancelHandoff").onclick = () => handoff.close();
  const finishButton = $<HTMLButtonElement>("finishClose");
  let finishStart = 0,
    changingFinish = false;
  function finishChoice(room?: Room) {
    if (
      !room ||
      !room.info?.windowId ||
      !room.info.macKey ||
      room.access !== "control" ||
      room.lab ||
      !catalog.client?.control ||
      (catalog.version ?? 0) < able.finish ||
      demo ||
      offline
    )
      return;
    const plan = catalog.finishClose?.[room.id];
    if (plan) return { start: plan.start, enabled: false };
    if (
      !room.working ||
      !room.progress?.start ||
      room.waiting ||
      room.pending ||
      room.stopping ||
      room.queue ||
      room.saved
    )
      return;
    return { start: room.progress.start, enabled: true };
  }
  function exitLabel(r?: Room) {
    const choice = finishChoice(r);
    $("exitLabel").textContent = choice
      ? choice.enabled
        ? msg("本轮成功后关闭后台")
        : msg("管理自动关闭")
      : r?.info?.windowId
        ? msg("关闭会话和后台")
        : r?.info?.kind === "share"
          ? msg("仅断开手机")
          : msg("退出当前会话");
  }
  function canSchedule(r: Room) {
    return (
      !startLock &&
      !submitted.has(r.id) &&
      !uncertain.has(r.id) &&
      !files.has(r.id) &&
      !(r.id === selected ? input.value : drafts.get(r.id))?.trim() &&
      !refs.holds(r.id) &&
      !inquiry.hasDraft(r) &&
      !vault.reserved(r)
    );
  }
  $("traceFinish").onclick = () => {
    const room = current();
    if (!room || !finishChoice(room)) return;
    $<HTMLDialogElement>("traceSheet").close();
    beginExit(room);
  };
  finishButton.onclick = async () => {
    const room = rooms.find((r) => r.id === closingId),
      choice = finishChoice(room),
      client = catalog.client;
    if (
      !leaveRoom.open ||
      changingFinish ||
      !room ||
      !client ||
      !choice ||
      !parking ||
      !finishStart ||
      choice.start !== finishStart ||
      parking.token !== room.info?.windowId ||
      (choice.enabled && !canSchedule(room))
    )
      return;
    changingFinish = true;
    const epoch = client.epoch;
    reviewLeave();
    try {
      const response = await request({
        op: "finishClose",
        room: room.id,
        token: parking.token,
        epoch,
        ...choice,
      });
      if (!catalog.client?.control || catalog.client.epoch !== epoch || catalog.client.id !== client.id)
        return;
      if (response?.enabled !== choice.enabled) throw Error("uncertain");
      if (leaveRoom.open && closingId === room.id) leaveRoom.close();
      toast(
        choice.enabled ? msg("已设置。本轮成功后，离开会话即可自动关闭后台。") : msg("已取消本轮自动关闭。"),
      );
    } catch (e) {
      if (leaveRoom.open && closingId === room.id) leaveRoom.close();
      const code = errorCode(e);
      toast(
        code === "busy"
          ? msg("请先处理草稿、排队任务或上传，再试一次。")
          : msg("设置未确认。请重新打开 /close 核对。"),
      );
    } finally {
      changingFinish = false;
      if (leaveRoom.open) reviewLeave();
    }
  };
  // A window without a phone link tells only when asked to close.
  const endsWork = (room?: Room) => !!room?.leftover || (!!parking && keptFor === parking.token);
  // When work or a run ends, the buttons of the open dialog change places. A tap on its way to
  // the one that keeps the window must not close it, so closing waits until the eye has caught up.
  let turned = 0;
  // The dialog is tied to the room that opened it. Refresh its guards when
  // activity on the Mac changes, and check the target once more at confirmation.
  function reviewLeave() {
    const focused = document.activeElement;
    const room = rooms.find((r) => r.id === closingId);
    const valid = parking
      ? room?.info?.windowId === parking.token ||
        catalog.desktop?.some((d) => d.key === parking!.key && d.windowId === parking!.token)
      : !!room;
    if (!valid || !canStart) {
      leaveRoom.close();
      return false;
    }
    const blocked = !center.allowed()
      ? msg("请先连接电脑。")
      : offline
        ? msg("连接恢复后再操作。")
        : closingId &&
            ((closingId === selected ? input.value : drafts.get(closingId))?.trim() || files.has(closingId))
          ? msg("输入框中还有未发送的草稿，请先处理。")
          : room?.waiting
            ? room.question
              ? msg("请先回答当前问题，再关闭会话。")
              : msg("请先在 Mac 处理待确认事项。")
            : room?.working || room?.stopping || room?.tool || room?.background
              ? msg("任务仍在运行，结束后可退出。切换会话不会中断任务。")
              : room?.queue
                ? msg("请先处理待发队列。")
                : room?.pending || startLock || submitted.has(closingId)
                  ? msg("请等待当前操作完成。")
                  : "";
    const stops = !!parking && !blocked && endsWork(room),
      behind = room?.leftover ? inBackground(room, room.leftover, 60) : "";
    const detail = parking
      ? stops
        ? (!room?.leftover
            ? msg("还有后台任务在运行")
            : behind
              ? msg("后台还在运行：") + behind
              : quantity(room.leftover, " 项后台任务在运行")) + msg("。关窗会一起停掉，历史和文件保留。")
        : msg("关闭此会话和 Pocket 启动的 Mac 后台窗口。历史和文件保留，可稍后继续。")
      : demo
        ? msg("只退出这条演示会话。刷新演示可恢复。")
        : room?.lab
          ? msg("这将结束临时测试，其他会话不受影响。")
          : room && roomKind(room) === "share"
            ? msg("仅退出手机端，Mac 上的 OMP 继续运行。")
            : msg("聊天记录和工作文件会保留，以后可用 /resume 恢复。");
    $("leaveTitle").textContent = parking
      ? msg("关闭后台窗口")
      : closingId === selected
        ? msg("退出当前会话")
        : msg("退出会话");
    $("leaveText").textContent =
      (isEnglish() ? "“" : "「") +
      (room?.alias ?? parking?.alias ?? "") +
      (isEnglish() ? "” — " : "」") +
      (blocked || detail);
    if (room && refs.review.holds(room.id))
      $("leaveText").textContent += msg(" 退出后需重新打开原会话才能继续批注。");
    const option = finishChoice(room);
    // The dialog can be open before the task that was just sent has begun.
    if (option?.enabled && !finishStart) finishStart = option.start;
    const offer = option && option.start === finishStart && parking?.token === room?.info?.windowId;
    $("finishOption").hidden = !offer;
    if (offer && room && option) {
      const held = option.enabled && !canSchedule(room);
      $("finishHint").textContent = held
        ? msg("请先处理草稿、排队任务或上传，再试一次。")
        : option.enabled
          ? msg(
              "仅限本轮。退出页面或切换会话后，等任务成功、结果已保存且没有草稿时关闭。失败或停止不会触发。",
            )
          : catalog.finishClose?.[closingId]?.leftover
            ? msg("本轮已完成，后台任务还在运行。等它结束、OMP 汇报后自动关闭。")
            : msg("已设置本轮成功后关闭。正在查看、有草稿或等待审批时会保留。取消不影响常规空闲回收。");
      finishButton.disabled = held || changingFinish;
      finishButton.toggleAttribute("data-cancel", !option.enabled);
      finishButton.textContent = changingFinish
        ? msg("正在保存…")
        : option.enabled
          ? msg("本轮成功后关闭后台")
          : msg("取消本轮自动关闭");
    }
    $("detachOnly").hidden =
      !room || !parking || !!blocked || changingFinish || !!catalog.finishClose?.[closingId];
    const turn = blocked ? "blocked" : stops ? "stops" : "free";
    if (leaveRoom.dataset.turn && leaveRoom.dataset.turn !== turn) {
      turned = performance.now() + 700;
      setTimeout(() => leaveRoom.open && reviewLeave(), 720);
    }
    leaveRoom.dataset.turn = turn;
    confirmLeave.hidden = !!(offer && blocked);
    const settling = performance.now() < turned;
    confirmLeave.disabled = !!blocked || changingFinish || settling;
    $<HTMLButtonElement>("detachOnly").disabled = settling;
    if (settling) finishButton.disabled = true;
    // A button that is off or gone cannot keep the focus. It goes to the one that changes nothing.
    if (leaveRoom.contains(focused) && focused!.matches(":disabled, [hidden], [hidden] *"))
      $("cancelLeave").focus({ preventScroll: true });
    confirmLeave.textContent = !parking ? msg("确认退出") : stops ? msg("停掉并关窗") : msg("关闭后台");
    $("cancelLeave").textContent = stops ? msg("先不关") : blocked || offer ? msg("返回") : msg("取消");
    leaveRoom.classList.toggle("stops", stops);
    return !blocked;
  }
  function beginExit(room?: Room, host?: typeof parking) {
    if ((!room && !host) || !canStart || leaveRoom.open) return;
    info.close();
    beforePanel();
    closingId = room?.id ?? "";
    finishStart = finishChoice(room)?.start ?? 0;
    parking =
      host ??
      (room?.info?.windowId && room.info.macKey
        ? { key: room.info.macKey, token: room.info.windowId, alias: room.alias }
        : undefined);
    leaveRoom.showModal();
    reviewLeave();
    $("cancelLeave").focus({ preventScroll: true });
  }
  $("exitRoom").onclick = () => beginExit(current());
  $("cancelLeave").onclick = () => leaveRoom.close();
  leaveRoom.onclose = () => {
    if (leaveRoom.open) return;
    closingId = keptFor = "";
    delete leaveRoom.dataset.turn;
    turned = 0;
    parking = undefined;
    $("leaveText").textContent = "";
  };
  async function finishExit(detach = false) {
    if (!leaveRoom.open || !reviewLeave()) return;
    const id = closingId,
      target = parking;
    if (detach && !(id && target)) return;
    const park = !!target && !detach,
      endWork = park && endsWork(rooms.find((r) => r.id === id));
    if (park) releasingId = id;
    confirmLeave.disabled = true;
    leaveRoom.close();
    startLock = true;
    render();
    try {
      if (park) {
        // A managed close always needs the host-bound token. Never downgrade
        // to merely hiding the guest when a release was refused.
        const result = await send({
          op: "park",
          key: target.key,
          token: target.token,
          ...(id && (catalog.version ?? 0) >= 10 ? { room: id } : {}),
          ...(endWork ? { endWork: true as const } : {}),
        });
        if (result?.status !== "parked") throw Error("macExit");
      } else {
        await send({ op: "command", room: id, tx: crypto.randomUUID(), line: "/close" });
      }
      if (id) {
        rooms = rooms.filter((r) => r.id !== id);
        if (selected === id) choose("");
      }
      toast(
        park
          ? msg("后台窗口已关闭，历史已保留")
          : detach
            ? msg("手机已断开，后台暂时保留")
            : msg("已退出会话"),
      );
    } catch (e) {
      if (park && errorCode(e) === "background") keptFor = target.token;
      else toast(errors[errorCode(e)] || errors.uncertain);
    } finally {
      releasingId = "";
      startLock = false;
      if (!$("shell").hidden) {
        render();
        onPresence();
      }
    }
    // The host knows of background work this page did not. Ask once more.
    if (park && keptFor === target.token && !endWork)
      beginExit(
        rooms.find((r) => r.id === id),
        target,
      );
  }
  confirmLeave.onclick = () => void finishExit();
  $("detachOnly").onclick = () => void finishExit(true);
  function paintInfo() {
    const r = current();
    $("exitRoom").hidden = !r || !canStart;
    exitLabel(r);
    $("handoffRow").hidden = demo || !daily || r?.info?.kind !== "workspace" || r.access !== "control";
    $("infoName").textContent = r
      ? displayTitle(book().marks[roomRef(r)], testRoomLabel(r))
      : msg("还未选择会话");
    $("infoPath").textContent =
      r?.info?.project ||
      r?.info?.path ||
      (r?.lab ? msg("测试临时目录") : r ? msg("由 Mac 管理") : "~/Workspaces/OMP-Pocket");
    $("infoTitle").textContent = r?.info?.short ? "/session #" + r.info.short : msg("终端设置");
    $("infoMode").textContent =
      r?.access === "view"
        ? msg("只读")
        : demo && r?.info?.kind !== "share"
          ? msg("YOLO 演示")
          : r?.lab
            ? msg("YOLO · 测试目录")
            : r?.info?.kind === "workspace"
              ? msg("YOLO · 隔离工作区")
              : msg("跟随 Mac 原会话");
    $("infoTime").textContent = demo
      ? msg("本次演示")
      : r
        ? new Date(r.expires).toLocaleString(uiLocale(), { hour12: false })
        : msg("当前设备有效期内");
    $("explain").textContent = demo
      ? msg("本地演示，未连接 Mac。")
      : r?.lab
        ? msg("固定回复，写入临时目录。")
        : r?.info?.kind === "workspace"
          ? msg("仅开放工作区工具，不加载 Mac 技能和 MCP。")
          : r?.info?.macKey
            ? msg("技能与工具使用原生 OMP。审批请回 Mac 处理。")
            : r
              ? msg("仅显示接入后的消息。")
              : "";
    $("explain").hidden = !$("explain").textContent;
    $("trust").textContent = demo ? "" : msg("断开后 Mac 任务仍会继续。");
    $("trust").hidden = demo;
    $("signout").textContent = demo ? msg("重置演示") : msg("断开此设备");
  }
  $("openInfo").onclick = () => {
    editorUI.dismiss();
    paintInfo();
    info.showModal();
    $("configuration").scrollTop = 0;
  };
  $("fontSize").onclick = () => {
    font = defaultFont;
    prefs(true);
  };
  $("larger").onclick = () => {
    font = Math.min(18, font + 1);
    prefs(true);
  };
  $("smaller").onclick = () => {
    font = Math.max(11, font - 1);
    prefs(true);
  };
  $("timeBtn").onclick = () => {
    document.body.classList.toggle("times");
    prefs();
  };
  $("wrapBtn").onclick = () => {
    document.body.classList.toggle("wrap");
    prefs();
  };
  $("signout").onclick = () => {
    info.close();
    leave();
  };
  $("reloadPage").onclick = () => {
    if (
      input.value.trim() ||
      files.any() ||
      Array.from(drafts.values()).some((v) => v.trim()) ||
      submitted.size ||
      startLock
    ) {
      info.close();
      toast(msg("请先处理未发送的草稿或等待回执。"));
      return;
    }
    location.reload();
  };
  $("closeInfo").onclick = () => info.close();
  info.addEventListener("click", (e) => {
    if (e.target === info) {
      const r = info.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        info.close();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    if (
      (e.metaKey || e.ctrlKey) &&
      e.altKey &&
      !e.getModifierState("AltGraph") &&
      !e.isComposing &&
      !e.repeat &&
      !e.defaultPrevented &&
      !$("shell").hidden &&
      !$("drawer").classList.contains("open")
    ) {
      const shortcuts: Record<string, () => void> = {
        KeyB: () => marks.show(),
        KeyO: () => navigation.outline(),
        KeyP: () => trace.open(),
        BracketLeft: () => refs.adjust(-5),
        BracketRight: () => refs.adjust(5),
        Digit0: () => refs.adjust(0),
      };
      if (shortcuts[e.code]) {
        e.preventDefault();
        shortcuts[e.code]();
        return;
      }
    }
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      !e.isComposing &&
      !$("drawer").classList.contains("open") &&
      $("find").hidden &&
      closeSkills()
    )
      return;
    if (e.key === "Escape" && $("drawer").classList.contains("open")) drawer(false);
    if (e.key === "Escape" && !$("find").hidden) closeFind();
    if (
      e.key === "/" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !["TEXTAREA", "INPUT", "BUTTON"].includes((e.target as HTMLElement).tagName) &&
      !info.open &&
      !$("shell").hidden
    ) {
      e.preventDefault();
      editorUI.fill("/");
    }
  });
  onLanguageChange(() => {
    if ($("shell").hidden) return;
    dismissReading();
    const anchor = pinned ? undefined : readAnchor(feed);
    if (info.open) {
      paintInfo();
      const panel = $("configuration");
      if (panel.scrollTop < 24) panel.scrollTop = 0;
    }
    $("clientOut").querySelector<ReturnType<typeof directoryView>>(".directory")?.refreshLabels();
    lastList = lastRows = lastPending = lastStream = "";
    $("entries").replaceChildren();
    $("stream").replaceChildren();
    prefs();
    render();
    layout.measure();
    if (anchor) restoreAnchor(feed, anchor);
    else if (pinned) pin();
    trace.paint();
    reader.drawDivider();
  });
  const fillDraft = (text: string) => {
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    draft();
    resize();
    vault.paint();
  };
  const relay = pickup({
    room: current,
    catalog: () => catalog,
    draft: () => input.value,
    set: fillDraft,
    request,
    readReview: () => refs.review.sharedCopy(),
    saveReview: (value) => refs.review.receiveCopy(value),
  });
  $("hubInfo").onclick = () => workbench.hub({ current: true });
  const workbench = station({
    seen,
    openProject: (mode, id) => void folders.fromHub(mode, id),
    deferForNavigation: inquiry.deferForNavigation,
    canNavigate: inquiry.canNavigate,
    dismissPreview: () => refs.hide(),
    reopenInbox: (mode) => center.open("tasks", mode),
    changedLayout: () => {
      if (!$("shell").hidden) {
        layout.measure();
        layout.keep();
      }
    },
    pickRecord: openMacRecord,
    rooms: () => rooms,
    catalog: () => catalog,
    current,
    demo,
    offline: () => offline,
    ask: request,
    before: () => {
      dismissPrivate();
      beforePanel();
      reader.remember();
      if (catalog.finishClose?.[selected]) onPresence();
      if (info.open) info.close();
      if (selected) sessionStorageSafe("last", selected);
    },
    back: () => {
      if (!$("shell").hidden) {
        if (catalog.finishClose?.[selected]) onPresence();
        layout.measure();
        resize();
      }
    },
    select: choose,
    canWrite: (id) => {
      const room = rooms.find((r) => r.id === id);
      return (
        !!room &&
        room.access === "control" &&
        !room.lab &&
        !room.working &&
        !room.waiting &&
        !room.pending &&
        !room.stopping &&
        !room.queue?.items.length &&
        !room.saved &&
        !drafts.get(id)?.trim() &&
        !(id === selected && input.value.trim()) &&
        !files.has(id) &&
        !submitted.has(id) &&
        !inquiry.hasDraft(room) &&
        !vault.reserved(room)
      );
    },
    result: (id) => center.link(id, true),
    saved: (id) => switcher.show(id),
    open: (action) => {
      beforePanel();
      if (info.open) info.close();
      if (action === "settings") return $("openInfo").click();
      if (action === "pickup") return void relay.open();
      if (action === "sessions") return switcher.show();
      if (action === "intake") return void folders.open(undefined, true, false, true);
      if (action === "materials") return void folders.open(undefined, true);
      if (action === "projects") return void folders.open();
      if (action === "mac") return openMac();
      if (action === "queue") return queueUI.open();
      if (action === "question") return void inquiry.show();
      center.open(action);
    },
    create: (kind, name) =>
      void command((kind === "isolated" ? "/isolated" : "/new") + (name ? " " + name : ""), true),
    canSwitch: async () => {
      if (files.any() || submitted.size || startLock || rooms.some((r) => inquiry.hasDraft(r))) return false;
      const hasDraft = !!input.value.trim() || [...drafts.values()].some((v) => v.trim());
      if (
        hasDraft &&
        (!center.allowed() ||
          drafts.get("")?.trim() ||
          rooms.some((r) => drafts.get(r.id)?.trim() && (r.lab || r.access !== "control")) ||
          !(await vault.safeToLeave()))
      )
        return false;
      return refs.review.safeToLeave();
    },
    recover: (id, text) => {
      if (
        !center.allowed() ||
        offline ||
        drafts.get(id)?.trim() ||
        files.has(id) ||
        submitted.has(id) ||
        rooms.some((r) => r.id === id && vault.reserved(r)) ||
        (id === selected && input.value.trim()) ||
        !rooms.find((x) => x.id === id && x.access === "control")
      ) {
        toast(
          isEnglish()
            ? "Finish the existing draft first, and check that the session is writable."
            : "请先处理原有草稿，并确认会话可写。",
        );
        return false;
      }
      choose(id);
      fillDraft(text);
      return true;
    },
  });
  // Something of Pocket lies over the conversation: the workbench, a sheet or a dialog, the list at the
  // side, a file as wide as the page. The session below is still the chosen one, but nobody reads it.
  // A reply on a page of its own is this conversation, and is read, as long as nothing came after it: that
  // page shows neither a newer reply nor a failure or a question.
  // The same holds while the owner works in another program: a window on a desk stays in sight then. A
  // phone shows one page at a time, and what its browser says of the focus tells nothing.
  const passed = () =>
    !!document.querySelector("#readerNext:enabled") || !!current()?.waiting || !!current()?.notice;
  const covered = () =>
    workbench.visible() ||
    $("workspace").inert ||
    !!document.querySelector("dialog[open]:not(#immersive)") ||
    (!!document.querySelector("#immersive[open]") && passed()) ||
    (matchMedia("(pointer: fine)").matches && !document.hasFocus());
  layout.measure();
  prefs();
  return {
    update,
    covered,
    land: workbench.land,
    openHomeDemo() {
      if (!demo) return;
      workbench.show();
      document.dispatchEvent(new CustomEvent("demo-inbox", { detail: sandboxLibrary }));
    },
    positionDemo(id: string, lineId: string) {
      if (!demo || !rooms.some((r) => r.id === id)) return;
      choose(id);
      reader.dismiss();
      const line = $("entries").querySelector<HTMLElement>('.line[data-row="' + CSS.escape(lineId) + '"]');
      if (!line) return;
      pinned = false;
      feed.scrollTop += line.getBoundingClientRect().top - feed.getBoundingClientRect().top - 10;
      layout.keep();
    },
    renewed() {
      const room = current();
      const scope = room && catalog.library?.reviewScopes?.[room.id]?.id;
      if (
        !scope ||
        !room ||
        room.lab ||
        cleared.has(room.id) ||
        room.access !== "control" ||
        !catalog.client?.control
      )
        return;
      cancelResume();
      resuming = { device: catalog.client.id, scope, ref: roomRef(room) };
      resuming.draft = plainDraft(room);
      resumeTimer = window.setTimeout(() => {
        cancelResume();
        if (!selected && !$("shell").hidden) {
          render();
          toast(msg("未自动打开会话，请从列表中选择。"));
        }
      }, 30000);
    },
    lost() {
      if (offline) return;
      dismissReading();
      refs.clearResults();
      reader.remember();
      offline = true;
      if (!$("shell").hidden) render();
    },
    taskLink(id: string) {
      cancelResume();
      dismissReading();
      dismissPrivate();
      workbench.clearPath();
      workbench.hide();
      void refs.review.link(id).then((opened) => {
        if (!opened) center.link(id);
      });
    },
    clear(text: () => string, retry = false) {
      speech.close();
      cancelResume();
      dismissReading();
      dismissPrivate();
      workbench.wipe();
      relay.cancel();
      center.reset();
      directory.clear();
      shortMenu.close();
      recentSkills.length = 0;
      vault.reset();
      if (info.open) info.close();
      if (handoff.open) handoff.close();
      if (leaveRoom.open) leaveRoom.close();
      if (peek.open) peek.close();
      $("handoffText").textContent = "";
      $("handoffCode").querySelector("code")!.textContent = "";
      refs.hide();
      refs.review.reset();
      rooms = [];
      catalog = {};
      usage.clear();
      usageRequest++;
      onlyManaged = browseMac = false;
      anchors.clear();
      uncertain.clear();
      expanded.clear();
      inquiry.close();
      queueUI.close();
      replies.reset();
      older.reset();
      folders.close();
      messages.close();
      trace.reset();
      reader.reset();
      marks.reset();
      quick.close();
      switcher.reset();
      document.title = "OMP Pocket";
      unread.clear();
      latest.clear();
      finished.clear();
      busyRooms.clear();
      $("activityStatus").textContent = "";
      selected = "";
      drafts.clear();
      files.reset();
      selections.clear();
      historyMap.clear();
      notices.clear();
      input.value = "";
      previousInputText = "";
      navigation.reset();
      submitted.clear();
      editorUI.dismiss();
      $("shell").hidden = true;
      $("gate").hidden = false;
      gateText($("gateText"), text);
      $("retry").hidden = !retry;
      $("binding").hidden = true;
      $("keepPairing").hidden = true;
      $("gateDetail").hidden = true;
      for (const id of [
        "entries",
        "stream",
        "rooms",
        "name",
        "infoName",
        "mode",
        "clientOut",
        "pending",
        "savedText",
        "archive",
        "desktopRows",
        "macSummary",
        "macCount",
      ])
        $(id).replaceChildren();
    },
    version: () => catalog.version ?? 0,
    // The session whose text is needed first, by its id or by what this device remembers of it.
    wanted: () => selected || sessionStorageSafe("last") || lastPlace(),
    presence() {
      const held = heldRooms();
      const left = document.hidden || (workbench.visible() && !!catalog.finishClose?.[selected]);
      return { focus: left ? "" : selected, hold: held.slice(0, 12) };
    },
    persist() {
      reader.remember();
      if (selected) sessionStorageSafe("last", selected);
    },
  };
}
