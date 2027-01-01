// The sessions of Codex that wait for their owner, on the real page in front of a real service. The
// service has a made-up folder of Codex and no OMP at all: tests/preview.ts codex. Here the page and
// the service say to each other what tests/waiting-rows.mjs and tests/waiting-service.test.ts each
// try with a stand-in for the other side.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, webkit } from "playwright";
import { asks, enters } from "./pairing.mjs";

const said = {
  账本对账: "三份样本都核对完了，结果一致。",
  样本核对: "缺日期的两份要剔除吗？",
  夜间回归: "失败",
};

for (const engine of [webkit, chromium]) {
  const proc = spawn("bun", ["--no-env-file", "tests/preview.ts", "codex"], {
    cwd: resolve(import.meta.dirname, ".."),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const events = createInterface({ input: proc.stdout });
  const initial = once(events, "line");
  const local = async (value) => {
    const ready = once(events, "line");
    proc.stdin.write(value + "\n");
    return (await ready)[0];
  };
  // The answer comes when the service has looked at what happened in Codex.
  const codex = async (step) => assert.equal(await local("codex-" + step), "fixture-codex-" + step);
  const browser = await engine.launch(),
    errors = [];
  try {
    const origin = (await initial)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    const p = await browser.newPage({
      viewport: { width: 393, height: 852 },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    p.setDefaultTimeout(17000);
    p.on("pageerror", (e) => errors.push(e.name + ": " + e.message));
    p.on("request", (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith("blob:")) errors.push("external");
    });
    await p.goto(origin);
    await asks(p);
    const code = p.locator("#binding");
    await code.waitFor();
    assert.equal(await local("bind " + (await code.textContent()).replaceAll(" ", "")), "linked");
    await enters(p);
    await p.locator("#shell").waitFor();

    const number = (n) =>
      p.waitForFunction((n) => document.getElementById("inboxCount").textContent === String(n), n);
    // The number stays what it is for this long.
    const stays = async (n, seconds) => {
      for (let i = 0; i < seconds * 2; i++) {
        assert.equal(await p.locator("#inboxCount").textContent(), String(n));
        await p.waitForTimeout(500);
      }
    };
    const rows = p.locator("#station .mc-codex");
    // Name, words and whether the owner has seen it, for every row on the workbench.
    const read = () =>
      rows.evaluateAll((all) =>
        all.map((row) => [
          row.querySelector("strong").textContent,
          row.querySelector("small").textContent,
          row.dataset.seen === "true",
        ]),
      );
    // A list that is opened again shows for a moment what the page knew, and then what the computer says.
    const seen = (...all) =>
      p.waitForFunction(
        (all) =>
          JSON.stringify(
            Array.from(document.querySelectorAll("#station .mc-codex"), (row) => row.dataset.seen === "true"),
          ) === JSON.stringify(all),
        all,
      );
    const groups = async () =>
      (await p.locator("#station .mc-content h3").allTextContents()).filter((h) => h.startsWith("Codex"));
    const home = async (count) => {
      await p.evaluate(() => document.getElementById("homeInfo").click());
      await p.locator("#station .mc-local-footer").waitFor();
      if (count) await rows.nth(count - 1).waitFor();
    };
    const leave = async () => {
      await p.locator("#station .mc-header button", { has: p.locator('use[href="#shellIcon"]') }).tap();
      await p.locator("#station").waitFor({ state: "hidden" });
    };

    // Before the owner has switched it on there is nothing of Codex, although sessions are there.
    await number(0);
    await home();
    assert.deepEqual(await groups(), []);
    assert.equal(await rows.count(), 0);
    await leave();

    // Three sessions end, each in its own way. They count, and nothing is in front yet.
    await codex("on");
    await codex("ends 账本对账");
    await codex("asks 样本核对");
    await codex("fails 夜间回归");
    await number(3);
    await stays(3, 5);

    // On the workbench: one row each, with its words, none of them seen.
    await home(3);
    assert.deepEqual(await groups(), ["Codex3"]);
    const first = await read();
    assert.deepEqual(Object.fromEntries(first.map(([name, words]) => [name, words])), said);
    assert.deepEqual(
      first.map((row) => row[2]),
      [false, false, false],
    );
    // In front for three seconds: the page says so, and the service counts them no longer. The rows
    // stay as they are while the owner looks at them.
    await number(0);
    assert.deepEqual(await read(), first);
    await leave();
    await home(3);
    await seen(true, true, true);
    await leave();

    // The owner writes in one of them, and Codex works: its row goes. Its next reply is news.
    await codex("starts 账本对账");
    await home(2);
    await seen(true, true);
    assert.deepEqual((await read()).map((row) => row[0]).sort(), ["夜间回归", "样本核对"].sort());
    await leave();
    await codex("ends 账本对账");
    await number(1);
    await stays(1, 4);
    // He reads it in the terminal. Codex notes that, and it counts no longer here.
    await codex("reads 账本对账");
    await number(0);

    // The page is opened by a tap on an alert about one of them. What it is told first has the row
    // already, so the list opens at it, and in front for three seconds it is seen.
    await codex("asks 样本核对");
    await number(1);
    await home(3);
    const key = await rows.filter({ hasText: "样本核对" }).getAttribute("data-waiting");
    await p.addInitScript(() =>
      new MutationObserver(() => {
        const row = document.querySelector("#pastJobs .located");
        if (row) globalThis.located = row.dataset.waiting;
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] }),
    );
    await p.goto(origin + "#task=" + key);
    await p.reload();
    await p.waitForFunction((key) => globalThis.located === key, key);
    assert(await p.locator("#center").isVisible());
    await number(0);
    await p.locator("#centerClose").tap();
    await p.locator("#center").waitFor({ state: "hidden" });

    // One tap for all, and its undo, said to the service and answered by it.
    await codex("asks 样本核对");
    await number(1);
    await home(3);
    await p.locator("#station .mc-local-footer ~ button", { hasText: "待办和通知" }).tap();
    await p.locator("#center").waitFor();
    await p.locator("#pastJobs .codexRow").first().waitFor();
    const clear = p.locator("#jobList .inboxClear button");
    await clear.tap();
    await number(0);
    await p.locator("#jobList .inboxClear span").waitFor();
    await clear.tap();
    await number(1);
    await p.locator("#centerClose").tap();
    await p.locator("#center").waitFor({ state: "hidden" });

    // Switched off: nothing of Codex is left. Switched on again: what ended before that is no news.
    await codex("off");
    await number(0);
    await home();
    await p.waitForFunction(() => !document.querySelector("#station .mc-codex"));
    assert.deepEqual(await groups(), []);
    await leave();
    await codex("on");
    await stays(0, 4);
    await home(3);
    await seen(true, true, true);

    assert.deepEqual(errors, []);
    console.log(engine.name(), "ok");
  } finally {
    await browser.close();
    proc.stdin.end();
    proc.kill();
    await once(proc, "exit").catch(() => {});
  }
}
