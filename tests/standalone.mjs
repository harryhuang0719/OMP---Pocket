// Visible-viewport dimensions reconstructed from the three 3x user screenshots.
// No user image, session content, profile, or identifier is read by this test.
import { webkit, chromium } from "playwright";
import { resolve, dirname } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const base = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  dest = resolve(base, "docs/glass");
mkdirSync(resolve(dest, "checks"), { recursive: true });
const sample = pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal";
const rawWide = [82, 84, 34, 0],
  rawTall = [82, 0, 34, 0];
// label, layout width and height, exposed safe area, visible keyboard height,
// screen width and height (can differ from the web view), offsetTop.
const cases = [
  ["wide", 951, 669, rawWide],
  ["tall", 669, 951, rawTall],
  ["typing-wide", 951, 669, [0, 84, 34, 0], 323],
  ["typing-tall", 669, 516, rawTall, 516, 669, 951],
  ["rotated-wide", 951, 323, rawWide, 323, 951, 669],
  ["rotated-tall", 669, 951, rawTall, 516, 669, 951, 12],
  ["webview-inset", 867, 553, rawWide, 0, 951, 669],
  ["webview-inset-tall", 669, 835, rawTall, 0, 669, 951],
  ["left-edge", 951, 669, [82, 0, 34, 84]],
  ["no-insets", 951, 669, [0, 0, 0, 0]],
  ["cover", 382, 673, [52, 0, 30, 0]],
  ["cover-keyboard", 382, 673, [52, 0, 30, 0], 295],
  ["cover-landscape", 671, 382, [0, 77, 19, 0]],
  ["cover-short", 594, 368, [0, 0, 0, 0], 156],
  ["split", 385, 609, [24, 0, 22, 0]],
  ["tablet", 1024, 1366, [24, 0, 21, 0]],
  ["small", 320, 568, [20, 0, 0, 0]],
  ["desk", 1440, 840, [0, 0, 0, 0]],
];
for (const [engine, impl] of Object.entries({ webkit, chromium })) {
  const browser = await impl.launch({ headless: true });
  const info = {
    engine,
    version: browser.version(),
    mode: "simulated Home Screen layout and keyboard, no physical device or system compositor",
    cases: [],
    extra: [],
  };
  const shot = async (p, key, c) => {
    if (engine === "webkit" && process.env.POCKET_SHOTS)
      await p.screenshot({
        path: resolve(dest, key + ".png"),
        scale: "css",
        animations: "disabled",
        clip: { x: 0, y: c[7] || 0, width: c[1], height: c[4] || c[2] },
      });
  };
  const check = async (c, prior = false) => {
    const [label, width, height, bounds, vh = 0, sw = width, sh = height, top = 0] = c;
    const ctx = await browser.newContext({
      viewport: { width, height },
      screen: { width: sw, height: sh },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
      colorScheme: "dark",
      locale: "zh-CN",
    });
    const errors = [];
    const p = await ctx.newPage();
    p.setDefaultTimeout(3900);
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!r.url().match(/^(file|data):/)) errors.push("unexpected network");
    });
    await p.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
    );
    const $ = (id) => p.locator("#" + id);
    const tap = (id) => $(id).tap();
    const wait = (ms = 235) => p.waitForTimeout(ms);
    const draft = "保留输入，继续检查";
    try {
      await p.goto(prior ? pathToFileURL(process.env.POCKET_PREVIOUS).href : sample);
      await p.evaluate((arr) => {
        for (let i = 0; i < 4; i++)
          document.documentElement.style.setProperty("--in" + "TRBL"[i], arr[i] + "px");
        window.dispatchEvent(new Event("resize"));
      }, bounds);
      await wait();
      if (vh) {
        await $("input").fill(draft);
        await p.evaluate(
          ([h, t]) => {
            const v = visualViewport;
            Object.defineProperty(v, "height", { configurable: true, value: h });
            Object.defineProperty(v, "offsetTop", { configurable: true, value: t });
            v.dispatchEvent(new Event("resize"));
          },
          [vh, top],
        );
        await wait();
      }
      const metrics = async () =>
        p.evaluate(
          ([v, offset]) => {
            const by = (id) => document.getElementById(id);
            const rect = (n) => n.getBoundingClientRect();
            const area = (id) => rect(by(id));
            const visible = (n) => !!rect(n).width && !!rect(n).height;
            const numeric = (n) => Math.round(n * 10) / 10;
            const feed = area("feed"),
              shell = area("shell"),
              form = area("composer");
            const rail = by("actionRail");
            const actions = [
              ...document.querySelectorAll("#toolsNav button, #composer button, #keys button, #openDrawer"),
            ].filter(visible);
            const issues = [];
            for (const n of actions) {
              const b = rect(n);
              if (
                b.top < offset - 0.55 ||
                b.left < -0.55 ||
                b.bottom > v + offset + 0.55 ||
                b.right > innerWidth + 0.55 ||
                b.width < 43.4 ||
                b.height < 43.4
              )
                issues.push([n.id, ...[b.left, b.top, b.width, b.height].map(numeric)]);
            }
            for (const n of document.querySelectorAll("#workspace,#feed,#thread,#statusBar,#composer,#shell"))
              if (visible(n) && n.scrollWidth > n.clientWidth + 1)
                issues.push([n.id, n.scrollWidth - n.clientWidth]);
            const edge =
              by("shell").classList.contains("in-ribbon") && rail && visible(rail) ? area("toolsNav") : null;
            const safeEdge = !edge || (edge.top - offset >= 113 && edge.bottom - offset <= Math.min(441, v));
            return {
              feedWidth: numeric(feed.width),
              feedHeight: numeric(feed.height),
              top: numeric(area("workspace").top - offset),
              composerBottom: numeric(form.bottom - offset),
              keyboard: document.body.classList.contains("type-mode"),
              inline: document.body.classList.contains("inline-keys"),
              sidebar: visible(by("drawer")),
              rail: !!rail && visible(rail),
              edge: edge ? [numeric(edge.top - offset), numeric(edge.bottom - offset)] : null,
              safeEdge,
              issues,
              scheme: getComputedStyle(document.documentElement).colorScheme,
              ink: getComputedStyle(by("feed")).color,
              surface: getComputedStyle(by("workspace")).backgroundColor,
              overflow: document.documentElement.scrollWidth > innerWidth + 1,
            };
          },
          [vh || height, top],
        );
      const m = await metrics();
      if (prior) return m;
      assert.deepEqual(m.issues, [], label + " " + JSON.stringify(m.issues));
      assert(!m.overflow && m.safeEdge, label + " " + JSON.stringify(m));
      if (
        [
          "wide",
          "tall",
          "webview-inset",
          "rotated-wide",
          "typing-wide",
          "typing-tall",
          "rotated-tall",
        ].includes(label)
      ) {
        assert(m.rail && m.top === 0, label + " no full-width blank padding");
      }
      if (vh) {
        assert(m.keyboard, label + " missing keyboard");
        assert(m.composerBottom <= vh && m.composerBottom >= vh - 1, label + " gap " + m.composerBottom);
        assert.equal(await $("input").inputValue(), draft);
        if (width >= 640) assert(!m.sidebar, label + " session list not tucked away");
        if (label === "typing-wide" || label === "typing-tall") assert(m.inline);
        await tap("leftKey");
        assert.equal(await $("input").evaluate((n) => n.selectionStart), draft.length - 1);
      }
      if (["wide", "tall", "typing-wide", "typing-tall", "cover", "cover-keyboard", "split"].includes(label))
        await shot(p, label + "-dark", c);
      await p.emulateMedia({ colorScheme: "light" });
      await wait();
      const changed = await metrics();
      assert(
        m.scheme === "dark" &&
          changed.scheme === "light" &&
          m.ink !== changed.ink &&
          m.surface !== changed.surface,
        label + " automatic appearance",
      );
      assert.equal(changed.feedWidth, m.feedWidth);
      assert.equal(changed.feedHeight, m.feedHeight);
      if (vh)
        assert.deepEqual(
          await $("input").evaluate((n) => [n.value, n.selectionStart, document.activeElement === n]),
          [draft, draft.length - 1, true],
        );
      if (["wide", "tall", "typing-wide", "typing-tall", "cover", "cover-keyboard", "split"].includes(label))
        await shot(p, label + "-light", c);
      if (label === "wide" || label === "tall") {
        if (label === "wide") {
          await tap("sessionMeta");
          assert(await $("innerRail").isVisible());
          await tap("innerRail");
          await tap("closeInfo");
          await wait();
          assert(
            (await $("toolsNav").boundingBox()).x < width - bounds[1],
            "status ribbon alternative is inside safe area",
          );
          await tap("openInfo");
          await tap("innerRail");
          await tap("closeInfo");
          await wait();
          assert((await $("toolsNav").boundingBox()).x > width - bounds[1], "status ribbon restored");
        }
        await tap("dockCommand");
        await wait(100);
        assert(await $("menu").isVisible());
        assert(!(await $("input").evaluate((n) => document.activeElement === n)));
        await p.locator("#choices .option").filter({ hasText: "/context" }).first().tap();
        await wait();
        assert((await $("entries").innerText()).includes("/context"));
        await tap("findBtn");
        await $("query").fill("日期");
        assert(await $("hits").isVisible());
        await tap("closeFind");
        await tap("openInfo");
        assert(await $("autoRead").isVisible());
        await tap("autoRead");
        assert.equal(await $("autoRead").getAttribute("aria-checked"), "false");
        await tap("closeInfo");
        if (!(await $("drawer").isVisible())) await tap("openDrawer");
        await p.locator("#rooms .room").nth(1).tap();
        await wait();
        await p.locator("#entries .pin-code").first().tap();
        await wait();
        assert(await $("reference").isVisible());
        assert(await $("refClose").isVisible());
        const split = await metrics();
        assert.deepEqual(split.issues, [], label + " split " + JSON.stringify(split.issues));
        await tap("refWrap");
        await shot(p, label + "-compare", c);
        await tap("refClose");
        await wait();
        await p.emulateMedia({ colorScheme: "dark" });
        await wait();
        await shot(p, label + "-code", c);
        await tap("create");
        await wait();
        assert((await $("name").innerText()).startsWith("Pocket"));
        info.extra.push(
          label + " command list without soft keyboard, search, preferences, compare, code, new",
        );
      }
      if (label === "typing-wide") {
        await tap("send");
        await wait(180);
        assert(
          !(await $("input").evaluate((n) => document.activeElement === n)),
          "large keyboard dismissal after message",
        );
      }
      if (label === "typing-tall") {
        await tap("dockCommand");
        await wait(160);
        assert(await $("menu").isVisible());
        await p.locator("#choices button").filter({ hasText: "/context" }).first().tap();
        await wait();
        assert.equal(await $("input").inputValue(), draft, "toolbar should preserve draft");
      }
      assert.deepEqual(errors, []);
      return m;
    } catch (e) {
      console.log("FAIL", engine, label, String(e).slice(0, 490));
      await p.screenshot({
        path: resolve(process.env.LAB || dest, "standalone-" + engine + "-failed.png"),
        scale: "css",
      });
      throw e;
    } finally {
      await ctx.close();
    }
  };
  try {
    for (const c of cases) {
      const previous =
        process.env.POCKET_PREVIOUS && ["wide", "tall", "typing-wide", "typing-tall"].includes(c[0])
          ? await check(c, true)
          : undefined;
      const observed = await check(c);
      info.cases.push({
        layout: c[0],
        width: c[1],
        height: c[2],
        insets: c[3],
        visible: c[4] || c[2],
        ...observed,
        ...(previous
          ? {
              previous: {
                feedWidth: previous.feedWidth,
                feedHeight: previous.feedHeight,
                top: previous.top,
                composerBottom: previous.composerBottom,
              },
            }
          : {}),
      });
      if (previous)
        console.log(
          engine,
          c[0],
          previous.feedWidth,
          previous.feedHeight,
          "to",
          observed.feedWidth,
          observed.feedHeight,
        );
    }
    console.log(
      engine,
      "PASS",
      cases.length,
      "installed sizes in both appearances, device clearance, keyboard edge and right controls",
    );
    const name = process.env.POCKET_PREVIOUS ? "pwa-" + engine : "local-pwa-" + engine;
    writeFileSync(resolve(dest, "checks", name + ".json"), JSON.stringify(info, null, 2) + "\n");
  } finally {
    await browser.close();
  }
}
