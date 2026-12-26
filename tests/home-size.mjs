// Read actual font sizes after navigating, including the user preference
// path. A fixed-size Home can pass a narrower viewport-only smoke test.
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const demo = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href;
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch();
  try {
    for (const [width, height, px, en] of [
      [320, 568, 11, true],
      [393, 852, 12, false],
      [360, 780, 13, true],
      [669, 951, 14, false],
      [393, 852, 15, true],
      [756, 1158, 15, true],
      [1194, 820, 16, false],
      [951, 669, 17, true],
      [393, 852, 18, true],
    ]) {
      const p = await browser.newPage({
        viewport: { width, height },
        locale: en ? "en-US" : "zh-CN",
        hasTouch: true,
        isMobile: true,
        colorScheme: en ? "dark" : "light",
        offline: true,
        reducedMotion: "reduce",
      });
      p.setDefaultTimeout(6700);
      try {
        const $ = (q) => p.locator(q);
        const tap = (q) => $(q).first().tap();
        const issue = async (line) => {
          await $("#input").fill(line);
          await tap("#send");
        };
        const size = (selector) =>
          $(selector)
            .first()
            .evaluate((e) => getComputedStyle(e).fontSize);
        const check = async (expected) => {
          const q = '#station .mc-row[data-state="question"] .mc-label strong';
          await $(q).first().waitFor();
          await p.evaluate(() => document.fonts.ready);
          const want = expected + "px";
          for (const selector of [
            q,
            '#station .mc-row[data-state="finished"] .mc-label strong',
            "#station .mc-option",
            "#hubDirectory",
          ]) {
            assert.equal(await size(selector), want, selector + " " + width);
          }
          assert.equal(await size("#stationTitle"), await size("#name"));
          const clipped = await $(q)
            .first()
            .evaluate((e) => e.scrollHeight > e.clientHeight + 2);
          assert(!clipped, "question title clipped at " + width + "/" + expected);
          const detail = await $('#station .mc-row[data-state="finished"] .mc-label small')
            .first()
            .evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1);
          assert(detail, "file detail clipped at " + width + "/" + expected);
          const boxes = await $("#station").evaluate((root) =>
            [...root.querySelectorAll(".mc-header,.mc-nav,.mc-main,.mc-content,button")]
              .filter(
                (e) =>
                  e.clientWidth > 0 &&
                  (e.scrollWidth > e.clientWidth + 2 || (e.tagName === "BUTTON" && e.offsetHeight < 42)),
              )
              .map((e) => e.className),
          );
          assert.deepEqual(boxes, [], "Home controls " + width + "/" + expected);
        };
        if (px !== 12) await p.addInitScript((v) => localStorage.setItem("pocket-text-size", String(v)), px);
        await p.goto(demo);
        await check(px);
        if (width === 320) {
          // WebKit can update media queries a frame before ResizeObserver
          // moves the old tablet navigation into the phone footer.
          const correct = await $("#station").evaluate((root) => {
            const previous = root.className;
            try {
              root.classList.add("mc-wide", "mc-long");
              const header = root.querySelector(".mc-header");
              const title = root.querySelector('.mc-row[data-state="question"] .mc-label strong');
              return (
                root.querySelector(".mc-rail").offsetWidth === 0 &&
                root.querySelector(".mc-aside").offsetWidth === 0 &&
                header.scrollWidth <= header.clientWidth + 1 &&
                title.scrollHeight <= title.clientHeight + 1
              );
            } finally {
              root.className = previous;
            }
          });
          assert(correct, "old tablet columns squeezed the phone layout");
        }
        await tap("#station .hub-entry:visible");
        await $('[data-hub-project="import"]').waitFor();
        assert.equal(await size(".hub-label strong"), px + "px");
        await tap('[data-hub-project="import"]');
        const lane = $('.hub-tab[aria-pressed="true"]:visible').first();
        await lane.waitFor();
        assert(await lane.evaluate((e) => e.scrollHeight <= e.clientHeight + 1), "lane indicator clipped");
        await tap('#station button[data-tab="sessions"]');
        const search = $("#station .mc-search");
        await search.fill(en ? "import" : "导入");
        assert(parseFloat(await size("#station .mc-search")) >= 16);
        await tap('#station .mc-row[data-state="ready"]');
        await $("#entries .line .text").first().waitFor();
        assert.equal(await size("#entries .line .text"), px + "px");
        await issue("/tasks");
        const task = "#jobList .inboxLine .jobLabel strong";
        await $(task).first().waitFor();
        assert.equal(await size(task), px + "px");
        await tap("#centerClose");
        if (px === 12) {
          await tap("#sessionMeta");
          await tap("#larger");
          await tap("#closeInfo");
          assert.equal(await size("#thread"), "13px");
          await issue("/home");
          await check(13);
          await p.reload();
          await check(13);
          await tap('#station .mc-row[data-state="ready"]');
          await issue("/font 16");
          assert.equal(await size("#thread"), "16px");
          await issue("/home");
          await check(16);
          await tap('#station .mc-row[data-state="ready"]');
          await tap("#sessionMeta");
          await tap("#fontSize");
          await tap("#closeInfo");
          assert.equal(await size("#thread"), "12px");
        }
        await issue("/home");
        await check(px);
        console.log(
          engine.name(),
          width,
          px,
          "PASS Home and terminal share the chosen size, project and inbox match",
        );
      } finally {
        await p.close();
      }
    }
    await firstUnfold(browser, engine.name());
  } finally {
    await browser.close();
  }
}

