// Two signed controller profiles and an actual OMP subprocess with a local fixed responder.
import { approval } from "./approval.mjs";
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

    await local("project-add");
    await issue("/project");
    await $("projectList").getByText("数据导入", { exact: true }).tap();
    await $("projectTitle").fill("导入任务");
    await tap("projectLaunch");
    await p.getByRole("heading", { name: "导入任务", exact: true }).waitFor({ timeout: 33000 });
    assert.deepEqual(JSON.parse(await local("processes")), { panes: 1, alive: 1, seen: 1 });
    const choose = async (name) => {
      if (await $("refBack").isVisible()) await tap("refBack");
      await p.locator("#refOutput .preview-entry").filter({ hasText: name }).tap();
      await $("refAnnotate").waitFor();
    };
    const add = async (text) => {
      await tap("refAnnotate");
      await $("reviewInput").fill(text);
      await tap("reviewPrimary");
      await $("reviewDialog").waitFor({ state: "hidden" });
    };
    const pins = p.locator("#reviewList .reviewRow");
    const waitList = async () => {
      await $("reviewList").waitFor();
      await p.locator("#reviewPrimary:enabled").waitFor();
    };
    await local("project-files");
    await issue("/preview");
    await $("input").fill("未发的原稿");
    await $("input").blur();
    await choose("Review.pdf");
    await p.locator("#refPages [aria-label=下一页]").tap();
    await p.locator('canvas[aria-label^="第 2"]').waitFor();
    await add("压缩标题文字。");
    await choose("Book.xlsx");
    const cells = p.locator(".sheet-grid td");
    await cells.nth(0).tap();
    await cells.nth(2).tap();
    await add("注明统计口径。");
    await choose("Table.csv");
    await p.locator(".sheet-grid tbody tr").nth(1).locator("td").nth(2).tap();
    await add("核对状态。");
    await choose("代码.ts");
    await tap("refAnnotate");
    await $("lineStart").fill("2");
    await $("lineEnd").fill("3");
    await $("lineEnd").blur();
    await tap("lineAdd");
    await $("reviewInput").fill("补充空集合测试。");
    await tap("reviewPrimary");
    await choose("Report.pptx");
    await p.locator("#refPages [aria-label=下一页]").tap();
    await add("补充页注。");
    await tap("refNotes");
    await waitList();
    await shot("five");
    assert.equal(await pins.count(), 5);
    await pins.filter({ hasText: "压缩标题" }).locator(".goPin").tap();
    await p.locator('canvas[aria-label^="第 2"]').waitFor();
    await tap("refNotes");
    await waitList();
    await pins.filter({ hasText: "统计口径" }).locator(".goPin").tap();
    await p.locator(".sheet-grid td.cell-pick").first().waitFor();
    assert.equal(await p.locator("td.cell-pick").count(), 3);
    await tap("refNotes");
    await waitList();
    await pins.filter({ hasText: "集合测试" }).locator(".goPin").tap();
    await $("refOutput")
      .getByText(/const passed/)
      .first()
      .waitFor();
    await tap("reviewBuild");
    await $("reviewMessage").waitFor();
    await shot("draft");
    const message = await $("reviewMessage").inputValue();
    assert.match(
      message,
      /Review\.pdf[\s\S]*第 2 页[\s\S]*A1:C1[\s\S]*42[\s\S]*C2[\s\S]*已核对[\s\S]*第 2–3 行[\s\S]*const passed[\s\S]*Report.pptx[\s\S]*补充页注/,
    );
    assert.equal((await counts()).turns, 0);
    console.log(
      name,
      "PASS five real files in one review, PDF page, xlsx range, text lines and zero inferences while reviewing",
    );
    if (process.argv.includes("--approval")) {
      await approval({ name, p, origin, local, pair, counts, issue, shot, message, errors });
      continue;
    }
    await p.context().setOffline(true);
    await p.evaluate(() => window.dispatchEvent(new Event("offline")));
    await $("reviewDialog").waitFor({ state: "hidden" });
    assert(await $("reviewBar").isHidden());
    await p.context().setOffline(false);
    await p.evaluate(() => window.dispatchEvent(new Event("online")));
    await $("reviewBar").waitFor();
    await tap("reviewBuild");
    await $("reviewMessage").waitFor();
    assert.equal(await $("reviewMessage").inputValue(), message);
    assert.equal((await counts()).turns, 0);
    await local("change-cell");
    await tap("reviewPrimary");
    await waitList();
    await p.locator(".reviewRow[data-state=changed]").waitFor();
    assert.equal(await p.locator(".reviewRow[data-state=changed]").count(), 1);
    assert.equal((await counts()).turns, 0);
    await shot("changed");
    await pins.filter({ hasText: "核对状态" }).locator(".editPin").tap();
    await $("reviewAfter").waitFor();
    await shot("version");
    assert.match(await $("reviewAfter").innerText(), /更新完毕/);
    assert.match(await $("reviewBefore").innerText(), /已核对/);
    await $("reviewInput").fill("保留新版状态。");
    await tap("reviewPrimary");
    await waitList();
    await tap("reviewPrimary");
    await $("reviewMessage").waitFor();
    assert((await $("reviewMessage").inputValue()).includes("更新完毕"));
    assert(!(await $("reviewMessage").inputValue()).includes("已核对"));
    await $("reviewMessage").fill((await $("reviewMessage").inputValue()) + "\n本轮只返回摘要。");
    // A background scan must not turn the send target into "Review"
    // when an unrelated file appears. Exercise the exact transient frame.
    await p.evaluate(() => {
      const b = document.querySelector("#reviewPrimary");
      const observer = new MutationObserver(() => {
        if (b.getAttribute("aria-busy") !== "true") return;
        observer.disconnect();
        const state = [b.disabled, b.innerText, document.querySelector("#reviewMessage").readOnly];
        b.click();
        window.scanState = state;
      });
      observer.observe(b, { attributes: true, attributeFilter: ["aria-busy"] });
    });
    assert.equal(await local("rescan"), "fixture-rescan");
    await p.waitForFunction(() => !!window.scanState);
    assert.deepEqual(await p.evaluate(() => window.scanState), [true, "核对中…", false]);
    await p.locator("#reviewPrimary:enabled").waitFor();
    assert(await $("reviewMessage").isVisible());
    assert((await $("reviewMessage").inputValue()).endsWith("本轮只返回摘要。"));
    assert.equal((await counts()).turns, 0);
    console.log(
      name,
      "PASS unrelated file rescan keeps the editable review draft and never sends a pending tap",
    );
    await p.evaluate(() => {
      const b = document.querySelector("#reviewPrimary");
      b.click();
      b.click();
    });
    await $("reviewDialog").waitFor({ state: "hidden" });
    await $("entries")
      .getByText(/本轮只返回摘要/)
      .first()
      .waitFor();
    await p.waitForTimeout(840);
    assert.equal((await counts()).turns, 1);
    assert.equal(await $("input").inputValue(), "未发的原稿");
    console.log(
      name,
      "PASS replace after draft prevents send; user-reviewed update and double tap run once, no lost chat draft",
    );
    if (await $("reference").isHidden()) await tap("refToggle");
    await choose("Table.csv");
    await add("演示已移除的文件");
    await local("remove-cell-file");
    await tap("reviewLaunch");
    await waitList();
    await p.locator(".reviewRow[data-state=missing]").waitFor();
    await pins.first().locator(".editPin").tap();
    await $("reviewDelete").waitFor();
    assert(await $("reviewPrimary").isDisabled());
    await tap("reviewDelete");
    await tap("reviewDelete");
    await waitList();
    assert.equal(await pins.count(), 0);
    await tap("reviewClose");
    await choose("Report.pptx");
    await add("交接后不可见的草稿");
    await tap("reviewBuild");
    await $("reviewMessage").waitFor();
    const phone = p,
      second = await pair(true);
    await second.locator("#observing").waitFor();
    assert(await second.locator("#reviewBar").isHidden());
    await second.locator("#takeHere").tap();
    await second.locator("#claimControl").tap();
    await phone.locator("#observing").waitFor();
    await phone.locator("#reviewDialog").waitFor({ state: "hidden" });
    assert.equal(await phone.locator("#reviewMessage").inputValue(), "");
    assert(!(await phone.locator("#reviewDialog").textContent()).includes("交接后不可见"));
    assert(await second.locator("#reviewBar").isHidden());
    assert.equal((await counts()).turns, 1);
    console.log(
      name,
      "PASS removed file stays blocked; control transfer clears the review without exposing it to observer or claimant",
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
          document.getElementById("reviewNote")?.textContent,
          document.getElementById("acceptStatus")?.textContent,
          document.getElementById("acceptSummary")?.textContent,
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
