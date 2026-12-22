// Normal user gestures against a local-only copy of the trial. Does not visit any Cloudflare site.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = spawn("bun", ["tests/preview.ts"], { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
const rl = createInterface({ input: server.stdout });
const textErrors = [];
let origin;
async function snapshot(p, name) {
  await p.waitForTimeout(300);
  if (process.env.POCKET_SHOTS)
    await p.screenshot({ path: resolve(root, "docs/evidence", name + ".png"), scale: "css" });
}
function tap(p, id) {
  return p.locator("#" + id).tap({ timeout: 5000 });
}
async function type(p, value) {
  await p.locator("#input").fill(value);
  await tap(p, "send");
}
async function idle(p) {
  await p.waitForFunction(
    () =>
      document.querySelector("#busyActions").hidden &&
      document.querySelector("#pending").hidden &&
      !document.querySelector("#shell").hidden,
    undefined,
    { timeout: 10000 },
  );
}
async function has(p, text) {
  await p.waitForFunction((t) => document.querySelector("#entries")?.innerText.includes(t), text, {
    timeout: 12000,
  });
}
async function fit(p) {
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const r = await p.evaluate(() => {
    const ids = Array.from(document.querySelectorAll("[id]"), (x) => x.id);
    const bad = Array.from(
      document.querySelectorAll(
        "header, footer, #composer, #send, #input, #busyActions, #queue, #steer, #stop, #probe, #slow, #hint, #receipt, #retry, #info",
      ),
    )
      .filter((x) => {
        const r = x.getBoundingClientRect();
        return (
          r.width &&
          r.height &&
          (r.left < -0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5)
        );
      })
      .map((x) => x.id || x.tagName);
    return {
      bad,
      dupes: ids.filter((id, i) => ids.indexOf(id) !== i),
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      feed: document.querySelector("#feed")?.scrollWidth - document.querySelector("#feed")?.clientWidth,
    };
  });
  assert.deepEqual(r, { bad: [], dupes: [], overflow: 0, feed: 0 });
}
async function connect(p) {
  await p.goto(origin);
  await p.locator("#retry").waitFor({ state: "visible" });
  await fit(p);
  await snapshot(p, "trial-start");
  await tap(p, "retry");
  await p.locator("#probe").waitFor({ state: "visible", timeout: 30000 });
  await fit(p);
  await snapshot(p, "trial-connected");
}
async function run(browser, name) {
  const ctx = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => textErrors.push(e.name));
  const bad = [];
  p.on("request", (r) => {
    if (!r.url().startsWith(origin)) bad.push(new URL(r.url()).origin);
  });
  await connect(p);
  await tap(p, "slow");
  await p.locator("#stop").waitFor({ state: "visible" });
  await type(p, "撤下这条排队消息");
  await p.locator("#pending").waitFor({ state: "visible" });
  await fit(p);
  await snapshot(p, "trial-queued");
  await tap(p, "stop");
  await p.locator("#saved").waitFor({ state: "visible" });
  await idle(p);
  await snapshot(p, "trial-stopped");
  assert.ok(!(await p.locator("#entries").textContent()).includes("撤下这条排队消息"));
  await tap(p, "restore");
  assert.equal(await p.inputValue("#input"), "撤下这条排队消息");
  await p.locator("#input").fill("");
  await tap(p, "probe");
  await p.locator("#receipt").waitFor({ state: "visible" });
  await idle(p);
  const r1 = await p.locator("#receipt").innerText();
  assert.match(r1, /文件已核验 · [0-9A-F]{6}/);
  await snapshot(p, "trial-proof");
  await fit(p);
  await type(p, "记住代号 LIME33");
  await has(p, "已记录");
  await idle(p);
  await p.reload();
  await p.locator("#shell").waitFor({ state: "visible" });
  await type(p, "代号是什么");
  await has(p, "记录的代号是 LIME33");
  await idle(p);
  await snapshot(p, "trial-memory");
  await tap(p, "probe");
  await p.waitForFunction(
    (old) => {
      const e = document.querySelector("#receipt");
      return !e.hidden && e.innerText !== old;
    },
    r1,
    { timeout: 7500 },
  );
  await idle(p);
  await ctx.setOffline(true);
  await p.locator("#input").fill("草稿仅在当前页");
  await p.locator("#banner").waitFor({ state: "visible" });
  assert(await p.locator("#send").isDisabled());
  await ctx.setOffline(false);
  await p.locator("#banner").waitFor({ state: "hidden", timeout: 4500 });
  assert.equal(await p.inputValue("#input"), "草稿仅在当前页");
  assert(await p.locator("#send").isEnabled());
  await p.locator("#input").fill("");
  await tap(p, "slow");
  await p.locator("#busyActions").waitFor({ state: "visible" });
  await tap(p, "steer");
  assert.equal(await p.locator("#steer").getAttribute("aria-pressed"), "true");
  await tap(p, "queue");
  assert.equal(await p.locator("#queue").getAttribute("aria-pressed"), "true");
  await type(p, "排队后应只运行一次");
  await p.locator("#pending").waitFor({ state: "visible" });
  await has(p, "排队后应只运行一次");
  await idle(p);
  assert.equal(await p.locator("#entries .phone").filter({ hasText: "排队后应只运行一次" }).count(), 1);
  await tap(p, "slow");
  await p.locator("#busyActions").waitFor({ state: "visible" });
  await tap(p, "steer");
  await type(p, "即时补充一条");
  await has(p, "即时补充一条");
  await idle(p);
  server.stdin.write("mac\n");
  await has(p, "两台设备的消息在同一条记录里");
  await idle(p);
  await p.locator("#feed").evaluate((e) => e.scrollTo(0, 0));
  await tap(p, "jump");
  await p.locator("#jump").waitFor({ state: "hidden" });
  await p.setViewportSize({ width: 320, height: 568 });
  await fit(p);
  await snapshot(p, "trial-small");
  await p.locator("#input").fill("啊A".repeat(249));
  await fit(p);
  await p.locator("#input").fill("");
  await p.setViewportSize({ width: 640, height: 355 });
  await fit(p);
  await p.setViewportSize({ width: 390, height: 844 });
  await tap(p, "openInfo");
  await fit(p);
  await snapshot(p, "trial-info");
  await tap(p, "closeInfo");
  await tap(p, "openInfo");
  await tap(p, "signout");
  await p.getByText("返回测试入口").waitFor({ state: "visible" });
  assert.equal(await p.locator("#shell").isVisible(), false);
  await tap(p, "retry");
  await p.getByText("连接隔离会话", { exact: true }).waitFor({ state: "visible" });
  assert.deepEqual(bad, []);
  assert.deepEqual(textErrors, []);
  console.log(
    name,
    "OK: login UI, queue and stop, recovery, repeated YOLO, refresh, reconnect, steer, Mac, sign-out, viewport checks",
  );
  await ctx.close();
}
async function demo(browser) {
  const url = pathToFileURL(resolve(root, "OMP-Pocket.html")).href + "#terminal";
  const c = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
  });
  const p = await c.newPage();
  const net = [];
  p.on("request", (r) => {
    if (!r.url().startsWith("file:")) net.push(r.resourceType());
  });
  await p.goto(url);
  await fit(p);
  await p.locator("#input").fill("在第一条会话里");
  await tap(p, "openDrawer");
  await p.locator(".room").nth(1).tap();
  assert.equal(await p.inputValue("#input"), "");
  await tap(p, "openDrawer");
  await p.locator(".room").nth(2).tap();
  // The terminal accepts local slash navigation even in a view-only session. Plain prompts cannot be sent.
  assert.equal(await p.locator("#mode").textContent(), "只读");
  const before = await p.locator("#entries .line").count();
  await p.locator("#input").fill("不可送达");
  assert(await p.locator("#send").isDisabled());
  await p.locator("#input").press("Enter");
  assert.equal(await p.locator("#entries .line").count(), before);
  await p.locator("#input").fill("/");
  assert(await p.locator("#menu").isVisible());
  assert.equal(await p.locator("#choices .option").filter({ hasText: "/steer" }).count(), 0);
  await tap(p, "escapeKey");
  await tap(p, "openDrawer");
  await p.locator(".room").first().tap();
  assert.equal(await p.inputValue("#input"), "在第一条会话里");
  await tap(p, "openDrawer");
  await tap(p, "closeDrawer");
  await tap(p, "openInfo");
  await tap(p, "signout");
  await p.waitForLoadState("load");
  await p.locator("#shell").waitFor({ state: "visible" });
  assert.deepEqual(net, []);
  await c.close();
  console.log("Offline demo OK: switching conversations, drafts isolated, read-only, reset and zero network");
}
let browser;
try {
  const [line] = await once(rl, "line");
  origin = line.split(" ")[1];
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const name = process.argv[2] || "chromium";
  browser =
    name === "webkit"
      ? await webkit.launch({ headless: true, executablePath: process.env.POCKET_WEBKIT })
      : await chromium.launch({ headless: true });
  console.log(name, browser.version());
  await demo(browser);
  await run(browser, name);
} finally {
  if (browser) await browser.close();
  if (server.exitCode === null) {
    server.stdin.write("stop\n");
    await once(server, "exit");
  }
  rl.close();
}
