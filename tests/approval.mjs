// Signed synthetic browsers share a throwaway project, never the operator's desktop.
import assert from "node:assert/strict";

async function sealed(p, expected = 1) {
  const result = await p.evaluate(async () => {
    const db = await new Promise((ok, no) => {
      const r = indexedDB.open("omp-pocket-local");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    try {
      const tx = db.transaction("keys", "readonly"),
        s = tx.objectStore("keys");
      const request = (r) =>
        new Promise((ok, no) => {
          r.onsuccess = () => ok(r.result);
          r.onerror = () => no(r.error);
        });
      const [keys, entries, key] = await Promise.all([
        request(s.getAllKeys()),
        request(s.getAll()),
        request(s.get("review-key-v1")),
      ]);
      const revisions = [];
      for (const [i, id] of keys.entries())
        if (String(id).startsWith("review-v1:")) {
          const row = entries[i];
          if (
            !/^review-v1:[\da-f]{64}$/.test(id) ||
            row.iv?.byteLength !== 12 ||
            !(row.body instanceof ArrayBuffer) ||
            row.body.byteLength < 55 ||
            Object.keys(row).sort().join() !== "body,iv,revision,until" ||
            row.until < Date.now() ||
            row.until > Date.now() + 86400050
          )
            throw Error("review envelope");
          revisions.push(row.revision);
        }
      return {
        revisions,
        hidden: !key?.extractable,
        clear: !["未发的验收备注", "Review.pdf", "压缩标题"].some(
          (x) => JSON.stringify(localStorage).includes(x) || JSON.stringify(sessionStorage).includes(x),
        ),
      };
    } finally {
      db.close();
    }
  });
  assert(result.hidden && result.clear);
  assert.equal(result.revisions.length, expected);
  return result.revisions[0];
}
export async function approval({ name, p, origin, local, pair, counts, issue, shot, message, errors }) {
  const $ = (id) => p.locator("#" + id);
  const tap = (id) => $(id).tap();
  const visible = (id) => $(id).waitFor();
  const gone = (id) => $(id).waitFor({ state: "hidden" });
  const enabled = (id) => p.locator("#" + id + ":enabled").waitFor();
  const refresh = async () => {
    await p.reload();
    await visible("shell");
  };
  const openItem = async (i) => {
    // A catalog scan can start another read between separate Playwright calls.
    // Take the selection, readiness and label from the same rendered state.
    const snapshot = await p.waitForFunction((expected) => {
      const refresh = document.querySelector("#acceptRefresh:enabled");
      if (
        document.querySelector("#acceptJump")?.value !== String(expected) ||
        !refresh?.getClientRects().length ||
        getComputedStyle(refresh).visibility !== "visible"
      )
        return;
      return { text: document.querySelector("#acceptStatus").textContent };
    }, i);
    try {
      const { text } = await snapshot.jsonValue();
      assert.match(text, /同名新版|指定新版/, i + " " + text);
    } finally {
      await snapshot.dispose();
    }
  };
  const fillReason = async (text) => {
    await tap("acceptRedo");
    await $("acceptReason").fill(text);
    await tap("acceptRedo");
  };
  const latest = async () => {
    const req = JSON.parse(await local("review-request"));
    assert.equal(req.images, 0);
    assert(!/base64|review-v1:|data:image/.test(req.text));
    return req.text;
  };
  const body = message + "\n未发的验收备注，仅用于断线验证";
  await $("reviewMessage").fill(body);
  await p.waitForTimeout(300);
  await sealed(p);
  await refresh();
  await visible("reviewBar");
  await tap("reviewBuild");
  await visible("reviewMessage");
  assert.equal(await $("reviewMessage").inputValue(), body);
  assert.equal((await counts()).turns, 0);
  console.log(name, "PASS encrypted reload, original five sources, no sends");
  await tap("reviewPrimary");
  await gone("reviewDialog");
  await visible("acceptBar");
  const row = p.locator("#acceptInbox [data-review]").first();
  const link = await row.getAttribute("data-review");
  assert.match(link, /^[a-f0-9-]{36}$/);
  for (let i = 0; i < 40 && (await counts()).turns !== 1; i++) await p.waitForTimeout(100);
  assert.match(await latest(), /压缩标题/);
  await local("revised-files");
  await p.waitForFunction(
    () => document.querySelector("#acceptBar.ready")?.textContent?.includes("等你验收"),
    null,
    { timeout: 19000 },
  );
  await p.goto(origin + "#task=" + link);
  await refresh();
  await visible("acceptDialog");
  await openItem(0);
  const images = p.locator("#acceptPreview img");
  assert.equal(await images.count(), 2);
  assert.notEqual(await images.first().getAttribute("src"), await images.last().getAttribute("src"));
  await shot("approval-pdf");
  await $("acceptPass").evaluate((b) => {
    b.click();
    b.click();
  });
  await openItem(1);
  // A second click from the first tap must not approve the next item,
  // and a cold reload should restore the next unverified location.
  await p.waitForTimeout(320);
  assert.match(await $("acceptSummary").innerText(), /通过 1 · 再改 0 · 待定 4/);
  await refresh();
  await tap("acceptBar");
  await openItem(1);
  const diff = p.locator("#acceptPreview .diffValue");
  assert.equal(await diff.count(), 1);
  assert.match(await diff.first().innerText(), /C1[\s\S]*42[\s\S]*57/);
  await shot("approval-cells");
  await fillReason("请为汇总单元格注明基期。");
  await openItem(2);
  assert.match(await diff.first().innerText(), /C2[\s\S]*已核对[\s\S]*确认日已补录/);
  await tap("acceptPass");
  await openItem(3);
  assert.match(await $("acceptPreview").innerText(), /passed = 6[\s\S]*passed = 8/);
  await tap("acceptPass");
  await openItem(4);
  assert.equal(await images.count(), 2);
  assert.notEqual(await images.first().getAttribute("src"), await images.last().getAttribute("src"));
  await p.emulateMedia({ colorScheme: "light" });
  await p.setViewportSize({ width: 1194, height: 834 });
  await shot("approval-pptx");
  await tap("acceptRedo");
  await $("acceptReason").fill("请在页下注明资料来源。");
  await p.waitForTimeout(280);
  await refresh();
  await tap("acceptBar");
  await openItem(4);
  assert.equal(await $("acceptReason").inputValue(), "请在页下注明资料来源。");
  await tap("acceptRedo");
  await $("acceptPrimary").getByText("整理再改").waitFor();
  assert.match(await $("acceptSummary").innerText(), /通过 3 · 再改 2/);
  await tap("acceptPrimary");
  await visible("acceptDraft");
  const text = await $("acceptDraft").inputValue();
  const validRedo = (m) => {
    assert.match(m, /Book\.xlsx[\s\S]*A1:C1[\s\S]*57[\s\S]*基期[\s\S]*Report\.pptx[\s\S]*资料来源/);
    assert(!/Review\.pdf|Table\.csv|压缩标题|代码\.ts|补充空集合测试|未发的验收备注/.test(m));
  };
  validRedo(text);
  await $("acceptDraft").fill(text + "\n只改这两项。");
  await $("acceptDraft").blur();
  await p.waitForFunction(() => document.querySelector("#acceptDraft").clientHeight > 300);
  assert(await $("acceptDraft").evaluate((el) => el.clientHeight > el.parentElement.clientHeight * 0.72));
  await shot("approval-followup");
  assert.equal((await counts()).turns, 1);
  await local("change-cell");
  await tap("acceptPrimary");
  await openItem(2);
  await gone("acceptDraft");
  assert.match(await $("acceptSummary").innerText(), /复核|核对/);
  assert.equal((await counts()).turns, 1);
  await tap("acceptPass");
  await $("acceptPrimary").getByText("整理再改").waitFor();
  await tap("acceptPrimary");
  await visible("acceptDraft");
  assert.match(await $("acceptStale").textContent(), /只改这两项/);
  validRedo(await $("acceptDraft").inputValue());
  await $("acceptPrimary").evaluate((b) => {
    b.click();
    b.click();
  });
  await gone("acceptDialog");
  for (let i = 0; i < 60 && (await counts()).turns !== 2; i++) await p.waitForTimeout(100);
  assert.equal((await counts()).turns, 2);
  validRedo(await latest());
  assert.notEqual(await row.getAttribute("data-review"), link);
  console.log(
    name,
    "PASS approval from notification, original PDF + slide images, 42 → 57, precise source range, 3 passed + 2 corrections, stale copy preserved and exactly one follow-up",
  );
  await p.waitForTimeout(860);
  await issue("/accept");
  await visible("acceptDialog");
  await enabled("acceptRefresh");
  assert.equal(await p.locator("#acceptIndex .acceptRow").count(), 2);
  assert(await $("acceptPass").isDisabled());
  await tap("acceptClose");
  await local("revised-files");
  await tap("acceptBar");
  await openItem(0);
  await enabled("acceptPass");
  // A new alternative must update the picker without ever interrupting an
  // actionable preview. A locator retry could conceal a momentarily disabled tap.
  const tracked = await $("acceptPass").evaluateHandle((button) => {
    let interrupted = button.disabled;
    const observer = new MutationObserver(() => {
      interrupted ||= button.disabled;
    });
    observer.observe(button, { attributes: true, attributeFilter: ["disabled"] });
    return () => {
      observer.disconnect();
      return interrupted || button.disabled;
    };
  });
  try {
    assert.equal(await local("alternate-book"), "fixture-alternate-book");
    await p.waitForFunction(() => document.getElementById("acceptFile").textContent.includes("Another.xlsx"));
    assert.equal(await tracked.evaluate((finish) => finish()), false, "file scan disabled approval");
  } finally {
    await tracked.dispose();
  }
  const passBox = await $("acceptPass").boundingBox();
  assert(passBox);
  await p.touchscreen.tap(passBox.x + passBox.width / 2, passBox.y + passBox.height / 2);
  await openItem(1);
  // A new preview can load before the guard against two taps on the same button expires.
  await $("acceptSummary").getByText("通过 1 · 再改 0 · 待定 1").waitFor();
  await enabled("acceptPass");
  assert.equal(await $("acceptPass").innerText(), "通过");
  await tap("acceptPass");
  await $("acceptPrimary").getByText("完成验收").waitFor();
  // A real change still invalidates the affected approval at the final check.
  assert.equal(await local("replace-book"), "fixture-replace-book");
  await $("acceptSummary").getByText("文件列表已更新，提交前会重新核对。").waitFor();
  await tap("acceptPrimary");
  await openItem(0);
  assert.match(await $("acceptPreview").innerText(), /42/);
  assert.equal(await $("acceptPass").innerText(), "通过");
  assert.equal((await counts()).turns, 2);
  await tap("acceptPass");
  await $("acceptPrimary").getByText("完成验收").waitFor();
  await $("acceptSummary").getByText("通过 2 · 再改 0 · 待定 0").waitFor();
  // A late catalog update after the last decision must not swallow a finger tap.
  // Tap by coordinates, without the implicit retry of a Playwright locator.
  const finishBox = await $("acceptPrimary").boundingBox();
  assert(finishBox);
  assert.equal(await local("rescan"), "fixture-rescan");
  await $("acceptSummary").getByText("文件列表已更新，提交前会重新核对。").waitFor();
  assert(await $("acceptPrimary").isEnabled());
  await p.touchscreen.tap(finishBox.x + finishBox.width / 2, finishBox.y + finishBox.height / 2);
  await gone("acceptDialog");
  await gone("acceptBar");
  await p.waitForTimeout(340);
  await sealed(p, 0);
  assert.equal((await counts()).turns, 2);
  console.log(name, "PASS all approved, local review erased, no third model call");
  await p.goto(origin);
  await refresh();
  await issue("/preview");
  await p.locator("#refOutput .preview-entry").filter({ hasText: "Table.csv" }).tap();
  await p.locator(".sheet-grid tbody tr").nth(1).locator("td").nth(2).tap();
  await tap("refAnnotate");
  await $("reviewInput").fill("未完成的批注草稿");
  await p.waitForTimeout(350);
  await sealed(p);
  await refresh();
  await tap("reviewBuild");
  assert.equal(await $("reviewInput").inputValue(), "未完成的批注草稿");
  await tap("reviewPrimary");
  await tap("reviewBuild");
  await visible("reviewMessage");
  // Simulate the origin accepting a long encrypted message followed by a
  // network loss. Only this synthetic browser drops the reply and probe.
  await $("reviewMessage").fill((await $("reviewMessage").inputValue()) + "\n" + "测试".repeat(390));
  await p.evaluate(() => {
    const real = window.fetch.bind(window);
    let dropped = false;
    window.fetch = async (url, init) => {
      const large = String(url).endsWith("/v1") && typeof init?.body === "string" && init.body.length > 2150;
      if (dropped) throw new TypeError("synthetic network loss");
      if (large) dropped = true;
      const res = await real(url, init);
      if (dropped) {
        if (large) document.body.dataset.syntheticDropped = "yes";
        throw new TypeError("synthetic lost response");
      }
      return res;
    };
  });
  await tap("reviewPrimary");
  await p.locator('body[data-synthetic-dropped="yes"]').waitFor({ timeout: 4000 });
  for (let i = 0; i < 60 && (await counts()).turns !== 3; i++) await p.waitForTimeout(100);
  assert.equal((await counts()).turns, 3);
  await local("revised-copy");
  await p.waitForTimeout(1200);
  await refresh();
  await visible("acceptBar");
  assert.equal((await counts()).turns, 3);
  console.log(name, "PASS receipt recovery across a lost reply and reload, exactly one request");
  // The original filename is unchanged. Only a server-observed completion
  // for the originating device can mark this alternative candidate ready.
  await p.locator("#acceptBar.ready").waitFor({ timeout: 21000 });
  await tap("acceptBar");
  await enabled("acceptRefresh");
  assert(await $("acceptPass").isDisabled());
  const fileKey = await $("acceptFile")
    .locator("option")
    .filter({ hasText: "Table-final.csv" })
    .getAttribute("value");
  assert(fileKey);
  await $("acceptFile").selectOption(fileKey);
  await p.waitForFunction(() => document.querySelector("#acceptStatus")?.textContent.includes("指定新版"));
  assert.match(await diff.first().innerText(), /确认日已补录[\s\S]*终稿/);
  const second = await pair(true);
  await second.locator("#observing").waitFor();
  assert(await second.locator("#acceptBar").isHidden());
  await second.locator("#takeHere").tap();
  await second.locator("#claimControl").tap();
  await visible("observing");
  await gone("acceptDialog");
  assert(!/未完成的批注草稿|Table-final|终稿/.test(await $("acceptDialog").textContent()));
  assert.equal(await second.locator("#acceptInbox button").count(), 0);
  await tap("takeHere");
  await tap("claimControl");
  await gone("observing");
  await row.tap();
  await gone("center");
  await enabled("acceptRefresh");
  assert.match(await $("acceptStatus").innerText(), /指定新版/);
  await tap("acceptClose");
  // Explicit 2.0 transfer, after proving a plain takeover copied no drafts.
  await tap("openInfo");
  await tap("pickupInfo");
  await p.locator("#transferSheet button").filter({ hasText: "iPad" }).first().tap();
  await p.getByRole("button", { name: "确认发送给这台设备" }).tap();
  await p.locator("#transferSheet").getByText("等待对方接收").waitFor();
  if (!(await second.locator("#center").isVisible())) await second.locator("#takeHere").tap();
  await second.locator("#claimControl").tap();
  await visible("observing");
  await gone("transferSheet");
  if (await second.locator("#center").isVisible()) await second.locator("#centerClose").tap();
  await second.locator("#openInfo").tap();
  await second.locator("#pickupInfo").tap();
  await second.getByRole("button", { name: "接收到当前会话" }).tap();
  await second.locator("#transferSheet").waitFor({ state: "hidden" });
  await second.locator("#acceptBar").tap();
  await second.locator("#acceptRefresh:enabled").waitFor();
  assert.match(await second.locator("#acceptStatus").innerText(), /指定新版/);
  assert.match(await second.locator("#acceptPreview").innerText(), /确认日已补录|终稿/);
  await second.locator("#acceptClose").tap();
  await sealed(second);
  await tap("takeHere");
  await tap("claimControl");
  await gone("observing");
  if (await $("center").isVisible()) await tap("centerClose");
  console.log(name, "PASS explicit review handoff, independent encrypted copies and revalidated replacement");
  await tap("openInfo");
  await tap("saveDrafts");
  await p.waitForTimeout(230);
  await sealed(p, 0);
  await refresh();
  assert(await $("acceptBar").isHidden());
  assert.equal((await counts()).turns, 3);
  assert.deepEqual(errors, []);
  console.log(
    name,
    "PASS autosave during composition, explicit renamed-file selection, ownership changes, no other device recovery and local erasure",
  );
}
