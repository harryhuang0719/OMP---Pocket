// Exercise the default public entry, independently of deep-linked terminal tests.
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const demo = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href;
for (const [name, engine] of Object.entries({ webkit, chromium })) {
  const browser = await engine.launch();
  try {
    for (const [width, height, locale, colorScheme] of [
      [320, 568, "en-US", "dark"],
      [393, 852, "zh-CN", "light"],
      [466, 678, "en-US", "light"],
      [669, 951, "zh-CN", "dark"],
      [951, 669, "zh-CN", "dark"],
      [1194, 834, "en-US", "light"],
      [1440, 900, "zh-CN", "light"],
    ]) {
      const p = await browser.newPage({
        viewport: { width, height },
        hasTouch: true,
        isMobile: true,
        locale,
        colorScheme,
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
        offline: true,
      });
      const issues = [];
      p.on("request", (r) => {
        if (!/^(file|blob|data):/.test(r.url())) issues.push("network");
      });
      p.on("pageerror", (e) => issues.push(e.message));
      p.setDefaultTimeout(5000);
      try {
        await p.goto(demo);
        const en = locale.startsWith("en"),
          ui = p.locator("#station"),
          nav = (k) => ui.locator('[data-tab="' + k + '"]');
        const shot = async (n) => {
          if (process.env.POCKET_QA_OUT)
            await p.screenshot({
              path: resolve(process.env.POCKET_QA_OUT, name + "-" + width + "-" + n + ".png"),
              fullPage: true,
            });
        };
        const check = async () => {
          await p.waitForFunction(() => document.getElementById("station").clientWidth > 0);
          await p.waitForTimeout(175);
          const bad = await ui.evaluate((root) =>
            [
              root,
              ...root.querySelectorAll(".mc-pages,.mc-body,.mc-content,.mc-main,.mc-nav,.mc-header,button"),
            ]
              .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 2)
              .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
          );
          assert.deepEqual(bad, [], "overflow " + width + " " + JSON.stringify(bad));
          const btn = await nav("home").boundingBox();
          assert(
            btn &&
              btn.width >= 42 &&
              btn.height >= 42 &&
              btn.x >= 0 &&
              btn.y >= 0 &&
              btn.y + btn.height <= height + 1,
          );
          assert.equal(await ui.locator('[aria-current="page"]').count(), 1);
        };
        await ui.getByText(/A03/).first().waitFor();
        assert.equal(await ui.locator("h1").innerText(), en ? "Home" : "工作台");
        await check();
        const prompt = ui.locator(".mc-row[data-state=question] .mc-label strong").first();
        assert(
          await prompt.evaluate((e) => e.scrollHeight <= e.clientHeight + 2),
          "clipped demo question at width " + width,
        );
        assert.equal(
          await ui.locator(".mc-row[data-state=finished] .mc-when b").first().innerText(),
          en ? "Review" : "待查看",
        );
        if (width <= 370) {
          const meta = ui.locator(".mc-row[data-state=finished] .mc-label small").first();
          assert(
            await meta.evaluate(
              (e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1,
            ),
            "clipped file metadata",
          );
        }
        await shot("home");
        await ui.locator('[data-mode="actions"]').tap();
        assert.equal(await ui.locator(".mc-row").count(), 4);
        await nav("sessions").tap();
        await check();
        await ui.locator('input[type="search"]').fill("no-match-qa");
        assert.equal(await ui.locator(".mc-row").count(), 0);
        await nav("files").tap();
        await check();
        assert((await ui.locator(".mc-row").count()) > 0);
        await nav("settings").tap();
        await check();
        const mode = ui.getByRole("switch");
        assert.equal(await mode.getAttribute("aria-checked"), "true");
        await mode.tap();
        assert.equal(await mode.getAttribute("aria-checked"), "false");
        await mode.tap();
        assert.equal(await mode.getAttribute("aria-checked"), "true");
        await ui.locator(".mc-primary").tap();
        await check();
        await ui.locator(".mc-origin").tap();
        await check();
        await nav("home").tap();
        await ui.getByText(/A03/).first().tap();
        const editor = p.locator("#questionText");
        await editor.waitFor();
        assert(await ui.isHidden());
        await editor.fill("Hold these rows");
        await p.locator("#questionClose").tap();
        await p.locator("#input").waitFor();
        assert(await ui.isHidden());
        await p.locator("#input").fill("Unsent test");
        await p.locator("#openInfo").tap();
        await p.locator("#homeInfo").tap();
        await ui.waitFor();
        await ui.locator(".mc-header button:last-child").tap();
        assert.equal(await p.locator("#input").inputValue(), "Unsent test");
        await p.locator("#openInfo").tap();
        await p.locator("#homeInfo").tap();
        await ui.locator(".mc-row[data-state=finished]").filter({ hasText: /csv/i }).first().tap();
        await p.locator(".sheet-grid").waitFor();
        assert.deepEqual(issues, []);
        console.log(
          name,
          width,
          "PASS cold Home, tabs, filters, smart start, question, preserved draft, offline",
        );
      } finally {
        await p.close();
      }
    }
    // Both browser and installed readings are from a real simulator
    // display switch with the software keyboard already visible.
    for (const native of [false, true]) {
      const first = native ? { width: 466, height: 678 } : { width: 382, height: 580 };
      const p = await browser.newPage({
        viewport: first,
        screen: { width: 466, height: 678 },
        hasTouch: true,
        isMobile: true,
        locale: "en-US",
        deviceScaleFactor: 3,
        reducedMotion: "reduce",
        offline: true,
      });
      try {
        await p.addInitScript((on) => {
          Object.defineProperty(navigator, "standalone", { configurable: true, value: on });
          Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
          Object.defineProperty(screen, "width", { configurable: true, value: 466 });
          Object.defineProperty(screen, "height", { configurable: true, value: 678 });
        }, native);
        await p.goto(demo + "#terminal");
        const editor = p.locator("#input");
        if (!native) {
          await p.waitForTimeout(190);
          await p.evaluate(() => {
            Object.defineProperty(visualViewport, "height", { configurable: true, value: 374 });
            document.dispatchEvent(new Event("visibilitychange"));
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await p.waitForFunction(
            () =>
              document.body.style.getPropertyValue("--vh") === "580px" &&
              !document.body.classList.contains("keyboard"),
          );
          await p.waitForTimeout(260);
          assert(
            await editor.evaluate((e) => e.getBoundingClientRect().bottom > 450),
            "space inherited from background PWA",
          );
        }
        await editor.fill("Keep this draft");
        const measure = async (width, height, view) => {
          await p.setViewportSize({ width, height });
          await p.evaluate(
            ([v, n]) => {
              const vv = window.visualViewport;
              document.getElementById("safeProbe").style.paddingRight =
                n && innerWidth !== 669 ? "84px" : "0px";
              Object.defineProperty(vv, "height", { configurable: true, value: v });
              vv.dispatchEvent(new Event("resize"));
              window.dispatchEvent(new Event("resize"));
            },
            [view, native],
          );
          await p.waitForTimeout(340);
          const r = await editor.evaluate((e) => ({
            h: parseInt(document.body.style.getPropertyValue("--vh")),
            active: document.activeElement === e,
            bottom: e.getBoundingClientRect().bottom,
            keyboard: document.body.classList.contains("keyboard"),
          }));
          assert(r.keyboard && r.active, JSON.stringify({ width, height, view, r }));
          assert(r.bottom <= r.h + 1 && r.bottom > 42, JSON.stringify(r));
          assert.equal(await editor.inputValue(), "Keep this draft");
          return r.h;
        };
        const cover = await measure(first.width, first.height, native ? 345 : 311);
        if (!native) {
          const single = await measure(951, 561, 493);
          assert(single >= 225 && single <= 267, "single-tab keyboard: " + single);
          assert.equal(await measure(382, 580, 144), cover);
        }
        const wide = await measure(951, native ? 669 : 537, native ? 0 : -132);
        assert(wide >= 175 && wide <= (native ? 374 : 208), "unfolded editor below keyboard: " + wide);
        if (native) {
          const tall = await measure(669, 951, 883);
          assert(tall >= 500 && tall <= 572, "accessory-only keyboard: " + tall);
          assert.equal(await measure(951, 669, 374), 374);
        }
        assert.equal(await measure(first.width, first.height, native ? 212 : 144), cover);
        console.log(
          name,
          native ? "installed" : "browser",
          "PASS open and fold while typing with stale visual viewport",
        );
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
}
