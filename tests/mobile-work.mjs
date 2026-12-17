// Exercise the real OMP ask protocol from an authenticated disposable browser.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";

for (const engine of [webkit, chromium]) {
  const name = engine.name();
  const proc = spawn("bun", ["--no-env-file", "tests/preview.ts", "native"], {
    cwd: resolve(import.meta.dirname, ".."),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const events = createInterface({ input: proc.stdout });
  const initial = once(events, "line");
  const local = async (value) => {
    const ready = once(events, "line");
    proc.stdin.write(value + "\n");
    return (await ready)[0];
  };
  const counts = async () => JSON.parse(await local("counts"));
  const browser = await engine.launch(),
    errors = [];
  let p, origin;
  const $ = (id) => p.locator("#" + id),
    tap = (id) => $(id).tap();
  const issue = async (v) => {
    await $("input").fill(v);
    await tap("send");
  };
  const shot = async (key) => {
    if (process.env.POCKET_QA_OUT) {
      await p.waitForTimeout(245);
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, name + "-" + key + ".png"),
        scale: "css",
      });
    }
  };
  const pair = async (second = false) => {
    const tab = await browser.newPage({
      viewport: second ? { width: 393, height: 852 } : { width: 951, height: 669 },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      colorScheme: second ? "light" : "dark",
    });
    tab.setDefaultTimeout(17000);
    tab.on("pageerror", (e) => errors.push(e.name));
    tab.on("request", (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith("blob:")) errors.push("external");
    });
    await tab.goto(origin);
    await tab.locator("#retry").tap();
    const code = tab.locator("#binding");
    await code.waitFor();
    const key = (await code.textContent()).replaceAll(" ", "");
    assert.match(key, /^[A-F0-9]{8}$/);
    assert.equal(await local((second ? "add " : "bind ") + key), second ? "added" : "linked");
    await tab.locator("#retry").tap();
    await tab.locator("#shell").waitFor();
    return tab;
  };
  try {
    origin = (await initial)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    p = await pair();
    await tap("projectHome");
    await $("projectList").getByText("还没有项目").waitFor();
    await tap("projectAdd");
    assert(await $("projectLaunch").isDisabled());
    await $("projectName").fill("../路径");
    assert(await $("projectLaunch").isDisabled());
    await $("projectName").fill("移动端体验");
    await $("projectName").blur();
    assert.match(await $("projectPath").textContent(), /Projects\/移动端体验/);
    await shot("create-project");
    await tap("projectLaunch");
    await $("projectDetails").waitFor();
    assert.equal(await $("projectHeading").textContent(), "移动端体验");
    assert.equal((await counts()).native, 0);
    assert.equal((await counts()).turns, 0);
    await tap("projectBack");
    await $("projectList").getByText("移动端体验", { exact: true }).waitFor();
    await tap("projectAdd");
    await $("projectName").fill("移动端体验");
    assert(await $("projectLaunch").isDisabled());
    await tap("projectBack");
    await $("projectList").getByText("移动端体验", { exact: true }).waitFor();
    await local("project-add");
    await tap("projectReload");
    await $("projectList").getByText("数据导入", { exact: true }).waitFor();
    await shot("project-list");
    await tap("projectClose");
    await issue("/project");
    await $("projectList").getByText("数据导入", { exact: true }).tap();
    console.log(
      name,
      "PASS mobile project creation, duplicate and path checks, no automatic launch, Mac list refresh",
    );
    assert(!(await $("projectDialog").textContent()).includes("/private"));
    await $("projectTitle").fill("导入前复核");
    await $("projectTitle").blur();
    await shot("project");
    assert.equal((await counts()).native, 0);
    await tap("projectLaunch");
    await p.getByRole("heading", { name: "导入前复核", exact: true }).waitFor({ timeout: 36000 });
    assert.equal((await counts()).native, 1);
    await issue("/project");
    await $("projectList").getByText("数据导入", { exact: true }).tap();
    await $("projectRecent").getByText("导入前复核", { exact: true }).tap();
    assert.equal((await counts()).native, 1);
    await tap("openInfo");
    await tap("quickInfo");
    await p
      .locator('#quickList section[aria-label="项目常用"]')
      .getByText("code-review", { exact: true })
      .waitFor();
    await tap("quickClose");
    console.log(name, "PASS project selection, creation, recent reuse and project skill from actual catalog");
    await issue("选择导出格式");
    await $("questionDialog").waitFor();
    // The first answer should open on its own. Deliberately snoozing it
    // keeps that question quiet through resize and subsequent syncs.
    await $("questionChoices").getByText("表格", { exact: true }).waitFor();
    await tap("questionClose");
    await p.setViewportSize({ width: 934, height: 660 });
    await p.waitForTimeout(450);
    assert(!(await $("questionDialog").isVisible()));
    await p.setViewportSize({ width: 951, height: 669 });
    await tap("questionOpen");
    await $("questionChoices").getByText("表格", { exact: true }).waitFor();
    assert(await $("questionSend").isDisabled());
    await shot("ask");
    const first = p,
      second = await pair(true);
    await second.locator("#observing").waitFor();
    assert(!(await second.locator("#questionOpen").isVisible()));
    assert(!(await second.locator("#questionDialog").innerText()).includes("请选择导出格式"));
    await second.locator("#takeHere").tap();
    await second.locator("#claimControl").tap();
    await first.locator("#observing").waitFor();
    assert(!(await $("questionDialog").isVisible()));
    assert.equal(await $("questionTitle").textContent(), "");
    p = second;
    await p.locator("#jobList .jobEntry").filter({ hasText: "可在手机回答" }).first().tap();
    await $("questionChoices").getByText("表格", { exact: true }).tap();
    await shot("ask-phone");
    await tap("questionSend");
    await $("entries").getByText("收到选择：表格", { exact: false }).last().waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 2);
    await issue("补充项目标题");
    await $("questionText").fill("复核稿");
    await tap("questionClose");
    await $("questionDialog").waitFor({ state: "hidden" });
    assert.equal(await $("questionText").inputValue(), "");
    await tap("questionOpen");
    await $("questionText").waitFor();
    assert.equal(await $("questionText").inputValue(), "复核稿");
    await tap("questionSend");
    await $("entries").getByText("收到标题：复核稿", { exact: false }).last().waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 4);
    console.log(name, "PASS real select, editor and question removed on control transfer");
    const userAction = p.locator("#entries .phone .message-more").last(),
      replyAction = p.locator("#entries .assistant .message-more").last();
    await userAction.tap();
    await tap("messageReuse");
    assert.equal(await $("input").inputValue(), "补充项目标题");
    await $("input").blur();
    await replyAction.tap();
    await tap("messageReuse");
    assert.match(await $("messageNote").textContent(), /草稿已保留/);
    await tap("messageCite");
    assert.match(await $("input").inputValue(), /补充项目标题[\s\S]*OMP 回复[\s\S]*复核稿/);
    await $("input").fill("");
    await $("input").blur();
    await replyAction.tap();
    await shot("actions");
    await tap("messageReuse");
    assert.match(await $("input").inputValue(), /重新回答[\s\S]*补充项目标题/);
    await $("input").fill("");
    await $("input").blur();
    const chooser = p.waitForEvent("filechooser");
    await tap("pickAttachment");
    await (await chooser).setFiles(resolve("web/omp/favicon-192x192.png"));
    await p.locator(".file-chip img").waitFor();
    assert((await p.locator(".file-chip img").getAttribute("src")).startsWith("blob:"));
    await p.locator(".file-chip").first().tap();
    await $("fileDraft").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 4);
    console.log(name, "PASS message actions leave a draft, unsent text retained, local image preview");
    await local("project-files");
    await $("input").fill("帮我确认");
    await $("input").blur();
    await tap("openInfo");
    await tap("viewFiles");
    async function read(s) {
      if (await $("refBack").isVisible()) await tap("refBack");
      await $("refOutput").locator(".preview-entry").filter({ hasText: s }).first().tap();
      await $("refQuote").waitFor();
    }
    const quote = async (match) => {
      await tap("refQuote");
      assert.match(await $("input").inputValue(), match);
      await $("input").blur();
    };
    await read("Review.pdf");
    await p.locator("#refPages [aria-label=下一页]").tap();
    await p.locator('canvas[aria-label^="第 2"]').waitFor();
    await quote(/帮我确认[\s\S]*Review.pdf.*第 2 页/);
    await tap("refRefresh");
    await p.locator("#refRefresh:enabled").waitFor();
    await p.locator('canvas[aria-label^="第 2"]').waitFor();
    await read("Book.xlsx");
    const cells = p.locator(".sheet-grid td");
    await cells.nth(0).tap();
    await cells.nth(2).tap();
    assert.equal(await p.locator("td.cell-pick").count(), 3);
    await $("toast").waitFor({ state: "hidden" });
    await shot("selection");
    await quote(/Book.xlsx.*A1:C1[\s\S]*42/);
    await p.locator("#refPages select").selectOption("1");
    await quote(/Book.xlsx.*工作表「工作表 2」/);
    await read("Review.pdf");
    await p.locator('canvas[aria-label^="第 2"]').waitFor();
    await tap("refRefresh"); // Switching away mid-redraw must preserve the last page.
    await read("Book.xlsx");
    await $("refOutput").getByText("93", { exact: true }).waitFor();
    await read("Report.pptx");
    await p.locator("#refPages [aria-label=下一页]").tap();
    await quote(/Report.pptx.*第 2 页/);
    await read("代码.ts");
    await tap("refQuote");
    await $("lineStart").fill("2");
    await $("lineEnd").fill("3");
    await $("lineEnd").blur();
    await shot("quote");
    await tap("lineAdd");
    assert.match(await $("input").inputValue(), /代码.ts.*第 2–3 行[\s\S]*const passed/);
    await $("input").blur();
    await read("Table.csv");
    await local("project-edit");
    await tap("refRefresh");
    await $("refOutput").getByText("更新完毕").waitFor();
    assert.equal((await counts()).turns, 4);
    await tap("refClose");
    console.log(
      name,
      "PASS verified draft-only references, selected range, sheet, PDF/PPT page, code rows and same-file refresh",
    );
    await $("input").fill("");
    await issue("复核合成公式");
    await $("progressTime").waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    const response = p.locator("#entries .line.assistant").last();
    await response.locator(".reply-fold").waitFor();
    assert.equal(await response.locator("math").count(), 3);
    assert.equal(await response.locator("mfrac").count(), 1);
    assert.equal(await response.locator("a,img,script").count(), 0);
    assert.match(await response.textContent(), /\$20 和 \$30/);
    assert.match(await response.locator("code").textContent(), /\$code\$/);
    await response.evaluate((n) => n.scrollIntoView({ block: "start" }));
    await shot("formula");
    await response.locator(".reply-fold").tap();
    assert(!(await response.locator(".reply-full").isVisible()));
    await tap("findBtn");
    await $("query").fill("结尾定位");
    await response.locator(".reply-full").waitFor();
    await tap("closeFind");
    assert.equal((await counts()).turns, 5);
    await p.setViewportSize({ width: 951, height: 669 });
    await p.locator("#actionRail:not([hidden])").waitFor();
    await tap("openInfo");
    await tap("railSettings");
    await $("railDialog").waitFor();
    await p.getByRole("switch", { name: "查找", exact: true }).tap();
    await p.getByRole("button", { name: "上移分栏预览", exact: true }).tap();
    await p.getByRole("button", { name: "上移分栏预览", exact: true }).tap();
    await $("toast").waitFor({ state: "hidden" });
    await shot("rail");
    await tap("railSave");
    assert(!(await $("findBtn").isVisible()));
    assert((await $("refToggle").boundingBox()).y < (await $("create").boundingBox()).y);
    await p.setViewportSize({ width: 393, height: 852 });
    await $("findBtn").waitFor();
    await tap("openInfo");
    await tap("railSettings");
    await tap("railReset");
    await tap("railSave");
    console.log(
      name,
      "PASS bounded math, interactive folding, search and right-rail editing across rotation",
    );
    await $("input").fill("");
    await issue("同时复核两项");
    await $("questionDialog").waitFor();
    await p.evaluate(() => {
      window.questionClosures = 0;
      document.getElementById("questionDialog").addEventListener("close", () => window.questionClosures++);
    });
    for (const label of ["名称", "日期"]) {
      const available = $("questionChoices").getByRole("button", { name: label + "，未选中" });
      await available.tap();
      await $("questionChoices")
        .getByRole("button", { name: label + "，已选中" })
        .waitFor();
    }
    assert.equal(await p.locator(".question-number.check svg").count(), 2);
    await shot("multi");
    assert.equal(await $("questionSend").textContent(), "下一步");
    assert.equal(await p.evaluate(() => window.questionClosures), 0);
    await tap("questionSend");
    await $("entries").getByText("两个选项已收到").last().waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 7);
    console.log(name, "PASS native checkbox updates, updated selections on phone and explicit finish");
    // Trigger a three-field ask while composing a separate unsent message.
    await $("input").fill("普通消息的未发草稿");
    await $("input").evaluate((f) => {
      f.focus();
      f.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    await local("project-questions");
    await $("questionOpen").waitFor();
    await p.waitForTimeout(400);
    assert(!(await $("questionDialog").isVisible()), "do not interrupt composition");
    await $("input").evaluate((f) =>
      f.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
    );
    await $("questionDialog").waitFor();
    const countBefore = await p.evaluate(() => window.questionClosures);
    await $("questionChoices").getByText("表格", { exact: true }).tap();
    await tap("questionSend");
    await $("questionText").waitFor();
    assert.equal(await $("questionText").inputValue(), "");
    await $("questionText").fill("大屏测试");
    await $("questionText").blur();
    await shot("text-step");
    await tap("questionSend");
    await $("questionChoices").getByText("横屏", { exact: true }).tap();
    await shot("last-step");
    assert.equal(
      await p.evaluate(() => window.questionClosures),
      countBefore,
      "do not close between questions",
    );
    await tap("questionSend");
    await $("entries").getByText("三步回答已确认").last().waitFor();
    await $("questionDialog").waitFor({ state: "hidden" });
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal(await $("input").inputValue(), "普通消息的未发草稿");
    assert.equal((await counts()).turns, 9);
    console.log(
      name,
      "PASS one sheet for select → editor → select, protected composer and IME, no extra inference",
    );
    await $("input").fill("");
    await issue("/close");
    await tap("confirmLeave");
    await p.waitForFunction(() => document.querySelector("#name").textContent === "OMP Pocket");
    assert.equal((await counts()).native, 0);
    assert.deepEqual(errors, []);
  } catch (e) {
    if (p) {
      await shot("failure");
      console.log(
        "synthetic",
        name,
        await p.evaluate(() => [
          document.getElementById("name")?.textContent,
          document.querySelector("dialog[open]")?.id,
          document.getElementById("projectError")?.textContent,
          document.getElementById("toast")?.textContent,
          document.getElementById("clientOut")?.textContent?.slice(-94),
          document.getElementById("questionNote")?.textContent,
        ]),
        errors,
      );
    }
    throw e;
  } finally {
    await browser.close();
    if (proc.exitCode === null) {
      const end = once(proc, "exit");
      proc.stdin.write("stop\n");
      await end;
    }
    events.close();
  }
}
