// Replay portrait, landscape, Safari, resized windows and both sides of the
// layout breakpoints. Serve no data and never contact a live Pocket host.
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
const dir = dirname(fileURLToPath(import.meta.url)),
  root = resolve(dir, ".."),
  url = pathToFileURL(resolve(root, "OMP-Pocket.html")).href;
// Width, height, top and bottom insets, horizontal inset, keyboard edges.
// The rows include measured simulator frames and synthetic stress sizes.
const fsizes = [
  [320, 568, 20, 0, 0, 260, 131],
  [375, 667, 20, 0, 0, 366, 145],
  [414, 736, 20, 0, 0, 397, 195],
  [375, 812, 50, 34, 50, 434, 120],
  [390, 844, 47, 34, 47, 485, 153],
  [393, 852, 59, 34, 59, 485, 150],
  [402, 874, 62, 34, 62, 505, 154],
  [414, 896, 48, 34, 48, 513, 163],
  [428, 926, 48, 34, 48, 526, 173],
  [430, 932, 59, 34, 59, 530, 177],
  [440, 956, 62, 34, 62, 568, 192],
  [466, 678, 0, 34, 84, 338, 193],
  [669, 951, 82, 34, 84, 516, 323],
  [744, 1133, 24, 20, 0, 695, 340],
  [756, 1158, 32, 20, 0, 818, 328],
  [768, 1024, 20, 0, 0, 610, 351],
  [810, 1080, 24, 20, 0, 654, 361],
  [820, 1180, 24, 20, 0, 728, 355],
  [834, 1194, 24, 20, 0, 720, 365],
  [834, 1210, 32, 20, 0, 870, 406],
  [1024, 1366, 24, 20, 0, 918, 458],
  [1032, 1376, 32, 20, 0, 973, 534],
];
const matrix = [];
for (let [w, h, t, b, s, v, u] of fsizes) {
  const fold = w === 466 || w === 669,
    tab = w >= 720;
  matrix.push([w, h, t, fold && w === 466 ? 84 : 0, b, 0, v, true]);
  matrix.push([h, w, tab ? t : 0, s, tab ? b : fold ? 34 : b ? 20 : 0, fold ? 0 : s, u, true]);
}
for (const w of [
  320, 333, 340, 351, 352, 359, 360, 365, 366, 374, 375, 382, 385, 389, 390, 395, 396, 399, 400, 412, 415,
  416, 430, 443, 444, 464, 465, 466, 478, 495, 496, 510, 535, 539, 540, 541, 550, 555, 556, 568, 580, 594,
  595, 600, 619, 620, 624, 625, 630, 639, 640, 650, 668, 669, 690, 700, 719, 720, 744, 745, 756, 765, 768,
  769, 770, 779, 780, 800, 834, 839, 840, 860, 897, 900, 920, 940, 950, 951, 975, 980, 1000, 1010, 1023, 1024,
  1032, 1099, 1100, 1129, 1130, 1150, 1180, 1189, 1190, 1194, 1199, 1200, 1210, 1366, 1376, 1512, 1920,
]) {
  const h = w < 520 ? 705 : 823;
  matrix.push([w, h, 24, 0, 20, 0, Math.min(380, h - 390), true, 1032, 1376]);
}
for (const [w, h] of [
  [320, 470],
  [356, 489],
  [375, 548],
  [390, 621],
  [402, 714],
  [430, 725],
  [480, 385],
  [505, 342],
  [568, 288],
  [598, 281],
  [650, 310],
  [690, 312],
  [726, 331],
  [752, 367],
  [765, 355],
  [800, 394],
  [870, 343],
  [956, 382],
  [1000, 440],
  [1024, 600],
  [1194, 738],
  [1280, 720],
  [1920, 1080],
]) {
  matrix.push([w, h, 0, 0, 0, 0, Math.max(119, Math.round(h * 0.48)), false, 1032, 1376]);
}
for (const [w, h, k, inset] of [
  [874, 338, 58, 62],
  [812, 311, 58, 50],
  [956, 371, 81, 62],
  [667, 313, 97, 0],
  [568, 247, 59, 0],
  [750, 334, 78, 45],
  [500, 250, 86, 0],
])
  matrix.push([w, h, 0, inset, 20, inset, k, false, w, h]);
