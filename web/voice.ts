import { voiceRate, voiceSeconds } from "../src/voice-types.ts";
import { msg, onLanguageChange } from "./locale.ts";
import { $, el, glyph, toast } from "./render.ts";
import { readVoiceFile, recordVoice } from "./voice-capture.ts";

const stages = {
  idle: "最长 60 秒，音频文件不超过 12 MB。",
  permission: "请允许浏览器使用麦克风。",
  recording: "正在录音",
  decoding: "正在本机处理音频…",
  ready: "音频已就绪，尚未上传。",
  sending: "正在传输并转写，请保持页面打开。",
  review: "核对或修改文字。加入草稿后不会自动发送。",
} as const;
const failures = {
  voiceDenied: "未获麦克风权限。请在网站设置中允许录音，或选择音频。",
  voiceMic: "无法录音。请检查麦克风，或选择音频。",
  voiceShort: "音频太短，请完整说一句话。",
  voiceSilent: "没有听清语音。请靠近麦克风重录，或换一段音频。",
  voiceSize: "请选择不超过 12 MB 的音频文件。",
  voiceLong: "音频超过 60 秒，请剪短后再选择。",
  voiceTextLong: "转写过长，未加入草稿。请分段录制。",
  voiceFormat: "无法读取这段音频。请换用浏览器支持的短录音，如 WAV 或 M4A。",
  voiceBusy: "电脑正在处理其他录音，请稍后重试。",
  voiceTimeout: "转写超时，请重试。",
  voiceFailed: "电脑未能完成转写。请重试，或在电脑上检查语音识别服务。",
  voiceNetwork: "与电脑的连接中断。重新连接后可重试，不用重录。",
} as const;
const setup = "请在电脑上安装本地 Qwen3-ASR 0.6B 语音识别并重启 Pocket，或用系统键盘听写。";
type State = keyof typeof stages | "help";
type Failure = keyof typeof failures;
type Label = Parameters<typeof msg>[0];

