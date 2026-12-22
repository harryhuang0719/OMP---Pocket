// Offline fixture. Intercept writes so these tests never touch the operator's clipboard.
import { webkit, chromium } from "playwright";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const source = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal";
const windows = [
  [320, 568, "en-US"],
  [393, 852, "zh-CN"],
  [466, 678, "en-US"],
  [669, 951, "zh-CN"],
  [951, 669, "en-US"],
  [1194, 834, "zh-CN"],
];
for (const type of [webkit, chromium]) {
  const browser = await type.launch();
  try {
    for (const [width, height, locale] of windows) {
      const en = locale === "en-US";
      const p = await browser.newPage({
        locale,
        colorScheme: width === 393 || width === 669 ? "light" : "dark",
        viewport: { width, height },
        isMobile: true,
        hasTouch: true,
        offline: true,
        reducedMotion: "reduce",
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.name));
      p.on("request", (r) => {
        if (!/^(file:|data:|blob:)/.test(r.url())) errors.push("network");
      });
      const $ = (id) => p.locator("#" + id),
        tap = (id) => $(id).tap();
      const shot = async (label) => {
        if (process.env.POCKET_QA_OUT) {
          await p.waitForTimeout(220);
          await p.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, type.name() + "-" + width + "-quotes-" + label + ".png"),
            scale: "css",
          });
        }
      };
      p.setDefaultTimeout(6500);
      const opened = async () => {
        await tap("openInfo");
        await tap("outlineInfo");
        await tap("outlineToggle");
        assert.equal(await $("outlineToggle").getAttribute("aria-pressed"), "true");
      };
      const check = async (id, h = height) => {
        const rect = await $(id).boundingBox();
        assert(
          rect &&
            rect.width >= 38 &&
            rect.height >= 36 &&
            rect.y >= -1 &&
            rect.y + rect.height <= h + 1 &&
            rect.x >= -1 &&
            rect.x + rect.width <= width + 1,
          width + " " + id + " " + JSON.stringify(rect) + " (screen " + h + ")",
        );
      };
      try {
        await p.addInitScript(() => {
          window.copies = [];
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: async (v) => {
                if (window.noClipboard) throw Error("denied");
                window.copies.push(v);
              },
            },
          });
        });
        await p.goto(source);
        await $("shell").waitFor();
        const rows = p.locator("#outlineList button[data-target]");
        const baseline = await $("entries").textContent();
        await $("input").fill(en ? "/quote A03" : "／quote A03");
        await tap("send");
        await $("outlineSheet").waitFor();
        assert.equal(await $("outlineToggle").getAttribute("aria-pressed"), "true");
        assert.equal(await $("outlineQuery").inputValue(), "A03");
        assert.equal(await rows.count(), 2);
        await tap("outlineClose");
        assert.equal(await $("input").inputValue(), "");
        assert.equal(await $("entries").textContent(), baseline);

        const draft = en ? "Check the two dates." : "把这两项放在一起复核。";
        const first = en ? "Check these samples" : "检查这批样本";
        await $("input").fill(draft);
        await $("input").blur();
        await opened();
        assert(await $("quoteAdd").isDisabled());
        await rows.nth(1).tap(); // last reply
        await $("outlineQuery").fill(en ? "samples" : "样本");
        await p.locator("#outlineList .outline-question").filter({ hasText: first }).tap();
        await tap("outlineErase");
        await $("outlineQuery").blur();
        assert.equal(await p.locator('#outlineList [aria-pressed="true"]').count(), 2);
        await shot("choose");
        await check("quoteReview");
        await check("quoteCopy");
        await check("quoteAdd");
        await tap("quoteReview");
        const quoted = await $("quotePreview").inputValue();
        assert(quoted.includes(first) && quoted.indexOf(first) < quoted.indexOf("A03"));
        assert(quoted.includes("A07") && !quoted.includes(draft));
        await tap("quoteCopy");
        assert.deepEqual(await p.evaluate(() => window.copies), [quoted]);
        await tap("quoteReview");
        await $("outlineQuery").fill("A03");
        assert.equal(await rows.count(), 2);
        await tap("quoteAdd");
        await $("outlineSheet").waitFor({ state: "hidden" });
        assert.equal(await $("input").inputValue(), draft + "\n" + quoted + "\n");
        assert.equal(await $("quotePreview").inputValue(), "");
        assert.equal(await $("outlineList").textContent(), "");
        assert.equal(await $("entries").textContent(), baseline);
        await $("input").fill("/new keep");
        await $("input").blur();
        await opened();
        await rows.first().tap();
        assert(await $("quoteAdd").isDisabled());
        assert(await $("quoteStatus").isVisible());
        await p.evaluate(() => {
          window.noClipboard = true;
        });
        await tap("quoteCopy");
        await $("quotePreview").waitFor();
        assert(await $("quotePreview").evaluate((e) => e.readOnly && e.value.length > 0));
        await tap("outlineClose");
        assert.equal(await $("input").inputValue(), "/new keep");
        await $("input").fill("x".repeat(1995));
        await $("input").blur();
        await opened();
        await rows.first().tap();
        assert(await $("quoteAdd").isDisabled());
        assert(await $("quoteCopy").isEnabled());
        await tap("outlineClose");
        assert.equal(await $("input").inputValue(), "x".repeat(1995));
        await $("input").fill("x".repeat(1880));
        await $("input").blur();
        await opened();
        await rows.nth(1).tap();
        assert.equal(await $("quoteAdd").innerText(), en ? "Quote excerpts" : "引用摘录");
        await tap("quoteReview");
        const excerpt = await $("quotePreview").inputValue();
        assert(excerpt.endsWith("…"));
        await tap("quoteAdd");
        const composed = await $("input").inputValue();
        assert(composed.length <= 2000 && composed.startsWith("x".repeat(1880) + "\n" + excerpt));
        await $("input").fill("");
        await $("input").blur();
        await p.locator("#entries .assistant .message-more").last().tap();
        await tap("messageSelect");
        assert.equal(await p.locator('#outlineList [aria-pressed="true"]').count(), 1);
        await $("outlineQuery").fill("A03");
        const visible = Math.max(210, Math.round(height * 0.45));
        await p.evaluate((h) => {
          Object.defineProperty(visualViewport, "height", { value: h, configurable: true });
          visualViewport.dispatchEvent(new Event("resize"));
        }, visible);
        await p.waitForTimeout(330);
        await check("quoteAdd", visible);
        await check("outlineClose", visible);
        assert((await $("outlineList").boundingBox()).height >= 32);
        await $("outlineQuery").press("Enter");
        assert.equal(await p.locator('#outlineList [aria-pressed="true"]').count(), 0);
        await p.evaluate(() => {
          delete visualViewport.height;
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await p.waitForTimeout(305);
        await tap("outlineToggle");
        assert(await $("quoteActions").isHidden());
        await tap("outlineClose");
        await opened();
        assert(await $("quoteAdd").isDisabled());
        await tap("outlineClose");
        assert.equal(await $("input").inputValue(), "");
        assert.equal(await $("entries").textContent(), baseline);
        assert.deepEqual(errors, []);
        console.log(
          type.name(),
          width,
          "PASS chronological quotes, filters, preview, clipboard, command and length limits, cancel and zero network",
        );
      } catch (e) {
        await shot("failure");
        throw e;
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
}
