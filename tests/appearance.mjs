// The terminal should use a neutral/cool surface with a small, bright action accent.
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal";
const report = [];
function rgb(value) {
  if (value.startsWith("#"))
    return value
      .substring(1, 7)
      .match(/../g)
      .map((v) => Number.parseInt(v, 16));
  return value
    .match(/[0-9.]+/g)
    .slice(0, 3)
    .map(Number);
}
function lum(color) {
  const c = rgb(color).map((v) => {
    const f = v / 255;
    return f <= 0.04045 ? f / 12.92 : ((f + 0.055) / 1.055) ** 2.4;
  });
  return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
}
function contrast(a, b) {
  const x = lum(a),
    y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
for (const [name, runtime] of Object.entries({ webkit, chromium })) {
  const browser = await runtime.launch();
  try {
    const p = await browser.newPage({
      viewport: { width: 951, height: 669 },
      isMobile: true,
      hasTouch: true,
      colorScheme: "dark",
      locale: "zh-CN",
    });
    await p.goto(source);
    await p.locator("#rooms .room").nth(1).tap();
    await p.locator("#input").fill("不会发出的草稿");
    await p.locator("#input").evaluate((n) => n.setSelectionRange(1, 4));
    for (const mode of ["dark", "light", "dark"]) {
      await p.emulateMedia({ colorScheme: mode });
      await p.waitForTimeout(210);
      const values = await p.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const swatches = Object.fromEntries(
          [
            "bg",
            "base",
            "raised",
            "focus",
            "glass",
            "sheet",
            "editor",
            "wash",
            "edge-wash",
            "lens-sky",
            "lens-lilac",
            "panel-code",
            "text",
            "strong",
            "muted",
            "dim",
            "key",
            "blue",
            "violet",
            "accent",
            "on-accent",
            "accent-bg",
            "active-ink",
            "literal",
            "kw",
          ].map((k) => [k, root.getPropertyValue("--" + k).trim()]),
        );
        const main = document.querySelector("#input");
        return {
          swatches,
          theme: root.colorScheme,
          themeBar: document.querySelector('meta[name="theme-color"][media*="' + root.colorScheme + '"]')
            ?.content,
          size: getComputedStyle(document.getElementById("thread")).fontSize,
          selected: [main.value, main.selectionStart, main.selectionEnd, main === document.activeElement],
          workspace: getComputedStyle(document.getElementById("workspace")).backgroundColor,
          chosen: getComputedStyle(document.querySelector(".room[aria-current=true] b")).color,
        };
      });
      assert.equal(values.theme, mode);
      assert.deepEqual(values.selected, ["不会发出的草稿", 1, 4, true]);
      assert.equal(values.size, "12px");
      const palette = values.swatches;
      assert.deepEqual(rgb(values.workspace), rgb(palette.bg));
      assert.equal(values.themeBar, palette.bg);
      for (const name of [
        "bg",
        "base",
        "raised",
        "focus",
        "glass",
        "sheet",
        "editor",
        "wash",
        "edge-wash",
        "panel-code",
      ]) {
        const [red, green, blue] = rgb(palette[name]);
        assert(blue >= red && green >= red, "unexpected amber surface: " + name);
      }
      for (const tint of ["lens-sky", "lens-lilac"]) {
        const [r, g, b] = rgb(palette[tint]);
        if (mode === "light") assert(r >= g && g > b, "light rim should be pale yellow");
        else assert(b > g && g > r, "dark rim should be deep blue");
      }
      const [r, g, b] = rgb(palette["accent-bg"]);
      assert(r >= 235 && g >= 211 && b < 120, "keep primary buttons yellow");
      const checks = [
        ...["text", "strong", "blue", "violet", "dim", "muted", "accent"].map((n) => [n, "bg"]),
        ["literal", "panel-code"],
        ["kw", "panel-code"],
        ["key", "base"],
        ["active-ink", "focus"],
        ["dim", "editor"],
        ["on-accent", "accent-bg"],
      ];
      const ratios = Object.fromEntries(
        checks.map(([a, b]) => [a + "/" + b, Number(contrast(palette[a], palette[b]).toFixed(2))]),
      );
      for (const [pair, ratio] of Object.entries(ratios))
        assert(ratio >= 4.5, name + " " + mode + " " + pair + " ratio " + ratio);
      assert(contrast(values.chosen, palette.focus) >= 4.5);
      report.push({ engine: name, mode, ratios, editorStateKept: true });
      console.log(
        name,
        mode,
        "PASS cool surfaces and yellow primary action; minimum token contrast",
        Math.min(...Object.values(ratios)),
      );
    }
  } finally {
    await browser.close();
  }
}
mkdirSync(resolve(base, "docs/glass/checks"), { recursive: true });
writeFileSync(resolve(base, "docs/glass/checks/appearance.json"), JSON.stringify(report, null, 2) + "\n");
