import { webkit, chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const base = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  results = [];
for (const engine of ["webkit", "chromium"]) {
  const browser = await (engine === "webkit" ? webkit : chromium).launch({ headless: true });
  try {
    const ctx = await browser.newContext({
      locale: "zh-CN",
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
      viewport: { width: 382, height: 580 },
      reducedMotion: "reduce",
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(5000);
    await p.goto(pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal");
    const $ = (id) => p.locator("#" + id);
    const tap = (id) => $(id).tap();
    await p.waitForTimeout(230);
    await tap("openDrawer");
    await p.locator("#rooms .room").nth(1).tap();
    // Long, locally generated output. No fixture requests are routed to a provider.
    for (let i = 0; i < 14; i++) {
      await $("input").fill("/context");
      await tap("send");
    }
    await p.waitForTimeout(210);
    await $("feed").evaluate((n) => (n.scrollTop = 730));
    await p.waitForTimeout(260);
    const visible = () =>
      $("feed").evaluate((n) => {
        const top = n.getBoundingClientRect().top;
        const row = [...n.querySelectorAll(".line")].find((m) => m.getBoundingClientRect().bottom > top + 1);
        return {
          id: row?.dataset.row,
          offset: Math.round(row.getBoundingClientRect().top - top),
          scroll: n.scrollTop,
        };
      });
    const initially = await visible();
    // The denser transcript deliberately runs out of rows below this position in the taller layout.
    assert(Math.abs(initially.scroll - 730) < 1, "did not retain the first manual scroll");
    await p.setViewportSize({ width: 669, height: 867 });
    await p.waitForTimeout(315);
    const end = await $("feed").evaluate((n) => n.scrollHeight - n.clientHeight - n.scrollTop);
    assert(Math.abs(end) < 1, "short transcript should reach the end after expanding");
    await p.setViewportSize({ width: 382, height: 580 });
    await p.waitForTimeout(315);
    const returned = await visible();
    assert.equal(initially.id, returned.id, "unclamp on return to cover");
    assert(Math.abs(initially.scroll - returned.scroll) < 1, "restore clamped anchor");
    for (let i = 14; i < 23; i++) {
      await $("input").fill("/context");
      await tap("send");
    }
    await p.waitForTimeout(200);
    await $("feed").evaluate((n) => (n.scrollTop = 730));
    await p.waitForTimeout(240);
    const first = await visible();
    assert(first.id, "select old row");
    assert(Math.abs(first.scroll - 730) < 1, "focus settling must not undo a manual scroll");
    const shifts = [];
    for (const [width, height] of [
      [951, 585],
      [669, 867],
      [385, 571],
      [382, 580],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(310);
      const now = await visible();
      const delta = await $("feed").evaluate((n, original) => {
        const same = [...n.querySelectorAll(".line")].find((el) => el.dataset.row === original.id);
        return Math.abs(same.getBoundingClientRect().top - n.getBoundingClientRect().top - original.offset);
      }, first);
      shifts.push(+delta.toFixed(2));
      assert(
        now.id === first.id || delta <= 4,
        engine + " changed anchor: " + JSON.stringify([width, height, first, now, delta]),
      );
    }
    const measure = {
      engine,
      clampedAnchorRestored: true,
      anchorSame: true,
      shiftsPx: shifts,
      syntheticTouch: [],
    };
    await $("input").fill("会话乙：折叠未完成的草稿");
    await tap("openDrawer");
    await p.locator("#rooms .room").first().tap();
    await $("input").fill("会话甲的草稿");
    await tap("openDrawer");
    await p.locator("#rooms .room").nth(1).tap();
    await p.waitForTimeout(230);
    assert.equal(await $("input").inputValue(), "会话乙：折叠未完成的草稿");
    assert.equal((await visible()).id, first.id);
    await $("input").fill("");
    const long = p.locator("#entries .codebody pre").first();
    await long.scrollIntoViewIfNeeded();
    if (engine === "chromium") {
      const session = await ctx.newCDPSession(p);
      const gesture = async (x, y, dx, dy) => {
        const touch = (type, points) =>
          session.send("Input.dispatchTouchEvent", { type, touchPoints: points });
        await touch("touchStart", [{ x, y, id: 1 }]);
        for (let i = 1; i <= 15; i++) {
          await touch("touchMove", [{ x: x + (dx * i) / 15, y: y + (dy * i) / 15, id: 1 }]);
          await p.waitForTimeout(18);
        }
        await touch("touchEnd", []);
        await p.waitForTimeout(650);
      };
      await p.waitForTimeout(250);
      const r = await long.boundingBox(),
        before = await visible();
      const canScroll = await long.evaluate((n) => n.scrollWidth > n.clientWidth);
      assert(canScroll);
      await gesture(r.x + r.width * 0.85, r.y + 42, -150, 0);
      const dx = await long.evaluate((n) => n.scrollLeft);
      assert(dx > 10);
      measure.syntheticTouch.push({ horizontalCodeScroll: dx });
      const b = await visible();
      await gesture(r.x + 125, r.y + 92, 0, -83);
      const a = await visible();
      assert(a.scroll - b.scroll > 15, JSON.stringify({ r, b, a, before }));
      assert(await long.isVisible());
      assert(await $("reference").isHidden());
      measure.syntheticTouch.push({ verticalFeedScroll: a.scroll - b.scroll });
      await tap("slash");
      await p.waitForTimeout(100);
      const opts = await $("choices").boundingBox();
      await gesture(opts.x + 117, opts.y + opts.height - 34, 0, -150);
      const dy = await $("choices").evaluate((n) => n.scrollTop);
      assert(dy > 10);
      assert(await $("menu").isVisible());
      assert.equal(await $("input").inputValue(), "/");
      measure.syntheticTouch.push({ commandListScroll: dy });
      await tap("closeMenu");
      await $("input").fill("abcdef0123456789");
      const control = await $("leftKey").boundingBox();
      const touch = (type, points) => session.send("Input.dispatchTouchEvent", { type, touchPoints: points });
      await touch("touchStart", [{ id: 1, x: control.x + 22, y: control.y + 21 }]);
      await p.waitForTimeout(710);
      await touch("touchCancel", []);
      const held = await $("input").evaluate((n) => n.selectionStart);
      await p.waitForTimeout(260);
      assert(held >= 6 && held <= 13, "touch hold");
      assert.equal(await $("input").evaluate((n) => n.selectionStart), held, "cancelled hold released");
      await tap("rightKey");
      assert.equal(
        await $("input").evaluate((n) => n.selectionStart),
        held + 1,
        "new tap after cancellation",
      );
      measure.syntheticTouch.push({ heldTouchSteps: 16 - held, touchCancel: true });
      await session.detach();
    }
    console.log(measure);
    results.push(measure);
  } finally {
    await browser.close();
  }
}
mkdirSync(resolve(base, process.env.POCKET_DUO_DIR || "docs/glass", "checks"), { recursive: true });
writeFileSync(
  resolve(base, process.env.POCKET_DUO_DIR || "docs/glass", "checks/interactions.json"),
  JSON.stringify(results, null, 2) + "\n",
);
