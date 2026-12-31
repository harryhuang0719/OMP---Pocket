import { linkStats } from "./connection-log.ts";
import { able } from "../src/lifecycle.ts";
import { gateText, msg, setHostName } from "./locale.ts";
import type { Auxiliary } from "./center.ts";
import type { Activity } from "../src/activity.ts";
import {
  daily,
  readIdentity,
  enrollIdentity,
  save,
  restore,
  forget,
  sessionSlot,
  adopt,
  passive,
} from "./connections.ts";
import { activeSite, jumpSite, landing, scoped, siteName, type Landing } from "./sites.ts";
import { isEnglish, onLanguageChange, uiLocale } from "./locale.ts";
import { homeScreenStep } from "./alerts.ts";
import { deviceKind } from "./joining.ts";
import { fill, marks, merge, mergeCatalog, type CatalogPage, type View } from "../src/sync.ts";
import { createUI, $, type Send } from "./ui.ts";
import {
  call,
  sleeping,
  voicePart,
  pair,
  enterTrial,
  Ended,
  ResumeUnavailable,
  Refused,
  type Keys,
  AwaitingDevice,
  OpenElsewhere,
  OthersFirst,
  type LoginBy,
  RefusedDevice,
} from "../src/channel.ts";

if (!activeSite)
  setHostName(document.querySelector<HTMLMetaElement>('meta[name="pocket-platform"]')?.content);
const destination = landing();
let openAfterLogin: Landing | undefined = destination;
const cold =
  daily &&
  !sessionSlot() &&
  !destination &&
  (() => {
    try {
      return localStorage.getItem("pocket-landing") !== "terminal";
    } catch {
      return true;
    }
  })();
const trial = document.querySelector('meta[name="omp-trial"]') !== null;
let rows: View[] = [],
  shown: View[] = [],
  keys: Keys | null = null,
  stopped = false,
  since = 0,
  active: AbortController | undefined;
// The channel is one from before this page and the computer has not answered in it yet.
let adopted = false;
let presenceTimer = 0;
function announcePresence() {
  if (!daily || !keys || stopped) return;
  clearTimeout(presenceTimer);
  presenceTimer = window.setTimeout(() => {
    if (!stopped) restart();
  }, 85);
}
const ui = createUI(submit, () => void end(true), false, announcePresence, submit);
// Something was opened over the conversation or closed again. The computer hears of it at once: the answer
// that is under way can take eight seconds, and a look at the conversation is shorter than that.
let tell = () => {},
  tellTimer = 0,
  over = ui.covered();
if (daily) {
  const changed = () => {
    if (over === ui.covered()) return;
    over = !over;
    clearTimeout(tellTimer);
    tellTimer = window.setTimeout(() => tell(), 85);
  };
  new MutationObserver(changed).observe(document.body, {
    subtree: true,
    attributes: true,
    // "disabled": the button for the next reply, on the page for one reply.
    attributeFilter: ["open", "inert", "disabled"],
  });
  // On a desk another program came in front, or the owner is back in this window.
  for (const name of ["focus", "blur"]) addEventListener(name, changed);
}
let taskLink = daily && /^#task=([0-9a-f-]{36})?$/.test(location.hash) ? location.hash.slice(6) : undefined;
if (daily)
  navigator.serviceWorker?.addEventListener("message", (e) => {
    if (
      e.data?.type !== "pocket-task" ||
      !/^([0-9a-f-]{36})?$/.test(e.data.room) ||
      e.origin !== location.origin
    )
      return;
    if (activeSite) {
      ui.persist();
      jumpSite("", { type: "task", id: e.data.room });
      return;
    }
    taskLink = e.data.room;
    restart();
  });
