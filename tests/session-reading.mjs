import assert from "node:assert/strict";
import { sample } from "./usage-voice.mjs";

// Run through station.mjs against real, disposable, signed Pocket servers.
export async function readingFlow({ name, p, local, send, tap, shot }) {
  const $ = (id) => p.locator("#" + id),
    press = (id) => tap(p, id),
    issue = (line) => send(p, line),
    output = $("refOutput"),
    library = output.locator(".result-library"),
    item = (kind) => library.locator(`.result-item[data-kind="${kind}"]`),
    filter = (kind) => library.locator(`.result-filters [data-kind="${kind}"]`),
    query = library.locator("input"),
    hide = { state: "hidden" },
    state = () => local("state home");
  const reply = [
    "## Review",
    "| Item | State |",
    "| --- | --- |",
    "| A07 | Needs dates |",
    "",
    "```js",
    "const pending = ['A07'];",
    "```",
    "",
    "```svg",
    '<svg viewBox="0 0 180 56"><title>Audit</title><rect width="168" height="52" fill="var(--c2)"/></svg>',
    "```",
    "```mermaid",
    "flowchart LR",
    "  A[Review] --> B[Export]",
    "```",
  ].join("\n");
  try {
    await issue("Review the shipment");
    await $("entries").getByText("Review the shipment", { exact: true }).first().waitFor();
    await local("busy home");
    await local("publish home checked%20shipment");
    await local("reply home " + encodeURIComponent(reply));
    await local("idle home");
    await $("entries").locator(".diagram-full").nth(1).waitFor();
    await issue("/artifacts");
    await item("file").waitFor();
    assert.equal(await item("diagram").count(), 2);
    assert.equal(await item("code").count(), 1);
    assert.match(await item("table").innerText(), /Turn 1/);
    // Files may arrive first; the live pane must pick up the signed receipt
    // after the host's task debounce without requiring a second open.
    await item("file").filter({ hasText: "Review the shipment" }).waitFor();
    await shot(p, "results");
    await item("file").tap();
    await output.getByText("checked shipment", { exact: false }).first().waitFor();
    assert(await $("fileOrigin").isVisible());
    await local("publish home replacement%20contents");
    await press("refRefresh");
    await output.getByText("replacement contents", { exact: false }).first().waitFor();
    assert(await $("fileOrigin").isHidden(), "the old origin must not follow a same-name replacement");
    await press("refBack");
    await item("file").waitFor();
    await filter("diagram").tap();
    await query.fill("audit");
    assert.equal(await item("diagram").count(), 1);
    await item("diagram").tap();
    await output.locator(".diagram-full").tap();
    await press("diagramExport");
    await $("diagramExportMenu").locator("a[download]").waitFor();
    await shot(p, "export");
    await press("diagramClose");
    await press("refBack");
    assert.equal(await query.inputValue(), "audit");
    assert.equal(await filter("diagram").getAttribute("aria-pressed"), "true");
    await query.fill("");
    await filter("table").tap();
    await item("table").tap();
    assert.deepEqual(await output.locator("td").allInnerTexts(), ["A07", "Needs dates"]);
    await press("refQuote");
    assert.match(await $("input").inputValue(), /Needs dates/);
    await press("refClose");
    await issue("/artifacts pending");
    await item("code").tap();
    assert.match(await output.locator("pre").innerText(), /const pending/);
    await press("fileOrigin");
    await $("entries").locator(".located pre").filter({ hasText: "pending" }).waitFor();
    assert.deepEqual((await state()).sent, ["Review the shipment"]);
    await local("series home");
    // A jump to source intentionally preserves the old page while a whole
    // new window arrives. Return to Latest before requesting earlier pages.
    const latest = $("entries").getByText(/Chapter 72/);
    await latest.or(p.locator("#newMessages:visible")).first().waitFor();
    if (await $("jump").isVisible()) await press("jump");
    await latest.waitFor();
    await press("openInfo");
    await press("artifactsInfo");
    await library.locator(".result-more").last().tap();
    await item("code").filter({ hasText: /sql/i }).waitFor();
    await press("refClose");
    console.log(name, "PASS signed file origins, replacement, query/back, export, quote, history and source");

    const draft = "Keep in Studio — unsent";
    await $("input").fill(draft);
    await $("feed").focus();
    const anchor = $("entries")
      .getByText(/Chapter 42 /)
      .first();
    await anchor.scrollIntoViewIfNeeded();
    await $("jump").waitFor();
    const y = () =>
      anchor.evaluate(
        (n) => n.getBoundingClientRect().top - document.getElementById("feed").getBoundingClientRect().top,
      );
    const old = await y();
    const restoredAnchor = () =>
      p.waitForFunction(
        ({ old }) => {
          const a = Array.from(document.querySelectorAll("#entries .output-p")).find((n) =>
            n.textContent.includes("Chapter 42 "),
          );
          return (
            !!a &&
            Math.abs(
              a.getBoundingClientRect().top -
                document.getElementById("feed").getBoundingClientRect().top -
                old,
            ) < 6
          );
        },
        { old },
      );
    const before = await state();
    await local("offline home");
    await $("banner").waitFor();
    await local("online home");
    await $("banner").waitFor(hide);
    assert.equal(await $("input").inputValue(), draft);
    await restoredAnchor();
    // Return from a separate page without programmatically altering app state.
    const alternate = await p.context().newPage();
    await alternate.bringToFront();
    await p.bringToFront();
    await alternate.close();
    assert(Math.abs((await y()) - old) < 5);
    await local("offline home");
    await $("banner").waitFor();
    await local("restart home");
    await $("banner").filter({ hasText: "Waiting for your previous session" }).waitFor({ timeout: 14000 });
    assert.equal(
      await $("entries").locator(".line").count(),
      0,
      "must not jump to the first same-title room",
    );
    assert.equal(await $("input").inputValue(), "");
    await local("attach home");
    await $("banner").waitFor(hide);
    await anchor.waitFor();
    await restoredAnchor();
    const after = await state();
    assert.notEqual(after.room, before.room);
    assert.deepEqual([after.attempts, after.resumed, after.begins], [3, 2, 0]);
    assert.deepEqual(after.sent, []);
    assert.equal(await $("input").inputValue(), draft);
    assert.equal(await $("binding").isVisible(), false);
    await shot(p, "resumed");
    console.log(
      name,
      "PASS network, foreground, signed 503/408 recovery, rotated room ID, delayed return, reading anchor and unsent draft",
    );
    // A transcript that waits in its sheet while the host restarts comes back with the draft, or in the sheet.
    const interrupted = async (words) => {
      await press("voiceKey");
      const picker = p.waitForEvent("filechooser");
      await press("voiceChoose");
      await (await picker).setFiles({ name: "memo.wav", mimeType: "audio/wav", buffer: sample(1) });
      await press("voiceTranscribe");
      await $("voiceReview").waitFor();
      await $("voiceReview").fill(words);
      await local("offline home");
      await p.waitForFunction(() => !document.getElementById("banner").hidden);
      assert.equal(await $("voiceReview").inputValue(), words);
      await local("restart home");
      await $("voiceDialog").waitFor({ state: "detached", timeout: 14000 });
      await local("attach home");
      await $("banner").waitFor(hide);
      await anchor.waitFor();
    };
    await interrupted("Ask for the second sample.");
    assert.equal(await $("input").inputValue(), draft + "\nAsk for the second sample.");
    await interrupted("Check @/private");
    assert.equal(await $("input").inputValue(), draft + "\nAsk for the second sample.");
    await press("voiceKey");
    assert.equal(await $("voiceReview").inputValue(), "Check @/private");
    await $("voiceReview").fill("Check the private folder.");
    await press("voiceInsert");
    assert.equal(
      await $("input").inputValue(),
      draft + "\nAsk for the second sample.\nCheck the private folder.",
    );
    assert.deepEqual((await state()).sent, []);
    console.log(name, "PASS a transcript outlives a host restart, in the draft or in its sheet");
    await local("offline home");
    await $("banner").waitFor();
    await local("restart home replace");
    await $("banner").filter({ hasText: "Waiting for your previous session" }).waitFor({ timeout: 14000 });
    assert.equal(await $("input").inputValue(), "");
    assert.equal(await $("entries").locator(".line").count(), 0, "same short name does not prove identity");
    await local("revoke home");
    await $("shell").waitFor(hide);
    await $("retry").waitFor();
    assert(await $("binding").isHidden());
    assert.equal(await $("entries").textContent(), "");
    assert.equal(await $("input").inputValue(), "");
    assert.equal((await state()).begins, 0);
    console.log(
      name,
      "PASS different workspace with matching short name, revocation, no re-enrolment or automatic send",
    );
  } catch (error) {
    await shot(p, "reading-error");
    throw error;
  }
}
