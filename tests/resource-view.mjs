// Exercise the actual view with deterministic snapshots, no host, credentials or wall-clock waits.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { webkit, chromium } from "playwright";

const js = execFileSync(
  "bun",
  ["--no-env-file", "build", "web/resource-view.ts", "--target=browser", "--minify"],
  { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8", maxBuffer: 6 * 1024 * 1024 },
);
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch();
  try {
    const en = engine === chromium;
    const p = await browser.newPage({ locale: en ? "en-US" : "zh-CN" });
    const origin = "http://127.0.0.1:35323";
    await p.route("**/*", (route) => {
      const url = route.request().url();
      if (url === origin + "/view.js")
        return route.fulfill({ contentType: "application/javascript", body: js });
      if (url === origin + "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><main id="centerContent"><button id="backHealth"></button>
            <p id="resourceStatus"></p><div id="resourceBody"></div></main>`,
        });
      return route.abort();
    });
    p.setDefaultTimeout(4000);
    await p.clock.install();
    await p.goto(origin);
    await p.evaluate(async () => {
      const { resourceView } = await import("/view.js");
      const requests = [];
      const catalog = { version: 28, client: { epoch: 2 } };
      const sample = {
        host: { memoryMB: 242, footprintMB: 167 },
        speech: { state: "running", current: { memoryMB: 620 }, peakMB: 794, peakKind: "rss" },
        rows: [
          {
            kind: "managed",
            reason: "idle",
            eligible: true,
            idleMs: 60000,
            memoryMB: 412,
            footprintMB: 238,
            children: 3,
            childMemoryMB: 127,
            partial: true,
          },
          { kind: "managed", reason: "idle", finishClose: "settling", memoryMB: 356 },
          { kind: "managed", reason: "protected" },
          { kind: "managed", reason: "unseen", eligible: true, idleMs: 0 },
        ],
        minutes: 5,
      };
      const options = {
        demo: false,
        catalog: () => catalog,
        rooms: () => [],
        current: () => undefined,
        visible: () => true,
        keep: () => [],
        send: async (request) => {
          requests.push(request.op);
          if (request.op !== "resources") throw Error("Unexpected change");
          return { ...sample, at: Date.now(), check: "private-snapshot-grant" };
        },
      };
      const view = resourceView(options);
      window.probe = { view, requests, catalog, sample, options };
      await view.load();
    });
    const text = (selector) => p.locator(selector).innerText();
    const requests = () => p.evaluate(() => probe.requests);
    const root = "#resourceBody";
    assert.match(await text(".resource-host"), en ? /Footprint 167 MiB/ : /占用 167 MiB/);
    assert.match(
      await text(".process-summary span"),
      en ? /Footprint 238 MiB \(partial\)/ : /占用 238 MiB（部分）/,
    );
    assert.match(await text(".process-children"), /3.*RSS 127 MiB/s);
    assert.match(await text(".sample-partial"), en ? /Partial/ : /部分/);
    assert.match(await text(".speech-current"), /RSS 620 MiB/);
    assert.match(await text(".speech-peak"), en ? /this run.*RSS 794 MiB/s : /本次采样峰值.*RSS 794 MiB/s);
    assert.match(await text(".finish-close"), en ? /Checking before exit/ : /核对退出条件/);
    assert.match(await text('[data-state="protected"]'), en ? /Draft or transfer/ : /草稿或传输中/);
    assert.doesNotMatch(await text(root), /private-snapshot-grant|\b0 MiB/);
    // A window that stays because nobody has seen its result says so. It is not said to be idle and no
    // time is counted down for it, but the owner's button takes it like an idle one.
    const unseen = await text('[data-state="unseen"] .process-facts');
    assert.match(unseen, en ? /^Result not seen yet$/ : /^结果还没看过$/);
    assert.equal(await p.locator(".idle-countdown").count(), 1);
    assert.match(await text("#releaseIdle"), /· 2$/);
    await p.locator("#releaseIdle").click();
    assert.equal(await p.locator(".release-list li").count(), 2);
    // The owner is told which of them holds a result that nobody has seen.
    const listed = await p.locator(".release-list li").allInnerTexts();
    assert.deepEqual(
      listed.map((l) => l.includes(en ? "Result not seen yet" : "结果还没看过")),
      [false, true],
    );
    await p.clock.fastForward(56000);
    assert.match(await text(".idle-countdown"), en ? /expired/ : /已过期/);
    assert.deepEqual(await requests(), ["resources"], "countdown must not poll");
    await p.locator(".resource-confirm").click();
    assert.deepEqual(await requests(), ["resources", "resources"], "stale confirmation can only refresh");
    assert.equal(await p.locator(".resource-confirm").count(), 0);
    await p.locator("#releaseIdle").click();
    await p.evaluate(() => probe.catalog.client.epoch++);
    await p.locator(".resource-confirm").click();
    assert.deepEqual(await requests(), ["resources", "resources"], "controller changed");
    // Four at a time, whatever keeps the fifth: the note counts the windows that stay unseen as well.
    const four = () => p.getByText(en ? "Release up to four windows at a time." : "每次最多释放 4 个窗口。");
    assert.equal(await four().count(), 0);
    await p.evaluate(async () => {
      const idle = { kind: "managed", reason: "idle", eligible: true, idleMs: 0 },
        unseen = { kind: "managed", reason: "unseen", eligible: true, idleMs: 0 };
      probe.sample.rows = [idle, unseen, unseen, unseen, { ...unseen, eligible: undefined }];
      await probe.view.load();
    });
    assert.equal(await four().count(), 1);
    assert.match(await text("#releaseIdle"), /· 4$/);
    const outside = en ? " · Outside this batch of four" : " · 不在本批 4 个窗口内";
    assert.deepEqual(
      (await p.locator(".process-facts").allInnerTexts()).map((l) => l.includes(outside)),
      [false, false, false, false, true],
    );
    await p.locator("#releaseIdle").click();
    assert.deepEqual(
      (await p.locator(".release-list li").allInnerTexts()).map((l) =>
        l.includes(en ? "Result not seen yet" : "结果还没看过"),
      ),
      [false, true, true, true],
    );
    await p.evaluate(async () => {
      probe.catalog.version = 25;
      delete probe.sample.host;
      delete probe.sample.speech;
      delete probe.sample.minutes;
      probe.sample.rows = [{ kind: "shared", reason: "idle", memoryMB: 271 }];
      await probe.view.load();
    });
    assert.equal(await text(".process-summary span"), "RSS 271 MiB");
    assert.equal(
      await p.locator(".resource-host, .resource-speech, .process-children, .resource-actions").count(),
      0,
    );
    await p.evaluate(async () => {
      probe.options.demo = true;
      await probe.view.load();
    });
    assert.match(await text("#resourceStatus"), en ? /Offline example/ : /离线示例/);
    assert.match(await text(".speech-peak"), en ? /Last sampled peak/ : /上次采样峰值/);
    assert.match(await text(".finish-close"), en ? /Close on success enabled/ : /已选择成功后关闭/);
    assert.equal(await p.locator("#resourceBody button, .speech-current").count(), 0);
    assert.deepEqual(await requests(), Array(4).fill("resources"), "demo reads no host");
    console.log(
      engine.name(),
      "PASS resource metrics, expiry, controller change, legacy host and offline sample",
    );
  } finally {
    await browser.close();
  }
}