// Narrow and wide iPad windows with title buttons overlaying the first row.
for (const [w, h, t, k] of [
  [320, 480, 10, 204],
  [375, 486, 10, 250],
  [420, 530, 10, 288],
  [486, 375, 10, 186],
  [555, 770, 10, 440],
  [600, 610, 10, 318],
  [640, 525, 10, 307],
  [700, 815, 10, 377],
  [740, 810, 10, 474],
  [768, 600, 32, 359],
  [860, 595, 32, 350],
  [996, 710, 32, 328],
  [1104, 890, 32, 451],
  [1280, 920, 32, 540],
])
  matrix.push([w, h, t, 0, 10, 0, k, true, 1032, 1376]);
const mode = process.argv[2] || "webkit",
  engine = mode === "webkit" ? webkit : chromium,
  browser = await engine.launch();
const out = [],
  fail = [],
  errors = [];
assert(["webkit", "chromium"].includes(mode));
async function read(p, params, label) {
  return p.evaluate(([w, h, top, right, bottom, left, key, app, sw, sh, step]) => {
    const n = (id) => document.getElementById(id),
      r = (id) => n(id).getBoundingClientRect(),
      vis = (e) => e.offsetWidth && e.offsetHeight && !e.closest("[hidden]"),
      errs = [];
    const visible = step === "rest" ? h : key;
    const a = [
      ...document.querySelectorAll(
        "#sessionHeader button,#toolsNav button,#composer button,#keys button,#statusBar button,#sessionMeta",
      ),
    ].filter(vis);
    if (step === "menu")
      a.push(...[...document.querySelectorAll("#menuTitle button,.option.active")].filter(vis));
    const info = {
      w,
      h,
      visible,
      app,
      step,
      actual: document.body.classList.contains("keyboard"),
      usable: r("feed").width,
      transcript: r("feed").height,
      editor: r("input").width,
      bar: r("keys").height,
      drawer: r("drawer").width,
      meta: Math.round(r("sessionMeta").width),
      controls: a.length,
    };
    if (Math.abs(r("shell").height - visible) > 1) errs.push("height=" + r("shell").height);
    if (!!info.actual !== (step !== "rest")) errs.push("keyboard");
    if (visible >= 114 && r("feed").height < Math.min(35, visible * 0.18)) errs.push("shortFeed");
    if (
      step === "rest" &&
      app &&
      w > h &&
      left >= 44 &&
      right >= 44 &&
      r("workspace").bottom > h - bottom + 0.5
    )
      errs.push("homeIndicator");
    if (step !== "rest" && r("input").width < 140 && w <= 440 && visible - top >= 330)
      errs.push("narrowComposer");
    if (step !== "rest" && Math.abs(Math.max(r("composer").bottom, r("keys").bottom) - visible) > 1)
      errs.push("keyboardGap");
    if (app && bottom === 10 && step === "rest" && !info.drawer && r("openDrawer").left < 64)
      errs.push("windowButtons");
    if (step === "menu" && (!document.querySelector(".option.active") || r("choices").height < 43))
      errs.push("unusableCompletion");
    if (
      step === "edit" &&
      w <= 440 &&
      visible - top >= 330 &&
      (!r("tabKey").width || !r("upKey").width || !r("downKey").width)
    )
      errs.push("missingKey");
    for (let id of [
      "shell",
      "workspace",
      "composer",
      "keys",
      "statusBar",
      "sessionHeader",
      "toolsNav",
      "menu",
    ]) {
      const e = n(id);
      if (vis(e) && e.scrollWidth > e.clientWidth + 1)
        errs.push("scroll:" + id + ":" + (e.scrollWidth - e.clientWidth));
    }
    if (info.editor < 44) errs.push("editor");
    if (r("input").bottom > visible + 1 || r("input").top < -0.5) errs.push("outside");
    if (step === "rest" && info.meta < 56) errs.push("smallTitle");
    if (step === "rest" && !r("openDrawer").width) errs.push("missingNav");
    if (!r("escapeKey").width) errs.push("esc");
    if (step === "menu" && (!r("menu").height || r("menu").top < -0.5 || r("menu").bottom > visible + 1))
      errs.push("menu");
    for (let e of a) {
      const q = e.getBoundingClientRect(),
        id = e.id || e.className;
      if (q.left < -0.5 || q.top < -0.5 || q.right > w + 0.5 || q.bottom > visible + 0.5)
        errs.push("clipped:" + id);
      if (id !== "sessionMeta" && !e.classList.contains("option") && (q.width < 43.4 || q.height < 43.4))
        errs.push("tiny:" + id);
      if (e.disabled || (id === "sessionMeta" && step !== "rest")) continue;
      const mid = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
      if (!mid || !e.contains(mid)) errs.push("obstructed:" + id + ":" + (mid?.id || mid?.tagName));
    }
    info.errs = errs;
    return info;
  }, params.concat(label));
}
try {
  const p = await browser.newPage({
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "light",
    locale: "zh-CN",
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(3500);
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.addInitScript(() => {
    window.frameMock = { native: location.search !== "?browser", width: 375, height: 667 };
    for (const k of ["width", "height"])
      Object.defineProperty(screen, k, {
        get() {
          return window.frameMock[k] || 0;
        },
        configurable: true,
      });
    Object.defineProperty(navigator, "standalone", {
      get() {
        return window.frameMock.native;
      },
      configurable: true,
    });
  });
  p.on("request", (r) => {
    if (!/^(file|data):/.test(r.url())) errors.push("unexpected network");
  });
  await p.goto(url + "#terminal");
  let wasApp = true;
  for (const [idx, args] of matrix.entries()) {
    if (idx % 12 === 0) await p.emulateMedia({ colorScheme: idx % 24 === 0 ? "light" : "dark" });
    const [w, h, t, r, b, l, k, app, sw = w, sh = h] = args;
    if (app !== wasApp) {
      await p.goto((app ? url : url + "?browser") + "#terminal");
      wasApp = app;
    }
    const tuple = [w, h, t, r, b, l, k, app, sw, sh];
    await p.evaluate(() => document.getElementById("input").blur());
    await p.setViewportSize({ width: w, height: h });
    for (let phase of ["rest", "edit", "menu"]) {
      await p.evaluate(
        ([w, h, t, r, b, l, k, app, sw, sh, phase]) => {
          let f = document.getElementById("input"),
            active = phase !== "rest";
          window.frameMock = { native: app, width: sw, height: sh };
          for (let [key, value] of Object.entries({ T: t, R: r, B: b, L: l }))
            document.documentElement.style.setProperty("--in" + key, value + "px");
          Object.defineProperty(visualViewport, "height", { value: active ? k : h, configurable: true });
          if (active) f.focus({ preventScroll: true });
          else f.blur();
          f.value = phase === "edit" ? "一段测试文字" : phase === "menu" ? "/co" : "";
          f.dispatchEvent(new Event("input", { bubbles: true }));
          window.dispatchEvent(new Event("resize"));
          visualViewport.dispatchEvent(new Event("resize"));
          return new Promise((ok) =>
            requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok))),
          );
        },
        [...tuple, phase],
      );
      const info = await read(p, tuple, phase);
      out.push(info);
      if (info.errs.length) fail.push(info);
    }
  }
  await runKeyboardChecks(p);
} finally {
  await browser.close();
}
const loc = process.env.POCKET_SCREEN_DIR || resolve(root, "docs/glass/checks");
mkdirSync(loc, { recursive: true });
writeFileSync(resolve(loc, "grid-" + mode + ".json"), JSON.stringify({ out, fail, errors }, null, 2));
let cnt = {};
for (let f of fail) for (let e of f.errs) cnt[e] = (cnt[e] ?? 0) + 1;
if (fail.length) console.log(mode, cnt, fail.slice(0, 6));
assert.equal(out.length, matrix.length * 3);
assert.deepEqual(errors, []);
assert.equal(fail.length, 0);
console.log(
  mode,
  "PASS",
  matrix.length,
  "viewport profiles,",
  out.length,
  "states: reading, typing and slash completion",
);

