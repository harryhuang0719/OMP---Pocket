// Exercise the portable demo without a relay, a network or any personal profile.
import { webkit, chromium } from "playwright";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
for (const engine of [webkit, chromium]) {
  const name = engine.name(),
    browser = await engine.launch();
  async function verify(width, height, colorScheme) {
    const p = await browser.newPage({
      viewport: { width, height },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      colorScheme,
      offline: true,
    });
    const errors = [];
    const $ = (id) => p.locator("#" + id);
    const tap = (id) => $(id).tap();
    const shot = async (tag) => {
      if (!process.env.POCKET_QA_OUT) return;
      await p.waitForTimeout(220);
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, name + "-" + width + "-" + tag + ".png"),
        scale: "css",
      });
    };
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (/^https?:/.test(r.url())) errors.push("unexpected network");
    });
    p.setDefaultTimeout(5500);
    try {
      await p.addInitScript(() =>
        document.addEventListener("demo-inbox", (e) => (globalThis.library = e.detail)),
      );
      await p.goto(pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal");
      await $("input").fill("/tasks");
      await tap("send");
      await tap("inboxTry");
      await $("jobList").getByText("日期", { exact: false }).first().waitFor();
      await shot("inbox");
      assert.equal(await $("inboxCount").textContent(), "8");
      const active = async () => {
        await $("center").waitFor();
        await $("openJobs").waitFor();
      };
      const visible = async () =>
        assert(await $("centerContent").evaluate((d) => d.clientWidth >= d.scrollWidth), "overflow " + width);
      await visible();
      const entry = (label) => p.locator("#tasksView .inboxLine").filter({ hasText: label }).first();
      const headings = () => p.locator("#tasksView .inboxHead > span").allTextContents();
      assert.deepEqual(await headings(), ["等你回复", "新成果", "Codex"]);
      // One tap clears what only wants to be seen. What OMP waits for stays, and it can be taken back.
      const clear = p.locator("#jobList .inboxClear button");
      assert.equal((await clear.innerText()).trim(), "全部标为已看");
      await shot("clear");
      await clear.tap();
      await p.waitForFunction(() => document.getElementById("inboxCount").textContent === "2");
      assert.deepEqual(await headings(), ["等你回复", "Codex"]);
      assert.equal(await p.locator("#pastJobs .receipt-row").count(), 0);
      assert.match(await p.locator("#jobList .inboxClear").innerText(), /已看 6 项/);
      await visible();
      await shot("cleared");
      assert.equal((await clear.innerText()).trim(), "撤销");
      await clear.tap();
      await p.waitForFunction(() => document.getElementById("inboxCount").textContent === "8");
      assert.deepEqual(await headings(), ["等你回复", "新成果", "Codex"]);
      assert.equal((await clear.innerText()).trim(), "全部标为已看");
      await entry("如何处理").tap();
      await $("questionText").fill("单独保存缺少日期的两条记录。");
      await tap("questionClose");
      await tap("taskQuick");
      await active();
      await entry("续答").waitFor();
      await shot("draft");
      await entry("看表格").tap();
      await p.locator(".sheet-grid").waitFor();
      await shot("sheet");
      await p.waitForFunction(() => document.getElementById("quickCount").textContent === "7");
      await tap("taskQuick");
      await active();
      await entry("续答").tap();
      await $("questionText").waitFor();
      assert.equal(await $("questionText").inputValue(), "单独保存缺少日期的两条记录。");
      await shot("resume");
      await tap("questionSend");
      await $("questionDialog").waitFor({ state: "hidden" });
      await tap("taskQuick");
      await active();
      await entry("可在手机回答").tap();
      await $("questionChoices").getByText("iPhone Duo", { exact: true }).tap();
      await tap("questionSend");
      await $("questionDialog").waitFor({ state: "hidden" });
      await tap("taskQuick");
      await active();
      await entry("看改动").tap();
      await $("refOutput")
        .getByText(/toHaveValue/)
        .first()
        .waitFor();
      await shot("patch");
      await tap("refClose");
      // A finished session that ends with a question is one thing to do. It opens the session.
      await $("input").fill("/inbox");
      await tap("send");
      await active();
      assert.deepEqual(await headings(), ["等你回复", "Codex"]);
      assert.equal(await $("inboxCount").textContent(), "4");
      const asking = entry("发布说明");
      assert.match(await asking.innerText(), /回复$/);
      await shot("asking");
      await tap("projectJobs");
      assert.match(await entry("发布说明").innerText(), /等你回复/);
      assert.equal(await p.locator("#tasksView .inboxReceipt").filter({ hasText: "等你回复" }).count(), 1);
      await visible();
      await shot("asking-projects");
      await tap("openJobs");
      await asking.tap();
      await $("center").waitFor({ state: "hidden" });
      assert.equal(await $("name").textContent(), "发布说明");
      assert.equal(await $("hostState").textContent(), "等你回复");
      const cut = await $("hostState").evaluate((node) => {
        const text = document.createRange();
        text.selectNodeContents(node);
        const right = (box) => Math.ceil(box.getBoundingClientRect().right);
        return right(text) - Math.min(right(node), right(node.parentElement));
      });
      assert(cut <= 1, "the header hides " + cut + " px of what the session waits for at " + width);
      assert.equal(await $("quickCount").textContent(), "4", "looking is no answer");
      await shot("asking-session");
      await $("input").fill("放到最前面。");
      await tap("send");
      await p.waitForFunction(() => document.getElementById("quickCount").textContent === "3");
      // What is left are the sessions of Codex, which are answered on the computer.
      await p.evaluate(() => {
        library.waiting = [];
        // Any setting draws the page anew. Twice leaves it as it was.
        for (let i = 0; i < 2; i++) document.getElementById("foldTools").click();
      });
      await p.waitForFunction(() => document.getElementById("taskQuick").hidden);
      await $("input").fill("/inbox");
      await tap("send");
      await active();
      await p.locator(".inboxDone").waitFor();
      await tap("projectJobs");
      await visible();
      await shot("projects");
      assert.equal(await p.locator(".inboxReceipt").count(), 3);
      await p.locator(".reviewToggle").first().tap();
      await tap("openJobs");
      assert.equal(await p.locator("#pastJobs .receipt-row").count(), 1);
      await tap("allJobs");
      await visible();
      assert.equal(await p.locator("#pastJobs .receipt-row").count(), 3);
      assert.deepEqual(errors, []);
    } catch (e) {
      await shot("failure");
      console.error(
        name,
        width,
        errors,
        await p.evaluate(() => [
          document.querySelector("dialog[open]")?.id,
          document.querySelector("#tasksView")?.innerText?.slice(0, 210),
          document.getElementById("toast")?.textContent,
        ]),
      );
      throw e;
    } finally {
      await p.close();
    }
  }
  try {
    await checkTitlebar(browser);
    for (const [w, h, mode] of [
      [393, 852, "light"],
      [951, 669, "dark"],
      [320, 568, "dark"],
      [834, 1194, "light"],
    ])
      await verify(w, h, mode);
    console.log(
      name,
      "PASS 4 inbox sizes, two pending questions, a finished session that asks, CSV and verified patch workflows, draft return, project grouping and read/unread toggles",
    );
  } finally {
    await browser.close();
  }
}

