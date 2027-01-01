import { hostLabel } from "./host-label.mjs";
import { statSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// macOS converts with sips; elsewhere ask the service code itself whether a converter is installed.
const imaging =
  process.platform === "darwin" ||
  spawnSync(
    "bun",
    [
      "-e",
      'import { findImageConverter } from "./src/attachments.ts"; process.stdout.write(String(findImageConverter() !== undefined))',
    ],
    { cwd: root, encoding: "utf8" },
  ).stdout === "true";
const backend = spawn("bun", ["tests/preview.ts", "terminal"], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
});
const rl = createInterface({ input: backend.stdout });
const firstLine = once(rl, "line");
const name = process.argv[2] || "chromium";
const browser =
  name === "webkit"
    ? await webkit.launch({ headless: true, executablePath: process.env.POCKET_WEBKIT })
    : await chromium.launch({ headless: true });
const ctx = await browser.newContext({
  locale: "zh-CN",
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
});
const page = await ctx.newPage();
const errors = [],
  external = [];
page.setDefaultTimeout(18000);
page.on("pageerror", (e) => errors.push(e.name));
const $ = (id) => page.locator("#" + id);
const tap = (id) => $(id).tap();
async function type(v) {
  await $("input").fill(v);
  await tap("send");
}
async function seen(v) {
  await page.waitForFunction((t) => document.getElementById("entries").innerText.includes(t), v, {
    timeout: 12000,
  });
}
async function latest(v) {
  await page.waitForFunction(
    (t) => document.querySelector("#entries>.line:last-child .text")?.innerText.includes(t),
    v,
    { timeout: 12000 },
  );
}
async function fit(key) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const v = await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll("[id]"), (n) => n.id);
    const cropped = [
      ...document.querySelectorAll(
        "header,#composer,#keys,#send,#statusBar,#busyActions,#info,#menu,#retry,#choices,#input,.contextline",
      ),
    ]
      .filter((n) => {
        const b = n.getBoundingClientRect();
        return (
          b.width &&
          b.height &&
          (b.left < -0.5 || b.top < -0.5 || b.right > innerWidth + 0.5 || b.bottom > innerHeight + 0.5)
        );
      })
      .map((q) => q.id || q.className);
    return {
      cropped,
      dupes: ids.length - new Set(ids).size,
      overflow: document.documentElement.scrollWidth - innerWidth,
      term: document.getElementById("feed").scrollWidth - document.getElementById("feed").clientWidth,
    };
  });
  assert.deepEqual(v, { cropped: [], dupes: 0, overflow: 0, term: 0 }, key + " " + JSON.stringify(v));
  if (process.env.POCKET_SHOTS) await page.waitForTimeout(240);
  if (process.env.POCKET_SHOTS)
    await page.screenshot({
      path: resolve(root, process.env.POCKET_SHOTS_DIR || "docs/glass/terminal", key + ".png"),
      scale: "css",
    });
}
try {
  const [line] = await firstLine;
  const url = line.split(" ")[1];
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  page.on("request", (r) => {
    const thumb =
      r.resourceType() === "image" &&
      r.url().startsWith("blob:" + url) &&
      /^[a-f0-9-]{36}$/i.test(r.url().slice(5 + url.length));
    if (!r.url().startsWith(url) && !thumb) external.push(new URL(r.url()).origin);
  });
  console.log(name, browser.version());
  await page.goto(url);
  await $("retry").waitFor({ state: "visible" });
  await fit("start");
  await asks(page);
  await $("binding").waitFor({ state: "visible" });
  const fingerprint = (await $("binding").textContent()).replace(" ", "");
  assert.match(fingerprint, /^[0-9A-F]{8}$/);
  const binding = once(rl, "line");
  backend.stdin.write("bind " + fingerprint + "\n");
  await binding;
  await $("shell").waitFor({ state: "visible", timeout: 8500 });
  await fit("home");
  console.log("PASS owner device enrollment and terminal home");
  await tap("slash");
  assert(await $("menu").isVisible());
  await fit("slash");
  await $("input").fill("/ne");
  await tap("tabKey");
  assert.equal(await $("input").inputValue(), "/new ");
  await $("input").fill("/new 代码检查");
  await $("input").press("Enter");
  await page.getByRole("heading", { name: "代码检查" }).waitFor({ state: "visible" });
  const initial = await $("shortId").textContent();
  await type("/command");
  await $("menu").waitFor({ state: "visible" });
  await fit("command");
  await tap("downKey");
  await tap("upKey");
  await tap("escapeKey");
  assert(!(await $("menu").isVisible()));
  await type("/tpyo");
  await $("clientOut").getByText("未知命令", { exact: false }).waitFor();
  assert.equal(await page.locator("#entries .phone").count(), 0);
  await type("/session");
  await latest("YOLO");
  await type("/tools");
  await latest("write");
  // Compose a real /context command from touch controls through the live client bundle.
  // The test host uses a throwaway key and a fixed local model.
  await page.setViewportSize({ width: 382, height: 580 });
  await $("input").fill("/contxt");
  await page.evaluate(() => {
    const v = window.visualViewport;
    Object.defineProperty(v, "height", { configurable: true, value: 255 });
    Object.defineProperty(v, "offsetTop", { configurable: true, value: 19 });
    v.dispatchEvent(new Event("resize"));
  });
  await $("kbdDown").waitFor({ state: "visible" });
  await $("input").fill("/co");
  await $("menu").waitFor({ state: "visible" });
  await tap("escapeKey");
  assert(await $("menu").isHidden());
  assert.equal(await $("input").inputValue(), "/co");
  await $("input").fill("/contxt");
  for (const id of ["leftKey", "leftKey", "leftKey", "rightKey"]) await tap(id);
  await page.keyboard.insertText("e");
  assert.equal(await $("input").inputValue(), "/context");
  await tap("send");
  await latest("窗口");
  await $("input").fill("草稿👨‍👩‍👧‍👦");
  await tap("leftKey");
  assert.equal(await $("input").evaluate((n) => n.selectionStart), 2);
  await tap("miniKeys");
  assert(await $("upKey").isVisible());
  await tap("upKey");
  assert.equal(await $("input").inputValue(), "/context");
  await tap("downKey");
  assert.equal(await $("input").inputValue(), "草稿👨‍👩‍👧‍👦");
  await tap("kbdDown");
  await page.evaluate(() => {
    const v = window.visualViewport;
    delete v.height;
    delete v.offsetTop;
    v.dispatchEvent(new Event("resize"));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await $("openDrawer").waitFor({ state: "visible" });
  console.log(
    "PASS compact editing with left/right, actual /context, grapheme-safe motion and history in isolated signed channel",
  );
  const commandsBeforeUsage = await $("entries").textContent();
  await type("/usage");
  await $("usageSession").getByText(/输入/).first().waitFor();
  await $("usageClose").tap();
  assert.equal(await $("entries").textContent(), commandsBeforeUsage);
  await type("/model");
  await $("menu").waitFor({ state: "visible" });
  await fit("models");
  await page.locator("#choices button").filter({ hasText: "echo-test" }).first().tap();
  await latest("pocketlocal/echo-test");
  await type("/effort off");
  await latest("effort  off");
  await type("/rename 移动端");
  await latest("移动端");
  assert.equal(await $("name").innerText(), "移动端");
  console.log("PASS /command, keyboard, tab, model list and native commands");
  await type("记住代号 P013");
  await latest("已记录");
  await type("代号是什么");
  await latest("P013");
  await fit("normal");
  await tap("upKey");
  assert.equal(await $("input").inputValue(), "代号是什么");
  await tap("downKey");
  assert.equal(await $("input").inputValue(), "");
  await $("input").fill("检查多行");
  await tap("lineKey");
  assert((await $("input").inputValue()).includes("\n"));
  await $("input").fill("工作草稿");
  await tap("create");
  await page.waitForFunction((v) => document.getElementById("shortId").innerText !== v, initial);
  assert.equal(await $("input").inputValue(), "");
  await type("/resume");
  await $("choices").getByText("移动端", { exact: true }).tap();
  assert.equal(await $("shortId").innerText(), initial);
  assert.equal(await $("input").inputValue(), "工作草稿");
  await type("/find P013");
  assert((await $("hits").innerText()).endsWith("/2"));
  await tap("prevHit");
  await tap("closeFind");
  await type("/history");
  await $("choices").waitFor({ state: "visible" });
  await tap("closeMenu");
  await type("/font 14");
  await type("/time");
  await type("/wrap");
  await fit("custom");
  await tap("openInfo");
  await tap("smaller");
  await tap("larger");
  await tap("wrapBtn");
  await tap("timeBtn");
  await fit("details");
  await tap("closeInfo");
  await type("/close");
  await page.waitForFunction(() => document.querySelector("#name")?.innerText === "OMP Pocket");
  await type("/resume");
  await $("choices").getByText("移动端", { exact: true }).tap();
  await page.getByRole("heading", { name: "移动端" }).waitFor();
  await seen("P013");
  await $("input").fill("保留未发送的草稿");
  await tap("openInfo");
  await tap("exitRoom");
  assert(await $("confirmLeave").isDisabled());
  await tap("cancelLeave");
  assert.equal(await $("input").inputValue(), "保留未发送的草稿");
  await $("input").fill("");
  await tap("openInfo");
  await tap("exitRoom");
  assert((await $("leaveText").innerText()).includes("/resume"));
  await tap("cancelLeave");
  assert.equal(await $("shortId").innerText(), initial);
  await tap("openInfo");
  await tap("exitRoom");
  await tap("confirmLeave");
  await page.waitForFunction(() => document.getElementById("name").textContent === "OMP Pocket");
  assert(await $("shell").isVisible());
  await type("/resume " + initial.replace("#", ""));
  await page.getByRole("heading", { name: "移动端" }).waitFor();
  await seen("P013");
  console.log(
    "PASS touch Esc, draft guard, cancel and close just the current workspace, then resume its original transcript",
  );
  await tap("openDrawer");
  await fit("sessions");
  await tap("closeDrawer");
  await $("input").fill("测试未发草稿");
  await tap("openInfo");
  await tap("reloadPage");
  assert(await $("info").isHidden());
  assert.equal(await $("input").inputValue(), "测试未发草稿");
  await $("input").fill("");
  await tap("openInfo");
  assert((await $("viewInfo").innerText()).includes("2.15.0"));
  await Promise.all([page.waitForEvent("load"), tap("reloadPage")]);
  await page.getByRole("heading", { name: "移动端" }).waitFor();
  await seen("P013");
  console.log(
    "PASS /resume, session-specific drafts, protected restoration, search, history, layout preferences, reload",
  );
  await tap("openInfo");
  assert(await $("handoffRow").isVisible());
  await tap("handoffBtn");
  assert((await $("handoffCode").textContent()).includes("/resume " + initial.replace("#", "")));
  await tap("cancelHandoff");
  assert.equal(await $("shortId").innerText(), initial);
  await type("/handoff");
  await $("handoff").waitFor({ state: "visible" });
  await fit("handoff");
  await tap("confirmHandoff");
  await $("handoffTitle")
    .getByText(`可以在 ${hostLabel} 继续`)
    .or(page.getByRole("heading", { name: `可以在 ${hostLabel} 继续` }))
    .first()
    .waitFor();
  await tap("confirmHandoff");
  await page.waitForFunction(() => document.getElementById("name").textContent === "OMP Pocket");
  await type("/resume " + initial.replace("#", ""));
  await page.getByRole("heading", { name: "移动端" }).waitFor();
  await seen("P013");
  assert.equal(await $("shortId").innerText(), initial);
  console.log("PASS Mac handoff dialog, cancel, release, re-open with same OMP id and prior messages");
  // Inspect an isolated workspace through the authenticated browser, never through
  // the demo responder. The fixture writes only beneath its temporary root.
  await type("运行 YOLO 写入测试");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("#entries .tool")].some((n) => n.textContent.includes("write")) &&
      document.querySelector("#busyActions").hidden,
    null,
    { timeout: 21000 },
  );
  await $("input").fill("文件查看期间保留");
  await tap("openInfo");
  assert(!(await $("quickInfo").isVisible()));
  await tap("viewFiles");
  await tap("workFiles");
  await page.locator("#fileList .fileItem").filter({ hasText: "omp-pocket-proof.txt" }).tap();
  await page.waitForFunction(() =>
    document.querySelector("#refOutput").textContent.includes("yolo-local-proof-v1"),
  );
  await tap("fileOrigin");
  assert.equal(await $("input").inputValue(), "文件查看期间保留");
  await $("input").fill("");
  console.log(
    "PASS live file list, signed read of the isolated fixture, jump to original, no prompt or lost draft while inspecting",
  );
  const pickFile = async (file) => {
    const waiting = page.waitForEvent("filechooser");
    await tap("pickAttachment");
    await (await waiting).setFiles(file);
  };
  const photo = resolve(root, "web/omp/favicon-192x192.png");
  await pickFile(photo);
  assert(await $("fileDraft").isVisible());
  await page.locator(".file-chip img").waitFor();
  await page.locator(".file-chip").tap();
  assert(await $("fileDraft").isHidden());
  if (process.env.POCKET_LARGE_UPLOAD) {
    const oneMB = 1024 * 1024;
    await pickFile({
      name: "真实通道测试.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(16 * oneMB, 65),
    });
    await pickFile({
      name: "大文件.bin",
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(8 * oneMB - statSync(photo).size, 67),
    });
  } else
    await pickFile({ name: "真实通道测试.txt", mimeType: "text/plain", buffer: Buffer.alloc(210000, 65) });
  await pickFile(photo);
  assert.equal(await page.locator(".file-chip").count(), process.env.POCKET_LARGE_UPLOAD ? 3 : 2);
  if (process.env.POCKET_LARGE_UPLOAD) {
    await $("input").fill("取消时保留原草稿");
    await tap("send");
    await $("abortUpload").waitFor({ state: "visible" });
    await tap("abortUpload");
    await $("abortUpload").waitFor({ state: "hidden" });
    await page.waitForFunction(() => !document.getElementById("send").disabled);
    assert.equal(await $("input").inputValue(), "取消时保留原草稿");
    assert.equal(await page.locator(".file-chip").count(), 3);
  }
  await $("input").fill("验证两份上传内容");
  await tap("openInfo");
  await tap("exitRoom");
  assert(await $("confirmLeave").isDisabled());
  await tap("cancelLeave");
  await tap("send");
  if (!imaging) {
    await page.waitForFunction(
      () => document.getElementById("notice").textContent.includes("这台电脑缺少图片转换工具"),
      null,
      { timeout: process.env.POCKET_LARGE_UPLOAD ? 60000 : 15000 },
    );
    assert.equal(await page.locator(".file-chip").count(), process.env.POCKET_LARGE_UPLOAD ? 3 : 2);
    await page.locator(".file-chip:has(img)").tap();
    await tap("send");
  }
  await $("fileDraft").waitFor({ state: "hidden", timeout: process.env.POCKET_LARGE_UPLOAD ? 60000 : 15000 });
  await seen("真实通道测试.txt");
  if (imaging) await seen("favicon-192x192.png");
  else {
    console.log(
      "PASS photo refused in the terminal client with imageTool; the other file was still delivered",
    );
    console.log("SKIP photo delivery through the terminal client：没有图片转换工具（ImageMagick）");
  }
  await page.waitForFunction(
    () => document.getElementById("busyActions").hidden && !document.getElementById("progress").offsetWidth,
  );
  assert(await $("shell").isVisible());
  if (process.env.POCKET_LARGE_UPLOAD) {
    await seen("大文件.bin");
    console.log(
      "PASS 24 MiB total, including single 16 MiB, cancel, retain, retry, image and binary receipt",
    );
  }
  console.log(
    "PASS signed upload through actual file picker, multiple parts, draft guard, send and receipts",
  );
  await type("/attach");
  await $("clientOut").getByText("/collab ws://", { exact: false }).waitFor();
  await type("/lab");
  await page.getByRole("heading", { name: "数据导入复核" }).waitFor({ timeout: 26000 });
  await type("/proof");
  await $("receipt").waitFor({ state: "visible" });
  assert.match(await $("receipt").innerText(), /[0-9A-F]{6}/);
  await type("/slow");
  await $("busyActions").waitFor({ state: "visible" });
  await tap("openInfo");
  await tap("exitRoom");
  assert(await $("confirmLeave").isDisabled());
  await tap("cancelLeave");
  await type("/queue 不应发往别的会话");
  await $("pending").waitFor({ state: "visible" });
  await type("/cancel");
  await $("saved").waitFor({ state: "visible" });
  await type("/stop");
  await $("busyActions").waitFor({ state: "hidden" });
  await fit("cancel");
  await page.setViewportSize({ width: 320, height: 568 });
  await fit("narrow");
  await tap("slash");
  await fit("narrow-menu");
  await tap("closeMenu");
  await $("input").fill("");
  await page.setViewportSize({ width: 640, height: 355 });
  await fit("landscape");
  await page.setViewportSize({ width: 430, height: 932 });
  await fit("wide");
  await type("/disconnect");
  await $("retry").waitFor({ state: "visible" });
  assert(!(await $("shell").isVisible()));
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS /lab, /proof, /queue, /cancel, /stop, /disconnect and four viewports; no unhandled page errors",
  );
} finally {
  await browser.close();
  if (backend.exitCode === null) {
    backend.stdin.write("stop\n");
    await once(backend, "exit");
  }
  rl.close();
}
