// The replacement for room mirroring must always leave exactly one editor.
import assert from "node:assert/strict";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webkit, chromium } from "playwright";
const site =
  pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../OMP-Pocket.html")).href + "#terminal";
const sizes = [
  [320, 568, 0, 20],
  [375, 667, 0, 20],
  [393, 852, 0, 59],
  [430, 930, 0, 59],
  [466, 678, 84, 0],
  [669, 951, 0, 82],
  [951, 669, 84, 0],
  [840, 392, 47, 0],
  [460, 550, 0, 20],
  [768, 1024, 0, 24],
  [834, 1194, 0, 24],
  [1194, 834, 0, 24],
  [1366, 1024, 0, 0],
];
for (const engine of [webkit, chromium]) {
  const b = await engine.launch(),
    name = engine.name(),
    errors = [];
  const p = await b.newPage({
    locale: "zh-CN",
    viewport: { width: 951, height: 669 },
    screen: { width: 951, height: 669 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  p.setDefaultTimeout(5300);
  p.on("request", (q) => {
    if (!/^(file|blob|data):/.test(q.url())) errors.push("nonlocal request");
  });
  p.on("pageerror", (e) => errors.push(e.message));
  const $ = (id) => p.locator("#" + id),
    tap = (id) => $(id).tap();
  const draft = "保持草稿和输入光标";
  const shot = async (key) => {
    if (process.env.POCKET_QA_OUT)
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, name + "-preview-" + key + ".png"),
        scale: "css",
      });
  };
  async function resize(w, h, r, t, keys = false) {
    if (!keys) await p.setViewportSize({ width: w, height: h });
    await p.evaluate(
      ([h, r, t, keys]) => {
        for (const [k, v] of Object.entries({ T: t, L: r === 47 ? 47 : 0, R: r, B: 34 }))
          document.documentElement.style.setProperty("--in" + k, v + "px");
        if (keys) Object.defineProperty(visualViewport, "height", { value: h, configurable: true });
        else delete visualViewport.height;
        window.dispatchEvent(new Event("resize"));
        visualViewport.dispatchEvent(new Event("resize"));
      },
      [h, r, t, keys],
    );
    await p.waitForTimeout(310);
  }
  async function fits(id, h) {
    const checks = await p.evaluate((h) => {
      const n = (s) => document.getElementById(s),
        rect = (s) => n(s).getBoundingClientRect(),
        issues = [];
      const pane = rect("reference"),
        main = rect("workspace"),
        edit = rect("input");
      if (
        pane.width &&
        pane.bottom > main.y + 1 &&
        pane.right > main.left + 1 &&
        pane.left < main.right - 1 &&
        pane.top < main.bottom - 1
      )
        issues.push("overlap");
      if (n("workspace").inert || !edit.width || edit.y < -1 || edit.bottom > h + 1) issues.push("editor");
      for (const s of ["refClose", "refFull", "refBack", "refRefresh", "send", "input", "escapeKey"]) {
        const el = n(s),
          r = rect(s);
        if (!r.width || el.disabled) continue;
        if (!el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
          issues.push("hit " + s);
        if (r.top < -1 || r.right > innerWidth + 1 || r.bottom > h + 1 || r.left < -1)
          issues.push("bounds " + s);
      }
      return {
        issues,
        shell: n("shell").className,
        edit: [edit.left, edit.bottom],
        preview: [pane.width, pane.height],
      };
    }, h);
    assert.deepEqual(checks.issues, [], id + " " + JSON.stringify(checks));
    assert.equal(await $("input").inputValue(), draft);
    assert.equal(await p.locator("#reference textarea,#refSwap,#refSelect,.watch").count(), 0);
  }
  try {
    await p.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await p.goto(site);
    await $("shell").waitFor();
    await resize(951, 669, 84, 0);
    await $("input").fill(draft);
    await $("input").blur();
    await tap("refToggle");
    await p.locator(".preview-entry").filter({ hasText: "样本检查.csv" }).tap();
    await p.locator(".sheet-grid").waitFor();
    for (const [w, h, r, t] of sizes) {
      await resize(w, h, r, t);
      for (const color of ["light", "dark"]) {
        await p.emulateMedia({ colorScheme: color });
        await p.waitForTimeout(160);
        await fits(name + " " + w + " " + color, h);
        if ([466, 951, 834].includes(w)) await shot(w + "-" + color);
      }
      await tap("refFull");
      await p.waitForTimeout(220);
      assert(await $("workspace").evaluate((n) => n.inert));
      await tap("refFull");
      await p.waitForTimeout(200);
      assert(!(await $("workspace").evaluate((n) => n.inert)));
      await $("input").focus();
      await $("input").evaluate((n) => n.setSelectionRange(3, 3));
      const small = Math.round(h * (w === 951 ? 0.47 : h < 460 ? 0.65 : 0.54));
      await resize(w, small, r, t, true);
      await fits(name + " " + w + " typing", small);
      assert.deepEqual(await $("input").evaluate((n) => [n.selectionStart, n.selectionEnd]), [3, 3]);
      await $("input").blur();
      await resize(w, h, r, t);
      await fits(name + " " + w + " restored", h);
      assert(await p.locator(".sheet-grid").isVisible());
    }
    await resize(1194, 834, 0, 24);
    let before = await $("reference").boundingBox();
    await $("refDrag").focus();
    await $("refDrag").press("ArrowLeft");
    await p.waitForTimeout(150);
    assert((await $("reference").boundingBox()).width > before.width + 5);
    await $("refDrag").press("Home");
    await tap("mirrorPanes");
    await p.waitForTimeout(180);
    assert((await $("reference").boundingBox()).x < (await $("workspace").boundingBox()).x);
    assert.equal(await $("input").inputValue(), draft);
    assert(await $("drawer").isVisible(), "three panes on wide iPad");
    assert.equal(await p.evaluate(() => localStorage.getItem("pocket-preview-left")), "1");
    await resize(951, 669, 84, 0);
    await fits(name + " reversed Duo", 669);
    assert((await $("reference").boundingBox()).x < (await $("workspace").boundingBox()).x);
    await tap("mirrorPanes");
    assert.equal(await p.evaluate(() => localStorage.getItem("pocket-preview-left")), "0");
    await tap("refClose");
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS",
      sizes.length,
      "preview sizes, dark/light, IME caret, both orientations, full-screen restore and separator keyboard",
    );
  } catch (e) {
    await shot("error");
    console.log(name, errors);
    throw e;
  } finally {
    await b.close();
  }
}
