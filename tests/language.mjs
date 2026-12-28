// Change languages in a running browser without replaying a command, replacing a
// pairing, or editing content. Use only the offline sample and a local fixture.
import { hostLabel } from "./host-label.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
const root = resolve(import.meta.dirname, "..");
const demo = pathToFileURL(resolve(root, "OMP-Pocket.html")).href + "#terminal";
function actions(page) {
  page.setDefaultTimeout(11000);
  const $ = (id) => page.locator("#" + id);
  const tap = (id) => $(id).tap();
  const switchTo = async (choice, lang, id = "languageOptions") => {
    const key = $(id).locator('[data-language="' + choice + '"]');
    await key.tap();
    await page.locator('html[lang="' + lang + '"]').waitFor({ state: "attached" });
    assert.equal(await key.getAttribute("aria-pressed"), "true");
    assert.equal(await $(id).locator('[aria-pressed="true"]').count(), 1);
  };
  const command = async (line) => {
    await $("input").fill(line);
    await tap("send");
  };
  return { $, tap, switchTo, command };
}
const phrase = "就绪 /review — 文件批注 ✓";
async function rehearsal(engine, browser, width, height, locale) {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: true,
    hasTouch: true,
    colorScheme: width < 360 ? "dark" : "light",
    locale,
    offline: true,
  });
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("request", (r) => {
    if (!/^(file|data|blob):/.test(r.url())) failures.push("external request");
  });
  const { $, tap, switchTo, command } = actions(page);
  try {
    await page.goto(demo);
    await $("input").waitFor();
    const initial = locale.startsWith("zh") ? "zh-CN" : "en-US";
    assert.equal(await page.locator("html").getAttribute("lang"), initial);
    await command("/health");
    await tap("viewResources");
    await $("resourceStatus")
      .getByText(initial === "zh-CN" ? /离线示例/ : /Offline example/)
      .waitFor();
    assert.equal(await page.locator("#resourceBody button, #copyDiagnostics:visible").count(), 0);
    assert.equal(await page.locator('.resource-speech[data-state="idle"] .speech-peak').count(), 1);
    await tap("centerClose");
    await command("/skills");
    await page.locator("#clientOut .directory-item").first().waitFor();
    await page.locator("#clientOut .directory-head button[aria-expanded]").tap();
    await page.locator("#clientOut .skill-filter").fill("code-review");
    await $("input").fill(phrase);
    await $("input").evaluate((e) => e.setSelectionRange(2, 9));
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await tap("openInfo");
    assert(await $("languageOptions").isVisible());
    assert.equal(
      await $("languageOptions").locator("[data-language=system]").getAttribute("aria-pressed"),
      "true",
    );
    await switchTo("zh", "zh-CN");
    assert.equal(await $("signout").innerText(), "重置演示");
    assert.equal(await $("infoName").innerText(), "数据导入复核");
    await switchTo("en", "en-US");
    assert.equal(await $("infoName").innerText(), "Import review");
    assert.equal(await $("signout").innerText(), "Reset demo");
    assert.equal(await $("fontSize").getAttribute("aria-label"), "Current 12 px. Tap to reset to 12 px.");
    assert.equal(await $("input").getAttribute("placeholder"), "Message or /command");
    assert.equal(await $("input").inputValue(), phrase);
    assert.deepEqual(await $("input").evaluate((e) => [e.selectionStart, e.selectionEnd]), [2, 9]);
    const geometry = await $("languageOptions").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const area = el.closest("#configuration").getBoundingClientRect();
      return (
        r.left >= 0 &&
        r.right <= innerWidth + 1 &&
        r.bottom <= area.bottom + 1 &&
        r.top >= area.top - 1 &&
        [...el.querySelectorAll("button")].every(
          (b) => b.offsetWidth >= 44 && b.offsetHeight >= 44 && b.scrollWidth <= b.clientWidth + 1,
        )
      );
    });
    assert(geometry, "language buttons at " + width);
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
    await tap("closeInfo");
    assert.match(await $("clientOut").innerText(), /Skills/);
    assert.equal(await page.locator("#clientOut .skill-filter").inputValue(), "code-review");
    assert.doesNotMatch(await $("clientOut").innerText(), /\p{Script=Han}/u);
    assert.equal(await page.locator("#entries .phone").count(), 1);
    assert.equal(await $("input").inputValue(), phrase);
    await $("input").fill("");
    await page.reload();
    await $("input").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "en-US");
    await tap("openInfo");
    await switchTo("system", initial);
    await tap("closeInfo");
    if (width === 390) {
      await page.evaluate(() => {
        Object.defineProperty(navigator, "language", { value: "zh-Hans", configurable: true });
        dispatchEvent(new Event("languagechange"));
      });
      assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
      await tap("openInfo");
      await switchTo("en", "en-US");
      await tap("closeInfo");
      await page.evaluate(() => dispatchEvent(new Event("languagechange")));
      assert.equal(await page.locator("html").getAttribute("lang"), "en-US");
    }
    assert.deepEqual(failures, []);
    console.log(engine, width, "PASS language, draft, selection, live skills, reload and system mode");
  } finally {
    await page.close();
  }
}

