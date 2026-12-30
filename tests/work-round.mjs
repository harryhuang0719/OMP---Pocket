// Exercise navigation with two rooms under one registered directory, a
// question outside the project, and two separately paired controllers.
import assert from "node:assert/strict";
export async function runRound({ p, name, pair, issue, local, counts, shot }) {
  const $ = (s) => p.locator(s);
  const tap = async (s) => $(s).tap();
  const hub = $("#projectHub");
  const openList = async () => {
    await issue("/hub 数据导入");
    await hub.locator('[data-lane="sessions"]').tap();
  };
  const launch = async (alias) => {
    await issue("/hub 数据导入");
    await hub.locator(".hub-launch").tap();
    await $("#projectTitle").fill(alias);
    await $("#projectTitle").blur();
    await tap("#projectLaunch");
    await p.getByRole("heading", { name: alias, exact: true }).waitFor({ timeout: 45000 });
  };
  const prompt = async (input) => {
    await issue(input);
    await $("#questionTitle")
      .filter({ hasText: /项目标题|导出格式/ })
      .waitFor();
    await tap("#questionClose");
  };
  const path = $(".work-path:visible");
  const q1 = hub.locator(".mc-row[data-state=question]").filter({ hasText: "核对一" });
  const q2 = hub.locator(".mc-row[data-state=question]").filter({ hasText: "核对二" });
  const answer = $("#questionText");
  const input = $("#input");
  const back = async () => path.locator("[data-return]").tap();
  const expectCounts = async (n) => {
    const state = await counts();
    assert.deepEqual([state.native, state.turns], [3, n]);
  };
  assert.equal(await local("project-add"), "fixture-project-add");
  await launch("核对一");
  await prompt("补充项目标题");
  await launch("核对二");
  await prompt("选择导出格式");
  await issue("/new 其他项目");
  await p.getByRole("heading", { name: "其他项目", exact: true }).waitFor({ timeout: 45000 });
  await prompt("补充项目标题");
  await openList();
  await q1.waitFor();
  await q2.waitFor();
  await expectCounts(3);
  assert.equal(await hub.locator(".mc-row[data-state=question]").count(), 2);
  await q1.tap();
  await answer.fill("复核稿");
  await p.setViewportSize({ width: 951, height: 669 });
  assert.equal(await path.locator(".path-count").textContent(), "1");
  await shot("held-draft");
  const step = path.locator("[data-step]");
  // A composition cannot be abandoned by a navigation tap.
  await answer.dispatchEvent("compositionstart");
  await step.evaluate((b) => b.click());
  await p.waitForTimeout(340);
  await answer.dispatchEvent("compositionend");
  assert.equal(await answer.inputValue(), "复核稿");
  // A late read must yield to resumed typing even if the page stayed online.
  const requested = await step.evaluate((b) => {
    b.click();
    const busy = b.getAttribute("aria-busy") === "true";
    const editor = document.getElementById("questionText");
    editor.value = "继续编辑";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    return busy;
  });
  assert(requested);
  await p.locator('.path-question .path-next[aria-busy="false"]').waitFor();
  assert.equal(await answer.inputValue(), "继续编辑");
  await answer.fill("复核稿");
  await step.evaluate((b) => {
    b.click();
    b.click();
  });
  await $("#questionChoices").getByText("表格", { exact: true }).tap();
  await expectCounts(3);
  assert.equal(await $("#name").innerText(), "核对二");
  assert.equal(await path.locator("[data-step]:visible").count(), 0);
  await back();
  await q1.waitFor();
  await hub.locator('[data-lane="sessions"][aria-pressed=true]').waitFor();
  await q1.tap();
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "复核稿");
  await tap("#questionSend");
  await $("#entries")
    .getByText(/收到标题：复核稿/)
    .first()
    .waitFor();
  await $("#busyActions").waitFor({ state: "hidden" });
  await expectCounts(4);
  await issue("/next");
  await $("#questionChoices").getByText("表格", { exact: true }).waitFor();
  assert.equal(await $('#questionChoices [aria-pressed="true"]').count(), 1);
  await expectCounts(4);
  await tap("#questionSend");
  await $("#entries")
    .getByText(/收到选择：表格/)
    .first()
    .waitFor();
  await $("#busyActions").waitFor({ state: "hidden" });
  await expectCounts(5);
  await back();
  await hub.locator('[data-lane="sessions"][aria-pressed=true]').waitFor();
  assert.equal(await hub.locator(".mc-row[data-state=question]").count(), 0);
  console.log(
    name,
    "PASS signed round, project and lane boundary, IME, double tap, /next, two preserved answers and two explicit submissions",
  );
  // Start one more independent question. Whether a result is still marked
  // unread depends on how soon the reader saw its original reply.
  await hub.locator('.mc-row[data-state="ready"]').filter({ hasText: "核对一" }).first().tap();
  await prompt("选择导出格式");
  await expectCounts(6);
  await issue("/home");
  await tap('[data-mode="actions"]');
  await p.waitForFunction(
    () => document.querySelectorAll('#station .mc-row[data-state="question"]').length === 2,
  );
  await $('#station .mc-row[data-state="question"]').filter({ hasText: "其他项目" }).first().tap();
  await answer.fill("留在这台设备");
  await back();
  await $('#station [data-mode="actions"][aria-pressed="true"]').waitFor();
  await $('#station .mc-row[data-state="question"]').filter({ hasText: "其他项目" }).first().tap();
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "留在这台设备");
  await tap("#questionClose");
  await input.fill("一条未发送的草稿");
  await input.blur();
  await path.locator("[data-step]").waitFor();
  const second = await pair(true);
  // The other device works in the same place. What is not sent yet stays on this one.
  const typed = () =>
    second.evaluate(() =>
      [...document.querySelectorAll("textarea, input")].map((field) => field.value).join("\n"),
    );
  // It can answer what OMP asks as well. The owner leaves that for later.
  await second.locator("#questionClose").waitFor();
  assert.doesNotMatch(await typed(), /留在这台设备|一条未发送的草稿/);
  await second.locator("#questionClose").tap();
  // The narrow page has no rail. There the task center opens by its command.
  await second.locator("#input").fill("/tasks");
  await second.locator("#send").tap();
  await second.locator("#devicesHere").filter({ hasText: "2 台设备已连接" }).waitFor();
  assert.doesNotMatch(
    (await second.locator("body").innerText()) + (await typed()),
    /留在这台设备|一条未发送的草稿/,
  );
  await path.locator("[data-step]").waitFor();
  assert.equal(await input.inputValue(), "一条未发送的草稿");
  await expectCounts(6);
  console.log(name, "PASS a second device leaves the path and the drafts of the first as they are");
}
