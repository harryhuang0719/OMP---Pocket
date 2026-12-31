// Offline tour with interrupted answers, independent scopes and full-screen results.
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const demo = pathToFileURL(resolve("OMP-Pocket.html")).href;
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch();
  try {
    for (const [width, height, en] of [
      [393, 852, false],
      [951, 669, true],
      [320, 568, true],
      [756, 1158, false],
    ]) {
      const p = await browser.newPage({
        viewport: { width, height },
        isMobile: true,
        hasTouch: true,
        locale: en ? "en-US" : "zh-CN",
        colorScheme: en ? "dark" : "light",
        offline: true,
        reducedMotion: "reduce",
      });
      const errors = [];
      p.setDefaultTimeout(5600);
      p.on("request", (r) => {
        if (!/^(file|blob|data):/.test(r.url())) errors.push("network");
      });
      p.on("pageerror", (e) => {
        errors.push(e.message);
      });
      const $ = (s) => p.locator(s);
      const tap = (s) => $(s).tap();
      const shot = async (k) => {
        if (process.env.POCKET_QA_OUT) {
          await p.waitForTimeout(170);
          await p.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, engine.name() + "-" + width + "-" + k + ".png"),
          });
        }
      };
      const path = $(".work-path:visible");
      const advance = async (n) => {
        assert.equal(await path.count(), 1);
        assert.equal(await path.locator(".path-count").innerText(), String(n));
        await path.locator("[data-step]").tap();
      };
      const back = async () => path.locator("[data-return]").tap();
      const rows = $('#station .mc-row[data-state="question"]');
      const type = async (v) => {
        await $("#input").fill(v);
        await tap("#send");
      };
      const waitHome = async () => {
        await $("#station").waitFor();
        await $('#station button[data-mode="actions"][aria-pressed=true]').waitFor();
      };
      const q1 = rows.filter({ hasText: "A03" });
      const field = $("#questionText");
      let stage = "start";
      try {
        if (width === 393) {
          // Simulate crossing a millisecond boundary while the two sample questions load.
          await p.addInitScript(() => {
            const now = Date.now;
            let tick = 0;
            Date.now = () => now() + Math.min(++tick, 180);
          });
        }
        await p.goto(demo);
        await q1.waitFor();
        assert((await rows.first().innerText()).includes("A03"), "the demo must follow the guide's order");
        await tap('[data-mode="actions"]');
        await q1.tap();
        await field.fill("A03 only, keep this draft");
        stage = "keyboard while editing";
        if (width === 393 || width === 320) {
          for (const available of [275, 154, 144, 198, 232, 305]) {
            await p.evaluate((h) => {
              Object.defineProperty(visualViewport, "height", { configurable: true, value: h });
              visualViewport.dispatchEvent(new Event("resize"));
              dispatchEvent(new Event("resize"));
            }, available);
            // The viewport is applied in a frame. Wait for that layout and
            // its ResizeObserver pass before taking hit-test coordinates.
            await p.evaluate(
              () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
            );
            const ok = await p.evaluate(() => {
              const nodes = ["questionText", "questionSend", "questionClose"];
              const view = document.getElementById("questionScroll").getBoundingClientRect();
              return nodes.every((id) => {
                const node = document.getElementById(id),
                  r = node.getBoundingClientRect();
                return (
                  r.width >= 43 &&
                  r.height >= 43 &&
                  (id !== "questionText" || (r.top >= view.top - 1 && r.bottom <= view.bottom + 1)) &&
                  r.top >= -1 &&
                  r.bottom <= visualViewport.height + 1 &&
                  node.contains(document.elementFromPoint(r.x + r.width * 0.5, r.y + r.height * 0.5))
                );
              });
            });
            assert(ok, "unreachable answer, Later or submit at " + width + " × " + available);
            if (available === 144) await shot("short-editor");
          }
          await p.evaluate(() => {
            delete visualViewport.height;
            visualViewport.dispatchEvent(new Event("resize"));
            dispatchEvent(new Event("resize"));
          });
          await p.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
          );
          assert.equal(await field.inputValue(), "A03 only, keep this draft");
          console.log(
            engine.name(),
            width,
            "PASS focused draft, field and actions stay visible across six keyboard sizes",
          );
        }
        stage = "first answer";
        await shot("draft");
        await advance(4);
        await $("#questionChoices button").first().waitFor();
        assert(!(await $("#questionTitle").innerText()).includes("A03"));
        await $("#questionChoices button").first().tap();
        await p.waitForTimeout(585);
        await shot("second");
        stage = "second question";
        await advance(3);
        await $("#reference").waitFor();
        await p.waitForFunction(
          () =>
            !document.querySelector("#reference[hidden]") &&
            document.querySelector("#refStatus").innerText.length > 0,
        );
        await shot("result");
        if (!(await $("#shell.overlay").count())) await tap("#refFull");
        await $(".path-preview:visible").waitFor();
        await p.waitForTimeout(580);
        await advance(2);
        await $("#reference").waitFor();
        await p.waitForTimeout(580);
        stage = "a result that asks";
        // Its answer belongs in the session, so the round ends there and not in the result.
        await advance(1);
        await $("#reference").waitFor({ state: "hidden" });
        assert.equal(await $("#name").textContent(), en ? "Release notes" : "发布说明");
        assert.equal(await $("#hostState").textContent(), en ? "Reply needed" : "等你回复");
        await p.waitForTimeout(170);
        assert.equal(await path.locator("[data-step]:visible").count(), 0);
        stage = "return to Home";
        await back();
        await waitHome();
        await q1.tap();
        await field.waitFor();
        assert.equal(await field.inputValue(), "A03 only, keep this draft");
        await back();
        await waitHome();
        assert.equal(await rows.count(), 2);
        // Three of OMP and five of Codex.
        assert.equal(await $("#station .mc-row").count(), 8, "seen, but nobody answered it");
        assert.equal(
          await $("#station .mc-row.mc-asks .mc-when b").innerText(),
          en ? "Reply needed" : "等你回复",
        );
        await rows.filter({ hasNotText: "A03" }).first().tap();
        await $('#questionChoices [aria-pressed="true"]').waitFor();
        await back();
        await waitHome();
        console.log(
          engine.name(),
          width,
          "PASS pending round, two draft types, result overlay, no loop, return to filtered Home",
        );
        stage = "project";
        await tap('[data-mode="all"]');
        await $("#station .hub-entry:visible").first().tap();
        await tap('[data-hub-project="import"]');
        await tap(".hub-tab[data-lane=sessions]");
        await $('#projectHub [data-state="question"]').first().tap();
        await field.waitFor();
        assert.equal(await field.inputValue(), "A03 only, keep this draft");
        assert(!(await path.locator("[data-step]").isVisible()));
        await tap("#questionClose");
        await $(".path-session:visible").waitFor();
        await type("/back");
        await $(".hub-tab[data-lane=sessions][aria-pressed=true]").waitFor();
        await tap(".hub-tab[data-lane=results]");
        await $('#projectHub [data-state="finished"]').first().tap();
        await $("#reference").waitFor();
        await back();
        await $(".hub-tab[data-lane=results][aria-pressed=true]").waitFor();
        stage = "session filter";
        await tap("#station button[data-tab=sessions]");
        const search = $("#station .mc-search");
        const needle = en ? "import" : "导入";
        await search.fill(needle);
        await $("#station .mc-row[data-state=ready]").first().tap();
        await back();
        await search.waitFor();
        assert.equal(await search.inputValue(), needle);
        await $("#station .mc-row[data-state=ready]").first().tap();
        await path.locator(".path-end").tap();
        assert.equal(await path.count(), 0);
        stage = "task center";
        await type("/tasks");
        const tasks = $("#jobList");
        await tasks.locator(".inboxLine[data-room]").filter({ hasText: "A03" }).first().tap();
        await field.waitFor();
        assert.equal(await field.inputValue(), "A03 only, keep this draft");
        await advance(2);
        await $("#questionChoices button").first().waitFor();
        await back();
        await $("#center").waitFor();
        assert.equal(await $("#openJobs").getAttribute("aria-pressed"), "true");
        await tap("#projectJobs");
        await tasks.locator(".inboxLine[data-room]").filter({ hasText: "A03" }).first().tap();
        await field.waitFor();
        assert(!(await path.locator("[data-step]").isVisible()));
        await back();
        await $("#center").waitFor();
        assert.equal(await $("#projectJobs").getAttribute("aria-pressed"), "true");
        await tap("#allJobs");
        await tasks.locator(".jobEntry[data-room]").first().tap();
        await path.first().waitFor();
        await back();
        await $("#center").waitFor();
        assert.equal(await $("#allJobs").getAttribute("aria-pressed"), "true");
        await tap("#centerClose");
        console.log(
          engine.name(),
          width,
          "PASS task center Inbox, By project and All preserve view and answer drafts",
        );
        assert.deepEqual(errors, []);
        console.log(
          engine.name(),
          width,
          "PASS project lanes, no cross-project next, /back, saved filter and explicit dismissal",
        );
      } catch (e) {
        console.log(width, stage, errors);
        await shot("issue");
        throw e;
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
}
