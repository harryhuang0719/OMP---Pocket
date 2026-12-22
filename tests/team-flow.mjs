import assert from "node:assert/strict";

// Uses the same signed HTTPS test origins and the real session service as station.mjs.
export async function assignmentFlow({ name, p, send, local, pair, phone, shot, go }) {
  const station = p.locator("#station");
  const $ = (s) => station.locator(s);
  const input = p.locator("#input");
  const sendCounts = async () =>
    Object.fromEntries(Object.entries((await local("state home")).records).map(([k, v]) => [k, v.length]));
  const network = async (status) => {
    await local(status + " home");
    await p.evaluate((value) => window.dispatchEvent(new Event(value)), status);
  };
  const start = async () => $(".team-line[data-kind=start]").tap();
  const enter = async () => {
    await send(p, "/agents");
    await $("[data-team=list] .team-line[data-kind=start]").waitFor();
  };
  const mode = async (native) =>
    $(".team-mode button")
      .nth(native ? 0 : 1)
      .tap();
  const set = async (selector, title) => {
    const option = await $(selector)
      .locator("option")
      .filter({ hasText: title })
      .first()
      .getAttribute("value");
    assert(option);
    await $(selector).selectOption(option);
  };
  const preview = async () => {
    await $(".team-footer .primary").tap();
    await $("[data-commit]").waitFor();
  };
  const commit = () => $("[data-commit]").tap();
  const plan = async (partial = false) => {
    await start();
    await mode(false);
    await $("input.team-text").fill(partial ? "Network rehearsal" : "Receipt review");
    await $('textarea[aria-label="Shared goal"]').fill(
      partial ? "Double check the report" : "Check the import report",
    );
    await $('textarea[aria-label="Instructions 1"]').fill("Count the rows.");
    await $('textarea[aria-label="Instructions 2"]').fill("Review totals.");
    if (partial) {
      await station.getByRole("button", { name: "Add a role", exact: true }).tap();
      await $('textarea[aria-label="Instructions 3"]').fill("Report failures.");
    }
    for (const i of [1, 2]) await $('[data-slot="' + i + '"]').selectOption("");
    const role = $('select[aria-label="Role 1"]');
    await role.focus();
    const roleNode = await role.elementHandle();
    await role.selectOption("test");
    assert(await roleNode.evaluate((el) => el.isConnected), "do not replace a native iOS picker");
    assert(await role.evaluate((el) => document.activeElement === el));
    await role.selectOption("research");
    await $('[data-slot="1"]').focus();
    const node = await $('[data-slot="1"]').elementHandle();
    await set('[data-slot="1"]', "Studio build");
    assert(await node.evaluate((el) => el.isConnected), "keep the destination select mounted");
    assert(await $('[data-slot="2"] option').filter({ hasText: "Studio build" }).isDisabled());
    await $('[data-slot="1"]').selectOption("");
    assert(await $('[data-slot="2"] option').filter({ hasText: "Studio build" }).isEnabled());
    await set('[data-slot="1"]', "Studio build");
    assert(await $('[data-slot="1"]').evaluate((el) => document.activeElement === el));
    await set('[data-slot="2"]', "Check results");
    if (partial) await set('[data-slot="3"]', "Lead");
  };
  const empty = { "Studio build": 0, "Check results": 0, Lead: 0, "Private viewer": 0 };
  try {
    await enter();
    assert.doesNotMatch(await station.innerText(), /Private viewer/);
    await local("delegates home start");
    await $(".team-agent[data-state=running]").waitFor({ timeout: 13000 });
    assert.match(await $(".team-agents").first().innerText(), /Review 2/);
    assert.doesNotMatch(await station.innerText(), /NEVER_DISPLAY|private-task/);
    await shot(p, "delegates");
    await local("delegates home stop");
    await $(".team-agent[data-state=running]").waitFor({ state: "detached", timeout: 13000 });
    assert.equal(await $(".team-agent[data-state=completed]").count(), 2);
    await start();
    await mode(true);
    await set('select[aria-label="Main session"]', "Lead");
    await $('textarea[aria-label="Shared goal"]').fill("Compare the results");
    await preview();
    assert.match(await $(".team-preview pre").innerText(), /task tool/);
    await commit();
    await station.waitFor({ state: "hidden" });
    assert.match(await input.inputValue(), /Compare the results[\s\S]+Research[\s\S]+Review/);
    assert.deepEqual(await sendCounts(), empty);
    await input.fill("");
    console.log(name, "PASS scoped agent progress and one-session draft without dispatch");

    await enter();
    await plan();
    await shot(p, "select");
    await preview();
    await network("offline");
    await station.getByText(/plan is still/).waitFor();
    assert.equal(await $("[data-commit]").count(), 0);
    await network("online");
    await $(".team-footer .primary").waitFor({ timeout: 17500 });
    assert.equal(await $('textarea[aria-label="Shared goal"]').inputValue(), "Check the import report");
    assert.equal(await $("input.team-text").inputValue(), "Receipt review");
    await shot(p, "reconnect");
    await preview();
    await local("change home");
    await commit();
    await $(".team-line[data-kind=start]").filter({ hasText: "Resume plan" }).waitFor();
    assert.deepEqual(await sendCounts(), empty);
    await start();
    await preview();
    assert.match(await $(".team-preview pre").first().innerText(), /Count the rows/);
    assert.doesNotMatch(await $(".team-preview pre").first().innerText(), /Review totals/);
    // Lose the request before the service gets any bytes. No receipts
    // can be claimed and the client must not issue a replacement request.
    const missing = await $("[data-commit]").getAttribute("data-commit");
    await local("offline home");
    await commit();
    await $('[data-team="unclear"]').waitFor();
    await network("online");
    await station.getByRole("button", { name: "Checked, back to Team" }).waitFor({ timeout: 17500 });
    assert((await station.innerText()).includes(missing.slice(0, 8)));
    assert.deepEqual(await sendCounts(), empty);
    await shot(p, "missing");
    await station.getByRole("button", { name: "Checked, back to Team" }).tap();
    await plan();
    await preview();
    assert.notEqual(await $("[data-commit]").getAttribute("data-commit"), missing);
    await shot(p, "confirm");
    await local("lose home");
    const droppedTx = await $("[data-commit]").getAttribute("data-commit");
    await $("[data-commit]").evaluate((b) => {
      b.click();
      b.click();
    });
    // Simulate a lost *response*. Wait until the host has processed the request;
    // cutting before that point tests a different (legitimately absent) receipt.
    for (let n = 0; n < 100 && !(await local("state home")).dropped; n++) await p.waitForTimeout(35);
    assert.equal((await local("state home")).dropped, 1);
    await network("offline");
    await station.getByText("Delivery unconfirmed", { exact: true }).waitFor();
    if (droppedTx) assert((await station.innerText()).includes(droppedTx.slice(0, 8)));
    assert.doesNotMatch(await station.innerText(), /No new dispatch/);
    await shot(p, "delivery-offline");
    await network("online");
    await $(".team-member .team-line[data-kind=finished]").nth(1).waitFor({ timeout: 19500 });
    const first = $(".team-member .team-line").first();
    await first.focus();
    await station.getByRole("button", { name: "Refresh", exact: true }).evaluate((el) => el.click());
    await $("[data-team=group][aria-busy=false]").waitFor();
    assert(await first.evaluate((el) => el === document.activeElement));
    console.log(name, "PASS reconnect plan, reconcile lost receipt and preserve keyboard focus");
    const counts = { ...empty, "Studio build": 1, "Check results": 1 };
    assert.deepEqual(await sendCounts(), counts);
    const { records: delivered, dropped } = await local("state home");
    assert.equal(dropped, 1, "a lost encrypted response must be reconciled with the matching receipt");
    assert.match(delivered["Studio build"][0], /Count the rows/);
    assert.doesNotMatch(delivered["Check results"][0], /Count the rows/);
    await shot(p, "receipts");
    await $("[data-team=group] .team-button.primary").tap();
    await $(".team-check input").nth(1).waitFor();
    assert.doesNotMatch(await station.innerText(), /prior answer|Studio sample/);
    assert.equal(await $(".team-check input:checked").count(), 0);
    for (const check of await $(".team-check input").all()) await check.check();
    await set("select.team-select", "Lead");
    await $("[data-team=summary] .team-button.primary").tap();
    await station.waitFor({ state: "hidden" });
    const draft = await input.inputValue();
    assert.match(draft, /Verified by Studio build/);
    assert.match(draft, /Verified by Check results/);
    assert.doesNotMatch(draft, /prior answer|Studio sample/);
    assert.deepEqual(await sendCounts(), counts);
    await input.fill("");
    console.log(name, "PASS stale review blocked, one dispatch per destination and verified reply draft");

    await send(p, "/team");
    await $(".team-button.back").tap();
    await plan(true);
    await preview();
    await local("interrupt home");
    await commit();
    await $(".team-member .team-line[data-kind=unsent]").waitFor({ timeout: 12000 });
    await $(".team-member .team-line[data-kind=uncertain]").waitFor();
    await shot(p, "incomplete");
    const partial = { ...empty, "Studio build": 2, "Check results": 2 };
    assert.deepEqual(await sendCounts(), partial);
    const observer = await phone(820, 1024);
    await pair(observer, "home", true);
    await go(observer, "team");
    await observer.locator("#station").getByText("Take control", { exact: true }).first().waitFor();
    assert.doesNotMatch(
      await observer.locator("#station").innerText(),
      /Network rehearsal|Receipt review|Check the import|prior answer/,
    );
    assert.deepEqual(await sendCounts(), partial);
    console.log(name, "PASS stop on uncertain send, no automatic retry and observer privacy");
  } catch (e) {
    console.error(name, (await station.innerText({ timeout: 1500 }).catch(() => "")).slice(0, 700));
    await shot(p, "failed-team").catch(() => {});
    throw e;
  }
}
