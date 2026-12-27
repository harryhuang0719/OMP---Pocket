import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function inspectLongDiagram(p, name, shot) {
  const stage = p.locator("#diagramStage"),
    image = stage.locator("img");
  const box = await stage.boundingBox();
  const cx = Math.round(box.x + box.width / 2),
    cy = Math.round(box.y + box.height / 2);
  const fit = await image.boundingBox();
  assert(fit.width <= box.width + 1 && fit.height <= box.height + 1);
  await p.locator("#diagramWidth").tap();
  const wide = await image.boundingBox();
  assert(Math.abs(wide.width - box.width) < 2 && wide.height > box.height + 150);
  assert(Math.abs(wide.y - box.y) < 1);
  await shot(p, "viewer-width");
  await p.mouse.move(cx, cy);
  await p.mouse.down();
  await p.mouse.move(cx, cy - 96, { steps: 6 });
  await p.mouse.up();
  assert(Math.abs((await image.boundingBox()).y - wide.y + 96) < 2);
  await p.keyboard.press("ArrowDown");
  assert(Math.abs((await image.boundingBox()).y - wide.y + 144) < 2);
  await p.keyboard.press("1");
  assert.equal(await p.locator("#diagramActual").innerText(), "100%");
  await p.keyboard.press("=");
  assert.equal(await p.locator("#diagramActual").innerText(), "150%");
  await p.keyboard.press("-");
  assert.equal(await p.locator("#diagramActual").innerText(), "100%");
  await p.keyboard.press("0");
  assert(Math.abs((await image.boundingBox()).width - fit.width) < 1);
  await p.touchscreen.tap(cx, cy);
  await p.touchscreen.tap(cx, cy);
  assert((await image.boundingBox()).height >= fit.height * 1.9);
  await p.touchscreen.tap(cx, cy);
  await p.touchscreen.tap(cx, cy);
  assert(Math.abs((await image.boundingBox()).height - fit.height) < 1);
  if (name === "chromium") {
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    await p.locator("#diagramWidth").tap();
    const x = cx - 32;
    const fingers = (d) => [
      { id: 1, x: x - d, y: cy },
      { id: 2, x: x + d, y: cy },
    ];
    await touch("touchStart", fingers(35));
    for (const d of [42, 50, 62, 70]) await touch("touchMove", fingers(d));
    await touch("touchEnd", []);
    const pinched = await image.boundingBox();
    assert(Math.abs(pinched.width / wide.width - 2) < 0.03);
    assert(Math.abs((x - pinched.x) / pinched.width - (x - wide.x) / wide.width) < 0.01);
    assert(Math.abs((cy - pinched.y) / pinched.height - (cy - wide.y) / wide.height) < 0.01);
    assert.equal(await p.evaluate(() => visualViewport.scale), 1);
    await touch("touchStart", fingers(35));
    await touch("touchCancel", []);
    await touch("touchStart", [{ id: 3, x: cx, y: cy }]);
    await touch("touchMove", [{ id: 3, x: cx - 40, y: cy - 90 }]);
    await touch("touchEnd", []);
    const moved = await image.boundingBox();
    assert(Math.abs(moved.y - pinched.y + 90) < 2 && Math.abs(moved.x - pinched.x + 40) < 2);
    await cdp.detach();
  }
  await p.locator("#diagramActual").tap();
  const center = async () =>
    stage.evaluate((node) => {
      const s = node.getBoundingClientRect(),
        i = node.firstElementChild.getBoundingClientRect();
      return (s.y + s.height / 2 - i.y) / i.height;
    });
  // The width can change a frame before the safe height. Measure after the
  // stage has both new dimensions and ResizeObserver has had a paint cycle.
  const turn = async (width, height) => {
    await p.setViewportSize({ width, height });
    await p.waitForFunction((wide) => {
      const stage = document.getElementById("diagramStage");
      return wide
        ? stage.clientWidth > 600 && stage.clientHeight < 400
        : stage.clientHeight > 600 && stage.clientWidth < 400;
    }, width > height);
    await stage.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  };
  const before = await center();
  await turn(852, 393);
  assert(Math.abs((await center()) - before) < 0.01);
  await shot(p, "viewer-landscape");
  await p.locator("#diagramFit").tap();
  await turn(393, 852);
  assert(Math.abs((await image.boundingBox()).width - fit.width) < 2);
  await p.locator("#diagramClose").tap();
  assert.equal(await image.count(), 0);
}

