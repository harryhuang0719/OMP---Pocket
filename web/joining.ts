import { activeSite } from "./sites.ts";
import { msg, onLanguageChange } from "./locale.ts";
import { $, toast } from "./render.ts";
import { ipad, iphone } from "./alerts.ts";
import { Refused, type DeviceKind } from "../src/channel.ts";
import type { Auxiliary, Peer } from "./center.ts";

// What this device says about itself when it asks to join.
export function deviceKind(): DeviceKind | undefined {
  if (ipad()) return "iPad";
  if (iphone()) return "iPhone";
  for (const [words, kind] of [
    [/Android/, "Android"],
    [/Macintosh/, "Mac"],
    [/Windows/, "Windows"],
    [/Linux/, "Linux"],
  ] as const)
    if (words.test(navigator.userAgent)) return kind;
}

// Another device of the owner asks to join. Whoever holds this one compares the code and lets it in.
export function joining(peer: () => Peer | undefined, send: (q: Auxiliary) => Promise<unknown>) {
  const box = $("joinAsk"),
    yes = $<HTMLButtonElement>("joinYes"),
    no = $<HTMLButtonElement>("joinNo");
  let busy = false,
    since = Infinity,
    shown = "",
    answered = "";
  // It may come up right under a finger. A tap counts once the question has been there for a moment.
  const appears = () => (since = box.offsetHeight && !document.hidden ? performance.now() : Infinity);
  document.addEventListener("visibilitychange", appears);
  document.addEventListener("close", appears, true); // A dialog may have covered it.
  new ResizeObserver(() => {
    if (!box.offsetHeight || since === Infinity) appears();
  }).observe(box);
  function sync() {
    const ask = activeSite ? undefined : peer()?.asking,
      open = !!ask && ask.code !== answered;
    box.hidden = !open;
    if (!open) return void (shown = "");
    if (shown !== ask.code || yes.hidden !== ask.full) {
      shown = ask.code;
      yes.hidden = ask.full;
      appears(); // The buttons may have changed places.
    }
    $("joinTitle").textContent = (ask.kind ?? msg("新设备")) + msg(" 想加入");
    $("joinCode").textContent = ask.code.slice(0, 4) + " " + ask.code.slice(4);
    $("joinText").textContent = ask.full
      ? msg(
          "已配对 4 台，到上限了。在 Mac 上运行 ./omp-pocket devices 查 ID，再用 ./omp-pocket revoke ID 撤销一台。",
        )
      : msg("和它屏幕上的编号一致才点允许。加入后能看全部会话，也能操作。");
    yes.disabled = no.disabled = busy;
  }
  async function answer(allow: boolean) {
    const code = shown;
    if (!code || busy || !(performance.now() - since > 700)) return;
    busy = true;
    sync();
    try {
      await send({ op: "admit", code, allow });
      answered = code;
      toast(allow ? msg("已允许，那台设备正在进入") : msg("已拒绝"));
    } catch (e) {
      toast(
        e instanceof Refused && e.message === "pair"
          ? msg("这个申请已经处理过，或者过期了")
          : msg("没有完成，请再点一次"),
      );
    } finally {
      busy = false;
      sync();
    }
  }
  yes.onclick = () => void answer(true);
  no.onclick = () => void answer(false);
  onLanguageChange(sync);
  return { sync };
}
