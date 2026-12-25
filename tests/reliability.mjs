// Only local signed devices, disposable OMP and the synthetic model.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const engine of [webkit, chromium]) {
  const label = engine.name();
  const en = label === "chromium";
  const child = spawn("bun", ["--no-env-file", "tests/preview.ts", "native", "reliability"], {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    }),
    rl = createInterface({ input: child.stdout }),
    ready = once(rl, "line");
  const b = await engine.launch();
  const errors = [];
  const p = await b.newPage({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    deviceScaleFactor: 2,
  });
  const $ = (id) => p.locator("#" + id);
  const tap = (id) => $(id).tap();
  const type = async (line) => {
    await $("input").fill(line);
    await tap("send");
  };
  const idle = () =>
    p.waitForFunction(
      () => document.getElementById("busyActions").hidden && document.getElementById("pending").hidden,
    );
  const local = async (cmd) => {
    const response = once(rl, "line");
    child.stdin.write(cmd + "\n");
    return (await response)[0];
  };
  const counts = async () => JSON.parse(await local("counts"));
  const capture = async (suffix) => {
    if (process.env.POCKET_QA_OUT) {
      await p.waitForTimeout(240);
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, label + "-reliability-" + suffix + ".png"),
        scale: "css",
      });
    }
  };
  p.setDefaultTimeout(20500);
  try {
    const url = (await ready)[0].split(" ")[1];
    assert.match(url, /^http:\/\/127\.0\.0\.1:/);
    p.on("request", (q) => {
      if (!q.url().startsWith(url)) errors.push("unexpected request");
    });
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript((en) => {
      localStorage.setItem("pocket-language-v1", en ? "en" : "zh");
      localStorage.setItem("pocket-landing", "terminal");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text) => (window.lastCopy = text) },
      });
    }, en);
    const pageResponse = await p.goto(url);
    assert.equal(pageResponse.headers()["content-encoding"], "gzip");
    await tap("retry");
    await $("binding").waitFor({ state: "visible" });
    const code = (await $("binding").innerText()).replaceAll(" ", "");
    assert(/^[A-F0-9]{8}$/.test(code));
    assert.equal(await local("bind " + code), "linked");
    await tap("retry");
    await $("shell").waitFor({ state: "visible" });

    const processes = async () => JSON.parse(await local("processes"));
    const noOverflow = async (selector) => {
      const extra = await p.locator(selector).evaluate((node) => node.scrollWidth - node.clientWidth);
      assert(extra <= 1, selector + " horizontal overflow: " + extra);
    };
    const close = async () => {
      await tap("centerClose");
      await $("center").waitFor({ state: "hidden" });
    };
    await tap("create");
    await p.waitForFunction(
      (host) => document.querySelector("#mode").innerText === host,
      hostLabel.toUpperCase(),
    );
    await type(en ? "/rename Export review" : "/rename 导出复核");
    await p.getByRole("heading", { name: en ? "Export review" : "导出复核" }).waitFor();
    await type("选择导出格式");
    await $("questionDialog").waitFor();
    await tap("questionClose");
    await tap("openInfo");
    await tap("healthInfo");
    await tap("viewResources");
    await p.locator('.process-line[data-state="waiting"]').waitFor();
    assert(await $("releaseIdle").isDisabled());
    await capture("waiting");
    await close();
    await tap("questionOpen");
    await $("questionChoices").getByText("表格", { exact: true }).tap();
    await tap("questionSend");
    await $("entries").getByText("收到选择：表格", { exact: false }).last().waitFor();
    await idle();
    await p.waitForTimeout(1300);
    await type("/progress");
    await $("traceCalls")
      .getByText(en ? "Acknowledged by OMP" : "OMP 已确认收到", { exact: true })
      .waitFor();
    await capture("progress");
    await tap("traceClose");
    await type("/tasks");
    await tap("mobileHistory");
    await $("station").locator("[data-record]").first().tap();
    await p.locator('[data-milestone="finished"]').waitFor();
    const steps = await p
      .locator("[data-milestone]")
      .evaluateAll((list) => list.map((x) => x.dataset.milestone));
    for (const step of ["submitted", "received", "echo", "started", "waiting", "resumed", "finished"])
      assert.equal(steps.filter((x) => x === step).length, 1, step + " " + steps);
    await noOverflow(".receipt-history");
    await $("toast").waitFor({ state: "hidden" });
    await capture("record");
    await p.keyboard.press("Escape");
    await $("station").waitFor({ state: "hidden" });
    await type("仅用于断线验证");
    await $("progress").waitFor();
    // Hold the network down through retries. Waking must dismiss the
    // backoff without sending a second copy of the user's instruction.
    await p.context().setOffline(true);
    await p.waitForTimeout(1800);
    await p.context().setOffline(false);
    await $("entries").getByText("最后比对原始文件", { exact: false }).last().waitFor();
    await idle();
    assert.equal((await counts()).turns, 3);
    await type("/health");
    await $("statusLines")
      .getByText(en ? "Native OMP" : "原生 OMP")
      .waitFor();
    await capture("diagnostics");
    await tap("copyDiagnostics");
    const copied = await p.evaluate(() => window.lastCopy);
    assert.match(copied, /interruptions=1\b/);
    assert.match(copied, /last_recovery_s_ago=\d+/);
    assert.doesNotMatch(copied, /\/Users\/|127\.0|\.test|sample-check|private-search|断线|表格|输出|@/);
    await capture("reconnected");
    await close();
    await type("/resources");
    await $("releaseIdle").waitFor();
    assert(await $("releaseIdle").isDisabled());
    await p.locator(".idle-options button").nth(1).tap();
    await p.locator(".resource-confirm").tap();
    await p.locator('.idle-options button[aria-pressed="true"]').filter({ hasText: "15" }).waitFor();
    await close();
    await type(en ? "/new Current project" : "/new 当前项目");
    await p.getByRole("heading", { name: en ? "Current project" : "当前项目" }).waitFor();
    await idle();
    await type("/resources");
    await p.locator("#releaseIdle:enabled").waitFor();
    const before = await processes();
    assert.deepEqual(before, { panes: 2, alive: 2, seen: 2 });
    const confirmExit = async () => {
      const proof = JSON.parse(await local("release-proof"));
      assert.equal(proof.panes, 1);
      assert.equal(proof.active, 1);
      assert.equal(proof.gone + proof.awaitingReap, 1);
      assert.equal(proof.unlocked, 1);
      if (proof.awaitingReap)
        console.log(label, "Linux confirmed same defunct child, no resident pages, pane or write lease");
    };
    assert.equal(await p.locator(".process-line").count(), 2);
    assert.match(await $("resourceBody").innerText(), /MiB|GiB/);
    await p.emulateMedia({ colorScheme: "dark" });
    await capture("phone");
    await p.setViewportSize({ width: 320, height: 568 });
    await noOverflow("#centerContent");
    await capture("compact");
    await p.setViewportSize({ width: 951, height: 669 });
    await p.emulateMedia({ colorScheme: "dark" });
    await noOverflow("#centerContent");
    await capture("wide");
    await tap("releaseIdle");
    assert.equal(await p.locator(".release-list li").count(), 1);
    await p.locator(".release-buttons button").first().tap();
    assert.deepEqual(await processes(), before);
    await tap("releaseIdle");
    await capture("confirm");
    await p.locator(".resource-confirm").tap();
    await $("resourceStatus")
      .getByText(en ? "Released 1" : "已释放 1", { exact: false })
      .waitFor({ timeout: 45000 });
    await p.locator("#releaseIdle:disabled").waitFor();
    await confirmExit();
    assert.equal(await $("name").textContent(), en ? "Current project" : "当前项目");
    assert.equal((await counts()).turns, 3);
    await close();
    await p.reload();
    await $("shell").waitFor();
    await type("/recover");
    await $("station").locator("[data-record]").last().tap();
    await p.locator('[data-milestone="resumed"]').waitFor();
    await confirmExit();
    await p.keyboard.press("Escape");
    await $("station").waitFor({ state: "hidden" });
    await type("/close");
    await $("detachOnly").waitFor();
    await tap("confirmLeave");
    await p.waitForFunction(() => document.getElementById("name").textContent === "OMP Pocket");
    // Once the last managed window closes, require every original PID
    // to disappear, including any pending child of the shared tmux server.
    let exited = await processes();
    for (let n = 0; exited.alive && n < 25; n++) {
      await p.waitForTimeout(200);
      exited = await processes();
    }
    assert.deepEqual(exited, { panes: 0, alive: 0, seen: 2 });
    assert.deepEqual(JSON.parse(await local("release-proof")), {
      panes: 0,
      active: 0,
      gone: 2,
      awaitingReap: 0,
      unlocked: 2,
    });
    assert.equal((await counts()).turns, 3);
    console.log(label, "PASS both managed PIDs gone and both write leases released");
    assert.deepEqual(errors, []);
    console.log(
      label,
      "PASS pending input protected, timestamped receipts survive reload, offline retry without replay, local diagnostics, idle policy and one verified exit",
    );
  } catch (e) {
    await capture("error");
    console.log(label, "page errors", errors.slice(0, 4));
    throw e;
  } finally {
    await b.close();
    if (child.exitCode === null) {
      child.stdin.write("stop\n");
      await once(child, "exit");
    }
    rl.close();
  }
}
