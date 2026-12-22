// Rehearse offline, without credentials or the real Mac catalog. Includes the
// Duo outer screen, both inner orientations, narrow iPhone and iPad layouts.
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const demo = pathToFileURL(resolve(root, "OMP-Pocket.html")).href + "#terminal";
const frames = [
  [320, 568, 0, 20, 0],
  [375, 667, 0, 20, 0],
  [393, 852, 0, 59, 34],
  [430, 932, 0, 59, 34],
  [466, 678, 84, 0, 34],
  [669, 951, 0, 82, 34],
  [951, 669, 84, 0, 34],
  [844, 390, 47, 0, 21],
  [375, 480, 0, 12, 10],
  [610, 720, 0, 28, 20],
  [834, 1194, 0, 24, 20],
  [1194, 834, 0, 24, 20],
  [1440, 900, 0, 0, 0],
];
for (const engine of [webkit, chromium]) {
  const name = engine.name(),
    b = await engine.launch();
  try {
    const errors = [];
    for (const [width, height, right, top, bottom] of frames) {
      const p = await b.newPage({
        viewport: { width, height },
        screen: { width, height },
        hasTouch: true,
        isMobile: true,
        locale: "zh-CN",
        deviceScaleFactor: 2,
      });
      const id = (s) => p.locator("#" + s),
        tap = (s) => id(s).tap(),
        input = id("input");
      const command = async (s) => {
        await input.fill(s);
        await tap("send");
      };
      const shot = async (tag) => {
        if (process.env.POCKET_QA_OUT)
          await p.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, name + "-skills-" + width + "-" + tag + ".png"),
            scale: "css",
          });
      };
      p.setDefaultTimeout(7000);
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (!r.url().startsWith("file:") && !r.url().startsWith("data:")) errors.push("unexpected network");
      });
      try {
        await p.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
        await p.goto(demo);
        await id("shell").waitFor();
        await p.evaluate(
          ([t, r, b]) => {
            for (const [n, v] of Object.entries({ T: t, R: r, B: b, L: r === 47 ? 47 : 0 }))
              document.documentElement.style.setProperty("--in" + n, v + "px");
            dispatchEvent(new Event("resize"));
          },
          [top, right, bottom],
        );
        await p.waitForTimeout(260);
        assert.deepEqual(await p.locator("#entries .output-grid th").allTextContents(), ["样本", "异常"]);
        assert.equal(await p.locator("#entries .output-grid td").count(), 4);
        const item = p.locator(".directory-item").first();
        for (const theme of ["light", "dark"]) {
          await p.emulateMedia({ colorScheme: theme });
          await command("/skills");
          await item.waitFor();
          await p.waitForTimeout(135);
          const inspect = await p.evaluate(() => {
            const rect = (s) => document.querySelector(s).getBoundingClientRect();
            const f = rect("#feed"),
              first = rect(".directory-head"),
              last = rect(".directory-foot");
            const issues = [];
            if (first.y < f.top - 1 || last.bottom > f.bottom + 1) issues.push("clipped directory");
            for (const s of [
              "#feed",
              ".directory",
              ".directory-head",
              ".directory-list",
              ".directory-foot",
              "#drawer",
            ]) {
              const n = document.querySelector(s);
              if (n.scrollWidth > n.clientWidth + 2) issues.push("overflow " + s);
            }
            for (const btn of document.querySelectorAll(".directory button:not(:disabled)")) {
              const r = btn.getBoundingClientRect();
              if (!r.width || !r.height) continue;
              if (r.height < 39 || r.width < 33) issues.push("small hit target " + btn.className);
              const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
              if (!btn.contains(target)) issues.push("covered " + btn.className);
            }
            if (rect("#source").height > 25) issues.push("wrapped connection");
            return { issues, top: first.top, bottom: last.bottom, height: f.height };
          });
          if ([951, 466, 393].includes(width)) await shot(theme);
          assert.deepEqual(
            inspect.issues,
            [],
            name + " " + width + " " + theme + " " + JSON.stringify(inspect),
          );
          await p.locator(".directory-tab").nth(1).tap();
          assert.equal(await p.locator(".directory-list").getAttribute("data-category"), "servers");
          assert.match(await p.locator(".directory-list").innerText(), /3 个工具/);
          await p.locator(".directory-tab").last().tap();
          assert.equal(await p.locator(".directory-list").getAttribute("data-category"), "commands");
          await p.getByRole("button", { name: "收起工具列表" }).tap();
          assert.equal(await p.locator(".directory").count(), 0);
        }
        await input.fill("/skill ");
        await p.locator(".skill-options .option").first().waitFor();
        assert.equal(await p.locator(".skill-options .option b").first().innerText(), "code-review");
        await input.press("ArrowDown");
        await input.press("Enter");
        assert.equal(await input.inputValue(), "/skill code-review-tests ");
        await input.fill("/skill:impe");
        await p.locator("#choices").getByText("impeccable", { exact: true }).waitFor();
        await tap("tabKey");
        assert.equal(await input.inputValue(), "/skill impeccable ");
        await input.fill("/skill ");
        await p.locator(".skill-options .option").first().waitFor();
        await input.press("Escape");
        assert(await id("menu").isHidden());
        assert.equal(await input.inputValue(), "/skill ");
        await input.fill("/");
        await id("menuSkills").waitFor();
        await tap("menuSkills");
        await item.waitFor();
        await p.locator(".directory-head [aria-label='搜索技能和工具']").tap();
        const field = p.locator(".skill-filter");
        await field.fill("Pull request");
        await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
        assert(await field.isVisible());
        await field.press("Enter");
        assert.equal(await input.inputValue(), "/skill code-review ");
        await input.fill("任务草稿");
        await tap("openInfo");
        await tap("skillsInfo");
        await item.waitFor();
        // The picker now promotes the last choice. Locate the intended
        // replacement by name even on a one-row keyboard layout.
        assert.equal(await item.getAttribute("aria-label"), "填入技能 code-review");
        await p.locator(".directory-head [aria-label='搜索技能和工具']").tap();
        await field.fill("project-notes");
        await p.getByRole("button", { name: "填入技能 project-notes", exact: true }).tap();
        assert.equal(await input.inputValue(), "/skill project-notes 任务草稿");
        assert.equal(await p.locator("#entries .phone").count(), 1);
        await command("/font 18");
        await command("/skills");
        await item.waitFor();
        await p.waitForTimeout(200);
        const visible = await p.evaluate(() => {
          const feed = document.getElementById("feed").getBoundingClientRect();
          const area = document.querySelector(".directory").getBoundingClientRect();
          return [
            Math.round(area.top - feed.top),
            Math.round(feed.bottom - area.bottom),
            document.getElementById("toast").hidden,
          ];
        });
        assert(
          visible[0] >= -1 && visible[1] >= -1 && visible[2],
          name + " " + width + " large type " + JSON.stringify(visible),
        );
        await tap("escapeKey");
        assert.equal(await p.locator(".directory").count(), 0);
        await command("/font 12");
        await command("/skills");
        await item.waitFor();
        await p.locator(".directory-head [aria-label='搜索技能和工具']").tap();
        await field.fill("project-notes");
        const shown = height < 450 ? Math.round(height * 0.55) : Math.max(255, Math.round(height * 0.51));
        await p.evaluate((h) => {
          Object.defineProperty(visualViewport, "height", { value: h, configurable: true });
          visualViewport.dispatchEvent(new Event("resize"));
        }, shown);
        await p.waitForTimeout(250);
        const point = await field.boundingBox(),
          res = await item.boundingBox();
        if (!res || res.y + res.height > shown + 1)
          console.log(
            "KEY-BOUNDS",
            width,
            height,
            shown,
            await p.evaluate(() => {
              const v = document.getElementById("feed");
              return [
                v.scrollTop,
                v.scrollHeight,
                v.clientHeight,
                v.getBoundingClientRect().y,
                document.body.className,
                document.querySelector(".directory").className,
              ].join(" ");
            }),
          );
        assert(
          point && point.y >= -1 && point.y + point.height <= shown + 1,
          name + " search field " + width + " " + JSON.stringify(point),
        );
        assert(
          res && res.y >= point.y + point.height - 1 && res.y + res.height <= shown + 1,
          name + " result " + width + " " + JSON.stringify(res),
        );
        if (width === 466 || width === 951) await shot("keys");
        await item.tap();
        await p.waitForTimeout(250);
        assert.equal(await input.inputValue(), "/skill project-notes ");
        assert(await input.evaluate((n) => n === document.activeElement), name + " lost keyboard " + width);
        await p.evaluate(() => {
          delete visualViewport.height;
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await input.blur();
        await p.waitForTimeout(180);
        await command("/search 日期");
        await p.locator("#recents .record").filter({ hasText: "数据导入复核" }).first().waitFor();
        await tap("recentClose");
        assert.deepEqual(errors, []);
      } catch (e) {
        await shot("error");
        console.log(name, width, "failed", errors);
        throw e;
      } finally {
        await p.close();
      }
    }
    console.log(
      name,
      "PASS",
      frames.length,
      "sizes, both colors, interactive controls, structured tables, IME, completion, keyboard-only selection and preserved drafts",
    );
  } finally {
    await b.close();
  }
}
