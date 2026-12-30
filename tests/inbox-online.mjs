// Controller-only cross-project inbox and background return tests.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
import { asks, enters } from "./pairing.mjs";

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
    await asks(tab);
    const code = tab.locator("#binding");
    await code.waitFor();
    const key = (await code.textContent()).replaceAll(" ", "");
    assert.match(key, /^[A-F0-9]{8}$/);
    assert.equal(await local((second ? "add " : "bind ") + key), second ? "added" : "linked");
    await enters(tab);
    await tab.locator("#shell").waitFor();
    return tab;
  };
  try {
    origin = (await initial)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    p = await pair();

    const changeVisibility = async (hidden) =>
      p.evaluate((h) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: h });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    const waiting = () => p.locator('#jobList .inboxLine[data-kind="waiting"]');
    const results = () => p.locator("#pastJobs .inboxReceipt");
    const waitCount = async (n) =>
      p.waitForFunction((n) => {
        const b = document.getElementById("taskQuick");
        return n ? !b.hidden && document.getElementById("quickCount").textContent === String(n) : b.hidden;
      }, n);
    await local("project-add");
    await issue("/project");
    await $("projectList").getByText("数据导入", { exact: true }).tap();
    await $("projectTitle").fill("导入任务");
    await tap("projectLaunch");
    await p.getByRole("heading", { name: "导入任务", exact: true }).waitFor({ timeout: 33000 });
    assert.deepEqual(JSON.parse(await local("processes")), { panes: 1, alive: 1, seen: 1 });
    await $("input").fill("不要丢失这份草稿");
    await $("input").blur();
    await changeVisibility(true);
    await local("project-sheet");
    // WebKit returns while the Mac is still settling the turn. Chromium
    // receives the new result in its background tab before coming back.
    if (name === "webkit") await p.waitForTimeout(390);
    else await waitCount(1);
    await changeVisibility(false);
    await $("returnDigest").waitFor();
    await waitCount(1);
    assert.equal(await $("sinceText").textContent(), "离开期间：导入任务已完成");
    await shot("return");
    await tap("openDigest");
    await $("sinceSummary").waitFor();
    await results().filter({ hasText: "样本检查.csv" }).waitFor();
    await shot("results");
    await results().getByText("看表格").tap();
    await $("refOutput").getByText("日期待补").waitFor();
    await waitCount(0);
    assert.equal(await $("input").inputValue(), "不要丢失这份草稿");
    await shot("delivered");
    await tap("refClose");
    await $("input").fill("");
    await issue("/tasks");
    await p.locator(".inboxDone").waitFor();
    await tap("projectJobs");
    await $("jobList").locator("button").filter({ hasText: "数据导入" }).first().waitFor();
    await $("jobList").locator(".reviewToggle").first().tap();
    await waitCount(1);
    await tap("openJobs");
    await results().first().waitFor();
    assert.equal((await counts()).turns, 0);
    const main = p,
      other = await pair(true);
    // Both devices list the same results. Read on one is read on the other, also with one tap for
    // all, and so is taking that back.
    p = other;
    await waitCount(1);
    await issue("/tasks");
    await results().filter({ hasText: "样本检查.csv" }).waitFor();
    const clear = p.locator("#jobList .inboxClear button");
    await clear.filter({ hasText: "全部标为已看" }).tap();
    await waitCount(0);
    await p.locator(".inboxDone").waitFor();
    await main.locator(".inboxDone").waitFor();
    await shot("cleared");
    await clear.filter({ hasText: "撤销" }).tap();
    await waitCount(1);
    await main.locator("#tasksView .inboxReceipt").filter({ hasText: "样本检查.csv" }).waitFor();
    await results().getByText("看表格").tap();
    await $("refOutput").getByText("日期待补").waitFor();
    await waitCount(0);
    await tap("refClose");
    await main.locator("#centerClose").tap();
    console.log(
      name,
      "PASS signed return digest, verified file deep link, read status and one tap for all on both devices",
    );
    // The name gives way, never the sentence. A phone shows it in two lines at most.
    for (const [language, name, before, after] of [
      ["en", "quarterly_sample_review_final_v2", "While you were away: ", " is done"],
      ["zh", "十月样本核对与缺日期补录清单逐条复核后再与原始记录比对一遍", "离开期间：", "已完成"],
    ]) {
      await issue("/rename " + name);
      await p.getByRole("heading", { name, exact: true }).waitFor();
      await changeVisibility(true);
      await local("project-sheet");
      await p.evaluate((language) => {
        localStorage.setItem("pocket-language-v1", language);
        localStorage.setItem("pocket-landing", "terminal");
      }, language);
      await p.reload();
      await $("returnDigest").waitFor();
      for (const width of [320, 390, 951]) {
        await p.setViewportSize({ width, height: 844 });
        // The sidebar takes a moment to make room.
        await p.waitForTimeout(400);
        const { text, lines, hidden } = await $("sinceText").evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return {
            text: node.textContent,
            lines: new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size,
            hidden: node.scrollHeight - node.clientHeight,
          };
        });
        const seen = `${language} ${width}: ${text}`;
        assert(lines <= 2 && hidden <= 1, `${seen}, ${lines} lines, ${hidden} px hidden`);
        assert(text.startsWith(before) && text.endsWith(after), seen);
        const shown = text.slice(before.length, text.length - after.length);
        if (width === 951) assert.equal(shown, name);
        else assert(shown === name || (shown.endsWith("…") && shown.length > 9), seen);
        await shot("return-" + language + "-" + width);
      }
      await p.setViewportSize({ width: 390, height: 844 });
    }
    await issue("/rename 导入任务");
    await p.getByRole("heading", { name: "导入任务", exact: true }).waitFor();
    await waitCount(2);
    await tap("taskQuick");
    for (const left of [1, 0]) {
      await results().locator(".reviewToggle").first().tap();
      await waitCount(left);
    }
    await tap("centerClose");
    await local("project-patch");
    await waitCount(1);
    await tap("taskQuick");
    await results().getByText("看改动").tap();
    await $("refOutput")
      .getByText(/supported = 3/)
      .first()
      .waitFor();
    await waitCount(0);
    await tap("refClose");
    await local("project-fail");
    await waitCount(1);
    await tap("taskQuick");
    await results().filter({ hasText: "失败" }).waitFor();
    await shot("failed");
    await results().locator(".reviewToggle").tap();
    await waitCount(0);
    await tap("centerClose");
    await local("project-sheet");
    await waitCount(1);
    await tap("taskQuick");
    await results().getByText("看表格").waitFor();
    await local("replace-sheet");
    await results().getByText("看表格").tap();
    await $("refOutput")
      .getByText(/已变化|无法访问|不可读取/)
      .waitFor();
    assert(!(await $("refOutput").innerText()).includes("已替换文件"));
    await waitCount(1);
    await tap("refClose");
    await tap("taskQuick");
    await results().locator(".reviewToggle").first().tap();
    await waitCount(0);
    await tap("centerClose");
    // This turn follows a replacement in the same directory without
    // waiting for a periodic rescan. The PDF alone belongs to this turn.
    await local("unreadable-report");
    await waitCount(1);
    await issue("/inbox");
    await results().getByText("看 PDF").tap();
    await $("refOutput")
      .getByText(/不支持内嵌/)
      .waitFor();
    await tap("refClose");
    await tap("taskQuick");
    await results().filter({ hasText: "格式错误.pdf" }).waitFor();
    await results().locator(".reviewToggle").first().tap();
    await waitCount(0);
    await tap("centerClose");
    console.log(
      name,
      "PASS signed patch direct; failed task, stale file and failed PDF render stay pending until reviewed",
    );
    await issue("/new 另一个项目");
    await p.getByRole("heading", { name: "另一个项目", exact: true }).waitFor({ timeout: 33000 });
    // Generate a question on the currently selected host, then leave it
    // and access the pending form from the other project.
    await issue("补充项目标题");
    await $("questionText").fill("复核稿");
    await tap("questionClose");
    await tap("openDrawer");
    await $("rooms").getByText("导入任务", { exact: true }).tap();
    await tap("taskQuick");
    await waiting().filter({ hasText: "续答" }).waitFor();
    await waiting().filter({ hasText: "项目标题" }).waitFor();
    await shot("questions");
    await tap("projectJobs");
    await shot("project-view");
    await $("jobList").getByRole("button", { name: "数据导入", exact: true }).tap();
    await $("projectDetails").waitFor();
    assert.equal((await counts()).native, 2);
    await tap("projectClose");
    await tap("taskQuick");
    await waiting().first().tap();
    await $("questionText").waitFor();
    assert.equal(await $("questionText").inputValue(), "复核稿");
    await tap("questionSend");
    await $("entries").getByText("收到标题：复核稿", { exact: false }).last().waitFor();
    assert.equal((await counts()).turns, 2);
    console.log(
      name,
      "PASS two projects, jump from inbox to resumed answer and local project details without duplicate sessions",
    );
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
