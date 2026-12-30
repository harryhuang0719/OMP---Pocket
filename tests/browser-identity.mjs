// Isolated demo origin. Never contacts the deployed host or the Mac owner socket.
import { hostLabel } from "./host-label.mjs";
import { enters } from "./pairing.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { webkit, chromium } from "playwright";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const [name, engine] of Object.entries({ webkit, chromium })) {
  const fixture = spawn("bun", ["tests/preview.ts", "terminal"], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = createInterface({ input: fixture.stdout }),
    begin = once(rl, "line");
  const browser = await engine.launch();
  try {
    const [line] = await begin;
    const origin = line.split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const opts = {
      isMobile: true,
      hasTouch: true,
      viewport: { width: 382, height: 580 },
      deviceScaleFactor: 2,
      locale: "zh-CN",
    };
    const trusted = await browser.newContext(opts);
    const clean = await browser.newContext(opts);
    const logs = [],
      outside = [];
    const mac = async (words) => {
      const ack = once(rl, "line");
      fixture.stdin.write(words + "\n");
      return (await ack)[0];
    };
    const pageOf = async (ctx, hold) => {
      const p = await ctx.newPage();
      p.setDefaultTimeout(4600);
      p.on("pageerror", (e) => logs.push(e.name));
      p.on("request", (r) => {
        if (!r.url().startsWith(origin)) outside.push(r.method());
      });
      if (hold) await hold(p);
      await p.goto(origin);
      await p.locator("#retry").waitFor({ state: "visible" });
      return p;
    };
    const control = (p, k) => p.locator("#" + k);
    const checkLabel = async (p, text) => assert.equal(await control(p, "retry").innerText(), text);
    const act = async (p, id = "retry") => control(p, id).tap();
    const visible = async (p, id) => control(p, id).waitFor({ state: "visible" });
    const identityStatus = async (p) =>
      p.evaluate(
        () =>
          new Promise((ok, fail) => {
            const r = indexedDB.open("omp-pocket-local", 1);
            r.onsuccess = () => {
              const db = r.result;
              const q = db.transaction("keys", "readonly").objectStore("keys").get("device-ec-v3");
              q.onsuccess = () => {
                const key = q.result;
                db.close();
                ok([!!key, key?.privateKey?.extractable ?? null]);
              };
              q.onerror = () => fail("local store");
            };
            r.onerror = () => fail("local db");
          }),
      );
    // A Home Screen icon has its own key. Safari on a phone or tablet explains that first and waits for a
    // tap. The icon itself, and a browser on a computer, show their code at once.
    for (const [device, ua, touch, app, expected] of [
      ["phone", "iPhone", 5, false, "共享 → 添加到主屏幕"],
      ["tablet", "iPad", 5, false, "查看更多 → 添加到主屏幕"],
      ["desktop-tablet", "Macintosh", 5, false, "查看更多 → 添加到主屏幕"],
      ["tablet-mobile", "Macintosh Mobile/15E148", 0, false, "查看更多 → 添加到主屏幕"],
      ["installed", "iPhone", 5, true, "./omp-pocket pair"],
      ["Mac", "Macintosh", 0, false, "./omp-pocket pair"],
    ]) {
      const ctx = await browser.newContext({
        ...opts,
        viewport: device === "phone" ? { width: 320, height: 568 } : opts.viewport,
        userAgent: "Mozilla/5.0 (" + ua + ") AppleWebKit/605.1.15 Version/27.3 Safari/605.1.15",
      });
      await ctx.addInitScript(
        ({ app, ua, touch }) => {
          Object.defineProperties(navigator, {
            platform: { value: ua.includes("Macintosh") ? "MacIntel" : ua },
            maxTouchPoints: { value: touch },
            standalone: { value: app },
          });
        },
        { app, ua, touch },
      );
      const p = await pageOf(ctx),
        direct = !expected.includes("主屏幕");
      if (direct) await visible(p, "binding");
      const label = await control(p, direct ? "gateDetail" : "gateText").innerText();
      assert(label.includes(expected), device + " unexpected first step: " + label);
      assert.equal(label.includes("作为网页 App 打开"), expected.includes("主屏幕"));
      assert.deepEqual(await identityStatus(p), direct ? [true, false] : [false, null]);
      assert(
        await p.evaluate(() => {
          const c = document.getElementById("retry").getBoundingClientRect();
          return (
            document.getElementById("gate").scrollWidth <= innerWidth && c.top >= 0 && c.bottom <= innerHeight
          );
        }),
        device + " action is visible",
      );
      await ctx.close();
      if (direct) assert.equal(await mac("deny"), "denied");
    }
    console.log(
      name,
      "PASS installation hints for iPhone and iPad, a code at once from the Home Screen and on a computer",
    );
    // Gate requests only on this private preview. Both tabs must resolve storage before either receives a challenge.
    const waiting = [];
    const hold = (p) =>
      p.route(
        origin + "trial",
        async (route) => {
          waiting.push([p, route]);
        },
        { times: 1 },
      );
    const [a, b] = await Promise.all([pageOf(trusted, hold), pageOf(trusted, hold)]);
    for (let n = 0; n < 100 && waiting.length !== 2; n++) await a.waitForTimeout(35);
    assert.equal(waiting.length, 2);
    for (const [p, r] of waiting) {
      await r.continue();
      await visible(p, "binding");
    }
    const number = async (p) => (await control(p, "binding").textContent()).replace(" ", "");
    const code = await number(a);
    assert(/^[0-9A-F]{8}$/.test(code));
    assert((await number(b)) === code, "both first-use tabs must sign with the same key");
    assert.deepEqual(await identityStatus(b), [true, false]);
    const behind = (p, hidden) =>
      p.evaluate((hidden) => {
        delete document.hidden;
        if (hidden) Object.defineProperty(document, "hidden", { value: true, configurable: true });
      }, hidden);
    await behind(b, true);
    await mac("bind " + code);
    await enters(a);
    await behind(b, false);
    // The other tab does not take the connection away from the one that is in use.
    await b.locator("#gateTitle", { hasText: "已在另一个标签页打开" }).waitFor();
    await b.waitForTimeout(3500);
    assert(await control(a, "shell").isVisible());
    assert(await control(b, "shell").isHidden());
    await checkLabel(b, "在这里打开");
    await b.close();
    await a.reload();
    await visible(a, "shell");
    assert.deepEqual(await identityStatus(a), [true, false]);
    console.log(name, "PASS two simultaneous tabs with one key, non-exportable identity and signed reload");
    let tries = 0;
    const different = await pageOf(clean, (p) =>
      p.on("request", (r) => {
        if (r.url() === origin + "trial") tries++;
      }),
    );
    await visible(different, "keepPairing");
    await checkLabel(different, "已经允许");
    // The next one waits by itself until this page is left.
    const next = await pageOf(await browser.newContext(opts));
    await next.locator("#gateTitle", { hasText: "请稍等" }).waitFor();
    await behind(different, true);
    await next.locator("#binding").waitFor({ state: "visible", timeout: 30000 });
    // A page that has waited in vain for ten minutes stops, so that it never asks when nobody expects it.
    const late = await pageOf(await browser.newContext(opts));
    await late.locator("#gateTitle", { hasText: "请稍等" }).waitFor();
    await late.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 10.5 * 60000;
    });
    await late.locator("#gateTitle", { hasText: "已停止等待" }).waitFor();
    await late.close();
    // Back in front it waits in turn, and gets a new code after the other page is closed.
    const earlier = await number(different);
    await behind(different, false);
    await different.locator("#gateTitle", { hasText: "请稍等" }).waitFor();
    await next.close();
    await different.locator("#binding").waitFor({ state: "visible", timeout: 30000 });
    assert.notEqual(await number(different), earlier);
    for (const [width, height] of [
      [382, 580],
      [594, 368],
      [385, 571],
      [320, 568],
      [669, 867],
      [951, 585],
    ]) {
      await different.setViewportSize({ width, height });
      await different.waitForTimeout(150);
      const fit = await different.evaluate(() => {
        const gate = document.getElementById("gate");
        return [
          gate.scrollWidth <= innerWidth,
          ["binding", "retry", "keepPairing"].every((id) => {
            const el = document.getElementById(id),
              r = el.getBoundingClientRect();
            return (
              r.width > 44 &&
              r.top >= 0 &&
              r.bottom <= innerHeight &&
              r.left >= 0 &&
              r.right <= innerWidth &&
              (id === "binding" || r.height >= 44)
            );
          }),
        ];
      });
      assert.deepEqual(fit, [true, true], name + " pairing controls " + width + " x " + height);
    }
    if (name === "webkit" && process.env.POCKET_SHOTS) {
      await different.setViewportSize({ width: 382, height: 580 });
      await different.waitForTimeout(190);
      await different.locator("#binding").evaluate((el) => (el.textContent = "•••• ••••"));
      await different.screenshot({
        path: resolve(root, "docs/glass/terminal/preserve-binding.png"),
        scale: "css",
      });
    }
    await act(different, "keepPairing");
    const asked = tries;
    assert(await control(different, "binding").isHidden());
    assert.equal(await control(different, "binding").textContent(), "");
    await different.waitForTimeout(4260);
    assert.equal(tries, asked, "cancelled application must not poll again");
    // Opened once more, it is the same request with the same code.
    await different.reload();
    await visible(different, "binding");
    await act(different, "keepPairing");
    await a.reload();
    await visible(a, "shell");
    await a.close();
    const another = await pageOf(trusted);
    await checkLabel(another, `连接我的 ${hostLabel}`);
    await act(another);
    await visible(another, "shell");
    assert(await control(another, "binding").isHidden());
    console.log(
      name,
      "PASS other profile stays out, pending controls fit six windows, pause prevents retry and original profile reconnects without replacement",
    );
    assert.deepEqual(logs, []);
    assert.deepEqual(outside, []);
  } finally {
    await browser.close();
    if (fixture.exitCode === null) {
      fixture.stdin.write("stop\n");
      await once(fixture, "exit");
    }
    rl.close();
  }
}