// The host enters real session events and the browser reads only the encrypted
// projection. Never inject transcript HTML, a worker stub, or browser state.
export async function diagramFlow({ name, p, b, local, send, shot }) {
  const inject = (op, value) => local(op + " home " + encodeURIComponent(value));
  const block = (lang, src) => "```" + lang + "\n" + src + "\n```";
  const svg =
    '<svg viewBox="0 0 620 104"><title>Sample count</title><defs><linearGradient id="g"><stop stop-color="var(--c1)"/><stop offset="1" stop-color="var(--c2)"/></linearGradient></defs><rect x="10" y="10" width="600" height="40" fill="url(#g)"/><text x="10" y="89" fill="currentColor" font-size="25">核对样本 6 / 8</text></svg>';
  const mermaid = "flowchart LR\n  A[Check] -->|OK| B[Import]\n  A -->|Missing| C[Hold]";
  const first = "Before\n" + block("SVG", svg);
  const reply = first + "\nBetween\n" + block("mermaid", mermaid) + "\nAfter";
  const ready = async (root, count) => {
    await root
      .locator("pocket-diagram img")
      .nth(count - 1)
      .waitFor();
    const sizes = await root
      .locator("pocket-diagram img")
      .evaluateAll((images) =>
        images.map(
          (i) =>
            i.complete &&
            i.naturalWidth > 0 &&
            i.naturalHeight > 0 &&
            i.clientWidth > 0 &&
            i.clientHeight > 0 &&
            i.src.startsWith("data:image/svg+xml"),
        ),
      );
    assert.deepEqual(sizes, Array(count).fill(true));
  };
  const stream = p.locator("#stream"),
    last = p.locator("#entries .assistant").last();
  const requests = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/mermaid.js")) requests.push(r.url());
  });
  await local("busy home");
  await inject("stream", first.slice(0, -3));
  await stream
    .getByText(/Before/)
    .first()
    .waitFor();
  assert.equal(await stream.locator("img").count(), 0);
  assert.doesNotMatch(await stream.innerText(), /linearGradient|viewBox/);
  await inject("stream", first + "\nBetween\n```mermaid\nflowchart LR");
  await ready(stream, 1);
  assert.equal(requests.length, 0);
  const initial = await stream.locator("img").elementHandle();
  await inject("stream", reply);
  await ready(stream, 2);
  assert(await initial.evaluate((image) => image.isConnected));
  assert.match(await stream.innerText(), /After/);
  await shot(p, "stream");
  const viewer = p.locator("#diagramViewer");
  await stream.locator(".diagram-full").first().tap();
  await viewer.getByText("Sample count").waitFor();
  await inject("stream", svg.slice(0, -3));
  await viewer.waitFor({ state: "hidden" });
  assert.equal(await viewer.locator("img").count(), 0);
  await stream.getByText(/Rendering diagram/).waitFor();
  await inject("stream", svg + "\nNext sentence");
  await ready(stream, 1);
  assert.match(await stream.innerText(), /Next sentence/);
  await inject("stream", "Revised prefix");
  await stream.getByText("Revised prefix").waitFor();
  assert.equal(await stream.locator("img").count(), 0);
  await inject("stream", reply);
  await ready(stream, 2);
  const retained = await stream.locator("img").first().elementHandle();
  await stream.locator(".diagram-source").first().tap();
  assert(await stream.locator(".diagram-full").first().isHidden());
  await stream.locator(".diagram-full").last().tap();
  await p.locator("#diagramLarger").tap();
  const liveZoom = await p.locator("#diagramActual").innerText();
  await inject("reply", reply);
  await local("idle home");
  await stream.waitFor({ state: "hidden" });
  assert(await viewer.isVisible());
  assert.equal(await p.locator("#diagramActual").innerText(), liveZoom);
  await p.keyboard.press("Escape");
  await viewer.waitFor({ state: "hidden" });
  assert(await retained.evaluate((img) => img.isConnected));
  assert.equal(await last.locator("pre").first().innerText(), svg);
  await last.locator(".diagram-source").first().tap();
  await ready(last, 2);
  assert.match(await last.innerText(), /Before[\s\S]*Between[\s\S]*After/);
  const flow = last.locator('[data-diagram="Mermaid"]');
  const rendered = decodeURIComponent(await flow.locator("img").getAttribute("src"));
  for (const word of ["Check", "Import", "Hold"]) assert(rendered.includes(word));
  assert.equal(requests.length, 1);
  await shot(p, "diagrams");
  await flow.locator(".diagram-source").tap();
  assert.equal(await flow.locator("pre").innerText(), mermaid);
  await flow.locator(".diagram-source").tap();
  await flow.locator(".codeFold").tap();
  assert(await flow.locator("img").isHidden());
  await flow.locator(".codeFold").tap();
  const picture = last.locator('[data-diagram="SVG"]');
  const zoom = picture.locator(".diagram-zoom");
  await zoom.tap();
  assert(await picture.locator("pocket-diagram").evaluate((el) => el.scrollWidth > el.clientWidth));
  assert(await p.locator("#feed").evaluate((feed) => feed.scrollWidth <= feed.clientWidth + 1));
  await zoom.tap();
  await flow.locator(".pin-code").tap();
  await ready(p.locator("#refOutput"), 1);
  assert.equal(await p.locator("#refQuote").innerText(), "Quote lines");
  await p.locator("#refFull").tap();
  await p.locator("#refOutput .diagram-full").tap();
  await viewer.getByText("Done").tap();
  assert(await p.locator("#reference").isVisible());
  await p.locator("#refOutput .diagram-source").tap();
  assert.equal(await p.locator("#refOutput pre").innerText(), mermaid);
  await p.locator("#refClose").tap();
  await send(p, "/find flowchart");
  await flow.locator("pre").waitFor();
  await p.locator("#closeFind").tap();
  await send(p, "/changes");
  await p.locator("#fileList").getByText("mermaid", { exact: true }).tap();
  await ready(p.locator("#refOutput"), 1);
  await p.locator("#refClose").tap();
  await p.locator("#input").fill("keep this draft");
  const bad = [
    block("svg", '<svg onload="alert(1)"><rect/></svg>'),
    block("svg", '<svg><image href="https://assets.example.invalid/x"/></svg>'),
    block("svg", "<svg><foreignObject><p>not HTML</p></foreignObject></svg>"),
    block("svg", "<svg><circle></svg>"),
    block("mermaid", "not a valid diagram"),
  ];
  await inject("reply", [...bad, "Still readable"].join("\n"));
  await last.getByText("Still readable").waitFor();
  for (let i = 0; i < bad.length; i++) {
    const box = last.locator(".codebox").nth(i);
    await box.scrollIntoViewIfNeeded();
    await box.locator(".diagram-error").waitFor();
    assert.equal(await box.locator("pre").textContent(), bad[i].split("\n")[1]);
  }
  assert.equal(await last.locator("img,script,foreignObject,iframe,object").count(), 0);
  await inject(
    "reply",
    "Long\n" +
      svg.replace("<title>", "<desc>" + "x".repeat(9000) + "</desc><title>") +
      "\n~~~mmd\nsequenceDiagram\n  Client->>Server: Verify\n~~~\nRecovered",
  );
  await last.getByText("Recovered").waitFor();
  await last.locator(".codebox").last().scrollIntoViewIfNeeded();
  await ready(last, 2);
  assert.match(decodeURIComponent(await last.locator("img").last().getAttribute("src")), /Verify/);
  const sequence = [
    "sequenceDiagram",
    "participant M as Mobile",
    "participant P as Pocket",
    "participant A as Agent",
    ...Array.from({ length: 10 }, (_, i) => [
      `M->>P: Start task ${i + 1}`,
      "P->>A: Send instructions",
      "A-->>P: Return diagram",
      "P-->>M: Display result",
    ]).flat(),
  ].join("\n");
  await inject("reply", block("mermaid", sequence) + "\nSequence complete");
  await last.getByText("Sequence complete").waitFor();
  await last.locator(".codebox").scrollIntoViewIfNeeded();
  if (name === "chromium") {
    // The inline image must not steal a vertical swipe from the conversation.
    const thumb = last.locator(".diagram-zoom");
    await thumb.scrollIntoViewIfNeeded();
    const rect = await thumb.boundingBox();
    const x = Math.round(rect.x + rect.width / 2),
      y = Math.round(rect.y + rect.height / 2);
    const start = await p.locator("#feed").evaluate((feed) => feed.scrollTop);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    for (let i = 1; i <= 8; i++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + 14 * i, id: 1 }],
      });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
    await p.waitForFunction((start) => document.getElementById("feed").scrollTop < start - 30, start);
    assert.equal(await thumb.getAttribute("aria-pressed"), "false");
    assert(await viewer.isHidden());
  }
  await last.locator(".diagram-full").tap();
  await inspectLongDiagram(p, name, shot);
  assert.equal(await p.locator("#input").inputValue(), "keep this draft");
  assert.deepEqual((await local("state home")).sent, []);
  await last.locator(".diagram-full").tap();
  await viewer.waitFor();
  await local("revoke home");
  await viewer.waitFor({ state: "hidden" });
  assert.equal(await viewer.locator("img").count(), 0);
  console.log(
    name,
    "PASS live SVG, Mermaid, rewrite, zoom, split, search, fallback, full-screen gestures, rotation and revocation",
  );

  const page = await b.newPage({
    locale: "zh-CN",
    hasTouch: true,
    isMobile: true,
    offline: true,
    colorScheme: "dark",
    viewport: { width: 393, height: 852 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.setDefaultTimeout(6500);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (!/^(file|blob|data):/.test(r.url())) errors.push("external request");
  });
  await page.goto(pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#diagrams");
  const sample = page.locator("#entries .assistant").last();
  await ready(sample, 2);
  assert.equal(await sample.locator(".diagram-source").last().innerText(), "源码");
  await shot(page, "offline-dark");
  const sampleFull = sample.locator(".diagram-full").last();
  const saved = await sampleFull.boundingBox();
  await sampleFull.tap();
  await page.locator("#diagramViewer").getByText("整图", { exact: true }).waitFor();
  await shot(page, "viewer-dark");
  await page.locator("#diagramClose").tap();
  assert(Math.abs((await sampleFull.boundingBox()).y - saved.y) < 2);
  await send(page, "图表示例");
  // The finished image moves to the transcript as soon as the last chunk
  // arrives. Sample frames, not a locator retry interval longer than that gap.
  await page.waitForFunction(() => {
    const img = document.querySelector("#stream pocket-diagram img");
    if (!img?.complete || !img.naturalWidth) return false;
    const box = img.getBoundingClientRect();
    const feed = document.querySelector("#feed").getBoundingClientRect();
    return box.height > 0 && box.bottom > feed.top && box.top < feed.bottom;
  });
  await page.locator("#stream").waitFor({ state: "hidden" });
  await ready(sample, 2);
  assert.equal(await page.locator("#entries [data-diagram]").count(), 4);
  for (const [width, height] of [
    [320, 568],
    [951, 669],
    [1194, 834],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
    await sample.locator(".codebox").last().scrollIntoViewIfNeeded();
    await ready(sample, 2);
    assert(await page.locator("#feed").evaluate((feed) => feed.scrollWidth <= feed.clientWidth + 1));
    assert(
      await sample
        .locator(".codehead")
        .evaluateAll((heads) => heads.every((h) => h.scrollWidth <= h.clientWidth + 1)),
    );
    await sampleFull.tap();
    const controls = page.locator("#diagramViewer button");
    assert(
      await controls.evaluateAll((buttons) =>
        buttons.every((btn) => {
          const r = btn.getBoundingClientRect();
          return (
            r.width >= 44 &&
            r.height >= 44 &&
            r.left >= -1 &&
            r.top >= -1 &&
            r.right <= innerWidth + 1 &&
            r.bottom <= innerHeight + 1
          );
        }),
      ),
    );
    await page.locator("#diagramClose").tap();
    await shot(page, "offline-" + width);
  }
  await page.locator("#rooms").getByText("移动端适配", { exact: true }).tap();
  await page.locator("#entries .codebox").first().waitFor();
  assert.equal(await page.locator("#entries pocket-diagram").count(), 0);
  await page.locator("#rooms").getByText("数据导入复核", { exact: true }).tap();
  await ready(sample, 2);
  assert.deepEqual(errors, []);
  console.log(
    name,
    "PASS offline dark/light, narrow, landscape, tablet and history re-entry without network",
  );
}
