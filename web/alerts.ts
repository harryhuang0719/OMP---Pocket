import { activeSite } from "./sites.ts";
import { msg, isEnglish } from "./locale.ts";
import { $, toast } from "./render.ts";
import { able } from "../src/lifecycle.ts";
import type { WaitingItem, WaitingSeen } from "../src/waiting-types.ts";
import type { Catalog } from "./ui.ts";
import type { Auxiliary, Peer } from "./center.ts";

// The owner has seen what was in front for this long. A glance counts for nothing.
const glance = 3000;

function decode(value: string) {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s + "=".repeat((4 - (s.length % 4)) % 4)), (v) => v.charCodeAt(0));
}
export const iphone = () => /iPhone|iPod/i.test(navigator.userAgent);
export const ipad = () =>
  /iPad/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ||
  (/Macintosh/.test(navigator.userAgent) && /Mobile\//.test(navigator.userAgent));
// Installation hints only. Device trust is checked separately on the Mac.
export function homeScreenStep(): string {
  if (
    matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
    return "";
  if (!ipad() && !iphone()) return "";
  const share = ipad() ? msg("分享 → 查看更多") : msg("共享");
  return msg("在 Safari 点「") + share + msg(" → 添加到主屏幕」。\n开启「作为网页 App 打开」后添加。");
}
function capability() {
  if (activeSite)
    return isEnglish()
      ? "Enable notifications on this computer’s own Home Screen app."
      : "请从这台主机自己的主屏幕图标开启通知。";
  const step = homeScreenStep();
  if (step) return step + msg("再从新图标输入 /notify 开启通知。");
  if (
    !isSecureContext ||
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  )
    return msg("此浏览器暂不支持系统推送。任务中心仍会显示进度。");
  if (Notification.permission === "denied")
    return msg("通知已被系统关闭。请在系统设置里允许 OMP Pocket 发送通知。");
  return "";
}
// What stands below the choices while nothing is in the way of an alert.
export function alertRules(push: NonNullable<Peer["push"]>) {
  return [
    // What an alert says and how often one comes are two choices.
    push.detail && push.mode === "important" ? msg("工作中的进展要选「关键节点和进度」才会提醒。") : "",
    push.rests
      ? msg(
          "你在 Mac 前、菜单栏程序（2.15 或更新）也开着时，完成、失败和以问句结尾的结果先不响，进度也不发。等你离开（Mac 锁屏，或 5 分钟没碰键盘鼠标），没看过的结果合成一条响一次。弹出题目、等你批准、改稿回来和菜单栏里不列的会话，照旧马上响。",
        )
      : "",
    push.detail
      ? msg(
          "在 Pocket 里看过的不再推送。文字由 OMP 或 Codex 写，可能含文件名，人名、公司名和金额也会照原样显示。Pocket 会去掉链接、路径和像密钥的字符，但认不全，请不要把密码和验证码写进对话。锁屏时想隐藏，可在 iPhone「设置 → 通知 → OMP Pocket → 显示预览」选「解锁时」。",
        )
      : msg(
          "在 Pocket 里看过的不再推送。锁屏只显示状态、时间和还没看的条数，不含会话名、命令、正文和文件名。",
        ),
  ]
    .filter(Boolean)
    .join(isEnglish() ? " " : "");
}
export function alerts(
  peer: () => Peer | undefined,
  send: (q: Auxiliary) => Promise<any>,
  message: (s: string) => void,
) {
  const options = Array.from(document.querySelectorAll<HTMLButtonElement>("#pushOptions button"));
  const choices = Array.from(document.querySelectorAll<HTMLButtonElement>("#pushContent button"));
  const test = $<HTMLButtonElement>("pushTest"),
    lost = $("pushLost");
  let busy = false,
    choosing = false,
    checked = false,
    updated = false,
    clearing = 0;
  function paint() {
    const current = peer()?.push,
      problem = current ? capability() : msg("此处仅预览。请连接 Mac 再启用系统通知。");
    const active = current?.mode ?? "off";
    const blocked =
      active !== "off" && (!("Notification" in window) || Notification.permission !== "granted");
    for (const button of options) {
      button.setAttribute("aria-pressed", String(button.dataset.push === active));
      button.disabled = busy || !!activeSite || !current || (button.dataset.push !== "off" && !!problem);
    }
    // Only a host that knows the choice offers it.
    const detail = current?.detail;
    $("pushContent").hidden = $("pushContentLabel").hidden =
      detail === undefined || active === "off" || !!problem || blocked;
    for (const button of choices) {
      button.setAttribute("aria-pressed", String((button.dataset.detail === "on") === !!detail));
      button.disabled = busy || choosing;
    }
    test.hidden = active === "off" || !!problem || blocked;
    test.disabled = busy;
    $("pushDetail").textContent = busy
      ? msg("正在连接推送服务…")
      : problem ||
        (current?.failed || current?.lost || blocked
          ? msg("此设备的通知需要重新开启。点选上方通知模式重试。")
          : alertRules(current!));
  }
  // A device that already gets alerts is asked once, on top of every page. Its alerts stay
  // as they were until its owner answers. The Mac keeps the answer, a no as well as a yes.
  const yes = $<HTMLButtonElement>("alertAskYes"),
    no = $<HTMLButtonElement>("alertAskNo");
  function sync() {
    const current = peer()?.push;
    yes.disabled = no.disabled = choosing;
    $("alertAsk").toggleAttribute(
      "hidden",
      !!activeSite ||
        !current ||
        current.mode === "off" ||
        current.detail !== null ||
        current.failed ||
        globalThis.Notification?.permission !== "granted",
    );
  }
  yes.onclick = () => void reveal(true, true);
  no.onclick = () => void reveal(false, true);
  async function reveal(detail: boolean, asked = false) {
    const current = peer()?.push;
    if (!current || choosing || current.detail === detail) return;
    choosing = true;
    paint();
    sync();
    try {
      await send({ op: "pushDetail", detail });
      current.detail = detail;
      // An earlier worker ignores the words. Fetch the current one now.
      void navigator.serviceWorker
        ?.getRegistration("/")
        .then((r) => r?.update())
        .catch(() => {});
      if (!asked) message(detail ? msg("以后的通知会写明任务内容。") : msg("以后的通知只写状态。"));
      else if (detail && iphone())
        toast(
          msg(
            "已开启。锁屏时想隐藏，可在 iPhone 的「设置 → 通知 → OMP Pocket」里把「显示预览」设为「解锁时」",
          ),
          9000,
        );
      else if (detail) toast(msg("已开启"));
    } catch {
      (asked ? toast : message)(msg("设置未确认。请检查系统权限与网络，再试一次。"));
    } finally {
      choosing = false;
      paint();
      sync();
    }
  }
  for (const b of choices) b.onclick = () => void reveal(b.dataset.detail === "on");
  async function subscribe(current: NonNullable<Peer["push"]>, mode: "important" | "all") {
    const bytes = decode(current.key);
    await navigator.serviceWorker.register("/notify.js", { scope: "/", updateViaCache: "none" });
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => setTimeout(() => reject(Error("timeout")), 13000)),
    ]);
    let sub = await reg.pushManager.getSubscription();
    const existing = sub?.options.applicationServerKey;
    // A subscription that the push service has dropped still looks intact from here.
    if (
      sub &&
      (current.lost ||
        (existing &&
          (existing.byteLength !== bytes.length || new Uint8Array(existing).some((n, i) => n !== bytes[i]))))
    ) {
      await sub.unsubscribe();
      sub = null;
    }
    const known = !!sub;
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    try {
      await send({ op: "push", mode, subscription: sub.toJSON() });
    } catch (e) {
      // Otherwise the next look finds one that the Mac may never have heard of.
      if (!known) await sub.unsubscribe().catch(() => false);
      throw e;
    }
    current.mode = mode;
    current.failed = false;
    current.lost = undefined;
  }
  document.addEventListener("visibilitychange", () => {
    checked &&= !document.hidden;
    clearTimeout(clearing);
  });
  // The system can end a subscription without a word, and the next alert is then
  // lost. Look once each time the page comes to the front. While the permission
  // stands, a new subscription needs no tap. Otherwise only the owner can help.
  async function check() {
    const current = peer()?.push,
      mode = current?.lost ?? current?.mode ?? "off";
    if (!current || mode === "off" || activeSite) return void lost.toggleAttribute("hidden", true);
    if (checked || busy || document.hidden) return;
    checked = busy = true;
    let ok = "Notification" in window && Notification.permission === "granted";
    try {
      const reg = await navigator.serviceWorker?.getRegistration("/");
      // After an upgrade iOS may go on with the old worker unless it is asked.
      if (!updated) void reg?.update().catch(() => {});
      updated = true;
      // The app shows it all now. iOS never clears a web app's old alerts itself.
      clearing = window.setTimeout(async () => {
        for (const old of (await reg?.getNotifications().catch(() => [])) ?? []) old.close();
      }, glance);
      if (ok && (current.lost || !(await reg?.pushManager.getSubscription()))) {
        await subscribe(current, mode);
        toast(msg("通知曾断开，已自动恢复。"));
      }
    } catch {
      ok = false;
    }
    busy = false;
    if (!ok && lost.hidden) toast(msg("这台设备收不到通知"));
    lost.toggleAttribute("hidden", ok);
    paint();
  }
  async function configure(mode: "off" | "important" | "all") {
    const current = peer()?.push;
    if (activeSite || !current || busy) return;
    message("");
    try {
      busy = true;
      paint();
      // Both prompts and test deliveries require an explicit tap, never page load.
      if (mode === "off") {
        await send({ op: "push", mode, subscription: null });
        if (navigator.serviceWorker) {
          const reg = await navigator.serviceWorker.getRegistration("/").catch(() => undefined);
          const sub = await reg?.pushManager?.getSubscription().catch(() => undefined);
          await sub?.unsubscribe().catch(() => false);
        }
        current.mode = mode;
        current.failed = false;
        current.lost = undefined;
        message(msg("已关闭此设备的系统通知。"));
        return;
      }
      if (capability()) throw Error("unsupported");
      const permission =
        Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") throw Error("permission");
      await subscribe(current, mode);
      lost.hidden = true;
      message(msg("已开启，可以发送一条测试通知。"));
    } catch (e) {
      message(
        e instanceof Error && e.message === "permission"
          ? msg("未获通知权限，应用内提醒仍可用。")
          : msg("设置未确认。请检查系统权限与网络，再试一次。"),
      );
    } finally {
      busy = false;
      paint();
    }
  }
  for (const b of options) b.onclick = () => void configure(b.dataset.push as "off" | "all" | "important");
  test.onclick = async () => {
    if (activeSite || busy) return;
    busy = true;
    paint();
    try {
      await send({ op: "pushTest" });
      message(msg("推送服务已接收。请查看系统通知中心。"));
    } catch (e) {
      message(
        e instanceof Error && e.message === "pushWait"
          ? msg("请间隔 10 秒再试。")
          : msg("发送未确认。请重新开启通知再试。"),
      );
    } finally {
      busy = false;
      paint();
    }
  };
  return { paint, sync, check };
}
// The rows that wait to be seen and stand in front: the middle is on the screen and nothing covers it.
// One that has to be scrolled to is not. Undefined: there is no such row on the page.
export function rowsInFront() {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-unseen]"));
  if (!rows.length) return;
  const front = rows.filter((row) => {
    const box = row.getBoundingClientRect();
    return (
      box.height > 0 &&
      row.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
    );
  });
  return Array.from(new Set(front.map((row) => row.dataset.unseen!)));
}
// Tells this computer which rows of another agent its owner has seen here. Both lists use this one.
export function seenRows(o: {
  demo: boolean;
  catalog: () => Pick<Catalog, "client" | "version" | "library">;
  online: () => boolean;
  front: () => string[] | undefined;
  request: (q: WaitingSeen) => Promise<{ waiting?: WaitingItem[] }>;
  // The answer is the list as it is then.
  replace: (waiting: WaitingItem[]) => void;
  site?: string;
  hidden?: () => boolean;
  // The first pointer of this device is a mouse or a trackpad, and the owner works in this page.
  fine?: () => boolean;
  focused?: () => boolean;
  now?: () => number;
}) {
  const {
    site = activeSite,
    hidden = () => document.hidden,
    fine = () => matchMedia("(pointer: fine)").matches,
    focused = () => document.hasFocus(),
    now = Date.now,
  } = o;
  // A window on a desk stays in sight while its owner works in another program. A phone shows one page
  // at a time.
  const inFront = () => !hidden() && (!fine() || focused());
  const since = new Map<string, number>(),
    told = new Set<string>(),
    missed = new Set<string>();
  let last = 0,
    timer = 0,
    here = false;
  // Only a page of this computer can say it, and only a computer that is new enough takes it.
  const takes = () =>
    !site && !!o.catalog().client?.control && o.online() && (o.catalog().version ?? 0) >= able.waiting;
  async function send(keys: string[], seen?: boolean) {
    // Whatever comes of it, these are done until a list is opened again. Otherwise a computer that
    // refuses would be asked without end, and an undo would last three seconds.
    for (const key of keys) told.add(key);
    if (o.demo) {
      const all = o.catalog().library?.waiting ?? [];
      o.replace(all.map((w) => (keys.includes(w.key) ? { ...w, seen: seen !== false } : w)));
      return true;
    }
    const epoch = o.catalog().client?.epoch;
    if (!takes() || epoch === undefined) return false;
    try {
      const reply = await o.request({
        op: "waitingSeen",
        epoch,
        keys,
        ...(seen === undefined ? {} : { seen }),
      });
      if (o.catalog().client?.epoch !== epoch || !Array.isArray(reply?.waiting)) return false;
      o.replace(reply.waiting);
      return true;
    } catch {
      return false;
    }
  }
  function look() {
    const t = now(),
      was = here;
    here = inFront();
    // Back from another program: a report that did not arrive is made again. An undo stays the last word.
    if (here && !was) {
      for (const key of missed) told.delete(key);
      missed.clear();
    }
    const keys = o.demo || !takes() || !here ? [] : (o.front() ?? []);
    // The page looks about once a second. After a longer gap it slept, and so did its owner.
    if (Math.abs(t - last) > 2500) since.clear();
    last = t;
    for (const key of since.keys()) if (!keys.includes(key)) since.delete(key);
    for (const key of keys) if (!since.has(key)) since.set(key, t);
    // An open list goes on showing as new what the computer knows of by now.
    const fresh = new Set(o.catalog().library?.waiting?.flatMap((w) => (w.seen ? [] : [w.key])));
    const due = keys
      .filter((key) => fresh.has(key) && !told.has(key) && t - since.get(key)! >= glance)
      .slice(0, 32);
    if (due.length)
      void send(due).then((ok) => {
        if (!ok) for (const key of due) missed.add(key);
      });
  }
  return {
    // What the owner tapped, not what he looked at.
    send,
    can: () => o.demo || takes(),
    look,
    // Rows were drawn. It goes on as long as there are any.
    watch() {
      if (o.demo || site || !o.front()) return;
      look();
      timer ||= window.setInterval(() => {
        if (o.front()) return look();
        clearInterval(timer);
        timer = 0;
      }, 1000);
    },
    // A list is opened, or the page went out of sight or came back. A report that did not arrive is
    // made again then.
    again() {
      since.clear();
      told.clear();
      missed.clear();
    },
  };
}
