import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function offline(b, name, shot) {
  for (const en of [false, true]) {
    const p = await b.newPage({
      locale: en ? "en-US" : "zh-CN",
      viewport: en ? { width: 320, height: 568 } : { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      offline: true,
      colorScheme: en ? "light" : "dark",
      reducedMotion: "reduce",
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!/^(file|blob|data):/.test(r.url())) errors.push("external");
    });
    p.setDefaultTimeout(7500);
    try {
      const url = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href;
      await p.goto(url + "#long-reply");
      const item = p.locator("#entries .line.assistant").last(),
        action = item.locator(".reply-more").last();
      await action.waitFor();
      assert.match(await action.innerText(), en ? /Load full reply/ : /加载全文/);
      assert.equal(await item.locator("table").count(), 0);
      assert(!(await item.evaluate((n) => n.textContent.includes("SELECT sample_id"))));
      await shot(p, en ? "long-preview-en" : "long-preview-zh");
      await action.tap();
      await item.locator(".reply-more[data-state=full]").first().waitFor();
      assert.deepEqual(await item.locator("tbody td:first-child").allTextContents(), ["B16-03", "B16-07"]);
      await item.locator(".codebox").scrollIntoViewIfNeeded();
      await shot(p, en ? "long-table-en" : "long-table-zh");
      assert(await p.locator("#feed").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await action.tap();
      await item.locator(".reply-more[data-state=preview]").first().waitFor();
      assert.equal(await item.locator("table").count(), 0);
      await p.locator("#input").fill("/reader");
      await p.locator("#send").tap();
      const reader = p.locator("#immersiveScroll");
      await reader.locator(".reply-more").first().tap();
      await reader.locator("table").waitFor();
      await reader.locator(".codebox").scrollIntoViewIfNeeded();
      assert.match(await reader.locator("pre").innerText(), /SELECT sample_id/);
      await p.locator("#readerClose").tap();
      await item.locator("table").waitFor();
      await p.locator("#input").fill("/cls");
      await p.locator("#send").tap();
      await item.waitFor({ state: "hidden" });
      assert.equal(await p.locator("button[data-reply-more]").count(), 0);
      assert.deepEqual(errors, []);
      console.log(name, en ? "English" : "Chinese", "PASS offline preview, expansion, Reader and clear");
    } finally {
      await p.close();
    }
  }
}

export async function depthFlow({ name, p, b, local, send, tap, shot, phone, pair }) {
  const $ = (id) => p.locator("#" + id),
    press = (id) => tap(p, id),
    issue = (line) => send(p, line),
    grant = () => local("state home"),
    entries = $("entries"),
    input = $("input"),
    inject = (value) => local("reply home " + encodeURIComponent(value)),
    last = entries.locator(".line.assistant").last();
  const sample = "A scope-bound reply. ",
    text =
      sample.padEnd(5999, "p") +
      "\u{20000}" +
      "段".repeat(32765) +
      "\u{20001}" +
      "\n\n## End of research\n\n| Code | Value |\n| -- | --: |\n| AX7 | 93 |\n\n```text\nverified suffix\n```";
  try {
    await inject(text);
    const first = entries.locator(".line.assistant").filter({ hasText: sample.trim() }),
      button = first.locator(".reply-more").last();
    await button.waitFor();
    assert.equal(await first.locator(".output-p").textContent(), text.slice(0, 5999));
    assert.doesNotMatch(await entries.textContent(), /verified suffix|End of research|完整内容|\ufffd/);
    await input.fill("Keep my unsent local note");
    await $("feed").focus();
    await button.scrollIntoViewIfNeeded();
    const top = () =>
      first.evaluate(
        (n) => n.getBoundingClientRect().top - document.getElementById("feed").getBoundingClientRect().top,
      );
    const before = await top();
    // Pause only transport. All successful packets come from the signed fixture.
    await local("holdPart home");
    try {
      await button.tap();
      await first.locator('[data-state="loading"]').last().waitFor();
      await button.tap();
      await first.locator('[data-state="preview"]').last().waitFor();
      assert.equal(await first.locator("table").count(), 0);
    } finally {
      await local("resumePart home");
    }
    await local("failPart home");
    try {
      await button.tap();
      await first.locator('button[data-state="error"]').last().waitFor();
      assert.equal(await first.locator(".output-p").textContent(), text.slice(0, 5999));
      assert(await $("banner").isHidden());
    } finally {
      await local("resumePart home");
    }
    await button.tap();
    await first.locator('button[data-state="full"]').first().waitFor();
    const after = await top();
    assert(Math.abs(after - before) < 8, `expansion changed reading offset: ${before} → ${after}`);
    assert.equal(await first.locator(".output-p").first().textContent(), text.split("\n\n")[0]);
    assert.deepEqual(await first.locator("td").allInnerTexts(), ["AX7", "93"]);
    assert.equal(await input.inputValue(), "Keep my unsent local note");
    assert(
      !(await p.evaluate(() => JSON.stringify([sessionStorage, localStorage]).includes("verified suffix"))),
    );
    await first.locator(".reply-more").first().tap();
    await first.locator('button[data-state="preview"]').first().waitFor();
    await press("openInfo");
    await press("artifactsInfo");
    const library = $("refOutput").locator(".result-library");
    assert.equal(await library.locator(".result-item[data-kind=table]").count(), 0);
    await library.locator("summary").tap();
    await library.locator(".reply-more").tap();
    await library.locator(".result-item[data-kind=table]").tap();
    assert.equal(await $("refOutput").locator("td").last().textContent(), "93");
    await press("fileOrigin");
    await first.locator(".table-scroll").waitFor();
    assert.equal(await input.inputValue(), "Keep my unsent local note");
    assert.deepEqual((await grant()).sent, []);
    console.log(
      name,
      "PASS signed multichunk Unicode, cancellation, stable reading anchor, results and draft",
    );

    const svg =
      '<svg viewBox="0 0 320 120"><title>Long drawing</title><desc>' +
      "v".repeat(35200) +
      '</desc><rect width="312" height="89" fill="var(--c2)"/></svg>';
    const diagram =
      "```svg\n" +
      svg +
      "\n```\n\n```mermaid\nflowchart LR\n" +
      "%% a long supporting comment\n".repeat(1250) +
      "A[Review] --> B[Approve]\n```\n\nLast paragraph after diagrams";
    await inject(diagram);
    await last.locator(".partial-diagram").waitFor();
    assert.doesNotMatch(await last.innerText(), /vvvvvvvvvvvvv|Last paragraph after/);
    await last.locator(".reply-more").last().tap();
    await last.locator('[data-state="full"]').first().waitFor();
    await last.locator("[data-diagram=Mermaid]").scrollIntoViewIfNeeded();
    await last.locator(".diagram-full").nth(1).waitFor();
    assert.match(await last.innerText(), /Last paragraph after diagrams/);
    assert.equal(await last.locator("[data-diagram=SVG] pre").textContent(), svg);
    await shot(p, "long-diagrams");
    await press("openInfo");
    await press("artifactsInfo");
    await $("refOutput").locator(".result-item[data-kind=diagram]").filter({ hasText: "Mermaid" }).tap();
    await $("refOutput").locator(".diagram-full").tap();
    await press("diagramMarkup");
    await press("diagramCoords");
    await press("diagramAdd");
    await $("diagramNote").fill("Check this edge before approval");
    await press("diagramAsk");
    await $("fileDraft").locator(".file-chip").waitFor();
    const question = await input.inputValue();
    assert.match(question, /^Keep my unsent local note\n\[Quote · Mermaid · Diagram 2/);
    assert.match(question, /Region 1 .*25%–75%.*25%–75%.*Check this edge/);
    assert.equal(await $("reference").isVisible(), false);
    assert.deepEqual((await grant()).sent, []);
    await shot(p, "diagram-question");
    await $("fileDraft").locator(".file-chip").tap();
    const command = "/clear";
    await input.fill(command);
    await $("feed").focus();
    await last.locator('[data-diagram="SVG"] .diagram-full').tap();
    await press("diagramMarkup");
    await press("diagramCoords");
    await press("diagramAdd");
    await press("diagramAsk");
    await $("diagramMarkStatus").filter({ hasText: "Finish the current command" }).waitFor();
    assert.equal(await input.inputValue(), command);
    assert.equal(await $("fileDraft").locator(".file-chip").count(), 0);
    assert.deepEqual((await grant()).sent, []);
    await press("diagramClose");
    const oversized = "Keep this text. ".repeat(124);
    await input.fill(oversized);
    await $("feed").focus();
    const markSVG = async () => {
      await last.locator('[data-diagram="SVG"] .diagram-full').tap();
      await press("diagramMarkup");
      await press("diagramCoords");
      await press("diagramAdd");
      await press("diagramAsk");
    };
    await markSVG();
    await $("diagramMarkStatus").filter({ hasText: "Shorten your draft" }).waitFor();
    assert.equal(await input.inputValue(), oversized);
    assert.equal(await $("fileDraft").locator(".file-chip").count(), 0);
    await press("diagramClose");
    await input.fill("Keep the existing attachments");
    const picker = p.waitForEvent("filechooser");
    await press("pickAttachment");
    const names = ["first.txt", "second.txt", "third.txt", "fourth.txt"];
    await (
      await picker
    ).setFiles(names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })));
    const chips = $("fileDraft").locator(".file-chip");
    await chips.nth(3).waitFor();
    await markSVG();
    await $("diagramMarkStatus").filter({ hasText: "Select up to 4 files" }).waitFor();
    assert.equal(await input.inputValue(), "Keep the existing attachments");
    assert.deepEqual(await chips.evaluateAll((nodes) => nodes.map((n) => n.title)), names);
    await press("diagramClose");
    for (const _ of names) await chips.first().tap();
    await input.fill("");
    console.log(
      name,
      "PASS >32k SVG/Mermaid, region source, command protection, long drafts and full attachment slots",
    );

    const tablet = await phone(1024, 768);
    await pair(tablet, "home", true);
    await tablet.locator("#takeHere").waitFor();
    assert.equal(await tablet.locator("#entries .reply-more").count(), 0);
    assert.doesNotMatch(
      await tablet.locator("#entries").textContent(),
      /verified suffix|Last paragraph after diagrams/,
    );
    await issue("/reader");
    await $("immersiveScroll").locator(".diagram-full").first().tap();
    await press("diagramMarkup");
    await press("diagramCoords");
    await press("diagramAdd");
    await tap(tablet, "takeHere");
    await tap(tablet, "claimControl");
    await $("observing").waitFor();
    await $("diagramViewer").waitFor({ state: "hidden" });
    assert.equal(
      await p.locator("#immersive,#diagramMarkTools,#entries .reply-more,.diagram-mark").count(),
      0,
    );
    assert.doesNotMatch(await entries.textContent(), /verified suffix|Last paragraph after diagrams/);
    await tablet.locator("#observing").waitFor({ state: "hidden" });
    if (await tablet.locator("#center").isVisible()) await tap(tablet, "centerClose");
    const tabletFirst = tablet.locator("#entries .line.assistant").filter({ hasText: sample.trim() });
    await tabletFirst.locator(".reply-more").first().tap();
    await tabletFirst.locator("tbody td").first().waitFor();
    assert.equal(await tabletFirst.locator("pre").textContent(), "verified suffix");
    assert.deepEqual((await grant()).sent, []);
    console.log(
      name,
      "PASS observer isolation, takeover clears markup and full data, new controller reads independently",
    );
    await offline(b, name, shot);
  } catch (e) {
    await shot(p, "depth-error");
    throw e;
  }
}
