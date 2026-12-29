import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const demo = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#diagrams";
const first = [0.03, 0.06, 0.54, 0.84],
  second = [0.72, 0.06, 0.26, 0.84];

async function geometry(page, expected) {
  // Read both rectangles in viewport coordinates, including offscreen parts.
  await page.waitForFunction((expected) => {
    const image = document.querySelector("#diagramStage img").getBoundingClientRect();
    const marks = Array.from(document.querySelectorAll("#diagramStage .diagram-mark"));
    return (
      image.width > 0 &&
      image.height > 0 &&
      marks.length === expected.length &&
      marks.every((node, index) => {
        const box = node.getBoundingClientRect();
        const [x, y, w, h] = expected[index];
        return (
          Math.abs((box.x - image.x) / image.width - x) < 0.01 &&
          Math.abs((box.y - image.y) / image.height - y) < 0.02 &&
          Math.abs(box.width / image.width - w) < 0.01 &&
          Math.abs(box.height / image.height - h) < 0.03
        );
      })
    );
  }, expected);
}

async function controls(viewer) {
  const clipped = await viewer.locator("button,select,input").evaluateAll((nodes) =>
    nodes
      .filter((node) => {
        const b = node.getBoundingClientRect();
        return (
          b.width < 44 ||
          b.height < 44 ||
          b.left < -1 ||
          b.top < -1 ||
          b.right > innerWidth + 1 ||
          b.bottom > innerHeight + 1 ||
          !node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
        );
      })
      .map((node) => node.id || node.ariaLabel),
  );
  assert.deepEqual(clipped, []);
}

