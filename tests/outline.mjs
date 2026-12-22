// Run against the distributed, self-contained demo. No network or paired host.
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const source = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal";
const sizes = [
  [320, 568],
  [393, 852],
  [466, 678],
  [669, 951],
  [951, 669],
  [1194, 834],
];
for (const browserType of [webkit, chromium]) {
  const browser = await browserType.launch();
  const engine = browserType.name();
  try {
    for (const [width, height] of sizes) {
      const en = width === 320 || width === 669 || width === 1194;
      const context = await browser.newContext({
        viewport: { width, height },
        offline: true,
        locale: en ? "en-US" : "zh-CN",
        isMobile: true,
        hasTouch: true,
        colorScheme: width === 393 || width === 669 || width === 1194 ? "dark" : "light",
        reducedMotion: "reduce",
      });
      const page = await context.newPage(),
        errors = [];
      const $ = (id) => page.locator("#" + id);
      const tap = (id) => $(id).tap();
      const issue = async (cmd) => {
        await $("input").fill(cmd);
        await tap("send");
      };
      const shape = async (id, h = height) => {
        const box = await $(id).boundingBox();
        assert(
          box && box.x >= -1 && box.x + box.width <= width + 1 && box.y >= -1 && box.y + box.height <= h + 1,
          id + " must fit " + width + "x" + h + " " + JSON.stringify(box),
        );
      };
      const shot = async (key) => {
        if (process.env.POCKET_QA_OUT)
          await page.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, engine + "-" + width + "-" + key + ".png"),
            scale: "css",
          });
      };
      page.setDefaultTimeout(8500);
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        if (!/^(file:|blob:|data:)/.test(r.url())) errors.push("network");
      });
      try {
        await page.goto(source);
        await $("shell").waitFor();
        const original = await $("entries").textContent();
        const draft = "Review A03 · 这段不能发送";
        await $("input").fill(draft);
        await $("input").evaluate((e) => {
          e.setSelectionRange(2, 7);
          e.blur();
        });
        await tap("findBtn");
        const term = en ? "date" : "日期";
        await $("query").fill(term);
        await page.waitForFunction(() => document.querySelector("#hits").textContent === "2/2");
        await shape("outlineFromFind");
        await shape("closeFind");
        await tap("prevHit");
        assert.equal(await $("hits").innerText(), "1/2");
        await tap("outlineFromFind");
        await $("outlineSheet").waitFor();
        assert.equal(await $("outlineQuery").inputValue(), term);
        assert.equal(await $("outlineCount").innerText(), en ? "2 turns" : "2 轮");
        assert.equal(await page.locator("#outlineList mark").count(), 2);
        const snippet = await page.locator(".outline-answer").first().innerText();
        assert.match(snippet, /A03 · /);
        assert.doesNotMatch(snippet, /\|\s*---/);
        assert.equal(await page.locator("#outlineList [data-target]").count(), 4);
        await shape("outlineSheet");
        await shot("results");
        await $("outlineQuery").fill("<img src=x onerror=alert(1)>");
        assert.equal(await page.locator("#outlineList img").count(), 0);
        await page.locator("#outlineList .outline-empty").waitFor();
        await tap("outlineErase");
        assert.equal(await $("outlineQuery").inputValue(), "");
        await $("outlineQuery").fill("A07");
        const k = Math.max(215, Math.round(height * 0.53));
        await page.evaluate((h) => {
          Object.defineProperty(visualViewport, "height", { value: h, configurable: true });
          visualViewport.dispatchEvent(new Event("resize"));
        }, k);
        await page.waitForTimeout(360);
        await shape("outlineClose", k);
        await shape("outlineQuery", k);
        const result = page.locator(".outline-answer");
        const id = await result.getAttribute("data-target");
        await result.tap();
        await page.evaluate(() => {
          delete visualViewport.height;
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await $("outlineSheet").waitFor({ state: "hidden" });
        assert.equal(await $("outlineQuery").inputValue(), "");
        assert.equal(await $("outlineList").textContent(), "");
        assert.equal(await page.locator("#entries .located").getAttribute("data-row"), id);
        assert.equal(await $("entries").textContent(), original);
        assert.equal(await $("input").inputValue(), draft);
        assert.deepEqual(await $("input").evaluate((e) => [e.selectionStart, e.selectionEnd]), [2, 7]);
        await page.waitForTimeout(330);
        await tap("openInfo");
        await tap("outlineInfo");
        await $("outlineSheet").waitFor();
        assert.equal(await $("outlineQuery").inputValue(), "");
        await page.keyboard.press("Escape");
        await $("outlineSheet").waitFor({ state: "hidden" });
        assert.equal(await $("input").inputValue(), draft);
        await issue("／outline A03");
        await $("outlineSheet").waitFor();
        assert.equal(await $("outlineQuery").inputValue(), "A03");
        assert.equal(await $("outlineCount").innerText(), en ? "1 turn" : "1 轮");
        await $("outlineQuery").press("Enter");
        await $("outlineSheet").waitFor({ state: "hidden" });
        assert.equal(await $("entries").textContent(), original);
        await issue("/cls");
        await issue("/outline");
        await page.locator("#outlineList .outline-empty").waitFor();
        assert.equal(await page.locator("#outlineList [data-target]").count(), 0);
        await tap("outlineClose");
        assert(await $("readBack").isHidden());
        assert.deepEqual(errors, []);
        console.log(
          engine,
          width,
          "PASS outline, keyboard, exact text, drafts, clear and zero external requests",
        );
      } catch (e) {
        await shot("failure");
        throw e;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