document.addEventListener("visibilitychange", announcePresence);
async function end(manual: boolean) {
  if (stopped) return;
  stopped = true;
  wakeRetry?.();
  linkStats.reset();
  active?.abort();
  const device = keys;
  keys = null;
  rows = shown = [];
  ui.clear(() => (manual ? msg("正在断开…") : msg("当前连接已结束。请重新连接 Mac。")));
  void forget().catch(() => {});
  if (manual && device) {
    try {
      await call(device, { op: "leave" }, AbortSignal.timeout(4000));
      ui.clear(() => msg("本机已断开。其他设备和 Mac 任务不受影响。"));
    } catch {
      ui.clear(() => msg("本页已退出。若需撤销设备信任，请在 Mac 上管理设备。"));
    }
  }
  if (trial || daily) {
    $("retry").hidden = false;
    $<HTMLButtonElement>("retry").disabled = false;
    gateText($("retry"), () => (daily ? msg("重新连接") : msg("返回测试入口")));
    gateText($("gateTitle"), () => (manual ? msg("已断开连接") : msg("连接已结束")));
    $("retry").onclick = () => {
      if (daily)
        try {
          sessionStorage.setItem(scoped("pocket-connection-action"), "reconnect");
        } catch {}
      location.reload();
    };
  }
}
// The computer does not take this device back by itself. A page that has just been opened asks.
async function refused() {
  if (!adopted) return end(false);
  adopted = false;
  keys = null;
  await forget().catch(() => {});
  return dailyConnect();
}
let wakeRetry: (() => void) | undefined;
function restart() {
  wakeRetry?.();
  since = 0;
  active?.abort();
}
function waitForConnection(delay: number) {
  if ($("shell").hidden) gateText($("gateText"), () => msg("暂时连不上 Mac，正在重试…"));
  // The online, foreground and page restoration events can wake a backoff.
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(wake, document.hidden ? Math.max(15000, delay) : delay);
  function wake() {
    clearTimeout(timer);
    if (wakeRetry === wake) wakeRetry = undefined;
    resolve();
  }
  wakeRetry = wake;
  return promise;
}
// Only a passive signed channel renewal can pass through this loop. A lost
// submission, receipt, command or approval is never replayed here.
async function resumeChannel<T>(renew: () => Promise<T>) {
  let delay = 500;
  while (!stopped) {
    try {
      return await renew();
    } catch (error) {
      if (stopped || !(error instanceof ResumeUnavailable)) throw error;
      linkStats.lost(!navigator.onLine ? "offline" : error.message === "rate" ? "rate" : "network");
      await waitForConnection(error.message === "rate" ? 15000 : delay);
      delay = Math.min(delay * 2, 8000);
    }
  }
}
let recovery: Promise<boolean> | undefined;
async function reconnect(prior: Keys) {
  if (!daily || stopped || !prior.kid || !prior.device) return false;
  if (prior !== keys) return !!keys;
  if (recovery) return recovery;
  ui.lost();
  const resume = prior.kid;
  recovery = (async () => {
    try {
      const identity = await readIdentity();
      if (!identity) return false;
      const next = await resumeChannel(() =>
        enterTrial("", AbortSignal.timeout(9000), identity, resume, activeSite || undefined),
      );
      if (!next || stopped || keys !== prior || next.device !== prior.device) return false;
      ui.renewed();
      keys = next;
      since = 0;
      rows = [];
      await save(next).catch(() => {});
      if (stopped) await forget().catch(() => {});
      return !stopped;
    } catch {
      return false;
    }
  })();
  try {
    return await recovery;
  } finally {
    recovery = undefined;
  }
}
async function submit(q: Send | Auxiliary, signal?: AbortSignal) {
  if (!keys || stopped) throw new Error("closed");
  try {
    const timeout = AbortSignal.timeout(
      q.op === "voice"
        ? 105000
        : q.op === "releaseIdle"
          ? 60000
          : q.op === "send" && q.files
            ? 45000
            : q.op === "health"
              ? 55000
              : q.op === "search"
                ? 45000
                : q.op === "result" || q.op === "named"
                  ? 35000
                  : q.op === "upload" || q.op === "download"
                    ? 35000
                    : q.op === "project"
                      ? 45000
                      : q.op === "command"
                        ? q.line.startsWith("/compact")
                          ? 185000
                          : 40000
                        : 15000,
    );
    const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const result =
      q.op === "voice" && q.kind === "part" ? await voicePart(keys, q, stop) : await call(keys, q, stop);
    if (q.op !== "receipt" && result.status === "unknown") throw new Error("unknown");
    return result;
  } catch (e) {
    if (q.op === "send" && !(e instanceof Refused) && q.action !== "stop" && keys && !stopped) {
      // A lost HTTP response does not mean the action was lost. Probe the same
      // encrypted receipt once without sending any text, files or commands.
      try {
        const receipt = await call(
          keys,
          { op: "receipt", room: q.room, tx: q.tx },
          AbortSignal.timeout(2500),
        );
        if (["observed", "sending", "queued"].includes(receipt.status)) return receipt;
      } catch {}
    }
    if (q.op === "send" && !(e instanceof Refused)) linkStats.fault("delivery");
    if (e instanceof Ended) {
      // Only poll may renew the channel. An ambiguous action is never replayed.
      restart();
      throw new Error("uncertain");
    }
    if (e instanceof Refused) throw e;
    throw new Error("uncertain");
  } finally {
    if (
      ![
        "upload",
        "board",
        "team",
        "work",
        "exchange",
        // The project panel owns these responses. Restarting the session
        // poll for every chunk can exhaust the host's shared request limit.
        "materials",
        "intakeCount",
        "shareCheck",
        "preview",
        "discard",
        "resumeUpload",
        "files",
        "named",
        "download",
        "receipt",
        "health",
        "resources",
        "idlePolicy",
        "result",
        "ping",
        "inbox",
        "earlier",
        "replyPart",
        "usage",
        "voice",
        "locate",
        "runLog",
        "question",
        "projects",
        "projectHub",
        "projectHeadings",
        "windows",
        "search",
      ].includes(q.op)
    )
      restart();
  }
}
async function poll() {
  let wait = 250;
  let cached: CatalogPage | undefined;
  let version = 0,
    cursor = -1;
  let activity: Activity[] = [];
  // Ask for the session on the page first, and again at once while the text of others is missing.
  // Undefined: this host cannot do that.
  let light: boolean | undefined = true;
  let channel = keys;
  const question = (light?: string) => ({
    op: "sync",
    since,
    ...(keys?.delta
      ? {
          marks: marks(rows, version >= 7),
          ...(cached?.catalogId
            ? {
                catalogId: cached.catalogId,
                ...(version >= 6 ? ui.presence() : {}),
                ...(version >= 7 ? { cursor, visible: !document.hidden } : {}),
                ...(version >= able.waiting ? { over: (over = ui.covered()) } : {}),
              }
            : {}),
          ...(light === undefined ? {} : { light }),
        }
      : {}),
  });
  // Beside the question that waits, which stays as it is: a computer lets only a few of them wait and may
  // not hear that one was given up. One with `light` never waits. Nobody needs what comes back.
  tell = () => {
    if (keys && !stopped && cached?.catalogId && version >= able.waiting)
      void call(keys, question(ui.wanted() || ""), AbortSignal.timeout(8000)).catch(() => {});
  };
  while (keys && !stopped) {
    const activeKeys: Keys = keys;
    if (channel !== activeKeys) {
      channel = activeKeys;
      cached = undefined;
      version = 0;
      cursor = -1;
      activity = [];
      light = true;
    }
    if (Date.now() > keys.expires) {
      if (await reconnect(activeKeys)) continue;
      return refused();
    }
    const c = new AbortController();
    active = c;
    // Silence is a lost connection. A slow one that still brings something is not.
    let t: ReturnType<typeof setTimeout>;
    const alive = () => {
      clearTimeout(t);
      t = setTimeout(() => c.abort("timeout"), 14500);
    };
    alive();
    try {
      const result = await call(keys, question(light ? taskLink || ui.wanted() : undefined), c.signal, alive);
      if (stopped || c.signal.aborted) continue;
      const directory = mergeCatalog(cached, result);
      adopted = false;
      rows = merge(rows, result.rooms);
      shown = fill(rows, shown);
      light &&= rows.some((r) => r.rest !== undefined);
      since = result.revision;
      cached = directory;
      version = result.version || 0;
      if (result.activity) activity = result.activity;
      cursor = result.activityCursor ?? -1;
      setHostName(result.platform);
      linkStats.connected();
      ui.update(shown, result.lab, result.proof, {
        ...directory,
        sharing: result.sharing,
        awaited: result.awaited,
        serverTime: result.serverTime,
        relay: result.relay,
        selected: result.selected,
        version: result.version,
        hostVersion: result.hostVersion,
        voice: result.voice === true,
        named: result.named === true,
        finishClose: result.finishClose,
        nativeNew: result.nativeNew === true,
        client: result.client,
        activity,
      });
      if (taskLink !== undefined) {
        ui.taskLink(taskLink);
        taskLink = undefined;
        openAfterLogin = undefined;
      } else if (openAfterLogin) {
        const entry = openAfterLogin;
        openAfterLogin = undefined;
        ui.land(entry);
      }
      wait = 250;
    } catch (e) {
      if (stopped) return;
      if (c.signal.aborted && c.signal.reason !== "timeout") continue;
      if (e instanceof Ended) {
        linkStats.lost("expired");
        if (await reconnect(activeKeys)) continue;
        return refused();
      }
      // A host that is older than this page does not know the question.
      if (light && e instanceof Refused && e.message === "format") {
        light = undefined;
        continue;
      }
      cached = undefined;
      if (e instanceof Error && e.message === "resync") {
        linkStats.fault("sync");
        since = 0;
        rows = [];
        if (light !== undefined) light = true;
        continue;
      }
      linkStats.lost(
        !navigator.onLine
          ? "offline"
          : c.signal.reason === "timeout"
            ? "timeout"
            : e instanceof Error && e.message === "rate"
              ? "rate"
              : "network",
      );
      ui.lost();
      await waitForConnection(wait);
      wait = Math.min(4500, wait * 2);
    } finally {
      clearTimeout(t!);
    }
  }
}
async function boot() {
  const invite = trial || daily ? "" : location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  try {
    if (invite) {
      keys = await pair(invite, "", AbortSignal.timeout(8000));
      try {
        await save(keys);
      } catch {
        /* Private sessions without storage still work until reload. */
      }
    } else keys = await restore().catch(() => null);
    if (activeSite) {
      const display = () => {
        const back = document.getElementById("backToPrimary")!,
          login = document.getElementById("loginPeer") as HTMLAnchorElement;
        back.hidden = login.hidden = false;
        back.textContent = isEnglish() ? "Back to main host" : "返回主入口";
        login.textContent =
          (isEnglish() ? "Sign in to " : "登录 ") +
          siteName(activeSite) +
          " · " +
          new URL(activeSite).hostname;
        login.href = activeSite + "/";
        back.onclick = () => jumpSite("", { type: "home" });
      };
      display();
      onLanguageChange(display);
    }
    if (daily && !keys && (!!destination || matchMedia("(display-mode: standalone)").matches)) {
      keys = (await adopt().catch(() => null)) ?? null;
      adopted = !!keys;
      keys ??= (await resumeChannel(() => passive(activeSite)).catch(() => null)) ?? null;
      if (keys && cold) openAfterLogin = { type: "home" };
    }
    if (daily && (!keys || (Date.now() >= keys.expires && !(await reconnect(keys))))) {
      await dailyConnect();
      return;
    }
    if (trial && (!keys || Date.now() >= keys.expires)) {
      const text = $("gateText"),
        button = $<HTMLButtonElement>("retry");
      gateText(text, () =>
        msg("连接 Mac 的隔离会话，试用 YOLO 自动写入。模型使用固定回复，请勿输入真实资料。"),
      );
      button.hidden = false;
      $("gateDetail").hidden = false;
      button.onclick = async () => {
        if (button.disabled) return;
        button.disabled = true;
        gateText(button, () => msg("正在连接 Mac…"));
        try {
          keys = await enterTrial("", AbortSignal.timeout(30000));
          try {
            await save(keys);
          } catch {}
          await poll();
        } catch {
          button.disabled = false;
          gateText(button, () => msg("重新连接"));
          gateText(text, () => msg("连接未完成。请刷新页面确认登录状态，或稍后重试。"));
        }
      };
      return;
    }
    if (!keys) {
      ui.clear(() => msg("请从 Mac 上新生成的配对链接进入。"));
      return;
    }
    await poll();
  } catch {
    ui.clear(() => msg("配对链接已失效或无法连接。请在 Mac 重新生成。"));
  }
}
async function dailyConnect() {
  const label = $("gateText"),
    button = $<HTMLButtonElement>("retry"),
    detail = $("gateDetail"),
    binding = $("binding");
  const keep = $<HTMLButtonElement>("keepPairing");
  const title = $("gateTitle");
  let checking = false,
    until = 0,
    timer = 0,
    queued = false,
    paused = false;
  let identity: CryptoKeyPair | undefined;
  function unavailable() {
    gateText(title, () => msg("无法读取浏览器密钥"));
    gateText(label, () => msg("请回到原来绑定的 Safari 普通窗口，允许网站保存本机数据。"));
    gateText(detail, () => msg("无需清除网站数据。清除后可能需要重新核对设备。"));
    keep.hidden = binding.hidden = true;
    button.hidden = false;
    gateText(button, () => msg("重新检查"));
    button.onclick = () => location.reload();
  }
  function pausePending(expired = false) {
    paused = true;
    until = 0;
    clearTimeout(timer);
    binding.hidden = keep.hidden = true;
    binding.textContent = "";
    gateText(title, () => (expired ? msg("设备编号已过期") : msg("已停止等待")));
    gateText(label, () => msg("请回到原先绑定的 Safari 窗口。"));
    gateText(detail, () =>
      expired
        ? msg("如需更换设备，可重新申请编号。")
        : msg("未确认的编号会在发出十分钟后失效。保留原绑定时，直接关闭本页即可。"),
    );
    gateText(button, () => msg("重新检查本浏览器"));
    button.onclick = () => location.reload();
  }
  keep.onclick = () => pausePending();
  detail.hidden = false;
  button.hidden = true;
  gateText(title, () => msg("连接你的 Mac"));
  try {
    identity = await readIdentity();
  } catch {
    unavailable();
    return;
  }
  // A local key can belong to an unconfirmed browser. This hint never authorizes a login.
  const waitHint = scoped("pocket-awaiting-device");
  let awaiting = false;
  try {
    awaiting = localStorage.getItem(waitHint) === "1";
  } catch {}
  const canReconnect = !!identity && !awaiting;
  // What a tap on the button means. Only a page that says so takes over from another one.
  let tap: LoginBy = canReconnect ? "open" : "page";
  if (canReconnect) {
    gateText(label, () => msg("新建会话或接续 Mac 上的工作。"));
    gateText(detail, () => msg("新会话使用真实模型。原生会话沿用 Mac 权限，隔离会话在工作区自动执行工具。"));
    gateText(button, () => msg("连接我的 Mac"));
  } else if (identity) {
    gateText(title, () => msg("本浏览器上次未完成绑定"));
    gateText(label, () => msg("已绑定的设备不受影响。"));
    gateText(detail, () => msg("如果刚在 Mac 确认过本浏览器，可继续核对。"));
    gateText(button, () => msg("继续核对"));
  } else {
    const step = homeScreenStep();
    gateText(title, () => (step ? msg("添加到主屏幕，接收通知") : msg("首次连接")));
    gateText(label, () =>
      step
        ? homeScreenStep() + msg("\n再从新图标进入，会显示设备编号。")
        : msg("申请设备编号后，在 Mac 项目目录运行\n./omp-pocket pair"),
    );
    gateText(detail, () =>
      step
        ? msg("只用网页可直接申请。已配对请用原来的图标或浏览器。")
        : msg("已配对请用原来的入口。连接后输入 /notify 可设置通知。"),
    );
    gateText(button, () => msg("申请设备编号"));
  }
  button.hidden = false;
  function stopAsking(
    heading: () => string,
    text: () => string,
    more: () => string,
    again = () => msg("重新申请"),
    next: LoginBy = "ask",
  ) {
    tap = next;
    until = 0;
    queued = false;
    binding.hidden = keep.hidden = true;
    binding.textContent = "";
    gateText(title, heading);
    gateText(label, text);
    gateText(detail, more);
    detail.hidden = false;
    gateText(button, again);
  }
  async function login(quiet = false, by: LoginBy = "page") {
    if (stopped || checking || paused || (keys && keys.expires > Date.now())) return;
    clearTimeout(timer);
    if (until && Date.now() >= until) {
      pausePending(!queued);
      return;
    }
    if (document.hidden && quiet) {
      timer = window.setTimeout(() => void login(true), 3000);
      return;
    }
    checking = true;
    if (!quiet) {
      button.disabled = true;
      gateText(button, () => msg("连接中…"));
    }
    try {
      if (!identity)
        try {
          // Before there is a key, so that a second tab never takes it for a paired one.
          try {
            localStorage.setItem(waitHint, "1");
          } catch {}
          identity = await enrollIdentity();
        } catch {
          unavailable();
          return;
        }
      const signed = await enterTrial(
        "",
        AbortSignal.timeout(22000),
        identity,
        undefined,
        activeSite || undefined,
        { kind: deviceKind(), by },
      );
      if (paused || stopped) return;
      try {
        localStorage.removeItem(waitHint);
      } catch {}
      keys = signed;
      if (cold && canReconnect && !openAfterLogin) openAfterLogin = { type: "home" };
      keep.hidden = true;
      binding.hidden = true;
      binding.textContent = "";
      detail.hidden = true;
      button.hidden = true;
      gateText(label, () => msg("正在同步工作区…"));
      try {
        await save(keys);
      } catch {}
      void poll();
    } catch (e) {
      if (paused || stopped) return;
      if (e instanceof AwaitingDevice) {
        try {
          localStorage.setItem(waitHint, "1");
        } catch {}
        const code = e.code.slice(0, 4) + " " + e.code.slice(4);
        // The last look is a little earlier, so that the page never goes on to the next code.
        if (!until || queued) until = e.until - 10000;
        queued = false;
        tap = "page";
        binding.textContent = code;
        binding.hidden = false;
        // From the page of another computer nobody can allow it.
        const others = e.others && !activeSite;
        gateText(title, () => (others ? msg("等待允许") : msg("本浏览器尚未绑定")));
        gateText(label, () =>
          others
            ? msg("在已配对的设备上打开 Pocket，编号一致就点「允许」。")
            : msg("请在自己的 Mac 核对编号，其他设备可以继续使用。"),
        );
        gateText(detail, () =>
          others
            ? msg(
                "允许后这里会自动进入。编号 10 分钟有效。手边没有已配对的设备，就在 Mac 项目目录运行 ./omp-pocket pair。",
              )
            : msg("在 Mac 项目目录运行 ./omp-pocket pair。编号 10 分钟有效，可选择保留旧设备。"),
        );
        keep.hidden = false;
        gateText(button, () => (others ? msg("已经允许") : msg("已在 Mac 确认")));
        if (Date.now() < until)
          timer = window.setTimeout(() => void login(true), Math.min(3000, until - Date.now()));
        else pausePending(true);
      } else if (e instanceof RefusedDevice)
        stopAsking(
          () => msg("没有被允许"),
          () => msg("这次申请被拒绝了。"),
          () => msg("如果是点错了，过一分钟再重新申请。"),
        );
      else if (e instanceof OpenElsewhere) {
        try {
          localStorage.removeItem(waitHint);
        } catch {}
        // It would take the connection away from the tab the owner works in.
        stopAsking(
          () => msg("已在另一个标签页打开"),
          () => msg("这个浏览器已经配对好了。"),
          () => msg("在这里打开后，那个标签页会断开。"),
          () => msg("在这里打开"),
          "open",
        );
      } else if (e instanceof OthersFirst && e.paused) {
        const at = new Date(e.until + 60000).toLocaleTimeString(uiLocale(), {
          hour: "2-digit",
          minute: "2-digit",
        });
        stopAsking(
          () => msg("暂时不能申请"),
          () => msg("刚才连续拒绝了三次，先暂停一会儿。"),
          () => msg("请在 ") + at + msg(" 以后再点「重新申请」。"),
        );
      } else if (e instanceof OthersFirst) {
        const end = queued ? until : Date.now() + 600000;
        stopAsking(
          () => msg("请稍等"),
          () => msg("另一台设备正在等待核对。"),
          () => msg("处理完那台，或者那台离开申请页面后，这里会自动显示编号。"),
        );
        queued = true;
        until = end;
        timer = window.setTimeout(() => void login(true), 3000);
      } else {
        gateText(label, () => msg("连接未完成，请刷新确认登录，或检查 Mac 是否在线。"));
        gateText(button, () => msg("重新连接"));
        if (quiet && Date.now() < until) timer = window.setTimeout(() => void login(true), 6500);
      }
    } finally {
      checking = false;
      button.disabled = false;
    }
  }
  button.onclick = () => void login(false, tap);
  // Signed in is all it takes to get a code. Safari on a phone comes later, after the Home Screen hint.
  if (!canReconnect && !activeSite && !homeScreenStep()) void login();
  try {
    if (sessionStorage.getItem(scoped("pocket-connection-action")) === "reconnect") {
      sessionStorage.removeItem(scoped("pocket-connection-action"));
      if (canReconnect) void login(false, "open");
    }
  } catch {}
}
function away() {
  if (daily && !stopped && keys?.kid) {
    const hold = ui.version() >= able.finish ? ui.presence().hold : undefined;
    void sleeping(keys, hold).catch(() => {});
  }
}
window.addEventListener("pagehide", () => {
  ui.persist();
  away();
});
window.addEventListener("online", restart);
window.addEventListener("offline", () => {
  if (keys && !stopped) linkStats.lost("offline");
  ui.lost();
  restart();
});
window.addEventListener("pageshow", () => {
  if (keys) restart();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) restart();
  else away();
});
void boot();