// Replay measurements from the system keyboard, including transient frames.
// These checks use real Playwright taps on the unmodified terminal controls.
async function runKeyboardChecks(p) {
  const input = p.locator("#input");
  const set = async ({ w, h, screenW = w, screenH = h, shown = h, edges = [0, 0, 0, 0], app = true }) => {
    await p.setViewportSize({ width: w, height: h });
    await p.evaluate(
      ({ w, h, screenW, screenH, shown, edges, app }) => {
        window.frameMock = { width: screenW, height: screenH, native: app };
        for (const [i, k] of [..."TRBL"].entries())
          document.documentElement.style.setProperty("--in" + k, edges[i] + "px");
        Object.defineProperty(visualViewport, "height", { value: shown, configurable: true });
        window.dispatchEvent(new Event("resize"));
        visualViewport.dispatchEvent(new Event("resize"));
        return new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
      },
      { w, h, screenW, screenH, shown, edges, app },
    );
    return p.evaluate(() => {
      const rect = (id) => document.getElementById(id).getBoundingClientRect();
      return {
        bottom: Math.round(Math.max(rect("keys").bottom, rect("composer").bottom)),
        height: rect("shell").height,
        signal: document.getElementById("viewInfo").title,
        caret: document.getElementById("input").selectionStart,
      };
    });
  };
  const typed = "旋转后继续输入";
  const phone = { w: 402, h: 874, edges: [62, 0, 34, 0] };
  await set(phone);
  await input.fill(typed);
  await input.evaluate((n) => n.setSelectionRange(2, 2));
  const tall = await set({ ...phone, shown: 505 });
  assert.equal(tall.bottom, 505);
  const wide = { w: 874, h: 402, screenW: 402, screenH: 874, edges: [0, 62, 20, 62] };
  const first = await set({ ...wide, shown: 334 });
  assert(first.bottom >= 64 && first.bottom <= 154, JSON.stringify(first));
  assert.equal((await set({ ...wide, shown: 154 })).bottom, 154);
  await set({ ...phone, shown: 505 });
  const repeated = await set({ ...wide, shown: 334 });
  assert.equal(repeated.bottom, 154);
  assert.equal(repeated.caret, 2);
  assert.equal(await input.inputValue(), typed);
  await p.locator("#escapeKey").tap();
  assert.equal(await input.inputValue(), typed);
  await set(wide);
  const pad = { w: 834, h: 1210, edges: [32, 0, 20, 0] },
    rot = { ...pad, w: 1210, h: 834, screenW: 834, screenH: 1210 };
  await set(pad);
  await input.focus();
  assert.equal((await set({ ...pad, shown: 870 })).bottom, 870);
  for (const laggingScreen of [false, true]) {
    await set({ ...rot, h: 1210, shown: 870 });
    await set({ ...rot, shown: 406 });
    assert.equal((await set({ ...rot, shown: 192.9 })).bottom, 406);
    await set({ ...pad, h: 834, shown: 192.9 });
    // Sometimes resize is delivered with the new layout height while screen.height
    // is still square. Reproduce that ordering without relying on scheduler timing.
    if (laggingScreen) await set({ ...pad, screenH: 834, shown: 192.9 });
    await set({ ...pad, shown: 870 });
    const original = await set({ ...pad, shown: 413.3 });
    assert.equal(original.bottom, 870, JSON.stringify({ laggingScreen, original }));
    assert.equal(await input.inputValue(), typed);
  }
  await p.locator("#escapeKey").tap();
  await set(pad);
  const win = { w: 375, h: 486, screenW: 756, screenH: 1158, edges: [10, 0, 10, 0] };
  await set(win);
  await p.locator("#openDrawer").tap();
  assert(await p.locator("#drawer.open").isVisible());
  await p.locator("#closeDrawer").tap();
  await p.locator("#sessionMeta").tap();
  assert(await p.locator("#info").isVisible());
  await p.locator("#closeInfo").tap();
  await input.focus();
  assert.equal((await set({ ...win, shown: 250 })).bottom, 250);
  await p.locator("#escapeKey").tap();
  await set(win);
  await set({ w: 996, h: 710, screenW: 756, screenH: 1158, edges: [32, 0, 10, 0] });
  assert.equal(await input.inputValue(), typed);
  await set({ w: 951, h: 823, screenW: 1032, screenH: 1376, edges: [24, 0, 20, 0] });
  assert.equal(await p.locator("#shell").evaluate((n) => n.clientHeight), 823);
  await p.goto(url + "?browser#terminal");
  const browserWide = { ...wide, h: 338, app: false };
  await set(browserWide);
  await input.fill("/co");
  assert.equal((await set({ ...browserWide, shown: 58 })).bottom, 58);
  await p.locator("#downKey").tap();
  await p.locator("#tabKey").tap();
  assert.equal((await input.inputValue()).trim(), "/context");
  await p.locator("#escapeKey").tap();
  await p.locator("#kbdDown").tap();
  await set(browserWide);
  assert(!(await p.locator("#miniKeys").isVisible()));
}
