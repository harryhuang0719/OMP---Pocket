// Hardware-independent rendering checks. The sizes are the published WebKit Safari 27.1 CSS viewports.
// The fake segments and keyboard below deliberately exercise optional paths; they never ship to the site.
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
const base = dirname(dirname(fileURLToPath(import.meta.url)));
const viewports = [
  ["outer", 382, 580],
  ["outer-long", 382, 618],
  ["outer-wide", 594, 368],
  ["outer-wide-long", 594, 406],
  ["inner", 669, 867],
  ["inner-long", 669, 902],
  ["inner-wide", 951, 585],
  ["inner-wide-long", 951, 620],
  ["split", 385, 571],
  ["split-long", 385, 609],
];
const engine = process.argv[2] || "webkit";
const browser = await (engine === "webkit" ? webkit : chromium).launch({
  headless: true,
  ...(engine === "webkit" && process.env.POCKET_WEBKIT ? { executablePath: process.env.POCKET_WEBKIT } : {}),
});
const dir = join(base, process.env.POCKET_DUO_DIR || "docs/glass");
mkdirSync(dir, { recursive: true });
const url = pathToFileURL(join(base, "OMP-Pocket.html")).href + "#terminal";
const ctx = await browser.newContext({
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  viewport: { width: 382, height: 580 },
  colorScheme: "dark",
  locale: "zh-CN",
  ...(engine === "webkit"
    ? {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1",
      }
    : {}),
});
const p = await ctx.newPage();
p.setDefaultTimeout(4300);
const data = {
  engine,
  version: browser.version(),
  kind: "synthetic layout and input, no physical device",
  viewportCases: [],
  checks: [],
  errors: [],
};
p.on("pageerror", (e) => data.errors.push(e.message));
p.on("request", (r) => {
  if (!r.url().startsWith("file:") && !r.url().startsWith("data:"))
    data.errors.push("unexpected network request");
});
const $ = (id) => p.locator("#" + id);
const tap = (id) => $(id).tap();
const settle = async () => await p.waitForTimeout(255);
async function resize(w, h) {
  await p.setViewportSize({ width: w, height: h });
  await settle();
}
async function capture(key) {
  if (process.env.POCKET_SHOTS) await p.screenshot({ scale: "css", path: join(dir, key + ".png") });
}
const log = (s) => {
  data.checks.push(s);
  console.log("PASS", s);
};
async function fit(key, limits = {}) {
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const d = await p.evaluate(
    ({ key, limits }) => {
      const $ = (s) => document.querySelector(s),
        rect = (n) => n.getBoundingClientRect();
      const W = innerWidth,
        H = limits.height ?? innerHeight,
        T = limits.top ?? 0;
      const names =
        "header,#composer,#send,#input,#keys,#trialButtons,#busyActions,#menu,#choices,#statusBar,#jump,#info,#find,#reference,#drawer,#refBottom,#refBack,#refCopy,#refClose,#roomFilter,#refFull,#newSide";
      const hidden = (n) => n.hidden || !rect(n).height || !rect(n).width;
      const offenders = [];
      for (const n of document.querySelectorAll(names)) {
        if (hidden(n)) continue;
        const r = rect(n);
        if (r.left < -0.8 || r.top < T - 0.8 || r.bottom > H + T + 0.8 || r.right > W + 0.8)
          offenders.push([n.id || n.tagName, [r.left, r.top, r.right, r.bottom].map(Math.round)]);
      }
      const s = rect($("#shell")),
        feed = rect($("#feed")),
        width = document.documentElement.scrollWidth;
      const controls = [
        "#openDrawer",
        "#create",
        "#openInfo",
        "#send",
        "#slash",
        "#tabKey",
        "#upKey",
        "#downKey",
        "#leftKey",
        "#rightKey",
        "#miniKeys",
        "#kbdDown",
        "#lineKey",
        "#refToggle",
        "#refClose",
        "#findBtn",
        "#closeDrawer",
      ];
      const tiny = controls.flatMap((id) => {
        const n = $(id);
        if (!n || hidden(n)) return [];
        const r = rect(n);
        return r.width < 43.5 || r.height < 43.5 ? [id + " " + r.width + "×" + r.height] : [];
      });
      const ov = [
        "#thread",
        "#feed",
        "#workspace",
        "#reference",
        "#refScroll",
        "#roomScroll",
        "#menu",
      ].filter((s) => !hidden($(s)) && $(s).scrollWidth - $(s).clientWidth > 1);
      const visible = (id) => !hidden($(id));
      const sel = $("#name").textContent;
      return {
        key,
        W,
        H,
        viewport: [Math.round(s.width), Math.round(s.height)],
        state: $("#shell").className,
        feed: Math.round(feed.height),
        width,
        ov,
        offenders,
        tiny,
        keys: visible("#keys"),
        aside: visible("#drawer"),
        ref: visible("#reference"),
        title: sel,
        dupes:
          document.querySelectorAll("[id]").length -
          new Set([...document.querySelectorAll("[id]")].map((n) => n.id)).size,
      };
    },
    { key, limits },
  );
  if (d.dupes || d.offenders.length || d.ov.length || d.width > d.W || d.tiny.length || d.feed < 0) {
    await capture("failure-" + engine);
    throw Error(JSON.stringify(d));
  }
  return d;
}
async function runCommand(text) {
  await $("input").fill(text);
  await tap("send");
  await settle();
}
async function main() {
  await p.goto(url);
  await settle();
  const sample = await p.evaluate(() =>
    [...document.querySelectorAll("#entries .line")].map((n) => n.querySelector(".text").textContent),
  );
  assert.equal(sample.length, 4);
  for (const [id, w, h] of viewports) {
    await resize(w, h);
    const m = await fit(id);
    assert.ok(m.keys, id + " touch toolbar");
    assert.equal(m.aside, w >= 640, id + " session rail");
    assert.ok(m.feed >= (h <= 410 ? 214 : 355), id + " terminal height " + m.feed);
    data.viewportCases.push(m);
    if (!id.endsWith("long")) await capture(id);
    await tap("slash");
    await settle();
    await fit(id + "-palette");
    assert(await $("menu").isVisible());
    if (id === "outer") await capture("commands");
    await tap("closeMenu");
    await $("input").fill("");
  }
  log("10 published Duo sizes, touch controls, media query behavior, command palette and keyboard targets");
  await resize(951, 585);
  await $("roomFilter").fill("移动端");
  assert.equal(await p.locator("#rooms .room:visible").count(), 1);
  await p.locator("#rooms .room:visible").first().tap();
  await $("roomFilter").fill("");
  await p.locator("#entries .codeFold").last().tap();
  assert(!(await p.locator("#entries .codebody").last().isVisible()));
  await p.locator("#entries .codeFold").last().tap();
  assert(await p.locator("#entries .codebody").last().isVisible());
  await $("input").fill("暂存：界面布局");
  await p.locator("#entries .pin-code").first().tap();
  await settle();
  await fit("pin");
  assert(await $("reference").isVisible());
  assert((await $("refOutput").innerText()).includes("visualViewport"));
  assert.equal(await p.locator("#reference textarea").count(), 0);
  await tap("refWrap");
  assert.equal(await $("refWrap").getAttribute("aria-pressed"), "true");
  await p.locator("#feed").evaluate((n) => (n.scrollTop = n.scrollHeight));
  await settle();
  await capture("code-reference");
  await resize(669, 867);
  await fit("narrow dual");
  await capture("portrait-reference");
  assert(await $("reference").isVisible());
  await resize(382, 580);
  assert(await $("reference").isVisible());
  assert.equal(await $("input").inputValue(), "暂存：界面布局");
  assert.equal(await $("name").innerText(), "移动端适配");
  await fit("上下预览");
  assert.equal(await $("workspace").evaluate((n) => n.inert), false);
  await tap("refFull");
  await settle();
  assert.equal(await $("workspace").evaluate((n) => n.inert), true);
  await capture("folded-reference");
  await tap("refFull");
  await settle();
  assert(!(await $("workspace").evaluate((n) => n.inert)));
  await resize(951, 620);
  await settle();
  await tap("refBack");
  await p.locator(".preview-entry").filter({ hasText: "样本检查.csv" }).tap();
  await p.locator("#refOutput table.sheet-grid").waitFor();
  await fit("preview data sheet");
  await capture("two-panes");
  assert.equal(await $("name").innerText(), "移动端适配");
  assert.equal(await $("input").inputValue(), "暂存：界面布局");
  assert.equal(await p.locator("#refOutput textarea,#refSwap,#refSelect").count(), 0);
  await tap("refClose");
  log("code preview, wrap, responsive stacked reading, full screen, table and preserved draft");
  await $("input").fill("");
  await runCommand("/pin");
  assert(await $("reference").isVisible());
  await runCommand("/unpin");
  assert(!(await $("reference").isVisible()));
  await runCommand("/preview");
  assert(await $("reference").isVisible());
  await runCommand("/split");
  await runCommand("/viewport");
  assert((await $("clientOut").innerText()).includes("951"));
  await tap("openDrawer");
  await settle();
  assert(!(await $("drawer").isVisible()));
  await tap("openDrawer");
  assert(await $("drawer").isVisible());
  log("/pin /unpin /split /viewport and full-width reading mode");
  await resize(382, 580);
  await tap("openDrawer");
  await settle();
  await capture("outer-sessions");
  await $("roomFilter").fill("0a1f23fc");
  assert.equal(await p.locator("#rooms .room:visible").count(), 1);
  await p.locator("#rooms .room:visible").first().tap();
  assert.equal(await $("mode").innerText(), "只读");
  await $("input").fill("只读不可写");
  assert(await $("send").isDisabled());
  await tap("openDrawer");
  await p.locator("#rooms .room").nth(1).tap();
  await tap("findBtn");
  await $("query").fill("输入");
  await settle();
  assert((await $("hits").innerText()).split("/").at(-1) !== "0");
  await tap("prevHit");
  await tap("nextHit");
  await tap("closeFind");
  await tap("openInfo");
  await settle();
  await fit("info");
  await capture("info");
  await tap("closeInfo");
  log("drawer search by ID, read-only guard, find result navigation, info and sizing");
  for (const [w, h, t, r, b, l] of [
    [382, 580, 37, 8, 26, 7],
    [594, 368, 0, 42, 18, 40],
    [669, 867, 28, 19, 28, 8],
    [951, 585, 20, 34, 23, 17],
    [385, 571, 31, 0, 20, 9],
  ]) {
    await resize(w, h);
    await p.evaluate(
      (insets) => {
        for (const [k, v] of Object.entries(insets))
          document.documentElement.style.setProperty("--in" + k, v + "px");
        window.dispatchEvent(new Event("resize"));
      },
      { T: t, R: r, B: b, L: l },
    );
    await settle();
    const f = await fit("safe-" + w);
    const bounds = await p.evaluate(() =>
      [...document.querySelectorAll("header,#composer,#keys,#statusBar,#drawer:not([hidden])")]
        .filter((n) => n.clientWidth)
        .map((n) => {
          const a = n.getBoundingClientRect();
          return [a.left, a.right, a.top, a.bottom];
        }),
    );
    for (const [x, y, a, z] of bounds)
      assert(
        x >= l - 0.6 && y <= w - r + 0.6 && a >= t - 0.6 && z <= h - b + 0.6,
        "custom safe area " + w + JSON.stringify([x, y, a, z]),
      );
  }
  await p.evaluate(() => {
    for (const k of "TRBL") document.documentElement.style.removeProperty("--in" + k);
    window.dispatchEvent(new Event("resize"));
  });
  log("asymmetrical safe areas on all five layout families");
  await resize(382, 580);
  await $("input").fill("保留草稿，键盘测试");
  await p.evaluate(() => {
    const vv = window.visualViewport;
    Object.defineProperty(vv, "height", { configurable: true, value: 255 });
    Object.defineProperty(vv, "offsetTop", { configurable: true, value: 19 });
    vv.dispatchEvent(new Event("resize"));
  });
  await settle();
  await fit("keyboard", { height: 255, top: 19 });
  await capture("keyboard");
  assert.equal(await $("input").inputValue(), "保留草稿，键盘测试");
  if (await $("miniKeys").isVisible()) {
    await tap("miniKeys");
    assert(await $("keys").isVisible());
    await tap("lineKey");
  }
  await $("input").fill("/co");
  await settle();
  await fit("keyboard-palette", { height: 255, top: 19 });
  await p.evaluate(() => {
    const vv = window.visualViewport;
    delete vv.height;
    delete vv.offsetTop;
    vv.dispatchEvent(new Event("resize"));
  });
  await tap("closeMenu");
  await $("input").fill("");
  await settle();
  log("synthetic visualViewport height 255, offset 19, preserved input, alternate touch keys and menu");
  await resize(951, 585);
  const simulate = async (segments) => {
    await p.evaluate((rows) => {
      Object.defineProperty(window, "viewport", {
        configurable: true,
        value: { segments: rows.map((r) => new DOMRect(...r)) },
      });
      window.dispatchEvent(new Event("resize"));
    }, segments);
    await settle();
  };
  await simulate([
    [0, 0, 467, 585],
    [481, 0, 470, 585],
  ]);
  assert((await $("shell").getAttribute("class")).includes("book"));
  await fit("book");
  await tap("refToggle");
  await settle();
  await fit("book-compare");
  const bounds = await p.evaluate(() => [
    document.querySelector("#workspace").getBoundingClientRect().right,
    document.querySelector("#reference").getBoundingClientRect().left,
  ]);
  assert(bounds[0] <= 467.5 && bounds[1] >= 480.5);
  await capture("book");
  await tap("refClose");
  await simulate([]);
  await resize(669, 867);
  await simulate([
    [0, 0, 669, 424],
    [0, 440, 669, 427],
  ]);
  const i = await fit("laptop");
  assert(i.state.includes("laptop"));
  await capture("laptop");
  await tap("refToggle");
  await settle();
  await fit("laptop-reference");
  await capture("laptop-reference");
  await tap("refClose");
  await simulate([]);
  log(
    "synthetic book / laptop viewport segment rectangles, non-overlap at fold and continuous layout fallback",
  );
  await resize(385, 571);
  await $("input").fill("测试".repeat(600));
  await fit("multiline");
  await $("input").fill("");
  await p.evaluate(() => {
    document.getElementById("feed").scrollTop = 50;
  });
  await settle();
  await tap("jump");
  await settle();
  assert(await $("jump").isHidden());
  for (const v of [
    [320, 568],
    [430, 932],
    [768, 1024],
    [1280, 800],
    [1920, 1080],
    [3840, 2160],
  ]) {
    await resize(...v);
    await fit("general-" + v.join("x"));
  }
  assert.deepEqual(data.errors, []);
  log(
    "long input and general widths through 3840 CSS pixels; no page errors, duplicate IDs or external network",
  );
}
try {
  await main();
  writeFileSync(join(dir, engine + "-matrix.json"), JSON.stringify(data, null, 2) + "\n");
} catch (e) {
  await capture("failure-" + engine);
  throw e;
} finally {
  await browser.close();
}
