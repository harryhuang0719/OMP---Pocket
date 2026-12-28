// Rehearse both README walkthroughs against the shipped HTML, completely offline.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { webkit, chromium } from "playwright";

const url = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal";
for (const engine of [webkit, chromium]) {
  const b = await engine.launch();
  try {
    for (const en of [false, true])
      for (const [width, height] of [
        [393, 852],
        [1112, 834],
      ]) {
        const errors = [];
        const page = await b.newPage({
          viewport: { width, height },
          isMobile: true,
          hasTouch: true,
          offline: true,
          colorScheme: width < 600 ? "light" : "dark",
          reducedMotion: "reduce",
          locale: en ? "en-US" : "zh-CN",
        });
        page.on("pageerror", (e) => errors.push(e.name));
        page.on("request", (r) => {
          if (!/^(file|blob|data):/.test(r.url())) errors.push("external request");
        });
        const el = (id) => page.locator("#" + id);
        const tap = (id) => el(id).tap();
        const issue = async (cmd) => {
          await el("input").fill(cmd);
          await tap("send");
        };
        page.setDefaultTimeout(7000);
        await page.goto(url);
        assert.equal(await page.locator("html").getAttribute("lang"), en ? "en-US" : "zh-CN");
        await issue("/usage");
        await el("usageAccounts")
          .getByText(en ? /Low quota/ : /额度较低/)
          .first()
          .waitFor();
        assert.match(await el("usageTitle").innerText(), en ? /Offline demo/ : /离线示例/);
        await tap("usageClose");
        await issue("/voice");
        await el("voiceKeyboard").waitFor();
        assert(await el("voiceStart").isHidden());
        assert(await el("voiceChoose").isHidden());
        assert.match(await el("voiceStatus").innerText(), en ? /demo won’t record/ : /演示模式不会录音/);
        await tap("voiceClose");
        await issue("/review");
        await el("reviewPrimary")
          .getByText(en ? "Choose file" : "选择文件")
          .tap();
        await el("refOutput")
          .getByText(en ? "Samples.csv" : "样本检查.csv", { exact: true })
          .first()
          .tap();
        const cells = page.locator(".sheet-grid tbody tr").nth(3).locator("td");
        await cells.nth(1).tap();
        await cells.nth(3).tap();
        assert.equal(await el("refQuote").innerText(), en ? "Quote B4:D4" : "引用 B4:D4");
        await tap("refAnnotate");
        await el("reviewInput").fill(
          width < 600
            ? "核对 A03 的采集日期，补齐后更新状态"
            : "Check A03's collection date and update its status.",
        );
        await el("reviewPrimary")
          .getByText(en ? "Save note" : "保留批注")
          .tap();
        await el("reviewBuild")
          .getByText(en ? "Draft request" : "整理为草稿")
          .tap();
        assert.match(await el("reviewMessage").inputValue(), /B4:D4/);
        await el("reviewPrimary")
          .getByText(en ? "Simulate send" : "模拟发送")
          .tap();
        await el("acceptBar").waitFor();
        await issue("/accept");
        await page.locator("#acceptPass:enabled").waitFor();
        const diff = await el("acceptPreview").innerText();
        assert.match(
          diff,
          en
            ? /B4[\s\S]*12\/02[\s\S]*C4[\s\S]*12\/04[\s\S]*12\/04[\s\S]*D4[\s\S]*Fixed/
            : /B4[\s\S]*12\/02[\s\S]*C4[\s\S]*12\/04[\s\S]*12\/04[\s\S]*D4[\s\S]*已补齐/,
        );
        await tap("acceptPass");
        await el("acceptPrimary")
          .getByText(en ? "Finish review" : "完成验收")
          .tap();
        await el("acceptDialog").waitFor({ state: "hidden" });
        await page.reload();
        if (!(await el("rooms").isVisible())) await tap("openDrawer");
        await el("rooms")
          .getByText(en ? "Mobile layout" : "移动端适配", { exact: true })
          .tap();
        await issue("/changes");
        await el("fileList")
          .getByText(/draft\.test\.ts/)
          .first()
          .tap();
        await el("refQuote")
          .getByText(en ? "Quote lines" : "引用行")
          .tap();
        await el("lineStart").fill("3");
        await el("lineEnd").fill("3");
        await el("lineEnd").blur();
        await tap("lineAdd");
        assert.match(await el("input").inputValue(), /selectionStart/);
        await tap("fileOrigin");
        await el("fileOrigin").waitFor({ state: "hidden" });
        assert.match(await el("input").inputValue(), /selectionStart/);
        assert.deepEqual(errors, []);
        console.log(
          engine.name(),
          en ? "English" : "Chinese",
          width,
          "PASS offline sample review and code quotation",
        );
        await page.close();
      }
  } finally {
    await b.close();
  }
}
