import { webkit, chromium } from "playwright";
import { resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dest = resolve(base, "docs/glass");
mkdirSync(dest, { recursive: true });
for (const [name, runtime] of Object.entries({ webkit, chromium })) {
  const browser = await runtime.launch(),
    errors = [];
  try {
    const p = await browser.newPage({
      hasTouch: true,
      isMobile: true,
      locale: "zh-CN",
      viewport: { width: 951, height: 669 },
      screen: { width: 466, height: 678 },
      deviceScaleFactor: 2,
      colorScheme: "light",
    });
    p.setDefaultTimeout(4500);
    p.on("pageerror", (e) => errors.push(e.message));
    const imageRequests = [];
    await p.addInitScript(() => {
      const create = URL.createObjectURL.bind(URL),
        revoke = URL.revokeObjectURL.bind(URL);
      window.previewFiles = [];
      URL.createObjectURL = (file) => {
        const url = create(file);
        if (file instanceof File && file.type === "image/png" && file.name === "图标.png")
          window.previewFiles.push({ url, revoked: false });
        return url;
      };
      URL.revokeObjectURL = (url) => {
        const image = window.previewFiles.find((v) => v.url === url);
        if (image) image.revoked = true;
        revoke(url);
      };
    });
    p.on("request", (r) => {
      if (r.resourceType() === "image" && r.url().startsWith("blob:")) imageRequests.push(r.url());
      else if (!/^(file:|data:)/.test(r.url())) errors.push("unexpected network");
    });
    const $ = (s) => p.locator(s),
      tap = async (s) => $(s).tap(),
      wait = (ms) => p.waitForTimeout(ms);
    const pick = async (files) => {
      const chooser = p.waitForEvent("filechooser");
      await tap("#pickAttachment");
      await (await chooser).setFiles(files);
    };
    async function shot(id) {
      if (name === "webkit" && process.env.POCKET_SHOTS) {
        await wait(240);
        await p.screenshot({ path: resolve(dest, id + ".png"), scale: "css", animations: "disabled" });
      }
    }
    const verify = async (label) => {
      const out = await p.evaluate(() => {
        const b = (id) => document.getElementById(id);
        const parent = document.querySelector("dialog[open]");
        const list = parent
          ? parent.querySelectorAll("button:not([disabled])")
          : document.querySelectorAll(
              "#sessionHeader button,#composer button,#keys button,#toolsNav button,.quickExit,.file-chip",
            );
        const issues = [];
        for (const n of list) {
          const r = n.getBoundingClientRect();
          if (!r.width || !r.height || n.closest("[hidden]")) continue;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (r.width < 43.5 || r.height < 43.5 || !n.contains(hit))
            issues.push([n.id || n.className, r.x, r.y, r.width, r.height]);
        }
        return {
          issues,
          scroll: window.scrollY,
          top: b("shell").getBoundingClientRect().top,
          width: document.documentElement.scrollWidth,
          inner: innerWidth,
        };
      });
      assert.deepEqual(out.issues, [], name + " " + label + " " + JSON.stringify(out.issues));
      assert.equal(out.scroll, 0);
      assert.equal(out.top, 0);
      assert.equal(out.width, out.inner);
    };
    await p.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
    );
    await p.goto(pathToFileURL(resolve(base, "OMP-Pocket.html")).href + "#terminal");
    await p.evaluate(() => {
      const d = document.documentElement;
      for (const [k, v] of Object.entries({ T: 0, R: 84, B: 34, L: 0 }))
        d.style.setProperty("--in" + k, v + "px");
      window.dispatchEvent(new Event("resize"));
    });
    await wait(400);
    await tap("#openDrawer");
    await wait(150);
    await verify("light");
    const sample = { name: "计划.txt", mimeType: "text/plain", buffer: Buffer.from("sample only") };
    await pick([
      sample,
      {
        name: "图标.png",
        mimeType: "image/png",
        buffer: readFileSync(resolve(base, "web/omp/favicon-192x192.png")),
      },
    ]);
    await wait(120);
    assert.equal(await $(".file-chip").count(), 2);
    await $("#input").fill("这份材料只给当前会话");
    await $(".file-chip img").waitFor();
    await verify("files");
    await shot("attachments");
    await $(".room-wrap:has(.room b:text-is('数据导入复核')) .quickExit").first().tap();
    assert(await $("#confirmLeave").isDisabled());
    await tap("#cancelLeave");
    await tap("#recentOpen");
    await tap(".record:has-text('夜间测试记录')");
    assert(await $("#pickAttachment").isHidden());
    assert(await $("#fileDraft").isHidden());
    assert.equal(await $("#input").inputValue(), "");
    await tap("#recentOpen");
    await tap(".record:has-text('数据导入复核')");
    assert.equal(await $(".file-chip").count(), 2);
    assert.equal(await $("#input").inputValue(), "这份材料只给当前会话");
    await $(".file-chip").first().tap();
    await $(".file-chip").first().tap();
    await $("#input").fill("");
    await pick([sample, sample, sample, sample, sample]);
    assert(await $("#fileDraft").isHidden());
    await pick([{ ...sample, name: ".env" }]);
    assert(await $("#fileDraft").isHidden());
    await tap("#dockMac");
    assert.equal(await $("#macCount").innerText(), "2", "exclude stored records from live count");
    await tap("#desktopRows .room[data-state=saved]");
    await $("#continueHistory").waitFor({ state: "visible" });
    assert((await $("#historyLines").textContent()).includes("上次阅读"));
    assert.equal(await $("#rooms .room").count(), 3);
    await verify("preview");
    if (process.env.POCKET_SHOTS) await $("#toast").waitFor({ state: "hidden" });
    await shot("history-preview");
    await tap("#continueHistory");
    await wait(300);
    assert.equal(await $("#name").innerText(), "列表滚动优化");
    await tap("#recentOpen");
    assert.equal(await $("#recents .quickExit.park").count(), 1);
    await shot("manage-background");
    await tap("#recents .quickExit.park");
    assert((await $("#leaveTitle").innerText()).includes("关闭后台"));
    await tap("#cancelLeave");
    await tap("#recentOpen");
    await tap(".record:has-text('移动端适配')");
    await tap("#recentOpen");
    await tap("#recents .quickExit.park");
    await tap("#confirmLeave");
    await wait(350);
    assert.equal(await $("#name").innerText(), "移动端适配");
    await tap("#pocketTab");
    await p.setViewportSize({ width: 951, height: 587 });
    await p.evaluate(() => {
      document.getElementById("largeProbe").style.height = "669px";
      window.dispatchEvent(new Event("resize"));
    });
    await wait(800);
    await verify("short");
    await tap("#rooms .room[aria-current=true] + .quickExit");
    await tap("#confirmLeave");
    await wait(850);
    assert.equal(await $("#name").innerText(), "OMP Pocket");
    await verify("short home");
    assert(await $("#fitQuick").isVisible());
    assert(await $("#statusBar").isHidden());
    await tap("#fitQuick");
    assert(await $("#fitPreview").isVisible());
    await tap("#cancelFit");
    await verify("reverted");
    await tap("#rooms .room:has-text('数据导入复核')");
    await wait(720);
    await verify("select again");
    await p.setViewportSize({ width: 951, height: 669 });
    await wait(360);
    assert(await $("#fitQuick").isHidden());
    await verify("full");
    await p.emulateMedia({ colorScheme: "dark" });
    await wait(250);
    await verify("dark");
    await tap("#openDrawer");
    await pick([sample]);
    await tap("#send");
    await wait(450);
    assert(await $("#fileDraft").isHidden());
    assert((await $("#entries").innerText()).includes("计划.txt"));
    const local = await p.evaluate(() => window.previewFiles);
    assert(
      local.length >= 2 && local.every((v) => v.revoked),
      "no thumbnail survives removal or change of room",
    );
    for (const url of imageRequests)
      assert(
        local.some((v) => v.url === url),
        "only local previews use object URLs",
      );
    await p.setViewportSize({ width: 393, height: 852 });
    await p.reload();
    await $("#input").fill("/project");
    await tap("#send");
    await $("#projectList").getByText("移动端示例", { exact: true }).tap();
    assert.match(await $("#projectHint").textContent(), /示例项目/);
    await tap("#projectLaunch");
    await $("#questionDialog[open]").waitFor();
    // The sheet says why OMP asks and what it suggests. Choosing stays with the owner.
    assert.match(await $("#questionWhy").innerText(), /主要改了分栏/);
    assert.deepEqual(await $("#questionChoices em").allInnerTexts(), ["推荐"]);
    assert.match(await $("#questionChoices button:has(em)").innerText(), /iPad/);
    assert.equal(await $("#questionChoices [aria-pressed=true]").count(), 0);
    await $("#questionChoices").getByText("iPad", { exact: true }).tap();
    for (const [width, height] of [
      [320, 568],
      [667, 263],
      [820, 1180],
      [1024, 768],
    ]) {
      await p.setViewportSize({ width, height });
      await wait(335);
      for (const id of ["questionSend", "questionClose"]) {
        const hit = await $("#" + id).evaluate((b) => {
          const { left, right, top, bottom, height, width } = b.getBoundingClientRect();
          return (
            top >= 0 &&
            left >= 0 &&
            right <= innerWidth + 1 &&
            bottom <= innerHeight + 1 &&
            width >= 38 &&
            height >= 34 &&
            b.contains(document.elementFromPoint(left + width / 2, top + height / 2))
          );
        });
        assert(hit, [width, height, id].join(" "));
      }
    }
    await tap("#questionSend");
    await $("#questionText").fill("检查分栏");
    await tap("#questionSend");
    await $("#entries")
      .getByText(/已选择 iPad/)
      .waitFor();
    console.log(
      name,
      "PASS offline project, responsive question sheet, local answer without any remote requests",
    );
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS draft isolation, picker and limit, read-only denial, lazy preview, quick release, choice after reduced landscape and top alignment",
    );
  } finally {
    await browser.close();
  }
}
