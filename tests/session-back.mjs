// The OMP of the session on the phone is closed, also in the middle of a task, and opened again.
// What the page says in between, and that the session is back with what was typed, but never in the
// way of what the owner does by then. Real page, service and encryption, a made-up OMP.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { hostLabel } from "./host-label.mjs";
import { asks, enters } from "./pairing.mjs";
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function run(en) {
  const t = (zh, english) => (en ? english : zh);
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
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    reducedMotion: "reduce",
    deviceScaleFactor: 2,
  });
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.message));
  // No answer arrives while this is set, also not the one to a question that is on its way.
  let cutOff = false;
  // The first answer in a new channel waits for this.
  let entered = false,
    late;
  await p.route("**/enter", async (route) => {
    await route.continue();
    entered = true;
  });
  await p.route("**/v1", async (route) => {
    const answer = await route.fetch().catch(() => undefined);
    if (entered && late) await late;
    await (cutOff || !answer ? route.abort() : route.fulfill({ response: answer })).catch(() => {});
  });
  const $ = (id) => p.locator("#" + id),
    flat = (s) => s.replace(/\s+/g, " ").trim(),
    says = async (at) => flat(await at.innerText()),
    row = (name) => p.locator("#station .mc-row:visible", { hasText: name });
  const reads = (id, wanted) =>
    p
      .waitForFunction(
        ([id, wanted]) => document.getElementById(id)?.textContent.replace(/\s+/g, " ").includes(wanted),
        [id, wanted],
      )
      .catch(async () => assert.fail(`${id} says "${await $(id).textContent()}", not "${wanted}"`));
  const shot = async (name) => {
    if (process.env.POCKET_QA_OUT)
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, "back-" + t("zh-", "en-") + name + ".png"),
      });
  };
  const home = async (tab = "home") => {
    if (await $("station").isHidden()) await p.evaluate(() => document.getElementById("homeInfo").click());
    await p.locator(`#station [data-tab="${tab}"]:visible`).tap();
  };
  const enter = async (name) => {
    await home("sessions");
    await row(name).first().tap();
    await reads("name", name);
  };
  const summary = t("月度汇总", "Monthly summary"),
    check = t("样本核对", "Sample check"),
    draft = t("把三月的也加上", "Add March as well"),
    closed = t(
      summary + "已在 " + hostLabel + " 上关闭",
      summary + " was closed on your " + hostLabel + (hostLabel === "Mac" ? "" : " host"),
    ),
    unfinished = t("这一轮没有做完", "in the middle of a turn"),
    returns = t("这里会自动接回", "it comes back here"),
    cut = t("已中断", "Interrupted");
  try {
    const origin = (await first)[0].split(" ")[1];
    lines.on("line", (line) => {
      const [n, value, fault] = JSON.parse(line);
      if (fault) waiting.get(n).fail(Error(fault));
      else waiting.get(n).done(value);
      waiting.delete(n);
    });
    await p.addInitScript((language) => localStorage.setItem("pocket-language-v1", language), t("zh", "en"));
    await p.goto(origin);
    await asks(p);
    await $("binding").waitFor();
    await order("lab", "pair", (await $("binding").textContent()).replaceAll(" ", ""));
    await enters(p);
    await $("shell").waitFor();
    for (const name of [summary, check]) await order("lab", "omp", name);

    // In the middle of a task, with something typed.
    await enter(summary);
    await order(summary, "owner");
    await $("input").fill(draft);
    await order("lab", "hangsUp", summary, 0);
    await reads("empty", closed);
    await reads("empty", unfinished);
    await reads("empty", returns);
    assert.match(await says($("empty").locator("p")), /\d\d:\d\d/);
    assert.equal(await $("input").inputValue(), "");
    await shot("closed");

    // Wherever there is its result, it has the same word.
    await home();
    await row(summary).filter({ hasText: cut }).first().waitFor();
    await shot("workbench");
    await row(summary).first().tap();
    await reads("refStatus", cut);
    await reads("refOutput", unfinished);
    await reads("refOutput", returns);
    await shot("result");
    await $("refClose").tap();
    await p.evaluate(() => document.getElementById("taskQuick").click());
    await p.locator('[data-inbox-mode="all"]').tap();
    await p
      .locator("#pastJobs .receipt-row:visible", { hasText: summary })
      .filter({ hasText: cut })
      .waitFor();
    assert(!(await says($("pastJobs"))).includes(t("已停止", "Stopped")));
    await shot("inbox");

    // A page that is loaded only now says it too.
    await p.reload();
    await $("shell").waitFor();
    await reads("empty", closed);

    // It is opened again: the session is there, and nobody had to look for it.
    await order("lab", "again", summary, []);
    await reads("name", summary);
    await $("empty")
      .waitFor({ state: "hidden" })
      .catch(() => {});

    // The same with something typed in a page that stays open.
    await $("input").fill(draft);
    await order("lab", "hangsUp", summary, 0);
    await reads("empty", closed);
    assert(!(await says($("empty"))).includes(unfinished), "nothing ran this time");
    await order("lab", "again", summary, []);
    await reads("name", summary);
    assert.equal(await $("input").inputValue(), draft);
    assert(await $("recover").isHidden(), "the draft is there twice");
    await shot("back");

    // The owner is on the workbench by then: it stays.
    await order("lab", "hangsUp", summary, 0);
    await reads("empty", closed);
    await home();
    await order("lab", "again", summary, []);
    await row(summary).first().waitFor();
    await p.waitForTimeout(1500);
    assert(await $("station").isVisible(), "the workbench was taken away");

    // The owner went on in another session: that stays, and the draft can be taken back later.
    await enter(summary);
    assert.equal(await $("input").inputValue(), draft);
    await order("lab", "hangsUp", summary, 0);
    await reads("empty", closed);
    await enter(check);
    await order("lab", "again", summary, []);
    await p.waitForTimeout(1500);
    await reads("name", check);
    await enter(summary);
    await reads("recoverText", draft);
    await $("recoverUse").tap();
    assert.equal(await $("input").inputValue(), draft);

    // In the background it closes and is back before the page hears of either. What was typed last is
    // still on its way into the store by then.
    await p.evaluate(() => {
      const { subtle } = crypto,
        encrypt = subtle.encrypt.bind(subtle);
      subtle.encrypt = async (how, key, data) => {
        if (new TextDecoder().decode(data).includes('"until"')) await new Promise((r) => setTimeout(r, 4000));
        return encrypt(how, key, data);
      };
    });
    await $("input").fill(draft + " 1");
    await enter(check);
    cutOff = true;
    await order("lab", "hangsUp", summary, 0);
    await order("lab", "again", summary, []);
    await p.waitForTimeout(500);
    cutOff = false;
    await $("banner").waitFor({ state: "hidden" });
    await p.waitForTimeout(4000);
    await p.evaluate(() => delete crypto.subtle.encrypt);
    await enter(summary);
    await reads("recoverText", draft + " 1");
    await $("recoverUse").tap();
    await $("input").fill(draft);

    // Pocket itself starts again. What is typed until the page has the new list counts.
    entered = false;
    let arrives = () => {};
    late = new Promise((done) => (arrives = done));
    await order("lab", "restart");
    await p.waitForRequest("**/enter");
    await p.waitForTimeout(300);
    await $("input").fill(draft + " 2");
    arrives();
    late = undefined;
    await p.waitForFunction(() => !document.getElementById("input").value);
    for (const name of [check, summary]) await order("lab", "again", name, []);
    await reads("name", summary);
    assert.equal(await $("input").inputValue(), draft + " 2");

    // Or began to write on the start page.
    await $("input").fill("");
    await order("lab", "hangsUp", summary, 0);
    await reads("empty", closed);
    await $("input").fill("/new");
    await order("lab", "again", summary, []);
    await p.waitForTimeout(1500);
    assert.equal(await $("input").inputValue(), "/new");
    await $("input").fill("");
    await reads("name", summary);

    // Only the sharing has stopped. OMP goes on, and Pocket waits for nothing.
    await order("lab", "hangsUp", summary);
    await $("empty").waitFor();
    await p.waitForTimeout(1500);
    assert(!(await says($("empty"))).includes(closed));

    // Another session that only looks the same on the phone does not get what was typed for this one.
    await order("lab", "again", summary, []);
    await enter(summary);
    await $("input").fill(draft);
    await order("lab", "hangsUp", summary, 0);
    await reads("empty", closed);
    await order("lab", "twin", summary);
    await p.waitForTimeout(1500);
    assert(await $("empty").isVisible(), "another session took its place");
    assert.equal(await $("input").inputValue(), "");
    assert.deepEqual(errors, []);
    console.log(t("zh", "en") + ": a session whose OMP was closed says so and comes back by itself — ok");
  } catch (e) {
    await shot("failed");
    throw e;
  } finally {
    await browser.close();
    if (child.exitCode === null) {
      const gone = once(child, "exit");
      child.stdin.write("stop\n");
      await gone;
    }
    lines.close();
  }
}
await Promise.all([run(false), run(true)]);
