// The page opens on a slow connection with several long sessions. The one the owner was in is there
// first, the others are named at once and their text follows. Nothing may look empty, new or read
// that is not. Real page, service and encryption, a made-up OMP.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { asks, enters } from "./pairing.mjs";
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const child = spawn("bun", ["--no-env-file", "tests/owner-states.ts"], {
    cwd,
    stdio: ["pipe", "pipe", "inherit"],
  }),
  lines = createInterface({ input: child.stdout }),
  first = once(lines, "line"),
  waiting = new Map();
let sent = 0;
const order = (...words) =>
  new Promise((done, fail) => {
    waiting.set(++sent, { done, fail });
    child.stdin.write(JSON.stringify([sent, ...words]) + "\n");
  });
const browser = await webkit.launch(),
  errors = [];
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  locale: "zh-CN",
  reducedMotion: "reduce",
});
await context.addInitScript(() => localStorage.setItem("pocket-landing", "terminal"));
let p;
const open = async () => {
  if (p) await leave();
  p = await context.newPage();
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(origin);
};
// The owner closes the page and opens it again later. The browser ends it a moment after `close` returns,
// and until then its channel is still in use.
const leave = async () => {
  await p.close();
  p = undefined;
  const beside = await context.newPage();
  await beside.goto(origin + "/none");
  const held = () => beside.evaluate(async () => (await navigator.locks.query()).held.length);
  for (let i = 0; await held(); i++) {
    assert(i < 200, "the closed page keeps its channel");
    await beside.waitForTimeout(50);
  }
  await beside.close();
};
const $ = (id) => p.locator("#" + id);
const reads = (id, wanted) =>
  p
    .waitForFunction(
      ([id, wanted]) => document.getElementById(id)?.textContent.includes(wanted),
      [id, wanted],
    )
    .catch(async () =>
      assert.fail(`${id} says "${(await $(id).textContent()).slice(0, 300)}", not "${wanted}"`),
    );
// Every answer takes `ms`. What the page shows in the meantime is written down.
let slow = 0;
await context.route("**/v1", async (route) => {
  if (slow) await new Promise((done) => setTimeout(done, slow));
  await route.continue().catch(() => {});
});
const names = ["样本核对", "月度汇总", "预览服务", "清理旧文件"],
  last = (name) => name + "的最后一句",
  talk = (name) =>
    Array.from({ length: 20 }, (_, i) => [
      i % 2 ? "assistant" : "user",
      i === 19 ? last(name) : i + " " + "核对记录 ".repeat(450),
    ]);