// Safari on Duo can report a full-height editor even though the docked
// keyboard is still present. Reproduce the first unfold with two tabs.
async function firstUnfold(browser, engine) {
  const p = await browser.newPage({
    viewport: { width: 382, height: 580 },
    screen: { width: 466, height: 678 },
    deviceScaleFactor: 3,
    locale: "en-US",
    isMobile: true,
    hasTouch: true,
    offline: true,
    reducedMotion: "reduce",
  });
  try {
    p.setDefaultTimeout(6500);
    await p.addInitScript(() => {
      // Playwright WebKit reports zero touch points even with hasTouch enabled.
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
      Object.defineProperty(navigator, "standalone", { configurable: true, value: false });
      Object.defineProperty(screen, "width", { configurable: true, value: 466 });
      Object.defineProperty(screen, "height", { configurable: true, value: 678 });
    });
    await p.goto(demo);
    await p.locator('#station .mc-row[data-state="question"]').filter({ hasText: "A03" }).tap();
    const field = p.locator("#questionText");
    await field.fill("Hold these rows");
    const frame = async (width, height, large, visible, top) => {
      await p.setViewportSize({ width, height });
      await p.evaluate(
        ([large, visible, top]) => {
          const vv = window.visualViewport;
          document.getElementById("largeProbe").style.height = large + "px";
          Object.defineProperty(vv, "height", { configurable: true, value: visible });
          Object.defineProperty(vv, "offsetTop", { configurable: true, value: top });
          vv.dispatchEvent(new Event("resize"));
          window.dispatchEvent(new Event("resize"));
        },
        [large, visible, top],
      );
      // A slow browser may not have drawn its first resized frame yet.
      await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    };
    await frame(382, 580, 618, 271, 163);
    await frame(867, 513, 596, 271, 163);
    for (const [visible, top] of [
      [494, 19],
      [493, 9],
      [494, 19],
      [183, 0],
    ]) {
      await frame(951, 513, 596, visible, top);
      const view = await field.evaluate((e) => {
        const button = document.getElementById("questionSend");
        const targets = [e, button];
        return {
          space: parseInt(document.body.style.getPropertyValue("--sheet-space")),
          focus: document.activeElement === e,
          inside: targets.every((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.height >= 43 &&
              box.top >= 0 &&
              box.bottom <= 273 &&
              node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
            );
          }),
        };
      });
      assert(view.focus && view.inside, JSON.stringify({ engine, visible, top, view }));
      assert.equal(view.space, visible === 183 ? 183 : 246);
    }
    assert.equal(await field.inputValue(), "Hold these rows");
    console.log(
      engine,
      "PASS first two-tab unfold, editor and submit above the keyboard, real clearance restored",
    );
  } finally {
    await p.close();
  }
}
