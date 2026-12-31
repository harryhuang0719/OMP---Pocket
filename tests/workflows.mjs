// Two disposable signed devices, a private native OMP profile and synthetic outputs.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const engine of [webkit, chromium]) {
  const name = engine.name(),
    child = spawn("bun", ["--no-env-file", "tests/preview.ts", "native", "health"], {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    });
  const rl = createInterface({ input: child.stdout }),
    line = once(rl, "line"),
    errors = [];
  const b = await engine.launch();
  let p,
    origin,
    step = "setup";
  const local = async (s) => {
    const next = once(rl, "line");
    child.stdin.write(s + "\n");
    return (await next)[0];
  };
  const counts = async () => JSON.parse(await local("counts"));
  async function pair(second = false) {
    const p = await b.newPage({
      viewport: second ? { width: 834, height: 1194 } : { width: 951, height: 669 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      colorScheme: second ? "light" : "dark",
    });
    p.setDefaultTimeout(17000);
    p.on("pageerror", (e) => errors.push(e.message.slice(0, 150)));
    p.on("request", (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith("blob:")) errors.push("external request");
    });
    await p.goto(origin);
    await asks(p);
    await p.locator("#binding").waitFor({ state: "visible" });
    const code = (await p.locator("#binding").innerText()).replaceAll(" ", "");
    assert.match(code, /^[A-F0-9]{8}$/);
    assert.equal(await local((second ? "add " : "bind ") + code), second ? "added" : "linked");
    await enters(p);
    await p.locator("#shell").waitFor();
    return p;
  }
  const $ = (s) => p.locator("#" + s),
    tap = (s) => $(s).tap(),
    type = async (s) => {
      await $("input").fill(s);
      await tap("send");
    };
  const shot = async (tag, view = p) => {
    if (process.env.POCKET_QA_OUT) {
      await view.waitForTimeout(270);
      await view.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, name + "-workflow-" + tag + ".png"),
        scale: "css",
      });
    }
  };
  const passed = (text) => console.log(name, "PASS", text);
  try {
    origin = (await line)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    p = await pair();
    await tap("create");
    await p.waitForFunction(
      (host) => document.querySelector("#mode").innerText === host,
      hostLabel.toUpperCase(),
    );
    const processes = async () => JSON.parse(await local("processes"));
    assert.deepEqual(await processes(), { panes: 1, alive: 1, seen: 1 });
    assert.equal(await local("selection"), "current");
    step = "favorites";
    await type("/skills sample-check");
    await p.getByRole("button", { name: "收藏 sample-check", exact: true }).tap();
    await p.getByRole("button", { name: "取消收藏 sample-check", exact: true }).waitFor();
    await p.locator(".shortcut-open").tap();
    await $("shortSkill").selectOption("sample-check");
    await $("shortName").fill("new");
    await tap("shortSave");
    assert((await $("shortNotice").innerText()).includes("内置命令"));
    await $("shortName").fill("brief");
    await $("shortInstruction").fill("请汇报当前进度");
    await tap("shortSave");
    await p.getByRole("button", { name: "填入 /brief" }).waitFor();
    await shot("shortcuts");
    await p.getByRole("button", { name: "填入 /brief" }).tap();
    assert.equal((await counts()).turns, 0);
    await type("/brief 使用示例数据");
    await $("entries").getByText("已核对 8 份", { exact: false }).waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    await p.waitForFunction(() => document.querySelector("#name").textContent.includes("汇报"));
    passed("favorite and alias, reserved command rejection, a single execution, automatic display title");
    step = "quick skills";
    await tap("dockSkills");
    const quick = p.locator("#quickList");
    await quick.getByRole("button", { name: "收藏 private-search", exact: true }).tap();
    await quick.getByRole("button", { name: "取消收藏 private-search", exact: true }).waitFor();
    await tap("quickSort");
    await quick.getByRole("button", { name: "上移 sample-check", exact: true }).tap();
    await p.waitForFunction(
      () => document.querySelector("#quickList .quick-row")?.dataset.name === "sample-check",
    );
    await tap("quickSort");
    await shot("common");
    await tap("quickClose");
    assert.equal((await counts()).turns, 1);
    step = "receipt";
    await type("/tasks");
    await p.locator(".receipt-row").first().waitFor();
    await tap("centerClose");
    await $("input").fill("草稿保留");
    assert.equal(await local("flush"), "fixture-flush");
    await $("outputHint").waitFor();
    await p.waitForTimeout(1100);
    await tap("outputHint");
    // A missing row can also mean the signed directory is still loading.
    // Wait for a known allowed file before testing exclusions or navigation.
    await p.locator(".preview-entry").filter({ hasText: "Review.pdf" }).first().waitFor();
    assert.equal(await p.locator(".preview-entry").filter({ hasText: "never.html" }).count(), 0);
    await shot("list");
    const read = async (file) => {
      step = file;
      if (await $("refBack").isVisible()) await tap("refBack");
      await p.locator(".preview-entry").filter({ hasText: file }).first().tap();
      await $("refSave").waitFor();
    };
    await read("Review.pdf");
    await p.locator(".pdf-page").waitFor();
    await shot("pdf");
    await p.locator("#refPages button[aria-label=下一页]").tap();
    await p.locator('canvas[aria-label^="第 2"]').waitFor();
    await p.locator(".zoom-page").tap();
    await p.waitForFunction(
      () =>
        document.querySelector("canvas")?.width > 0 &&
        document.querySelector("#refScroll").scrollWidth > document.querySelector("#refScroll").clientWidth,
    );
    for (const n of [1, 0, 1, 0]) {
      await p.locator("#refPages select").selectOption(String(n));
      await p.locator('canvas[aria-label^="第 ' + (n + 1) + '"]').waitFor();
      assert.equal(await p.locator("#refOutput canvas").count(), 1);
    }
    await read("Book.xlsx");
    await p.locator(".sheet-grid").waitFor();
    assert((await $("refOutput").innerText()).includes("42"));
    await p.locator("#refPages select").selectOption("1");
    assert((await $("refOutput").innerText()).includes("93"));
    await read("Report.pptx");
    await $("refOutput").getByText("First page", { exact: false }).waitFor();
    await p.locator("#refPages button[aria-label=下一页]").tap();
    assert((await $("refOutput").innerText()).includes("Second page"));
    assert.deepEqual(await $("refOutput").locator("td").allTextContents(), ["2026", "123"]);
    await read("Read.docx");
    await $("refOutput").getByText("Read only text", { exact: false }).waitFor();
    await read("Broken.docx");
    await $("refOutput").getByText("不支持内嵌预览", { exact: false }).waitFor();
    await read("Note.md");
    await $("refOutput").getByText("example.invalid", { exact: false }).waitFor();
    assert.equal(await $("refOutput").locator("img,script").count(), 0);
    await read("代码.ts");
    await $("refOutput").locator("pre").waitFor();
    await read("Table.csv");
    await $("refOutput").getByText("文字, 带逗号").waitFor();
    await p.setViewportSize({ width: 393, height: 852 });
    await p.waitForTimeout(400);
    assert((await $("shell").getAttribute("class")).includes("peek"));
    assert.equal(await $("input").inputValue(), "草稿保留");
    await shot("phone");
    await tap("refFull");
    assert(await $("workspace").evaluate((n) => n.inert));
    await tap("refFull");
    await p.setViewportSize({ width: 951, height: 669 });
    await p.waitForTimeout(330);
    await read("Image.png");
    await p.locator(".reader-picture").evaluate((img) => img.decode());
    passed(
      "signed PDF page render and zoom, text/CSV, sheet selection, slides, doc, safe fallback and rotation",
    );
    step = "preview with skills";
    const blobUrl = await $("refSave").getAttribute("href");
    assert.match(blobUrl, /^blob:/);
    await tap("dockSkills");
    await $("quickFilter").fill("私人检索");
    await quick.getByRole("button", { name: "填入技能 private-search", exact: true }).tap();
    assert.equal(await $("input").inputValue(), "/skill private-search 草稿保留");
    assert.equal(await $("refSave").getAttribute("href"), blobUrl);
    assert.equal((await counts()).turns, 1);
    await $("input").fill("草稿保留");
    await $("input").blur();
    await tap("dockSkills");
    await quick.locator(".quick-row").first().waitFor();
    passed("skill order and preserved draft, attachment URL and task count");
    step = "control";
    const second = await pair(true);
    // The open file and the skills stay on the first device while the second one works.
    const temp = p;
    p = second;
    await tap("dockSkills");
    await $("quickList").locator(".quick-row").first().waitFor();
    assert.deepEqual(
      await p
        .locator('#quickList [aria-label="已收藏"] .quick-row')
        .evaluateAll((nodes) => nodes.map((x) => x.dataset.name)),
      ["sample-check", "private-search"],
    );
    await tap("quickClose");
    await type("/skills");
    await p.getByRole("button", { name: "取消收藏 sample-check", exact: true }).waitFor();
    await p.locator(".shortcut-open").tap();
    await p.getByRole("button", { name: "填入 /brief" }).waitFor();
    await tap("shortClose");
    await type("/health");
    await $("statusLines").getByText("原生 OMP").waitFor();
    await $("statusLines").getByText("private-search", { exact: true }).waitFor();
    assert.doesNotMatch(await $("statusLines").innerText(), /语义命中/);
    await tap("probeSearch");
    await $("statusLines").getByText("语义命中", { exact: true }).waitFor();
    assert.doesNotMatch(await $("statusLines").innerText(), /fixture-only-data/);
    passed("MCP registry to /health, explicit semantic probe displays only status");
    await shot("health");
    if (process.platform === "darwin") {
      await tap("keepAwake");
      await p.waitForFunction(
        () => document.querySelector("#keepAwake").getAttribute("aria-checked") === "false",
      );
    } else {
      // No keep-awake off the Mac: shown off without a warning, a tap is refused, nothing changes.
      const wake = $("statusLines").locator(".health-line").filter({ hasText: "防止空闲睡眠" }).locator("b");
      assert.equal(await wake.innerText(), "关闭");
      assert.equal(await wake.evaluate((n) => n.classList.contains("warning")), false);
      assert.equal(await $("keepAwake").getAttribute("aria-checked"), "false");
      await tap("keepAwake");
      await p.waitForFunction(() => {
        const t = document.querySelector("#toast");
        return !!t && !t.hidden && t.textContent === "此操作不可用。";
      });
      assert.equal(await $("keepAwake").getAttribute("aria-checked"), "false");
    }
    await tap("viewResources");
    await $("resourceBody").locator(".process-line").first().waitFor();
    await tap("centerClose");
    p = temp;
    assert.equal(await $("refSave").getAttribute("href"), blobUrl);
    if (await $("quickSkills").isVisible()) await tap("quickClose");
    if (await $("reference").isVisible()) await tap("refClose");
    assert.equal(await $("input").inputValue(), "草稿保留");
    await $("input").fill("");
    passed(
      "first device keeps its preview and draft, second sees favorite, alias and " +
        (process.platform === "darwin"
          ? "changes wake preference"
          : "is refused the unavailable wake switch"),
    );
    step = "records";
    await type("/recent");
    await p.locator(".recordMore").first().tap();
    await $("recordAlias").fill("交付复验");
    await $("recordForm").locator("button").tap();
    await $("recents").getByText("交付复验", { exact: true }).first().waitFor();
    await p.locator(".recordMore").first().tap();
    await tap("recordPin");
    await $("recents").getByText("置顶", { exact: true }).waitFor();
    await tap("recentClose");
    await type("/search 已核对");
    await $("recents").getByText("已核对", { exact: false }).first().waitFor();
    await shot("search");
    await tap("recentClose");
    await type("/tasks");
    await p.locator(".receipt-row").nth(1).waitFor();
    const receipt = await p.locator(".receipt-row").first().getAttribute("data-ticket");
    await shot("history");
    await tap("centerClose");
    await tap("openInfo");
    assert.equal(await $("exitLabel").innerText(), "关闭会话和后台");
    await tap("exitRoom");
    assert(await $("detachOnly").isVisible());
    await tap("confirmLeave");
    await p.waitForFunction(() => document.querySelector("#name").textContent === "OMP Pocket");
    await p.waitForFunction(() => !!document.querySelector("#desktopRows [data-state=saved]"));
    assert.deepEqual(await processes(), { panes: 0, alive: 0, seen: 1 });
    assert.equal(await local("selection"), "none");
    await type("/tasks");
    await p.locator(".receipt-row").first().waitFor();
    await p.locator(".receipt-row").first().tap();
    await p.locator(".preview-entry").filter({ hasText: "Review.pdf" }).waitFor();
    await shot("closed");
    assert.equal((await counts()).native, 0);
    await p.locator(".preview-entry").filter({ hasText: "Review.pdf" }).first().tap();
    await p.locator("canvas.pdf-page").waitFor();
    assert.equal((await counts()).native, 0);
    await tap("refClose");
    await type("/tasks");
    await tap("allJobs");
    await p.locator(".receipt-row").nth(1).tap();
    await $("refOutput").getByText("已核对 8 份", { exact: false }).waitFor();
    await tap("refClose");
    step = "closed search";
    await type("/search 已核对");
    await $("recents").getByText("已核对", { exact: false }).waitFor();
    await tap("recentClose");
    await type("/recent");
    await p.locator(".recordMore").first().tap();
    await tap("recordArchive");
    await p.locator("[data-list=archived]").tap();
    await $("recents").getByText("交付复验", { exact: true }).waitFor();
    await p.locator(".recordMore").first().tap();
    await tap("recordArchive");
    await p.locator("[data-list=project]").tap();
    await $("recents").getByText("交付复验", { exact: true }).waitFor();
    await tap("recentClose");
    step = "link";
    await p.goto(origin + "#task=" + receipt);
    await p.reload();
    await $("shell").waitFor();
    await p.locator(".preview-entry").filter({ hasText: "Review.pdf" }).waitFor();
    assert.equal((await counts()).native, 0);
    assert.equal((await counts()).turns, 1);
    passed(
      "historical download and answer, project view, archive/restore, signed notification after reload without spawning an agent",
    );
    passed("active body search, pinned display title, history after closing without auto-relaunch");
    step = "actual close";
    await tap("refClose");
    await type("/new 临时核对窗口");
    await p.getByRole("heading", { name: "临时核对窗口", exact: true }).waitFor();
    assert.deepEqual(await processes(), { panes: 1, alive: 1, seen: 2 });
    await $("input").fill("未发草稿");
    await tap("openInfo");
    await tap("exitRoom");
    assert(await $("confirmLeave").isDisabled());
    assert((await $("leaveText").innerText()).includes("草稿"));
    await tap("cancelLeave");
    assert.deepEqual(await processes(), { panes: 1, alive: 1, seen: 2 });
    await type("/close");
    await $("detachOnly").waitFor();
    await tap("detachOnly");
    await p.waitForFunction(() => document.getElementById("name").textContent === "OMP Pocket");
    assert.equal((await counts()).native, 0);
    assert.deepEqual(await processes(), { panes: 1, alive: 1, seen: 2 });
    await type("/mac");
    await tap("managedOnly");
    assert.equal(await $("managedCount").textContent(), "1");
    assert.equal(await p.locator("#desktopRows button.room").count(), 1);
    assert.equal(await p.locator("#desktopRows [data-state=saved]").count(), 0);
    const usage = p.locator("#desktopRows .resource-use");
    await usage.waitFor();
    assert.match(await usage.textContent(), /空闲 .+ · [1-9]\d* MB/);
    await tap("refreshMac");
    await usage.waitFor();
    await p.locator("#desktopRows button.room").first().tap();
    await p.getByRole("heading", { name: "临时核对窗口", exact: true }).waitFor();
    assert.deepEqual(await processes(), { panes: 1, alive: 1, seen: 2 });
    await type("/preview");
    await $("fileTabs").waitFor();
    await type("/close");
    await $("detachOnly").waitFor();
    await tap("confirmLeave");
    await p.waitForFunction(() => document.getElementById("name").textContent === "OMP Pocket");
    await $("managedOnly").waitFor({ state: "hidden" });
    assert.deepEqual(await processes(), { panes: 0, alive: 0, seen: 2 });
    assert.equal(await local("selection"), "none");
    assert.equal((await counts()).turns, 1);
    passed(
      "real PID + tmux exit, draft protection, detach without exit, filter, reattach and /close with preview",
    );
    step = "search in pages";
    assert.equal(await local("search-pages"), "fixture-search-pages");
    await type("/search 已核对");
    await $("recents").getByText("已核对", { exact: false }).first().waitFor();
    // Read to the end without a tap: nothing is left to continue.
    await p.waitForFunction(() => !document.querySelector("#recents .moreRecords"));
    await shot("search-pages");
    await tap("recentClose");
    // The host gave a part with every request, and the page asked for all of them.
    assert(Number(await local("search-asked")) >= 6);
    await type("/search 没有这个词");
    await $("recents").getByText("没有找到", { exact: false }).waitFor();
    assert.match(await $("recents").innerText(), /已查全部 \d+ 个会话/);
    assert(Number(await local("search-asked")) >= 6);
    await tap("recentClose");
    // A host of an older version gives a part with every request too, and does not say how far it is.
    assert.equal(await local("search-older"), "fixture-search-older");
    await type("/search 已核对");
    await $("recents").getByText("已核对", { exact: false }).first().waitFor();
    await p.waitForFunction(() => !document.querySelector("#recents .moreRecords"));
    await tap("recentClose");
    assert(Number(await local("search-asked")) >= 6);
    await type("/search 没有这个词");
    await $("recents").getByText("没有找到。", { exact: true }).waitFor();
    assert(Number(await local("search-asked")) >= 6);
    await tap("recentClose");
    passed("a search goes on by itself until every session is read, and says how many it read");
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log(name, step, "error", errors);
    if (p) {
      await shot("error");
      console.log(
        "state",
        await p.evaluate(() => [
          document.querySelector("#refOutput")?.textContent?.slice(0, 136),
          document.querySelector("#toast")?.textContent,
          document.querySelector("#centerResult")?.textContent,
        ]),
      );
    }
    throw e;
  } finally {
    await b.close();
    if (child.exitCode === null) {
      const end = once(child, "exit");
      child.stdin.write("stop\n");
      await end;
    }
    rl.close();
  }
}