const list = async () => {
  await $("openDrawer").tap();
  await p.locator("#rooms .room").first().waitFor();
};
const listed = () => p.locator("#rooms .room").evaluateAll((all) => all.map((n) => n.innerText));
// The page goes in by itself or offers its button. On a busy machine that takes a moment to show.
const connect = async () => {
  await $("shell").or($("retry")).locator("visible=true").first().waitFor();
  if (await $("retry").isVisible()) await $("retry").tap();
  await $("shell").waitFor({ timeout: 20000 });
};
const enter = async (name) => {
  await list();
  await p.locator("#rooms .room", { hasText: name }).tap();
  await reads("name", name);
};
let origin;
try {
  origin = (await first)[0].split(" ")[1];
  lines.on("line", (line) => {
    const [n, value, fault] = JSON.parse(line);
    if (fault) waiting.get(n).fail(Error(fault));
    else waiting.get(n).done(value);
    waiting.delete(n);
  });
  await open();
  await asks(p);
  await $("binding").waitFor();
  await order("lab", "pair", (await $("binding").textContent()).replaceAll(" ", ""));
  await enters(p);
  await $("shell").waitFor();
  for (const name of names) await order("lab", "omp", name, name, talk(name));
  // The owner has seen all of them and stays in the second.
  for (const name of [...names, names[1]]) {
    await enter(name);
    await reads("entries", last(name));
    await p.waitForTimeout(400);
  }

  // Meanwhile one of the others has an answer.
  await leave();
  await order(names[2], "owner", "再看一次");
  await order(names[2], "ends", "预览服务看过了。");
  slow = 1200;
  await open();
  await connect();
  await reads("name", names[1]);
  assert((await $("entries").textContent()).includes(last(names[1])), "the page opened without its session");
  await list();
  const early = await listed();
  for (const name of names)
    assert(
      early.some((text) => text.includes(name)),
      name + " is not in the list yet: " + early,
    );
  // One whose text is not there yet. It says so, and is the next to come.
  await p.locator("#rooms .room", { hasText: names[3] }).tap();
  await reads("name", names[3]);
  const now = await p.evaluate(() => ({
    empty: document.getElementById("empty").hidden ? "" : document.getElementById("empty").innerText,
    rows: document.querySelectorAll("#entries .line").length,
  }));
  assert.deepEqual([now.rows, now.empty.trim()], [0, "读取记录…"]);
  await reads("entries", last(names[3]));
  assert(await $("empty").isHidden());
  // It opens where it ends, not at its first line.
  await p.waitForTimeout(300);
  assert(
    await $("feed").evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight < 4),
    "the session does not open at its end",
  );

  // When all are there, only the one with the answer has something new.
  slow = 0;
  await list();
  const fresh = () =>
    p.locator("#rooms .room").evaluateAll((all) =>
      all.flatMap((n) => {
        const count = n.querySelector(".message-count");
        return count ? [n.querySelector("b").textContent + " " + count.textContent] : [];
      }),
    );
  await p.locator("#rooms .message-count").first().waitFor();
  assert.deepEqual(await fresh(), [names[2] + " 2"]);

  // The same where no reading position is kept. What comes in while the text is still on its way is new.
  await p.evaluate(() => localStorage.setItem("pocket-remember-position", "off"));
  slow = 1200;
  await open();
  await connect();
  const shown = await $("name").textContent(),
    other = names.findLast((name) => !shown.includes(name));
  await order(other, "owner", "还有一件");
  await order(other, "ends", "这件也看过了。");
  slow = 0;
  await list();
  await p.locator("#rooms .message-count").first().waitFor();
  assert.deepEqual(await fresh(), [other + " 2"]);
  await p.evaluate(() => localStorage.removeItem("pocket-remember-position"));

  // The installed app is opened. It goes on in the channel it had: one question, one answer.
  await leave();
  await context.addInitScript(() => {
    localStorage.removeItem("pocket-landing");
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      query === "(display-mode: standalone)"
        ? Object.assign(new EventTarget(), { matches: true, media: query })
        : real(query);
  });
  const asked = [];
  context.on("request", (r) => r.method() === "POST" && asked.push(new URL(r.url()).pathname));
  await open();
  await $("station").waitFor();
  await p.locator("#station .mc-row:visible", { hasText: names[0] }).first().waitFor();
  assert.deepEqual([...new Set(asked)], ["/v1"]);
  // A second window next to it has a channel of its own. The computer tells the two apart by that.
  asked.length = 0;
  const second = await context.newPage();
  await second.goto(origin);
  await second.locator("#station .mc-row:visible", { hasText: names[0] }).first().waitFor();
  assert(asked.includes("/enter"), "two windows share one channel");
  await second.close();
  // Pocket has started again in the meantime and does not know the channel. The key of this device
  // opens a new one, and the owner sees nothing of it.
  await leave();
  await order("lab", "restart");
  await order("lab", "omp", names[0], names[0], talk(names[0]));
  asked.length = 0;
  await open();
  await $("station").waitFor();
  await p.locator("#station .mc-row:visible", { hasText: names[0] }).first().waitFor();
  assert.deepEqual(asked.slice(0, 3), ["/v1", "/trial", "/enter"]);
  // Where the owner wants the last session instead of the workbench, it opens as fast.
  await leave();
  await context.addInitScript(() => localStorage.setItem("pocket-landing", "terminal"));
  asked.length = 0;
  await open();
  await $("shell").waitFor();
  await reads("name", names[0]);
  assert(await $("station").isHidden());
  assert.deepEqual([...new Set(asked)], ["/v1"]);
  // The owner has removed the device on the Mac. It is asked to connect as on any other day.
  await leave();
  await order("lab", "removes");
  await open();
  await $("retry").waitFor();
  assert(await $("shell").isHidden());
  await reads("retry", "连接我的 "); // Mac, Linux or WSL2
  assert.deepEqual(errors, []);
  console.log("the shown session comes first, the others are named at once and nothing looks empty — ok");
} finally {
  await browser.close();
  if (child.exitCode === null) {
    const gone = once(child, "exit");
    child.stdin.write("stop\n");
    await gone;
  }
  lines.close();
}