// Inspect the actual PNG, not the overlay. Each rectangle needs a bright
// perimeter and a legible dark digit in the yellow disc at its upper left.
async function inspect(page, src, marked) {
  const result = await page.evaluate(
    async ({ src, marks }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas"),
        width = (canvas.width = image.naturalWidth),
        height = (canvas.height = image.naturalHeight);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      const scores = marks.map(([x, y, w, h]) => {
        let border = 0,
          label = 0,
          ink = 0;
        for (let row = 0; row < height; row++) {
          for (let col = 0; col < width; col++) {
            const i = (row * width + col) * 4;
            const yellow = pixels[i] > 240 && pixels[i + 1] > 210 && pixels[i + 2] < 100;
            if (Math.abs(row - (y + h) * height) < 8 && col > x * width && col < (x + w) * width && yellow)
              border++;
            if (Math.abs(row - y * height) < 10 && Math.abs(col - x * width) < 10) {
              if (yellow) label++;
              if (pixels[i] < 60 && pixels[i + 1] < 60 && pixels[i + 2] < 60) ink++;
            }
          }
        }
        return { border, label, ink };
      });
      return { width, height, scores };
    },
    { src, marks: [first, second] },
  );
  assert.equal(result.width, 960);
  assert.equal(result.height, 252);
  for (const { border, label, ink } of result.scores) {
    if (marked) assert(border > 140 && label > 90 && ink > 10, JSON.stringify(result));
    else assert.equal(border + label, 0);
  }
}

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch({
    executablePath: engine === webkit ? process.env.POCKET_WEBKIT : undefined,
  });
  try {
    for (const en of [false, true]) {
      const portrait = en ? { width: 320, height: 568 } : { width: 393, height: 852 };
      const page = await browser.newPage({
        locale: en ? "en-US" : "zh-CN",
        colorScheme: en ? "light" : "dark",
        viewport: portrait,
        hasTouch: true,
        isMobile: true,
        offline: true,
        acceptDownloads: true,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (r) => {
        if (!/^(file|blob|data):/.test(r.url())) errors.push("external request");
      });
      const $ = (id) => page.locator("#" + id),
        tap = (id) => $(id).tap(),
        viewer = $("diagramViewer"),
        image = viewer.locator("#diagramStage img"),
        note = $("diagramNote"),
        input = $("input"),
        region = $("diagramRegion");
      const shot = async (key) => {
        if (process.env.POCKET_QA_OUT)
          await page.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, `${engine.name()}-${portrait.width}-markup-${key}.png`),
            scale: "css",
          });
      };
      await page.goto(demo);
      const block = page.locator('#entries [data-diagram="SVG"]');
      const trigger = block.locator(".diagram-full");
      // Let the worker below this SVG finish before targeting a screen
      // coordinate: the pinned conversation follows its final height.
      await page.locator('#entries [data-diagram="Mermaid"] .diagram-full').waitFor();
      await trigger.waitFor();
      const draft = en ? "Keep this draft." : "保留这份草稿。";
      const text1 = en ? "Confirm the count" : "核对数量",
        text2 = en ? "Which dates are missing?" : "还缺哪些日期？";
      await input.fill(draft);
      await trigger.scrollIntoViewIfNeeded();
      const original = await block.locator("img").getAttribute("src");
      const before = await $("entries").locator(".line").count();
      await trigger.tap();
      await tap("diagramMarkup");
      assert(await $("diagramAsk").isDisabled());
      await controls(viewer);
      await $("diagramCoords").press("Enter");
      const fields = viewer.locator('input[type="number"]');
      await fields.first().waitFor();
      await controls(viewer);
      await fields.first().fill("90");
      await fields.first().press("Enter");
      await $("diagramMarkStatus").waitFor();
      assert(await $("diagramAsk").isDisabled());
      for (const [i, v] of first.entries()) await fields.nth(i).fill(String(Math.round(v * 100)));
      await fields.last().press("Enter");
      await geometry(page, [first]);
      const zoom = await $("diagramActual").innerText();
      await note.fill(text1);
      await note.press("End");
      await page.keyboard.type(" = 1+0");
      assert.equal(await $("diagramActual").innerText(), zoom);
      await note.press("Enter");

      const b = await image.boundingBox();
      const point = (x, y) => ({ x: Math.round(b.x + x * b.width), y: Math.round(b.y + y * b.height) });
      const [x, y, w, h] = second;
      const from = point(x + w, y + h),
        to = point(x, y);
      if (engine === chromium) {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, point) =>
          cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ ...point, id: 1 }] : [] });
        for (const finish of ["touchCancel", "touchEnd"]) {
          await touch("touchStart", from);
          await touch("touchMove", to);
          // The finger rests before it lifts. After a flick, Chromium on Linux uses up the next tap
          // to stop the motion.
          await page.waitForTimeout(120);
          await touch("touchMove", to);
          await touch(finish);
          if (finish === "touchCancel") await geometry(page, [first]);
        }
        await cdp.detach();
      } else {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 5 });
        await page.mouse.up();
      }
      await geometry(page, [first, second]);
      await note.fill(text2);
      await region.selectOption({ index: 0 });
      assert.equal(await note.inputValue(), text1 + " = 1+0");
      await region.selectOption({ index: 1 });
      assert.equal(await note.inputValue(), text2);
      await controls(viewer);
      await shot("regions");
      await tap("diagramLarger");
      await tap("diagramMarkup");
      const zoomed = await image.boundingBox();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 4 });
      await page.mouse.up();
      assert((await image.boundingBox()).x < zoomed.x - 10);
      await geometry(page, [first, second]);
      await tap("diagramMarkup");
      await page.setViewportSize({ width: portrait.height, height: portrait.width });
      await page.waitForFunction(() => document.getElementById("diagramStage").clientWidth > 460);
      await tap("diagramFit");
      await geometry(page, [first, second]);
      await controls(viewer);
      await shot("rotated");
      await tap("diagramWidth");
      await geometry(page, [first, second]);
      await tap("diagramClear");
      assert(await $("diagramAsk").isDisabled());
      await tap("diagramExport");
      const save = $("diagramExportMenu").locator("a[download]");
      await save.waitFor();
      await inspect(page, await save.getAttribute("href"), false);
      await page.keyboard.press("Escape");
      await $("diagramExportMenu").waitFor({ state: "detached" });
      await tap("diagramUndo");
      await geometry(page, [first, second]);
      assert.equal(await note.inputValue(), text2);
      await tap("diagramLarger");
      await tap("diagramExport");
      await save.waitFor();
      const [download] = await Promise.all([page.waitForEvent("download"), save.tap()]);
      const saved = await readFile(await download.path());
      await inspect(page, "data:image/png;base64," + saved.toString("base64"), true);
      await download.delete();
      await page.keyboard.press("Escape");
      await $("diagramExportMenu").waitFor({ state: "detached" });
      await page.setViewportSize(portrait);
      await page.waitForFunction(() => document.getElementById("diagramStage").clientWidth < 400);
      await tap("diagramAsk");
      await viewer.waitFor({ state: "hidden" });
      const chip = $("fileDraft").locator(".file-chip");
      await chip.locator("img").waitFor();
      assert.equal(await chip.count(), 1);
      assert.match(await chip.getAttribute("title"), /\.png$/i);
      await inspect(page, await chip.locator("img").getAttribute("src"), true);
      const staged = await input.inputValue();
      assert(staged.includes(draft) && staged.includes(text1) && staged.includes(text2), staged);
      assert.match(staged, /\d+%/);
      assert.equal(await $("entries").locator(".line").count(), before);
      assert.equal(await block.locator("img").getAttribute("src"), original);
      assert(await input.evaluate((node) => node === document.activeElement));
      await shot("draft");

      await chip.tap();
      await input.fill("/reader");
      await tap("send");
      const reader = $("immersive");
      await reader.locator('[data-diagram="Mermaid"] .diagram-full').tap();
      await tap("diagramMarkup");
      assert(await $("diagramAsk").isDisabled());
      assert.equal(await viewer.locator(".diagram-mark").count(), 0);
      await tap("diagramCoords");
      await tap("diagramAdd");
      assert.equal(await note.inputValue(), "");
      await tap("diagramUndo");
      assert(await $("diagramAsk").isDisabled());
      await tap("diagramCoords");
      await tap("diagramAdd");
      await note.fill(text2);
      await shot("reader");
      await tap("diagramAsk");
      await viewer.waitFor({ state: "hidden" });
      await reader.waitFor({ state: "hidden" });
      await chip.waitFor();
      assert((await input.inputValue()).includes(text2));
      assert(!(await input.inputValue()).includes(text1));
      assert.equal(await $("entries").locator(".line").count(), before);
      // Nothing leaves the composer until Send. The offline simulator receives
      // the annotated image and the mark's question together, exactly once.
      await tap("send");
      const sent = $("entries").locator(".line.phone").last();
      await sent.filter({ hasText: text2 }).waitFor();
      assert.match(await sent.textContent(), /diagram-marked\.png/);
      assert.equal(await $("entries").locator(".line.phone").filter({ hasText: text2 }).count(), 1);
      assert.equal(await input.inputValue(), "");
      assert.equal(await chip.count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(engine.name(), "PASS local diagram markup, rotation, PNG, draft and reader handoff");
  } finally {
    await browser.close();
  }
}
