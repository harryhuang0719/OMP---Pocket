// Deliberately conservative geometric masks. Their radii are test inputs, not
// undocumented device constants. They apply only in this test, never in Pocket.
import { webkit, chromium } from "playwright";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const folder = resolve(base, "docs/glass");
mkdirSync(resolve(folder, "checks"), { recursive: true });
const demo = pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal";
const sizes = [
  ["inner-open", 951, 669, [82, 84, 34, 0], 84, 0],
  ["inner-left", 951, 669, [0, 0, 0, 84], 84, 0],
  ["inner-edit", 951, 669, [0, 84, 34, 0], 84, 323],
  ["portrait", 669, 951, [82, 0, 34, 0], 84, 0],
  ["portrait-edit", 669, 951, [82, 0, 34, 0], 84, 516],
  ["outer", 382, 673, [52, 0, 29, 0], 66, 0],
  ["split-window", 385, 609, [24, 0, 22, 0], 42, 0],
];
const records = [];
for (const [name, impl] of Object.entries({ webkit, chromium })) {
  const browser = await impl.launch();
  const measures = [];
  try {
    for (const [s, width, height, pads, r, v] of sizes) {
      const ctx = await browser.newContext({
        viewport: { width, height },
        screen: { width, height },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
        deviceScaleFactor: 2,
        reducedMotion: "reduce",
        colorScheme: s === "portrait" || s === "inner-left" ? "light" : "dark",
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(4500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.addInitScript(() =>
        Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
      );
      await page.goto(demo);
      const $ = (id) => page.locator("#" + id);
      const tap = (id) => $(id).tap();
      const pause = (ms = 210) => page.waitForTimeout(ms);
      await page.evaluate((insets) => {
        for (const [i, key] of [..."TRBL"].entries())
          document.documentElement.style.setProperty("--in" + key, insets[i] + "px");
        window.dispatchEvent(new Event("resize"));
      }, pads);
      await pause();
      const font = () => page.evaluate(() => getComputedStyle(document.querySelector("#thread")).fontSize);
      const verify = async (mode) => {
        const m = await page.evaluate(
          ({ w, h, r }) => {
            const list =
              "#drawer .brand img, .sidefoot svg,.sidefoot #macDot,#sessionHeader #openDrawer img, #sessionHeader button svg,#sessionHeader #name,#sessionHeader #mode,#sessionHeader #shortId,#actionRail button svg,#statusBar button svg,#composer button svg,#keys button svg,#keys #slash,#keys #tabKey,#keys #escapeKey";
            const problems = [];
            let smallest = Infinity;
            for (const el of document.querySelectorAll(list)) {
              const node = el.getBoundingClientRect();
              if (!node.width || !node.height || el.closest("[hidden]")) continue;
              let rect = node;
              if (el.textContent) {
                const range = document.createRange();
                range.selectNodeContents(el);
                if (range.getBoundingClientRect().width) rect = range.getBoundingClientRect();
              }
              const id = el.id || el.closest("button")?.id || el.tagName;
              if (!rect.width || !rect.height) continue;
              for (const x of [rect.left, rect.right])
                for (const y of [rect.top, rect.bottom]) {
                  const dx = Math.min(x, w - x),
                    dy = Math.min(y, h - y);
                  if (dx < r && dy < r) {
                    const gap = r - Math.hypot(r - dx, r - dy);
                    smallest = Math.min(smallest, gap);
                    if (gap < 1) problems.push([id, Math.round(x), Math.round(y), Math.round(gap)]);
                  }
                }
            }
            const actions = [
              ...document.querySelectorAll(
                "#sessionHeader button,#actionRail button,#keys button,#send,#miniKeys,#kbdDown",
              ),
            ];
            for (const btn of actions) {
              const b = btn.getBoundingClientRect();
              if (!b.width || !b.height || btn.disabled) continue;
              const center = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
              if (!center || !btn.contains(center)) problems.push(["obscured", btn.id]);
            }
            const fs = [
              ...new Set(
                [
                  ...document.querySelectorAll(
                    "#entries .line .text,#entries .line .text code,#entries .line .text pre",
                  ),
                ].map((n) => getComputedStyle(n).fontSize),
              ),
            ];
            return {
              problems,
              fs,
              clearance: Number.isFinite(smallest) ? Math.round(smallest * 10) / 10 : null,
            };
          },
          { w: width, h: height, r },
        );
        assert.deepEqual(m.problems, [], name + " " + s + " " + mode + " " + JSON.stringify(m.problems));
        assert.deepEqual(m.fs, ["12px"]);
        measures.push({ s, mode, testRadius: r, minimumCornerGap: m.clearance });
      };
      if (v) {
        await $("input").fill("检查变更");
        await page.evaluate((h) => {
          Object.defineProperty(visualViewport, "height", { value: h, configurable: true });
          visualViewport.dispatchEvent(new Event("resize"));
        }, v);
        await pause();
      }
      await verify("default");
      if (s === "inner-open" || s === "portrait") {
        if (!(await $("drawer").isVisible())) await tap("openDrawer");
        await page.locator("#rooms .room").nth(1).tap();
        await pause();
        await verify("code");
        if (name === "webkit" && process.env.POCKET_SHOTS) {
          await page.evaluate((v) => {
            document.documentElement.style.background = "#020408";
            document.body.style.clipPath = "inset(0 round " + v + "px)";
          }, r);
          await page.screenshot({ path: resolve(folder, "curve-" + s + ".png"), scale: "css" });
          await page.evaluate(() => {
            document.body.style.removeProperty("clip-path");
            document.documentElement.style.removeProperty("background");
          });
        }
        if (await $("drawer").isVisible()) {
          await tap("openDrawer");
          await pause();
          await verify("single");
        }
        await tap("sessionMeta");
        await tap("larger");
        assert.equal(await font(), "13px");
        await tap("smaller");
        assert.equal(await font(), "12px");
        await tap("smaller");
        assert.equal(await font(), "11px");
        await tap("fontSize");
        assert.equal(await font(), "12px");
        await tap("closeInfo");
        await $("input").fill("/font 14");
        await tap("send");
        await pause();
        assert.equal(await font(), "14px");
        await page.reload();
        await pause();
        assert.equal(await font(), "14px");
        await tap("openInfo");
        await tap("fontSize");
        await tap("closeInfo");
        await page.reload();
        await pause();
        assert.equal(await font(), "12px");
        await page.evaluate(() => {
          localStorage.removeItem("pocket-text-size");
          localStorage.setItem("pocket-font", "14");
        });
        await page.reload();
        await pause();
        assert.equal(await font(), "12px", "migrate legacy auto-written default");
        await page.evaluate(() => localStorage.setItem("pocket-font", "15"));
        await page.reload();
        await pause();
        assert.equal(await font(), "15px", "keep custom size");
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    console.log(
      name,
      "PASS",
      measures.length,
      "corner and hit-test states, uniform text and code, controls, reset, persistence and legacy preferences",
    );
    records.push({ name, measures });
  } finally {
    await browser.close();
  }
}
writeFileSync(resolve(folder, "checks/rounding.json"), JSON.stringify(records, null, 2) + "\n");
