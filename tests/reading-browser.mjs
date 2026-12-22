// The offline example must stay local, including any notes.
import { webkit, chromium } from "playwright";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const source = pathToFileURL(resolve(import.meta.dirname, "../OMP-Pocket.html")).href + "#terminal";
const windows = [
  [320, 568, "en-US"],
  [393, 852, "zh-CN"],
  [466, 678, "en-US"],
  [669, 951, "zh-CN"],
  [951, 669, "en-US"],
  [1194, 834, "zh-CN"],
];
for (const type of [webkit, chromium]) {
  const browser = await type.launch();
  try {
    for (const [width, height, locale] of windows) {
      const en = locale === "en-US";
      const p = await browser.newPage({
        locale,
        colorScheme: width === 393 || width === 669 ? "light" : "dark",
        viewport: { width, height },
        isMobile: true,
        hasTouch: true,
        offline: true,
        reducedMotion: "reduce",
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (!/^(file:|data:|blob:)/.test(r.url())) errors.push("network");
      });
      const $ = (id) => p.locator("#" + id),
        tap = (id) => $(id).tap();
      const shot = async (label) => {
        if (process.env.POCKET_QA_OUT) {
          await p.waitForTimeout(220);
          await p.screenshot({
            path: resolve(
              process.env.POCKET_QA_OUT,
              type.name() + "-" + width + "-bookmarks-" + label + ".png",
            ),
            scale: "css",
          });
        }
      };
      p.setDefaultTimeout(6500);
      async function issue(v) {
        await $("input").fill(v);
        await tap("send");
      }
      const keyboard = (key) => p.keyboard.press("Control+Alt+" + key);
      const fit = async (id) => {
        const element = $(id);
        assert(
          await element.evaluate((x) => {
            const b = x.getBoundingClientRect();
            return (
              b.width >= 32 &&
              b.height >= 30 &&
              b.top >= -1 &&
              b.left >= -1 &&
              b.bottom <= innerHeight + 1 &&
              b.right <= innerWidth + 1
            );
          }),
          id + " not usable at " + width,
        );
      };
      const note = en ? "Check both missing dates" : "等补齐两份日期再导入";
      const memo = async (text) => {
        await $("bookNote").fill(text);
        await $("bookNote").blur();
        await fit("bookSave");
        await tap("bookSave");
        await $("books").waitFor({ state: "hidden" });
      };
      try {
        await p.goto(source);
        await $("shell").waitFor();
        const baseline = await $("entries").textContent();
        await p.locator("#entries .line.assistant .message-more").last().tap();
        await tap("messageBookmark");
        await memo(note);
        await issue(en ? "/bookmarks missing" : "／bookmarks 补齐");
        const rows = p.locator("#bookList .book-row");
        await rows.first().waitFor();
        assert.equal(await rows.count(), 1);
        assert.equal(await p.locator(".book-note").textContent(), note);
        assert(await $("bookClear").isHidden());
        await $("bookFilter").fill("zzqxq");
        assert.equal(await rows.count(), 0);
        await $("bookFilter").fill("");
        await $("bookFilter").blur();
        await fit("bookClose");
        await rows.first().locator(".book-row-actions button").last().tap();
        assert.equal(await $("bookNote").inputValue(), note);
        await $("bookNote").fill(note + " · A03");
        await $("bookNote").blur();
        await tap("bookSave");
        await p.locator(".book-note").filter({ hasText: "A03" }).waitFor();
        await rows.first().locator(".book-row-actions button").first().tap();
        await $("outlineSheet").waitFor();
        assert.equal(await p.locator('#outlineList [aria-pressed="true"]').count(), 1);
        await tap("quoteReview");
        assert((await $("quotePreview").inputValue()).includes("A07"));
        assert(!(await $("quotePreview").inputValue()).includes(note));
        await tap("outlineClose");
        assert.equal(await $("entries").textContent(), baseline);
        await keyboard("b");
        await rows.first().locator(".book-open").tap();
        await p.locator("#entries .line.assistant.bookmarked.located").waitFor();
        const user = p.locator("#entries .line.mac .text").first();
        const press = async (moved) =>
          user.evaluate((x, moved) => {
            const pointer = (type, x1) =>
              x.dispatchEvent(
                new PointerEvent(type, {
                  bubbles: true,
                  isPrimary: true,
                  pointerType: "touch",
                  clientX: x1,
                  clientY: 72,
                }),
              );
            pointer("pointerdown", 107);
            if (moved) pointer("pointermove", 138);
          }, moved);
        await press(true);
        await p.waitForTimeout(529);
        assert(!(await $("books").isVisible()));
        await press(false);
        await $("bookEdit").waitFor();
        assert.equal(await $("books").evaluate((n) => n.classList.contains("from-hold")), true);
        assert.equal(await $("bookNote").evaluate((n) => getComputedStyle(n).pointerEvents), "none");
        await user.evaluate((x) =>
          x.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", bubbles: true })),
        );
        await p.waitForFunction(() => !document.getElementById("books").classList.contains("from-hold"));
        assert.equal(await $("bookNote").evaluate((n) => getComputedStyle(n).pointerEvents), "auto");
        await memo(en ? "Keep originals unchanged" : "复核范围 · 只读");
        await tap("openInfo");
        await tap("bookInfo");
        assert.equal(await rows.count(), 2);
        await shot("list");
        await rows.first().locator(".book-row-actions button").last().tap();
        await tap("bookRemove");
        await p.waitForFunction(() => document.querySelectorAll(".book-row").length === 1);
        await tap("bookClear");
        assert.equal(await rows.count(), 1);
        await tap("bookClose");
        await keyboard("b");
        assert.equal(await $("bookClear").getAttribute("data-confirm"), null);
        await tap("bookClose");
        await keyboard("p");
        await $("traceSheet").waitFor();
        await fit("traceClose");
        await fit("traceTasks");
        assert.match(await $("traceSummary").textContent(), /0/);
        await tap("traceClose");
        await keyboard("o");
        await $("outlineSheet").waitFor();
        await tap("outlineClose");
        if (width >= 951) {
          await issue("/tasks");
          await tap("inboxTry");
          await p.locator("#jobList .inboxLine").first().waitFor();
          await tap("centerClose");
          await p
            .locator("#rooms .room")
            .filter({ hasText: en ? "Mobile layout" : "移动端适配" })
            .first()
            .tap();
          await p.locator("#entries .codebox").first().waitFor();
          await p.locator("#entries .line.assistant .message-more").last().tap();
          await tap("messageBookmark");
          await memo(en ? "Keep the draft when rotating" : "旋转后保留输入草稿");
          await tap("dockBooks");
          await $("bookProject").waitFor();
          assert.equal(await rows.count(), 2);
          await shot("projects");
          await $("bookProject").selectOption({ label: "OMP Pocket" });
          assert.equal(await rows.count(), 1);
          await tap("bookClose");
          await issue("/progress");
          await p.locator("#traceCalls .trace-line.done").first().waitFor();
          await shot("trace");
          await tap("traceClose");
          await tap("refToggle");
          await $("reference").waitFor();
          const split = () =>
            p.evaluate(() => {
              const size = (id) => document.getElementById(id).getBoundingClientRect().width;
              return Math.round((100 * size("reference")) / (size("reference") + size("workspace")));
            });
          if (width >= 1194) assert.equal(await split(), 46);
          await keyboard("BracketRight");
          if (width >= 1194) assert.equal(await split(), 51);
          assert.equal(await $("ratioLabel").textContent(), "51%");
          await keyboard("BracketLeft");
          await keyboard("BracketLeft");
          assert.equal(await $("ratioLabel").textContent(), "41%");
          await keyboard("0");
          assert.equal(await $("ratioLabel").textContent(), "46%");
          await tap("refClose");
        }
        await $("input").fill("/unr");
        const allUnread = p.locator("#choices .option").filter({ hasText: "/unread all" });
        await allUnread.waitFor();
        await allUnread.tap();
        await $("tryUnreadRooms").waitFor();
        await tap("tryUnreadRooms");
        const counts = p.locator("#recents .message-count");
        const targets = p.locator("#recents .record");
        await counts.first().waitFor();
        assert.deepEqual(await counts.allTextContents(), ["3", "2"]);
        assert.equal(await p.locator("#recents .quickExit,#recents .recordMore").count(), 0);
        assert.match(await targets.first().innerText(), en ? /Where did I land/ : /重新连接后/);
        await shot("room-counts");
        const tabs = await p.locator("#recentModes button,#recents .record").evaluateAll((elements) =>
          elements.every((el) => {
            const r = el.getBoundingClientRect();
            return (
              el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) &&
              r.width >= 43.5 &&
              r.height >= 43.5 &&
              el.scrollWidth <= el.clientWidth + 1
            );
          }),
        );
        assert(tabs, "unread list fits, tabs and rows remain tappable");
        await tap("recentClose");
        await $("input").fill(en ? "Keep this here" : "留在原来的会话");
        await $("input").blur();
        const originalName = await $("name").textContent();
        const openUnread = async () => {
          if (await $("recentOpen").isVisible()) {
            await tap("recentOpen");
            await tap("unreadTab");
          } else {
            await tap("openDrawer");
            await tap("showUnread");
          }
        };
        await openUnread();
        await $("lookup").fill(en ? "recon" : "重连");
        assert.equal(await targets.count(), 1);
        await targets.first().tap();
        await $("unreadDivider").waitFor();
        assert.equal(await $("input").inputValue(), "");
        assert.match(
          await $("unreadDivider").evaluate((d) => d.nextElementSibling.textContent),
          en ? /Where did I land/ : /重新连接后/,
        );
        await tap("unreadDivider");
        await openUnread();
        assert.deepEqual(await counts.allTextContents(), ["2"]);
        await p.locator("#recentModes [data-list=recent]").tap();
        await targets.filter({ hasText: originalName }).first().tap();
        assert.equal(await $("input").inputValue(), en ? "Keep this here" : "留在原来的会话");
        console.log(
          type.name(),
          width,
          "PASS multiple sessions, unread filter, first line, count and original draft",
        );
        const sample = async () => {
          await tap("openInfo");
          await tap("tryUnread");
          await $("newMessages").waitFor();
          assert.equal(await $("newCount").innerText(), en ? "6 new" : "6 条新消息");
        };
        await sample();
        assert.equal(await $("input").inputValue(), "");
        const geometry = () =>
          p.evaluate(() => {
            const box = (id) => document.getElementById(id).getBoundingClientRect();
            const nav = box("readTools");
            const visible = [...document.querySelectorAll("#readTools button")]
              .map((el) => ({ el, b: el.getBoundingClientRect() }))
              .filter((x) => x.b.height > 0);
            return (
              nav.top >= box("feed").bottom - 1 &&
              nav.bottom <= box("composer").top + 1 &&
              visible.length > 0 &&
              visible.every(
                ({ el, b }) =>
                  b.left >= nav.left - 1 &&
                  b.right <= nav.right + 1 &&
                  b.height >= 36 &&
                  el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)),
              )
            );
          });
        assert(await geometry(), "new messages stay out of the transcript");
        await shot("entry");
        await $("input").fill(en ? "A separate draft" : "这里只是草稿");
        await $("input").blur();
        const from = await $("feed").evaluate((f) => f.scrollTop);
        await tap("newMessages");
        await $("returnPlace").waitFor();
        assert(await geometry(), "Go back must remain tappable");
        await shot("detail");
        assert.match(
          await $("unreadDivider").evaluate((e) => e.nextElementSibling.textContent),
          en ? /How many copies/ : /重连后/,
        );
        // The entire batch can fit on a tall device. A clamped initial
        // jump must keep the first message, not follow the end on rotation.
        const inView = () =>
          $("unreadDivider").evaluate((d) => {
            const frame = document.getElementById("feed").getBoundingClientRect();
            const first = d.nextElementSibling.getBoundingClientRect();
            return first.top >= frame.top - 2 && first.top + Math.min(30, first.height) <= frame.bottom + 1;
          });
        for (const size of [
          { width: width < 600 ? 852 : 1024, height: width < 600 ? 280 : 460 },
          { width, height },
        ]) {
          await p.setViewportSize(size);
          await p.waitForTimeout(350);
          assert(await inView(), "first new message should survive a shorter viewport and return");
          assert(await geometry(), "return control should stay above the composer on rotation");
        }
        await tap("returnPlace");
        assert(Math.abs((await $("feed").evaluate((f) => f.scrollTop)) - from) < 3);
        assert.equal(await $("input").inputValue(), en ? "A separate draft" : "这里只是草稿");
        await tap("jump");
        await $("readTools").waitFor({ state: "hidden" });
        await sample();
        await issue("/unread");
        await $("returnPlace").waitFor();
        await tap("returnPlace");
        if (!(await $("drawer").isVisible())) await tap("openDrawer");
        await p.locator("#rooms .room").filter({ hasText: originalName }).first().tap();
        assert.equal(await $("input").inputValue(), en ? "Keep this here" : "留在原来的会话");
        assert((await $("returnPlace").isHidden()) && (await $("newMessages").isHidden()));
        console.log(type.name(), width, "PASS new messages, return, drafts and sample replay");
        assert.deepEqual(errors, []);
        console.log(type.name(), width, "PASS add, long press, find, cite, edit, progress and hotkeys");
      } catch (e) {
        console.log(type.name(), width, errors);
        await shot("failed");
        throw e;
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
}
