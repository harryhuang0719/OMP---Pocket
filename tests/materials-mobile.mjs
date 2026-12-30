// Real signed browser, local responder and generated documents only.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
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
    tab.on("pageerror", (e) => errors.push(e.name + " " + e.message));
    tab.on("response", (r) => {
      if (r.status() === 429) errors.push("unexpected request limit");
    });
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
    // Exercise the success path without requiring an Apple account or putting
    // anything in a runner's real iCloud Drive.
    p = await browser.newPage({
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
      locale: "en-US",
      colorScheme: "light",
      offline: true,
    });
    p.setDefaultTimeout(8000);
    p.on("pageerror", (e) => errors.push(e.name));
    p.on("request", (r) => {
      if (!/^(data|file|blob):/.test(r.url())) errors.push("unexpected demo network");
    });
    await p.goto(pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal");
    await issue("/materials");
    await p.locator("#projectList .preview-entry").first().tap();
    await tap("materialIntake");
    await $("intakeNext").waitFor();
    const offline = $("materialsPane");
    await offline.getByRole("button", { name: "Select Handover.csv", exact: true }).tap();
    await shot("narrow-incoming");
    await offline.getByRole("button", { name: "Download and preview Client note.txt", exact: true }).tap();
    await offline.getByText("Confirm the revised dates.", { exact: false }).first().waitFor();
    await shot("narrow-before");
    assert(await $("intakeSelect").isEnabled());
    await tap("intakeSelect");
    await $("intakeNext").waitFor();
    assert.match(await $("intakeNext").innerText(), /2/);
    assert.equal(await offline.locator(".cloud-waiting").count(), 0);
    await tap("projectBack");
    await $("materialList").waitFor();
    assert.equal(await p.locator("#materialList .mat-row").count(), 1);
    assert.deepEqual(errors, []);
    await p.close();
    console.log(
      name,
      "PASS offline download, pending file preview, two retained selections, no filing or external request",
    );
    origin = (await initial)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    p = await pair();

    await local("project-add");
    const cloud = process.platform === "darwin";
    if (cloud) {
      assert.equal(await local("intake-samples"), "fixture-intake");
      assert.equal(await local("intake-stub"), "stub");
    }
    const show = async () => {
      await tap("projectHome");
      await $("projectList").getByText("数据导入", { exact: true }).tap();
      await tap("projectMaterials");
      await $("materialList").waitFor();
    };
    if (cloud) {
      await issue("/home");
      const pending = $("station")
        .getByText(/iCloud 待归档.*3/)
        .first();
      await pending.waitFor();
      assert(!(await $("station").innerText()).includes("管理层纪要.txt"));
      assert(!(await $("station").innerText()).includes("季度更新.xlsx"));
      assert.match(await $("station").innerText(), /1 份待下载到 Mac/);
      await shot("pending");
      await pending.tap();
      await $("projectList").getByText("数据导入", { exact: true }).tap();
      await $("intakeNext").waitFor();
      const panel = $("materialsPane");
      assert(await $("intakeNext").isDisabled());
      await panel.getByRole("button", { name: "选取 管理层纪要.txt", exact: true }).tap();
      await shot("placeholder");
      await panel.getByRole("button", { name: "下载并预览 季度更新.xlsx", exact: true }).tap();
      // The sparse test file is local and deliberately not an iCloud item.
      // A failed native request must leave no submission and permit refresh.
      await panel.getByText(/Mac 未能下载/).waitFor();
      await shot("offline-intake");
      assert.equal(await local("intake-ready"), "ready");
      await panel.getByRole("button", { name: "刷新收件夹", exact: true }).tap();
      assert.equal(
        await panel
          .getByRole("button", { name: "选取 管理层纪要.txt", exact: true })
          .getAttribute("aria-pressed"),
        "true",
      );
      await panel.getByRole("button", { name: "预览 季度更新.xlsx", exact: true }).tap();
      await panel.locator(".sheet-grid").getByText("42", { exact: true }).waitFor();
      await shot("incoming-xlsx");
      await panel.locator(".mat-pages select").selectOption("1");
      await panel.locator(".sheet-grid").getByText("93", { exact: true }).waitFor();
      await tap("intakeSelect");
      await $("intakeNext").waitFor();
      assert.match(await $("intakeNext").innerText(), /2/);
      assert.equal((await counts()).native, 0);
      assert.equal((await counts()).turns, 0);
      await shot("prior-to-filing");
      await tap("projectBack");
      await $("materialList").waitFor();
      assert.equal(await p.locator("#materialList .mat-row").count(), 0);
      console.log(
        name,
        "PASS cloud placeholder counted, safe retry, verified two-sheet XLSX preview and preserved selections before filing",
      );
    } else await show();
    const pane = $("materialsPane");
    const entries = p.locator("#materialList .mat-row");
    const add = async (body, filename = "经营表.csv") => {
      await $("materialPicker").setInputFiles({
        name: filename,
        mimeType: "text/csv",
        buffer: Buffer.from(body),
      });
      await $("materialSave").waitFor();
    };
    const save = async () => {
      await tap("materialSave");
      await $("materialList").waitFor();
    };
    await shot("empty");
    assert.equal((await counts()).native, 0);
    await tap("materialText");
    await $("materialExcerpt").fill("收入按客户验收计算，不含仅签约的订单。");
    await pane.locator('input[placeholder*="标题"]').fill("聊天摘录 · 确认口径");
    await $("materialNote").fill("周二电话后补充");
    await save();
    assert.equal(await entries.count(), 1);
    await add("年份,销售额,备注\n2025,5,签约\n");
    await save();
    await add("年份,销售额,备注\n2025,5,签约\n", "重复副本.csv");
    await $("materialNote").fill("邮件附件");
    await save();
    assert.equal(await entries.count(), 2);
    assert.match(await pane.innerText(), /重复内容/);
    if (cloud) {
      await tap("materialIntake");
      await $("intakeNext").waitFor();
      await shot("icloud");
      await pane.getByRole("button", { name: "预览 经营表.csv", exact: true }).tap();
      await pane.locator(".sheet-grid").getByText("验收", { exact: true }).waitFor();
      await tap("intakeSelect");
      await tap("intakeNext");
    } else await add("年份,口径,备注\n2025,验收,待核实\n");
    assert(await $("materialSave").isDisabled());
    await pane.locator(".mat-version").selectOption("version");
    await $("materialNote").fill("公司补发 · 以验收为准");
    await $("materialNote").blur();
    await shot("conflict");
    await save();
    assert.equal(await entries.count(), 2);
    await pane.locator(".mat-filter").selectOption("all");
    assert.equal(await entries.count(), 3);
    await entries.first().locator(".mat-open").tap();
    await pane.getByText("验收", { exact: true }).waitFor();
    await pane.locator(".mat-history summary").tap();
    await shot("preview");
    await tap("projectBack");
    await $("materialSearch").fill("邮件");
    assert.equal(await entries.count(), 1);
    await $("materialSearch").fill("");
    await $("materialSearch").blur();
    assert.equal((await counts()).turns, 0);
    assert.equal((await counts()).native, 0);
    console.log(
      name,
      "PASS real project library, excerpt, file import, dedup, version choice, search and preview, zero agents",
    );
    for (const [w, h] of [
      [320, 568],
      [393, 852],
      [466, 678],
      [669, 951],
      [951, 669],
      [1024, 768],
      [844, 296],
    ]) {
      await p.setViewportSize({ width: w, height: h });
      await p.emulateMedia({ colorScheme: [320, 393, 669, 1024].includes(w) ? "light" : "dark" });
      await p.waitForTimeout(220);
      const measure = () =>
        pane.evaluate((b) => ({
          spill: b.scrollWidth - b.clientWidth,
          x: b.getBoundingClientRect().right,
          h: b.querySelector(".mat-list").clientHeight,
          y: b.getBoundingClientRect().bottom,
        }));
      const fits = (s) => s.spill < 2 && s.x <= w + 1 && s.h > 30 && s.y <= h + 1;
      // The page follows a new screen in its next frame. On a busy computer that takes longer.
      let state = await measure();
      for (let i = 0; i < 50 && !fits(state); i++) {
        await p.waitForTimeout(100);
        state = await measure();
      }
      await shot("shelf-" + w);
      assert(fits(state), JSON.stringify({ w, h, state }));
    }
    await p.setViewportSize({ width: 393, height: 852 });
    await tap("projectClose");
    await show();
    await entries.first().locator(".mat-check").tap();
    await entries.last().locator(".mat-check").tap();
    await shot("selected");
    await tap("materialUse");
    await $("materialStart").waitFor();
    assert.equal((await counts()).native, 0);
    await tap("materialStart");
    await $("fileChips")
      .getByText(/经营表/)
      .waitFor({ timeout: 32000 });
    await shot("draft");
    assert.equal((await counts()).native, 1);
    assert.equal((await counts()).turns, 0);
    await issue("只回复收到这两份材料");
    await $("entries")
      .getByText(/只回复收到这两份材料/)
      .first()
      .waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 1);
    assert.equal(await $("fileChips").locator("button").count(), 0);
    await issue("/materials");
    await $("materialList").waitFor();
    await pane.locator(".mat-filter").selectOption("new");
    assert.equal(await entries.count(), 0);
    await pane.locator(".mat-filter").selectOption("recent");
    await entries.first().locator(".mat-check").tap();
    await tap("materialUse");
    await pane.locator("[data-room]").first().tap();
    await $("fileChips")
      .getByText(/经营表/)
      .waitFor();
    assert.equal((await counts()).native, 1);
    assert.equal((await counts()).turns, 1);
    await $("fileChips").locator("button").first().tap();
    await issue("/materials");
    await $("materialList").waitFor();
    await entries.first().locator(".mat-check").tap();
    await pane.getByRole("button", { name: "移除", exact: true }).tap();
    await pane.getByRole("button", { name: /确认移除/ }).tap();
    await $("materialList").waitFor();
    assert.match(await entries.first().innerText(), /邮件附件/);
    await p.setViewportSize({ width: 320, height: 568 });
    const repeated =
      "Revenue-by-region-amended-for-board-review-after-quarter-end-FY2026-updated-forecast.csv";
    for (const [value, rule, note] of [
      ["original", "", "总部"],
      ["adjusted", "version", "总部 · 更新"],
      ["regional", "separate", "区域"],
      ["regional", "", ""],
    ]) {
      await add(value, repeated);
      if (await pane.locator(".mat-version").count())
        await pane.locator(".mat-version").selectOption(rule || "separate");
      await $("materialNote").fill(note);
      await save();
    }
    const matches = entries.filter({ hasText: repeated });
    assert.equal(await matches.count(), 2);
    assert(!(await matches.first().innerText()).includes("区域"));
    for (const file of await matches.all()) {
      assert(
        await file
          .locator(".mat-rev")
          .evaluate((e) => e.offsetWidth >= e.scrollWidth && e.getBoundingClientRect().right <= 320),
      );
      await file.locator(".mat-check").tap();
    }
    assert.notEqual(
      await matches.first().locator(".mat-check").getAttribute("aria-label"),
      await matches.last().locator(".mat-check").getAttribute("aria-label"),
    );
    await shot("same-name");
    await pane.getByRole("button", { name: "移除", exact: true }).tap();
    await shot("disambiguate");
    await pane.getByRole("button", { name: "取消", exact: true }).tap();
    await tap("materialUse");
    await pane.locator("[data-room]").first().waitFor();
    await shot("choose-session");
    await pane.locator("[data-room]").first().tap();
    await $("fileChips").locator(".mat-chip-version").first().waitFor();
    assert(
      await $("fileChips")
        .locator(".mat-chip-version")
        .evaluateAll(
          (items) =>
            items.length === 2 &&
            items.every((i) => i.offsetWidth >= i.scrollWidth) &&
            items.some((i) => i.innerText.startsWith("v2")),
        ),
    );
    await shot("version-draft");
    for (const i of [1, 2]) await $("fileChips").locator("button").first().tap();
    await issue("/materials");
    await $("materialList").waitFor();
    await p.setViewportSize({ width: 393, height: 852 });
    // More chunks than the host allows in a one-second burst. A fast local
    // upload must keep the panel, control epoch and session intact.
    const large = "batch-input.csv";
    await add(Buffer.alloc(10 * 1024 * 1024, 65), large);
    await save();
    assert.equal(await entries.filter({ hasText: large }).count(), 1);
    assert.equal((await counts()).turns, 1);
    assert.equal((await counts()).native, 1);
    assert.deepEqual(errors, []);
    console.log(name, "PASS 10 MiB import without rate limit or extra turn");
    // The selection of one device is not on the other, and stays where it was made.
    const chosen = () => p.locator('#materialList .mat-check[aria-pressed="true"]').count(),
      first = p;
    if (!(await chosen())) await entries.filter({ hasText: large }).locator(".mat-check").tap();
    assert.equal(await chosen(), 1);
    p = await pair(true);
    await $("entries").waitFor();
    await issue("/materials");
    await $("projectList").getByText("数据导入", { exact: true }).or($("materialList")).first().waitFor();
    if (!(await $("materialList").isVisible()))
      await $("projectList").getByText("数据导入", { exact: true }).tap();
    await p.locator("#materialList .mat-row").filter({ hasText: large }).waitFor();
    assert.equal(await chosen(), 0);
    p = first;
    assert.equal(await chosen(), 1);
    assert.equal((await counts()).turns, 1);
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS 7 viewports, explicit draft, 1 native send, reuse, removal, privacy between devices",
    );
  } catch (e) {
    if (p) {
      await shot("failure");
      console.log(
        name,
        "Synthetic only",
        await p.evaluate(() => [
          document.querySelector("dialog[open]")?.id,
          document.getElementById("projectError")?.textContent,
          document.getElementById("materialsPane")?.textContent?.slice(-186),
          document.getElementById("toast")?.textContent,
          document.getElementById("clientOut")?.textContent?.slice(-150),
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
