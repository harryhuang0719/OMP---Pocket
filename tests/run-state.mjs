// The phone page while OMP waits, retries, or left a command running. Real page, service and OMP window,
// scripted host frames.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { hostLabel } from "./host-label.mjs";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const en of [false, true]) {
  const child = spawn("bun", ["--no-env-file", "tests/preview.ts", "native", "reliability"], {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    }),
    rl = createInterface({ input: child.stdout }),
    ready = once(rl, "line"),
    gone = once(child, "exit").then(() => undefined);
  const b = await webkit.launch();
  const p = await b.newPage({
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    deviceScaleFactor: 2,
  });
  const $ = (id) => p.locator("#" + id);
  const tap = (id) => $(id).tap();
  const local = async (cmd) => {
    const response = once(rl, "line");
    child.stdin.write(cmd + "\n");
    const line = await Promise.race([response, gone]);
    assert(line, "the test service ended at: " + cmd.slice(0, 40));
    return line[0];
  };
  const frame = (f) => local("frame " + JSON.stringify(f));
  const event = (type, more = {}) => frame({ t: "event", event: { type, ...more } });
  // A tool call as OMP announces it, with the agent's own description.
  const call = async (id, intent) => {
    await frame({
      t: "entry",
      entry: {
        id: "entry-" + id,
        parentId: null,
        timestamp: new Date().toISOString(),
        type: "message",
        message: {
          role: "assistant",
          stopReason: "toolUse",
          content: [{ type: "toolCall", id, name: "bash", arguments: {}, ...(intent ? { intent } : {}) }],
        },
      },
    });
    await event("tool_execution_start", { toolCallId: id, toolName: "bash", args: {}, intent });
  };
  // OMP's own list, with the second item in progress.
  const plan = (second) =>
    frame({
      t: "entry",
      entry: {
        id: "plan-" + second.length,
        parentId: null,
        timestamp: new Date().toISOString(),
        type: "message",
        message: {
          role: "toolResult",
          toolName: "todo",
          toolCallId: "plan-" + second.length,
          isError: false,
          content: [],
          details: {
            phases: [
              {
                name: "Check",
                tasks: ["Read the samples", second, "Compare", "Write it down", "Close"].map(
                  (content, i) => ({
                    content,
                    status: ["completed", "in_progress"][i] ?? "pending",
                  }),
                ),
              },
            ],
          },
        },
      },
    });
  const result = (id, details) =>
    event("tool_execution_end", {
      toolCallId: id,
      toolName: "bash",
      isError: false,
      result: { content: [], details },
    });
  const text = (id, wanted) =>
    p.waitForFunction(
      ([id, wanted]) => document.getElementById(id).textContent.includes(wanted),
      [id, wanted],
    );
  const fits = async (selector) =>
    assert(
      (await p.locator(selector).evaluate((n) => n.scrollWidth - n.clientWidth)) <= 1,
      selector + " overflows",
    );
  const capture = async (suffix) => {
    if (process.env.POCKET_QA_OUT) {
      await p.waitForTimeout(260);
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, "run-state-" + (en ? "en-" : "zh-") + suffix + ".png"),
      });
    }
  };
  // Which button is the main one, and what both say.
  const buttons = async (works) => {
    const [main, other] = works ? ["cancelLeave", "confirmLeave"] : ["confirmLeave", "cancelLeave"];
    const words = works
      ? ["先不关", "停掉并关窗", "Keep it open", "Stop and close"]
      : ["关闭后台", "取消", "Close window", "Cancel"];
    assert.equal(await $(main).innerText(), words[en ? 2 : 0]);
    assert.equal(await $(other).innerText(), words[en ? 3 : 1]);
    const [a, b] = await p.evaluate(
      (ids) =>
        ids.map((id) => {
          const n = document.getElementById(id),
            at = n.getBoundingClientRect(),
            probe = document.createElement("i");
          probe.style.background = "var(--accent-bg)";
          n.append(probe);
          const accent = getComputedStyle(probe).backgroundColor === getComputedStyle(n).backgroundColor;
          probe.remove();
          return { accent, left: at.left, height: at.height, off: n.disabled };
        }),
      [main, other],
    );
    assert(a.accent && !b.accent && a.left > b.left, "the main button does not stand out on the right");
    for (const n of [a, b])
      assert(!n.off && n.height >= 44 && n.height < 48, "a button is too low or its text wraps");
  };
  p.setDefaultTimeout(20000);
  try {
    const url = (await ready)[0].split(" ")[1];
    await p.addInitScript((en) => {
      localStorage.setItem("pocket-language-v1", en ? "en" : "zh");
      localStorage.setItem("pocket-landing", "terminal");
    }, en);
    await p.goto(url);
    await asks(p);
    await $("binding").waitFor({ state: "visible" });
    assert.equal(await local("bind " + (await $("binding").innerText()).replaceAll(" ", "")), "linked");
    await enters(p);
    await $("shell").waitFor({ state: "visible" });
    await tap("create");
    await p.waitForFunction(
      (host) => document.querySelector("#mode").innerText === host,
      hostLabel.toUpperCase(),
    );
    // OMP waits for a job that outlived its window: it can be stopped.
    await event("agent_start");
    await call("c1");
    await result("c1", { async: { state: "running", jobId: "job-1", type: "bash" } });
    await event("agent_end", { isTerminal: false, yielded: true, awaitingAsyncWork: true });
    await text(
      "progressLabel",
      en ? "OMP is waiting for background work · 1 task" : "OMP 在等后台任务 · 1 项",
    );
    await event("agent_start");
    await result("c1", { jobs: [{ id: "job-1", status: "completed" }] });
    // As long as 19 of 20 descriptions get.
    const work = "Run the full test suite and collect every failing case with its log for the release report";
    await call("c2", work);
    await result("c2", { async: { state: "running", jobId: "job-2", type: "bash" } });
    await event("agent_end", { isTerminal: false, yielded: true, awaitingAsyncWork: true });
    await text("progressLabel", (en ? "OMP is waiting for: " : "OMP 在等：") + work);
    await $("stop").waitFor({ state: "visible" });
    await fits("#progress");
    await capture("waiting");
    // The model is overloaded.
    await event("agent_start");
    await event("auto_retry_start", { attempt: 3, maxAttempts: 10, delayMs: 2000, errorMessage: "529" });
    await text("progressLabel", en ? "Model service busy · retry 3/10" : "模型服务繁忙，正在第 3/10 次重试");
    await fits("#progress");
    await capture("retry");
    // OMP works through its list. What it works on is not pushed out by what runs next to it.
    const line = (wanted) =>
      p.waitForFunction((wanted) => document.getElementById("progressLine").textContent === wanted, wanted);
    const step = en ? "Sort the exceptions" : "整理异常清单",
      count = en ? "Step 2/5" : "第 2/5 步",
      behind = en ? "background running" : "后台还在跑";
    await result("c2", { jobs: [{ id: "job-2", status: "completed" }] });
    await event("auto_retry_end", { success: true, attempt: 3 });
    await plan(step);
    await line(count + " · " + step);
    await call("c4", "Compare every row with the source");
    await result("c4", { async: { state: "running", jobId: "job-4", type: "bash" } });
    await line(count + " · " + step + " · " + behind);
    await capture("step");
    await event("agent_end", { isTerminal: false, yielded: true, awaitingAsyncWork: true });
    await p.waitForTimeout(1200);
    await line(count + " · " + step + " · " + behind);
    await event("agent_start");
    const long = en
      ? "Sort the exceptions by source and month before the summary"
      : "把异常清单按来源和月份重新整理一遍，再和上一版逐行核对";
    await plan(long);
    for (const width of [320, 375]) {
      await p.setViewportSize({ width, height: 667 });
      await line(count + " · " + long + " · " + behind);
      const parts = await $("progressLine").evaluate((n) =>
        [...n.children].map((c) => ({ cut: c.scrollWidth - c.clientWidth > 1, width: c.clientWidth })),
      );
      assert.deepEqual(
        parts.map((c) => c.cut),
        [false, true, false],
        "only the step's own words are cut",
      );
      assert(parts[1].width >= 60, width + ": no room for the step, " + parts[1].width);
      await fits("#progress");
      await capture("step-long-" + width);
    }
    await result("c4", { jobs: [{ id: "job-4", status: "completed" }] });
    await line(count + " · " + long);
    // The task is over, a server it started goes on.
    await call("c3", "Start the preview server");
    await result("c3", {
      jobs: [{ id: "job-2", status: "completed" }],
      backgroundJobs: [{ id: "job-3", observeOnly: true }],
    });
    await event("agent_end", { isTerminal: true, yielded: true });
    await $("busyActions").waitFor({ state: "hidden" });
    await $("input").fill("/close");
    await tap("send");
    await $("leaveRoom").waitFor();
    await text(
      "leaveText",
      en
        ? "Still running in the background: Start the preview server. Closing the window also stops this work. History and files stay."
        : "后台还在运行：Start the preview server。关窗会一起停掉，历史和文件保留。",
    );
    await buttons(true);
    await fits("#leaveRoom");
    await capture("close");
    // The main button keeps the work, and it is where the button to close is on other days.
    await tap("cancelLeave");
    await $("leaveRoom").waitFor({ state: "hidden" });
    assert.equal(JSON.parse(await local("processes")).alive, 1);
    // Three long descriptions leave the buttons in reach on a small phone.
    for (const [i, what] of ["preview server", "source index", "link checker"].entries()) {
      const id = "c5" + i;
      await call(id, ("Watch the " + what + " and write down what changes, ").repeat(3));
      await result(id, { backgroundJobs: [{ id: "job-5" + i, observeOnly: true }] });
    }
    await event("agent_end", { isTerminal: true, yielded: true });
    await $("busyActions").waitFor({ state: "hidden" });
    await p.setViewportSize({ width: 320, height: 568 });
    await $("input").fill("/close");
    await tap("send");
    await $("leaveRoom").waitFor();
    await text("leaveText", en ? " · 4 tasks. Closing" : " · 4 项。关窗");
    await p.waitForTimeout(260);
    const reach = await $("leaveRoom").evaluate((n) => [
      n.scrollHeight - n.clientHeight,
      innerHeight - n.getBoundingClientRect().bottom,
    ]);
    assert(reach[0] <= 1 && reach[1] >= 0, "the buttons are out of reach: " + reach);
    await capture("close-long");
    assert.equal(JSON.parse(await local("processes")).alive, 1);
    // The phone lets go of the window. From now on only the computer knows
    // that something still runs, and it says so when asked to close.
    await tap("detachOnly");
    await text("name", "OMP Pocket");
    const details = { backgroundJobs: [{ id: "job-9", observeOnly: true }] };
    const written = { type: "message", id: "f0f0f0f0", parentId: null, timestamp: new Date().toISOString() };
    await local("journal " + JSON.stringify({ ...written, message: { role: "toolResult", details } }));
    await $("input").fill("/mac");
    await tap("send");
    await p.locator("#desktopRows .quickExit.park").tap();
    await buttons(false);
    await tap("confirmLeave");
    await text(
      "leaveText",
      en
        ? "Background work is still running. Closing the window also stops this work. History and files stay."
        : "还有后台任务在运行。关窗会一起停掉，历史和文件保留。",
    );
    await buttons(true);
    assert.equal(JSON.parse(await local("processes")).alive, 1);
    await tap("confirmLeave");
    await $("leaveRoom").waitFor({ state: "hidden" });
    for (let i = 0; i < 40 && JSON.parse(await local("processes")).alive; i++) await p.waitForTimeout(250);
    assert.equal(JSON.parse(await local("processes")).alive, 0);
    console.log((en ? "en" : "zh") + ": waiting, retry, close with background work — ok");
  } finally {
    await b.close();
    if (child.exitCode === null) {
      child.stdin.write("stop\n");
      await gone;
    }
    rl.close();
  }
}
