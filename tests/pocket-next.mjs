// Synthetic fixture only. No authenticated URLs, credentials or external assets.
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(base, "docs/glass");
mkdirSync(resolve(root, "checks"), { recursive: true });
const url = pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal";
const records = [];
for (const [engine, impl] of Object.entries({ webkit, chromium })) {
  const browser = await impl.launch();
  const issues = [];
  try {
    const p = await browser.newPage({
      viewport: { width: 951, height: 669 },
      screen: { width: 951, height: 669 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
      locale: "zh-CN",
      colorScheme: "dark",
    });
    p.setDefaultTimeout(4100);
    p.on("request", (q) => {
      if (!/^(file|data):/.test(q.url())) issues.push("network");
    });
    p.on("pageerror", (e) => issues.push(e.message));
    await p.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
    );
    const at = (s) => p.locator(s),
      id = (s) => at("#" + s),
      tap = async (s) => id(s).tap();
    const wait = (ms = 215) => p.waitForTimeout(ms);
    const shot = async (name) => {
      if (engine === "webkit" && process.env.POCKET_SHOTS) {
        await wait(245);
        await p.screenshot({ path: resolve(root, name + ".png"), scale: "css", animations: "disabled" });
      }
    };
    const resize = async (w, h, pads) => {
      await p.setViewportSize({ width: w, height: h });
      await p.evaluate((insets) => {
        for (const [i, key] of [..."TRBL"].entries())
          document.documentElement.style.setProperty("--in" + key, insets[i] + "px");
        window.dispatchEvent(new Event("orientationchange"));
        window.dispatchEvent(new Event("resize"));
      }, pads);
      await wait(390);
    };
    const wide = () => resize(951, 669, [0, 84, 34, 0]);
    const tall = () => resize(669, 951, [82, 0, 34, 0]);
    const box = async (selector) => at(selector).evaluate((n) => [n.clientWidth, n.clientHeight]);
    // Keep the existing pane budget and account explicitly for hardware
    // clearance: 10px below the toolbar in landscape, 45px of tappable
    // title controls below the read-only 82px system region in portrait.
    const checkPane = async (width, budget, clearance) => {
      const [w, h] = await box("#feed");
      assert.deepEqual([w, h + clearance], [width, budget]);
      const details = await p.evaluate(() => {
        const r = (id) => document.getElementById(id).getBoundingClientRect();
        return {
          keys: r("keys").bottom,
          top: r("sessionMeta").top,
          title: r("sessionMeta").height,
          info: r("deviceStrip").height,
          finish: r("feed").bottom,
          start: r("feed").top,
          editor: r("composer").top,
          dock: parseFloat(getComputedStyle(document.querySelector("#workspace footer")).paddingBottom),
        };
      });
      assert(details.finish <= details.editor);
      if (clearance === 10) {
        assert(details.keys <= innerHeightForWide - clearance);
        assert.equal(details.dock, clearance);
      } else {
        assert.equal(details.info, 82);
        assert(details.top >= 82 && details.title >= 44);
        assert.equal(details.start, 82 + clearance);
      }
    };
    const innerHeightForWide = 669;
    const color = async (mode) => {
      await p.emulateMedia({ colorScheme: mode });
      await wait();
    };
    const select = async (label) => at("#recents .record").filter({ hasText: label }).first().tap();
    const input = id("input");
    const view = async (tag) => {
      const result = await p.evaluate(() => {
        const dialog = document.querySelector("dialog[open]");
        const controls = dialog
          ? [...dialog.querySelectorAll("button,input")]
          : [
              ...document.querySelectorAll(
                "#sessionHeader button,#toolsNav button,#composer button,#keys button",
              ),
            ];
        const issues = [];
        const parent = dialog || document.documentElement;
        if (parent.scrollWidth > parent.clientWidth + 1) issues.push("horizontal-overflow");
        for (const btn of controls) {
          const r = btn.getBoundingClientRect();
          if (!r.width || !r.height || btn.disabled) continue;
          if (r.width < 43.5 || r.height < 43.5) issues.push("small:" + (btn.id || btn.className));
          if (dialog && btn.closest("#recents,#configuration,#fileList")) continue;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!hit || !btn.contains(hit)) issues.push("miss:" + (btn.id || btn.className));
        }
        const bounds = dialog?.getBoundingClientRect();
        if (
          bounds &&
          (bounds.top < -0.1 ||
            bounds.bottom > innerHeight + 0.5 ||
            bounds.left < -0.1 ||
            bounds.right > innerWidth + 0.5)
        )
          issues.push("clipped-dialog");
        return {
          issues,
          dimension: [innerWidth, innerHeight],
          sheet: dialog?.id || "",
          material: document.body.dataset.material,
          content: [
            document.querySelector("#feed").clientWidth,
            document.querySelector("#feed").clientHeight,
          ],
        };
      });
      assert.deepEqual(result.issues, [], engine + " " + tag + " " + JSON.stringify(result));
      records.push({ engine, tag, ...result });
    };
    try {
      await p.goto(url);
      await wide();
      await checkPane(867, 570, 10);
      await view("default");
      await tap("recentOpen");
      await wait();
      await view("recent");
      await select("移动端适配");
      await wait();
      await shot("wide-code");
      await tap("dockCommand");
      await wait();
      assert(await id("menu").isVisible());
      assert(
        Math.abs(
          (await id("feed").evaluate((n) => parseFloat(n.style.getPropertyValue("--cover-feed")))) -
            (await box("#menu"))[1],
        ) < 2,
      );
      await shot("commands-dark");
      await tap("closeMenu");
      assert.equal(await at(".runFold").count(), 1);
      assert.equal(await at(".runFold").getAttribute("aria-expanded"), "false");
      assert.equal(await at("#entries .tool:visible").count(), 1);
      await at(".runFold").tap();
      assert.equal(await at("#entries .tool:visible").count(), 5);
      await at(".runFold").tap();
      await tap("findBtn");
      await id("query").fill("grep");
      assert.equal(await id("hits").innerText(), "1/1");
      assert.equal(await at(".runFold").getAttribute("aria-expanded"), "true");
      await tap("closeFind");
      await at(".runFold").tap();
      const long = "检查工作区中的变更，保留全部测试用例。".repeat(4);
      await input.fill(long);
      const expandedWidth = (await box("#composer"))[0];
      await wait();
      assert.equal(await input.inputValue(), long);
      assert.equal((await box("#composer"))[0], expandedWidth);
      assert(expandedWidth > 760, "roomy prompt for an idle long draft");
      await input.fill("");
      assert((await box("#composer"))[0] < 500);
      const draft = "把两处适配合并，先看测试。";
      await input.fill(draft);
      await input.evaluate((n) => n.setSelectionRange(1, 5));
      await tap("recentOpen");
      await id("lookup").fill("不存在的会话");
      assert(await at("#recents .no").isVisible());
      await id("lookup").fill("web");
      assert.equal(await at("#recents .record").count(), 1);
      await id("lookup").press("Enter");
      await wait();
      assert.equal(await id("mode").innerText(), "MAC");
      assert.equal(await input.inputValue(), "");
      await tap("dockSkills");
      await id("quickList").locator(".quick-pick").first().waitFor();
      await tap("quickClose");
      await tap("refToggle");
      await id("fileTabs").waitFor();
      assert(!(await id("workFiles").isVisible()));
      await tap("refClose");
      await tap("recentOpen");
      await wait();
      assert.equal(await at("#recents .record").filter({ hasText: "草稿" }).count(), 1);
      assert.equal(await at("#recents .record").filter({ hasText: "前端打包" }).count(), 1);
      await shot("recent-dark");
      await select("编译日志");
      await wait();
      assert.equal(await id("mode").innerText(), "只读");
      await input.fill("不能发");
      assert(await id("send").isDisabled());
      await input.fill("");
      await tap("recentOpen");
      await select("移动端适配");
      await wait();
      assert.deepEqual(await input.evaluate((n) => [n.value, n.selectionStart, n.selectionEnd]), [
        draft,
        1,
        5,
      ]);
      await tap("refToggle");
      await id("fileTabs").waitFor();
      await wait();
      await view("code preview");
      await at('button[data-tab="all"]').tap();
      assert.equal(await at("#fileList .fileItem").count(), 2);
      await at('button[data-tab="diff"]').tap();
      assert.equal(await at("#fileList .fileItem").count(), 1);
      await at("#fileList .fileItem").first().tap();
      assert((await id("refOutput").innerText()).includes("toHaveValue"));
      await tap("refWrap");
      assert.equal(await id("refWrap").getAttribute("aria-pressed"), "true");
      assert.equal(await id("refStatus").textContent(), "+2 −1");
      assert(await id("refCopy").isVisible());
      assert(await id("input").isVisible());
      assert.equal(await at("dialog[open]").count(), 0);
      await shot("diff-dark");
      await tap("refBack");
      await tap("workFiles");
      await at("#fileList .fileItem").filter({ hasText: "src/" }).tap();
      assert.equal(await id("refTitle").innerText(), "src");
      await at("#fileList .fileItem").filter({ hasText: "viewport.ts" }).tap();
      assert((await id("refOutput").innerText()).includes("Math.min"));
      await tap("refBack");
      await tap("refBack");
      await at("#fileList .fileItem").filter({ hasText: "src/" }).tap();
      await at("#fileList .fileItem").filter({ hasText: "viewport.ts" }).tap();
      await tap("fileOrigin");
      await at(".line.located").waitFor();
      assert.equal(await input.inputValue(), draft);
      await input.fill("");
      await color("light");
      await tap("openInfo");
      await wait();
      await view("settings");
      await shot("glass-light");
      for (const m of ["soft", "solid", "clear", "soft"]) {
        await at('[data-material="' + m + '"]')
          .last()
          .tap();
        assert.equal(await at("body").getAttribute("data-material"), m);
        if (m === "solid") {
          assert.equal(await id("info").evaluate((n) => getComputedStyle(n).backdropFilter), "none");
          assert.equal(await id("shell").evaluate((n) => getComputedStyle(n).filter), "none");
        }
      }
      await tap("foldTools");
      await tap("focusLayout");
      await tap("closeInfo");
      await wait();
      assert.equal(await at("#entries .tool:visible").count(), 5);
      await checkPane(667, 523, 10);
      await p.reload();
      await wide();
      assert.equal(await at("body").getAttribute("data-material"), "soft");
      assert.equal(await at("#entries .tool:visible").count(), 5);
      await checkPane(667, 523, 10);
      await tap("openInfo");
      await tap("foldTools");
      await at('button[data-material="clear"]').tap();
      await tap("focusLayout");
      await tap("closeInfo");
      await wait();
      await checkPane(867, 570, 10);
      await tap("openDrawer");
      assert(await id("drawer").isVisible());
      await tall();
      assert(!(await id("drawer").isVisible()));
      await view("tall");
      await checkPane(605, 781, 45);
      await wide();
      assert(await id("drawer").isVisible());
      await tap("openDrawer");
      assert(!(await id("drawer").isVisible()));
      await p.keyboard.press("Control+k");
      await wait();
      assert(await id("recent").isVisible());
      assert(await id("lookup").evaluate((n) => n === document.activeElement));
      await p.keyboard.press("Escape");
      assert(!(await id("recent").isVisible()));
      await input.fill("/recent Toolkit");
      await tap("send");
      await wait();
      assert(await id("recent").isVisible());
      assert.equal(await at("#recents .record").count(), 1);
      await tap("recentClose");
      await input.fill("/diff");
      await tap("send");
      await wait();
      assert(await id("inspector").isVisible());
      assert.equal(await at("#fileList .fileItem").count(), 1);
      await tap("refFull");
      await at('#fileTabs [data-tab="files"]').tap();
      await at("#refOutput .preview-entry").first().waitFor();
      assert(await id("workspace").evaluate((n) => n.inert));
      await tap("refFull");
      await input.fill("/diff");
      await tap("send");
      await wait();
      assert(await input.evaluate((n) => n !== document.activeElement));
      await at("#fileList .fileItem").first().tap();
      await p.keyboard.press("Escape");
      await id("fileTabs").waitFor();
      assert(await id("reference").evaluate((n) => n.contains(document.activeElement)));
      await p.keyboard.press("Escape");
      await id("reference").waitFor({ state: "hidden" });
      for (const [w, h, pads] of [
        [382, 673, [52, 0, 30, 0]],
        [320, 568, [20, 0, 0, 0]],
        [669, 951, [82, 0, 34, 0]],
        [951, 669, [0, 84, 34, 0]],
      ]) {
        await resize(w, h, pads);
        await view("switch");
        await tap("openInfo");
        await wait();
        await view("settings-" + w);
        await tap("closeInfo");
        if (await id("recentOpen").isVisible()) await tap("recentOpen");
        else {
          await tap("openDrawer");
          await tap("recentSide");
        }
        await wait();
        await view("pick-" + w);
        await id("lookup").fill("数据");
        assert.equal(await at("#recents .record").count(), 1);
        await tap("recentClose");
      }
      await input.fill("等待完成提示");
      await tap("send");
      await tap("recentOpen");
      await select("数据导入复核");
      await p.waitForFunction(
        () => document.getElementById("activityStatus").textContent.includes("已结束"),
        null,
        { timeout: 7000 },
      );
      assert.equal(await id("name").innerText(), "数据导入复核");
      await tap("recentOpen");
      await id("lookup").fill("已结束");
      assert.equal(await at("#recents .record").count(), 1);
      await select("移动端适配");
      await wait();
      assert.equal(await id("activityStatus").textContent(), "");
      assert(!/已结束/.test(await p.title()));
      await tap("recentOpen");
      await id("lookup").fill("前端");
      const simulate = async (h) =>
        p.evaluate((height) => {
          Object.defineProperty(visualViewport, "height", { value: height, configurable: true });
          visualViewport.dispatchEvent(new Event("resize"));
        }, h);
      for (const height of [323, 241, 168]) {
        await simulate(height);
        await wait();
        const bounds = await id("recent").boundingBox();
        assert(
          bounds.y >= 0 && bounds.y + bounds.height <= height + 1,
          "search above keyboard " + JSON.stringify(bounds),
        );
        assert(await id("recentClose").isVisible());
        assert(await id("lookup").isVisible());
      }
      await tap("recentClose");
      await simulate(669);
      await wait();
      if (engine === "chromium") {
        await p.emulateMedia({ contrast: "more" });
        await wait();
        assert.equal(await at("body").getAttribute("data-material"), "solid");
        await p.emulateMedia({ contrast: "no-preference" });
        await wait();
        assert.equal(await at("body").getAttribute("data-material"), "clear");
      }
      assert.deepEqual(issues, []);
      console.log(
        engine,
        "PASS focus, recents, permissions, independent drafts, tool receipts, search, read-only code viewer, file navigation, slash commands, persistence, reflow and touch targets",
      );
    } catch (e) {
      await p.screenshot({ path: resolve(root, "checks/next-" + engine + "-failure.png") });
      console.log(engine, "last result", records.at(-1)?.tag, issues);
      throw e;
    }
  } finally {
    await browser.close();
  }
}
writeFileSync(resolve(root, "checks/pocket-next.json"), JSON.stringify(records, null, 2) + "\n");
