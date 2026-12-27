import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const source = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#diagrams";
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch({
    headless: true,
    executablePath: engine === webkit ? process.env.POCKET_WEBKIT : undefined,
  });
  try {
    for (const en of [false, true]) {
      const portrait = en ? { width: 320, height: 568 } : { width: 393, height: 852 };
      const p = await browser.newPage({
        locale: en ? "en-US" : "zh-CN",
        colorScheme: en ? "light" : "dark",
        viewport: portrait,
        reducedMotion: "reduce",
        offline: true,
        hasTouch: true,
        isMobile: true,
      });
      const errors = [];
      p.setDefaultTimeout(8000);
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (!/^(file|data|blob):/.test(r.url())) errors.push("external request");
      });
      const $ = (id) => p.locator("#" + id),
        tap = (id) => $(id).tap(),
        reader = $("immersive"),
        article = $("immersiveScroll").locator("article"),
        answers = $("entries").locator(".line.assistant"),
        prompt = reader.locator("details > div");
      const issue = async (text) => {
        await $("input").fill(text);
        await tap("send");
      };
      const fit = async () => {
        await p.waitForFunction(() => {
          const pane = document.querySelector("#immersiveScroll");
          const buttons = document.querySelectorAll("#immersive :is(.reader-head, .reader-tools) button");
          return (
            pane?.clientHeight > 100 &&
            pane.scrollWidth <= pane.clientWidth + 1 &&
            Array.from(buttons).every((b) => {
              const r = b.getBoundingClientRect();
              return (
                r.width >= 44 &&
                r.height >= 44 &&
                r.left >= -1 &&
                r.top >= -1 &&
                r.right <= innerWidth + 1 &&
                r.bottom <= innerHeight + 1
              );
            })
          );
        });
      };
      const shot = async (key) => {
        if (process.env.POCKET_QA_OUT)
          await p.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, `${engine.name()}-${portrait.width}-reader-${key}.png`),
            scale: "css",
          });
      };
      try {
        await p.goto(source);
        await answers.last().locator(".diagram-full").nth(1).waitFor();
        const saved = await $("entries").textContent();
        const results = p.locator("#refOutput .result-library");
        const resultCount = (kind) => results.locator(`.result-item[data-kind="${kind}"]`).count();
        await issue("/artifacts");
        await results.locator('[data-kind="file"].result-item').first().waitFor();
        assert.equal(await resultCount("diagram"), 2);
        assert.equal(await resultCount("table"), 1);
        assert.equal(await resultCount("code"), 0);
        assert.equal(await $("refTitle").innerText(), en ? "Session results" : "会话成果集");
        await shot("results");
        await results.locator(".result-search").fill("A07");
        await results.locator(".result-item[data-kind=table]").tap();
        assert.deepEqual(await $("refOutput").locator("tbody td:first-child").allTextContents(), [
          "A03",
          "A07",
        ]);
        await tap("refBack");
        assert.equal(await results.locator("input").inputValue(), "A07");
        await tap("refClose");
        await issue("/reader");
        await article.locator(".diagram-full").nth(1).waitFor();
        assert.equal(await article.locator("pocket-diagram img").count(), 2);
        assert.equal(await article.locator("table").count(), 0);
        assert(await $("readerNext").isDisabled());
        assert(await prompt.isHidden());
        await reader.locator("summary").tap();
        assert.equal(await prompt.innerText(), en ? "Diagram example" : "图表示例");
        await fit();
        await shot("diagrams");
        await article.locator(".diagram-full").last().tap();
        await $("diagramStage").locator("img").waitFor();
        await tap("diagramExport");
        await $("diagramExportMenu").locator("a[download]").waitFor();
        await shot("export");
        await p.keyboard.press("Escape");
        await $("diagramExportMenu").waitFor({ state: "detached" });
        await p.setViewportSize({ width: portrait.height, height: portrait.width });
        await p.keyboard.press("Escape");
        await $("diagramViewer").waitFor({ state: "hidden" });
        assert(await reader.isVisible());
        assert(await prompt.isVisible());
        await fit();
        await tap("readerPrev");
        await article.locator("table").waitFor();
        assert(await prompt.isHidden());
        assert.equal(await article.locator("pocket-diagram").count(), 0);
        assert.deepEqual(await article.locator("tbody td:first-child").allTextContents(), ["A03", "A07"]);
        await reader.locator("summary").tap();
        assert.match(await prompt.innerText(), en ? /List the exceptions/ : /把异常单独列出来/);
        await p.setViewportSize(portrait);
        await fit();
        const font = () =>
          article
            .locator("p")
            .first()
            .evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
        const initial = await font();
        await tap("readerLarger");
        assert.equal(await font(), initial + 1);
        await tap("readerSmaller");
        assert.equal(await font(), initial);
        await shot("table");
        await $("immersiveScroll").focus();
        for (let i = initial; i > 11; i--) await p.keyboard.press("-");
        assert.equal(await font(), 11);
        assert(await $("readerSmaller").isDisabled());
        for (let i = 11; i < 18; i++) await p.keyboard.press("=");
        assert.equal(await font(), 18);
        assert(await $("readerLarger").isDisabled());
        await fit();
        await p.keyboard.press("0");
        assert.equal(await font(), initial);
        await p.keyboard.press("ArrowLeft");
        assert(await $("readerPrev").isDisabled());
        assert.equal(await article.locator("table").count(), 0);
        await p.keyboard.press("ArrowRight");
        await article.locator("table").waitFor();
        await p.keyboard.press("Escape");
        await reader.waitFor({ state: "hidden" });
        assert.equal(await $("entries").textContent(), saved);

        const draft = "Keep this draft · 保留草稿";
        await $("input").fill(draft);
        await $("input").evaluate((field) => {
          field.setSelectionRange(2, 7);
          field.blur();
        });
        const selected = answers.nth(1),
          more = selected.locator(".message-more"),
          id = await selected.getAttribute("data-row");
        await more.scrollIntoViewIfNeeded();
        await more.focus();
        const y = await $("feed").evaluate((feed) => feed.scrollTop);
        await more.press("Enter");
        await tap("messageRead");
        await article.locator("table").waitFor();
        await tap("readerNext");
        await article.locator("pocket-diagram").first().waitFor();
        await tap("readerClose");
        assert.equal(await $("immersiveScroll").count(), 0);
        assert(Math.abs((await $("feed").evaluate((feed) => feed.scrollTop)) - y) <= 2);
        assert(await more.evaluate((b) => document.activeElement === b));
        await more.tap();
        await tap("messageRead");
        await article.locator("table").waitFor();
        await tap("readerJump");
        assert.equal(await p.locator("#entries .located").getAttribute("data-row"), id);
        assert.equal(await $("input").inputValue(), draft);
        const selection = await $("input").evaluate((field) => [field.selectionStart, field.selectionEnd]);
        assert.deepEqual(selection, [2, 7]);

        // A real timer in the local simulator completes while an older answer is open.
        if (!en) {
          const text = "<img src=x> 本地阅读测试";
          await issue(text);
          await tap("openInfo");
          await tap("readerInfo");
          await article.locator("pocket-diagram").first().waitFor();
          await reader.locator("summary").tap();
          await p.locator("#readerNext:enabled").waitFor();
          assert.equal(await prompt.innerText(), "图表示例");
          await tap("readerNext");
          await reader.locator("summary").tap();
          assert.equal(await prompt.innerText(), text);
          assert.equal(await reader.locator("img").count(), 0);
          assert((await article.innerText()).includes(text));
          await tap("readerClose");
        }

        await p.setViewportSize({ width: 1194, height: 834 });
        const room = (name) => $("rooms").getByText(name, { exact: true }).tap();
        await room(en ? "Mobile layout" : "移动端适配");
        await answers.last().locator(".codebox").waitFor();
        await issue("/reader");
        await article.locator("pre .pos").first().waitFor();
        assert.match(await article.innerText(), /draft\.test\.ts/);
        await tap("readerPrev");
        assert.match(await article.locator("pre").innerText(), /function fitViewport/);
        assert.doesNotMatch(await reader.innerText(), /\/context|410 ms|922,000/);
        await fit();
        await shot("code");
        await tap("readerClose");
        await issue("/cls");
        await issue("/reader");
        await $("toast")
          .filter({ hasText: en ? "No completed replies yet." : "暂无已完成的回复。" })
          .waitFor();
        assert(await reader.isHidden());
        await issue("/artifacts");
        await results.waitFor();
        assert.equal(await resultCount("code"), 0, "Cleared replies must not be searchable");
        await tap("refClose");
        await room(en ? "Overnight tests" : "夜间测试记录");
        await tap("openInfo");
        await tap("artifactsInfo");
        await results.locator(".result-item[data-kind=code]").tap();
        assert.match(await $("refOutput").innerText(), /viewport.rotate/);
        assert(await $("refQuote").isHidden());
        await tap("refBack");
        assert.equal(
          await results.locator("[data-kind=file]").count(),
          0,
          "No file access in read-only sessions",
        );
        await tap("refClose");
        await tap("openInfo");
        await tap("readerInfo");
        assert.match(await article.locator("pre").innerText(), /viewport\.rotate/);
        assert(await $("readerPrev").isDisabled());
        assert(await $("readerNext").isDisabled());
        await tap("readerClose");
        assert.deepEqual(errors, []);
        console.log(
          engine.name(),
          portrait.width,
          "PASS offline reader, return, jump, draft, diagrams and code",
        );
      } catch (error) {
        await shot("failure");
        throw error;
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
}