async function checkTitlebar(browser) {
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
    isMobile: true,
    hasTouch: true,
    offline: true,
  });
  p.setDefaultTimeout(6400);
  const press = (id) => p.locator("#" + id).tap();
  const run = async (text) => {
    await p.locator("#input").fill(text);
    await press("send");
  };
  try {
    await p.goto(pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal");
    await run("/tasks");
    await press("inboxTry");
    await press("centerClose");
    await p.locator("#taskQuick").waitFor();
    const widths = [
      320, 360, 375, 378, 379, 384, 390, 393, 402, 412, 415, 416, 420, 430, 440, 460, 480, 530, 531, 540, 560,
      640, 669, 744, 768, 834, 951, 1194,
    ];
    for (const font of [11, 18]) {
      await run("/font " + font);
      await p.waitForFunction(
        (n) => document.documentElement.style.getPropertyValue("--fs") === n + "px",
        font,
      );
      for (const width of widths) {
        await p.setViewportSize({ width, height: width === 951 ? 669 : 844 });
        await p.waitForTimeout(150);
        const problems = await p.evaluate(() => {
          const el = (id) => document.getElementById(id);
          const box = (id) => el(id).getBoundingClientRect();
          const issues = [];
          const actions = [
            "openDrawer",
            "sessionMeta",
            "taskQuick",
            "recentOpen",
            "findBtn",
            "refToggle",
            "create",
            "dockSkills",
            "openInfo",
          ];
          const badge = el("quickCount"),
            old = badge.textContent;
          // Simulate a triple-digit count on a device with several projects.
          badge.textContent = "99+";
          const before = actions.filter((id) => box(id).width > 0);
          if (!before.includes("taskQuick") || !before.includes("create")) issues.push("missing key action");
          const t = box("sessionMeta"),
            h = box("sessionHeader");
          if (t.width < 42) issues.push("narrow title " + t.width);
          for (const id of ["name", "mode", "hostState"]) {
            const c = box(id);
            if (
              c.width &&
              (c.left < t.left - 1 || c.right > t.right + 1 || c.top < h.top - 1 || c.bottom > h.bottom + 1)
            )
              issues.push("clipped " + id);
          }
          for (const id of before) {
            const r = box(id),
              x = (r.left + r.right) / 2,
              y = (r.top + r.bottom) / 2;
            if (
              r.left < -0.5 ||
              r.right > innerWidth + 0.5 ||
              !el(id).contains(document.elementFromPoint(x, y))
            )
              issues.push("occluded " + id);
            for (const other of before.slice(before.indexOf(id) + 1)) {
              const q = box(other);
              if (
                Math.min(q.right, r.right) > Math.max(q.left, r.left) + 1 &&
                Math.min(q.bottom, r.bottom) > Math.max(q.top, r.top) + 1
              )
                issues.push("overlap " + id + "/" + other);
            }
          }
          badge.textContent = old;
          return issues;
        });
        assert.deepEqual(
          problems,
          [],
          browser.browserType().name() + " header " + width + " @ " + font + "px " + problems.join(", "),
        );
      }
    }
    console.log(
      browser.browserType().name(),
      "PASS",
      widths.length,
      "header widths with a large inbox count at both text size limits",
    );
  } finally {
    await p.close();
  }
}
