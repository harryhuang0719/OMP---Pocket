import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
  await inject("stream", svg.slice(0, -3));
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
  await inject("reply", reply);
  await local("idle home");
  await stream.waitFor({ state: "hidden" });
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
  assert.equal(await p.locator("#input").inputValue(), "keep this draft");
  assert.deepEqual((await local("state home")).sent, []);
  console.log(
    name,
    "PASS live SVG, Mermaid, partial updates, rewrite, zoom, split, search, fallback and recovery",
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
