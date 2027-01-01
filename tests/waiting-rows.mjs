// The sessions of Codex that wait for their owner: in the pending list and on the workbench. The demo
// page has a row in every state. What such a page tells the computer, and when, is watched on the real
// page in front of a made-up computer and a clock that this test moves. No service, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
const root = resolve(import.meta.dirname, ".."),
  demo = resolve(root, "OMP-Pocket.html");

const zh = {
    rows: [
      ["旧照片归档", "6 分钟", "只留较大的那一张吗？"],
      [
        "社区图书角借还登记表与逾期提醒草稿的整理和核对",
        "42 分钟",
        "登记表里 214 条借还记录都对上了，其中 9 本逾期超过两周，已经按楼栋分好组，提醒的草稿放在同一个文件夹，没有发出去。还有 3 本找不到借阅人，门牌号也对不上。",
      ],
      ["阳台浇水计时", "1 小时 35 分", "失败：缺少温度传感器的读数，没有算完。"],
      ["菜谱换算成两人份", "2 小时 10 分", "已排队"],
      ["Codex", "23 小时 10 分", "周末的骑行路线排好了，全程 46 公里。"],
    ],
    answer: "请在电脑上的 Codex 窗口里回复",
    queued: "已排队，在电脑上打开这个会话就会处理",
    unreadable: "Mac 现在读不到 Codex，在 Mac 上运行 ./omp-pocket codex 看原因",
    clear: "全部标为已看",
    cleared: "已看 6 项",
    undo: "撤销",
    seen: "已看",
    todo: "待处理",
    alerts: "待办和通知",
  },
  en = {
    rows: [
      ["Old photo archive", "6 min", "Keep only the larger one of each?"],
      [
        "Book corner loans sheet",
        "42 min",
        "All 214 loans match. Nine books are two weeks overdue, reminders are drafted but not sent.",
      ],
      ["Balcony watering", "1h 35m", "Failed: The temperature readings are missing, so it stopped."],
      ["Recipes for two", "2h 10m", "Queued"],
      ["Codex", "23h 10m", "The weekend ride is planned, 46 km in all."],
    ],
    answer: "Answer in the Codex window on your computer",
    queued: "Queued. Codex gets to it when this session is open on your computer",
    unreadable: "Your Mac cannot read Codex now. Run ./omp-pocket codex on it to see why",
    clear: "Mark all caught up",
    cleared: "Caught up on 6 tasks",
    undo: "Undo",
    seen: "Seen",
    todo: "To do",
    alerts: "Tasks & alerts",
  };
const lists = {
  home: { row: "#station .mc-codex", head: "#station .mc-content h3", scroll: "#station .mc-pages" },
  pending: { row: "#pastJobs .codexRow", head: "#pastJobs .inboxHead", scroll: "#centerContent" },
};
const flat = (s) => s.replace(/\s+/g, " ").trim();
// Name, time and words of every row, whether the owner has seen it, and in which colour the name is.
const read = (p, list) =>
  p.locator(lists[list].row).evaluateAll((rows) =>
    rows.map((row) => ({
      text: ["strong", "time", "small"].map((x) => row.querySelector(x).textContent),
      seen: row.dataset.seen === "true",
      grey:
        getComputedStyle(row.querySelector("strong")).color ===
        getComputedStyle(row.querySelector("small")).color,
    })),
  );
const texts = async (p, list) => (await read(p, list)).map((r) => r.text);
// Nothing is wider than the page, no word is cut off at the side and none lies on another.
async function fits(p, list, at) {
  const wide = await p.evaluate(
    ({ row, scroll }) => {
      const out = [],
        say = (what, ...sizes) => out.push([what, ...sizes].join(" "));
      for (const e of [document.documentElement, document.querySelector(scroll)])
        if (e.scrollWidth > e.clientWidth) say(e.id || e.className || "page", e.scrollWidth, e.clientWidth);
      for (const e of document.querySelectorAll(row)) {
        const box = e.getBoundingClientRect(),
          [name, time, words] = ["strong", "time", "small"].map((x) => e.querySelector(x)),
          at = (x) => x.getBoundingClientRect();
        if (box.left < 0 || box.right > innerWidth + 0.5) say("row", box.left, box.right);
        for (const x of [e, name, time, words])
          if (x.scrollWidth > x.clientWidth + 1) say(x.localName, x.scrollWidth, x.clientWidth);
        for (const x of [name, words])
          if (x.scrollHeight > x.clientHeight + 2) say(x.localName + " cut", x.scrollHeight, x.clientHeight);
        if (at(time).right > box.right + 0.5 || at(name).right > at(time).left) say("name on time");
        if (at(words).top < at(name).bottom - 1 || at(words).bottom > box.bottom + 0.5) say("words");
      }
      return out;
    },
    { row: lists[list].row, scroll: lists[list].scroll },
  );
  assert.deepEqual(wide, [], at + " " + list);
}
// The line that says where the reason is to be found, at every text size: nothing of it is cut, and the
// command is not broken at its hyphen, where nobody could tell whether that belongs to it.
async function noted(p, note, at) {
  const line = p.locator(note, { hasText: "./omp-pocket codex" });
  for (const size of [12, 15, 18]) {
    await p.evaluate((size) => {
      document.getElementById("fontSize").click();
      while (document.getElementById("fontSize").textContent !== size + "px")
        document.getElementById("larger").click();
    }, size);
    const found = await line.evaluate((e) => {
      e.scrollIntoView({ block: "center" });
      const box = e.getBoundingClientRect(),
        word = "./omp-pocket codex",
        from = e.textContent.indexOf(word),
        letters = document.createTreeWalker(e, NodeFilter.SHOW_TEXT),
        range = document.createRange(),
        lines = new Set(),
        command = new Set();
      for (let n = 0, node = letters.nextNode(); node; node = letters.nextNode())
        for (let i = 0; i < node.length; i++, n++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const top = Math.round(range.getBoundingClientRect().top);
          lines.add(top);
          if (n >= from && n < from + word.length) command.add(top);
        }
      return {
        whole: e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1,
        inside: box.left >= 0 && box.right <= innerWidth,
        ends: e.contains(document.elementFromPoint(box.left + 3, box.bottom - 3)),
        lines: lines.size,
        command: command.size,
      };
    });
    const { lines, ...rest } = found;
    assert.deepEqual(rest, { whole: true, inside: true, ends: true, command: 1 }, `${at} ${size} px ${note}`);
    assert(lines <= (size < 18 ? 2 : 3), `${at} ${size} px ${note}: ${lines} lines`);
  }
  await p.evaluate(() => document.getElementById("fontSize").click());
}
// A sentence is of use only where it can be read.
async function readable(p, id, text) {
  await p.waitForFunction(
    ([id, text]) => {
      const e = document.getElementById(id),
        box = e.getBoundingClientRect(),
        top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return e.textContent === text &&
        getComputedStyle(e).visibility === "visible" &&
        box.bottom <= innerHeight
        ? // A toast lets a finger through.
          e.contains(top) || getComputedStyle(e).pointerEvents === "none"
        : false;
    },
    [id, text],
  );
}
// Every heading with its count.
const heads = async (p, list) =>
  (
    await p
      .locator(lists[list].head)
      .evaluateAll((all) => all.map((h) => Array.from(h.childNodes, (x) => x.textContent).join(" ")))
  ).filter((x) => x.startsWith("Codex"));

