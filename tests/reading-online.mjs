// Use two disposable paired browsers. No external service, private session or model.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";

for (const engine of [webkit, chromium]) {
  const name = engine.name();
  const proc = spawn("bun", ["--no-env-file", "tests/preview.ts", "native"], {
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
  const counts = async () => JSON.parse(await local("counts"));
  const browser = await engine.launch(),
    errors = [];
  let p, origin;
  const $ = (id) => p.locator("#" + id),
    tap = (id) => $(id).tap();
  const issue = async (v) => {
    await $("input").fill(v);
    await tap("send");
  };
  const shot = async (key) => {
    if (process.env.POCKET_QA_OUT) {
      await p.waitForTimeout(245);
      await p.screenshot({
        path: resolve(process.env.POCKET_QA_OUT, name + "-" + key + ".png"),
        scale: "css",
      });
    }
  };
  const pair = async (second = false) => {
    const tab = await browser.newPage({
      viewport: second ? { width: 393, height: 852 } : { width: 951, height: 669 },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      colorScheme: second ? "light" : "dark",
    });
    tab.setDefaultTimeout(17000);
    tab.on("pageerror", (e) => errors.push(e.message));
    tab.on("request", (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith("blob:")) errors.push("external");
    });
    await tab.goto(origin);
    await tab.locator("#retry").tap();
    const code = tab.locator("#binding");
    await code.waitFor();
    const key = (await code.textContent()).replaceAll(" ", "");
    assert.match(key, /^[A-F0-9]{8}$/);
    assert.equal(await local((second ? "add " : "bind ") + key), second ? "added" : "linked");
    await tab.locator("#retry").tap();
    await tab.locator("#shell").waitFor();
    return tab;
  };
  try {
    origin = (await initial)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    p = await pair();

    const newRoom = async (name) => {
      await issue("/new " + name);
      await p.getByRole("heading", { name, exact: true }).waitFor({ timeout: 33000 });
    };
    const inspect = (savedSince = 0) =>
      p.evaluate(async (since) => {
        const request = indexedDB.open("omp-pocket-local");
        const db = await new Promise((ok, fail) => {
          request.onsuccess = () => ok(request.result);
          request.onerror = () => fail(request.error);
        });
        try {
          const store = db.transaction("keys").objectStore("keys");
          const list = await new Promise((ok, fail) => {
            const items = [],
              q = store.openCursor();
            q.onerror = () => fail(q.error);
            q.onsuccess = () => {
              const c = q.result;
              if (!c) return ok(items);
              if (String(c.key).startsWith("reading-")) items.push([c.key, c.value]);
              c.continue();
            };
          });
          if (since) {
            const key = "reading-position-v1:" + localStorage.getItem("pocket-last-place");
            return list.some(([k, v]) => k === key && v.until >= since + 7 * 86400000);
          }
          return {
            stars: list.filter(([k]) => k.includes("-bookmark-")).length,
            places: list.filter(([k]) => k.includes("-position-")).length,
            plaintext: [list, localStorage, sessionStorage].some((obj) =>
              /仅本机查看|历史记录第/.test(JSON.stringify(obj)),
            ),
          };
        } finally {
          db.close();
        }
      }, savedSince);
    const checkStore = async (stars, places) => {
      const limit = Date.now() + 4800;
      let state;
      do {
        state = await inspect();
        if (state.stars === stars && state.places === places) break;
        await p.waitForTimeout(110);
      } while (Date.now() < limit);
      assert.deepEqual(state, { stars, places, plaintext: false });
    };
    const load = async () => {
      await p.reload();
      await p.locator("#shell:visible,#retry:visible").first().waitFor();
      if (await $("retry").isVisible()) await tap("retry");
      await $("shell").waitFor();
    };
    const row = (i) => p.locator("#entries .line[data-row]").filter({ hasText: "历史记录第 " + i + " 项 ·" });
    const position = async (i) =>
      row(i).evaluate(
        (el) => el.getBoundingClientRect().top - document.getElementById("feed").getBoundingClientRect().top,
      );
    const openBooks = async () => {
      await tap("openInfo");
      await tap("bookInfo");
    };
    await newRoom("阅读验收");
    await local("older-items");
    await $("loadEarlier").waitFor();
    await row(168).waitFor();
    for (const n of [69, 29, 1]) {
      await tap("loadEarlier");
      await row(n).waitFor();
    }
    await row(12).locator(".message-more").tap();
    await tap("messageBookmark");
    await $("bookNote").fill("仅本机查看 · 验收");
    await tap("bookSave");
    await $("books").waitFor({ state: "hidden" });
    await checkStore(1, 1);
    // Recover an opt-in draft even when the saved reading position is
    // several pages behind the live tail. It must not become a new turn.
    const privateText = "草稿 · 仅本机查看";
    await $("input").fill(privateText);
    await $("input").blur();
    await p.waitForFunction(() =>
      Object.keys(localStorage).some((k) => k.startsWith("pocket-note-") && k.endsWith(":draft")),
    );
    await row(22).evaluate((el) => {
      const f = document.getElementById("feed");
      f.scrollTop += el.getBoundingClientRect().top - f.getBoundingClientRect().top + 5;
    });
    await p.waitForTimeout(550);
    const from = await position(22);
    assert(Math.abs(from + 5) < 2, "initial position " + from);
    await load();
    await row(22).waitFor();
    await $("loadLater").waitFor();
    await p.waitForTimeout(360);
    assert(Math.abs((await position(22)) - from) < 3, "restore a partial row across reload");
    await checkStore(1, 1);
    await shot("reader-reload");
    const reachable = await $("recoverUse").evaluate((b) => {
      const r = b.getBoundingClientRect(),
        composer = document.getElementById("composer").getBoundingClientRect();
      return (
        r.height >= 40 &&
        r.top >= 0 &&
        r.bottom <= composer.top + 1 &&
        b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      );
    });
    assert(reachable, "restore is already tappable above the composer");
    assert.equal(await $("input").inputValue(), "");
    await tap("recoverUse");
    await $("recover").waitFor({ state: "hidden" });
    assert.equal(await $("input").inputValue(), privateText);
    await $("input").blur();
    await p.waitForTimeout(200);
    assert(Math.abs((await position(22)) - from) < 3, "restoring draft keeps the same transcript anchor");
    assert.equal((await counts()).turns, 0);
    await $("input").fill("");
    await $("input").blur();
    await tap("loadLater");
    await row(88).waitFor();
    await tap("jump");
    await row(168).waitFor();
    await $("loadLater").waitFor({ state: "hidden" });
    await openBooks();
    await p.locator("#bookList .book-note").waitFor();
    await p.locator("#bookList .book-open").tap();
    await row(12).waitFor();
    assert(Math.abs((await position(12)) - 12) < 5);
    await tap("jump");
    await row(168).waitFor();
    await p.waitForTimeout(480);
    await p.goto("about:blank");
    await local("more-items");
    await p.goto(origin);
    await p.locator("#shell:visible,#retry:visible").first().waitFor();
    if (await $("retry").isVisible()) await tap("retry");
    await $("unreadDivider").waitFor();
    assert.match(await $("unreadDivider").textContent(), /12/);
    assert.match(await $("unreadDivider").evaluate((e) => e.nextElementSibling.textContent), /第 169 项/);
    await shot("reader-unread");
    await tap("unreadDivider");
    // The marker's removal may already put the last row in view.
    await $("feed").evaluate((f) => {
      f.scrollTop = f.scrollHeight;
    });
    await $("jump").waitFor({ state: "hidden" });
    await p.waitForTimeout(400);
    const changeVisibility = async (hidden) =>
      p.evaluate((h) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: h });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await changeVisibility(true);
    await local("more-items");
    await p.waitForTimeout(850);
    await changeVisibility(false);
    await $("unreadDivider").waitFor();
    assert.match(await $("unreadDivider").textContent(), /12/);
    await tap("unreadDivider");
    await tap("openInfo");
    await tap("rememberReading");
    assert.equal(await $("rememberReading").getAttribute("aria-checked"), "false");
    await tap("closeInfo");
    await checkStore(1, 0);
    console.log(name, "PASS encrypted bookmark, read position reload, forward page and 12 unread");
    await local("run-start");
    await $("progress").waitFor();
    await tap("progress");
    await p.locator(".trace-line.running").nth(1).waitFor();
    await local("run-settle");
    await p.locator(".trace-line.failed").waitFor();
    assert.equal(await p.locator(".trace-line.done").count(), 1);
    assert.equal(await p.locator(".trace-line.running").count(), 1);
    assert.match(await $("progressLabel").textContent(), /check/);
    assert.match(await $("progressTime").textContent(), /^\d+:\d\d$/);
    await shot("reader-trace");
    await local("run-end");
    await $("progress").waitFor({ state: "hidden" });
    await p.locator(".trace-line.done").nth(1).waitFor();
    assert.doesNotMatch(await $("traceSheet").textContent(), /confidential-demo|hidden-id/);
    await tap("traceClose");
    await issue("/progress");
    await p.locator(".trace-line.failed").waitFor();
    await tap("traceClose");
    await load();
    await checkStore(1, 0);
    assert.equal(await row(12).count(), 0);
    await openBooks();
    await p.locator("#bookList .book-note").waitFor();
    // Bookmarks and the reading switch are independent. Clearing is deliberate.
    await tap("bookClear");
    assert.equal(await p.locator(".book-row").count(), 1);
    await tap("bookClear");
    await checkStore(0, 0);
    await tap("bookClose");
    await row(175).last().locator(".message-more").tap();
    await tap("messageBookmark");
    await $("bookNote").fill("仅本机查看 · 验收");
    await tap("bookSave");
    await checkStore(1, 0);
    await local("project-add");
    await issue("/project");
    await $("projectList").getByText("数据导入", { exact: true }).tap();
    await $("projectTitle").fill("核对文件");
    await tap("projectLaunch");
    await p.getByRole("heading", { name: "核对文件", exact: true }).waitFor({ timeout: 33000 });
    await local("project-sheet");
    await $("taskQuick").waitFor();
    await issue("/progress");
    await p.locator(".trace-file").filter({ hasText: "样本检查.csv" }).tap();
    await $("refOutput").getByText("日期待补").waitFor();
    await tap("refClose");
    await issue("/progress");
    await p.locator(".trace-file").filter({ hasText: "样本检查.csv" }).waitFor();
    await local("replace-sheet");
    // A fresh catalog may arrive on either side of the tap. Wait for an
    // already announced invalidation or check the still visible file.
    await p.evaluate(() => document.querySelector(".trace-file")?.click());
    const stale = async () => {
      await $("traceNotice").filter({ hasText: "文件已变化" }).waitFor();
      assert(await $("traceSheet").isVisible());
      assert(await $("center").isHidden());
      assert.equal(await p.locator(".trace-file").count(), 0);
      assert(!(await $("refOutput").textContent()).includes("已替换文件"));
    };
    await stale();
    await tap("traceRefresh");
    await stale();
    // Reopening forces a new runLog request. No cached warning can mask
    // accidentally replacing the old file button with a different action.
    await tap("traceClose");
    await issue("/progress");
    await stale();
    await shot("reader-replaced");
    await tap("traceClose");
    await openBooks();
    await p.locator("#bookList .book-note").waitFor();
    const other = await pair(true);
    await other.locator("#observing").waitFor();
    await other.locator("#takeHere").tap();
    await other.locator("#claimControl").tap();
    await $("observing").waitFor();
    await $("books").waitFor({ state: "hidden" });
    assert.equal(await $("bookList").textContent(), "");
    assert.equal(await $("bookNote").inputValue(), "");
    assert.equal(await $("traceCalls").textContent(), "");
    await other.locator("#centerClose").tap();
    await other.locator("#openInfo").tap();
    await other.locator("#bookInfo").tap();
    await other.locator(".book-empty").waitFor();
    assert.equal(await other.locator(".book-row").count(), 0);
    assert.equal((await counts()).turns, 0);
    console.log(name, "PASS live timeline, hidden tool payload, no local notes on takeover");
    // Repeat on the second browser with its own reading boundary.
    const firstPhone = p;
    p = other;
    await tap("bookClose");
    const markerCount = async (n) => {
      await p.waitForFunction(
        (n) => {
          const b = document.querySelector("#newMessages");
          return !b.hidden && b.textContent.includes(String(n));
        },
        n,
        { timeout: 5600 },
      );
    };
    const pointAt = async (i) => {
      await row(i).evaluate((el) => {
        const f = document.getElementById("feed");
        f.scrollTop += el.getBoundingClientRect().top - f.getBoundingClientRect().top + 5;
      });
      await p.waitForTimeout(540);
      assert(Math.abs((await position(i)) + 5) < 3, "initial line " + i);
    };
    const jumpTarget = async () => {
      await $("unreadDivider").waitFor({ timeout: 5000 });
      await $("returnPlace").waitFor({ timeout: 5000 });
      const loc = await $("unreadDivider").evaluate((d) => [
        d.nextElementSibling?.textContent,
        d.getBoundingClientRect().top - document.getElementById("feed").getBoundingClientRect().top,
      ]);
      assert.match(loc[0], /第 169 项/);
      assert(Math.abs(loc[1] - 8) < 3, "first message edge " + loc);
    };
    async function returnTo22() {
      await tap("returnPlace");
      await row(22).waitFor({ timeout: 4300 });
      await p.waitForTimeout(300);
      assert(Math.abs((await position(22)) + 5) < 3, "exactly back at 22, not the tail");
      assert(await $("returnPlace").isHidden());
    }
    await newRoom("长对话");
    await p.waitForTimeout(450);
    // The ordinary switcher preserves the reading position. The Unread
    // filter deliberately opens the first new message without touching OMP.
    const openSessions = async () => {
      await $("input").blur();
      if (await $("recentOpen").isVisible()) return tap("recentOpen");
      await tap("openDrawer");
      await tap("recentSide");
    };
    const changeRoom = async (label) => {
      await openSessions();
      await p.locator("#recents .record").filter({ hasText: label }).first().tap();
      await p.getByRole("heading", { name: label, exact: true }).waitFor();
      await p.waitForTimeout(330);
    };
    const countFor = async (label, expected) => {
      await p.waitForFunction(
        ({ label, expected }) => {
          const target = [...document.querySelectorAll("#rooms .room")].find(
            (x) => x.querySelector("b")?.textContent === label,
          );
          return target && Number(target.querySelector(".message-count")?.textContent ?? "0") === expected;
        },
        { label, expected },
        { timeout: 6500 },
      );
    };
    const existingWindows = (await counts()).native;
    // While this runs, the page has to wait for anything it wants from its store.
    const holdStore = () =>
      p.evaluate(async () => {
        const request = indexedDB.open("omp-pocket-local");
        const db = await new Promise((ok, fail) => {
          request.onsuccess = () => ok(request.result);
          request.onerror = () => fail(request.error);
        });
        const tx = db.transaction("keys", "readwrite"),
          held = (window.heldStore = { on: true });
        held.done = new Promise((ok) => (tx.oncomplete = () => ok(db.close())));
        const next = () => {
          if (held.on) tx.objectStore("keys").get("").onsuccess = next;
        };
        next();
      });
    const releaseStore = () =>
      p.evaluate(() => {
        window.heldStore.on = false;
        return window.heldStore.done;
      });
    // No cursor exists when the reader leaves an empty session. The
    // first batch is deliberately larger than a live 60-row projection.
    await changeRoom("阅读验收");
    await local("arrival-burst");
    await countFor("长对话", 84);
    await load();
    await countFor("长对话", 84);
    await issue("/unread all");
    await p.locator("#recents .record").filter({ hasText: "长对话" }).tap();
    await $("unreadDivider").waitFor();
    assert.equal(await $("unreadDivider").textContent(), "84 条新消息");
    assert.match(await $("unreadDivider").evaluate((d) => d.nextElementSibling.textContent), /第 169 项/);
    await tap("jump");
    await row(252).waitFor();
    // The session starts over and the page looks for a stored place. What comes
    // in meanwhile is on the screen, so none of it may count as unread later.
    await holdStore();
    await local("arrival-clear");
    await p.locator("#entries").filter({ hasText: "新的记录周期" }).waitFor();
    await local("older-items");
    await row(168).waitFor();
    await releaseStore();
    await p.waitForTimeout(450);
    console.log(name, "PASS first batch in an empty session, reload and first of 84");
    await changeRoom("阅读验收");
    await local("arrival-tools");
    await p.waitForTimeout(690);
    assert.equal(await $("activityStatus").textContent(), "");
    await countFor("长对话", 0);
    await local("more-items");
    await countFor("长对话", 12);
    assert.equal(await $("activityStatus").textContent(), "12 条新消息");
    await changeRoom("长对话");
    await $("unreadDivider").waitFor();
    assert.match(await $("unreadDivider").textContent(), /^12 /);
    await changeRoom("阅读验收");
    await countFor("长对话", 12);
    await load();
    await countFor("长对话", 12);
    await issue("/unread all");
    await $("recent").waitFor();
    assert.equal(await $("unreadTab").getAttribute("aria-pressed"), "true");
    const newRows = p.locator("#recents .record");
    const rowByName = (label) => newRows.filter({ hasText: label });
    assert.deepEqual(await p.locator("#recents .message-count").allTextContents(), ["12"]);
    assert.match(await newRows.innerText(), /第 169 项/);
    await newRows.first().tap();
    await $("unreadDivider").waitFor();
    assert.match(await $("unreadDivider").evaluate((n) => n.nextElementSibling.textContent), /第 169 项/);
    await tap("unreadDivider");
    await changeRoom("阅读验收");
    await countFor("长对话", 0);
    await changeRoom("长对话");
    await pointAt(140);
    await $("input").fill("长对话的草稿");
    await $("input").blur();
    await changeRoom("阅读验收");
    await local("arrival-live");
    await countFor("长对话", 84);
    await load();
    await countFor("长对话", 84);
    await $("input").fill("阅读验收的草稿");
    await $("input").blur();
    await openSessions();
    await tap("unreadTab");
    assert.equal(await newRows.count(), 1);
    assert.equal(await p.locator("#recents .recordMore,#recents .quickExit").count(), 0);
    await rowByName("长对话").tap();
    await $("unreadDivider").waitFor();
    await $("returnPlace").waitFor();
    assert.match(await $("unreadDivider").evaluate((n) => n.nextElementSibling.textContent), /第 258 项/);
    await tap("returnPlace");
    await row(140).waitFor();
    await p.waitForTimeout(310);
    assert(Math.abs((await position(140)) + 5) < 3, "back from Unread to the previous page");
    await $("recoverUse").waitFor();
    await tap("recoverUse");
    await p.waitForTimeout(220);
    assert.equal(await $("input").inputValue(), "长对话的草稿");
    await local("background-note");
    await countFor("阅读验收", 2);
    await openSessions();
    await tap("unreadTab");
    assert.equal(await newRows.count(), 2);
    assert.equal(await rowByName("阅读验收").locator(".message-count").textContent(), "2");
    assert.equal(await rowByName("长对话").locator(".message-count").textContent(), "84");
    assert.match(await rowByName("阅读验收").innerText(), /核对下面的草稿/);
    await $("lookup").fill("阅读");
    assert.equal(await newRows.count(), 1);
    await $("lookup").fill("");
    await shot("multi-unread");
    await rowByName("阅读验收").tap();
    await $("unreadDivider").waitFor();
    assert.equal(await $("input").inputValue(), "阅读验收的草稿");
    await changeRoom("长对话");
    await countFor("阅读验收", 2);
    await local("background-clear");
    await countFor("阅读验收", 0);
    assert.equal(await $("input").inputValue(), "长对话的草稿");
    await tap("jump");
    await row(341).waitFor();
    assert.equal((await counts()).native, existingWindows);
    assert.equal((await counts()).turns, 0);
    console.log(
      name,
      "PASS unread sessions, tool exclusion, 12 and 84 after reload, drafts, no window or model turn",
    );

    await $("input").fill("");
    await $("input").blur();
    await local("arrival-clear");
    await p.locator("#entries").filter({ hasText: "新的记录周期" }).waitFor();
    await local("older-items");
    await row(168).waitFor();
    for (let n of [69, 29, 1]) {
      await tap("loadEarlier");
      await row(n).waitFor();
    }
    // A rendered row can precede the debounced, encrypted IndexedDB write.
    // Require a new checkpoint for this room before simulating navigation.
    const movedAt = await p.evaluate(() => Date.now());
    await pointAt(22);
    const deadline = Date.now() + 4800;
    while (!(await inspect(movedAt)) && Date.now() < deadline) await p.waitForTimeout(90);
    assert(await inspect(movedAt), "current room scroll checkpoint committed");
    await p.goto("about:blank");
    await local("arrival-tools");
    await local("arrival-burst");
    await p.goto(origin);
    await p.locator("#shell:visible,#retry:visible").first().waitFor();
    if (await $("retry").isVisible()) await tap("retry");
    await row(22).waitFor();
    await markerCount(84);
    assert.equal(await p.locator("#entries .line").count(), 40);
    assert(await $("unreadDivider").isHidden());
    assert(Math.abs((await position(22)) + 5) < 3);
    await shot("new-84");
    await p.waitForTimeout(520);
    await load();
    await row(22).waitFor();
    await markerCount(84);
    await $("input").fill("留在这里的草稿");
    await $("input").blur();
    await tap("newMessages");
    await jumpTarget();
    await shot("new-first");
    await returnTo22();
    assert.equal(await $("input").inputValue(), "留在这里的草稿");
    await markerCount(84);
    await local("arrival-tools");
    await p.waitForTimeout(470);
    await markerCount(84);
    await local("arrival-tail");
    await markerCount(89);
    await issue("/unread");
    await jumpTarget();
    assert.match(await $("unreadDivider").textContent(), /89/);
    await returnTo22();
    await markerCount(89);
    await tap("newMessages");
    await jumpTarget();
    // A deliberate downward gesture loads the next page without jumping.
    await $("feed").evaluate((f) => {
      f.dispatchEvent(new WheelEvent("wheel", { deltaY: 823 }));
      f.scrollTop = f.scrollHeight;
      // WebKit can deliver the jump's scrollend before the new scroll event.
      f.dispatchEvent(new Event("scrollend"));
    });
    await row(220).waitFor({ timeout: 4500 });
    await row(257).waitFor({ timeout: 4500 });
    await returnTo22();
    await tap("jump");
    await row(257).waitFor({ timeout: 4300 });
    assert(await $("newMessages").isHidden());
    assert(await $("returnPlace").isHidden());
    assert(await $("unreadDivider").isHidden());
    await p.waitForTimeout(430);
    await load();
    await row(257).waitFor();
    assert(await $("newMessages").isHidden());
    assert(await $("unreadDivider").isHidden());
    assert.equal((await counts()).turns, 0);
    console.log(name, "PASS 84 new across pages, refresh, 5 live, first new, draft, exact return and latest");
    // A single foreground batch larger than the whole 60-row projection
    // must preserve a page that the reader has never explicitly paged.
    await pointAt(225);
    await local("arrival-live");
    await markerCount(84);
    assert(Math.abs((await position(225)) + 5) < 3);
    await tap("newMessages");
    await $("unreadDivider").waitFor();
    assert.match(await $("unreadDivider").evaluate((d) => d.nextElementSibling.textContent), /第 258 项/);
    await tap("returnPlace");
    await row(225).waitFor();
    await markerCount(84);
    await local("arrival-clear");
    await p.locator("#entries").filter({ hasText: "新的记录周期" }).waitFor();
    assert.equal(await row(225).count(), 0);
    for (const b of ["newMessages", "returnPlace", "unreadDivider"]) assert(await $(b).isHidden());
    await local("older-items");
    await row(168).waitFor();
    await pointAt(127);
    await local("arrival-live");
    await markerCount(84);
    await tap("newMessages");
    await $("returnPlace").waitFor();
    await local("background-note");
    await countFor("阅读验收", 2);
    await openSessions();
    await tap("unreadTab");
    await rowByName("阅读验收").waitFor();
    await $("lookup").fill("阅读");
    assert.match(await $("recents").innerText(), /核对下面的草稿/);
    await firstPhone.locator("#takeHere").tap();
    await firstPhone.locator("#claimControl").tap();
    await $("observing").waitFor();
    for (const b of ["returnPlace", "newMessages", "unreadDivider"]) assert(await $(b).isHidden());
    assert.equal(await $("newCount").textContent(), "");
    assert(await $("recent").isHidden());
    assert.equal(await $("lookup").inputValue(), "");
    assert.equal(await $("recents").textContent(), "");
    assert.equal(await p.locator("#rooms .message-count").count(), 0);
    assert(await $("showUnread").isHidden());
    assert.equal((await counts()).turns, 0);
    console.log(name, "PASS active burst, loss of reading scope and history reset");

    assert.deepEqual(errors, []);
  } catch (e) {
    if (p) {
      await shot("failure");
      console.log(
        "synthetic",
        name,
        await p.evaluate(() => [
          document.getElementById("name")?.textContent,
          document.querySelector("dialog[open]")?.id,
          document.getElementById("projectError")?.textContent,
          document.getElementById("toast")?.textContent,
          document.getElementById("clientOut")?.textContent?.slice(-94),
          document.getElementById("questionNote")?.textContent,
        ]),
        errors,
      );
    }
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
