// Browser interaction tests use only the self-contained sample. No pair request or real session is involved.
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
const base = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  dir = resolve(base, process.env.POCKET_DUO_DIR || "docs/glass"),
  results = [];
mkdirSync(resolve(dir, "checks"), { recursive: true });
const frames = [
  [382, 580, 255, 19],
  [382, 618, 322, 0],
  [385, 571, 235, 12],
  [594, 368, 156, 7],
  [669, 867, 465, 31],
  [951, 585, 273, 0],
  [320, 568, 186, 25],
  [430, 840, 445, 13],
];
for (const [engine, runtime] of Object.entries({ webkit, chromium })) {
  const browser = await runtime.launch({ headless: true });
  try {
    const ctx = await browser.newContext({
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      viewport: { width: 382, height: 580 },
      locale: "zh-CN",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(3800);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (!r.url().match(/^(file|data):/)) errors.push("unexpected external request");
    });
    const $ = (id) => page.locator("#" + id);
    const tap = (id) => $(id).tap();
    const pause = async (ms = 190) => page.waitForTimeout(ms);
    const edit = $("input");
    const cursor = () =>
      edit.evaluate((n) => [n.selectionStart, n.selectionEnd, document.activeElement === n]);
    const motion = async (height, top = 0) => {
      await page.evaluate(
        ([h, t]) => {
          const v = window.visualViewport;
          if (h) {
            Object.defineProperty(v, "height", { configurable: true, value: h });
            Object.defineProperty(v, "offsetTop", { configurable: true, value: t });
          } else {
            delete v.height;
            delete v.offsetTop;
          }
          v.dispatchEvent(new Event("resize"));
          v.dispatchEvent(new Event("scroll"));
        },
        [height, top],
      );
      await pause();
    };
    const shot = async (name, w, h, t) => {
      if (engine === "webkit" && process.env.POCKET_SHOTS)
        await page.screenshot({
          path: resolve(dir, name + ".png"),
          scale: "css",
          clip: { x: 0, y: t, width: w, height: h },
        });
    };
    const load = async (name) => {
      await page.goto(pathToFileURL(name).href + "#terminal");
      await pause();
    };
    const measure = async ([width, height, v, t], prior = false) => {
      await motion(0);
      await edit.blur();
      await page.setViewportSize({ width, height });
      await pause();
      await edit.fill("核对最后两行");
      await motion(v, t);
      const m = await page.evaluate(() => {
        const rect = (id) => document.getElementById(id).getBoundingClientRect(),
          f = rect("feed");
        const area = rect("entries");
        return {
          feed: f.height,
          input: rect("input").height,
          transcript: Math.round(area.height * 10) / 10,
          line: parseFloat(getComputedStyle(document.getElementById("thread")).lineHeight),
          inline: document.body.classList.contains("inline-keys"),
        };
      });
      if (!prior) assert.equal(m.inline, v < 370, JSON.stringify([width, v, m]));
      return m;
    };
    const contained = async (v, t) => {
      const glitch = await page.evaluate(
        ([v, t]) => {
          const ids = [
            "miniKeys",
            "leftKey",
            "rightKey",
            "upKey",
            "downKey",
            "slash",
            "tabKey",
            "lineKey",
            "kbdDown",
            "send",
            "input",
            "escapeKey",
            "copyKey",
          ];
          const boxes = ids
            .map((id) => ({ id, b: document.getElementById(id).getBoundingClientRect() }))
            .filter(({ b }) => b.width && b.height);
          const errs = [];
          for (const id of ["leftKey", "rightKey", "escapeKey", "miniKeys", "kbdDown", "send", "input"])
            if (!boxes.some((o) => o.id === id)) errs.push("missing " + id);
          const inline = document.body.classList.contains("inline-keys");
          const w = document.getElementById("workspace").clientWidth;
          if (!inline || w >= 496) {
            for (const id of ["upKey", "downKey", "tabKey"])
              if (!boxes.some((v) => v.id === id)) errs.push("missing " + id);
          }
          const escape = document.getElementById("escapeKey");
          const r = escape.getBoundingClientRect();
          if (!escape.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
            errs.push("Esc covered");
          for (const { id, b } of boxes) {
            if (
              b.left < -0.6 ||
              b.top < t - 0.6 ||
              b.right > innerWidth + 0.6 ||
              b.bottom > v + t + 0.6 ||
              b.width < 43.5 ||
              b.height < 43.5
            )
              errs.push([id, b.toJSON()]);
            for (const { id: q, b: c } of boxes)
              if (
                q !== id &&
                Math.min(b.right, c.right) - Math.max(b.left, c.left) > 0.5 &&
                Math.min(b.bottom, c.bottom) - Math.max(b.top, c.top) > 0.5
              )
                errs.push("overlap " + id + " " + q);
          }
          const menu = document.getElementById("menu").getBoundingClientRect();
          if (menu.height && (menu.top < t - 1 || menu.bottom > v + t)) errs.push("menu outside viewport");
          return errs;
        },
        [v, t],
      );
      assert.deepEqual(glitch, [], engine + " vv=" + v + " " + JSON.stringify(glitch));
    };
    const report = {
      engine,
      version: browser.version(),
      environment: "mobile with synthetic visible viewport, isolated sample",
      screens: [],
    };
    const initial = process.env.POCKET_PREVIOUS;
    let old = [];
    if (initial) {
      await load(initial);
      for (const frame of frames) old.push(await measure(frame, true));
    }
    await load(resolve(base, "OMP-Pocket.html"));
    for (const [i, frame] of frames.entries()) {
      const [w, h, v, t] = frame,
        m = await measure(frame);
      assert(m.feed >= v - (v < 370 ? 72 : 117), "reduced chrome " + JSON.stringify(m));
      assert(m.input >= 44);
      await contained(v, t);
      report.screens.push({
        w,
        h,
        visible: v,
        offset: t,
        ...m,
        ...(old[i] ? { previous: old[i], feedGain: m.feed - old[i].feed } : {}),
      });
      if (i === 0) await shot("keyboard-esc", w, v, t);
      if (w === 594) await shot("keyboard-landscape", w, v, t);
      await edit.fill("/co");
      await pause();
      await contained(v, t);
      assert(await $("choices").isVisible());
      if (w >= 366) assert(await $("tabKey").isVisible());
      await tap("escapeKey");
      assert(!(await $("menu").isVisible()));
      assert.equal(await edit.inputValue(), "/co");
      assert((await cursor())[2], "Esc should keep keyboard for a dismissed command list");
      await tap("escapeKey");
      assert.equal(await edit.inputValue(), "");
      await edit.fill("核对最后两行");
      await pause();
      await tap("miniKeys");
      await pause();
      await contained(v, t);
      assert.equal(await $("tabKey").isVisible(), m.inline || w >= 400);
      assert(await $("escapeKey").isVisible());
      assert((await cursor())[2], "toggle retained editor");
      if (i === 0) await shot("keyboard-expanded", w, v, t);
      await edit.fill("/co");
      await pause();
      await contained(v, t);
      assert(await $("choices").isVisible());
      if (i === 0) await shot("keyboard-command", w, v, t);
      if (m.inline) {
        await tap("downKey");
        await tap("tabKey");
        assert.equal((await edit.inputValue()).trim(), "/context");
      }
      await tap("kbdDown");
      await motion(0);
      assert(!(await cursor())[2]);
      assert(await $("openDrawer").isVisible());
      assert(await $("leftKey").isVisible());
    }
    await page.setViewportSize({ width: 382, height: 580 });
    await pause();
    const glyphs = ["我", "👩🏽‍💻", "e\u0301", "🇨🇳", "\n", "中", "👨‍👩‍👧‍👧", "!"];
    const draft = glyphs.join("");
    await edit.fill(draft);
    await motion(255, 19);
    let i = draft.length;
    for (const glyph of [...glyphs].reverse()) {
      await tap("leftKey");
      i -= glyph.length;
      assert.deepEqual(await cursor(), [i, i, true], "previous " + glyph);
    }
    await tap("leftKey");
    assert.deepEqual(await cursor(), [0, 0, true]);
    for (const glyph of glyphs) {
      await tap("rightKey");
      i += glyph.length;
      assert.deepEqual(await cursor(), [i, i, true], "next " + glyph);
    }
    for (const [key, at] of [
      ["leftKey", 1],
      ["rightKey", 8],
    ]) {
      await edit.evaluate((n) => n.setSelectionRange(1, 8));
      await tap(key);
      assert.deepEqual(await cursor(), [at, at, true]);
    }
    const compose = (name) =>
      edit.evaluate((n, t) => n.dispatchEvent(new CompositionEvent(t, { data: "编", bubbles: true })), name);
    await compose("compositionstart");
    // Change the two viewports while the same editor is composing text. Never dismiss or re-focus it.
    for (const [width, height, visual, offset] of [
      [669, 867, 465, 31],
      [951, 585, 273, 0],
      [385, 571, 235, 12],
      [382, 580, 255, 19],
    ]) {
      await page.setViewportSize({ width, height });
      await motion(visual, offset);
      await contained(visual, offset);
      assert.deepEqual(await cursor(), [8, 8, true], "cursor retained through a fold during composition");
      assert.equal(await edit.inputValue(), draft);
    }
    await tap("leftKey");
    assert.deepEqual(await cursor(), [8, 8, true]);
    // A composing Enter belongs to the IME. A synthetic native press without an actual IME would insert a newline.
    await edit.evaluate((n) =>
      n.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
      ),
    );
    await edit.evaluate((n) => n.form.requestSubmit());
    assert.deepEqual(await cursor(), [8, 8, true]);
    assert.equal(await edit.inputValue(), draft);
    await compose("compositionend");
    await pause();
    await edit.fill("长行草稿切换输入控件时保持最后一行可见。".repeat(16));
    const tail = () => edit.evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight);
    assert((await tail()) < 2, "scroll to newly entered text");
    await tap("miniKeys");
    await pause();
    assert((await tail()) < 2, "wider editor scroll");
    await tap("miniKeys");
    await pause();
    assert((await tail()) < 2, "narrow editor scroll");
    await edit.fill("0123456789ABCDEFGHIJKLMN");
    await pause();
    const rect = await $("leftKey").boundingBox();
    await page.mouse.move(rect.x + 20, rect.y + 23);
    await page.mouse.down();
    await pause(720);
    const pressed = (await cursor())[0];
    await page.mouse.up();
    await pause(220);
    const released = (await cursor())[0];
    assert(
      pressed <= 21 && released >= 10 && released <= pressed && pressed - released <= 2,
      JSON.stringify({ pressed, released }),
    );
    await pause(200);
    assert.equal((await cursor())[0], released);
    await tap("rightKey");
    assert.equal((await cursor())[0], released + 1);
    const retained = await edit.inputValue();
    await tap("kbdDown");
    await motion(0);
    assert.equal(await edit.inputValue(), retained);
    await tap("openDrawer");
    await page.locator("#rooms .room").nth(1).tap();
    await edit.fill("另一个草稿");
    await tap("openDrawer");
    await page.locator("#rooms .room").first().tap();
    await pause();
    assert.equal(await edit.inputValue(), retained);
    assert.equal((await cursor())[0], released + 1);
    await edit.focus();
    await page.setViewportSize({ width: 382, height: 277 });
    await pause();
    assert(await $("kbdDown").isVisible(), "layout viewport resize also detected");
    await contained(277, 0);
    await page.setViewportSize({ width: 382, height: 580 });
    await pause();
    assert(await $("kbdDown").isHidden());
    // Smallest landscape keyboard with an active task, completion and both toolbar variants.
    await page.setViewportSize({ width: 594, height: 368 });
    await pause();
    await edit.fill("检查横屏下的活动状态");
    await tap("send");
    await edit.fill("/co");
    await motion(156, 7);
    for (const full of [false, true]) {
      if (full) await tap("miniKeys");
      await contained(156, 7);
      assert(await $("busyActions").isVisible());
      const hit = await page.evaluate(() => {
        const id = document.getElementById("stop");
        const r = id.getBoundingClientRect();
        const list = document.getElementById("choices").getBoundingClientRect();
        const first = document.querySelector("#choices .option").getBoundingClientRect();
        return [
          id.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
          r.width >= 44 && r.height >= 44,
          list.top >= 7 && first.bottom <= list.bottom + 0.5 && first.top >= list.top - 0.5,
        ];
      });
      assert.deepEqual(hit, [true, true, true]);
      if (full) await shot("keyboard-running", 594, 156, 7);
    }
    await tap("stop");
    assert(await $("busyActions").isHidden());
    assert.equal(await edit.inputValue(), "/co");
    assert.deepEqual(errors, []);
    report.checks = [
      "Esc on compact and full rows, dismiss without sending",
      "touch target size & geometry",
      "palette and Tab",
      "grapheme movement",
      "selection",
      "IME",
      "fold and unfold while composing with keyboard visible",
      "multiline caret",
      "hold/release",
      "keyboard dismissal",
      "per-room draft and caret",
      "layout viewport shrink",
      "busy landscape palette and stop",
    ];
    console.log(
      engine,
      "PASS",
      report.screens.map((m) => (m.previous ? [m.visible, m.feed, m.feedGain] : [m.visible, m.feed])),
      "hold steps",
      24 - released,
    );
    results.push(report);
  } finally {
    await browser.close();
  }
}
// Local reruns without a previous build must not replace the release comparison.
const receipt = process.env.POCKET_PREVIOUS ? "keyboard.json" : "keyboard-local.json";
writeFileSync(resolve(dir, "checks", receipt), JSON.stringify(results, null, 2) + "\n");