async function onDemo(browser, name) {
  for (const [width, height, locale, colorScheme] of [
    [320, 568, "zh-CN", "dark"],
    [320, 568, "en-US", "light"],
    [393, 852, "zh-CN", "light"],
    [393, 852, "en-US", "dark"],
    [951, 669, "zh-CN", "light"],
  ]) {
    const say = locale === "zh-CN" ? zh : en,
      at = [name, width, locale, colorScheme].join(" ");
    const p = await browser.newPage({
      viewport: { width, height },
      locale,
      colorScheme,
      isMobile: true,
      hasTouch: true,
      offline: true,
      reducedMotion: "reduce",
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (/^https?:/.test(r.url())) errors.push("unexpected network");
    });
    p.setDefaultTimeout(5500);
    const shot = async (tag) => {
      if (process.env.POCKET_QA_OUT)
        await p.screenshot({
          path: resolve(process.env.POCKET_QA_OUT, ["waiting", ...at.split(" "), tag].join("-") + ".png"),
        });
    };
    const rows = (list) => p.locator(lists[list].row);
    const number = (n) =>
      p.waitForFunction((n) => document.getElementById("inboxCount").textContent === String(n), n);
    const open = async () => {
      await p.locator("#station .mc-local-footer ~ button", { hasText: say.alerts }).tap();
      await p.locator("#center").waitFor();
    };
    // Out of the list and to the workbench, which was closed when the list was opened from it.
    const back = async () => {
      await p.locator("#centerClose").tap();
      await p.locator("#center").waitFor({ state: "hidden" });
      await p.evaluate(() => document.getElementById("homeInfo").click());
      await p.locator("#station .mc-local-footer").waitFor();
    };
    try {
      // The page and the test speak of the same list.
      await p.addInitScript(() =>
        document.addEventListener("demo-inbox", (e) => (globalThis.library = e.detail)),
      );
      await p.goto(pathToFileURL(demo).href);
      // The workbench.
      await rows("home").first().waitFor();
      const states = [false, false, false, true, true];
      const check = async (list, seen) => {
        const found = await read(p, list);
        assert.deepEqual(
          found.map((r) => r.text),
          say.rows,
          at + " " + list,
        );
        assert.deepEqual(
          found.map((r) => [r.seen, r.grey]),
          seen.map((s) => [s, s]),
          at + " " + list + " seen",
        );
        // Colour and weight say nothing to a screen reader. A word does, out of sight.
        const spoken = await rows(list).evaluateAll((all) =>
          all.map((row) =>
            Array.from(row.querySelectorAll("span:not(:has(*))"), (x) => [x.textContent, x.offsetWidth]),
          ),
        );
        assert.deepEqual(
          spoken,
          seen.map((s) => (s ? [[say.seen, 1]] : [])),
          at + " " + list + " spoken",
        );
        assert.equal(
          await rows(list)
            .and(p.getByRole("button", { name: say.seen, exact: false }))
            .count(),
          seen.filter(Boolean).length,
          at + " " + list + " named",
        );
        assert.deepEqual(await heads(p, list), ["Codex 5"]);
        await fits(p, list, at);
      };
      await check("home", states);
      const tab = p.locator("#station .mc-tabs [data-mode=actions]");
      assert.equal(await tab.textContent(), say.todo + "8", at);
      await rows("home").nth(1).tap();
      await readable(p, "toast", say.answer);
      assert(await p.locator("#station").isVisible(), "a tap opens nothing");
      await shot("home");
      // The answer of its owner waits there already.
      await rows("home").nth(3).tap();
      await readable(p, "toast", say.queued);
      await shot("home-queued");
      await tab.tap();
      assert.equal(await rows("home").count(), 5);
      // In the other language at once, and back.
      const other = say === zh ? en : zh,
        speak = (words) =>
          p.evaluate(
            (id) => document.querySelector(`#languageOptions [data-language=${id}]`).click(),
            words === zh ? "zh" : "en",
          );
      await speak(other);
      assert.deepEqual(await texts(p, "home"), other.rows);
      await speak(say);

      // The pending list, behind all there is to do for OMP.
      await open();
      await rows("pending").first().waitFor();
      await number(8);
      await check("pending", states);
      const groups = await p.locator("#tasksView .inboxHead > span").allTextContents();
      assert.equal(groups.length, 3);
      assert.equal(groups.at(-1), "Codex");
      await rows("pending").first().tap();
      await readable(p, "centerResult", say.answer);
      assert(await p.locator("#center").isVisible(), "a tap opens nothing");
      await shot("pending");
      await rows("pending").nth(3).tap();
      await readable(p, "centerResult", say.queued);
      await shot("pending-queued");
      // It lies over the end of the list, so it goes by itself.
      await p.locator("#centerResult").waitFor({ state: "hidden" });

      await speak(other);
      assert.deepEqual(await texts(p, "pending"), other.rows);
      await speak(say);

      // One tap for all. The number falls at once, the rows stay as they are until the next look.
      const clear = p.locator("#jobList .inboxClear button");
      assert.equal(flat(await clear.innerText()), say.clear);
      await clear.tap();
      await number(2);
      assert.equal(await p.locator("#jobList .inboxClear span").textContent(), say.cleared, at);
      await check("pending", states);
      assert.equal(flat(await clear.innerText()), say.undo);
      await clear.tap();
      await number(8);
      await check("pending", states);
      await clear.tap();
      await number(2);
      // Also the rows that were just cleared change their language.
      await speak(other);
      assert.deepEqual(await texts(p, "pending"), other.rows);
      await speak(say);
      await back();
      await check("home", [true, true, true, true, true]);
      await open();
      await check("pending", [true, true, true, true, true]);
      await shot("seen");
      // A reply that comes in while the list is open: below the others, and none of them moves.
      await p.evaluate(() => {
        const [first, ...rest] = library.waiting;
        library.waiting = [{ ...first, key: first.key.replace(/^0/, "f"), seen: false }, ...rest];
      });
      await p.evaluate(() => document.getElementById("tryUnreadRooms").click());
      await number(3);
      assert.deepEqual(await texts(p, "pending"), [...say.rows, say.rows[0]]);
      await back();
      await open();
      assert.deepEqual(await texts(p, "pending"), say.rows);
      assert.equal((await read(p, "pending"))[0].seen, false);

      // What cannot be read is said in both lists, with and without rows. Who does not watch Codex
      // hears nothing of it.
      const again = async (change, row, head, grey) => {
        await p.evaluate((change) => {
          for (const [key, value] of Object.entries(change))
            if (value === null) delete library[key];
            else library[key] = value;
        }, change);
        const check = async (list, note) => {
          await p.waitForFunction(
            ([row, n]) => document.querySelectorAll(row).length === n,
            [lists[list].row, row],
          );
          assert.deepEqual(await heads(p, list), head, at + " " + list);
          const lines = (await p.locator(note).allTextContents()).filter((x) => x.includes("Codex"));
          assert.deepEqual(lines, grey, at + " " + list);
          await fits(p, list, at);
          if (width === 320 && grey.length) await noted(p, note, at);
        };
        await back();
        await check("home", "#station .mc-content .mc-note");
        await shot("home-" + row + grey.length);
        await open();
        await check("pending", "#pastJobs .file-note");
        await shot("pending-" + row + grey.length);
      };
      await again({ waitingUnreadable: true }, 5, ["Codex 5"], [say.unreadable]);
      await again({ waiting: null }, 0, ["Codex"], [say.unreadable]);
      await again({ waiting: [] }, 0, ["Codex"], [say.unreadable]);
      await again({ waitingUnreadable: null }, 0, [], []);
      await again({ waiting: null }, 0, [], []);
      assert.deepEqual(errors, []);
    } catch (e) {
      await shot("failure");
      throw Error(at, { cause: e });
    } finally {
      await p.close();
    }
  }
  console.log(
    name,
    "PASS rows of every state, their number and sentence, two languages, 320 px, both themes",
  );
}

// The page as it is served, without its program: this test starts that itself.
const html = readFileSync(demo, "utf8");
const page = html
  .slice(0, html.lastIndexOf("<script>"))
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
const home = "https://home.example.test",
  office = "https://office.example.test";
// A part of the page with some of its code replaced: what it would ask over its own encrypted channel is
// made up here. `edits`: the file, what stands there and what stands there instead.
const bundle = (entry, edits) =>
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "-e",
      `const edits = ${JSON.stringify(edits)};
      const built = await Bun.build({
        entrypoints: [${JSON.stringify(entry)}],
        target: "browser",
        plugins: [{ name: "made-up", setup(b) {
          b.onLoad({ filter: /\\/(web|src)\\/(connections|channel)\\.ts$/ }, async ({ path }) => {
            let contents = await Bun.file(path).text();
            for (const [file, from, to] of edits)
              if (path.endsWith(file)) {
                if (contents.split(from).length !== 2) throw Error(from);
                contents = contents.replace(from, () => to);
              }
            return { loader: "ts", contents };
          });
        } }],
      });
      if (!built.success) throw Error("build");
      process.stdout.write(await built.outputs[0].text());`,
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
const boards = [
  "web/connections.ts",
  "export async function readBoard(",
  "export const readBoard = (site: string) => (globalThis as any).boardOf(site);\nexport async function unused(",
];
const js = bundle("web/ui.ts", [boards]);
// The whole page with its connection. It is paired already.
const whole = bundle("web/app.ts", [
  boards,
  [
    "web/connections.ts",
    "export async function restore(",
    "export const restore = async () => (globalThis as any).paired;\nexport async function unusedToo(",
  ],
  [
    "src/channel.ts",
    "export const call = (",
    "export const call = (...all: any[]) => (globalThis as any).computer(...all);\nexport const unused = (",
  ],
]);

