// Synthetic WebKit values derived from the reported 3x screenshots. Keep one
// document alive throughout. No private screenshots or messages are used.
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeFileSync, mkdirSync } from "node:fs";
const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = resolve(project, "docs/glass");
mkdirSync(resolve(dir, "checks"), { recursive: true });
const summary = [];
for (const [name, impl] of Object.entries({ webkit, chromium })) {
  const browser = await impl.launch();
  try {
    async function exercise(old) {
      const ctx = await browser.newContext({
        locale: "zh-CN",
        viewport: { width: 951, height: 669 },
        screen: { width: 951, height: 669 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
        colorScheme: "light",
      });
      const p = await ctx.newPage();
      p.setDefaultTimeout(4000);
      await p.addInitScript(() =>
        Object.defineProperty(navigator, "standalone", { configurable: true, value: true }),
      );
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.name));
      p.on("request", (r) => {
        if (!/^(file|data):/.test(r.url())) errors.push("network");
      });
      const $ = (id) => p.locator("#" + id);
      const tap = (id) => $(id).tap();
      const event = async (height, off, t, r, b, stale = false) => {
        await p.evaluate(
          ([vh, offset, top, right, bottom, stale]) => {
            const vv = visualViewport;
            for (const [key, value] of Object.entries({ height: vh, offsetTop: offset }))
              Object.defineProperty(vv, key, { configurable: true, value });
            if (stale) {
              window.savedHeightDescriptor = Object.getOwnPropertyDescriptor(window, "innerHeight");
              Object.defineProperty(window, "innerHeight", { configurable: true, value: 669 });
            } else if ("savedHeightDescriptor" in window) {
              if (window.savedHeightDescriptor)
                Object.defineProperty(window, "innerHeight", window.savedHeightDescriptor);
              else delete window.innerHeight;
              delete window.savedHeightDescriptor;
            }
            const node = document.documentElement;
            for (const [key, value] of Object.entries({ T: top, R: right, B: bottom, L: 0 }))
              node.style.setProperty("--in" + key, value + "px");
            for (let n = 0; n < 5; n++) {
              vv.dispatchEvent(new Event("resize"));
              vv.dispatchEvent(new Event("scroll"));
              window.dispatchEvent(new Event("resize"));
            }
          },
          [height, off, t, r, b, stale],
        );
        await p.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
        );
      };
      const capture = async (label) => {
        const m = await p.evaluate(() => {
          const get = (id) => document.getElementById(id).getBoundingClientRect();
          return {
            top: Math.round(get("workspace").top),
            bottom: Math.round(get("shell").bottom),
            area: [Math.round(get("feed").width), Math.round(get("feed").height)],
            editor: Math.round(get("composer").bottom),
            search: !!get("find").height,
            compact: document.body.classList.contains("type-mode"),
          };
        });
        if (process.env.POCKET_SHOTS && name === "webkit" && label)
          await p.screenshot({
            path: resolve(dir, "turn-" + label + (old ? "-before" : "") + ".png"),
            scale: "css",
            animations: "disabled",
            clip: {
              x: 0,
              y: 0,
              width: label === "portrait" ? 669 : 951,
              height: label === "editing" ? 323 : label === "portrait" ? 951 : 669,
            },
          });
        return m;
      };
      await p.goto(
        pathToFileURL(old ? process.env.POCKET_BEFORE_TURN : resolve(project, "OMP-Pocket.html")).href +
          "#terminal",
      );
      await p.waitForTimeout(330);
      await tap("findBtn");
      await event(587, 82, 82, 84, 0);
      await p.waitForTimeout(180);
      const wide = await capture("search");
      const sample = "旋转时保留草稿";
      await $("input").fill(sample);
      await event(241, 82, 82, 84, 0);
      await p.waitForTimeout(180);
      const edit = await capture("editing");
      await p.setViewportSize({ width: 669, height: 951 });
      await event(587, 82, 82, 0, 34, true);
      await p.waitForTimeout(500);
      const portrait = await capture("portrait");
      if (old) {
        await ctx.close();
        return { wide, edit, portrait };
      }
      assert.equal(wide.top, 0, "stale offset in landscape");
      assert.equal(wide.bottom, 669);
      assert(wide.search);
      assert.equal(edit.top, 0);
      assert.equal(edit.bottom, 323);
      assert.equal(edit.editor, 323);
      assert(!edit.search, "empty find row must disappear when returning to input");
      assert(edit.compact);
      assert.equal(portrait.top, 0);
      assert.equal(portrait.bottom, 951, "old landscape height persisted after rotation");
      assert(!portrait.compact);
      assert.equal(await $("input").inputValue(), sample);

      await event(951, 0, 82, 0, 34);
      await p.waitForTimeout(370);
      // Mutation-count the actual viewport commit, not RAF scheduling callbacks.
      await p.evaluate(() => {
        window.commits = 0;
        const seen = new MutationObserver(() => window.commits++);
        seen.observe(document.getElementById("viewInfo"), { childList: true });
      });
      for (let i = 0; i < 5; i++) await event(951, 0, 82, 0, 34);
      const sameWindowWrites = await p.evaluate(() => window.commits);
      assert.equal(sameWindowWrites, 0, "same-size scroll notifications rewrote layout");
      await $("input").evaluate((el) => {
        el.setSelectionRange(2, 2);
        el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "测" }));
      });
      const steps = [];
      for (let i = 0; i < 12; i++) {
        const landscape = i % 2 === 0,
          keyboard = i % 4 < 2;
        const width = landscape ? 951 : 669,
          height = landscape ? 669 : 951;
        await p.setViewportSize({ width, height });
        const visible = keyboard ? (landscape ? 323 : 516) : height;
        await event(
          visible - (landscape ? 82 : 0),
          landscape ? 82 : 0,
          82,
          landscape ? 84 : 0,
          landscape ? 0 : 34,
        );
        const d = await capture();
        if (d.bottom !== visible)
          console.log(
            await p.evaluate(() => ({
              iw: innerWidth,
              ih: innerHeight,
              w: screen.width,
              h: screen.height,
              doc: document.documentElement.clientWidth,
              vv: [
                visualViewport.width,
                visualViewport.height,
                visualViewport.offsetTop,
                visualViewport.scale,
              ],
              focus: document.activeElement.id,
              calc: document.getElementById("viewInfo").title,
            })),
          );
        assert.equal(d.top, 0);
        assert.equal(d.bottom, visible, "orientation height " + i + " " + JSON.stringify(d));
        assert.equal(d.compact, keyboard);
        const state = await $("input").evaluate((el) => [
          el.value,
          el.selectionStart,
          el.selectionEnd,
          el === document.activeElement,
        ]);
        assert.deepEqual(state, [sample, 2, 2, true]);
        steps.push([width, d.bottom]);
      }
      await $("input").evaluate((el) =>
        el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "测" })),
      );
      await p.waitForTimeout(540);
      const writes = await p.evaluate(() => window.commits);
      assert(writes <= steps.length * 2 + 1, "unexpected layout churn " + writes);
      assert.equal((await capture()).bottom, 951);
      assert.deepEqual(errors, []);
      await ctx.close();
      return { wide, edit, portrait, steps, sameWindowWrites, orientationWrites: writes };
    }
    const before = process.env.POCKET_BEFORE_TURN ? await exercise(true) : undefined;
    const after = await exercise(false);
    console.log(name, "PASS", JSON.stringify({ before, after }));
    summary.push({ name, version: browser.version(), before, after });
  } finally {
    await browser.close();
  }
}
writeFileSync(
  resolve(dir, "checks", process.env.POCKET_BEFORE_TURN ? "rotation.json" : "rotation-local.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
