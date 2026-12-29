// The browser uses HTTPS fixture origins. A loopback adapter stands in for
// Access; it never receives a real site credential. No external requests.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { assignmentFlow } from "./team-flow.mjs";
import { diagramFlow } from "./diagrams.mjs";
import { readingFlow } from "./session-reading.mjs";
import { depthFlow } from "./reply-expansion.mjs";
import { inputFlow, virtualMicrophone } from "./usage-voice.mjs";
const checkInputs = process.argv.includes("--inputs");
const checkReading = process.argv.includes("--reading");
const checkTeam = process.argv.includes("--team");
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const engine of [webkit, chromium]) {
  const backend = spawn(
    "bun",
    [
      "--no-env-file",
      "tests/station-hosts.ts",
      ...(checkTeam ? ["--team"] : []),
      ...(checkReading ? ["--reading"] : []),
      ...(checkInputs ? ["--inputs"] : []),
    ],
    {
      cwd,
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const rl = createInterface({ input: backend.stdout, terminal: false });
  const first = once(rl, "line");
  const local = async (s) => {
    const line = once(rl, "line");
    backend.stdin.write(s + "\n");
    return JSON.parse((await line)[0]);
  };
  // WebKit opens a connection ahead of every page, although the route below answers it. With this
  // proxy, which is a closed port, that never leaves the computer.
  const b = await engine.launch({ proxy: { server: "http://127.0.0.1:1" } });
  const shutdown = new AbortController();
  const errors = [];
  let stage = "start",
    page;
  const name = engine.name();
  try {
    const addr = (await first)[0];
    assert.match(addr, /^READY [0-9]+$/);
    const base = "http://127.0.0.1:" + addr.slice(6);
    const origin = "https://home.example.test";
    const request = async (path, origin, anonymous = false) =>
      fetch(base + "/office" + path, {
        method: "POST",
        headers: {
          origin,
          "content-type": "text/plain",
          "sec-fetch-mode": "cors",
          ...(anonymous ? { "x-test-anonymous": "1" } : {}),
        },
        body: "begin",
      });
    for (const outside of ["https://bad.example.test", "null", "https://home.example.test.attacker.test"]) {
      const denied = await request("/peer/trial", outside);
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get("access-control-allow-origin"), null);
    }
    assert.equal((await request("/peer/trial", origin, true)).status, 403);
    assert.equal((await request("/trial", origin)).status, 403);
    const permitted = await request("/peer/trial", origin);
    assert.equal(permitted.status, 200);
    assert.equal(permitted.headers.get("access-control-allow-origin"), origin);
    assert.equal(permitted.headers.get("access-control-allow-credentials"), "true");
    await local("deny office");
    assert.equal((await request("/peer/trial", origin)).status, 403);
    await local("allow office");
    console.log(name, "PASS exact host opt-in, immediate revocation, direct origin and Access enforcement");
    const phone = async (width = 393, height = 852) => {
      const ctx = await b.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        hasTouch: true,
        isMobile: true,
        locale: "en-US",
        colorScheme: width > 700 ? "dark" : "light",
        serviceWorkers: "block",
      });
      if (checkInputs) await ctx.addInitScript(virtualMicrophone);
      await ctx.route("**/*", async (route) => {
        const q = route.request(),
          u = new URL(q.url());
        if (!/^https:\/\/(home|office)\.example\.test$/.test(u.origin)) {
          errors.push("external");
          return route.abort();
        }
        // WebKit exposes local audio metadata loads to the interceptor.
        // Leave the same-origin blob in the browser, never proxy it to a host.
        if (u.protocol === "blob:") return route.continue();
        const host = u.hostname.split(".")[0];
        const opts = {
          method: q.method(),
          headers: {},
          body: q.postDataBuffer() ?? undefined,
          signal: shutdown.signal,
        };
        const h = await q.allHeaders();
        for (const key of ["content-type", "origin", "sec-fetch-mode", "sec-fetch-site"])
          if (h[key]) opts.headers[key] = h[key];
        try {
          const response = await fetch(base + "/" + host + u.pathname, opts);
          const headers = Object.fromEntries(response.headers.entries());
          delete headers["content-length"];
          delete headers["transfer-encoding"];
          delete headers["content-encoding"];
          if (u.pathname === "/")
            assert(headers["content-security-policy"].includes("frame-ancestors 'none'"));
          await route.fulfill({
            status: response.status,
            headers,
            body: Buffer.from(await response.arrayBuffer()),
          });
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
          await route.abort().catch(() => {});
        }
      });
      const p = await ctx.newPage();
      p.setDefaultTimeout(7200);
      p.on("pageerror", (e) => errors.push(e.message.slice(0, 100)));
      await p.goto(origin + "/");
      return p;
    };
    const shot = async (p, n) => {
      if (n === "both") {
        assert.match(await p.locator("#station .mc-status").innerText(), /Office · 2\/2 online/);
        assert.equal(await p.locator("#station [aria-current=page]").getAttribute("data-tab"), "home");
      }
      if (process.env.POCKET_QA_OUT) await p.waitForTimeout(380);
      if (process.env.POCKET_QA_OUT)
        await p.screenshot({
          path: resolve(process.env.POCKET_QA_OUT, "station-" + name + "-" + n + ".png"),
        });
    };
    const tap = (p, id) => p.locator("#" + id).tap();
    const send = async (p, text) => {
      await p.locator("#input").fill(text);
      await tap(p, "send");
    };
    const pair = async (p, target, add = false) => {
      const button = p.locator("#retry");
      await button.waitFor();
      await button.tap();
      const binding = p.locator("#binding");
      await binding.waitFor({ state: "visible" });
      const code = (await binding.innerText()).replaceAll(" ", "");
      assert.match(code, /^[A-F0-9]{8}$/);
      await local((add ? "add " : "approve ") + target + " " + code);
      await button.tap();
      await p.locator("#shell").waitFor();
    };
    const go = async (p, tab) => {
      await tap(p, "openInfo");
      await tap(p, "homeInfo");
      await p.locator("#stationTitle").waitFor();
      if (tab) await p.locator('#station [data-tab="' + tab + '"]').tap();
    };
    const switchTo = async (p, host) =>
      p.locator('#station .mc-content .mc-machine[data-site="' + host + '"]').tap();
    page = await phone();
    const p = page;
    stage = "pair primary";
    await pair(p, "home");
    await p.locator("#entries").getByText("Studio sample", { exact: false }).waitFor();
    if (checkInputs) {
      stage = "controller-only usage and voice";
      await inputFlow({ name, p, local, send, tap, shot, phone, pair });
      assert.deepEqual(errors, []);
      continue;
    }
    if (process.argv.includes("--depth")) {
      stage = "reply expansion and diagram questions";
      await depthFlow({ name, p, b, local, send, tap, shot, phone, pair });
      assert.deepEqual(errors, []);
      continue;
    }
    if (checkReading) {
      stage = "session reading";
      await readingFlow({ name, p, local, send, tap, shot });
      assert.deepEqual(errors, []);
      continue;
    }
    if (process.argv.includes("--diagrams")) {
      stage = "diagrams";
      await diagramFlow({ name, p, b, local, send, shot });
      assert.deepEqual(errors, []);
      continue;
    }
    if (checkTeam) {
      await assignmentFlow({ name, p, tap, send, local, pair, phone, shot, go });
      assert.deepEqual(errors, []);
      continue;
    }
    stage = "add another host";
    await go(p);
    await p.locator("#station .mc-origin").tap();
    await switchTo(p, "https://office.example.test");
    await p.locator("#loginPeer").waitFor();
    await pair(p, "office");
    stage = "verify second";
    await p.locator("#stationTitle").getByText("Sessions", { exact: true }).waitFor();
    await p.locator("#station .mc-row").filter({ hasText: "Office build" }).first().tap();
    await p.locator("#entries").getByText("Office sample", { exact: false }).waitFor();
    await send(p, "only on office");
    await p.locator("#entries").getByText("only on office", { exact: true }).first().waitFor();
    assert.deepEqual((await local("state office")).sent, ["only on office"]);
    assert.deepEqual((await local("state home")).sent, []);
    stage = "alerts belong to the first computer";
    // Both computers would report a device with alerts on that was never asked.
    const alertsOn = () =>
      p.evaluate(() => {
        const value = { permission: "granted" };
        Object.defineProperty(window, "Notification", { configurable: true, value });
        const parse = JSON.parse;
        JSON.parse = (...from) => {
          const packet = parse(...from);
          if (packet?.value?.client)
            packet.value.client.push = { mode: "all", key: "", failed: false, detail: null };
          return packet;
        };
        // Coming back to the page asks the computer again.
        const again = () => document.dispatchEvent(new Event("visibilitychange"));
        window.alertsOff = () => {
          JSON.parse = parse;
          again();
        };
        again();
      });
    const hint = p.locator("#notices > :visible");
    await alertsOn();
    await send(p, "/notify");
    await p.locator('#pushOptions [data-push="all"][aria-pressed="true"]').waitFor();
    assert.match(await p.locator("#pushDetail").innerText(), /own Home Screen app/);
    assert(await p.locator("#pushContent").isHidden());
    await tap(p, "centerClose");
    assert.equal(await hint.count(), 0);
    await go(p);
    await p.locator("#station .mc-row").filter({ hasText: "Studio build" }).waitFor();
    assert.equal(await hint.count(), 0);
    await shot(p, "both");
    console.log(name, "PASS independent pairings, aggregate status and host-scoped send");
    stage = "switch back";
    await p.locator("#station .mc-row").filter({ hasText: "Studio build" }).first().tap();
    await p.locator("#entries").getByText("Studio sample", { exact: false }).waitFor();
    assert(!(await p.locator("#entries").innerText()).includes("only on office"));
    await alertsOn();
    await hint.waitFor();
    await p.evaluate(() => window.alertsOff());
    await hint.waitFor({ state: "hidden" });
    stage = "pair tablet";
    const tablet = await phone(1024, 768);
    await pair(tablet, "home", true);
    await tablet.locator("#takeHere").waitFor();
    stage = "handoff";
    await p.locator("#input").fill("Portable draft");
    const hand = async (p) => {
      await tap(p, "openInfo");
      await tap(p, "pickupInfo");
      await p.locator("#transferSheet").waitFor();
    };
    await hand(p);
    await p
      .locator("#transferSheet")
      .getByRole("button", { name: /Tablet/ })
      .tap();
    await p.getByRole("button", { name: "Send to this device" }).tap();
    await p.getByRole("button", { name: "Withdraw" }).waitFor();
    await shot(p, "handoff");
    await tap(tablet, "takeHere");
    await tap(tablet, "claimControl");
    await tablet.locator("#observing").waitFor({ state: "hidden" });
    if (await tablet.locator("#center").isVisible()) await tap(tablet, "centerClose");
    await hand(tablet);
    await tablet.getByRole("button", { name: "Import into this session" }).tap();
    await tablet.waitForFunction(() => document.getElementById("input").value === "Portable draft");
    assert.deepEqual((await local("state home")).sent, []);
    console.log(name, "PASS opt-in draft pickup after takeover, no send or overwrite");
    await tablet.locator("#input").fill("");
    stage = "queue";
    await local("busy home");
    await tablet.locator("#busyActions").waitFor();
    await send(tablet, "Review before dispatch");
    await tablet.waitForFunction(() => !document.getElementById("pending").hidden);
    const live = await local("state home");
    assert.equal(live.queue.items[0].text, "Review before dispatch");
    stage = "restart";
    page = tablet;
    // Stop both pages first so that the first controller is deterministic.
    // Tab storage and the paired browser identities survive navigation.
    await Promise.all([p.goto("about:blank"), tablet.goto("about:blank")]);
    await local("restart home");
    await p.goto(origin + "/");
    await p.locator("#shell").waitFor({ timeout: 16000 });
    await go(p);
    await p.locator("#station .mc-row").filter({ hasText: "Studio build" }).first().waitFor();
    assert.equal(await p.getByRole("button", { name: /Check pending commands/ }).count(), 0);
    await tablet.goto(origin + "/");
    await tablet.locator("#shell").waitFor({ timeout: 16000 });
    await tablet.locator("#takeHere").waitFor();
    await tablet.reload();
    await tablet.locator("#shell").waitFor({ timeout: 16000 });
    await go(tablet);
    const observer = tablet
      .locator("#station")
      .getByRole("button", { name: /Take control/ })
      .first();
    const recover = tablet.getByRole("button", { name: /Check pending commands/ }).first();
    await observer.waitFor();
    assert.equal(await recover.count(), 0);
    console.log(name, "PASS observer does not see pending commands");
    await observer.tap();
    await tap(tablet, "claimControl");
    await tablet.locator("#observing").waitFor({ state: "hidden" });
    if (await tablet.locator("#center").isVisible()) await tap(tablet, "centerClose");
    await go(tablet);
    await recover.tap();
    await tablet.locator("[data-record]").first().tap();
    await shot(tablet, "recovery");
    await tablet
      .getByRole("button", { name: /Restore as paused/ })
      .first()
      .tap();
    await tablet.locator("#station").waitFor({ state: "hidden" });
    const restored = await local("state home");
    assert.equal(restored.queue.paused, "manual");
    assert.deepEqual(restored.sent, []);
    await send(tablet, "/queue");
    await tap(tablet, "turnResume");
    await tablet.waitForFunction(
      () => document.getElementById("entries").textContent.includes("Review before dispatch"),
      null,
      { timeout: 7000 },
    );
    assert.deepEqual((await local("state home")).sent, ["Review before dispatch"]);
    console.log(
      name,
      "PASS separate host restart, paused queue recovery and exactly one dispatch after confirmation",
    );
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error(name, stage, errors);
    if (page)
      await page
        .evaluate(() => ({
          hasGate: !document.getElementById("gate")?.hidden,
          err: document.getElementById("gateText")?.innerText,
          site: document.getElementById("activeSiteName")?.textContent,
          mc: document.getElementById("stationTitle")?.textContent,
          visible: [...document.querySelectorAll("dialog[open]")].map((d) => d.id),
        }))
        .then((x) => console.error(x))
        .catch(() => {});
    throw e;
  } finally {
    // The app long-polls in both contexts. Drain the Playwright routes before
    // closing the browser so an in-flight header read retains its target.
    shutdown.abort();
    await Promise.all(
      b.contexts().map(async (ctx) => {
        await ctx.setOffline(true);
        await ctx.unrouteAll({ behavior: "wait" });
      }),
    );
    await b.close();
    if (backend.exitCode === null) {
      const done = once(backend, "exit");
      backend.stdin.write("end\n");
      await done;
    }
    rl.close();
  }
}
