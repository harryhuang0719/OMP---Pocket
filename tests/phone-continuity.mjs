// Exercise native queues, answer drafts and history on a signed disposable browser.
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

    const newRoom = async (name) => {
      await issue("/new " + name);
      await p.getByRole("heading", { name, exact: true }).waitFor({ timeout: 33000 });
    };
    const visit = async (name) => {
      await p.locator("#rooms .room").filter({ hasText: name }).first().tap();
      await p.getByRole("heading", { name, exact: true }).waitFor();
    };
    const confirmPark = async () => {
      await tap("confirmLeave");
      // The room can disappear on the next sync before the independent
      // process and lease checks have finished. Require the close receipt
      // before opening another room or transferring control.
      await p.waitForFunction(
        () =>
          document.getElementById("name").textContent === "OMP Pocket" &&
          document.getElementById("toast").textContent === "后台窗口已关闭，历史已保留",
      );
      assert.equal((await counts()).native, 1);
    };
    const idle = async () => {
      await $("busyActions").waitFor({ state: "hidden" });
      await $("pending").waitFor({ state: "hidden" });
    };
    await newRoom("待答甲");
    await newRoom("待答乙");
    await local("older-items");
    const items = p.locator("#entries .line[data-row]");
    await $("loadEarlier").waitFor();
    await p.waitForFunction(() => document.querySelectorAll("#entries .line[data-row]").length === 60);
    await $("input").fill("这是正常对话草稿");
    await $("input").blur();
    const scrollFirst = async () => {
      await $("feed").evaluate((f) => {
        f.scrollTop = 0;
      });
      await p.waitForTimeout(140);
    };
    await scrollFirst();
    const first = await items.first().getAttribute("data-row");
    const anchor = p.locator('#entries [data-row="' + first + '"]');
    const y0 = (await anchor.boundingBox()).y;
    await tap("loadEarlier");
    await p.waitForFunction(() => document.querySelectorAll("#entries .line[data-row]").length === 100);
    const y1 = (await anchor.boundingBox()).y;
    assert(Math.abs(y0 - y1) < 4, "anchor moved " + (y1 - y0));
    await local("more-items");
    await p.waitForFunction(() => document.querySelectorAll("#entries .line[data-row]").length === 112);
    assert(Math.abs((await anchor.boundingBox()).y - y1) < 5, "poll discarded current page");
    await $("feed").evaluate((f) => {
      f.dispatchEvent(new Event("wheel"));
      f.scrollTop = 0;
    });
    await p.waitForFunction(() => document.querySelectorAll("#entries .line[data-row]").length === 152);
    await scrollFirst();
    await tap("loadEarlier");
    await $("loadEarlier").waitFor({ state: "hidden" });
    await scrollFirst();
    assert.equal(await items.count(), 180);
    assert.equal(new Set(await items.evaluateAll((x) => x.map((n) => n.dataset.row))).size, 180);
    assert.match(await items.first().innerText(), /历史记录第 1 项/);
    assert.equal(await $("input").inputValue(), "这是正常对话草稿");
    assert.equal((await counts()).turns, 0);
    await shot("earlier");
    await $("feed").evaluate((f) => {
      f.scrollTop = Math.floor(f.scrollHeight * 0.35);
    });
    await p.waitForTimeout(210);
    const draft = "这是正常对话草稿";
    assert.equal(await $("input").inputValue(), draft);
    await $("input").evaluate((el) => {
      el.setSelectionRange(2, 4);
      el.blur();
    });
    await p.waitForTimeout(200);
    const previous = await $("feed").evaluate((f) => f.scrollTop);
    await tap("findBtn");
    await $("query").fill("合成数据");
    await tap("prevHit");
    const selectedHit = await p.locator("#entries .selected").getAttribute("data-row");
    const selectedText = await p.locator("#entries .selected").innerText();
    assert.match(selectedText, /第 179 项/);
    await local("more-items");
    await p.waitForFunction(() => document.querySelectorAll("#entries .line[data-row]").length >= 192);
    assert.equal(await p.locator("#entries .selected").getAttribute("data-row"), selectedHit);
    await tap("outlineFromFind");
    assert.equal(await $("outlineQuery").inputValue(), "合成数据");
    await $("outlineQuery").fill("第 12 项");
    await p.locator("#outlineList .outline-answer").first().tap();
    await $("readBack").waitFor();
    await p.waitForFunction(() =>
      document.querySelector("#entries .located")?.textContent?.includes("第 12 项"),
    );
    await shot("turn-jump");
    await tap("readBack");
    await p.waitForFunction((y) => Math.abs(document.querySelector("#feed").scrollTop - y) < 6, previous);
    assert.equal(await $("input").inputValue(), draft);
    assert.deepEqual(await $("input").evaluate((e) => [e.selectionStart, e.selectionEnd]), [2, 4]);
    await tap("openInfo");
    await tap("outlineInfo");
    await $("outlineSheet").waitFor();
    assert.equal(await p.locator("#outlineList li.outline-pair").count(), 32);
    await tap("outlineMore");
    assert.equal(await p.locator("#outlineList li.outline-pair").count(), 64);
    await $("outlineQuery").fill("第 10 项");
    await tap("outlineClose");
    assert.equal(await $("outlineQuery").inputValue(), "");
    assert.equal(await $("outlineList").textContent(), "");
    assert.equal((await counts()).turns, 0);
    console.log(
      name,
      "PASS exact result and return position survive incoming replies, paging, and draft selection",
    );

    // Layout has already scrolled, but WebKit can deliver its scroll event after
    // the next poll. Hold just that event until the real preview update arrives.
    await tap("jump");
    await p.waitForFunction(() => {
      const f = document.querySelector("#feed");
      return f.scrollTop > 500 && Math.abs(f.scrollHeight - f.clientHeight - f.scrollTop) < 2;
    });
    const hold = await $("feed").evaluateHandle((f) => {
      const defer = (e) => e.stopImmediatePropagation();
      f.addEventListener("scroll", defer, true);
      f.scrollTop = 0;
      return () => {
        f.removeEventListener("scroll", defer, true);
        f.dispatchEvent(new Event("scroll"));
      };
    });
    try {
      assert.equal(await local("table"), "ready-table");
      await p.waitForFunction(() =>
        document.querySelector("#entries").textContent.includes("当前只读查询可用"),
      );
      assert((await $("feed").evaluate((f) => f.scrollTop)) < 4, "sync swallowed the pending upward scroll");
      assert(await $("jump").isVisible(), "return to latest is available");
    } finally {
      await hold.evaluate((release) => release());
      await hold.dispose();
    }
    await tap("jump");
    const lastId = await items.last().getAttribute("data-row");
    await local("more-items");
    await p.waitForFunction(
      (id) => Array.from(document.querySelectorAll("#entries .line[data-row]")).at(-1)?.dataset.row !== id,
      lastId,
    );
    await p.waitForFunction(() => {
      const f = document.querySelector("#feed");
      return f.scrollHeight - f.clientHeight - f.scrollTop < 2;
    });
    console.log(name, "PASS delayed scroll survives sync, return to latest follows new rows");
    await visit("待答甲");
    assert.equal(await items.count(), 0);
    console.log(
      name,
      "PASS auto and manual scrollback across 180 rows, preserving position and drafts, no cross-room leakage",
    );
    const ask = async (answer) => {
      await issue("补充项目标题");
      await $("questionText").fill(answer);
      await tap("questionClose");
      await $("questionDialog").waitFor({ state: "hidden" });
    };
    await ask("甲的标题");
    await visit("待答乙");
    assert.equal(await $("input").inputValue(), "这是正常对话草稿");
    await $("input").fill("");
    await ask("复核稿");
    await visit("待答甲");
    await tap("questionOpen");
    await $("questionText").waitFor();
    assert.equal(await $("questionText").inputValue(), "甲的标题");
    await tap("questionSend");
    await idle();
    await visit("待答乙");
    await tap("questionOpen");
    await $("questionText").waitFor();
    assert.equal(await $("questionText").inputValue(), "复核稿");
    await tap("questionSend");
    await idle();
    assert.equal((await counts()).turns, 4);
    console.log(name, "PASS two real concurrent OMP questions, each recovers only its own text");
    const panel = async () => {
      await tap("turnOpen");
      await $("turnSheet").waitFor();
    };
    const button = async (label) => p.getByRole("button", { name: label, exact: true }).tap();
    const synced = async (label) => {
      await p.waitForFunction(
        (t) =>
          document.querySelector("#turnResume")?.textContent === t &&
          !document.querySelector("#turnResume").disabled,
        label,
      );
    };
    const queued = p.locator(".turn-row");
    await issue("仅用于断线验证");
    await $("busyActions").waitFor();
    await issue("核对项目名称");
    await panel();
    await tap("turnResume");
    await synced("继续");
    await tap("turnClose");
    await $("input").blur();
    await tap("taskQuick");
    await p.locator("#jobList .inboxLine").filter({ hasText: "看队列" }).tap();
    await $("turnSheet").waitFor();
    await synced("继续");
    assert.equal(await queued.count(), 1);
    await tap("turnClose");
    for (const cmd of ["输出摘要", "检查日期", "移除本条"]) {
      await issue(cmd);
      await $("turnOpen").getByText(cmd, { exact: false }).count();
      await p.waitForFunction(
        (t) => document.querySelector("#turnOpen strong")?.textContent.includes(String(t)),
        ["核对项目名称", "输出摘要", "检查日期", "移除本条"].indexOf(cmd) + 1,
      );
    }
    await issue("/queue");
    await synced("继续");
    assert.equal(await queued.count(), 4);
    await button("上移第 3 条");
    await queued.nth(1).getByText("检查日期").waitFor();
    await button("撤回第 4 条");
    await p.waitForFunction(() => document.querySelectorAll(".turn-row").length === 3);
    await button("编辑第 1 条");
    await $("turnText").fill("/stop");
    assert(await $("turnSave").isDisabled());
    await $("turnText").fill("核对项目编号");
    await tap("turnSave");
    await queued.first().getByText("核对项目编号").waitFor();
    await synced("继续");
    const order = await p.locator(".turn-label strong").allTextContents();
    assert.deepEqual(order, ["核对项目编号", "检查日期", "输出摘要"]);
    await shot("queue");
    await p.setViewportSize({ width: 393, height: 852 });
    await p.waitForTimeout(320);
    await shot("queue-phone");
    assert.equal(await $("turnSheet").evaluate((d) => d.clientWidth >= d.scrollWidth), true);
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 5, "paused work must remain held");
    await tap("turnResume");
    await tap("turnClose");
    await $("entries").getByText("输出摘要", { exact: false }).last().waitFor({ timeout: 29000 });
    await idle();
    await p.waitForTimeout(460);
    const texts = await p.locator("#entries .phone .text").allTextContents();
    assert.deepEqual(texts.slice(-3), order);
    assert.equal((await counts()).turns, 8);
    assert(!texts.includes("移除本条") && !texts.includes("核对项目名称"));
    console.log(
      name,
      "PASS signed native queue pause, reorder, remove, edit, continue and each prompt observed once",
    );
    await issue("/close");
    await confirmPark();
    await newRoom("目录分页");
    await local("older-items");
    await p.waitForFunction(() => document.querySelectorAll("#entries .line[data-row]").length === 60);
    await issue("/outline");
    await $("outlineSheet").waitFor();
    assert.equal(await $("outlineCount").innerText(), "30 轮");
    await tap("outlineToggle");
    await p.locator("#outlineList .outline-answer").first().tap();
    await $("outlineQuery").fill("第 85 项");
    await p.locator("#outlineList .outline-empty").waitFor();
    await tap("outlineMore");
    const choice = p.locator("#outlineList .outline-question").filter({ hasText: "第 85 项" });
    await choice.waitFor();
    await choice.tap();
    await tap("quoteReview");
    const quote = await $("quotePreview").inputValue();
    assert.match(quote, /第 85 项[\s\S]*第 168 项/);
    assert.equal((await counts()).turns, 8);
    await tap("outlineToggle");
    await choice.tap();
    await $("readBack").waitFor();
    await p.waitForFunction(() =>
      document.querySelector("#entries .located")?.textContent?.includes("第 85 项"),
    );
    await tap("readBack");
    await $("readBack").waitFor({ state: "hidden" });
    assert.equal(await items.count(), 100);
    assert.equal((await counts()).turns, 8);
    console.log(name, "PASS filtered outline reaches an earlier authorized page without starting a turn");
    await issue("/close");
    await confirmPark();
    // Takeover clears the previous controller's checked rows and the preview.
    await p.setViewportSize({ width: 951, height: 669 });
    await p.waitForTimeout(320);
    await visit("待答甲");
    await tap("openInfo");
    await tap("outlineInfo");
    await tap("outlineToggle");
    await p.locator("#outlineList button[data-target]").first().tap();
    await tap("quoteReview");
    await $("quotePreview").waitFor();
    assert((await $("quotePreview").inputValue()).length > 0);
    const other = await pair(true);
    await other.locator("#observing").waitFor();
    await other.locator("#takeHere").tap();
    await other.locator("#claimControl").tap();
    await $("observing").waitFor();
    await $("outlineSheet").waitFor({ state: "hidden" });
    assert.equal(await $("quotePreview").inputValue(), "");
    assert.equal(await $("outlineList").textContent(), "");
    assert.equal(await other.locator("#quotePreview").inputValue(), "");
    assert.equal((await counts()).turns, 8);
    console.log(name, "PASS cross-page quote ordering and private selection reset on controller transfer");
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
