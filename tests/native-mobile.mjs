// New Mac windows use the same indexed tmux launcher as history. Everything here
// belongs to a throwaway profile with a single local OMP model and no real login.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const engine of [webkit, chromium]) {
  const label = engine.name();
  const child = spawn("bun", ["tests/preview.ts", "native"], {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    }),
    rl = createInterface({ input: child.stdout }),
    ready = once(rl, "line");
  const b = await engine.launch();
  const errors = [];
  const p = await b.newPage({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    deviceScaleFactor: 2,
  });
  const $ = (id) => p.locator("#" + id);
  const tap = (id) => $(id).tap();
  const type = async (line) => {
    await $("input").fill(line);
    await tap("send");
  };
  const idle = () =>
    p.waitForFunction(
      () => document.getElementById("busyActions").hidden && document.getElementById("pending").hidden,
    );
  const local = async (cmd) => {
    const response = once(rl, "line");
    child.stdin.write(cmd + "\n");
    return (await response)[0];
  };
  const counts = async () => JSON.parse(await local("counts"));
  const capture = async (suffix) => {
    if (process.env.POCKET_QA_OUT) {
      await p.waitForTimeout(240);
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, label + "-native-" + suffix + ".png"),
        scale: "css",
      });
    }
  };
  p.setDefaultTimeout(15500);
  try {
    const url = (await ready)[0].split(" ")[1];
    assert.match(url, /^http:\/\/127\.0\.0\.1:/);
    p.on("request", (q) => {
      if (!q.url().startsWith(url)) errors.push("unexpected request");
    });
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await asks(p);
    await $("binding").waitFor({ state: "visible" });
    const code = (await $("binding").innerText()).replaceAll(" ", "");
    assert(/^[A-F0-9]{8}$/.test(code));
    assert.equal(await local("bind " + code), "linked");
    await enters(p);
    await $("shell").waitFor({ state: "visible" });
    assert(await $("startIsolated").isVisible());
    assert((await $("newHint").innerText()).includes("MCP"));
    await capture("home");
    await tap("create");
    await p.waitForFunction(
      (host) => document.querySelector("#mode").innerText === host,
      hostLabel.toUpperCase(),
    );
    assert.deepEqual(await counts(), { turns: 0, workspaces: 0, native: 1 });
    const first = await $("shortId").textContent();
    await type("/skills sample-check");
    await $("clientOut").getByText("技能 1", { exact: false }).waitFor();
    assert(!(await $("clientOut").innerText()).includes("Synthetic mobile"));
    assert.deepEqual(await counts(), { turns: 0, workspaces: 0, native: 1 });
    await capture("skills");
    const firstChoice = p.locator(".directory-item").first();
    await firstChoice.tap();
    assert.equal(await $("input").inputValue(), "/skill sample-check ");
    assert.equal((await counts()).turns, 0);
    await $("input").fill("/skill ");
    await $("choices").getByText("sample-check", { exact: true }).waitFor({ state: "attached" });
    await $("input").fill("／skill:sample");
    await p.waitForFunction(() => document.querySelector("#choices b")?.textContent === "sample-check");
    await tap("tabKey");
    assert.equal(await $("input").inputValue(), "/skill sample-check ");
    await $("input").fill("保留这句话");
    await tap("openInfo");
    await tap("skillsInfo");
    await firstChoice.waitFor();
    assert.equal(await p.locator(".directory-tab").first().textContent(), "技能 48");
    await p.locator(".directory-foot .browse-icon").last().tap();
    assert.equal(await p.locator(".directory-range").innerText(), "7–12 / 48");
    await p.locator(".directory-head [aria-label='搜索技能和工具']").tap();
    await p.locator(".skill-filter").fill("找不到的工具");
    assert.equal(await p.locator(".directory-item").count(), 0);
    await p.locator(".skill-filter").fill("Pull request");
    await p.locator(".directory-item").filter({ hasText: "code-review" }).first().tap();
    assert.equal(await $("input").inputValue(), "/skill code-review 保留这句话");
    assert.equal((await counts()).turns, 0);
    console.log(
      label,
      "PASS 48 synthetic skills, paging, filtered lookup, no inference on selection and draft preserved",
    );
    await type("/skill:sample-check 运行一次测试");
    await $("entries").getByText("skill://sample-check", { exact: false }).first().waitFor();
    await idle();
    await $("entries").locator(".assistant").first().waitFor();
    await $("input").fill("/lookup");
    await p.waitForTimeout(120);
    assert.doesNotMatch(await $("choices").innerText(), /\/lookup\b|private.?(search)/i);
    await type("/lookup 私人命令不可用");
    await $("clientOut").getByText("未知命令", { exact: false }).first().waitFor();
    assert.equal((await counts()).turns, 1);
    await type("/skill project-notes 试着查找");
    await $("entries").getByText("skill://project-notes", { exact: false }).first().waitFor();
    await $("entries").locator(".assistant").nth(1).waitFor();
    await idle();
    await type("/skill code-review 检查运行环境");
    await $("entries").getByText("skill://code-review", { exact: false }).first().waitFor();
    await $("entries").locator(".assistant").nth(2).waitFor();
    await idle();
    assert.deepEqual(await counts(), { turns: 3, workspaces: 0, native: 1 });
    assert(!(await $("entries").locator(".phone").allTextContents()).join(" ").includes("请先用 read"));
    const beforeUsage = await $("entries").textContent();
    await type("/usage");
    await $("usageSession").getByText("模型步骤", { exact: true }).waitFor();
    const metrics = await $("usageSession")
      .locator("dl > div")
      .evaluateAll((rows) =>
        Object.fromEntries(
          rows.map((r) => [r.querySelector("dt").innerText, r.querySelector("dd").innerText]),
        ),
      );
    assert.equal(metrics["模型步骤"], "3");
    assert.equal(metrics["用户提示"], "3");
    assert.equal(metrics["工具调用"], "0");
    await capture("usage");
    await tap("usageClose");
    assert.equal(await $("entries").textContent(), beforeUsage);
    assert.deepEqual(await counts(), { turns: 3, workspaces: 0, native: 1 });
    console.log(label, "PASS actual native OMP steps and prompts, no synthetic or extra turns");
    assert.equal(await local("table"), "ready-table");
    await $("entries").locator("table").first().waitFor();
    assert.deepEqual(await $("entries").locator("table th").allTextContents(), ["检查项", "结果"]);
    assert.equal(await $("entries").locator("table tbody tr").count(), 3);
    await p.setViewportSize({ width: 951, height: 669 });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.evaluate(() => {
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
      for (const [k, v] of Object.entries({ T: 0, L: 0, B: 34, R: 84 }))
        document.documentElement.style.setProperty("--in" + k, v + "px");
      window.dispatchEvent(new Event("resize"));
    });
    if (!(await $("drawer").isVisible())) await tap("openDrawer");
    await type("/skills");
    await firstChoice.waitFor();
    await capture("wide-list");
    await p.setViewportSize({ width: 393, height: 852 });
    await p.evaluate(() => {
      for (const n of ["L", "B", "R", "T"]) document.documentElement.style.removeProperty("--in" + n);
      dispatchEvent(new Event("resize"));
    });
    await p.waitForTimeout(300);
    await tap("escapeKey");
    assert.equal(await local("reading"), "ready-reading");
    const wide = $("entries").locator(".output-grid.wide");
    await wide.waitFor();
    assert.equal(await wide.locator("th").count(), 6);
    assert.equal(await wide.locator("tr").nth(1).locator("td").nth(1).innerText(), "x|y");
    assert.equal(await wide.locator("tr").nth(2).locator("td").nth(1).innerText(), "x|y");
    assert.equal(await wide.locator("img,script").count(), 0);
    assert.equal(await wide.locator(".align-right").count(), 3);
    const article = $("entries").locator(".assistant").last();
    assert.equal(await article.locator("ol li").count(), 2);
    assert.equal(await article.locator("blockquote").innerText(), "仅用于测试");
    assert((await article.locator("pre").innerText()).includes("| 代码 | 保留 |"));
    // The side with more columns fades out. At the end of the table nothing does.
    const pane = await wide.evaluate(async (n) => {
      const scroll = n.parentElement,
        feed = document.getElementById("feed"),
        frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        faded = () => [
          scroll.classList.contains("more-right"),
          getComputedStyle(scroll).maskImage !== "none",
        ];
      const start = faded();
      scroll.scrollLeft = 90;
      await frame();
      const moved = scroll.scrollLeft > 0;
      scroll.scrollLeft = scroll.scrollWidth;
      await frame();
      return { start, moved, end: faded(), overflows: feed.scrollWidth > feed.clientWidth + 1 };
    });
    assert.deepEqual(pane, { start: [true, true], moved: true, end: [false, false], overflows: false });
    assert.equal((await counts()).turns, 3);
    console.log(
      label,
      "PASS wide table only scrolls horizontally, escaped separators, literal markup, lists, code and quotes",
    );
    console.log(
      label,
      "PASS plus launches exactly one Mac host, /skills discovery, /skill:, default private alias denied, /skill code-review via normal OMP prompts",
    );
    await tap("openInfo");
    await tap("isolatedInfo");
    await p.waitForFunction(() => document.querySelector("#mode").innerText === "隔离 · YOLO");
    assert.deepEqual(await counts(), { turns: 3, workspaces: 1, native: 1 });
    await type("/skill code-review 核对环境");
    assert((await $("clientOut").innerText()).includes("隔离"));
    assert.equal(await $("input").inputValue(), "/skill code-review 核对环境");
    assert.equal((await counts()).turns, 3);
    await type("/new 原生工作");
    await p.getByRole("heading", { name: "原生工作" }).waitFor();
    await p.waitForFunction(
      (host) => document.querySelector("#mode").innerText === host,
      hostLabel.toUpperCase(),
    );
    assert.notEqual(await $("shortId").textContent(), first);
    assert.deepEqual(await counts(), { turns: 3, workspaces: 1, native: 2 });
    await type("/isolated 单独目录");
    await p.getByRole("heading", { name: "单独目录" }).waitFor();
    assert.deepEqual(await counts(), { turns: 3, workspaces: 2, native: 2 });
    assert.deepEqual(errors, []);
    console.log(
      label,
      "PASS original independent /isolated and details entry, no silent escalation, native /new names, no unrequested inference",
    );
  } catch (e) {
    await capture("error");
    console.log(label, "page errors", errors.slice(0, 4));
    throw e;
  } finally {
    await b.close();
    if (child.exitCode === null) {
      child.stdin.write("stop\n");
      await once(child, "exit");
    }
    rl.close();
  }
}
