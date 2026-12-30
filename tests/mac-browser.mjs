import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const [engine, impl] of Object.entries({ webkit, chromium })) {
  const host = spawn("bun", ["tests/preview.ts", "desktop"], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = createInterface({ input: host.stdout }),
    started = once(rl, "line");
  const browser = await impl.launch();
  try {
    const endpoint = await Promise.race([
      started.then(([l]) => l.split(" ")[1]),
      once(host, "exit").then(() => {
        throw Error("No preview");
      }),
    ]);
    assert(endpoint.startsWith("http://127.0.0.1:"));
    const p = await browser.newPage({
      viewport: { width: 382, height: 620 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      colorScheme: "dark",
      locale: "zh-CN",
    });
    p.setDefaultTimeout(13500);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    p.on("request", (r) => {
      if (!r.url().startsWith(endpoint)) errors.push("non-local request");
    });
    const $ = (id) => p.locator("#" + id);
    const tap = (id) => $(id).tap();
    const send = async (v) => {
      await $("input").fill(v);
      await tap("send");
    };
    await p.goto(endpoint);
    await asks(p);
    await $("binding").waitFor({ state: "visible" });
    const n = (await $("binding").textContent()).replace(" ", "");
    const ack = once(rl, "line");
    host.stdin.write("bind " + n + "\n");
    await ack;
    await enters(p);
    await $("shell").waitFor({ state: "visible" });
    await tap("startMac");
    await $("macRooms").waitFor({ state: "visible" });
    await p.waitForFunction(() => document.querySelectorAll("#desktopRows .mac-record").length === 2);
    assert(!(await $("shell").textContent()).includes("OLD319"));
    assert(!(await $("shell").textContent()).includes("NOW427"));
    await p.waitForTimeout(425);
    if (engine === "webkit" && process.env.POCKET_SHOTS)
      await p.screenshot({ path: resolve(root, "docs/glass/terminal/mac-browser.png"), scale: "css" });
    await $("roomFilter").fill("归档");
    assert.equal(await p.locator("#desktopRows .room:visible").count(), 1);
    await $("roomFilter").fill("");
    await p.locator("#desktopRows [data-state=live]").tap();
    await p.waitForFunction(() => document.getElementById("entries").textContent.includes("NOW427"));
    assert(!(await $("entries").textContent()).includes("OLD319"));
    await send("/get");
    await p.locator(".getFile").first().waitFor();
    assert.equal(await p.locator(".getFile").count(), 1);
    assert((await $("getContent").innerText()).includes("本轮成果.txt"));
    assert(!(await $("getContent").innerText()).includes("不应显示"));
    await tap("centerClose");
    await send("代号是什么");
    await p.waitForFunction(() =>
      document.querySelector("#entries .line:last-child")?.textContent.includes("记录的代号是 NOW427"),
    );
    console.log(
      engine,
      "PASS signed device opens Mac list, no unselected chat, filter and resume active host.",
    );
    await $("input").fill("会话草稿");
    await tap("openDrawer");
    await tap("macTab");
    await p.locator("#desktopRows [data-state=saved]").first().tap();
    await $("continueHistory").waitFor({ state: "visible" });
    await p.waitForFunction(() => document.getElementById("historyLines").innerText.includes("OLD319"));
    assert(!(await $("entries").innerText()).includes("OLD319"));
    await tap("dismissHistory");
    await tap("openDrawer");
    await tap("macTab");
    await p.locator("#desktopRows [data-state=saved]").first().tap();
    await tap("continueHistory");
    await p.waitForFunction(() => document.getElementById("entries").textContent.includes("OLD319"), null, {
      timeout: 23000,
    });
    assert.equal(await $("input").inputValue(), "");
    await send("代号是什么");
    await p.waitForFunction(() =>
      document.querySelector("#entries .line:last-child")?.textContent.includes("记录的代号是 OLD319"),
    );
    await p.setViewportSize({ width: 951, height: 669 });
    await p.waitForTimeout(360);
    await tap("dockMac");
    await p.locator("#desktopRows .room").filter({ hasText: "当前验收" }).first().tap();
    await p.waitForFunction(() => document.getElementById("entries").textContent.includes("NOW427"));
    assert.equal(await $("input").inputValue(), "会话草稿");
    await $("input").fill("");
    await tap("recentOpen");
    await $("lookup").fill("归档验收");
    assert.equal(await p.locator("#recents .record").count(), 1);
    await p.locator("#recents .record").tap();
    await p.waitForFunction(() => document.querySelector("#entries").textContent.includes("OLD319"));
    await send("/changes");
    await $("fileTabs").waitFor();
    assert(!(await $("workFiles").isVisible()));
    await tap("refClose");
    await send("/recent 当前");
    await p.locator("#recents .record").filter({ hasText: "当前验收" }).tap();
    await p.waitForFunction(() => document.querySelector("#entries").textContent.includes("NOW427"));
    console.log(
      engine,
      "PASS recent list stays deduplicated, live and resumed Mac switch, native host has no Pocket directory",
    );
    await tap("openInfo");
    await tap("exitRoom");
    assert((await $("leaveText").innerText()).includes(`${hostLabel} 上的 OMP 继续运行`));
    await tap("confirmLeave");
    await p.waitForFunction(() => document.querySelector("#name").textContent === "OMP Pocket");
    assert(await $("shell").isVisible());
    await send("/mac");
    await p.locator("#desktopRows .room").filter({ hasText: "当前验收" }).first().tap();
    await p.waitForFunction(() => document.getElementById("entries").textContent.includes("NOW427"));
    assert.equal(await $("name").innerText(), "当前验收");
    console.log(engine, "PASS exit Mac guest only, same live original can be re-opened from the same phone");
    await tap("recentOpen");
    await $("lookup").fill("归档验收");
    await p.locator("#recents .actionPair .quickExit.park").tap();
    assert((await $("leaveTitle").innerText()).includes("关闭后台"));
    await tap("cancelLeave");
    await tap("recentOpen");
    await $("lookup").fill("归档验收");
    await p.locator("#recents .actionPair .quickExit.park").tap();
    await tap("confirmLeave");
    await p.waitForFunction(() => !!document.querySelector("#desktopRows [data-state=saved]"), null, {
      timeout: 18000,
    });
    assert((await $("entries").textContent()).includes("NOW427"));
    console.log(
      engine,
      "PASS history preview and explicit launch, release another background window, keep current choice",
    );
    await send("/mac");
    await $("macRooms").waitFor({ state: "visible" });
    assert.equal(await p.locator("#desktopRows .mac-record").count(), 2);
    assert.deepEqual(errors, []);
    console.log(
      engine,
      "PASS selected history retains its own context; desktop sidebar, /mac, return and per-room draft.",
    );
  } finally {
    await browser.close();
    if (host.exitCode === null && host.signalCode === null) {
      host.stdin.write("stop\n");
      await once(host, "exit");
    }
    rl.close();
  }
}