async function onHost(browser, name) {
  // `site`: the page of that other computer. A phone that does not show all rows, or a window on a desk.
  async function start({ site = "", version = 31, results = 1, desk = false } = {}) {
    const ctx = await browser.newContext({
      viewport: desk ? { width: 1180, height: 700 } : { width: 320, height: 568 },
      locale: "zh-CN",
      isMobile: !desk,
      hasTouch: !desk,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    const p = await ctx.newPage(),
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(5500);
    await ctx.route("**/*", (route) => {
      const url = route.request().url();
      if (url === home + "/ui.js") return route.fulfill({ contentType: "application/javascript", body: js });
      if (url === home + "/")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: page.replace(
            "<head>",
            '<head><meta name="pocket-sites" content="' +
              encodeURIComponent(JSON.stringify([{ origin: office, name: "书房" }])) +
              '">',
          ),
        });
      if (url.startsWith("blob:")) return route.continue();
      errors.push("unexpected " + url);
      return route.abort();
    });
    await p.addInitScript(([site]) => sessionStorage.setItem("pocket-active-v2", site), [site ? office : ""]);
    await p.clock.install({ time: new Date("2026-12-31T10:00:00") });
    await p.goto(home);
    await p.evaluate(
      async ([version, results]) => {
        const key = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
        const row = (n, seen = false) => ({
          key: key(n),
          source: "codex",
          name: "会话 " + n,
          state: "finished",
          at: Date.now() - n * 60000,
          line: "第 " + n + " 件做完了。",
          seen,
          canReply: false,
        });
        const library = {
          marks: {},
          favorites: [],
          shortcuts: [],
          keepAwake: false,
          awake: false,
          completed: Array.from({ length: results }, (_, i) => ({
            id: "result-" + i,
            ref: "ref-" + i,
            room: "",
            kind: "finished",
            start: Date.now() - 90000,
            at: Date.now() - 60000,
            steps: 2,
            count: 0,
            reply: true,
            unread: true,
          })),
          waiting: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row(n)),
        };
        // The longest a computer sends, and the same without a place to break it.
        Object.assign(library.waiting[1], { name: "核".repeat(24), line: "核".repeat(90), state: "failed" });
        Object.assign(library.waiting[2], { name: "x".repeat(24), line: "x".repeat(90) });
        const card = (name) => ({
          id: name,
          name,
          platform: "darwin",
          version: "0",
          free: 1,
          total: 2,
          sessions: 0,
          background: 0,
          control: true,
          native: false,
          discovery: false,
        });
        const board = (name, waiting) => ({
          host: card(name),
          items: [],
          recoverable: 0,
          alerts: 0,
          waiting,
          ...(waiting === host.other && host.otherUnreadable ? { waitingUnreadable: true } : {}),
        });
        const host = (globalThis.host = {
          sent: [],
          library,
          other: [row(21), row(22, true)],
          refuse: false,
          late: [],
        });
        globalThis.boardOf = async (site) => board(site ? "" : "主机", host.other);
        const { createUI } = await import("/ui.js");
        const ui = createUI(
          async () => {},
          () => {},
          false,
          () => {},
          async (q) => {
            if (q.op === "board") return board("本机", structuredClone(library.waiting));
            if (q.op === "inbox") return { questions: [], projects: [], filenames: {} };
            if (q.op !== "waitingSeen" && q.op !== "organize") throw Error("unavailable");
            host.sent.push(structuredClone(q));
            if (host.slow === q.op) await new Promise((done) => host.late.push(done));
            if (host.refuse === true || host.refuse === q.op) throw Error("epoch");
            if (q.op === "organize") {
              for (const t of library.completed)
                if (q.change.tasks.includes(t.id)) {
                  if (q.change.value) delete t.unread;
                  else t.unread = true;
                }
            } else
              library.waiting = library.waiting.map((w) =>
                // What the menu on the computer has shown stays seen there.
                q.keys.includes(w.key) ? { ...w, seen: w.key === host.menu || (q.seen ?? true) } : w,
              );
            // The computer has done it, and its answer is lost on the way.
            if (host.mute === q.op) throw Error("lost");
            return q.op === "organize"
              ? { library: structuredClone(library) }
              : { waiting: structuredClone(library.waiting) };
          },
        );
        host.lost = ui.lost;
        host.link = ui.taskLink;
        // What the next answer of the computer brings.
        host.poll = () =>
          ui.update(structuredClone(host.rooms ?? []), false, null, {
            version,
            library: structuredClone(library),
            client: { id: "phone", control: true, epoch: 3, connected: 1 },
          });
        host.poll();
      },
      [version, results],
    );
    await p.evaluate(() => document.getElementById("homeInfo").click());
    await p.clock.runFor(100);
    await p.locator("#station .mc-codex").first().waitFor();
    const seconds = (n) => p.clock.runFor(n * 1000);
    const sent = () => p.evaluate(() => host.sent.splice(0));
    const open = async () => {
      await p.locator("#station .mc-local-footer ~ button", { hasText: zh.alerts }).tap();
      await p.locator("#center").waitFor();
      await p.locator("#pastJobs .codexRow").first().waitFor();
    };
    return { p, ctx, errors, seconds, sent, open };
  }
  const key = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const first = [1, 2, 3, 4, 5, 6, 7, 8].map(key);
  // The page is put away, or taken out again.
  const hide = (p, hidden) =>
    p.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  const away = async (p) => {
    await hide(p, true);
    await hide(p, false);
  };
  const told = (messages) => {
    for (const m of messages) assert.deepEqual([m.op, m.epoch, "seen" in m], ["waitingSeen", 3, false]);
    return messages.flatMap((m) => m.keys);
  };
  {
    // What stands in front for three seconds on the workbench, and only that.
    const { p, ctx, errors, seconds, sent, open } = await start();
    await fits(p, "home", name + " longest");
    const row = (n, list = "home") => p.locator(`${lists[list].row}[data-waiting="${key(n)}"]`);
    const show = (n, list) => row(n, list).evaluate((e) => e.scrollIntoView({ block: "center" }));
    await show(1);
    await seconds(2);
    assert.deepEqual(await sent(), [], "a glance");
    await seconds(3);
    const early = told(await sent());
    assert(early.includes(key(1)), "the row in front");
    assert(!early.includes(key(8)), "a row that has to be scrolled to");
    assert.equal(new Set(early).size, early.length);
    const grey = (list) =>
      p
        .locator(lists[list].row)
        .evaluateAll((all) => all.filter((e) => e.dataset.seen === "true").map((e) => e.dataset.waiting));
    // 22 is on the other computer and was grey from the start.
    assert.deepEqual(await grey("home"), [key(22)], "grey while it is open");
    await seconds(20);
    assert.deepEqual(await sent(), [], "told once");
    // The page is put away before the three seconds are over, and comes back later.
    await show(8);
    await seconds(2);
    await hide(p, true);
    await seconds(30);
    assert.deepEqual(await sent(), [], "a page nobody looks at");
    await hide(p, false);
    await seconds(2);
    assert.deepEqual(await sent(), []);
    // Also when it was away for a moment only.
    await away(p);
    await seconds(2);
    assert.deepEqual(await sent(), [], "the three seconds start over");
    // Under another sheet nothing is in front.
    await p.evaluate(() => document.getElementById("info").showModal());
    await seconds(10);
    assert.deepEqual(await sent(), [], "a row under another sheet");
    await p.evaluate(() => document.getElementById("info").close());
    await show(8);
    await seconds(5);
    const late = told(await sent());
    assert(late.includes(key(8)));
    assert(!late.some((k) => early.includes(k)));
    // The pending list goes on from there: grey is what this page has seen.
    await open();
    await fits(p, "pending", name + " longest");
    assert.deepEqual((await grey("pending")).sort(), [...early, ...late].sort());
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // One message for OMP and one for Codex, and the same two for the way back.
    const { p, ctx, errors, seconds, sent, open } = await start();
    await open();
    const bar = p.locator("#jobList .inboxClear button"),
      count = (n) => p.waitForFunction((n) => +document.getElementById("inboxCount").textContent === n, n);
    await count(9);
    const both = (value) => [
      { op: "waitingSeen", epoch: 3, keys: first, seen: value },
      { op: "organize", epoch: 3, change: { kind: "caughtUp", tasks: ["result-0"], asked: [], value } },
    ];
    await bar.tap();
    await count(0);
    assert.deepEqual(await sent(), both(true));
    await bar.tap();
    await count(9);
    assert.deepEqual(await sent(), both(false));
    await seconds(20);
    assert.deepEqual(await sent(), [], "what was taken back stays so while the list is open");
    // A computer that says no: the list says so, and the tap can be repeated.
    await p.evaluate(() => (host.refuse = true));
    await bar.tap();
    await readable(p, "centerResult", "未能保存，请重新连接后核对。");
    assert.equal((await sent()).length, 1);
    await count(9);
    await p.evaluate(() => (host.refuse = false));
    await bar.tap();
    await count(0);
    assert.deepEqual(await sent(), both(true));
    // One half fails, on the way there and on the way back. The next tap says both again.
    await bar.tap();
    await count(9);
    await sent();
    // Also when the line has broken in between, which draws the list anew.
    for (const half of ["waitingSeen", "organize"])
      for (const breaks of [false, true])
        for (const value of [true, false]) {
          await p.evaluate((op) => (host.refuse = op), half);
          await bar.tap();
          await p.waitForFunction(() => !document.querySelector("#jobList .inboxClear button").disabled);
          await seconds(1);
          await sent();
          await p.evaluate((breaks) => {
            host.refuse = false;
            if (breaks) host.lost();
            host.poll();
          }, breaks);
          await bar.tap();
          await count(value ? 0 : 9);
          const says = (await sent()).map((q) => (q.keys ? { ...q, keys: q.keys.toSorted() } : q));
          assert.deepEqual(says, both(value), [half, breaks, value].join(" "));
          assert.equal(await p.locator("#jobList .inboxClear span").count(), Number(value));
        }
    // The computer has done all of it, and only the answer to the last message was lost. Nothing of the
    // tap is new when the line is back: the way back is open, and for all of it.
    await p.evaluate(() => (host.mute = "organize"));
    await bar.tap();
    await p.waitForFunction(() => !document.querySelector("#jobList .inboxClear button").disabled);
    await seconds(1);
    assert.deepEqual(await sent(), both(true), "done, the answer lost");
    await p.evaluate(() => {
      host.mute = "";
      host.lost();
      host.poll();
    });
    await count(0);
    assert.equal(
      await p.locator("#jobList .inboxClear").textContent(),
      "已看 9 项撤销",
      "done, the answer lost",
    );
    await bar.tap();
    await count(9);
    assert.deepEqual(
      (await sent()).map((q) => (q.keys ? { ...q, keys: q.keys.toSorted() } : q)),
      both(false),
      "done, the answer lost: its undo",
    );
    // A slow line, and a second tap before both answers are there.
    for (const half of ["waitingSeen", "organize"]) {
      await p.evaluate((op) => (host.slow = op), half);
      for (let i = 0; i < 2; i++) {
        await p.evaluate(() => document.querySelector("#jobList .inboxClear button").click());
        await seconds(1);
      }
      await p.evaluate(() => {
        host.slow = "";
        for (const done of host.late.splice(0)) done();
      });
      await count(0);
      await seconds(1);
      await sent();
      await bar.tap();
      await count(9);
      assert.deepEqual(await sent(), both(false), "two taps, slow " + half);
    }
    // Looked at again in between: the rows are grey by then, and new again when they are taken back.
    await bar.tap();
    await count(0);
    await away(p);
    await p.evaluate(() => host.poll());
    const seen = async () => (await read(p, "pending")).map((r) => r.seen);
    assert.deepEqual(await seen(), Array(8).fill(true));
    await bar.tap();
    await count(9);
    assert.deepEqual(await seen(), Array(8).fill(false), "taken back");
    assert.equal(flat(await bar.innerText()), zh.clear);
    // One that the menu on the computer has shown is not among those that come back.
    await p.evaluate((key) => (host.menu = key), key(2));
    await bar.tap();
    await count(0);
    await bar.tap();
    await count(8);
    assert.deepEqual(
      await seen(),
      first.map((k) => k === key(2)),
      "as the computer has them",
    );
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // Only Codex has something new.
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 0 });
    await open();
    const bar = p.locator("#jobList .inboxClear button");
    assert.equal(flat(await bar.innerText()), zh.clear);
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").hidden);
    assert.deepEqual(await sent(), [{ op: "waitingSeen", epoch: 3, keys: first, seen: true }]);
    // Seen by the owner and still waiting for him, which is not the same as nothing to do.
    const home = async () => {
      await p.evaluate(() => document.getElementById("homeInfo").click());
      await seconds(3);
      return {
        rows: (await read(p, "home")).map((r) => r.seen),
        done: await p.locator("#station .mc-note", { hasText: "暂时没有待处理的事项" }).count(),
      };
    };
    await p.evaluate(() => (host.other = undefined));
    await p.locator("#centerClose").tap();
    assert.deepEqual(await home(), { rows: Array(8).fill(true), done: 0 });
    // While the computer cannot be reached nothing is shown and nothing is told. Back again, the list
    // counts as opened again.
    await p.evaluate(() => host.lost());
    await seconds(1);
    assert.equal(await p.locator("#station .mc-codex").count(), 0);
    await p.evaluate(() => {
      host.library.waiting = host.library.waiting.slice(0, 2).map((w) => ({ ...w, seen: false }));
      host.poll();
    });
    await seconds(2);
    assert.deepEqual(await sent(), []);
    assert.deepEqual(
      (await read(p, "home")).map((r) => r.seen),
      [false, false],
    );
    await p.evaluate(() => {
      delete host.library.waiting;
      host.poll();
    });
    await p.locator("#station .mc-header button", { has: p.locator('use[href="#shellIcon"]') }).tap();
    assert.deepEqual(await home(), { rows: [], done: 1 });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // The computer goes on while a list is open. What it sends is text, whatever stands in it.
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 0 });
    await p.evaluate(() => (host.other = undefined));
    const markup = { name: "<b>粗</b>", line: "<i>甲</i> &amp; <img src=x>" };
    const add = (n, more) =>
      p.evaluate(
        ([n, more]) => {
          const all = host.library.waiting;
          host.library.waiting = [
            { ...all[0], ...more, key: all[0].key.slice(0, -2) + n, seen: false },
            ...all,
          ];
          host.poll();
        },
        [n, more],
      );
    const back = async () => {
      await away(p);
      await p.evaluate(() => host.poll());
      await seconds(2);
    };
    const names = async (list) => (await texts(p, list)).map((t) => t[0]);
    for (const list of ["home", "pending"]) {
      if (list === "pending") await open();
      const n = list === "home" ? 20 : 30;
      await add(n, markup);
      await seconds(2);
      let all = await texts(p, list);
      assert.deepEqual(
        [all.at(-1)[0], all.at(-1)[2]],
        [markup.name, markup.line],
        list + ": last while it is open",
      );
      // Whoever comes back sees the list as it is then.
      await back();
      all = await texts(p, list);
      assert.deepEqual(
        [all[0][0], all[0][2]],
        [markup.name, markup.line],
        list + ": first when it is looked at again",
      );
      await add(n + 1, { name: "再一件" });
      await seconds(2);
      assert.equal((await names(list)).at(-1), "再一件", list);
    }
    // A report that did not arrive is made again when the owner looks again, and not before.
    await sent();
    await p.evaluate(() => (host.refuse = true));
    await back();
    await seconds(5);
    assert.equal((await sent()).length, 1);
    await p.evaluate(() => (host.refuse = false));
    await seconds(20);
    assert.deepEqual(await sent(), []);
    await back();
    await seconds(5);
    assert.equal((await sent()).length, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // A list that is opened looks at its rows anew, also at one whose report did not arrive. How long a
    // row has waited goes on while the list is open.
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 0 });
    await p.evaluate(() => {
      host.other = undefined;
      host.refuse = true;
      host.library.waiting = host.library.waiting.slice(0, 1);
      host.poll();
    });
    const since = async (list) => (await texts(p, list)).map((t) => t[1]);
    for (const list of ["home", "pending", "home"]) {
      if (list === "pending") await open();
      else {
        await p.evaluate(() => document.getElementById("center").close());
        await p.evaluate(() => document.getElementById("homeInfo").click());
      }
      await seconds(5);
      assert.deepEqual(told(await sent()), [key(1)], list + " is opened");
      const [before] = await since(list);
      await seconds(180);
      assert.deepEqual(await sent(), [], list + " stays open");
      assert.deepEqual(await since(list), [parseInt(before) + 3 + " 分钟"], list);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // A tap on an alert about Codex. What OMP has to say fills more than a screen above its rows, so the
    // list opens at the one that the alert was about.
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 12 });
    await p.evaluate(() => {
      host.look = () => {
        const list = document.getElementById("centerContent"),
          view = list.getBoundingClientRect();
        return {
          top: list.scrollTop,
          end: list.scrollTop + list.clientHeight >= list.scrollHeight - 1,
          results: document.querySelectorAll("#pastJobs .inboxReceipt").length,
          rows: Array.from(document.querySelectorAll("#pastJobs .codexRow"), (row) => {
            const box = row.getBoundingClientRect(),
              [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
            return {
              key: row.dataset.waiting,
              // How far its middle is from that of the list.
              off: y - view.top - view.height / 2,
              whole: box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
              front: row.contains(document.elementFromPoint(x, y)),
              marked: row.classList.contains("located"),
              colour: getComputedStyle(row).backgroundColor,
            };
          }),
        };
      };
    });
    const look = () => p.evaluate(() => host.look()),
      row = (found, n) => found.rows.find((r) => r.key === key(n)),
      marked = (found) => found.rows.filter((r) => r.marked).map((r) => r.key);
    // What stands there as soon as the tap has done its work, before the mark is over. No row has been
    // seen by then: the workbench, where they are too, was open until now.
    const tap = (key) =>
      p.evaluate(async (key) => {
        host.library.waiting = host.library.waiting.map((w) => ({ ...w, seen: false }));
        host.poll();
        host.sent.splice(0);
        host.link(key);
        // This clock is not the one that the test moves.
        const { port1, port2 } = new MessageChannel();
        for (let i = 0; i < 200 && !document.querySelector("#pastJobs .located"); i++)
          await new Promise((done) => {
            port1.onmessage = done;
            port2.postMessage(0);
          });
        return host.look();
      }, key);
    // Opened by hand, the list starts at its top, and nothing of Codex is in sight.
    await open();
    let found = await look();
    assert.deepEqual([found.top, found.results, found.rows.length], [0, 12, 8]);
    assert(!found.rows.some((r) => r.front || r.marked), "the rows are further down");
    await p.evaluate(() => document.getElementById("center").close());
    // The first row has enough below it to stand in the middle. The last one is at the end of the list.
    for (const [n, last, other] of [
      [1, false, 8],
      [8, true, 1],
    ]) {
      const at = name + " an alert about row " + n;
      found = await tap(key(n));
      const { front, whole, off, colour } = row(found, n);
      assert.deepEqual([front, whole, found.end], [true, true, last], at);
      assert(last ? off > 0 : Math.abs(off) <= 1, at + ": " + off);
      assert.deepEqual(marked(found), [key(n)], at);
      assert.notEqual(colour, row(found, other).colour, at + " is marked for the eye too");
      // In front for three seconds: that is how the computer hears of it. The mark is gone by then.
      await seconds(5);
      const later = await look();
      assert.deepEqual(marked(later), [], at + ", later");
      assert(Math.abs(later.top - found.top) <= 1, at + ", later");
      const seen = told(await sent());
      assert.deepEqual([seen.includes(key(n)), seen.includes(key(other))], [true, false], at);
    }
    // What the next answer puts above the row does not push it out of sight.
    const comes = () =>
      p.evaluate(() => {
        const [first] = host.library.completed,
          id = crypto.randomUUID();
        host.library.completed.unshift({ ...first, id, ref: id, unread: true });
        host.poll();
        return host.look();
      });
    found = await tap(key(1));
    let later = await comes();
    assert.equal(later.results, 13);
    assert(later.top > found.top + 20, "one more stands above it");
    assert(Math.abs(row(later, 1).off) <= 1, "the row keeps its place");
    // Once the owner has moved the list himself, it stays where he put it.
    await p.locator(lists.pending.scroll).evaluate((e) => (e.scrollTop -= 90));
    await p.waitForTimeout(100);
    found = await look();
    later = await comes();
    assert.deepEqual([later.results, later.top], [14, found.top], "moved by hand");
    // An alert about a reply that is gone opens the list as ever: at its top, and nothing is marked.
    assert(later.top > 0);
    await p.evaluate((key) => host.link(key), key(99));
    await p.waitForFunction(() => document.getElementById("centerContent").scrollTop === 0);
    found = await look();
    assert.deepEqual([found.rows.length, marked(found)], [8, []], "a reply that is gone");
    // The list is open and shows the projects, where Codex has no rows.
    await p.locator("#inboxModes [data-inbox-mode=projects]").tap();
    await p.waitForFunction(() => !document.querySelector("#pastJobs .codexRow"));
    found = await tap(key(1));
    assert.equal(
      await p.locator("#inboxModes [aria-pressed=true]").getAttribute("data-inbox-mode"),
      "attention",
    );
    assert.deepEqual([row(found, 1)?.front, marked(found)], [true, [key(1)]], "from the projects");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // From a whole day on a wait is told in days, as in the menu, and also when the day is over while the
  // list is open.
  for (const list of ["home", "pending"]) {
    const { p, ctx, errors, seconds, open } = await start({ results: 0 });
    const old = (key) =>
      p.evaluate((key) => {
        const at = (minutes) => Date.now() - minutes * 60000;
        host.other = undefined;
        host.library.waiting = host.library.waiting.slice(0, 3).map((w, i) => ({
          ...w,
          key: key + i,
          at: at([24 * 60 - 2, 2 * 24 * 60, 7 * 24 * 60 - 2][i]),
        }));
        host.poll();
      }, key);
    if (list === "pending") await open();
    await old(key(90).slice(0, -1));
    await away(p);
    await p.evaluate(() => host.poll());
    await seconds(15);
    const since = async () => (await texts(p, list)).map((t) => t[1]);
    assert.deepEqual(await since(), ["23 小时 58 分", "2 天", "6 天"], list);
    await seconds(150);
    assert.deepEqual(await since(), ["1 天", "2 天", "7 天"], list);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // The workbench stays open all day and nobody touches it. One session is one row, also after its
    // fifth reply, and none once it works again.
    const { p, ctx, errors, seconds } = await start({ results: 0 });
    await p.evaluate(() => (host.other = undefined));
    const says = (name) =>
      p.evaluate((name) => {
        const [first] = (host.first ??= host.library.waiting);
        host.library.waiting = name ? [{ ...first, name, key: crypto.randomUUID(), seen: false }] : [];
        host.poll();
      }, name);
    for (const name of ["第二轮", "第三轮", "第四轮"]) {
      await says("");
      await seconds(120);
      await says(name);
      await seconds(120);
    }
    assert.deepEqual(
      (await texts(p, "home")).map((t) => t[0]),
      ["第四轮"],
    );
    await says("");
    await seconds(120);
    assert.deepEqual(await texts(p, "home"), []);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // The same with the pending list: four sessions, sixty replies, four rows. None once all have gone on.
    const { p, ctx, errors, seconds, open } = await start({ results: 0 });
    await open();
    const says = (n) =>
      p.evaluate((n) => {
        const all = host.library.waiting.filter((w) => w.name !== "会话 " + (n % 4));
        host.library.waiting = n
          ? [
              { ...host.row, name: "会话 " + (n % 4), line: "第 " + n + " 轮", key: crypto.randomUUID() },
              ...all,
            ]
          : [];
        host.poll();
      }, n);
    await p.evaluate(() => {
      host.row = host.library.waiting[0];
      host.library.waiting = [];
    });
    for (let n = 1; n <= 60; n++) {
      await says(n);
      await seconds(60);
    }
    assert.deepEqual(
      (await texts(p, "pending")).map((t) => t[2]),
      ["第 60 轮", "第 59 轮", "第 58 轮", "第 57 轮"],
    );
    await says(0);
    await seconds(70);
    assert.deepEqual(await texts(p, "pending"), []);
    assert.deepEqual(await heads(p, "pending"), []);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // A session at work stands below them. Its clock goes on in the drawing that follows the computer,
    // and nothing is drawn when nothing is new.
    const { p, ctx, errors, seconds, open } = await start({ results: 0 });
    await p.evaluate(() => {
      const start = Date.now() - 65000;
      host.other = undefined;
      host.rooms = [
        { id: "work", rows: [], working: true, access: "control", progress: { start, steps: 3 } },
      ];
    });
    await open();
    await p.evaluate(() => host.poll());
    await seconds(20);
    await p.evaluate(() => {
      const past = document.getElementById("pastJobs");
      host.library.waiting = host.library.waiting.slice(1);
      host.poll();
      host.drawn = 0;
      new MutationObserver(() => host.drawn++).observe(past, { childList: true });
    });
    const clocks = new Set();
    for (let i = 0; i < 60; i++) {
      await seconds(1);
      for (const t of await p.locator("#activityEvents time").allTextContents()) clocks.add(t);
    }
    assert.equal((await texts(p, "pending")).length, 7);
    // Sixty seconds, each with its own time: the session at work is there, and never without its clock.
    assert(clocks.size > 30 && !clocks.has(""), "a session at work without its clock");
    assert((await p.evaluate(() => host.drawn)) < 5, "drawn only when something is new");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // For an owner who taps, scrolls or types there, or has just come back, the rows hold still for a
  // minute, and no longer.
  for (const list of ["home", "pending"]) {
    const { p, ctx, errors, seconds, open } = await start({ results: 0 });
    await p.evaluate(() => (host.other = undefined));
    if (list === "pending") await open();
    const main = p.locator(list === "home" ? "#station .mc-main" : lists.pending.scroll),
      names = async () => (await texts(p, list)).map((t) => t[0]);
    let n = 0;
    // The first session works again and finishes once more. `left`: how many still wait.
    const goesOn = (left = 8) =>
      p.evaluate(
        ([name, left]) => {
          const all = (host.eight ??= host.library.waiting);
          host.library.waiting = [
            { ...all[0], name, key: crypto.randomUUID(), seen: false },
            ...all.slice(1, left),
          ];
          host.poll();
          return host.library.waiting.map((w) => w.name);
        },
        ["第 " + ++n + " 次", left],
      );
    for (const [what, act] of [
      ["a tap", () => p.locator(lists[list].row).nth(1).tap()],
      ["a scroll", () => main.evaluate((e) => (e.scrollTop += 60))],
      ["a key", () => p.keyboard.press("Shift")],
      [
        "coming back to the page",
        async () => {
          await away(p);
          await p.evaluate(() => host.poll());
        },
      ],
      // Not by a finger: from a notification, or with a word in the input field.
      [
        "opening it",
        () =>
          p.evaluate((list) => {
            document.getElementById("center").close();
            document.getElementById(list === "home" ? "homeInfo" : "taskInfo").click();
          }, list),
      ],
    ]) {
      await seconds(90);
      const before = await names(),
        at = list + ", " + what;
      assert.equal(before.length, 8, at);
      await act();
      await p.waitForTimeout(100);
      const now = await goesOn();
      await seconds(40);
      assert.deepEqual(await names(), [...before, now[0]], at + ": they hold still");
      // Until the minute is over, and not after that.
      await seconds(12);
      const later = await goesOn();
      await seconds(4);
      assert.deepEqual(await names(), [...before, now[0], later[0]], at + ": all of the minute");
      await seconds(24);
      assert.deepEqual(await names(), later, at + ": a minute later");
    }
    // A shorter list moves by itself when it is drawn. That is no scroll of the owner's, whether the
    // computer says so late or while the rows still hold still.
    for (const after of [90, 20]) {
      await goesOn();
      await seconds(90);
      await main.evaluate((e) => (e.scrollTop = e.scrollHeight));
      await p.waitForTimeout(100);
      const low = await main.evaluate((e) => e.scrollTop);
      await seconds(after);
      await goesOn(2);
      await seconds(after < 60 ? 60 : 15);
      assert((await main.evaluate((e) => e.scrollTop)) < low, list + ": the list has moved");
      await p.waitForTimeout(100);
      const now = await goesOn(2);
      await seconds(15);
      assert.deepEqual(await names(), now, `${list}, ${after} s: drawn anew is not touched`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // While "undo" is on offer the rows hold still, however long nobody touches them. So they do when a
    // tap got through only in part.
    const { p, ctx, errors, seconds, sent, open } = await start();
    await p.evaluate(() => (host.other = undefined));
    await open();
    const bar = p.locator("#jobList .inboxClear button"),
      says = async () => flat(await p.locator("#jobList .inboxClear").innerText()),
      names = async () => (await texts(p, "pending")).map((t) => t[0]),
      number = () => p.locator("#inboxCount").textContent();
    // Its owner writes in the last session, and Codex works. That is nothing new to see.
    const leaves = async () => {
      await p.evaluate(() => {
        host.library.waiting = host.library.waiting.slice(0, -1);
        host.poll();
      });
      await seconds(600);
    };
    const all = await names();
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").hidden);
    await sent();
    await leaves();
    assert.deepEqual([await says(), await names()], ["已看 9 项 撤销", all]);
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").textContent === "8");
    assert.deepEqual(
      (await sent()).map((q) => [q.op, q.keys ?? q.change.tasks]),
      [
        ["waitingSeen", first],
        ["organize", ["result-0"]],
      ],
    );
    assert.deepEqual(await names(), all);
    await seconds(70);
    assert.deepEqual(
      [await says(), await names()],
      [zh.clear, all.slice(0, -1)],
      "taken back, a minute later",
    );
    // OMP does not hear the tap.
    await p.evaluate(() => (host.refuse = "organize"));
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").textContent === "1");
    await seconds(1);
    await leaves();
    assert.deepEqual([await says(), await names()], [zh.clear, all.slice(0, -1)], "in part");
    await p.evaluate(() => (host.refuse = false));
    await sent();
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").hidden);
    assert.deepEqual(
      (await sent()).map((q) => q.op),
      ["waitingSeen", "organize"],
    );
    assert.equal(await says(), "已看 8 项 撤销");
    // Something new ends the offer, as before. Nobody has been there for long, so the list is at once
    // that of the computer again.
    await seconds(120);
    await p.evaluate(() => {
      const [a, ...rest] = host.library.waiting;
      host.library.waiting = [{ ...a, name: "新的一件", key: crypto.randomUUID(), seen: false }, ...rest];
      host.poll();
    });
    await seconds(2);
    assert.deepEqual([await says(), await number()], [zh.clear, "1"]);
    assert.deepEqual(await names(), ["新的一件", ...all.slice(1, -2)]);
    // What was cleared here before is new again when the computer says so.
    await p.evaluate(() => {
      host.library.waiting = host.library.waiting.map((w) => ({ ...w, seen: false }));
      host.poll();
    });
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").hidden);
    assert.equal(await says(), "已看 6 项 撤销");
    // Only OMP has something new, and does not hear the tap. No row of Codex hangs on that.
    await p.evaluate(() => {
      host.library.completed[0].unread = true;
      host.refuse = "organize";
      host.poll();
    });
    await bar.tap();
    await readable(p, "centerResult", "未能保存，请重新连接后核对。");
    const left = await names();
    await leaves();
    assert.deepEqual([await says(), await names()], [zh.clear, left.slice(0, -1)], "only OMP");
    // And when OMP has heard it but its answer was lost: the way back is there once the line is.
    await p.evaluate(() => {
      host.refuse = false;
      host.mute = "organize";
    });
    await sent();
    await bar.tap();
    await p.waitForFunction(() => !document.querySelector("#jobList .inboxClear button").disabled);
    await seconds(1);
    await p.evaluate(() => {
      host.mute = "";
      host.lost();
      host.poll();
    });
    await seconds(1);
    assert.equal(await says(), "已看 1 项 撤销", "only OMP, the answer lost");
    await sent();
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").textContent === "1");
    assert.deepEqual(
      (await sent()).map((q) => [q.op, q.change?.tasks, q.change?.value]),
      [["organize", ["result-0"], false]],
    );
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // The computer never heard the tap. That none of its rows is new says nothing as long as Codex cannot be
  // read there, or as Pocket has just started and has not looked yet.
  for (const gap of ["started", "unreadable"]) {
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 0 });
    await p.evaluate(() => (host.other = undefined));
    await open();
    const bar = p.locator("#jobList .inboxClear button"),
      says = async () => flat((await p.locator("#jobList .inboxClear").allInnerTexts()).join()),
      number = () => p.locator("#inboxCount").textContent();
    await p.evaluate(() => (host.refuse = true));
    await bar.tap();
    await readable(p, "centerResult", "未能保存，请重新连接后核对。");
    await p.evaluate((gap) => {
      const { library } = host;
      host.refuse = false;
      host.kept = library.waiting;
      host.lost();
      if (gap === "started") delete library.waiting;
      else Object.assign(library, { waiting: [], waitingUnreadable: true });
      host.poll();
    }, gap);
    await seconds(1);
    await p.evaluate(() => {
      host.library.waiting = host.kept;
      delete host.library.waitingUnreadable;
      host.poll();
    });
    assert.deepEqual([await says(), await number()], [zh.clear, "8"], gap);
    await sent();
    await bar.tap();
    await p.waitForFunction(() => document.getElementById("inboxCount").hidden);
    assert.deepEqual(await sent(), [{ op: "waitingSeen", epoch: 3, keys: first, seen: true }], gap);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // A session of OMP that asks is among what one tap clears. Refused, it is still open, and so is the tap.
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 0 });
    await p.evaluate(() => {
      host.other = undefined;
      host.library.waiting = [];
      host.rooms = [{ id: "asks", rows: [], access: "control", asks: true, askedAt: Date.now() - 65000 }];
      host.poll();
    });
    await p.locator("#station .mc-local-footer ~ button", { hasText: zh.alerts }).tap();
    const bar = p.locator("#jobList .inboxClear button"),
      says = async () => flat(await p.locator("#jobList .inboxClear").innerText());
    await p.evaluate(() => (host.refuse = "organize"));
    await bar.tap();
    await readable(p, "centerResult", "未能保存，请重新连接后核对。");
    await p.evaluate(() => {
      host.refuse = false;
      host.lost();
      host.poll();
    });
    await seconds(1);
    assert.equal(await says(), zh.clear, "a question");
    assert.equal((await sent()).length, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // Only the answer is lost and the line stays: the rows stand there as they were. What comes later
    // ends the offer, as after any other clearing.
    const { p, ctx, errors, seconds, open } = await start();
    await p.evaluate(() => (host.other = undefined));
    await open();
    const bar = p.locator("#jobList .inboxClear button"),
      says = async () => flat(await p.locator("#jobList .inboxClear").innerText()),
      number = () => p.locator("#inboxCount").textContent();
    await p.evaluate(() => (host.mute = "organize"));
    await bar.tap();
    await readable(p, "centerResult", "未能保存，请重新连接后核对。");
    await p.evaluate(() => {
      host.mute = "";
      host.poll();
    });
    await seconds(1);
    assert.equal(await says(), "已看 9 项 撤销", "the line stays");
    await p.evaluate(() => {
      const [a] = host.library.waiting;
      host.library.waiting = [
        { ...a, name: "新的一件", key: a.key.slice(0, -2) + "77", seen: false },
        ...host.library.waiting,
      ];
      host.poll();
    });
    await seconds(1);
    assert.deepEqual([await says(), await number()], [zh.clear, "1"], "something new");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // Nothing is cut at the larger text sizes either. There is no other place to read a row.
    const { p, ctx, errors, seconds, open } = await start({ results: 0 });
    await p.evaluate(() => {
      const [row] = host.library.waiting,
        day = Date.now() - (24 * 60 - 5) * 60000;
      host.other = undefined;
      host.library.waiting = ["核", "W", "x"].map((c, i) => ({
        ...row,
        key: row.key.slice(0, -1) + i,
        ...{ name: c.repeat(24), line: c.repeat(90), state: "failed", at: day },
      }));
      host.poll();
      document.getElementById("homeInfo").click();
    });
    for (const size of [12, 15, 18]) {
      await p.evaluate((size) => {
        while (document.getElementById("fontSize").textContent !== size + "px")
          document.getElementById("larger").click();
      }, size);
      await seconds(2);
      assert.equal(await p.locator(lists.home.row).count(), 3);
      await fits(p, "home", name + " " + size + " px");
      await open();
      await fits(p, "pending", name + " " + size + " px");
      await p.locator("#centerClose").tap();
      await p.evaluate(() => document.getElementById("homeInfo").click());
      await seconds(1);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // A window on a desk stays in sight while its owner works in another program.
  for (const desk of [true, false]) {
    const { p, ctx, errors, seconds, sent } = await start({ results: 0, desk });
    const focus = (on) =>
      p.evaluate(
        (on) => Object.defineProperty(document, "hasFocus", { configurable: true, value: () => on }),
        on,
      );
    // A pen or a trackpad beside the finger makes no desk of a phone.
    if (!desk)
      await p.evaluate(() => {
        const asks = globalThis.matchMedia.bind(globalThis);
        globalThis.matchMedia = (q) => (q.includes("any-pointer") ? { matches: true } : asks(q));
      });
    await focus(false);
    await seconds(10);
    assert.equal(told(await sent()).includes(key(1)), !desk, "without the focus, desk " + desk);
    await focus(true);
    await seconds(2);
    assert.deepEqual(await sent(), []);
    await seconds(3);
    assert.equal(told(await sent()).includes(key(1)), desk, "with the focus, desk " + desk);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  {
    // The own page also shows what waits on the other computer, by its name, and tells it nothing.
    const { p, ctx, errors, seconds, sent } = await start({ results: 0 });
    assert.deepEqual(await heads(p, "home"), ["Codex · 本机 8", "Codex · 书房 2"]);
    const other = p.locator(`#station .mc-codex[data-waiting="${key(21)}"]`);
    await other.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await seconds(10);
    assert(!told(await sent()).includes(key(21)));
    await other.tap();
    await readable(p, "toast", "请在 书房 上的 Codex 窗口里回复");
    // The sentence stays for as long as in the pending list.
    await seconds(3);
    assert(await p.locator("#toast").isVisible());
    await fits(p, "home", name + " two computers");
    await p.evaluate(() => {
      host.other[0].state = "queued";
      host.otherUnreadable = true;
      document.getElementById("homeInfo").click();
    });
    await seconds(1);
    await other.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await other.tap();
    await readable(p, "toast", "已排队，在 书房 上打开这个会话就会处理");
    assert.deepEqual(
      (await p.locator("#station .mc-content .mc-note").allTextContents()).filter((x) => x.includes("Codex")),
      ["书房 现在读不到 Codex，在那台电脑上运行 ./omp-pocket codex 看原因"],
    );
    await noted(p, "#station .mc-content .mc-note", name + " another computer");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  for (const [what, more] of [
    ["the page of another computer", { site: office }],
    ["a computer that is older", { version: 30 }],
  ]) {
    const { p, ctx, errors, seconds, sent, open } = await start({ results: 0, ...more });
    await seconds(10);
    await open();
    await seconds(10);
    assert.deepEqual(await sent(), [], what);
    assert.equal(await p.locator("#jobList .inboxClear").count(), 0, what);
    assert.equal(await p.locator("#inboxCount").textContent(), "8", what);
    await p.locator("#pastJobs .codexRow").first().tap();
    await readable(p, "centerResult", more.site ? "请在 书房 上的 Codex 窗口里回复" : zh.answer);
    if (more.site) {
      await p.evaluate(() => {
        host.library.waitingUnreadable = true;
        host.poll();
      });
      const why = "书房 现在读不到 Codex，在那台电脑上运行 ./omp-pocket codex 看原因";
      await p.locator("#pastJobs .file-note", { hasText: why }).waitFor();
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log(name, "PASS three seconds in front, one message for each side, nothing for another computer");
}
// What the page says of itself in every question for news: which session was chosen last, and whether
// something of Pocket lies over it. Only the whole page with its connection says that.
async function onChannel(browser, name) {
  // A phone in front of a new computer and of an older one, and a window on a desk.
  for (const [version, desk] of [
    [31, false],
    [30, false],
    [31, true],
  ]) {
    const ctx = await browser.newContext({
        viewport: desk ? { width: 1180, height: 700 } : { width: 390, height: 844 },
        locale: "zh-CN",
        isMobile: !desk,
        hasTouch: !desk,
        reducedMotion: "reduce",
        serviceWorkers: "block",
      }),
      p = await ctx.newPage(),
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(5500);
    await ctx.route("**/*", (route) => {
      const url = route.request().url();
      if (url === home + "/app.js")
        return route.fulfill({ contentType: "application/javascript", body: whole });
      if (url === home + "/")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: page.replace("<head>", '<head><meta name="omp-terminal" content="1">'),
        });
      if (url.startsWith("blob:")) return route.continue();
      errors.push("unexpected " + url);
      return route.abort();
    });
    await p.clock.install({ time: new Date("2026-12-31T10:00:00") });
    // Whether the owner works in this window is what the test says it is.
    await p.addInitScript(() => {
      globalThis.focused = true;
      Object.defineProperty(Document.prototype, "hasFocus", { configurable: true, value: () => focused });
    });
    const focus = (on) =>
      p.evaluate((on) => {
        globalThis.focused = on;
        dispatchEvent(new Event(on ? "focus" : "blur"));
      }, on);
    await p.goto(home);
    await p.evaluate(async (version) => {
      const id = "00000000-0000-4000-8000-000000000001",
        at = Date.now() - 60000;
      const room = {
        id,
        alias: "样本核对",
        info: { kind: "workspace", short: "0a1f23f1", model: "m", provider: "p", yolo: true },
        access: "control",
        expires: at + 86400000,
        rows: [
          { id: id.replace(/1$/, "4"), role: "phone", text: "先看二月的", at: at - 3000 },
          { id: id.replace(/1$/, "5"), role: "assistant", text: "二月的也对。", at: at - 2000 },
          { id: id.replace(/1$/, "2"), role: "phone", text: "核对三月的样本", at: at - 1000 },
          { id: id.replace(/1$/, "3"), role: "assistant", text: "日期都对。", at },
        ],
        ...{ stream: "", pending: null, saved: null, notice: "", lab: false },
        ...{ working: false, waiting: false, stopping: false, tool: false },
      };
      const library = {
        ...{ marks: {}, favorites: [], shortcuts: [], completed: [], waiting: [] },
        ...{ keepAwake: false, awake: false },
      };
      globalThis.syncs = [];
      globalThis.waiters = 0;
      globalThis.paired = { expires: Date.now() + 86400000, delta: true, kid: "k", device: "phone" };
      let revision = 7,
        answer = () => {};
      const state = () => ({
        ...{ revision, rooms: [room], selected: id, version, library, archive: [], desktop: [] },
        ...{ catalogId: "0".repeat(32), activity: [], activityCursor: 0, platform: "Mac" },
        client: { id: "phone", control: true, epoch: 3, connected: 1 },
      });
      // OMP finishes a further reply: the question that waits is answered with it.
      globalThis.arrives = (text) => {
        room.rows.push(
          { id: id.replace(/1$/, "6"), role: "phone", text: "金额呢", at: Date.now() - 1000 },
          { id: id.replace(/1$/, "7"), role: "assistant", text, at: Date.now() },
        );
        revision++;
        answer();
      };
      // A failure is no reply but a word of the session, and a question is asked beside the replies.
      globalThis.turns = (more) => {
        Object.assign(room, more);
        revision++;
        answer();
      };
      globalThis.computer = async (_, q, signal) => {
        if (q.op === "inbox") return { questions: [], projects: [], filenames: {} };
        if (q.op !== "sync") throw Error("unavailable");
        syncs.push(structuredClone(q));
        // Nothing new, so the answer takes its time. A computer may never hear that it was given up, and
        // lets only a few of them wait.
        if (q.since && q.light === undefined) {
          waiters++;
          return new Promise((yes, no) => {
            answer = () => (waiters--, yes(state()));
            signal.addEventListener("abort", () => no(signal.reason));
          });
        }
        return state();
      };
      await import("/app.js");
    }, version);
    const press = (id) => p.evaluate((id) => document.getElementById(id).click(), id),
      shuts = (id) => p.evaluate((id) => document.getElementById(id).close(), id);
    const write = (text) =>
      p.evaluate((text) => {
        const input = document.getElementById("input");
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, text);
    // What it has said since the last time, a moment after something changed.
    const said = async () => {
      await p.clock.runFor(400);
      return p.evaluate(() => syncs.splice(0));
    };
    const says = async (over, what) => {
      const all = await said(),
        last = all.at(-1),
        at = [name, version, what].join(" ");
      // An older computer would refuse the word. It is not asked once more than before either.
      if (version < 31)
        return assert.deepEqual(what === "the conversation" ? all.filter((q) => "over" in q) : all, [], at);
      // At once, not with the end of an answer that may take eight seconds.
      assert(last, at + " says nothing");
      assert.deepEqual(
        [last.focus, last.visible, last.over],
        ["00000000-0000-4000-8000-000000000001", true, over],
        at,
      );
    };
    await says(false, "the conversation");
    if (desk) {
      // A window on a desk stays in sight while its owner works in another program. Nobody reads it then.
      await focus(false);
      await says(true, "another program in front");
      await focus(true);
      await says(false, "back in the window");
      await focus(true);
      assert.deepEqual(await said(), [], name + " nothing changed");
      assert.deepEqual(errors, []);
      await ctx.close();
      continue;
    }
    for (const [what, opens, closes, there, covers = true] of [
      [
        "the workbench",
        () => press("homeInfo"),
        () => p.getByRole("button", { name: "返回终端" }).tap(),
        "#station",
      ],
      ["the settings", () => press("openInfo"), () => shuts("info"), "#info"],
      ["the pending list", () => press("taskInfo"), () => shuts("center"), "#center"],
      ["the sessions", () => press("recentOpen"), () => shuts("recent"), "#recent"],
      [
        "a reply on a page of its own",
        () => press("readerInfo"),
        () => press("readerClose"),
        "#immersive",
        false,
      ],
      ["the list at the side", () => press("openDrawer"), () => press("closeDrawer"), "#drawer.open"],
      ["a file as wide as the page", () => press("refFull"), () => press("refFull"), "#shell.overlay"],
    ]) {
      // A file beside the conversation covers nothing.
      if (there === "#shell.overlay") {
        await press("refToggle");
        await p.locator("#reference").waitFor();
        assert(
          (await said()).every((q) => q.over === (version < 31 ? undefined : false)),
          name + " a file",
        );
      }
      await opens();
      await p.locator(there).waitFor();
      if (!covers) {
        // The owner reads this very conversation there. What is opened over it covers it like the rest.
        const quiet = async (when) =>
          assert.deepEqual(
            (await said()).filter((q) => q.over),
            [],
            [name, version, what, when].join(" "),
          );
        await quiet("is open");
        // Only while it shows the latest reply. With an older one there, a new reply is not on the screen.
        await press("readerPrev");
        await says(true, "an older reply on a page of its own");
        await press("readerNext");
        await says(false, "the latest reply on a page of its own");
        if (version >= 31) {
          // The same when a reply comes while that page is open: it stays on the one that he reads.
          await p.evaluate(() => arrives("金额有两处不对。"));
          await says(true, "a reply that came below the page of the one before");
          assert.equal(await p.locator("#immersive .reader-position").textContent(), "2 / 3");
          await press("readerNext");
          await says(false, "the new reply on a page of its own");
          for (const [what, on, off] of [
            ["a failure", { notice: "模型服务繁忙。" }, { notice: "" }],
            ["a question", { waiting: true }, { waiting: false }],
            // With older messages above it and a draft below it no button changes when the failure comes.
            ["a failure of a long session", { notice: "模型服务繁忙。", earlier: true }, { notice: "" }],
          ]) {
            await write(on.earlier ? "先别动" : "");
            await p.evaluate((earlier) => turns({ earlier }), !!on.earlier);
            await said();
            await p.evaluate((more) => turns(more), on);
            await says(true, what + " below the page of the latest reply");
            // The conversation itself shows it. The page for one reply hides it again.
            await press("readerClose");
            await says(false, what + " in the conversation");
            await press("readerInfo");
            await says(true, what + " below the page again");
            await p.evaluate((more) => turns(more), off);
            await says(false, what + " is over");
          }
          await write("");
          await p.evaluate(() => turns({ earlier: false }));
          await said();
          await p.evaluate(() => (waiters = 1)); // A draft gives up the question that waits.
        }
        await press("openInfo");
        await p.locator("#info[open]").waitFor();
        await says(true, "the settings over " + what);
        await shuts("info");
        await says(false, "only " + what);
        await closes();
        await quiet("is closed");
        continue;
      }
      await says(true, what);
      await closes();
      await says(false, what + " is closed");
    }
    // Nothing changed, and nothing more is asked than before. All of that left one question waiting.
    assert.deepEqual(await said(), []);
    assert.equal(await p.evaluate(() => waiters), 1, name + " " + version);
    // The layout measures itself anew below an open workbench. That uncovers nothing.
    await press("homeInfo");
    await says(true, "the workbench again");
    await p.setViewportSize({ width: 390, height: 700 });
    // It has measured when the page below may be touched again. Only the workbench keeps it covered.
    const inert = () => p.locator("#workspace").evaluate((x) => x.inert);
    for (let i = 0; i < 100 && (await inert()); i++) {
      await p.waitForTimeout(50);
      await p.clock.runFor(50);
    }
    assert.equal(await inert(), false);
    assert.deepEqual(
      (await said()).filter((q) => q.over === false),
      [],
      name + " measured anew",
    );
    await p.getByRole("button", { name: "返回终端" }).tap();
    await says(false, "the workbench is closed again");
    // A phone shows one page at a time. Whether its browser says that it has the focus tells nothing, and
    // a pen or a trackpad beside the finger makes no desk of it.
    await p.evaluate(() => {
      const asks = globalThis.matchMedia.bind(globalThis);
      globalThis.matchMedia = (q) => (q.includes("any-pointer") ? { matches: true } : asks(q));
    });
    await focus(false);
    assert.deepEqual(
      (await said()).filter((q) => q.over),
      [],
      [name, version, "a phone without the focus"].join(" "),
    );
    await focus(true);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log(name, "PASS what lies over a conversation is said at once, and never to an older computer");
}
for (const engine of [webkit, chromium]) {
  // WebKit opens a connection ahead of every page. With this proxy, which is a closed port, that never
  // leaves the computer.
  const browser = await engine.launch({ proxy: { server: "http://127.0.0.1:1" } });
  try {
    await onDemo(browser, engine.name());
    await onHost(browser, engine.name());
    await onChannel(browser, engine.name());
  } finally {
    await browser.close();
  }
}
