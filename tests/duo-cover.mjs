// 1398 × 2034 cover captured at 3x. Replay keyboard heights and transitions
// without trusting the width alone to identify a particular handset.
import { chromium, webkit } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";
const url = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../OMP-Pocket.html")).href;
for (const [name, engine] of Object.entries({ webkit, chromium })) {
  const browser = await engine.launch({ headless: true });
  try {
    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 466, height: 678 },
      screen: { width: 466, height: 678 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    await p.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
    );
    await p.goto(url);
    async function layout(width, height, right = 84, left = 0) {
      await p.setViewportSize({ width, height });
      await p.evaluate(
        ([r, l]) => {
          for (const [n, v] of Object.entries({ T: 0, L: l, B: 34, R: r }))
            document.documentElement.style.setProperty("--in" + n, v + "px");
          window.dispatchEvent(new Event("resize"));
        },
        [right, left],
      );
      await p.waitForTimeout(330);
      return await p.evaluate(() => {
        const rect = (n) => n.getBoundingClientRect(),
          nav = document.querySelector("#toolsNav"),
          w = document.querySelector("#workspace");
        const hits = [...nav.querySelectorAll("button")]
          .filter((n) => rect(n).width)
          .map((n) => {
            const b = rect(n);
            return {
              id: n.id,
              x: b.left,
              y: b.top,
              w: b.width,
              h: b.height,
              hit: n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
            };
          });
        const rows = [...document.querySelectorAll("#entries>.line")].map((n) => rect(n));
        return {
          cover: document.querySelector("#shell").classList.contains("cover-rail"),
          hits,
          width: rect(w).width,
          nav: nav.parentElement.id,
          gaps: rows.slice(1).map((r, i) => r.top - rows[i].bottom),
          draft: document.querySelector("#input").value,
          keys: [...document.querySelectorAll("#keys button")]
            .filter((n) => rect(n).width)
            .map((n) => n.textContent.trim()),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
    }
    const verify = (state, min) => {
      assert(state.cover);
      assert.equal(state.nav, "actionRail");
      assert(state.hits.length >= min, JSON.stringify(state));
      assert(!state.overflow);
      assert.equal(state.width, 382);
      for (const b of state.hits) {
        assert(
          b.hit &&
            b.w >= 44 &&
            b.h >= 44 &&
            b.x >= 382 &&
            b.x + b.w <= 442 &&
            b.y >= 178 &&
            b.y + b.h < p.viewportSize().height,
          JSON.stringify(b),
        );
      }
      assert(state.keys.includes("Tab") && state.keys.includes("Esc"));
    };
    const first = await layout(466, 678);
    verify(first, 9);
    await p.locator("#dockBooks").tap();
    await p.locator("#books .book-empty").waitFor();
    await p.locator("#bookClose").tap();
    assert(await p.locator("#dockSkills").isVisible());
    // Installed WebKit can still report non-unit scale after focusing a
    // field. Opening/closing a pane must not depend on a fresh resize event.
    await p.evaluate(() =>
      Object.defineProperty(visualViewport, "scale", { value: 1.17, configurable: true }),
    );
    await p.locator("#refToggle").tap();
    await p.locator("#reference .preview-entry").first().waitFor({ timeout: 4200 });
    assert.equal(await p.locator("#refToggle").getAttribute("aria-expanded"), "true");
    await p.locator("#refClose").tap();
    assert(await p.locator("#reference").isHidden());
    await p.evaluate(() => {
      delete visualViewport.scale;
      window.dispatchEvent(new Event("resize"));
    });
    console.log(name, "PASS cover open and close preview during a transient scaled viewport");
    assert(first.gaps[0] >= 9 && first.gaps[1] >= 16 && first.gaps[2] >= 9);
    for (const sel of ["#dockTasks", "#centerClose", "#openInfo", "#closeInfo", "#dockSkills", "#quickClose"])
      await p.locator(sel).tap();
    await p.locator("#input").fill("跨屏草稿");
    for (const h of [395, 344, 310, 278]) {
      const next = await layout(466, h);
      verify(next, h >= 340 ? 3 : 1);
      assert.equal(next.draft, "跨屏草稿");
    }
    await p.locator("#input").blur();
    await layout(951, 669);
    const back = await layout(466, 678);
    verify(back, 8);
    assert.equal(back.draft, "跨屏草稿");
    assert(!(await layout(466, 678, 0)).cover);
    assert(!(await layout(466, 678, 84, 84)).cover);
    assert(!(await layout(382, 580, 0)).cover);
    // A first launch can have a physically present status column although
    // safe-area-inset-right has not settled. Override only the hardware hints.
    await p.evaluate(() =>
      Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true }),
    );
    verify(await layout(466, 678, 0), 8);
    assert.match(await p.locator("#viewInfo").getAttribute("title"), /启动校准/);
    verify(await layout(466, 678, 84), 8);
    assert(!/启动校准/.test(await p.locator("#viewInfo").getAttribute("title")));
    await p.evaluate(() =>
      Object.defineProperty(navigator, "standalone", { value: false, configurable: true }),
    );
    assert(!(await layout(466, 678, 0)).cover, "Safari tabs must keep their own browser controls");
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS cover rail, clock and edge clearance, hit targets, keyboard, fold back, turn spacing, ordinary narrow windows",
    );
  } finally {
    await browser.close();
  }
}
