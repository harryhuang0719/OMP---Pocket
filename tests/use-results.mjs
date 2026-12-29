// Using a result on the phone: links and files named in a reply, and opening a finished task.
// Against the real service and OMP with synthetic data.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";

async function run(engine) {
  const name = engine.name();
  const proc = spawn("bun", ["--no-env-file", "tests/preview.ts", "native"], {
    cwd: resolve(import.meta.dirname, ".."),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const events = createInterface({ input: proc.stdout }),
    initial = once(events, "line");
  const local = async (value) => {
    const ready = once(events, "line");
    proc.stdin.write(value + "\n");
    return (await ready)[0];
  };
  // After a tap on a web address WebKit opens a connection ahead of the page, although the route below answers
  // it. With this proxy, which is a closed port, that never leaves the computer.
  const browser = await engine.launch({
      proxy: { server: "http://127.0.0.1:1", bypass: "127.0.0.1,localhost" },
    }),
    errors = [],
    outside = [];
  let origin, p;
  const pair = async (second = false) => {
    const context = await browser.newContext({
      viewport: { width: 393, height: 852 },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
      colorScheme: second ? "light" : "dark",
    });
    await context.route(/^https:/, (route) => {
      outside.push(route.request().url());
      return route.fulfill({ contentType: "text/html", body: "<title>elsewhere</title>" });
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(17000);
    tab.on("pageerror", (e) => errors.push(e.message));
    await tab.goto(origin);
    await tab.locator("#retry").tap();
    const code = tab.locator("#binding");
    await code.waitFor();
    const key = (await code.textContent()).replaceAll(" ", "");
    assert.equal(await local((second ? "add " : "bind ") + key), second ? "added" : "linked");
    await tab.locator("#retry").tap();
    await tab.locator("#shell").waitFor();
    return tab;
  };
  const shot = async (page, key) => {
    if (!process.env.POCKET_QA_OUT) return;
    await page.waitForTimeout(250);
    await page.screenshot({
      path: resolve(process.env.POCKET_QA_OUT, name + "-" + key + ".png"),
      scale: "css",
    });
  };
  try {
    origin = (await initial)[0].split(" ")[1];
    p = await pair();
    const $ = (id) => p.locator("#" + id);
    // Another note may follow at once, so every one is kept.
    await p.evaluate(() => {
      const node = document.getElementById("toast");
      window.said = [];
      new MutationObserver(() => window.said.push(node.textContent)).observe(node, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    const toast = (text) => p.waitForFunction((t) => window.said.some((s) => s.includes(t)), text);
    await $("input").fill("/new 链接验收");
    await $("send").tap();
    await p.getByRole("heading", { name: "链接验收", exact: true }).waitFor({ timeout: 33000 });
    assert.equal(await local("named-reply"), "fixture-named-reply");
    const reply = p.locator("#entries .line.assistant").last();
    await reply.locator(".file-link").first().waitFor();

    // What is tappable, and what stays text.
    const web = await reply
      .locator("a.web-link")
      .evaluateAll((all) => all.map((a) => [a.textContent, a.href, a.target, a.rel]));
    const safe = ["_blank", "noopener noreferrer"];
    assert.deepEqual(web, [
      ["https://example.com/guide?a=1", "https://example.com/guide?a=1", ...safe],
      ["发布说明 example.com", "https://example.com/release/2", ...safe],
      ["重点 example.org", "https://example.org/x", ...safe],
    ]);
    const file = (label) => reply.locator(".file-link").getByText(label, { exact: true });
    assert.deepEqual(await reply.locator(".file-link").allTextContents(), [
      "周报 v2",
      "docs/附表.csv:2",
      "外面的文件",
      "已删除",
      "网页",
      "附表",
    ]);
    const text = await reply.innerText();
    for (const plain of ["[密钥](docs/api-key.txt)", "[脚本](javascript:alert(1))", "package.json"])
      assert.ok(text.includes(plain), plain);
    assert.deepEqual(outside, [], "nothing is fetched before a tap");
    await reply.locator(".web-link").first().scrollIntoViewIfNeeded();
    await shot(p, "links");

    // A web address opens next to Pocket, which stays where it was.
    const popup = p.context().waitForEvent("page");
    await reply.locator("a.web-link").nth(1).tap();
    const page = await popup;
    await page.waitForLoadState();
    assert.equal(page.url(), "https://example.com/release/2");
    assert.equal(await page.evaluate(() => window.opener), null);
    await page.close();
    assert.ok(p.url().startsWith(origin));

    // A file opens over the whole phone. Back returns to the same line of the reply.
    const feedTop = () => $("feed").evaluate((n) => n.scrollTop);
    await file("周报 v2").scrollIntoViewIfNeeded();
    const top = await feedTop();
    await file("周报 v2").tap();
    await $("refOutput").getByText("第一版正文").waitFor();
    assert.equal(await $("refTitle").textContent(), "周报 v2.md");
    const box = await $("reference").boundingBox();
    assert.ok(box.height > 700, "full height, was " + box.height);
    assert.equal(await $("refAnnotate").isVisible(), false);
    // The file's own text names a file, but a file is not a reply.
    assert.equal(await $("refOutput").locator(".file-link").count(), 0);
    await shot(p, "file");
    assert.equal(await local("named-edit"), "fixture-named-edit");
    await $("refRefresh").tap();
    await $("refOutput").getByText("第二版正文").waitFor();
    assert.equal(await $("refBack").getAttribute("aria-label"), "返回对话");
    await $("refBack").tap();
    await $("reference").waitFor({ state: "hidden" });
    assert.ok(Math.abs((await feedTop()) - top) < 3, "same place");

    await file("docs/附表.csv:2").tap();
    await $("refOutput").getByText("A01").waitFor();
    await $("refClose").tap();
    await file("附表").scrollIntoViewIfNeeded();
    await file("附表").focus();
    await p.keyboard.press("Enter");
    await $("refOutput").getByText("A01").waitFor();
    await $("refClose").tap();

    await file("外面的文件").tap();
    await toast("不在这条会话的文件夹里");
    await file("已删除").tap();
    await toast("找不到这个文件");
    assert.equal(await $("reference").isVisible(), false);

    await file("网页").tap();
    await $("refOutput").getByText("网页文件在这里只显示源码").waitFor();
    assert.ok((await $("refOutput").innerText()).includes("<h1>标题</h1>"));
    assert.notEqual(await p.title(), "ran");
    await $("refClose").tap();

    // From full-screen reading, and from the reply in the preview pane.
    await reply.locator(".message-more").tap();
    await $("messageRead").tap();
    const reading = p.locator("#immersiveScroll");
    await reading.locator(".file-link").first().tap();
    await $("refOutput").getByText("第二版正文").waitFor();
    assert.equal(await p.locator("#immersiveScroll").count(), 0);
    await $("refBack").tap();
    await $("refToggle").evaluate((n) => n.click());
    await $("refOutput").locator(".file-link").first().waitFor();
    await $("refOutput").locator(".file-link").first().tap();
    await $("refOutput").getByText("第二版正文").waitFor();
    await $("refBack").tap();
    await $("refOutput").locator(".file-link").first().waitFor();
    await $("refClose").tap();

    // An observing device sees the links and is told what is missing.
    const q = await pair(true);
    const other = q.locator("#entries .line.assistant .file-link").first();
    await other.waitFor();
    await other.tap();
    await q.locator("#toast").filter({ hasText: "接手控制" }).waitFor();
    assert.equal(await q.locator("#reference").isVisible(), false);
    await q.close();

    // A finished task without files is read in its conversation, from the start of the reply.
    const visible = (id) => $(id).isVisible();
    const openTask = async (nth = 0, says = "", of = 1) => {
      await $("input").fill("/tasks");
      await $("send").tap();
      await p.locator('[data-inbox-mode="all"]').tap();
      const row = p.locator("#pastJobs .receipt-row").nth(nth);
      // A task is recorded a moment after its reply.
      await p
        .locator("#pastJobs .receipt-row")
        .nth(of - 1)
        .waitFor();
      await row.filter({ hasText: says }).waitFor();
      await row.tap();
    };
    const atTop = (text) =>
      p.waitForFunction((text) => {
        const feed = document.getElementById("feed").getBoundingClientRect();
        const row = [...document.querySelectorAll("#entries .line.assistant")].findLast((n) =>
          n.textContent.includes(text),
        );
        const box = row?.getBoundingClientRect();
        // A long reply starts at the top. A short one at the end is simply in sight.
        return box && box.top > feed.top - 2 && (box.top < feed.top + 60 || box.bottom < feed.bottom + 2);
      }, text);
    const stays = async (text) => {
      await atTop(text);
      await p.waitForTimeout(1400);
      await atTop(text);
      assert.equal(await visible("reference"), false);
    };
    await $("feed").evaluate((n) => (n.scrollTop = n.scrollHeight));
    await openTask();
    await atTop("周报写好了");
    assert.equal(await visible("reference"), false);
    await p.locator("#pastJobs .receipt-row").first().waitFor({ state: "hidden" });
    await $("input").fill("/new 另一条");
    await $("send").tap();
    await p.getByRole("heading", { name: "另一条", exact: true }).waitFor({ timeout: 33000 });
    await openTask();
    await p.getByRole("heading", { name: "链接验收", exact: true }).waitFor();
    await stays("周报写好了");
    await shot(p, "finished");

    // Pocket looks up where this session was last read. However late that is, the result asked for stays.
    await p.evaluate(() => {
      const { digest } = SubtleCrypto.prototype;
      SubtleCrypto.prototype.digest = async function (...a) {
        await new Promise((r) => setTimeout(r, 300));
        return digest.apply(this, a);
      };
      window.unslow = () => (SubtleCrypto.prototype.digest = digest);
    });
    const toEnd = async () => {
      await $("feed").evaluate((n) => (n.scrollTop = n.scrollHeight));
      await p.waitForTimeout(900);
    };
    await toEnd();
    await $("input").fill("/new 第三条");
    await $("send").tap();
    await p.getByRole("heading", { name: "第三条", exact: true }).waitFor({ timeout: 33000 });
    await openTask();
    await p.getByRole("heading", { name: "链接验收", exact: true }).waitFor();
    await stays("周报写好了");
    // The same when the phone comes back from another app, before the first refresh.
    await toEnd();
    const away = (hidden) =>
      p.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await away(true);
    await $("input").fill("/tasks");
    await $("send").tap();
    await p.locator('[data-inbox-mode="all"]').tap();
    await p.locator("#pastJobs .receipt-row").first().waitFor();
    await p.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
      document.querySelector("#pastJobs .receipt-row").click();
    });
    await stays("周报写好了");
    await p.evaluate(() => window.unslow());

    // One more round: the earlier result is no longer what the conversation ends with.
    assert.equal(await local("named-short"), "fixture-named-short");
    await p.locator("#entries").getByText("只有这句话").waitFor();
    await openTask(1);
    await $("refOutput").getByText("周报写好了").waitFor();
    // The page of a saved reply opens the files it names, and leads back to it.
    await $("refOutput").locator(".file-link").first().tap();
    await $("refOutput").getByText("第二版正文").waitFor();
    await $("refBack").tap();
    await $("refOutput").getByText("周报写好了").waitFor();
    await $("refClose").tap();
    await openTask(0);
    await atTop("只有这句话");
    assert.equal(await visible("reference"), false);

    // A cleared screen has no reply to show. The result opens instead of an empty conversation.
    await $("input").fill("/cls");
    await $("send").tap();
    await p.waitForFunction(() => !document.querySelector("#entries .line.assistant"));
    await openTask(0);
    await $("refOutput").getByText("只有这句话").waitFor();
    await $("refClose").tap();

    // The conversation went on without a task of its own. The last task still opens its own result.
    assert.equal(await local("named-short"), "fixture-named-short");
    await p.locator("#entries").getByText("只有这句话").waitFor();
    await openTask(0, "", 3);
    await atTop("只有这句话");
    assert.equal(await visible("reference"), false);
    assert.equal(await local("named-later"), "fixture-named-later");
    await p.locator("#entries").getByText("没有别的问题").waitFor();
    await openTask(0);
    await $("refOutput").getByText("只有这句话").waitFor();
    await $("refClose").tap();

    // With a file there is something to open.
    assert.equal(await local("named-output"), "fixture-named-output");
    await p.locator("#entries").getByText("成果已放好").waitFor();
    await openTask(0, "1 份成果");
    await $("refOutput").getByText("成果").first().waitFor();
    assert.equal(await $("refTitle").textContent(), "链接验收");
    await $("refClose").tap();

    assert.deepEqual(errors, []);
    assert.deepEqual(outside, ["https://example.com/release/2"]);
    console.log("PASS " + name + " links and files named in a reply");
  } catch (e) {
    if (p)
      console.error(
        name,
        await p.evaluate(() =>
          ["toast", "refTitle", "refOutput"].map((id) =>
            document.getElementById(id)?.textContent?.slice(0, 90),
          ),
        ),
        errors,
      );
    throw e;
  } finally {
    await browser.close();
    if (proc.exitCode === null) {
      const end = once(proc, "exit");
      proc.stdin.write("stop\n");
      await end;
    }
    events.close();
  }
}
const names = process.argv.slice(2);
for (const engine of [webkit, chromium])
  if (!names.length || names.includes(engine.name())) await run(engine);
