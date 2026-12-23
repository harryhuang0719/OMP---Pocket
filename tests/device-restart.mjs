// Local browser quit/reopen with a disposable profile. No Safari or Chrome user data is read.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const [name, engine] of Object.entries({ webkit, chromium })) {
  const directory = mkdtempSync(join(scratchRoot(), "opk-reopen-"));
  const backend = spawn("bun", ["tests/preview.ts", "terminal"], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = createInterface({ input: backend.stdout });
  let context;
  try {
    const [ready] = await once(rl, "line");
    const origin = ready.split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const errors = [];
    async function launch() {
      context = await engine.launchPersistentContext(directory, {
        headless: true,
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
        viewport: { width: 382, height: 580 },
        locale: "zh-CN",
      });
      const p = await context.newPage();
      p.setDefaultTimeout(6500);
      p.on("request", (r) => {
        if (!r.url().startsWith(origin)) errors.push("external request");
      });
      p.on("pageerror", (e) => errors.push(e.name));
      await p.goto(origin);
      await p.locator("#retry").waitFor({ state: "visible" });
      return p;
    }
    let p = await launch();
    assert.equal(await p.locator("#retry").innerText(), "申请设备编号");
    await p.locator("#retry").tap();
    await p.locator("#binding").waitFor({ state: "visible" });
    const code = (await p.locator("#binding").innerText()).replace(" ", "");
    assert(/^[0-9A-F]{8}$/.test(code));
    const ack = once(rl, "line");
    backend.stdin.write("bind " + code + "\n");
    await ack;
    await p.locator("#retry").tap();
    await p.locator("#shell").waitFor({ state: "visible" });
    await p.locator("#input").fill("/new 浏览器重开验证");
    await p.locator("#send").tap();
    await p.getByRole("heading", { name: "浏览器重开验证" }).waitFor({ timeout: 20000 });
    const original = await p.locator("#shortId").innerText();
    await p.locator("#input").fill("未发送的临时草稿");
    await p.waitForFunction(() =>
      Object.keys(localStorage).some((k) => k.endsWith(":draft") && k.startsWith("pocket-note-")),
    );
    assert(!(await p.evaluate(() => JSON.stringify(localStorage))).includes("未发送的临时草稿"));
    await context.close();
    // Simulate a new browser process. Successful signed admission requires the same original key.
    p = await launch();
    assert.equal(
      await p.locator("#retry").innerText(),
      `连接我的 ${hostLabel}`,
      name + " persistent device identity",
    );
    await p.locator("#retry").tap();
    await p.getByRole("heading", { name: "浏览器重开验证" }).waitFor();
    assert(await p.locator("#binding").isHidden());
    assert.equal(await p.locator("#shortId").innerText(), original);
    assert.equal(await p.locator("#input").inputValue(), "");
    await p.getByRole("heading", { name: "工作台", exact: true }).waitFor();
    await p.locator("#station .mc-row").filter({ hasText: "浏览器重开验证" }).first().tap();
    assert(await p.locator("#station").isHidden());
    await p.locator("#recoverUse").tap();
    assert.equal(await p.locator("#input").inputValue(), "未发送的临时草稿");
    await p.evaluate(() => {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pageshow"));
    });
    await p.waitForTimeout(250);
    assert.equal(await p.locator("#input").inputValue(), "未发送的临时草稿");
    assert(await p.locator("#station").isHidden());
    await p.locator("#input").fill("/context");
    await p.locator("#send").tap();
    await p.locator("#entries").getByText("窗口", { exact: false }).last().waitFor();
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS app reopened with same disposable profile, trusted signature, existing session and /context. No extra binding. Encrypted draft requires a tap to restore.",
    );
  } finally {
    if (context) await context.close();
    if (backend.exitCode === null) {
      backend.stdin.write("stop\n");
      await once(backend, "exit");
    }
    rl.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
