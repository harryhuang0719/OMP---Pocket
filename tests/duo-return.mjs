// Test the other panel's reported dimensions and a WebKit window that remains
// shorter than the full inner display after rotating out of portrait.
import { webkit, chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const records = [];
for (const [name, impl] of Object.entries({ webkit, chromium })) {
  const b = await impl.launch();
  try {
    const p = await b.newPage({
      viewport: { width: 669, height: 951 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      colorScheme: "light",
    });
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
      Object.defineProperty(screen, "width", { value: 466, configurable: true });
      Object.defineProperty(screen, "height", { value: 678, configurable: true });
    });
    await p.goto(pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal");
    await p.evaluate(() => {
      window.rechecks = 0;
      const meta = document.querySelector("meta[name=viewport]");
      new MutationObserver(() => {
        if (meta.content.includes("viewport-fit=contain")) window.rechecks++;
      }).observe(meta, { attributes: true, attributeFilter: ["content"] });
    });
    const state = () =>
      p.evaluate(() => {
        let shell = document.getElementById("shell"),
          form = document.getElementById("composer").getBoundingClientRect();
        return {
          h: shell.clientHeight,
          work: document.getElementById("workspace").getBoundingClientRect().height,
          transcript: document.getElementById("feed").clientHeight,
          controls: [...document.querySelectorAll("#toolsNav button,#composer button,#keys button")]
            .filter((b) => b.offsetWidth && !b.disabled)
            .every((b) => {
              const r = b.getBoundingClientRect();
              return (
                r.width >= 43.5 &&
                r.height >= 43.5 &&
                b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
              );
            }),
          head: document.getElementById("sessionHeader").getBoundingClientRect().top,
          top: shell.getBoundingClientRect().top,
          rail: shell.classList.contains("in-ribbon"),
          corner: shell.classList.contains("status-top"),
          editor: form.bottom,
          updates: window.rechecks,
          cover: document.querySelector("meta[name=viewport]").content.includes("viewport-fit=cover"),
          reported: [screen.width, screen.height],
          kb: document.body.classList.contains("type-mode"),
        };
      });
    const assertStationary = async (top = 0) => {
      await p.evaluate(() => window.scrollTo(0, 100));
      await p.waitForTimeout(60);
      const result = await p.evaluate(() => [
        window.scrollY,
        document.getElementById("shell").getBoundingClientRect().top,
      ]);
      assert.deepEqual(result, [0, top], "outer scroll must not move the application");
    };
    const at = async (w, h, top, right) => {
      await p.setViewportSize({ width: w, height: h });
      await p.evaluate(
        ([t, r]) => {
          for (const [edge, value] of Object.entries({ T: t, R: r, B: 34, L: 0 }))
            document.documentElement.style.setProperty("--in" + edge, value + "px");
          window.dispatchEvent(new Event("orientationchange"));
          window.dispatchEvent(new Event("resize"));
        },
        [top, right],
      );
      await p.waitForTimeout(465);
      return state();
    };
    let original = await at(669, 951, 82, 0);
    assert(original.corner);
    assert.equal(original.h, 951);
    await p.locator("#input").fill("保留草稿和光标");
    await p.locator("#input").evaluate((n) => n.setSelectionRange(2, 2));
    const shrunken = await at(951, 587, 0, 84);
    assert.deepEqual(shrunken.reported, [466, 678]);
    assert.equal(
      shrunken.h,
      669,
      "the visible shell must use the full large viewport until painting catches up",
    );
    assert.equal(shrunken.work, 587, "do not lose controls while OS clips hit testing");
    assert.equal(shrunken.head, 0);
    assert(shrunken.controls, "a hit target outside the reduced landscape viewport");
    assert(shrunken.transcript >= 488, "extra toolbar row pushing the editor down");
    assert.equal(shrunken.updates, 1);
    assert(shrunken.cover && shrunken.rail && shrunken.top === 0 && shrunken.editor <= 587);
    await assertStationary();
    await p.waitForTimeout(650);
    assert.equal((await state()).updates, 1);
    // The test driver, not the application, simulates the host returning its full height.
    const recovered = await at(951, 669, 0, 84);
    assert(recovered.h === 669 && recovered.rail);
    const normal = await at(669, 951, 82, 0);
    assert(normal.h === 951 && normal.corner);
    const back = await at(951, 669, 0, 84);
    assert.equal(back.updates, 1);
    const again = await at(669, 951, 82, 0);
    assert(again.corner);
    const keyboard = await at(951, 323, 0, 84);
    assert(keyboard.kb && keyboard.editor === 323 && keyboard.updates === 1);
    const repeated = await at(951, 587, 0, 84);
    assert.equal(repeated.updates, 2);
    const openAgain = await at(951, 323, 0, 84);
    assert(openAgain.kb && openAgain.editor === 323);
    const closeAgain = await at(951, 587, 0, 84);
    assert.equal(closeAgain.updates, 2, "typing must not re-run viewport-fit on every dismissal");
    await assertStationary();
    assert.deepEqual(
      await p
        .locator("#input")
        .evaluate((n) => [n.value, n.selectionStart, n.selectionEnd, document.activeElement === n]),
      ["保留草稿和光标", 2, 2, true],
    );
    // Test a direct launch into the shortened landscape, with no portrait memory.
    await p.reload();
    await p.evaluate(() => {
      window.rechecks = 0;
      document.getElementById("largeProbe").style.height = "669px";
      const root = document.documentElement;
      root.style.setProperty("--inT", "0px");
      root.style.setProperty("--inR", "84px");
      root.style.setProperty("--inB", "34px");
      const meta = document.querySelector("meta[name=viewport]");
      new MutationObserver(() => {
        if (meta.content.includes("viewport-fit=contain")) window.rechecks++;
      }).observe(meta, { attributes: true, attributeFilter: ["content"] });
      window.dispatchEvent(new Event("resize"));
    });
    await p.waitForTimeout(680);
    const direct = await state();
    assert.equal(direct.updates, 1, "detect shortened landscape without a prior portrait");
    assert(direct.cover && direct.top === 0 && direct.editor <= 587 && direct.rail);
    assert((await p.locator("#viewInfo").getAttribute("title")).includes("82px"));
    assert.equal(direct.h, 669);
    assert.equal(direct.work, 587);
    const tap = async (id) => p.locator("#" + id).tap({ timeout: 2800 });
    assert(direct.controls);
    await assertStationary();
    const scrolled = await p.evaluate(() => {
      const feed = document.getElementById("feed");
      const spacer = document.createElement("div");
      spacer.style.height = "1600px";
      document.getElementById("thread").appendChild(spacer);
      feed.scrollTop = 150;
      const moved = feed.scrollTop;
      spacer.remove();
      return moved;
    });
    assert.equal(scrolled, 150, "transcript should scroll independently");
    await assertStationary();
    if (process.env.POCKET_SHOTS && name === "webkit") {
      if (!(await p.locator("#drawer").isVisible())) await tap("openDrawer");
      await p.locator("#rooms .room").nth(1).tap();
      await p.waitForTimeout(300);
      await p.screenshot({
        path: resolve(base, "docs/glass/return-light.png"),
        animations: "disabled",
        scale: "css",
      });
    }
    await tap("openInfo");
    assert(await p.locator("#fitEdge").isVisible());
    await tap("fitEdge");
    assert(await p.locator("#fitPreview").isVisible());
    assert.equal((await state()).top, -82);
    await assertStationary(-82);
    await p.evaluate(() => document.getElementById("sessionMeta").click());
    assert.equal(await p.evaluate(() => localStorage.getItem("pocket-landscape-top-verified")), null);
    await p.evaluate(() => document.getElementById("info").close());
    await tap("cancelFit");
    assert.equal((await state()).top, 0);
    await p.clock.install();
    await tap("openInfo");
    await tap("fitEdge");
    await p.clock.fastForward(12500);
    assert.equal((await state()).top, 0, "unconfirmed alignment must not stay enabled");
    assert(!(await p.locator("#fitPreview").isVisible()));
    assert.equal(await p.evaluate(() => localStorage.getItem("pocket-landscape-top-verified")), null);
    await tap("openInfo");
    await tap("fitEdge");
    // Provide a reachable title only for this branch. This models an exposed
    // top strip without implying the test host can control real iOS chrome.
    const exposed = await p.addStyleTag({
      content: "body.fit-up #sessionHeader {position:relative; top:82px; z-index:4}",
    });
    await tap("sessionMeta");
    assert(await p.locator("#fitPreview").isHidden());
    assert.equal(await p.evaluate(() => localStorage.getItem("pocket-landscape-top-verified")), "yes");
    await exposed.evaluate((node) => node.remove());
    await tap("openInfo");
    assert.equal(await p.locator("#fitEdge").getAttribute("aria-checked"), "true");
    await tap("fitEdge");
    await assertStationary();
    assert.equal(await p.evaluate(() => localStorage.getItem("pocket-landscape-top-verified")), null);
    await tap("openInfo");
    await tap("fitEdge");
    await at(669, 951, 82, 0);
    assert.equal((await state()).top, 0);
    assert(await p.locator("#fitPreview").isHidden());
    // The layout and visible heights can lag the actual hit-test plane. Recreate
    // exactly that mismatch without changing innerHeight to imply recovery.
    await p.setViewportSize({ width: 951, height: 669 });
    await p.evaluate(() => {
      Object.defineProperty(window, "innerHeight", { value: 587, configurable: true });
      Object.defineProperty(visualViewport, "height", { value: 587, configurable: true });
      const root = document.documentElement;
      root.style.setProperty("--inT", "0px");
      root.style.setProperty("--inR", "84px");
      document.getElementById("safeProbe").style.height = "587px";
      document.getElementById("largeProbe").style.height = "669px";
      window.dispatchEvent(new Event("resize"));
    });
    await p.waitForTimeout(420);
    const hitPlane = await state();
    assert.equal(hitPlane.h, 669);
    assert.equal(hitPlane.work, 669);
    assert.equal(hitPlane.head, 0);
    assert(
      hitPlane.controls && hitPlane.transcript >= 523,
      "the enlarged viewport was not available to the terminal",
    );
    assert.equal(await p.evaluate(() => innerHeight), 587);
    assert(await p.locator("#fitEdge").isHidden());
    await tap("leftKey");
    await tap("rightKey");
    records.push({ name, direct, original, shrunken, recovered, back, keyboard, repeated, hitPlane });
    console.log(
      name,
      "PASS return sizing in a 951 × 587 host, no clipped controls, 12s rollback, full-size responsive host, stale metrics, draft and caret intact",
    );
  } finally {
    await b.close();
  }
}
mkdirSync(resolve(base, "docs/glass/checks"), { recursive: true });
writeFileSync(resolve(base, "docs/glass/checks/return.json"), JSON.stringify(records, null, 2) + "\n");
