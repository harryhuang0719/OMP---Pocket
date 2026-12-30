// Project hub through signed disposable devices and a real OMP with the local echo fixture.
import { spawn } from "node:child_process";
import { runRound } from "./work-round.mjs";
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
    await p.setViewportSize({ width: 393, height: 852 });
    const hub = $("projectHub"),
      needs = hub.locator('[data-state="question"]');
    const find = (title) => hub.locator(".hub-project").filter({ hasText: title });
    const home = async () => p.locator('#station button[data-tab="home"]').tap();
    const shortcut = p.locator("#station .hub-shortcut");
    const title = async (label) =>
      p.waitForFunction((v) => document.querySelector("#hubTitle")?.innerText === v, label);
    const refresh = async () => p.locator('#station .mc-header [aria-label="刷新"]').tap();
    const expectNoLaunch = async (native = 0, turns = 0) => {
      const values = await counts();
      assert.deepEqual([values.native, values.turns], [native, turns]);
    };
    if (process.argv.includes("--round")) {
      await runRound({ p, name, pair, issue, local, counts, shot });
      assert.deepEqual(errors, []);
      continue;
    }
    await tap("projectHome");
    await $("projectList").getByText("还没有项目").waitFor();
    await tap("projectClose");
    await issue("/hub");
    await hub.locator(".hub-cli").waitFor();
    await hub.locator(".hub-add").tap();
    await $("projectName").fill("设备验证");
    await tap("projectLaunch");
    await title("设备验证");
    await expectNoLaunch();
    await hub.locator(".hub-back").tap();
    assert.equal(await hub.locator(".hub-project").count(), 1);
    await local("project-add");
    await refresh();
    await find("数据导入").tap();
    await title("数据导入");
    await hub.locator(".hub-pin").tap();
    await hub.locator(".hub-shelf").tap();
    await tap("materialText");
    await $("materialExcerpt").fill("Only in the shelf");
    await $("materialsPane").locator('input[placeholder*="标题"]').fill("Temporary note");
    await tap("materialSave");
    await $("materialList").getByText("Temporary note", { exact: false }).first().waitFor();
    await tap("projectClose");
    await hub
      .locator(".hub-shelf")
      .getByText(/1 份材料/)
      .waitFor();
    await expectNoLaunch();
    await home();
    await shortcut.getByText("数据导入").waitFor();
    const pins = await p.evaluate(() =>
      Object.entries(localStorage)
        .filter(([k]) => k.includes("pocket-pinned-projects-v1"))
        .map(([, v]) => v),
    );
    assert.equal(pins.length, 1);
    assert.match(pins[0], /^\["[0-9a-f]{32}"\]$/);
    await shortcut.tap();
    await title("数据导入");
    await hub.locator(".hub-launch").tap();
    await $("projectTitle").fill("导入前复核");
    await expectNoLaunch();
    await tap("projectLaunch");
    await p.getByRole("heading", { name: "导入前复核", exact: true }).waitFor({ timeout: 42000 });
    await expectNoLaunch(1);
    console.log(name, "PASS no launch on creation, refresh, pin, material import or opening the preset");
    await issue("选择导出格式");
    await $("questionChoices").getByText("表格", { exact: true }).waitFor();
    await tap("questionClose");
    await $("input").fill("给本会话的草稿");
    await $("input").blur();
    await tap("openInfo");
    await tap("hubInfo");
    await title("数据导入");
    await needs.getByText(/请选择导出格式/).waitFor();
    assert(!(await hub.innerText()).includes("Temporary note"));
    await shot("question");
    await hub.locator(".hub-back").tap();
    await hub.locator("input[type=search]").fill("导入前复核");
    assert.equal(await hub.locator(".hub-project").count(), 1);
    await hub.locator("input[type=search]").press("Enter");
    await needs.getByText(/请选择导出格式/).waitFor();
    await hub.locator(".hub-match").waitFor();
    await p.setViewportSize({ width: 951, height: 669 });
    await find("数据导入").waitFor();
    await shot("two-pane");
    await hub.locator("input[type=search]").fill("");
    await find("设备验证").tap();
    await title("设备验证");
    assert.equal(await needs.count(), 0);
    assert(!(await hub.locator(".hub-detail").innerText()).includes("导入前复核"));
    await find("数据导入").tap();
    await needs.getByText(/请选择导出格式/).waitFor();
    await needs.tap();
    await $("questionChoices").getByText("表格", { exact: true }).tap();
    await tap("questionSend");
    await $("entries").getByText("收到选择：表格", { exact: false }).last().waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal(await $("input").inputValue(), "给本会话的草稿");
    await expectNoLaunch(1, 2);
    await issue("/hub 数据导入");
    await title("数据导入");
    await hub.locator('[data-lane="results"]').tap();
    const result = hub.locator('[data-state="finished"]').first();
    await result.waitFor();
    await shot("results");
    await hub.locator('[data-lane="sessions"]').tap();
    await hub.locator('[data-state="ready"]').first().tap();
    await tap("openInfo");
    await tap("exitRoom");
    await tap("confirmLeave");
    await p.waitForFunction(() => document.querySelector("#name").textContent === "OMP Pocket");
    await issue("/hub 数据导入");
    await title("数据导入");
    await hub.locator('[data-lane="sessions"]').tap();
    await hub.locator(".hub-saved").first().tap();
    await $("continueHistory").waitFor();
    await tap("dismissHistory");
    await hub.locator(".hub-saved").first().waitFor();
    await expectNoLaunch(0, 2);
    console.log(
      name,
      "PASS answer in place, drafts, two-pane search, receipts and no launch on saved preview",
    );
    const lastKey = await hub.locator(".hub-saved").first().getAttribute("data-hub-record");
    assert(lastKey);
    await p.setViewportSize({ width: 393, height: 728 });
    assert.equal(await local("project-history"), "fixture-project-history");
    await refresh();
    const showMore = hub.getByText("查看更多", { exact: true });
    await showMore.tap();
    const oldRow = hub.locator('[data-hub-record="' + lastKey + '"]');
    await oldRow.scrollIntoViewIfNeeded();
    const location = await hub.locator(".hub-body").evaluate((el) => el.scrollTop);
    assert(location > 450);
    await oldRow.tap();
    await $("continueHistory").waitFor();
    await expectNoLaunch(0, 2);
    await tap("continueHistory");
    await p.locator(".path-session [data-return]").waitFor({ timeout: 45000 });
    await expectNoLaunch(1, 2);
    await p.locator(".path-session [data-return]").tap();
    await p.waitForFunction(
      () =>
        document.querySelectorAll("#projectHub .hub-saved").length === 38 &&
        document.querySelector("#projectHub .hub-body")?.scrollTop > 440,
    );
    await hub.locator('[data-lane="sessions"][aria-pressed=true]').waitFor();
    await p.waitForTimeout(310);
    const returned = await hub.locator(".hub-body").evaluate((el) => el.scrollTop);
    assert(Math.abs(returned - location) < 140, JSON.stringify({ location, returned }));
    await shot("long-return");
    console.log(
      name,
      "PASS expanded history stays near its original row after explicit resume",
      Math.round(location),
      Math.round(returned),
    );
    await hub.locator("[data-state=ready]").first().tap();
    await tap("openInfo");
    await tap("exitRoom");
    await tap("confirmLeave");
    await p.waitForFunction(() => document.querySelector("#name").textContent === "OMP Pocket");
    await p.setViewportSize({ width: 951, height: 669 });
    await issue("/hub 数据导入");
    await title("数据导入");
    await local("project-remove");
    await refresh();
    await find("数据导入").waitFor({ state: "detached" });
    await title("设备验证");
    await home();
    await shortcut.waitFor({ state: "detached" });
    await p.locator("#station .hub-entry:visible").first().tap();
    await find("设备验证").waitFor();
    const second = await pair(true);
    // The list of projects is the one of the computer, on every device.
    await second.locator("#openInfo").tap();
    await second.locator("#homeInfo").tap();
    await second.locator("#station .hub-entry:visible").first().tap();
    await second.locator("#station .hub-project").filter({ hasText: "设备验证" }).waitFor();
    await find("设备验证").waitFor();
    await expectNoLaunch(0, 2);
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS project removal erases stale membership and titles, a second device sees the same projects",
    );
  } catch (e) {
    if (p) {
      await shot("failure");
      console.log(
        "station",
        await $("station")
          .innerText()
          .then((x) => x.slice(0, 340)),
      );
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