function clock(seconds: number) {
  const n = Math.min(voiceSeconds, Math.floor(seconds));
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

export function voiceComposer(o: {
  grant: () => string;
  supported: () => boolean;
  online: () => boolean;
  needsUpdate: () => boolean;
  demo: boolean;
  transcribe: (pcm: Uint8Array, signal: AbortSignal) => Promise<string>;
  insert: (text: string) => string | undefined;
  currentHost: () => string;
  place: () => string; // The session, also after it was linked again.
}) {
  let active: { sync: () => void; close: () => void; leave: () => void; render: () => void } | undefined;
  // What happened while nobody was looking is told on return.
  let news: Label | undefined;
  // Text that its draft could not take when the sheet had to close. It waits for that session, here only.
  let held: { place: string; text: string } | undefined;
  onLanguageChange(() => active?.render());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !news) return;
    toast(msg(news), 5000);
    news = undefined;
  });

  function open() {
    if (active || document.hidden) return;
    const owner = o.grant(),
      place = o.place(),
      kept = held?.place === place ? held.text : "",
      host = o.currentHost(),
      session = new AbortController(),
      { signal } = session,
      input = $<HTMLTextAreaElement>("input"),
      hasMic =
        typeof navigator.mediaDevices?.getUserMedia === "function" && typeof MediaRecorder !== "undefined";
    let help: Label | undefined;
    if (o.demo) help = "演示模式不会录音或上传音频。请连接已安装语音识别的电脑。";
    else if (o.needsUpdate()) help = "请先更新电脑上的 Pocket，再用本地语音输入。";
    else if (!o.supported()) help = setup;
    else if (!owner || !host) help = "请先与电脑配对，并在可写会话中接手控制。";
    else if (typeof OfflineAudioContext === "undefined") help = "此浏览器不支持处理音频。";

    const dialog = el("dialog", "pocket-sheet"),
      head = el("div", "rcHead"),
      title = el("h2", ""),
      dismiss = el("button", "square"),
      body = el("div", "sheet-scroll"),
      destination = el("p", "voice-host"),
      hostLabel = el("span", ""),
      privacy = el("p", ""),
      line = el("div", "voice-line"),
      status = el("span", ""),
      time = el("span", ""),
      error = el("p", ""),
      hint = el("p", ""),
      review = el("textarea", ""),
      file = el("input", ""),
      actions = el("div", "voice-actions"),
      labels = new Map<HTMLElement, Label>();
    function button(id: string, label: Label, primary = false, icon?: string) {
      const control = el("button", primary ? "primary" : ""),
        text = el("span", "");
      control.type = "button";
      control.id = id;
      if (icon) control.append(glyph(icon));
      control.append(text);
      labels.set(text, label);
      return control;
    }
    const start = button("voiceStart", "开始录音", true, "micIcon"),
      choose = button("voiceChoose", "选择音频"),
      stop = button("voiceStop", "停止录音", true, "stopBlock"),
      send = button("voiceTranscribe", "转写", true),
      retry = button("voiceRetry", "重试", true),
      reset = button("voiceReset", "舍弃重来"),
      insert = button("voiceInsert", "加入草稿", true),
      keyboard = button("voiceKeyboard", "用系统键盘听写");
    dialog.id = "voiceDialog";
    title.id = "voiceHeading";
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.setAttribute("aria-describedby", "voiceHost voicePrivacy voiceStatus");
    dismiss.type = "button";
    dismiss.id = "voiceClose";
    dismiss.autofocus = true;
    dismiss.append(glyph("x"));
    head.append(title, dismiss);
    destination.id = "voiceHost";
    destination.append(hostLabel, el("bdi", "", host));
    privacy.id = "voicePrivacy";
    status.id = "voiceStatus";
    status.tabIndex = -1;
    status.setAttribute("role", "status");
    time.id = "voiceTime";
    time.setAttribute("role", "timer");
    line.append(status, time);
    error.id = "voiceError";
    error.setAttribute("role", "alert");
    review.id = "voiceReview";
    review.setAttribute("aria-describedby", "voiceStatus voiceError");
    review.autocomplete = "off";
    review.spellcheck = false;
    review.autocapitalize = "off";
    review.setAttribute("autocorrect", "off");
    file.id = "voiceFile";
    file.type = "file";
    file.accept = "audio/*,.m4a,.aac,.wav,.mp3,.webm,.ogg";
    file.hidden = true;
    body.append(destination, privacy, line, review, error, hint, keyboard, file);
    actions.append(choose, start, stop, reset, send, retry, insert);
    dialog.append(head, body, actions);

    let state: State = kept ? "review" : help ? "help" : "idle",
      problem: Failure | undefined,
      pcm: Uint8Array | undefined,
      endRecording: (() => void) | undefined,
      transfer: AbortController | undefined,
      tick = 0;
    function render() {
      for (const [node, key] of labels) node.textContent = msg(key);
      title.textContent = msg("语音输入");
      dismiss.setAttribute("aria-label", msg("关闭语音输入"));
      file.setAttribute("aria-label", msg("选择音频"));
      review.setAttribute("aria-label", msg("转写文字"));
      hostLabel.textContent = msg("识别电脑");
      hint.textContent = msg("点输入框，再点系统键盘上的麦克风。听写由系统处理。");
      update();
    }
    function update() {
      const idle = state === "idle",
        ready = state === "ready",
        editing = state === "review",
        fallback =
          state === "help" || (idle && (!hasMic || problem === "voiceDenied" || problem === "voiceMic"));
      dialog.dataset.state = state;
      destination.hidden = o.demo || !host;
      privacy.textContent =
        idle || (ready && !problem)
          ? msg("点「转写」才会加密发送到这台电脑。只在内存中识别，不保存录音。")
          : "";
      if (state === "help") status.textContent = msg(help!);
      else if (ready && problem) status.textContent = msg("音频仍在本页，关闭后清除。");
      else status.textContent = msg(stages[state]);
      if (problem) error.textContent = msg(failures[problem]);
      else if (idle && !hasMic) error.textContent = msg("此浏览器无法录音，可以选择音频文件。");
      if (ready && pcm) time.textContent = clock(Math.ceil(pcm.byteLength / (voiceRate * 2)));
      time.hidden = state !== "recording" && !ready;
      hint.hidden = !fallback;
      keyboard.hidden = !fallback || input.disabled || input.readOnly;
      start.hidden = !idle || !hasMic;
      choose.hidden = !idle;
      stop.hidden = state !== "recording";
      send.hidden = !ready || !!problem;
      retry.hidden = !ready || !problem;
      reset.hidden = !ready && !editing;
      review.hidden = insert.hidden = !editing;
      insert.disabled = !review.value.trim();
      actions.hidden = !(idle || ready || editing || state === "recording");
    }
    function show(next: State, issue?: Failure) {
      const focused = document.activeElement;
      state = next;
      problem = issue;
      error.textContent = "";
      body.scrollTop = dialog.scrollTop = 0;
      update();
      if (focused instanceof HTMLElement && dialog.contains(focused) && focused.hidden)
        status.focus({ preventScroll: true });
    }
    function forget() {
      pcm?.fill(0);
      pcm = undefined;
    }
    function close() {
      if (active?.close !== close) return;
      active = undefined;
      session.abort();
      clearInterval(tick);
      endRecording = undefined;
      forget();
      review.value = file.value = "";
      dialog.close();
      dialog.remove();
    }
    // Text in the sheet goes into the draft. True when the draft cannot take it now: another
    // message is on its way, or the text would become a command or grow too long.
    function stuck() {
      const text = state === "review" ? review.value.trim() : "";
      if (!text) return false;
      const issue = o.insert(text);
      error.textContent = issue ?? "";
      if (!issue) news = "语音已加入草稿，尚未发送。";
      return !!issue;
    }
    // Not a choice of the owner: the phone was locked, another device took over, a session was
    // opened. Audio is cleared, text is kept.
    function leave() {
      if (signal.aborted || stuck()) return;
      if (["recording", "decoding", "ready", "sending"].includes(state))
        news = "离开页面后，未转写的音频已清除。请重新录音或选择。";
      if (!document.hidden) news = undefined;
      close();
    }
    function valid() {
      if (!signal.aborted && dialog.open && !document.hidden && owner === o.grant()) return true;
      leave();
      return !signal.aborted;
    }
    function recording(stop: () => void) {
      if (!valid()) return;
      endRecording = stop;
      const since = performance.now();
      function elapsed() {
        time.textContent = clock((performance.now() - since) / 1000) + " / " + clock(voiceSeconds);
      }
      elapsed();
      tick = window.setInterval(elapsed, 1000);
      show("recording");
    }
    function stopped() {
      endRecording = undefined;
      clearInterval(tick);
      if (valid()) show("decoding");
    }
    async function collect(source?: File) {
      if (!valid() || state !== "idle" || (!source && !hasMic)) return;
      show(source ? "decoding" : "permission");
      try {
        const samples = source
          ? await readVoiceFile(source, signal)
          : await recordVoice(signal, recording, stopped);
        if (!valid()) {
          samples.fill(0);
          return;
        }
        pcm = samples;
        show("ready");
      } catch (e) {
        if (!valid()) return;
        endRecording = undefined;
        clearInterval(tick);
        const code = e instanceof Error ? e.message : "";
        if (Object.hasOwn(failures, code)) show("idle", code as Failure);
        else if (source) show("idle", "voiceFormat");
        else
          show(
            "idle",
            e instanceof DOMException && e.name === "NotAllowedError" ? "voiceDenied" : "voiceMic",
          );
      }
    }
    async function transcribe() {
      if (!valid() || state !== "ready" || !pcm) return;
      if (!o.online()) return show("ready", "voiceNetwork");
      show("sending");
      const run = (transfer = new AbortController());
      try {
        const text = (await o.transcribe(pcm, AbortSignal.any([signal, run.signal]))).trim();
        if (!valid()) return;
        if (run.signal.aborted || !o.online()) return show("ready", "voiceNetwork");
        forget();
        if (!text) return show("idle", "voiceSilent");
        review.value = text;
        show("review");
      } catch (e) {
        if (!valid()) return;
        const code = run.signal.aborted ? "offline" : e instanceof Error ? e.message : e;
        if (code === "voiceChanged" || code === "stale" || code === "observer" || code === "closed") {
          close();
          toast(msg("会话或控制权已变，请重新打开语音输入。"));
        } else if (code === "voiceUnavailable") {
          forget();
          help = setup;
          show("help");
        } else if (code === "voiceLong" || code === "voiceSilent") {
          forget();
          show("idle", code === "voiceLong" ? "voiceTextLong" : code);
        } else {
          show(
            "ready",
            code === "voiceBusy" || code === "voiceFailed" || code === "voiceTimeout" ? code : "voiceNetwork",
          );
        }
      } finally {
        transfer = undefined;
      }
    }
    start.onclick = () => void collect();
    stop.onclick = () => endRecording?.();
    choose.onclick = () => {
      if (valid() && state === "idle") file.click();
    };
    file.onchange = () => {
      const selected = file.files?.[0];
      file.value = "";
      if (selected) void collect(selected);
    };
    send.onclick = retry.onclick = transcribe;
    reset.onclick = () => {
      if (state !== "ready" && state !== "review") return;
      forget();
      review.value = "";
      show(help ? "help" : "idle");
    };
    review.oninput = () => {
      insert.disabled = !review.value.trim();
      error.textContent = "";
    };
    insert.onclick = () => {
      if (!valid() || state !== "review" || !review.value.trim()) return;
      const issue = o.insert(review.value.trim());
      if (issue) {
        error.textContent = issue;
        error.scrollIntoView({ block: "nearest" });
        return;
      }
      close();
      input.focus({ preventScroll: true });
    };
    keyboard.onclick = () => {
      if (!valid()) return;
      close();
      input.focus({ preventScroll: true });
    };
    dismiss.onclick = close;
    dialog.onkeydown = (e) => e.stopPropagation();
    dialog.oncancel = dialog.onclose = close;
    document.addEventListener("visibilitychange", valid, { signal });
    window.addEventListener("pagehide", leave, { signal });
    active = {
      sync() {
        if (valid() && !o.online()) transfer?.abort();
      },
      close,
      leave() {
        leave();
        if (signal.aborted) return;
        held = { place, text: review.value.trim() };
        const label = "转写的文字还没进草稿。回到这条会话，再点语音输入可取回。";
        if (document.hidden) news = label;
        else toast(msg(label), 5000);
        close();
      },
      render,
    };
    if (kept) {
      held = undefined;
      review.value = kept;
    }
    render();
    document.body.append(dialog);
    dialog.showModal();
  }
  return {
    open,
    sync: () => active?.sync(),
    close() {
      held = undefined;
      active?.close();
    },
    leave: () => active?.leave(),
  };
}
