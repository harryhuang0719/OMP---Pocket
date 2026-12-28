// Two independent signed browser profiles. All data, including the OMP model, is synthetic.
import { spawn } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] || "chromium",
  engine = mode === "webkit" ? webkit : chromium;
const backend = spawn("bun", ["tests/preview.ts", "terminal"], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
});
const rl = createInterface({ input: backend.stdout }),
  ready = once(rl, "line");
const browser = await engine.launch({
  headless: true,
  ...(mode === "webkit" ? { executablePath: process.env.POCKET_WEBKIT } : {}),
});
let home, tablet, origin;
const errors = [];
async function mac(cmd) {
  const reply = once(rl, "line");
  backend.stdin.write(cmd + "\n");
  return (await reply)[0];
}
async function sign(size, add = false) {
  const ctx = await browser.newContext({
    locale: "zh-CN",
    viewport: size,
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    colorScheme: add ? "dark" : "light",
    acceptDownloads: true,
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(12500);
  p.on("pageerror", (e) => {
    errors.push(e.message);
  });
  p.on("request", (req) => {
    if (!req.url().startsWith(origin) && !req.url().startsWith("blob:")) errors.push("external");
  });
  await p.goto(origin);
  await p.locator("#retry").tap();
  const pending = p.locator("#binding");
  await pending.waitFor({ state: "visible" });
  const code = (await pending.innerText()).replaceAll(" ", "");
  assert.match(code, /^[0-9A-F]{8}$/);
  assert.equal(await mac((add ? "add " : "bind ") + code), add ? "added" : "linked");
  await p.locator("#retry").tap();
  await p.locator("#shell").waitFor({ state: "visible" });
  return p;
}
async function typed(p, msg) {
  await p.locator("#input").fill(msg);
  await p.locator("#send").tap();
}
const show = (p, id) => p.locator("#" + id).waitFor({ state: "visible" });
const hide = (p, id) => p.locator("#" + id).waitFor({ state: "hidden" });
const shot = async (p, key) => {
  const dir = process.env.POCKET_QA_OUT;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await p.waitForTimeout(260);
  await p.screenshot({ path: resolve(dir, mode + "-" + key + ".png"), scale: "css" });
};
async function fits(p) {
  const fit = await p.evaluate(() => {
    const ids = ["#center", "#centerTabs", "#centerClose", "#composer", "#send", "#recover"];
    return ids.flatMap((q) => {
      const el = document.querySelector(q),
        b = el.getBoundingClientRect();
      if (!b.width || !b.height) return [];
      return b.left < -1 ||
        b.top < -1 ||
        b.bottom > innerHeight + 1 ||
        b.right > innerWidth + 1 ||
        el.scrollWidth > el.clientWidth + 2
        ? [q]
        : [];
    });
  });
  assert.deepEqual(fit, []);
}
try {
  origin = (await ready)[0].split(" ")[1];
  assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
  home = await sign({ width: 393, height: 852 });
  await typed(home, "/new 交接验证");
  await home.getByRole("heading", { name: "交接验证" }).waitFor({ timeout: 20000 });
  await home.locator("#input").fill("没有发送的内容 897Q");
  await home.waitForFunction(() =>
    Object.keys(localStorage).some((k) => k.startsWith("pocket-note-") && k.endsWith(":draft")),
  );
  assert(!(await home.evaluate(() => JSON.stringify(localStorage))).includes("897Q"));
  await home.reload();
  await show(home, "shell");
  await show(home, "recoverUse");
  assert.equal(await home.locator("#input").inputValue(), "");
  await shot(home, "recovery");
  await home.locator("#recoverUse").tap();
  assert.equal(await home.locator("#input").inputValue(), "没有发送的内容 897Q");
  await home.locator("#input").fill("");
  await hide(home, "recover");
  console.log(mode, "PASS encrypted draft offered after reload, no auto-send");
  await typed(home, "请汇报当前进度");
  await home.locator("#entries .assistant").last().waitFor();
  await typed(home, "/tasks");
  await show(home, "center");
  await home.locator("#jobEvents [data-kind=finished]").first().waitFor();
  await fits(home);
  assert(!(await home.locator("#center").innerText()).includes("NaN"));
  await shot(home, "finished");
  await home.locator('[data-panel="notify"]').tap();
  await show(home, "pushDetail");
  await shot(home, "notify");
  if (mode === "chromium") {
    // Use the real service worker on loopback but fake the browser permission,
    // provider endpoint and subscription. The fixture also refuses all provider traffic.
    await home.evaluate(
      ({ keys }) => {
        const permissions = {
          permission: "default",
          requestPermission: async () => {
            permissions.permission = "granted";
            return "granted";
          },
        };
        Object.defineProperty(window, "Notification", { configurable: true, value: permissions });
        let sub = null,
          hidden = false,
          count = 0;
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        // iOS drops a subscription, or the owner changes the setting, while Pocket is away.
        window.returnAfter = (change) => {
          hidden = true;
          document.dispatchEvent(new Event("visibilitychange"));
          if (change === "dropped") sub = null;
          else permissions.permission = change;
          hidden = false;
          document.dispatchEvent(new Event("visibilitychange"));
        };
        window.subscriptions = () => count;
        PushManager.prototype.getSubscription = async () => sub;
        PushManager.prototype.subscribe = async (options) => {
          count++;
          sub = {
            options,
            unsubscribe: async () => {
              sub = null;
              return true;
            },
            toJSON: () => ({ endpoint: "https://web.push.apple.com/fixture-only", keys }),
          };
          return sub;
        };
      },
      {
        keys: {
          p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
          auth: randomBytes(16).toString("base64url"),
        },
      },
    );
    await home.locator("[data-panel=tasks]").tap();
    await home.locator("[data-panel=notify]").tap();
    assert.equal(await home.evaluate(() => Notification.permission), "default");
    await home.locator("[data-push=all]").tap();
    await show(home, "pushTest");
    assert(
      (await home.evaluate(async () => (await navigator.serviceWorker.ready).active.scriptURL)).endsWith(
        "/notify.js",
      ),
    );
    assert.equal(await home.locator("[data-push=all]").getAttribute("aria-pressed"), "true");
    await shot(home, "optin");
    await home.locator("[data-push=important]").tap();
    await home.waitForFunction(
      () => document.querySelector("[data-push=important]").getAttribute("aria-pressed") === "true",
    );
    await home.locator("#centerClose").tap();
    await home.evaluate(() => window.returnAfter("dropped"));
    await home.waitForFunction(() => window.subscriptions() === 2);
    await home.locator("#toast").filter({ hasText: "已自动恢复" }).waitFor();
    assert(await home.locator("#pushLost").isHidden());
    await home.evaluate(() => window.returnAfter("denied"));
    await show(home, "pushLost");
    await fits(home);
    await shot(home, "alerts-stopped");
    await home.locator("#pushLost").tap();
    await home.locator("#pushDetail").filter({ hasText: "系统设置" }).waitFor();
    await home.evaluate(() => window.returnAfter("granted"));
    await hide(home, "pushLost");
    assert.equal(await home.evaluate(() => window.subscriptions()), 2);
    console.log(mode, "PASS dropped subscription renewed without a tap, lost permission shown until fixed");
    await home.locator("[data-push=off]").tap();
    await hide(home, "pushTest");
    await home.waitForFunction(
      () => document.querySelector("[data-push=off]").getAttribute("aria-pressed") === "true",
    );
    console.log(
      mode,
      "PASS worker registered, explicit opt-in, notification modes and unsubscribe using offline test subscription",
    );
  }
  await home.locator("#centerClose").tap();
  assert.equal(await mac("outputs"), "ready-files");
  await typed(home, "/get");
  await home.locator(".getFile").first().waitFor();
  assert.equal(await home.locator(".getFile").count(), 2);
  await shot(home, "files");
  await home.locator(".getFile").filter({ hasText: "测试结果" }).tap();
  await show(home, "getContent");
  const link = home.locator("a.getPrimary");
  await link.waitFor();
  const file = home.waitForEvent("download");
  await link.tap();
  const got = await file;
  assert.equal(got.suggestedFilename(), "测试结果.txt");
  assert.deepEqual(readFileSync(await got.path()), Buffer.alloc(910000, 65));
  await home.locator(".receive button").filter({ hasText: "返回列表" }).tap();
  await home.locator(".getFile").filter({ hasText: "应用图标" }).tap();
  await home.locator(".getPicture").waitFor();
  await home.locator(".getPicture").evaluate((v) => v.decode());
  await shot(home, "preview");
  await home.locator("#centerClose").tap();
  console.log(mode, "PASS encrypted two-chunk download, exact bytes and image preview");
  const bad = [];
  let retries = 0;
  await home.route("**/v1", async (route) => {
    const data = route.request().postDataBuffer();
    if (!data || data.length < 900000) return route.continue();
    const result = await route.fetch();
    if (!result.ok()) bad.push(result.status());
    retries++;
    if (retries === 1) return route.abort();
    await route.fulfill({ response: result });
  });
  const picker = home.waitForEvent("filechooser");
  await home.locator("#pickAttachment").tap();
  await (
    await picker
  ).setFiles({ name: "续传测试.txt", mimeType: "text/plain", buffer: Buffer.alloc(1800000, 66) });
  await show(home, "fileDraft");
  await typed(home, "核对续传样本");
  await hide(home, "fileDraft");
  assert.equal(retries, 3);
  assert.deepEqual(bad, []);
  await home.waitForFunction(() => document.querySelector("#entries").textContent.includes("续传测试.txt"));
  assert.equal(await home.locator("#entries .phone").filter({ hasText: "核对续传样本" }).count(), 1);
  await home.unroute("**/v1");
  console.log(mode, "PASS lost acknowledgment, same chunk retried, exactly one prompt");
  await home.waitForFunction(
    () => document.getElementById("busyActions").hidden && document.getElementById("progress").hidden,
  );
  // Drop the reply after OMP accepted the action, then drop a request before dispatch.
  let interrupted = 0;
  await home.route("**/v1", async (route) => {
    const n = route.request().postDataBuffer()?.length ?? 0;
    if (n < 1800 || n >= 8000) return route.continue();
    interrupted++;
    if (interrupted === 1) await route.fetch();
    await route.abort();
  });
  await typed(home, "收到但回执丢失 " + "测".repeat(520));
  await home.locator("#entries .phone").filter({ hasText: "收到但回执丢失" }).first().waitFor();
  await home.waitForFunction(
    () => document.getElementById("progress").hidden && document.getElementById("busyActions").hidden,
  );
  assert.equal(await home.locator("#entries .phone").filter({ hasText: "收到但回执丢失" }).count(), 1);
  assert.equal(interrupted, 1);
  await typed(home, "没有到达电脑 " + "测".repeat(520));
  await show(home, "recoverUse");
  assert.equal(await home.locator("#recoverUse").innerText(), "核对回执");
  await home.locator("#recoverUse").tap();
  await home.waitForFunction(() => !document.getElementById("recoverUse").disabled);
  assert.equal(interrupted, 2);
  assert.equal(await home.locator("#entries .phone").filter({ hasText: "没有到达电脑" }).count(), 0);
  await home.unroute("**/v1");
  await home.locator("#recoverDrop").tap();
  console.log(
    mode,
    "PASS lost final response checked by receipt, undelivered task stays local, no automatic retry",
  );
  await home.locator("#input").fill("跨设备时留在手机");
  // Rotate the ephemeral channel, preserving the device trust. Resume is passive.
  const resumed = home.waitForRequest(
    (q) => q.url() === origin + "trial" && q.postData()?.startsWith("resume:"),
  );
  const reentered = home.waitForResponse((q) => q.url() === origin + "enter" && q.status() === 200);
  await mac("revoke");
  await resumed;
  await reentered;
  assert.equal(await home.locator("#input").inputValue(), "跨设备时留在手机");
  assert(await home.locator("#shell").isVisible());
  console.log(mode, "PASS passive renewal preserves the current draft and channel control");
  tablet = await sign({ width: 1024, height: 768 }, true);
  await show(tablet, "observing");
  assert.equal(await tablet.locator("#input").inputValue(), "");
  await tablet.locator("#input").fill("旁观设备无法发送");
  assert(await tablet.locator("#send").isDisabled());
  await tablet.locator("#input").fill("");
  await tablet.locator("#takeHere").tap();
  await show(tablet, "claimControl");
  await shot(tablet, "take");
  await tablet.locator("#claimControl").tap();
  await hide(tablet, "observing");
  await show(home, "observing");
  await tablet.locator("#centerClose").tap();
  assert.equal(await home.locator("#input").inputValue(), "跨设备时留在手机");
  await typed(tablet, "第二轮，继续在电脑上确认");
  await home.locator("#entries .assistant").filter({ hasText: "同一条记录" }).last().waitFor();
  await home.locator("#takeHere").tap();
  await home.locator("#claimControl").tap();
  await hide(home, "observing");
  await show(tablet, "observing");
  await home.locator("#centerClose").tap();
  await home.locator("#input").fill("");
  console.log(
    mode,
    "PASS observer disabled, explicit handoff in both directions, both devices see the reply",
  );
  await typed(home, "/tasks");
  await show(home, "center");
  for (const [width, height] of [
    [320, 568],
    [568, 230],
    [375, 667],
    [852, 393],
    [669, 951],
    [951, 669],
    [768, 1024],
    [1366, 1024],
  ]) {
    await home.setViewportSize({ width, height });
    await home.waitForTimeout(320);
    await fits(home);
  }
  await shot(home, "wide");
  await home.locator("#centerClose").tap();
  await tablet.locator("#signout").evaluate((b) => b.click());
  await show(tablet, "gate");
  await home.locator("#input").fill("/context");
  await home.locator("#send").tap();
  await home.locator("#entries").getByText("窗口", { exact: false }).last().waitFor();
  assert.deepEqual(errors, []);
  console.log(mode, "PASS compact and wide sheets, second device leaves without disconnecting the first");
} catch (e) {
  if (home) await shot(home, "error");
  if (tablet) await shot(tablet, "error-tablet");
  console.log(mode, "browser errors", errors.slice(0, 4));
  throw e;
} finally {
  await browser.close();
  if (backend.exitCode === null) {
    backend.stdin.write("stop\n");
    await once(backend, "exit");
  }
  rl.close();
}
