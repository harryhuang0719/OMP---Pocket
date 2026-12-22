// Synthetic, offline, permission-aware rehearsals for the star panel.
import { webkit, chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
const demo =
  pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../OMP-Pocket.html")).href + "#terminal";
const frames = [
  [951, 669, 84, 0, 34],
  [393, 852, 0, 59, 34],
  [466, 678, 84, 0, 34],
  [669, 951, 0, 82, 34],
  [320, 568, 0, 20, 0],
  [375, 667, 0, 20, 0],
  [430, 932, 0, 59, 34],
  [844, 390, 47, 0, 21],
  [375, 480, 0, 12, 10],
  [610, 720, 0, 28, 20],
  [834, 1194, 0, 24, 20],
  [1194, 834, 0, 24, 20],
  [1440, 900, 0, 0, 0],
];
for (const engine of [webkit, chromium]) {
  const b = await engine.launch();
  const errors = [];
  try {
    for (const [width, height, right, top, bottom] of frames) {
      const p = await b.newPage({
        viewport: { width, height },
        screen: { width, height },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        locale: "zh-CN",
        colorScheme: "dark",
      });
      const id = (key) => p.locator("#" + key),
        tap = (key) => id(key).tap(),
        input = id("input"),
        list = id("quickList"),
        filter = id("quickFilter");
      const button = (key) => list.getByRole("button", { name: key, exact: true });
      const shot = async (name) => {
        if (!process.env.POCKET_QA_OUT) return;
        await p.screenshot({
          path: resolve(process.env.POCKET_QA_OUT, engine.name() + "-quick-" + width + "-" + name + ".png"),
          scale: "css",
          animations: "disabled",
        });
      };
      const resize = async (h) => {
        await p.evaluate((h) => {
          if (h === innerHeight) delete visualViewport.height;
          else Object.defineProperty(visualViewport, "height", { configurable: true, value: h });
          visualViewport.dispatchEvent(new Event("resize"));
          dispatchEvent(new Event("resize"));
        }, h);
        await p.waitForTimeout(270);
      };
      const open = async () => {
        if (await id("dockSkills").isVisible()) await tap("dockSkills");
        else {
          await tap("openInfo");
          await tap("quickInfo");
        }
        await list.locator(".quick-pick").first().waitFor();
        await p.waitForTimeout(225);
        assert.notEqual(await p.evaluate(() => document.activeElement.id), "quickFilter");
      };
      async function fits(maxH) {
        const bounds = await p.evaluate(
          ([h, r]) => {
            const issues = [],
              box = (s) => document.querySelector(s).getBoundingClientRect();
            const sheet = box("#quickSkills"),
              container = box("#quickList");
            const filters = document.querySelector("#quickFilter");
            const top = parseFloat(getComputedStyle(document.body).getPropertyValue("--sheet-top")) || 0;
            if (
              sheet.top < top - 1 ||
              sheet.left < 0 ||
              sheet.right > innerWidth - r + 1 ||
              sheet.bottom > h + 1
            )
              issues.push("bounds " + JSON.stringify(sheet));
            if (
              container.height < 43 ||
              document.querySelector("#quickList").scrollWidth > container.width + 1
            )
              issues.push("list " + JSON.stringify(container));
            if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("horizontal page");
            for (const elem of document.querySelectorAll(
              "#quickSkills button,#quickFilter,#quickSkills [role=button]",
            )) {
              const rect = elem.getBoundingClientRect();
              if (!rect.width || elem.disabled) continue;
              if (rect.width < 43.5 || rect.height < 43.5)
                issues.push("small " + (elem.id || elem.className));
              if (
                elem.closest("#quickList") &&
                (rect.y < container.y - 1 || rect.bottom > container.bottom + 1)
              )
                continue;
              if (
                !elem.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
              )
                issues.push("covered " + (elem.id || elem.className));
            }
            if (filters.value && !document.querySelector(".quick-pick")) issues.push("no result");
            return issues;
          },
          [maxH, right],
        );
        assert.deepEqual(bounds, [], JSON.stringify([engine.name(), width, maxH, bounds]));
      }
      try {
        p.setDefaultTimeout(5400);
        p.on("pageerror", (e) => errors.push(e.message));
        p.on("request", (r) => {
          if (!/^(file|data):/.test(r.url())) errors.push("external request");
        });
        await p.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
        await p.goto(demo);
        await id("shell").waitFor();
        await p.evaluate(
          ([t, r, bt]) => {
            for (const [k, v] of Object.entries({ T: t, R: r, B: bt, L: r === 47 ? 47 : 0 }))
              document.documentElement.style.setProperty("--in" + k, v + "px");
            dispatchEvent(new Event("resize"));
          },
          [top, right, bottom],
        );
        await p.waitForTimeout(340);
        if ([951, 466, 669, 834, 1194].includes(width))
          assert(await id("dockSkills").isVisible(), "missing star " + width);
        await input.fill("查看最近的工作\n保留现有文件");
        await input.blur();
        await open();
        await shot("empty");
        await fits(height);
        assert.equal(await list.locator(".quick-pick").count(), 12);
        await button("收藏 code-review").tap();
        await button("取消收藏 code-review").waitFor();
        await button("收藏 project-notes").tap();
        await button("取消收藏 project-notes").waitFor();
        assert.equal(await list.evaluate((n) => n.scrollTop), 0);
        await shot("saved");
        await tap("quickSort");
        await button("上移 code-review").tap();
        assert.deepEqual(
          await list.locator(".quick-row").evaluateAll((nodes) => nodes.map((n) => n.dataset.name)),
          ["code-review", "project-notes"],
        );
        await fits(height);
        await tap("quickSort");
        await filter.fill("团队");
        assert.equal(await list.locator(".quick-pick").count(), 3);
        await filter.fill("missing-skill");
        assert.equal(await list.locator(".quick-pick").count(), 0);
        await filter.fill("界面");
        const h = height <= 390 ? 211 : Math.round(height * 0.55);
        await resize(h);
        await shot("keyboard");
        await fits(h);
        await button("填入技能 impeccable").tap();
        assert.equal(await input.inputValue(), "/skill impeccable 查看最近的工作\n保留现有文件");
        await input.blur();
        await resize(height);
        await p.emulateMedia({ colorScheme: "light" });
        await open();
        assert.equal(await list.locator("section").nth(1).getAttribute("aria-label"), "最近使用");
        await shot("recent");
        await fits(height);
        await button("填入技能 code-review").tap();
        assert.equal(await input.inputValue(), "/skill code-review 查看最近的工作\n保留现有文件");
        assert.equal(await p.locator("#entries .line.phone").count(), 1);
        if (width === 951 || width === 393) {
          await open();
          const initial = (await filter.boundingBox()).y;
          await filter.fill("团队");
          await filter.evaluate((el) => {
            el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
            el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "团队" }));
            el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
          });
          assert(await id("quickSkills").isVisible(), "IME commit must not choose a skill");
          assert(Math.abs((await filter.boundingBox()).y - initial) < 2, "search field moved");
          await filter.press("ArrowDown");
          await p.keyboard.press("ArrowDown");
          assert.equal(
            await p.evaluate(() => document.activeElement.closest(".quick-row")?.dataset.name),
            "team-mail",
          );
          await p.keyboard.press("Enter");
          assert.equal(await input.inputValue(), "/skill team-mail 查看最近的工作\n保留现有文件");
          await input.fill("/rename 未提交");
          await input.blur();
          await open();
          await button("填入技能 project-notes").tap();
          assert.equal(await input.inputValue(), "/rename 未提交");
          assert((await id("quickNotice").innerText()).includes("原命令"));
          await filter.fill("code-review");
          await filter.press("Escape");
          assert.equal(await filter.inputValue(), "");
          await filter.press("Escape");
          await id("quickSkills").waitFor({ state: "hidden" });
          await open();
          await tap("quickShortcuts");
          await id("shortcuts").waitFor();
          await tap("shortClose");
          await open();
          await tap("quickAll");
          await p.locator(".directory").waitFor();
          await open();
          await button("取消收藏 code-review").tap();
          await button("收藏 code-review").waitFor();
          await tap("quickClose");
          await p
            .locator(".directory")
            .getByRole("button", { name: "收藏 code-review", exact: true })
            .waitFor();
          assert.equal(await input.inputValue(), "/rename 未提交");
        }
      } catch (e) {
        await shot("failed");
        console.log("FAIL", engine.name(), width, height);
        throw e;
      } finally {
        await p.close();
      }
    }
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "PASS",
      frames.length,
      "quick skill viewports, dark/light, sorting, search, drafts and keyboard",
    );
  } finally {
    await b.close();
  }
}