async function pairing(engine, browser) {
  const child = spawn("bun", ["--no-env-file", "tests/preview.ts", "native"], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = createInterface({ input: child.stdout });
  const ready = once(rl, "line");
  const local = async (s) => {
    const reply = once(rl, "line");
    child.stdin.write(s + "\n");
    return (await reply)[0];
  };
  const counts = async () => JSON.parse(await local("counts"));
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const { $, tap, switchTo, command } = actions(page);
  const failures = [];
  try {
    const url = (await ready)[0].split(" ")[1];
    assert.match(url, /^http:\/\/127\.0\.0\.1:/);
    page.on("pageerror", (e) => failures.push(e.message));
    page.on("request", (r) => {
      if (!r.url().startsWith(url) && !r.url().startsWith("blob:")) failures.push("external request");
    });
    await page.goto(url);
    await $("retry").waitFor();
    await switchTo("en", "en-US", "gateLanguage");
    assert.equal(await $("retry").innerText(), "Request device code");
    await tap("retry");
    await $("binding").waitFor();
    const code = await $("binding").innerText();
    assert.match(code.replaceAll(" ", ""), /^[A-F0-9]{8}$/);
    await switchTo("zh", "zh-CN", "gateLanguage");
    assert.equal(await $("retry").innerText(), `已在 ${hostLabel} 确认`);
    await switchTo("en", "en-US", "gateLanguage");
    assert.equal(await $("binding").innerText(), code);
    assert.equal(await local("bind " + code.replaceAll(" ", "")), "linked");
    if (await $("retry").isVisible()) await tap("retry");
    await $("shell").waitFor();
    await command("/isolated 就绪");
    await $("name").getByText("就绪", { exact: true }).waitFor();
    await command("/session");
    await $("entries")
      .getByText(/Isolated workspace/)
      .last()
      .waitFor();
    await command("/usage");
    await $("usageSession").getByText(/Input/i).first().waitFor();
    await tap("usageClose");
    await $("input").fill(phrase);
    const before = await counts();
    await tap("openInfo");
    await switchTo("zh", "zh-CN");
    assert.equal(await $("infoName").innerText(), "就绪");
    await switchTo("en", "en-US");
    assert.equal(await $("infoName").innerText(), "就绪");
    await tap("closeInfo");
    assert.equal(await $("input").inputValue(), phrase);
    assert.equal(await $("name").innerText(), "就绪");
    assert.deepEqual(await counts(), before);
    assert.equal(before.turns, 0);
    const saved = await page.evaluate(
      async () =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open("omp-pocket-local");
          open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction("keys").objectStore("keys").get("pocket-language-v1");
            req.onsuccess = () => {
              resolve(req.result);
              db.close();
            };
            req.onerror = () => reject(req.error);
          };
          open.onerror = () => reject(open.error);
        }),
    );
    assert.equal(saved, "en");
    await page.reload();
    await $("shell").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "en-US");
    assert.equal(await $("name").innerText(), "就绪");
    assert.deepEqual(failures, []);
    console.log(engine, "PASS switch on pending pairing, session name preserved, no extra turns or windows");
    await command("/lab");
    await page.getByRole("heading", { name: "Import review" }).waitFor({ timeout: 26000 });
    await command("/proof");
    await $("receipt").waitFor({ state: "visible" });
    assert.match(await $("receipt").innerText(), /[0-9A-F]{6}/);
    await $("entries")
      .getByText(new RegExp(`Test file written on your ${hostLabel}`))
      .first()
      .waitFor();
    assert.doesNotMatch(await $("entries").innerText(), /\p{Script=Han}/u);
    const receipt = await $("receipt").innerText();
    await tap("openInfo");
    await switchTo("zh", "zh-CN");
    await tap("closeInfo");
    assert.equal(await $("name").innerText(), "数据导入复核");
    assert.match(await $("entries").innerText(), new RegExp(`${hostLabel} 已自动写入测试文件`));
    assert.equal(
      (await $("receipt").innerText()).match(/[0-9A-F]{6}/)?.[0],
      receipt.match(/[0-9A-F]{6}/)?.[0],
    );
    assert.deepEqual(failures, []);
    console.log(engine, "PASS localized test transcript with unchanged write receipt");
  } finally {
    await page.close();
    if (child.exitCode === null) {
      const exit = once(child, "exit");
      child.stdin.write("stop\n");
      await exit;
    }
    rl.close();
  }
}
async function crossLanguageReview(engine, browser) {
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 951, height: 669 },
    isMobile: true,
    hasTouch: true,
    offline: true,
  });
  page.setDefaultTimeout(8000);
  const { $, tap, switchTo, command } = actions(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(demo);
    await command("/review");
    await tap("reviewPrimary");
    await $("refOutput").getByText("样本检查.csv", { exact: true }).first().tap();
    const range = page.locator(".sheet-grid tbody tr").nth(3).locator("td");
    await range.nth(1).tap();
    await range.nth(3).tap();
    await tap("refAnnotate");
    await $("reviewInput").fill(phrase);
    await tap("reviewPrimary");
    await $("reviewBar").waitFor();
    await tap("openInfo");
    await switchTo("en", "en-US");
    await tap("closeInfo");
    assert.equal(await $("refQuote").innerText(), "Quote B4:D4");
    await tap("reviewBuild");
    await $("reviewMessage").waitFor();
    const note = await $("reviewMessage").inputValue();
    assert.match(note, /B4:D4/);
    assert(!note.includes("工作表「"));
    assert(note.includes(phrase) && note.includes("样本检查.csv"));
    await tap("reviewPrimary");
    await $("acceptBar").waitFor();
    await tap("openInfo");
    await switchTo("zh", "zh-CN");
    await tap("closeInfo");
    await command("/accept");
    await page.locator("#acceptPass:enabled").waitFor();
    assert.match(await $("acceptPlace").innerText(), /B4:D4/);
    assert.match(await $("acceptPreview").innerText(), /12\/02/);
    assert.deepEqual(errors, []);
    console.log(
      engine,
      "PASS Chinese anchor to English draft to Chinese revision, exact comment and filename preserved",
    );
  } finally {
    await page.close();
  }
}
for (const engine of [webkit, chromium]) {
  const b = await engine.launch();
  try {
    for (const [w, h, l] of [
      [320, 568, "zh-CN"],
      [390, 844, "en-US"],
      [466, 678, "zh-HK"],
      [669, 951, "en-GB"],
      [951, 669, "zh-CN"],
      [1194, 834, "en-US"],
    ])
      await rehearsal(engine.name(), b, w, h, l);
    await crossLanguageReview(engine.name(), b);
    await pairing(engine.name(), b);
  } finally {
    await b.close();
  }
}
