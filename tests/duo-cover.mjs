// 1398 × 2034 cover captured at 3x. Replay keyboard heights and transitions
// without trusting the width alone to identify a particular handset.
import { chromium, webkit } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";
const url =
  pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../OMP-Pocket.html")).href + "#terminal";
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
    // A Home Screen web app can report the screen in its natural orientation
    // while visualViewport only removes the accessory bar after the turn.
    const keys = async (w, h, v, edge, reverse = false, modal = false) => {
      await p.setViewportSize({ width: w, height: h });
      await p.evaluate(
        ([v, l, r]) => {
          const style = document.documentElement.style;
          style.setProperty("--inR", r + "px");
          style.setProperty("--inL", l + "px");
          Object.defineProperty(visualViewport, "height", { value: v, configurable: true });
          visualViewport.dispatchEvent(new Event("resize"));
          window.dispatchEvent(new Event("resize"));
        },
        [v, reverse ? 84 : 0, reverse ? 0 : 84],
      );
      // Slow WebKitGTK frames can still show the pre-keyboard sheet at
      // 240ms. Wait for Pocket to consume this exact viewport sample and
      // finish its transition. The hit tests below run without retries.
      await p.waitForFunction(
        ({ width, visible, modal }) => {
          const info = document.getElementById("viewInfo");
          const sheet = document.getElementById("books");
          return (
            document.documentElement.clientWidth === width &&
            info.title.includes(" · 可视 " + visible + " + ") &&
            !document.body.classList.contains("rotating") &&
            (!modal || !sheet.getAnimations().some((effect) => effect.playState === "running"))
          );
        },
        { width: w, visible: v, modal },
        { timeout: 3000 },
      );
      const m = await p.evaluate((modal) => {
        const d = (id) => document.getElementById(id);
        const box = (id) => d(id).getBoundingClientRect();
        const hit = (id) => {
          const b = box(id);
          return (
            b.width > 0 &&
            b.height > 0 &&
            d(id).contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
          );
        };
        const el = modal ? "bookNote" : "input",
          action = modal ? "bookSave" : "send";
        const end = box(action).bottom;
        return {
          keyboard: document.body.classList.contains("keyboard"),
          view: parseFloat(document.body.style.getPropertyValue("--vh")),
          draft: d("input").value,
          focus: document.activeElement?.id,
          top: box(el).top,
          height: box(el).height,
          end,
          keysBottom: box("keys").bottom,
          canTap: hit(el) && hit(action),
          sheet: modal ? box("books").bottom : 0,
        };
      }, modal);
      assert(
        m.keyboard && m.canTap && m.height >= 32 && m.top >= 0 && m.end <= edge + 1 && m.view === edge,
        JSON.stringify({ w, h, v, m }),
      );
      assert.equal(m.draft, "跨屏草稿");
      assert.equal(m.focus, modal ? "bookNote" : "input");
      if (modal) assert(m.end <= m.sheet && m.sheet <= edge + 1, JSON.stringify(m));
      else assert(m.keysBottom <= edge + 1, JSON.stringify(m));
    };
    await p.locator("#input").focus();
    for (const [portrait, collapsed, reverse] of [
      [345, 49, false],
      [305, 32, true],
    ]) {
      await keys(466, 678, portrait, portrait);
      await keys(678, 466, 398, 165, reverse);
      await keys(466, 678, collapsed, 305);
      await keys(466, 678, 610, 305);
    }
    const clearKeyboard = async () => {
      await p.evaluate(() => {
        document.activeElement?.blur();
        delete visualViewport.height;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await layout(466, 678);
      assert.equal(await p.evaluate(() => parseInt(document.body.style.getPropertyValue("--vh"))), 678);
    };
    await clearKeyboard();
    await p.locator("#entries .assistant .message-more").last().tap();
    await p.locator("#messageBookmark").tap();
    await p.locator("#bookNote").fill("折转也保留");
    await keys(466, 678, 305, 305, false, true);
    await keys(678, 466, 398, 165, true, true);
    await p.locator("#bookSave").tap();
    await clearKeyboard();
    await p.locator("#dockBooks").tap();
    assert.equal(await p.locator(".book-note").textContent(), "折转也保留");
    await p.locator("#bookClose").tap();
    console.log(
      name,
      "PASS both folded rotations, accessory-only frame, Pinyin keyboard, bookmark save and caret",
    );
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
