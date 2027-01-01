// The strip on top asks once whether alerts may say what the work is, and tells when this
// device no longer gets any. First its place on every screen, on the offline page. Then the
// answers, with the real page, service and encryption. Only the permission and the push
// subscription are made up.
import { spawn } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { hostLabel } from "./host-label.mjs";
import { asks, enters } from "./pairing.mjs";
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Name, size, safe area (top, right, bottom, left), colours, and what is special about it.
const screens = [
  ["phone", 390, 844, [47, 0, 34, 0], "light"],
  ["browser tab", 390, 664, [0, 0, 0, 0], "dark", { tab: true }],
  ["small phone", 320, 568, [20, 0, 0, 0], "dark", { english: true }],
  ["phone on its side", 844, 390, [0, 47, 21, 47], "light"],
  ["folded", 466, 678, [0, 84, 34, 0], "light"],
  ["folded, clock above", 382, 673, [52, 0, 30, 0], "dark", { english: true }],
  ["open, wide", 951, 669, [0, 84, 34, 0], "dark", { round: 84 }],
  ["open, wide, clock left", 951, 669, [0, 0, 0, 84], "light", { round: 84 }],
  ["open, tall", 669, 951, [82, 0, 34, 0], "light", { round: 84 }],
  ["open, tall, short window", 669, 869, [0, 0, 34, 0], "dark", { limited: true }],
  ["tablet window", 820, 700, [24, 0, 12, 0], "light", { screen: [1194, 834], english: true }],
  ["laptop", 1180, 800, [0, 0, 0, 0], "dark", { tab: true }],
  ["laptop", 1180, 800, [0, 0, 0, 0], "light", { tab: true, english: true }],
];
const phone = await webkit.launch();
try {
  for (const [name, width, height, safe, colorScheme, special = {}] of screens) {
    const page = await phone.newPage({
      viewport: { width, height },
      screen: special.screen
        ? { width: special.screen[0], height: special.screen[1] }
        : special.limited
          ? { width: 466, height: 678 }
          : { width, height },
      isMobile: true,
      hasTouch: true,
      locale: special.english ? "en-US" : "zh-CN",
      colorScheme,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (!special.tab)
      await page.addInitScript(() =>
        Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
      );
    await page.goto(pathToFileURL(resolve(cwd, "OMP-Pocket.html")).href);
    await page.evaluate(
      ({ safe, limited }) => {
        for (const [i, side] of [..."TRBL"].entries())
          document.documentElement.style.setProperty("--in" + side, safe[i] + "px");
        if (limited) document.getElementById("largeProbe").style.height = "951px";
        window.dispatchEvent(new Event("resize"));
      },
      { safe, limited: special.limited },
    );
    // The page puts everything in its place in its next frame. A busy computer may need long for that.
    await page.evaluate(
      (ms) => new Promise((done) => requestAnimationFrame(() => setTimeout(done, ms))),
      limitedPause(special),
    );
    const show = (...ids) =>
      page.evaluate((ids) => {
        for (const id of ["joinAsk", "alertAsk", "pushLost"])
          document.getElementById(id).hidden = !ids.includes(id);
        // Before the next frame is painted everything has its place already.
        return new Promise((done) => queueMicrotask(() => setTimeout(done)));
      }, ids);
    // Another device asks to join. These are the longest words.
    await page.evaluate((english) => {
      const words = english
        ? [
            "A new device wants to join",
            "4F2A 91C7",
            "Four devices are paired, which is the limit. Find an ID with ./omp-pocket devices on your Mac, then run ./omp-pocket revoke ID.",
          ]
        : [
            "新设备 想加入",
            "4F2A 91C7",
            "已配对 4 台，到上限了。在 Mac 上运行 ./omp-pocket devices 查 ID，再用 ./omp-pocket revoke ID 撤销一台。",
          ];
      for (const [i, id] of ["joinTitle", "joinCode", "joinText"].entries())
        document.getElementById(id).textContent = words[i];
    }, !!special.english);
    const look = () => page.evaluate(measure, { safe, round: special.round ?? 0 });
    for (const view of ["workbench", "session"]) {
      const at = name + " " + width + "x" + height + ", " + view;
      if (view === "session") await page.locator('#station .mc-row[data-state="ready"]').first().tap();
      const before = await look();
      assert.equal(before.view, view, at);
      assert.equal(before.strip, null, at);
      for (const id of ["joinAsk", "alertAsk", "pushLost"]) {
        await show(id);
        const now = await look();
        assert(now.strip, at + ": " + id + " is not visible");
        assert.deepEqual(now.wrong, [], at + ", " + id);
        assert.deepEqual(now.shown, [id], at);
        assert(now.head >= now.strip.bottom - 0.5, at + ": the header is covered " + JSON.stringify(now));
        assert.equal(now.foot, before.foot, at + ": the lower edge moved");
        assert.deepEqual(now.edge, before.edge, at + ": the buttons beside the clock moved");
      }
      // One at a time. What stops every alert comes first.
      await show("alertAsk", "pushLost");
      assert.deepEqual((await look()).shown, ["pushLost"], at);
      await show("alertAsk", "pushLost", "joinAsk");
      assert.deepEqual((await look()).shown, ["joinAsk"], at);
      await show();
      assert.deepEqual(await look(), before, at + ": something stayed behind");
    }
    // Typing needs the room. The strip is back as soon as the keyboard has gone.
    await show("alertAsk");
    const asked = await look();
    await page.locator("#input").tap();
    const keys = (open) =>
      page.evaluate((h) => {
        Object.defineProperty(visualViewport, "height", { value: h, configurable: true });
        visualViewport.dispatchEvent(new Event("resize"));
        return new Promise((done) => setTimeout(done, 90));
      }, open);
    await keys(Math.round(height * 0.52));
    if (await page.evaluate(() => document.body.classList.contains("keyboard")))
      assert.equal((await look()).strip, null, name + ": the strip stays above the keyboard");
    else assert(special.tab && width > 1000, name + ": no keyboard");
    await page.evaluate(() => document.activeElement.blur());
    await keys(height);
    assert.deepEqual((await look()).strip, asked.strip, name + ": the strip did not come back");
    assert.deepEqual(errors, [], name);
    await page.close();
  }
  console.log(
    "PASS the strip keeps to its place on",
    screens.length,
    "screens and pushes everything else down",
  );
} finally {
  await phone.close();
}
// A window that iOS keeps short needs a moment to be recognised.
function limitedPause(special) {
  return special.limited ? 420 : 120;
}
// Runs in the page.
function measure({ safe, round }) {
  const [top, right, bottom, left] = safe,
    wrong = [],
    $ = (id) => document.getElementById(id),
    box = (n) => {
      const r = n.getBoundingClientRect();
      return r.width && r.height && getComputedStyle(n).visibility !== "hidden" ? r : undefined;
    },
    whole = (v) => Math.round(v * 10) / 10,
    all = (query) => [...document.querySelectorAll(query)].filter(box),
    home = !$("station").hidden,
    label = (n) => n.id || n.getAttribute("aria-label") || n.className || n.textContent.slice(0, 12);
  const reachable = (n) => {
    const r = box(n);
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (
      r.left < -0.5 ||
      r.right > innerWidth + 0.5 ||
      r.bottom > innerHeight + 0.5 ||
      !hit ||
      !n.contains(hit)
    )
      wrong.push(["out of reach", label(n), [r.left, r.top, r.right, r.bottom].map(whole)]);
  };
  const strip = all("#notices")[0],
    hints = all("#joinAsk, #alertAsk, #pushLost");
  if (strip) {
    const r = box(hints[0]);
    if (r.top < top - 0.5 || r.left < left - 0.5 || r.right > innerWidth - right + 0.5)
      wrong.push(["outside the safe area", [r.left, r.top, r.right].map(whole)]);
    for (const n of [strip, ...strip.querySelectorAll("*")])
      if (box(n) && (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1))
        if (n.clientWidth && getComputedStyle(n).display !== "inline") wrong.push(["cut off", label(n)]);
    for (const n of strip.matches("button") ? [strip] : all("#notices button")) {
      reachable(n);
      const b = box(n);
      if (b.width < 44 || b.height < 44) wrong.push(["too small", label(n), whole(b.width), whole(b.height)]);
    }
    // The display cuts its own corners.
    for (const n of all("#notices svg, #notices button span, #notices strong, #notices b, #notices small")) {
      const range = document.createRange();
      range.selectNodeContents(n);
      const g = n.textContent ? range.getBoundingClientRect() : box(n);
      for (const x of [g.left, g.right])
        for (const y of [g.top, g.bottom]) {
          const dx = Math.min(x, innerWidth - x),
            dy = Math.min(y, innerHeight - y);
          if (dx < round && dy < round && Math.hypot(round - dx, round - dy) > round - 1)
            wrong.push(["in the corner", label(n), whole(x), whole(y)]);
        }
    }
  }
  const head = all(home ? "#station .mc-header > *" : "#sessionHeader :is(button, #name)"),
    foot = all(home ? "#station :is(.mc-pages, .mc-glass)" : "#workspace > footer");
  for (const n of all(
    home ? "#station :is(.mc-header, .mc-nav) button" : "#workspace button, #actionRail button",
  ))
    if (!n.disabled && !n.closest("#feed")) reachable(n);
  for (const id of ["shell", "workspace", "station"])
    if (box($(id)) && $(id).scrollWidth > $(id).clientWidth + 1) wrong.push(["too wide", id]);
  const rail = $("shell").classList.contains("in-ribbon") && box($("toolsNav"));
  return {
    view: home ? "workbench" : "session",
    strip: hints[0] ? { top: whole(box(hints[0]).top), bottom: whole(box(hints[0]).bottom) } : null,
    shown: hints.map((n) => n.id),
    head: whole(Math.min(...head.map((n) => box(n).top))),
    foot: whole(Math.max(...foot.map((n) => box(n).bottom))),
    edge: rail ? [whole(rail.top), whole(rail.bottom)] : null,
    wrong,
  };
}

const backend = spawn("bun", ["tests/preview.ts", "terminal"], {
  cwd,
  stdio: ["pipe", "pipe", "inherit"],
});
const rl = createInterface({ input: backend.stdout }),
  ready = once(rl, "line");
const browser = await chromium.launch();
try {
  const origin = (await ready)[0].split(" ")[1],
    errors = [];
  const ctx = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
  });
  await ctx.addInitScript(
    ({ keys }) => {
      const allowed = { permission: "granted", requestPermission: async () => "granted" };
      Object.defineProperty(window, "Notification", { configurable: true, value: allowed });
      const made = (options) => ({
        options,
        unsubscribe: async () => !(sub = null),
        toJSON: () => ({ endpoint: "https://web.push.apple.com/fixture-only", keys }),
      });
      // A phone keeps its subscription when the page is opened again.
      let sub = sessionStorage.getItem("subscribed") ? made({}) : null;
      PushManager.prototype.getSubscription = async () => sub;
      PushManager.prototype.subscribe = async (options) => {
        sessionStorage.setItem("subscribed", "1");
        return (sub = made(options));
      };
      // A host from before the choice existed does not mention it.
      const parse = JSON.parse;
      JSON.parse = (...from) => {
        const packet = parse(...from),
          push = packet?.value?.client?.push;
        if (push && sessionStorage.getItem("old host")) delete push.detail;
        // Whether it lets a result wait is what the test says, not what kind of computer this runs on.
        if (push && sessionStorage.getItem("rests")) push.rests = true;
        else if (push) delete push.rests;
        return packet;
      };
    },
    {
      keys: {
        p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    },
  );
  const p = await ctx.newPage();
  p.setDefaultTimeout(12500);
  p.on("pageerror", (e) => errors.push(e.message));
  const $ = (id) => p.locator("#" + id),
    show = (id) => $(id).waitFor({ state: "visible" }),
    gone = (id) => $(id).waitFor({ state: "hidden" }),
    settings = async () => {
      await $("input").fill("/notify");
      await $("send").tap();
      await show("notifyView");
    },
    open = async () => {
      await p.reload();
      await show("shell");
      // Long enough for the first syncs and everything the page does at its start.
      await p.waitForTimeout(1500);
    },
    toast = (text) => $("toast").filter({ hasText: text }).waitFor({ state: "visible" }),
    pressed = () => p.locator("#pushContent [aria-pressed=true]").getAttribute("data-detail"),
    // The same page with a computer that lets a result wait until its owner has left it, or not.
    told = async (rests) => {
      await $("centerClose").tap();
      await p.evaluate(
        (rests) => (rests ? sessionStorage.setItem("rests", "1") : sessionStorage.removeItem("rests")),
        rests,
      );
      await open();
      await settings();
      await p.locator("#pushOptions [aria-pressed=true]:not([data-push=off])").waitFor();
      const line = $("pushDetail");
      assert(
        await line.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1),
      );
      return line.innerText();
    },
    // Only a Mac ever says that alerts rest. The page names the computer it is linked to in every sentence of
    // its own, so where this test plays that computer on Linux, the sentence names Linux.
    rule =
      "你在 Mac 前、菜单栏程序（2.15 或更新）也开着时，完成、失败和以问句结尾的结果先不响，进度也不发。等你离开（Mac 锁屏，或 5 分钟没碰键盘鼠标），没看过的结果合成一条响一次。弹出题目、等你批准、改稿回来和菜单栏里不列的会话，照旧马上响。".replaceAll(
        "Mac",
        hostLabel,
      );
  await p.goto(origin);
  await asks(p);
  await show("binding");
  const linked = once(rl, "line");
  backend.stdin.write("bind " + (await $("binding").innerText()).replaceAll(" ", "") + "\n");
  assert.equal((await linked)[0], "linked");
  await enters(p);
  await show("shell");

  // Nothing to ask while alerts are off. The choice comes with turning them on.
  assert(await $("notices").isHidden());
  await settings();
  assert(await $("pushContent").isHidden());
  await p.locator("[data-push=all]").tap();
  await show("pushContent");
  assert.equal(await pressed(), "off");
  await $("centerClose").tap();
  console.log("PASS the choice comes with turning alerts on, status only until then");

  // Whoever opens Pocket from its icon lands on the workbench, so the question is there too.
  await show("alertAsk");
  await $("homeInfo").evaluate((n) => n.click());
  await show("station");
  await show("alertAsk");
  await open();
  await show("alertAsk");
  // An answer that does not reach the Mac is none.
  await ctx.setOffline(true);
  await $("alertAskYes").tap();
  await toast("设置未确认");
  await show("alertAsk");
  await ctx.setOffline(false);
  await p.waitForTimeout(1200);
  await $("alertAskYes").tap();
  await gone("alertAsk");
  await toast(/^已开启$/);
  await open();
  assert(await $("notices").isHidden());
  await settings();
  assert.equal(await pressed(), "on");
  const progressHint = /工作中的进展要选「关键节点和进度」/;
  assert.doesNotMatch(await $("pushDetail").innerText(), progressHint);
  assert.match(await $("pushDetail").innerText(), /人名、公司名和金额也会照原样显示/);
  console.log("PASS one tap turns the content on, a lost answer keeps the question, the Mac remembers it");

  // Only such a computer has the rule, in front of what the page says anyway.
  const plain = await $("pushDetail").innerText();
  assert(!plain.includes("菜单栏"));
  assert.equal(await told(true), rule + plain);
  assert.equal(await told(false), plain);

  // A change that does not reach the Mac leaves the alerts as they were. The Mac still sends to the
  // subscription it knows, so that one stays. One it never heard of would only mislead.
  const subscribed = () => p.evaluate(async () => !!(await PushManager.prototype.getSubscription())),
    lost = async (mode) => {
      await ctx.setOffline(true);
      await p.locator(`[data-push=${mode}]`).tap();
      await p.locator("#centerResult").filter({ hasText: "设置未确认" }).waitFor();
      await ctx.setOffline(false);
      await p.waitForTimeout(1200);
    };
  await lost("important");
  assert.equal(await p.locator("[data-push=all]").getAttribute("aria-pressed"), "true");
  assert(await subscribed());
  await p.locator("[data-push=off]").tap();
  await gone("pushContent");
  await lost("all");
  assert(!(await subscribed()));
  await p.locator("[data-push=all]").tap();
  await show("pushContent");
  await p.locator("[data-detail=on]").tap();
  await p.locator("[data-detail=on][aria-pressed=true]").waitFor();
  console.log("PASS a change of settings that gets lost does not cost the alerts");

  // What is still on the lock screen goes once the page was in front for three seconds. The Mac
  // counts a shorter look as none.
  await p.evaluate(() => {
    const get = PushManager.prototype.getSubscription;
    let hidden = false;
    window.looks = 0;
    window.cards = [{ close: () => (window.cards = []) }];
    PushManager.prototype.getSubscription = () => (window.looks++, get());
    ServiceWorkerRegistration.prototype.getNotifications = async () => window.cards;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    window.front = (yes) => {
      hidden = !yes;
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  const look = async () => {
    await p.evaluate(() => {
      window.looks = 0;
      window.front(false);
      window.front(true);
    });
    await p.waitForFunction(() => window.looks > 0);
  };
  await look();
  await p.evaluate(() => window.front(false));
  await p.waitForTimeout(3500);
  assert.equal(await p.evaluate(() => window.cards.length), 1);
  await look();
  assert.equal(await p.evaluate(() => window.cards.length), 1);
  await p.waitForFunction(() => !window.cards.length, null, { timeout: 5000 });
  console.log("PASS a glance leaves the lock screen as it is, three seconds clear it");

  // With key events only, the words never cover the work in between. The page says so.
  await p.locator("[data-push=important]").tap();
  await p.locator("[data-push=important][aria-pressed=true]").waitFor();
  assert.equal(await pressed(), "on");
  assert.match(await $("pushDetail").innerText(), progressHint);
  console.log("PASS details without progress alerts say how to get the progress too");

  // Declining is an answer too.
  await p.locator("[data-push=off]").tap();
  await gone("pushContent");
  await p.locator("[data-push=important]").tap();
  await show("pushContent");
  assert.equal(await pressed(), "off");
  await $("centerClose").tap();
  await show("alertAsk");
  await $("alertAskNo").tap();
  await gone("alertAsk");
  await open();
  assert(await $("notices").isHidden());
  await settings();
  assert.equal(await pressed(), "off");
  const status = await $("pushDetail").innerText();
  assert(/^在 Pocket 里看过的不再推送。锁屏只显示状态/.test(status));
  assert.equal(await told(true), rule + status);
  assert.equal(await told(false), status);
  await $("centerClose").tap();
  console.log("PASS turning alerts off forgets the choice, and a no keeps status only for good");
  console.log("PASS the rule for an owner who is at the Mac stands only where the Mac says that it has one");

  // The same page with a host of 2.9.1.
  await p.locator("#input").fill("/notify");
  await $("send").tap();
  await p.locator("[data-push=off]").tap();
  await gone("pushContent");
  await p.locator("[data-push=all]").tap();
  await show("pushContent");
  await p.evaluate(() => sessionStorage.setItem("old host", "1"));
  await open();
  assert(await $("notices").isHidden());
  await settings();
  await p.locator("[data-push=all][aria-pressed=true]").waitFor();
  assert(await $("pushContent").isHidden());
  assert(await $("pushContentLabel").isHidden());
  assert.equal(await $("pushDetail").innerText(), status);
  await $("centerClose").tap();
  await p.evaluate(() => sessionStorage.removeItem("old host"));
  await open();
  await show("alertAsk");
  assert.deepEqual(errors, []);
  console.log("PASS an older host is not asked for something it does not know");
} finally {
  await browser.close();
  if (backend.exitCode === null) {
    backend.stdin.write("stop\n");
    await once(backend, "exit");
  }
  rl.close();
}
