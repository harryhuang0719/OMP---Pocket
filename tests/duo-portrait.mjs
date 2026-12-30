// Replay the installed portrait window, its keyboard and the return to landscape.
// Only the host metrics are synthetic. Exercise the real offline UI and actual taps.
import { webkit, chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const records = [];
for (const [name, impl] of Object.entries({ webkit, chromium })) {
  const browser = await impl.launch();
  try {
    const p = await browser.newPage({
      viewport: { width: 669, height: 869 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      colorScheme: "light",
    });
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    p.on("request", (r) => {
      if (!/^(file|data):/.test(r.url())) errors.push("network");
    });
    const el = (id) => p.locator("#" + id),
      tap = (id) => el(id).tap();
    const state = () =>
      p.evaluate(() => {
        const node = (id) => document.getElementById(id),
          rect = (id) => node(id).getBoundingClientRect();
        const visible = [
          ...document.querySelectorAll("#toolsNav button,#keys button,#composer button,#fitQuick"),
        ].filter((b) => b.offsetWidth && !b.disabled);
        const controls = visible
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return (
              r.width < 43.5 ||
              r.height < 43.5 ||
              !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
            );
          })
          .map((b) => b.id);
        const header = getComputedStyle(node("sessionHeader"));
        return {
          width: rect("sessionHeader").width,
          titleLeft: rect("sessionMeta").left,
          drawerRight: rect("drawer").right,
          titleHit: node("sessionMeta").contains(
            document.elementFromPoint(rect("sessionMeta").left + 14, rect("sessionMeta").top + 13),
          ),
          seam:
            header.backgroundColor === getComputedStyle(node("workspace")).backgroundColor &&
            header.backgroundImage === "none" &&
            header.position === "fixed",
          surface: node("shell").clientHeight,
          top: rect("shell").top,
          head: rect("sessionHeader").top,
          headHeight: rect("sessionHeader").height,
          corner: node("shell").classList.contains("status-top"),
          edit: rect("composer").bottom,
          work: rect("workspace").bottom,
          room: rect("feed").height,
          kb: document.body.classList.contains("keyboard"),
          quick: !!rect("fitQuick").width,
          trial: !node("fitPreview").hidden,
          clipped: controls,
          active: visible.length,
          updates: window.rechecks,
          statusVisible: Math.max(
            ...[...document.querySelectorAll("#deviceStrip > *,#sessionHeader > *")]
              .map((n) => n.getBoundingClientRect())
              .filter((b) => b.width && b.top < 82)
              .map((b) => b.right),
          ),
          stripVisible: rect("deviceStrip").height === 82,
          controlsStart: Math.min(
            ...[...document.querySelectorAll("#sessionHeader button, #sessionHeader [role=button]")]
              .map((n) => n.getBoundingClientRect())
              .filter((r) => r.width && r.height)
              .map((r) => r.top),
          ),
          rail: rect("toolsNav").top,
          checks: node("viewInfo")
            .title.split("\n")
            .find((s) => s.startsWith("VH ")),
          offset: window.scrollY,
        };
      });
    const host = async ({
      w = 669,
      layout = 869,
      hit = layout,
      large = 951,
      view = layout,
      offset = 0,
      t = 0,
      r = 0,
      b = 34,
      wait = 120,
    } = {}) => {
      await p.setViewportSize({ width: w, height: hit });
      await p.evaluate(
        ({ layout, large, view, offset, t, r, b }) => {
          for (const [node, key, value] of [
            [window, "innerHeight", layout],
            [visualViewport, "height", view],
            [visualViewport, "offsetTop", offset],
          ])
            Object.defineProperty(node, key, { value, configurable: true });
          for (const [k, v] of Object.entries({ T: t, R: r, B: b, L: 0 }))
            document.documentElement.style.setProperty("--in" + k, v + "px");
          document.getElementById("largeProbe").style.height = large + "px";
          document.getElementById("safeProbe").style.height = layout + "px";
          window.dispatchEvent(new Event("resize"));
          visualViewport.dispatchEvent(new Event("resize"));
        },
        { layout, large, view, offset, t, r, b },
      );
      await p.waitForTimeout(wait);
      return state();
    };
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
      Object.defineProperty(screen, "width", { value: 466, configurable: true });
      Object.defineProperty(screen, "height", { value: 678, configurable: true });
    });
    // Neither a prior landscape preference nor a stale portrait preference
    // should ever translate the new portrait UI into the system status bar.
    await p.addInitScript(() => {
      for (const k of ["landscape", "portrait"]) localStorage.setItem("pocket-" + k + "-top-verified", "yes");
    });
    await p.goto(pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal");
    await p.evaluate(() => {
      window.rechecks = 0;
      const meta = document.querySelector("meta[name=viewport]");
      new MutationObserver(() => {
        if (meta.content.includes("viewport-fit=contain")) window.rechecks++;
      }).observe(meta, { attributes: true, attributeFilter: ["content"] });
    });
    const safe = (s) => {
      assert.equal(s.offset, 0);
      assert(s.active >= 4);
      assert.deepEqual(s.clipped, [], JSON.stringify(s));
    };
    const cold = await host({ large: 869, wait: 690 });
    assert.equal(cold.surface, 869);
    assert(cold.checks.includes("系统顶部 82px") && !cold.quick && cold.head === 0);
    assert(cold.seam && cold.width === 669, JSON.stringify(cold));
    assert.equal(cold.work, 835);
    assert.equal(cold.updates, 0);
    safe(cold);
    const clipped = await host({ wait: 330 });
    assert.equal(clipped.updates, 0);
    assert(!clipped.quick && clipped.edit <= 835);
    safe(clipped);
    await tap("sessionMeta");
    assert((await el("info").isVisible()) && (await el("fitEdge").isHidden()));
    await tap("closeInfo");
    await p.evaluate(() => document.getElementById("fitQuick").click());
    assert.equal((await state()).top, 0);
    assert(!(await state()).trial);
    await tap("openDrawer");
    assert(await el("drawer").isVisible());
    await el("rooms").locator(".room").nth(1).tap();
    await p.waitForTimeout(520);
    const selected = await state();
    assert(selected.seam && selected.top === 0 && !selected.quick && !selected.trial && !selected.updates);
    assert(selected.titleHit && selected.titleLeft >= selected.drawerRight, JSON.stringify(selected));
    safe(selected);
    await tap("openDrawer");
    assert(!(await el("drawer").isVisible()));
    await p.emulateMedia({ colorScheme: "dark" });
    assert((await state()).seam);
    await p.emulateMedia({ colorScheme: "light" });
    await tap("refToggle");
    assert(await el("reference").isVisible());
    await p.waitForTimeout(120); // The button is still a little smaller right after the tap.
    const dual = await state();
    assert(dual.top === 0 && dual.titleHit && dual.head === 0 && !dual.trial && dual.edit <= 835);
    safe(dual);
    await tap("refClose");
    await tap("findBtn");
    await el("query").fill("检查");
    const find = await host({ view: 434 });
    assert(find.kb && find.head === 0 && !find.quick && find.titleHit);
    assert(
      await el("closeFind").evaluate((n) => {
        const b = n.getBoundingClientRect();
        return n.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
      }),
    );
    await tap("closeFind");
    await host();
    const wide = await host({ w: 951, layout: 669, large: 669, r: 84, wait: 340 });
    assert.equal(wide.surface, 669);
    assert(!wide.trial && !wide.quick && wide.top === 0 && wide.work === 669);
    safe(wide);
    const back = await host({ wait: 630 });
    assert(!back.quick && back.work === 835 && back.top === 0);
    await el("input").fill("草稿和光标都在");
    await el("input").evaluate((n) => n.setSelectionRange(3, 3));
    const keys = await host({ view: 434 });
    assert(keys.kb && !keys.quick && keys.top === 0 && keys.edit === 434 && keys.room >= 344);
    safe(keys);
    const nudged = await host({ view: 434, offset: 17 });
    assert(nudged.kb && nudged.head === 17 && nudged.edit === 451 && nudged.titleHit);
    safe(nudged);
    const afterScroll = await host({ view: 352, offset: 82 });
    assert(afterScroll.kb && afterScroll.head === 0 && afterScroll.edit === 434 && !afterScroll.quick);
    safe(afterScroll);
    const restored = await host({ wait: 580 });
    assert.equal(restored.updates, back.updates);
    assert.deepEqual(
      await el("input").evaluate((n) => [
        n.value,
        n.selectionStart,
        n.selectionEnd,
        document.activeElement === n,
      ]),
      ["草稿和光标都在", 3, 3, true],
    );
    assert.equal(restored.work, 835);
    await el("input").blur();
    await el("input").focus();
    const typing = await host({ view: 434 });
    assert(typing.kb && typing.top === 0 && typing.edit === 434 && typing.seam && !typing.corner);
    safe(typing);
    const resizedKeys = await host({ layout: 434, large: 434 });
    assert(
      resizedKeys.kb &&
        resizedKeys.top === 0 &&
        resizedKeys.edit === 434 &&
        resizedKeys.seam &&
        !resizedKeys.corner,
    );
    safe(resizedKeys);
    await el("input").blur();
    const after = await host();
    assert(!after.quick && after.top === 0 && after.work === 835);
    await tap("openInfo");
    assert(await el("fitEdge").isHidden());
    await tap("closeInfo");
    // The host starts responding to taps at the full height before the layout
    // and visual viewport numbers catch up.
    const early = await host({ hit: 951, wait: 350 });
    assert(
      early.checks.includes("已铺满") &&
        early.corner &&
        !early.quick &&
        early.work === 917 &&
        early.head === 0,
    );
    assert(early.stripVisible && early.controlsStart >= 82 && early.titleHit);
    assert(early.statusVisible <= 525 && early.rail >= 82);
    safe(early);
    const stale = await host({ layout: 951 });
    assert(stale.corner && stale.top === 0 && stale.work === 917);
    const complete = await host({ layout: 951, t: 82 });
    assert(
      complete.corner &&
        complete.head === 0 &&
        complete.statusVisible <= 525 &&
        complete.edit <= 917 &&
        !complete.quick,
    );
    safe(complete);
    assert(complete.stripVisible && complete.controlsStart >= 82 && complete.titleHit);
    await tap("sessionMeta");
    assert(await el("info").isVisible());
    await tap("closeInfo");
    await tap("openDrawer");
    assert(await el("drawer").isVisible());
    await tap("openDrawer");
    await el("input").focus();
    const initial = await host({ layout: 951, t: 82, view: 572 });
    assert(initial.kb && initial.edit === 572);
    const turned = await host({ w: 951, layout: 669, large: 669, r: 84, view: 374 });
    assert(turned.kb && turned.edit === 374);
    const intermediate = await host({ layout: 951, t: 82, view: 883 });
    assert.equal(intermediate.work, 917);
    const ret = await host({ layout: 951, t: 82, view: 254.55 });
    assert(ret.kb && ret.edit === 572 && ret.head === 0 && ret.rail >= 82);
    safe(ret);
    await tap("escapeKey");
    assert.equal(await el("input").inputValue(), "草稿和光标都在");
    await host({ layout: 951, t: 82 });
    const foot = await host({ layout: 917, t: 82, wait: 530 });
    assert(foot.work === 917 && foot.corner && !foot.quick);
    safe(foot);
    const both = await host({ layout: 835, t: 82, wait: 530 });
    assert(both.work === 835 && both.head === 0 && !both.quick);
    safe(both);
    await p.evaluate(() =>
      Object.defineProperty(navigator, "standalone", { configurable: true, value: false }),
    );
    const safari = await host({ wait: 420 });
    assert.equal(safari.surface, 869);
    assert(!safari.quick && !safari.trial && !safari.corner);
    assert.deepEqual(errors, []);
    records.push({
      name,
      cold,
      clipped,
      selected,
      dual,
      find,
      wide,
      back,
      keys,
      nudged,
      afterScroll,
      typing,
      resizedKeys,
      early,
      stale,
      complete,
      initial,
      turned,
      intermediate,
      ret,
      foot,
      both,
      safari,
    });
    console.log(
      name,
      "PASS portrait 669 × 869, 434px keyboard, no cropped title or negative top, seamless header in light and dark, complete hit plane, both edges, rotation, draft and regular browser",
    );
  } finally {
    await browser.close();
  }
}
mkdirSync(resolve(base, "docs/glass/checks"), { recursive: true });
writeFileSync(resolve(base, "docs/glass/checks/portrait.json"), JSON.stringify(records, null, 2) + "\n");
