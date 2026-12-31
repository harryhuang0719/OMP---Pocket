// Under the last reply of a session that waits for its owner: a few short answers. One tap puts the
// words into the field. Nothing goes out before the owner taps Send. Real page, service and
// encryption, a made-up OMP.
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
let origin;
async function device(width, height, locale = "zh-CN") {
  const context = await browser.newContext({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      locale,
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
  const $ = (id) => p.locator("#" + id),
    strip = $("shortReplies"),
    chips = p.locator("#shortReplies button");
  const reads = (id, wanted) =>
    p
      .waitForFunction(
        ([id, wanted]) => document.getElementById(id)?.textContent.includes(wanted),
        [id, wanted],
      )
      .catch(async () =>
        assert.fail(`${id} says "${(await $(id).textContent()).slice(0, 300)}", not "${wanted}"`),
      );
  const chosen = () => chips.evaluateAll((all) => all.map((b) => b.getAttribute("aria-pressed")).join(" "));
  // All of it on the screen, every answer whole and large enough for a finger.
  const fits = async () => {
    const view = p.viewportSize(),
      around = await strip.boundingBox();
    assert(around.y >= 0 && around.y + around.height <= view.height, "the answers are out of view");
    for (const box of await chips.evaluateAll((all) => all.map((b) => b.getBoundingClientRect().toJSON()))) {
      assert(box.left >= 0 && box.right <= view.width, "an answer is cut off at the side");
      assert(box.height >= 40 && box.width >= 44, "an answer is too small to tap");
    }
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  };
  const shot = async (name) => {
    if (process.env.POCKET_QA_OUT)
      await p.screenshot({ path: resolve(process.env.POCKET_QA_OUT, "short-replies-" + name + ".png") });
  };
  return { p, $, strip, chips, reads, chosen, fits, shot };
}
const check = "样本核对",
  gotten = () => order(check, "gotten");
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
    { strip, chips } = phone,
    field = phone.$("input");
  await phone.reads("name", check);

  // OMP is at work: there is nothing to answer yet.
  await phone.reads("entries", "核对三月的样本");
  assert(await strip.isHidden());
  await order(check, "ends", "三月看完了，缺日期的有两份。要我接着做二月吗？");
  await strip.waitFor();
  assert.deepEqual(await chips.allTextContents(), ["可以，开始吧", "继续", "可以", "批准"]);
  await phone.fits();
  await phone.shot("idle");

  // One tap fills the field. Nothing is sent, and the keyboard stays where it is.
  await chips.nth(0).tap();
  assert.equal(await field.inputValue(), "可以，开始吧");
  assert.equal(await phone.chosen(), "true false false false");
  assert.notEqual(await phone.p.evaluate(() => document.activeElement?.id), "input");
  assert(await phone.$("send").isEnabled());
  await phone.shot("chosen");
  await phone.p.waitForTimeout(700);
  assert.equal(await gotten(), "");
  // Another answer takes its place. The same one again takes it back.
  await chips.nth(1).tap();
  assert.equal(await field.inputValue(), "继续");
  assert.equal(await phone.chosen(), "false true false false");
  await chips.nth(1).tap();
  assert.equal(await field.inputValue(), "");
  assert.equal(await phone.chosen(), "false false false false");
  assert(await phone.$("send").isDisabled());

  // Words of the owner's own are never replaced: the answers are gone while they are there.
  await field.fill("先别动，我回去再看");
  await strip.waitFor({ state: "hidden" });
  await field.fill("");
  await strip.waitFor();

  // The same words typed by hand are the owner's too: no tap may take them out or change them.
  await field.fill("继续");
  await strip.waitFor({ state: "hidden" });
  await field.fill("");
  await strip.waitFor();
  assert.equal(await phone.chosen(), "false false false false");

  // With the list of commands open, Send would run a command. An answer closes the list first.
  await phone.p.evaluate(() => document.getElementById("dockCommand").click());
  await phone.$("menu").waitFor();
  await chips.nth(2).evaluate((b) => b.click());
  await phone.$("menu").waitFor({ state: "hidden" });
  assert.equal(await field.inputValue(), "可以");
  await phone.$("send").tap();
  await strip.waitFor({ state: "hidden" });
  await phone.reads("entries", "可以");
  assert.equal(await gotten(), "可以");
  await phone.reads("name", check);
  await order(check, "ends", "好，三月的先放着。");
  await strip.waitFor();

  // A file that waits to go out: no answer is offered beside it.
  const choosing = phone.p.waitForEvent("filechooser");
  await phone.$("pickAttachment").tap();
  await (await choosing).setFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("样本") });
  await phone.p.locator("#fileChips .file-chip").first().waitFor();
  await strip.waitFor({ state: "hidden" });
  await phone.p.locator("#fileChips .file-chip").first().tap();
  await phone.p.locator("#fileChips .file-chip").first().waitFor({ state: "detached" });
  await strip.waitFor();

  // A draft from before the page was loaded again is offered above the field. It is the owner's text:
  // no answer may be written over it.
  await field.fill("周五之前把缺日期的两份补上");
  await phone.p.waitForTimeout(800);
  await phone.p.reload();
  await phone.$("shell").waitFor();
  await phone.reads("name", check);
  await phone.reads("recoverText", "周五之前");
  assert.equal(await field.inputValue(), "");
  assert(await strip.isHidden());
  await phone.$("recoverUse").tap();
  assert.equal(await field.inputValue(), "周五之前把缺日期的两份补上");
  assert(await strip.isHidden());
  await field.fill("");
  await strip.waitFor();

  // Send is the owner's tap. Then OMP is at work and there is nothing to answer.
  await chips.nth(1).tap();
  await phone.$("send").tap();
  await strip.waitFor({ state: "hidden" });
  await phone.reads("entries", "继续");
  assert.equal(await gotten(), "可以 | 继续");
  assert.equal(await field.inputValue(), "");
  await order(check, "ends", "二月也看完了。");
  await strip.waitFor();
  assert.equal(await phone.chosen(), "false false false false");
  await phone.fits();

  // OMP goes on by itself because a command of its own has ended. Its last reply is still the last
  // line, and there is nothing to answer while it works.
  await order(check, "reports", "job-1");
  await strip.waitFor({ state: "hidden" });
  assert.equal(await phone.p.locator("#entries .line").last().getAttribute("class"), "line assistant");
  await order(check, "ends", "那条命令也跑完了。");
  await strip.waitFor();

  // A message that the owner took back waits above the field. It is theirs to put back first.
  await order(check, "owner", "核对四月的样本");
  await field.fill("四月只看华东");
  await phone.$("send").tap();
  await phone.reads("turnOpen", "四月只看华东");
  await field.fill("/cancel");
  await phone.$("send").tap();
  await phone.reads("savedText", "四月只看华东");
  await order(check, "ends", "四月看完了。");
  await phone.reads("entries", "四月看完了。");
  await phone.p.waitForTimeout(600);
  assert(await strip.isHidden());
  await phone.$("restore").tap();
  assert.equal(await field.inputValue(), "四月只看华东");
  assert(await strip.isHidden());
  await field.fill("");
  await strip.waitFor();

  // The narrowest phone, with the page in English. What it writes is its own: the first phone keeps its field.
  const small = await device(320, 568, "en-US");
  await small.reads("name", check);
  await small.strip.waitFor();
  assert.deepEqual(await small.chips.allTextContents(), ["Yes, go ahead", "Continue", "OK", "Approve"]);
  await small.fits();
  await small.chips.nth(0).tap();
  assert.equal(await small.$("input").inputValue(), "Yes, go ahead");
  assert.equal(await small.chosen(), "true false false false");
  await small.shot("small");
  assert.equal(await field.inputValue(), "");
  assert.equal(await phone.chosen(), "false false false false");

  // A question that OMP waits for has its own form.
  await order(check, "asks", "缺日期的要剔除吗？", ["剔除", "保留"]);
  await phone.$("questionOpen").waitFor();
  assert(await strip.isHidden());
  assert(await small.strip.isHidden());

  assert.deepEqual(errors, []);
  console.log("PASS short answers fill the field with one tap, and only the owner's tap sends them");
} finally {
  await browser.close();
  if (child.exitCode === null) {
    const gone = once(child, "exit");
    child.stdin.write("stop\n");
    await gone;
  }
  lines.close();
}
