import { activeSite } from "./sites.ts";
import { msg, isEnglish } from "./locale.ts";
import { $, toast } from "./render.ts";
import type { Auxiliary, Peer } from "./center.ts";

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
          : detail
            ? [
                // What an alert says and how often one comes are two choices.
                active === "important" ? msg("工作中的进展要选「关键节点和进度」才会提醒。") : "",
                msg(
                  "在 Pocket 里看过的不再推送。文字由 OMP 写，可能含文件名，人名、公司名和金额也会照原样显示。Pocket 会去掉链接、路径和像密钥的字符，但认不全，请不要把密码和验证码写进对话。锁屏时想隐藏，可在 iPhone「设置 → 通知 → OMP Pocket → 显示预览」选「解锁时」。",
                ),
              ]
                .filter(Boolean)
                .join(isEnglish() ? " " : "")
            : msg(
                "在 Pocket 里看过的不再推送。锁屏只显示状态、时间和还没看的条数，不含会话名、命令、正文和文件名。",
              ));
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
      // The app shows it all now. iOS never clears a web app's old alerts itself. A glance
      // counts for nothing, here as on the Mac.
      clearing = window.setTimeout(async () => {
        for (const old of (await reg?.getNotifications().catch(() => [])) ?? []) old.close();
      }, 3000);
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
