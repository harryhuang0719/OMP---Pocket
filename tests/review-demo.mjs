import { webkit, chromium } from "playwright";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const start = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal";
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(),
    name = engine.name();
  try {
    for (const [width, height, theme] of [
      [393, 852, "light"],
      [951, 669, "dark"],
      [320, 568, "dark"],
      [834, 1194, "light"],
      [466, 678, "light"],
      [844, 390, "dark"],
    ]) {
      const p = await browser.newPage({
        viewport: { width, height },
        isMobile: true,
        locale: "zh-CN",
        colorScheme: theme,
        hasTouch: true,
        offline: true,
        reducedMotion: "reduce",
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (/^https?:/.test(r.url())) errors.push("network");
      });
      const $ = (id) => p.locator("#" + id),
        tap = (id) => $(id).tap();
      const shot = async (key) => {
        if (process.env.POCKET_QA_OUT) {
          await p.waitForTimeout(180);
          await p.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, name + "-" + width + "-review-" + key + ".png"),
            scale: "css",
          });
        }
      };
      const checks = async (id) => {
        await p.waitForTimeout(90);
        const fail = await $(id).evaluate((b) => {
          const r = b.getBoundingClientRect(),
            D = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return r.width < 2 ||
            r.height < 2 ||
            r.x < -0.6 ||
            r.y < -0.6 ||
            r.bottom > innerHeight + 0.6 ||
            r.right > innerWidth + 0.6 ||
            !b.contains(D)
            ? [b.id, D?.id, D?.tagName, Math.round(r.x), Math.round(r.y), r.width, r.height]
            : undefined;
        });
        assert(!fail, JSON.stringify([width, fail]));
      };
      const add = async (text) => {
        await tap("refAnnotate");
        await $("reviewInput").fill(text);
        if (width === 393) {
          await $("reviewInput").dispatchEvent("compositionstart");
          assert(await $("reviewPrimary").isDisabled());
          await $("reviewInput").dispatchEvent("compositionend");
          for (const size of [
            { width: 844, height: 390 },
            { width: 393, height: 362 },
            { width, height },
          ]) {
            await p.setViewportSize(size);
            await p.waitForTimeout(190);
            await checks("reviewPrimary");
            assert.equal(await $("reviewInput").inputValue(), text);
          }
        }
        await shot("editor");
        await checks("reviewPrimary");
        await tap("reviewPrimary");
        await $("reviewDialog").waitFor({ state: "hidden" });
      };
      const pin = p.locator(".reviewRow");
      const openFile = async (f) => p.locator("#refOutput .preview-entry").filter({ hasText: f }).tap();
      p.setDefaultTimeout(6000);
      try {
        await p.goto(start);
        await $("input").waitFor();
        await $("input").fill("/review");
        await tap("send");
        await $("reviewDialog").waitFor();
        assert.equal(await $("reviewPrimary").innerText(), "选择文件");
        await tap("reviewPrimary");
        await openFile("样本检查.csv");
        await $("refAnnotate").waitFor();
        await $("input").fill("独立的聊天草稿");
        await $("input").blur();
        const cell = p.locator(".sheet-grid tbody tr").nth(3).locator("td");
        await cell.nth(1).tap();
        await cell.nth(3).tap();
        await $("refQuote").getByText("引用 B4:D4").waitFor();
        await checks("refAnnotate");
        await shot("file");
        await add("请补齐采集日期。");
        await $("reviewBar").waitFor();
        await shot("first");
        if (width === 393) {
          // A note stays private to the originating channel, including when
          // reopening the same file name in a second room.
          await tap("refClose");
          await tap("openDrawer");
          await $("rooms").getByText("移动端适配", { exact: true }).tap();
          assert(await $("reviewBar").isHidden());
          await $("input").fill("/review");
          await tap("send");
          assert.equal(await $("reviewPrimary").innerText(), "选择文件");
          assert(!(await $("reviewDialog").textContent()).includes("请补齐"));
          await tap("reviewClose");
          await tap("openDrawer");
          await $("rooms").getByText("数据导入复核", { exact: true }).tap();
          await tap("reviewLaunch");
          await pin.first().locator(".goPin").tap();
          await p.locator(".sheet-grid .cell-pick").first().waitFor();
          assert.equal(await $("input").inputValue(), "独立的聊天草稿");
        }
        await tap("refBack");
        await openFile("复核说明.txt");
        await $("refAnnotate").waitFor();
        await add("说明缺失日期对统计口径的影响。");
        await tap("refNotes");
        await pin.nth(1).waitFor();
        await shot("list");
        assert.equal(await $("reviewNum").innerText(), "2");
        await pin.first().locator(".goPin").tap();
        await p.locator(".sheet-grid .cell-pick").first().waitFor();
        assert.equal(await p.locator(".sheet-grid td.cell-pick").count(), 3);
        await checks("reviewBuild");
        await tap("reviewBuild");
        await $("reviewMessage").waitFor();
        const orig = await $("reviewMessage").inputValue();
        assert(
          orig.includes("B4:D4") &&
            orig.includes("说明缺失日期") &&
            orig.includes("样本检查.csv") &&
            orig.includes("复核说明.txt"),
        );
        await $("reviewMessage").fill(orig + "\n只改标明的两处。");
        await shot("draft");
        await tap("reviewBack");
        await tap("reviewDemo");
        await $("reviewList")
          .getByText(/文件已更新/)
          .waitFor();
        await shot("stale");
        assert.equal(await p.locator('.reviewRow[data-state="changed"]').count(), 1);
        await pin.first().locator(".editPin").tap();
        await $("reviewBefore").waitFor();
        await shot("recheck");
        assert((await $("reviewBefore").innerText()).includes("待补"));
        assert((await $("reviewAfter").innerText()).includes("已补齐"));
        await $("reviewInput").fill("请核对补齐后的日期。");
        await tap("reviewPrimary");
        await $("reviewPrimary").getByText("确认重排草稿").waitFor();
        await tap("reviewPrimary");
        await $("reviewList").waitFor();
        await tap("reviewPrimary");
        await $("reviewMessage").waitFor();
        const updated = await $("reviewMessage").inputValue();
        assert(updated.includes("已补齐") && !updated.includes("请补齐采集日期"));
        assert.equal(await $("input").inputValue(), "独立的聊天草稿");
        await tap("reviewPrimary");
        await $("reviewDialog").waitFor({ state: "hidden" });
        await $("reviewBar").waitFor({ state: "hidden" });
        assert.equal(await $("input").inputValue(), "独立的聊天草稿");
        await $("entries")
          .getByText(/请核对补齐后的日期/)
          .first()
          .waitFor();
        await $("acceptBar").waitFor();
        await tap("acceptBar");
        const loaded = async (i) => {
          await p.waitForFunction(
            (i) =>
              document.querySelector("#acceptJump").value === String(i) &&
              !document.querySelector("#acceptRefresh").disabled,
            i,
          );
          assert.match(await $("acceptStatus").textContent(), /同名新版/);
        };
        await loaded(0);
        assert.equal(await p.locator("#acceptIndex .acceptRow").count(), 2);
        assert.equal(await $("acceptIndex").isVisible(), width >= 760);
        for (const id of ["acceptClose", "acceptPass", "acceptRedo", "acceptPrimary"]) await checks(id);
        await shot("approve");
        assert.match(await $("acceptPreview").innerText(), /已补齐[\s\S]*已核对/);
        if (width < 760) {
          const swipe = async (d) =>
            p.evaluate((d) => {
              const on = document.getElementById("acceptScroll");
              on.scrollTop = d > 0 ? on.scrollHeight : 0;
              for (const [type, y] of [
                ["touchstart", 142],
                ["touchend", 142 - d * 90],
              ]) {
                const e = new Event(type, { bubbles: true });
                const t = { clientX: 138, clientY: y };
                Object.defineProperties(e, {
                  touches: { value: type === "touchstart" ? [t] : [] },
                  changedTouches: { value: [t] },
                });
                on.dispatchEvent(e);
              }
            }, d);
          await swipe(1);
          await loaded(1);
          await swipe(-1);
          await loaded(0);
        }
        await tap("acceptPass");
        await loaded(1);
        assert.match(await $("acceptPreview").innerText(), /缺采集日期[\s\S]*已补齐/);
        await tap("acceptRedo");
        await $("acceptReason").fill("补充日期来源。");
        if (width === 393 || width === 951) {
          await p.setViewportSize({ width, height: width === 393 ? 325 : 304 });
          await p.waitForTimeout(280);
          await shot("reason-compact");
          await checks("acceptRedo");
          await checks("acceptPass");
          await checks("acceptReason");
          await p.setViewportSize({ width, height });
          await p.waitForTimeout(280);
          assert.equal(await $("acceptReason").inputValue(), "补充日期来源。");
        }
        await tap("acceptRedo");
        await $("acceptPrimary").getByText("整理再改").waitFor();
        await tap("acceptPrimary");
        await $("acceptDraft").waitFor();
        assert.match(await $("acceptDraft").inputValue(), /补充日期来源/);
        assert(!(await $("acceptDraft").inputValue()).includes("样本检查.csv"));
        if (height >= 568)
          assert(
            await $("acceptDraft").evaluate(
              (box) => box.clientHeight > box.parentElement.clientHeight * 0.65,
            ),
          );
        if (width === 393) {
          await $("acceptDraft").focus();
          await p.setViewportSize({ width, height: 310 });
          await p.waitForTimeout(240);
          await checks("acceptDraft");
          assert((await $("acceptDraft").inputValue()).includes("补充日期来源。"));
          await p.setViewportSize({ width, height });
          await $("acceptDraft").blur();
          await p.waitForTimeout(240);
        }
        await shot("revise");
        await tap("acceptBack");
        await loaded(1);
        await tap("acceptPass");
        await $("acceptPrimary").getByText("完成验收").waitFor();
        await tap("acceptPrimary");
        await $("acceptDialog").waitFor({ state: "hidden" });
        assert.equal(await $("input").inputValue(), "独立的聊天草稿");
        assert(await $("acceptBar").isHidden());
        assert.deepEqual(errors, []);
        console.log(
          name,
          width,
          "PASS offline review demo, version update, two files, swipe, approval and redo, unchanged composer, no network",
        );
      } catch (e) {
        await shot("error");
        console.log(
          "ERR",
          width,
          errors,
          await p.evaluate(() => [
            document.querySelector("dialog[open]")?.id,
            ...["reviewHeading", "reviewNote", "toast", "refTitle", "reviewPrimary", "refQuote"].map((s) =>
              document.getElementById(s)?.textContent?.slice(0, 64),
            ),
          ]),
        );
        throw e;
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
}
