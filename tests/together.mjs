// A phone and a tablet of one owner, side by side in the same sessions. What one of them does shows
// on the other, and never changes what the other is about to do. Real page, service and encryption,
// a made-up OMP.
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
// One device: its page and what it reads there.
async function device(width, height) {
  const context = await browser.newContext({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      reducedMotion: "reduce",
    }),
    p = await context.newPage();
  await context.addInitScript(() => localStorage.setItem("pocket-landing", "terminal"));
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(origin);
  await asks(p);
  await p.locator("#binding").waitFor();
  await order("lab", "pair", (await p.locator("#binding").textContent()).replaceAll(" ", ""));
  await enters(p);
  await p.locator("#shell").waitFor();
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
  const issue = async (words) => {
    await $("input").fill(words);
    await $("send").tap();
  };
  const enter = async (name) => {
    await p.evaluate((name) => {
      const rows = [...document.querySelectorAll("#sessions button, #sessionList button, [data-room]")];
      rows.find((b) => b.textContent.includes(name))?.click();
    }, name);
    await reads("name", name);
  };
  const shot = async (name) => {
    if (process.env.POCKET_QA_OUT)
      await p.screenshot({ path: resolve(process.env.POCKET_QA_OUT, "together-" + name + ".png") });
  };
  return { p, $, reads, issue, enter, shot };
}
const check = "样本核对",
  question = "缺日期的两份要剔除吗？";
