// What every page says while a session waits for its owner, fails or leaves work behind, and
// what is left of it after the answer. Real page, service and encryption, a made-up OMP.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { hostLabel } from "./host-label.mjs";
import { asks, enters } from "./pairing.mjs";
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");

for (const en of [false, true]) {
  const t = (zh, english) => (en ? english : zh);
  const child = spawn("bun", ["--no-env-file", "tests/owner-states.ts"], {
      cwd,
      stdio: ["pipe", "pipe", "inherit"],
    }),
    lines = createInterface({ input: child.stdout }),
    first = once(lines, "line"),
    waiting = new Map();
  let sent = 0;
  const order = (...words) =>
    new Promise((done, fail) => {
      waiting.set(++sent, { done, fail });
      child.stdin.write(JSON.stringify([sent, ...words]) + "\n");
    });
  const browser = await webkit.launch(),
    errors = [];
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    reducedMotion: "reduce",
    deviceScaleFactor: 2,
  });
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.message));
  const $ = (id) => p.locator("#" + id),
    flat = (s) => s.replace(/\s+/g, " ").trim(),
    says = async (at) => flat(await at.innerText()),
    row = (name) => p.locator("#station .mc-row:visible", { hasText: name });
  // The page asks the service about once a second.
  const reads = (id, wanted) =>
    p
      .waitForFunction(
        ([id, wanted]) => document.getElementById(id).textContent.replace(/\s+/g, " ").includes(wanted),
        [id, wanted],
      )
      .catch(async () => assert.fail(`${id} says "${await $(id).textContent()}", not "${wanted}"`));
  const shot = async (name) => {
    if (process.env.POCKET_QA_OUT)
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, "owner-" + t("zh-", "en-") + name + ".png"),
      });
  };
  const tab = async (name) => {
    if (await $("station").isHidden()) await p.evaluate(() => document.getElementById("homeInfo").click());
    await p.locator(`#station [data-tab="${name}"]:visible`).tap();
  };
  const enter = async (name) => {
    await tab("sessions");
    await row(name).first().tap();
    await reads("name", name);
  };
  const leave = (away) =>
    p.evaluate((away) => {
      Object.defineProperty(document, "hidden", { value: away, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, away);
  // The words under the name of the session, all of them, on every phone. The narrowest only with the
  // iPhone's own font: the one Ubuntu has instead is wider.
  const widths = [390, 402, 412, 420, 440, 382, ...(process.platform === "darwin" ? [320] : [])];
  const fits = async (name, state) => {
    await p.setViewportSize({ width: 390, height: 844 });
    await enter(name);
    await reads("hostState", state);
    for (const width of widths) {
      await p.setViewportSize({ width, height: 844 });
      await p.waitForTimeout(150);
      const [needed, seen] = await $("hostState").evaluate((n) => {
        const words = document.createRange();
        words.selectNodeContents(n);
        let right = n.getBoundingClientRect().right;
        for (let at = n.parentElement; at && at.id !== "shell"; at = at.parentElement)
          if (getComputedStyle(at).overflowX !== "visible")
            right = Math.min(right, at.getBoundingClientRect().right);
        const { left, width } = words.getBoundingClientRect();
        return [Math.round(width), Math.round(right - left)];
      });
      assert(needed - seen <= 1, `${name} ${width}: "${state}" needs ${needed}, has ${seen}`);
    }
    await p.setViewportSize({ width: 390, height: 844 });
  };
  const check = t("样本核对", "Sample check"),
    service = t("预览服务", "Preview"),
    cleanup = t("清理旧文件", "Clean up"),
    summary = t("月度汇总", "Monthly summary"),
    idle = t("空闲的", "Idle one");
  const word = {
    question: t("等你回复", "Reply needed"),
    approval: t("等你批准", "Approval needed"),
    left: t("后台 1 项", "1 in background"),
    failed: t("失败", "Failed"),
    done: t("已完成", "Done"),
  };
  const quota = t("模型额度用完", "Quota used up"),
    advice = t(
      `模型额度用完了，可以到 ${hostLabel} 上换一个已登录的模型。`,
      "Model quota used up. You can switch to another signed-in model on your " +
        (hostLabel === "Mac" ? "Mac." : hostLabel + " host."),
    ),
    // After 22:30 the time is tomorrow's and carries its date.
    until = t(/约 .*\d\d:\d\d 恢复。$/, / Back around .*\d\d:\d\d\.$/),
    question = t("缺日期的两份要剔除吗？", "Should I drop the two without a date?");
  try {
    const origin = (await first)[0].split(" ")[1];
    lines.on("line", (line) => {
      const [n, value, fault] = JSON.parse(line);
      if (fault) waiting.get(n).fail(Error(fault));
      else waiting.get(n).done(value);
      waiting.delete(n);
    });
    await p.addInitScript((language) => localStorage.setItem("pocket-language-v1", language), t("zh", "en"));
    await p.goto(origin);
    await asks(p);
    await $("binding").waitFor();
    await order("lab", "pair", (await $("binding").textContent()).replaceAll(" ", ""));
    await enters(p);
    await $("shell").waitFor();
    for (const name of [check, service, cleanup, summary, idle]) await order("lab", "omp", name);
    for (const name of [check, idle]) await order("lab", "project", t("样本项目", "Sample project"), name);
    // Nothing to do, and something still runs. The number of the session gives way to that.
    await order(service, "owner");
    await order(service, "leaves", "job-1", t("启动预览服务。", "Start the preview server."));
    await order(service, "ends", t("服务已启动。", "The service is up."));
    await order("lab", "reviewed");
    await $("taskQuick").waitFor({ state: "hidden" });
    await fits(service, word.left);

    for (const name of [check, cleanup, summary]) await order(name, "owner");
    await Promise.all([
      order(check, "ends", t("三份样本都核对完了。", "All three samples are checked. ") + question),
      order(summary, "fails", "You have hit your usage limit. retry-after-ms=5400000"),
      order(cleanup, "approval", "bash", t("删除旧文件", "Delete the old files"), "rm old"),
    ]);

    // The workbench: each of the three is one thing to do.
    await tab("home");
    await row(cleanup).filter({ hasText: word.approval }).waitFor();
    await row(check).filter({ hasText: word.question }).waitFor();
    assert.match(
      await says(row(summary).locator(".mc-label small")),
      new RegExp(quota + t("，约 ", "\\. Back around ") + ".*\\d\\d:\\d\\d"),
    );
    await shot("workbench");

    // The same with a count of what there is to do.
    await $("taskQuick").waitFor();
    for (const [name, state] of [
      [check, word.question],
      [cleanup, word.approval],
      [service, word.left],
    ]) {
      await fits(name, state);
      await shot("header-" + (name === check ? "question" : name === service ? "left" : "approval"));
    }
    const whole = t("1 项后台任务在运行", "1 background task running");
    assert.equal(await $("hostState").getAttribute("title"), whole);

    // The list of sessions says who waits, in words.
    await $("openDrawer").tap();
    const listed = async (name) => says(p.locator("#rooms .room", { hasText: name }));
    await p.locator("#rooms .room").first().waitFor();
    assert.match(await listed(check), new RegExp(word.question));
    assert.match(await listed(cleanup), new RegExp(word.approval));
    assert.match(await listed(idle), /#[\da-f]{8}/);
    await shot("list");
    await $("closeDrawer").tap();

    // The dialog that closes a window tells what stops with it, in one sentence.
    await enter(service);
    await p.evaluate(() => document.getElementById("exitRoom").click());
    await reads(
      "leaveText",
      t("后台还在运行：启动预览服务。关窗会", "in the background: Start the preview server. Closing"),
    );
    // Its work ends while the finger is on the way to the button that keeps the window. In the
    // same place there is the one that closes it now.
    const keep = await $("cancelLeave").boundingBox();
    await $("confirmLeave").focus();
    await order(service, "over");
    await p.waitForFunction(() => !document.getElementById("leaveRoom").classList.contains("stops"));
    // With a keyboard, Enter is now on the button that keeps the window.
    assert.equal(await p.evaluate(() => document.activeElement.id), "cancelLeave");
    await p.touchscreen.tap(keep.x + keep.width / 2, keep.y + keep.height / 2);
    await p.waitForTimeout(900);
    assert.equal(await order(service, "open"), true, "a tap meant for the other button closed the window");
    assert(await $("leaveRoom").isVisible());
    await $("confirmLeave").tap();
    await $("leaveRoom").waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    assert.equal(await order(service, "open"), false);

    // Behind a failure there is its reason and what to do, as in the session.
    await tab("home");
    await row(summary).first().tap();
    await reads("refStatus", word.failed);
    const cause = await says(p.locator("#refOutput .file-note").first());
    assert(cause.startsWith(advice), cause);
    assert.match(cause, until);
    await shot("failure");
    await $("refClose").tap();
    await enter(summary);
    assert.equal(await says($("notice")), cause);

    // One question is one row in its project.
    await tab("home");
    await p.locator(".hub-entry:visible").tap();
    await p.locator(".hub-project:visible").first().tap();
    await p.locator(".hub-detail .mc-row").first().waitFor();
    const rows = (await p.locator(".hub-detail .mc-row:visible").allInnerTexts()).map(flat);
    for (const name of [check, idle])
      assert.equal(rows.filter((r) => r.includes(name)).length, 1, rows.join("\n"));
    // Nobody has written there yet, so there is no time to show.
    assert.match(
      rows.find((r) => r.includes(idle)),
      t(/ 就绪$/, / Ready$/),
    );
    // Also when its result has been opened, but not answered.
    await order("lab", "reviewed");
    await p.waitForFunction(() => !document.querySelector(".hub-detail .mc-row .mc-dot"));
    const later = (await p.locator(".hub-detail .mc-row:visible").allInnerTexts()).map(flat);
    assert.equal(later.filter((r) => r.includes(check)).length, 1, later.join("\n"));

    // The team page does not call it idle, nor waiting while OMP goes on by itself.
    const member = async (wanted) => {
      await tab("team");
      const at = p.locator("#station button:visible", { hasText: check }).filter({ hasText: wanted });
      await at
        .first()
        .waitFor()
        .catch(async () => {
          const all = await p.locator("#station button:visible", { hasText: check }).allInnerTexts();
          assert.fail(`the team page says "${all.map(flat)}", not "${wanted}"`);
        });
    };
    await member(word.question);
    await order(check, "reports", "job-2");
    await member(t("忙碌", "Busy"));
    await order(check, "ends", t("备份也做好了。", "The backup is done too."));

    // In the task center one row answers and one reads. The page behind the result that asked
    // says what the row says, and has the question. It stays open while the owner answers.
    await enter(idle);
    await $("taskQuick").tap();
    await p.locator('[data-inbox-mode="projects"]').tap();
    const actions = p.locator("#jobList .inboxLine", { hasText: check }).locator(".inboxAction");
    await actions.nth(1).waitFor();
    assert.deepEqual((await actions.allInnerTexts()).map(flat).slice(0, 2), [
      t("回复", "Reply"),
      t("看回复", "View reply"),
    ]);
    await p.locator('[data-inbox-mode="all"]').tap();
    await p.locator("#pastJobs .receipt-row:visible", { hasText: word.question }).tap();
    await reads("refStatus", word.question);
    await reads("refOutput", question);
    await order(check, "owner", t("剔除", "Drop them"));
    await reads("refStatus", word.done);
    await $("refClose").tap();

    // Away, and back to a question. The strip follows what the owner does about it.
    await enter(check);
    await order(check, "owner");
    await leave(true);
    await order(check, "ends", t("都看过了。", "I looked at all of them. ") + question);
    await leave(false);
    const whom = t("离开期间：" + check, "While you were away: " + check);
    await reads("sinceText", whom + t("等你回复", " needs a reply"));
    // With the approval there are two things to do, and one after the answer.
    await reads("quickCount", "2");
    await p.waitForTimeout(4500);
    await order(check, "owner", t("剔除", "Drop them"));
    await reads("sinceText", whom + t("已完成", " is done"));
    await reads("quickCount", "1");
    await shot("answered");

    // The run ends while the finger is on the way to "close after this run". In the same place
    // there is the button that takes the session off the phone now.
    await order(idle, "owner");
    await enter(idle);
    await p.evaluate(() => document.getElementById("exitRoom").click());
    const wish = await $("finishClose").boundingBox();
    const over = order(idle, "ends", t("都整理好了。", "All tidied up."));
    await $("finishOption").waitFor({ state: "hidden" });
    await p.touchscreen.tap(wish.x + wish.width / 2, wish.y + 14);
    await over;
    assert(await $("leaveRoom").isVisible(), "a tap meant for the other button left the session");
    await $("cancelLeave").tap();
    await reads("name", idle);

    // The owner sends something and opens this at once. OMP begins only then.
    const more = t("再看一遍", "Look again");
    await order(idle, "stalls");
    await $("input").fill(more);
    await $("send").tap();
    await p.waitForFunction(() => /发送中|Sending/.test(document.getElementById("pending").textContent));
    await p.evaluate(() => document.getElementById("exitRoom").click());
    await $("leaveRoom").waitFor();
    assert(await $("finishOption").isHidden());
    await order(idle, "owner", more, true);
    await p.locator("#finishClose:enabled:not([data-cancel])").waitFor();
    await $("cancelLeave").tap();
    await order(idle, "ends", t("都看过了。", "I looked at all of it."));
    assert.deepEqual(errors, []);
    console.log(t("zh", "en") + ": one wording on every page, and it goes when the owner has answered — ok");
  } catch (e) {
    await shot("failed");
    throw e;
  } finally {
    await browser.close();
    if (child.exitCode === null) {
      const gone = once(child, "exit");
      child.stdin.write("stop\n");
      await gone;
    }
    lines.close();
  }
}
