import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const demo = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#diagrams";

// Decode the downloaded bytes, not the SVG on the page or a screenshot.
async function inspect(page, download, kind, dark) {
  assert.match(download.suggestedFilename(), /\.png$/i);
  const bytes = await readFile(await download.path());
  assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
  const pixels = await page.evaluate(async (base64) => {
    const png = new Image();
    png.src = "data:image/png;base64," + base64;
    await png.decode();
    const width = png.naturalWidth,
      height = png.naturalHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(png, 0, 0);
    const data = ctx.getImageData(0, 0, width, height).data;
    const background = Array.from(data.slice(0, 4));
    let left = 0,
      right = 0,
      bottom = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (width * y + x) * 4;
        if (data[i + 3] !== 255) throw new Error("Transparent pixel in PNG");
        if (
          Math.abs(data[i] - background[0]) +
            Math.abs(data[i + 1] - background[1]) +
            Math.abs(data[i + 2] - background[2]) <
          120
        )
          continue;
        if (x < width / 3) left++;
        if (x > (width * 2) / 3) right++;
        if (y > (height * 2) / 3) bottom++;
      }
    }
    // The demo bar starts at x=4 and ends at x=316 within a 320 × 84 SVG.
    const bar = (x) => {
      const i = (width * Math.floor((height * 18) / 84) + Math.floor((x * width) / 320)) * 4;
      return Array.from(data.slice(i, i + 3));
    };
    const source = document.querySelector("#diagramStage img");
    const copy =
      typeof navigator.clipboard?.write === "function" &&
      typeof ClipboardItem === "function" &&
      ClipboardItem.supports?.("image/png") !== false;
    const share =
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({
        files: [
          new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], "diagram.png", {
            type: "image/png",
          }),
        ],
      });
    return {
      width,
      height,
      sourceWidth: source.naturalWidth,
      sourceHeight: source.naturalHeight,
      background,
      left,
      right,
      bottom,
      ready: bar(12),
      missing: bar(308),
      copy,
      share,
    };
  }, bytes.toString("base64"));
  const { width, height, sourceWidth, sourceHeight, background, left, right, bottom } = pixels;
  assert(width >= 2 * sourceWidth && height >= 2 * sourceHeight, `${kind} retina`);
  assert(width <= 4096 && height <= 4096 && width * height <= 4194304);
  assert(Math.abs(width / sourceWidth - height / sourceHeight) < 0.01);
  assert(dark ? background[0] < 64 : background[0] > 200, `${kind} background: ${background}`);
  assert(left > 100 && right > 100 && bottom > 100, `${kind} missing content: ${left}/${right}/${bottom}`);
  if (kind === "SVG") {
    assert.deepEqual(pixels.ready, dark ? [126, 219, 176] : [20, 118, 83]);
    assert.deepEqual(pixels.missing, dark ? [255, 189, 121] : [150, 87, 0]);
  }
  // Check platform affordances without opening a native sheet or writing the clipboard.
  const menu = page.locator("#diagramExportMenu");
  assert.equal(await menu.getByRole("button", { name: /Copy image|复制图片/ }).isVisible(), pixels.copy);
  assert.equal(await menu.getByRole("button", { name: /Share|分享/ }).isVisible(), pixels.share);
  await download.delete();
}

async function readable(page, url) {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    try {
      await image.decode();
      return true;
    } catch {
      return false;
    }
  }, url);
}

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch();
  try {
    for (const dark of [true, false]) {
      const page = await browser.newPage({
        locale: dark ? "zh-CN" : "en-US",
        colorScheme: dark ? "dark" : "light",
        viewport: { width: 320, height: 568 },
        offline: true,
        hasTouch: true,
        isMobile: true,
        acceptDownloads: true,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(6500);
      const errors = [];
      let downloads = 0;
      page.on("download", () => downloads++);
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (!/^(file|blob|data):/.test(r.url())) errors.push("external request");
      });
      await page.goto(demo);
      const viewer = page.locator("#diagramViewer"),
        trigger = viewer.getByRole("button", {
          name: dark ? "导出整图为 PNG" : "Export full diagram as PNG",
        }),
        menu = viewer.locator("#diagramExportMenu"),
        save = menu.getByRole("link", { name: dark ? "保存 PNG" : "Save PNG" });
      for (const kind of ["SVG", "Mermaid"]) {
        const block = page.locator(`#entries [data-diagram="${kind}"]`);
        await block.scrollIntoViewIfNeeded();
        await block.locator(".diagram-full").tap();
        await viewer.waitFor();
        assert.equal(await menu.count(), 0);
        await page.keyboard.press("1");
        await page.keyboard.press("=");
        await page.keyboard.press("=");
        await page.keyboard.press("ArrowRight");
        const zoom = await page.locator("#diagramActual").innerText();
        await trigger.tap();
        await save.waitFor();
        const discarded = await save.getAttribute("href");
        assert(await readable(page, discarded));
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
        assert(await viewer.isVisible());
        assert.equal(await readable(page, discarded), false);
        assert.equal(await page.locator("#diagramActual").innerText(), zoom);
        await trigger.tap();
        await save.waitFor();
        if (kind === "Mermaid") {
          await page.setViewportSize({ width: 568, height: 320 });
          await page.waitForFunction(() => {
            const stage = document.getElementById("diagramStage");
            return stage.clientWidth > 460 && stage.clientHeight < 320;
          });
        }
        const url = await save.getAttribute("href");
        assert.match(url, /^blob:/);
        assert.equal(downloads, kind === "SVG" ? 0 : 1);
        assert(
          await viewer.locator("a,button").evaluateAll((nodes) =>
            nodes.every((node) => {
              const b = node.getBoundingClientRect();
              return (
                b.width >= 44 &&
                b.height >= 44 &&
                b.left >= -1 &&
                b.top >= -1 &&
                b.right <= innerWidth + 1 &&
                b.bottom <= innerHeight + 1 &&
                node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
              );
            }),
          ),
          `${kind} controls fit and are tappable`,
        );
        const [download] = await Promise.all([page.waitForEvent("download"), save.tap()]);
        await inspect(page, download, kind, dark);
        await page.locator("#diagramClose").tap();
        await viewer.waitFor({ state: "hidden" });
        assert.equal(await viewer.locator("a, img, #diagramExportMenu").count(), 0);
        assert.equal(await readable(page, url), false);
      }
      assert.equal(downloads, 2);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(engine.name(), "PASS offline PNG detail, theme, activation, cancellation and URL cleanup");
  } finally {
    await browser.close();
  }
}