let origin;
try {
  origin = (await first)[0].split(" ")[1];
  lines.on("line", (line) => {
    const [n, value, error] = JSON.parse(line),
      { done, fail } = waiting.get(n);
    waiting.delete(n);
    if (error) fail(Error(error));
    else done(value);
  });
  await order("lab", "omp", check);
  await order(check, "owner", "核对三月的样本");
  const phone = await device(390, 844),
    tablet = await device(834, 1112);
  await phone.reads("name", check);
  await tablet.reads("name", check);

  // The phone rewrites a message in the queue. The tablet lets the queue go on meanwhile.
  await phone.issue("先看二月");
  await tablet.p.waitForFunction(() => !document.getElementById("turnInfo").hidden);
  await phone.issue("/queue");
  await phone.p.locator("#turnList .turn-label", { hasText: "先看二月" }).tap();
  await phone.$("turnText").waitFor();
  await phone.$("turnText").fill("先看二月，只看华东");
  await tablet.issue("/queue");
  await tablet.reads("turnResume", "继续");
  await tablet.$("turnResume").tap();
  await tablet.reads("turnResume", "暂停");
  await phone.p.waitForTimeout(1500); // The phone has heard of it.
  await phone.reads("turnNote", "保存后仍暂停");
  await phone.$("turnSave").tap();
  await tablet.p.locator("#turnList .turn-label", { hasText: "只看华东" }).waitFor();
  await tablet.reads("turnResume", "继续");
  await phone.shot("queue");
  await order(check, "ends", "三月看完了。");
  assert.equal(await order(check, "gotten"), "");
  await tablet.$("turnResume").tap();
  await phone.p.waitForFunction(() => document.getElementById("entries").textContent.includes("只看华东"));
  assert.equal(await order(check, "gotten"), "先看二月，只看华东");
  await phone.$("turnClose").tap();
  await tablet.$("turnClose").tap();

  // One tap for a question and what else is new. "Undo" stays, although the session follows a moment later.
  await order(check, "ends", "二月看完了。\n\n" + question);
  await phone.reads("quickCount", "2");
  await phone.issue("/tasks");
  const clear = phone.p.locator("#jobList .inboxClear button");
  await clear.filter({ hasText: "全部标为已看" }).tap();
  await phone.p.locator(".inboxDone").waitFor();
  await phone.p.waitForTimeout(1500);
  await clear.filter({ hasText: "撤销" }).waitFor();
  await phone.shot("cleared");
  await tablet.p.waitForFunction(() => document.getElementById("quickCount").textContent.trim() !== "2");
  await clear.filter({ hasText: "撤销" }).tap();
  await tablet.reads("quickCount", "2");
  await phone.p.locator("#jobList .inboxLine", { hasText: check }).waitFor();
  await phone.$("centerClose").tap();

  // The phone takes a message back. It is still to go back into the field when the tablet wants to close.
  const closes = async () => {
    await tablet.p.waitForFunction(() => document.getElementById("toast").hidden);
    await tablet.issue("/close");
    if (await tablet.$("leaveRoom").isVisible()) await tablet.$("confirmLeave").tap();
    await tablet.reads("toast", "另一台设备");
  };
  await order(check, "owner", "核对四月的样本");
  await phone.issue("还没写完的要求");
  await phone.reads("turnOpen", "还没写完的要求");
  await phone.issue("/cancel");
  await phone.reads("savedText", "还没写完的要求");
  await order(check, "ends", "四月看完了。");
  await tablet.reads("entries", "四月看完了。");
  await tablet.p.waitForTimeout(1500);
  await closes();
  await phone.$("restore").tap();

  // Now it is a draft on the phone. The tablet does not see it, and does not close the session over it.
  await tablet.p.waitForTimeout(1500);
  assert.equal(await tablet.$("input").inputValue(), "");
  await closes();
  await tablet.shot("kept");
  assert.equal(await phone.$("input").inputValue(), "还没写完的要求");
  await phone.reads("name", check);

  // The phone sends it, and OMP is slow to begin. The tablet need not wait for that.
  await order(check, "stalls");
  const before = await order(check, "gotten");
  await phone.$("send").tap();
  await tablet.p.waitForFunction(() =>
    document.getElementById("input").placeholder.includes("等待原会话确认"),
  );
  await tablet.$("input").fill("也看一下四月");
  await tablet.$("send").tap();
  await phone.reads("turnOpen", "也看一下四月");
  await tablet.shot("behind");
  assert.equal(await tablet.$("input").inputValue(), "");
  assert.equal(await order(check, "gotten"), before + " | 还没写完的要求");
  await order(check, "owner", "还没写完的要求", true);
  await order(check, "ends", "写完了。");
  await phone.reads("pending", "发送中");
  assert.equal(await order(check, "gotten"), before + " | 还没写完的要求 | 也看一下四月");

  // A third device signs in. It shows its code by itself, and the phone lets it in with one tap.
  const newcomer = async (options, init) => {
    const context = await browser.newContext({ locale: "zh-CN", reducedMotion: "reduce", ...options });
    if (init) await context.addInitScript(init);
    const p = await context.newPage();
    p.setDefaultTimeout(15000);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(origin);
    await p.locator("#binding").waitFor();
    return p;
  };
  const computer = await newcomer({ viewport: { width: 1180, height: 760 } });
  const code = await computer.locator("#binding").textContent();
  assert.match(code, /^[0-9A-F]{4} [0-9A-F]{4}$/);
  assert.match(await computer.locator("#gateText").textContent(), /已配对的设备/);
  await phone.$("joinYes").waitFor();
  // A tap that was meant for what was there before does not count.
  await phone.p.evaluate(() => {
    const box = document.getElementById("joinAsk");
    box.hidden = true;
    return new Promise((done) =>
      setTimeout(() => {
        box.hidden = false;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            document.getElementById("joinYes").click();
            done();
          }),
        );
      }, 60),
    );
  });
  await phone.p.waitForTimeout(900);
  // Neither does one right after the owner came back from another app or tab.
  await phone.p.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }
    document.getElementById("joinYes").click();
  });
  await phone.p.waitForTimeout(900);
  // Nor one right after a window over the whole page was closed.
  await phone.p.evaluate(async () => {
    const cover = document.body.appendChild(document.createElement("dialog"));
    cover.showModal();
    await new Promise((done) => setTimeout(done, 900));
    cover.close();
    await new Promise((done) => setTimeout(done, 30));
    document.getElementById("joinYes").click();
    cover.remove();
  });
  await phone.p.waitForTimeout(900);
  assert(await computer.locator("#shell").isHidden());
  assert(await phone.$("joinYes").isVisible());
  assert.equal(await phone.$("joinCode").textContent(), code);
  assert.equal(await tablet.$("joinCode").textContent(), code);
  await phone.reads("joinTitle", "Mac 想加入");
  await phone.shot("joins");
  await tablet.shot("joins-tablet");
  await phone.$("joinYes").tap();
  await computer.locator("#shell").waitFor();
  await tablet.$("joinAsk").waitFor({ state: "hidden" });
  assert(await phone.$("joinAsk").isHidden());
  await phone.reads("name", check);

  // Another one is refused. It stops asking, and the phone is left in peace.
  const stranger = await newcomer({ viewport: { width: 390, height: 844 }, hasTouch: true }, () => {
    Object.defineProperty(navigator, "standalone", { value: true });
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone) Safari/605.1.15" });
  });
  let tries = 0;
  stranger.on("request", (r) => void (r.url().endsWith("/trial") && tries++));
  await tablet.reads("joinTitle", "iPhone 想加入");
  await tablet.p.waitForTimeout(900);
  await tablet.$("joinNo").tap();
  await stranger.waitForFunction(() =>
    document.getElementById("gateTitle").textContent.includes("没有被允许"),
  );
  assert(await stranger.locator("#binding").isHidden());
  tries = 0;
  await stranger.waitForTimeout(4500);
  assert.equal(tries, 0);
  assert(await phone.$("joinAsk").isHidden());

  // With four devices the next one can only be refused. When one of them goes, Allow comes up where
  // Decline has been. A tap that was on its way does not count as a yes.
  const fourth = await newcomer({ viewport: { width: 1180, height: 760 } });
  await phone.$("joinYes").waitFor();
  await phone.p.waitForTimeout(900);
  await phone.$("joinYes").tap();
  await fourth.locator("#shell").waitFor();
  const fifth = await newcomer({ viewport: { width: 1180, height: 760 } });
  await phone.reads("joinText", "到上限了");
  assert(await phone.$("joinYes").isHidden());
  await phone.p.waitForTimeout(900);
  const tapped = phone.p.evaluate(
    () =>
      new Promise((done) => {
        const yes = document.getElementById("joinYes");
        new MutationObserver(() => {
          if (!yes.hidden) done(yes.click());
        }).observe(yes, { attributes: true });
      }),
  );
  await order("lab", "removesLast");
  await tapped;
  await phone.p.waitForTimeout(3500);
  assert(await fifth.locator("#shell").isHidden());
  await phone.$("joinYes").tap();
  await fifth.locator("#shell").waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS a paired device lets another one in with one tap, or refuses it");
  console.log("PASS a phone and a tablet share a queue, one tap for everything new, and keep their drafts");
} finally {
  await browser.close();
  if (child.exitCode === null) {
    const gone = once(child, "exit");
    child.stdin.write("stop\n");
    await gone;
  }
  lines.close();
}
