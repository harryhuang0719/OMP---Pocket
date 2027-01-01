import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs";
import { join } from "node:path";
import { codexReasons, CodexWatch, readCodexMarker } from "../src/codex.ts";
import { waitingKey } from "../src/waiting-types.ts";
import { hidden, makeCodexHome, snapshot } from "./codex-home.ts";
import { scratchRoot } from "./scratch.mjs";

const now = 1_800_000_000_000;
const second = 1000,
  minute = 60 * second,
  day = 24 * 60 * minute;

// Everything a test made goes away after it, with the process that held a store open.
const after: (() => void)[] = [];
afterEach(() => {
  for (const undo of after.splice(0).reverse()) undo();
});
function folder() {
  const dir = mkdtempSync(join(scratchRoot(), "pocket-codex-"));
  after.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function pocket() {
  const config = join(folder(), "pocket");
  mkdirSync(config, { mode: 0o700 });
  return config;
}

test("the marker names one folder of the owner, and nothing else is taken for it", () => {
  const config = pocket(),
    file = join(config, "codex.json"),
    home = join(folder(), "codex");
  mkdirSync(home, { mode: 0o700 });
  const write = (text: string, mode = 0o600) => {
    rmSync(file, { force: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
  };
  expect(readCodexMarker(config)).toBeUndefined();
  const good = JSON.stringify({ home });
  write(good);
  expect(readCodexMarker(config)).toEqual({ home });
  write(good, 0o644);
  expect(readCodexMarker(config)).toEqual({ home });
  for (const bad of [
    "",
    "not json",
    "null",
    "[]",
    JSON.stringify([home]),
    JSON.stringify({}),
    JSON.stringify({ home: 1 }),
    JSON.stringify({ home, send: true }),
    JSON.stringify({ home: "codex" }),
    JSON.stringify({ home: "~/.codex" }),
    JSON.stringify({ home: join(home, "..") + "/../" + home }),
    JSON.stringify({ home: home + "/../codex" }),
    JSON.stringify({ home: home + "\u0000" }),
    // One byte more than a marker may have.
    good + " ".repeat(4097 - good.length),
  ]) {
    write(bad);
    // Refused as a marker, not only because there is no such folder.
    const { on, reason } = new CodexWatch({ config }).status();
    expect({ bad, marker: readCodexMarker(config), on, reason }).toEqual({
      bad,
      marker: undefined,
      on: true,
      reason: "marker",
    });
  }
  write(good + " ".repeat(4096 - good.length));
  expect(readCodexMarker(config)).toEqual({ home });
  for (const mode of [0o620, 0o602]) {
    write(good, mode);
    expect(readCodexMarker(config)).toBeUndefined();
  }
  // A second name of the file, a link to it, and a folder in its place.
  write(good);
  linkSync(file, join(config, "second"));
  expect(readCodexMarker(config)).toBeUndefined();
  rmSync(join(config, "second"));
  expect(readCodexMarker(config)).toEqual({ home });
  renameSync(file, join(config, "elsewhere"));
  symlinkSync(join(config, "elsewhere"), file);
  expect(readCodexMarker(config)).toBeUndefined();
  rmSync(file);
  mkdirSync(file);
  expect(readCodexMarker(config)).toBeUndefined();
});

test("the folder it names is a real one that only its owner may change", () => {
  const config = pocket(),
    root = folder(),
    home = join(root, "codex");
  const point = (to: string) => writeFileSync(join(config, "codex.json"), JSON.stringify({ home: to }));
  point(home);
  expect(readCodexMarker(config)).toBeUndefined(); // There is none.
  mkdirSync(home, { mode: 0o755 });
  expect(readCodexMarker(config)).toEqual({ home });
  for (const mode of [0o775, 0o757]) {
    chmodSync(home, mode);
    expect(readCodexMarker(config)).toBeUndefined();
  }
  chmodSync(home, 0o700);
  symlinkSync(home, join(root, "linked"));
  point(join(root, "linked"));
  expect(readCodexMarker(config)).toBeUndefined();
  point(join(root, "linked") + "/");
  expect(readCodexMarker(config)).toBeUndefined();
  writeFileSync(join(root, "file"), "");
  point(join(root, "file"));
  expect(readCodexMarker(config)).toBeUndefined();
  // Of root and not of this user.
  point("/usr");
  expect(readCodexMarker(config)).toBeUndefined();
});

// A made-up Codex that Pocket was told of, and a watch with a clock that the test moves.
function codex(o: { live?: boolean; name?: string; send?: boolean; settleMs?: number } = {}) {
  const config = pocket(),
    home = makeCodexHome(folder(), { live: o.live, name: o.name, now });
  after.push(home.close);
  home.on(config, o.send);
  const clock = { now };
  const watch = new CodexWatch({ config, now: () => clock.now, settleMs: o.settleMs });
  const rows = () => {
    const offer = watch.read();
    if ("unreadable" in offer) throw Error(offer.unreadable);
    return offer.candidates;
  };
  return { config, home, clock, watch, rows };
}

test("a finished reply is offered with its session, its name, its line and the time it was finished", () => {
  const { home, rows } = codex();
  const { thread, turn } = home.ended("三处差异已定位，报告在表里。", { at: now - 5 * minute });
  expect(rows()).toEqual([
    {
      key: waitingKey("codex", thread, turn),
      source: "codex",
      name: "账本对账",
      state: "finished",
      at: now - 5 * minute,
      line: "三处差异已定位，报告在表里。",
      // It ties an alert to its session, and stays on this computer.
      session: thread,
    },
  ]);
});

test("only sessions of a person in a terminal are offered", () => {
  const { home, rows } = codex();
  const add = (name: string, o: Parameters<typeof home.thread>[0]) => {
    const thread = home.thread({ name, ...o });
    home.reply(thread, home.turn(thread), "好了。", { at: now - minute });
  };
  add("终端", { source: "vscode" });
  add("旧终端", { source: "cli" });
  add("六天前", { updated: now - 7 * day + minute });
  add("八天前", { updated: now - 7 * day - minute });
  add("程序", { source: "exec", originator: "codex_exec" });
  add("接口", { source: "mcp" });
  add("面板", { originator: "obsidian" });
  add("来历不明", { originator: null });
  add("子代理", { source: '{"subagent":"review"}' });
  add("别的", { source: '{"custom":"atlas"}' });
  add("附属", { parent: crypto.randomUUID() });
  add("归档", { archived: true });
  add("名字当编号", { id: "not-a-uuid" });
  add("选项当编号", { id: "--resume" });
  expect(
    rows()
      .map((c) => c.name)
      .sort(),
  ).toEqual(["六天前", "旧终端", "终端"].sort());
});

test("the newest turn decides, and only one that ended", () => {
  const { home, rows } = codex();
  const states = (list = rows()) => list.map((c) => c.state);
  const at = now - minute;
  const running = home.thread(),
    stopped = home.thread(),
    failed = home.thread();
  for (const thread of [running, stopped, failed])
    home.reply(thread, home.turn(thread), "第一轮好了。", { at: now - 2 * minute });
  expect(states()).toEqual(["finished", "finished", "finished"]);
  home.turn(running);
  home.reply(stopped, home.turn(stopped), "写到一半", { at, status: "interrupted" });
  const last = home.turn(failed);
  home.reply(failed, last, null, { at, status: "failed" });
  expect(rows()).toEqual([
    {
      key: waitingKey("codex", failed, last),
      source: "codex",
      name: "账本对账",
      state: "failed",
      at,
      session: failed,
    },
  ]);
  // An older turn that never got its end, as a server leaves it that was killed, says nothing.
  const stale = home.thread();
  home.turn(stale);
  home.reply(stale, home.turn(stale), "第二轮好了。", { at });
  expect(states().sort()).toEqual(["failed", "finished"]);
  // The highest ordinal is the newest, whatever the clock said.
  const back = home.turn(stale, { at: now - day });
  expect(states()).toEqual(["failed"]);
  home.reply(stale, back, "第三轮好了。", { at: now - day });
  expect(rows().find((c) => c.state === "finished")).toMatchObject({
    key: waitingKey("codex", stale, back),
    at: now - day,
    line: "第三轮好了。",
  });
});

const files = (dir: string) => readdirSync(dir).sort();
const three = ["queue_1.sqlite", "state_5.sqlite", "thread_history_1.sqlite"];
const sided = three.flatMap((file) => [file, file + "-shm", file + "-wal"]);

// Rule 2: Pocket creates, removes and changes no file of Codex. A look that changes a byte, a time
// or a name fails here, and so does one that misses what is only in a side file.
for (const [situation, live] of [
  ["Codex running", true],
  ["a killed Codex", true],
  ["no Codex", false],
] as const)
  test("looking leaves the folder as it is, with " + situation, () => {
    const { config, home, clock, rows } = codex({ live });
    const { turn, thread } = home.ended("三处差异已定位。");
    home.ended(null, { name: "失败的", status: "failed" });
    home.receipt(thread, turn);
    home.queue(home.ended("排着一句。", { name: "排队的" }).thread);
    let dir = home.home;
    if (situation === "a killed Codex") {
      dir = home.killed();
      // The other one is gone as well: nobody has any of these files open.
      home.close();
      writeFileSync(join(config, "codex.json"), JSON.stringify({ home: dir }));
    }
    expect(files(dir)).toEqual(live ? sided : three);
    const before = snapshot(dir);
    for (let n = 0; n < 5; n++) {
      expect(
        rows()
          .map((c) => c.name)
          .sort(),
      ).toEqual(["失败的", "排队的", "账本对账"].sort());
      clock.now += 5 * second;
    }
    expect(snapshot(dir)).toBe(before);
    expect(files(dir)).toEqual(live ? sided : three);
  });

test("what a running Codex writes is there at the next look", () => {
  const { home, rows } = codex({ live: true });
  expect(rows()).toEqual([]);
  const thread = home.thread(),
    turn = home.turn(thread);
  expect(rows()).toEqual([]);
  home.reply(thread, turn, "好了。", { at: now - minute });
  expect(rows()).toHaveLength(1);
  home.turn(thread);
  expect(rows()).toEqual([]);
});

test("a writer in the middle of a change holds nothing up and shows nothing of it", () => {
  const { home, rows } = codex({ live: true });
  home.ended("好了。");
  const db = new Database(join(home.home, "thread_history_1.sqlite"));
  after.push(() => db.close());
  db.run("begin immediate");
  db.run("update thread_turns set status = 'inProgress'");
  expect(rows()).toHaveLength(1);
  db.run("commit");
  expect(rows()).toEqual([]);
});

test("the name of the folder cannot change how a store is opened", () => {
  // Taken as part of the address, "#" cuts it off, "?" and "&" add options and "%31" is another name.
  for (const name of ["a b", "a#b", "a?mode=rwc&immutable=1", "100%31", "账本 对账"])
    for (const live of [true, false]) {
      const { home, rows } = codex({ name, live });
      home.ended("好了。");
      const before = home.snapshot();
      expect({ name, live, found: rows().length }).toEqual({ name, live, found: 1 });
      expect(home.snapshot()).toBe(before);
      expect(files(join(home.home, "..")).filter((file) => file !== "writer-ready")).toEqual([name]);
    }
});

test("a session that goes on by itself does not appear between two turns", () => {
  const { home, clock, rows } = codex();
  const thread = home.thread();
  let turn = home.turn(thread);
  // It was seen at work for a minute. That does not count: it ended only now.
  for (let n = 0; n < 12; n++, clock.now += 5 * second) expect(rows()).toEqual([]);
  for (let round = 0; round < 4; round++) {
    home.reply(thread, turn, `第 ${round} 步好了。`, { at: clock.now });
    for (let n = 0; n < 3; n++, clock.now += 5 * second) expect(rows()).toEqual([]);
    turn = home.turn(thread);
    expect(rows()).toEqual([]);
  }
  // A next turn that ended before anybody looked starts the wait again.
  home.reply(thread, turn, "倒数第二步好了。", { at: clock.now });
  for (let n = 0; n < 3; n++, clock.now += 5 * second) expect(rows()).toEqual([]);
  const last = home.turn(thread);
  home.reply(thread, last, "都好了。", { at: clock.now });
  for (let n = 0; n < 4; n++, clock.now += 5 * second) expect(rows()).toEqual([]);
  expect(rows()).toMatchObject([{ key: waitingKey("codex", thread, last), line: "都好了。" }]);
});

test("what ended before the first look waits only when that was just now", () => {
  const { home, clock, rows } = codex();
  home.ended("早就好了。", { name: "早", at: now - 21 * second });
  home.ended("刚好。", { name: "刚才", at: now - 20 * second });
  const failed = home.ended(null, { name: "失败", at: now - second, status: "failed" });
  const names = () => rows().map((c) => c.name);
  expect(names().sort()).toEqual(["失败", "早"].sort());
  clock.now += 19 * second;
  expect(names()).not.toContain("刚才");
  clock.now += second;
  expect(names().sort()).toEqual(["刚才", "失败", "早"].sort());
  expect(rows().some((c) => c.key === waitingKey("codex", failed.thread, failed.turn))).toBe(true);
});

test("the settle time can be set, and a clock that is put back does not stop it", () => {
  const { home, clock, rows } = codex({ settleMs: 3 * second });
  home.ended("好了。", { at: now });
  expect(rows()).toEqual([]);
  clock.now -= 60 * minute;
  expect(rows()).toEqual([]);
  clock.now += 3 * second;
  expect(rows()).toHaveLength(1);
});

test("what was seen of a session is forgotten when it is no longer looked at", () => {
  const { home, rows, watch } = codex();
  // The one thing that could grow with every session there ever was.
  const kept = () => (watch as unknown as { ended: Map<string, unknown> }).ended.size;
  const { thread } = home.ended("好了。");
  home.ended("也好了。");
  expect(rows()).toHaveLength(2);
  expect(kept()).toBe(2);
  home.run("state_5.sqlite", "update threads set updated_at_ms = ? where id = ?", now - 8 * day, thread);
  expect(rows()).toHaveLength(1);
  expect(kept()).toBe(1);
  home.run("state_5.sqlite", "update threads set archived = 1");
  expect(rows()).toEqual([]);
  expect(kept()).toBe(0);
});

test("the name is the one of the session, cleaned, or none", () => {
  const { home, rows } = codex();
  const named = (name: string | null) => {
    const { thread, turn } = home.ended("好了。", { name });
    return rows().find((c) => c.key === waitingKey("codex", thread, turn))!.name;
  };
  expect(named("账本对账")).toBe("账本对账");
  for (const none of [null, "", "  \n", "sk-proj-abcdefghijklmnop1234", "密码 Tiger26 怎么改"])
    expect({ none, name: named(none) }).toEqual({ none, name: "" });
  const path = named("修 /Users/alex/Clients/Acme/报价.xlsx 的公式");
  expect(path).toContain("报价.xlsx");
  expect(path).not.toMatch(/alex|Acme|\//);
  const long = named("把三个地区的账本逐笔对一遍并且把每一处差异都写成说明发给我看");
  expect([...long].length).toBeLessThanOrEqual(24);
  expect(long).toStartWith("把三个地区的账本");
});

test("a question at the end of the reply is what waits", () => {
  const { home, rows } = codex();
  home.ended("测试全过，三处差异都改了。\n\n要现在发布吗？");
  expect(rows()).toMatchObject([
    { state: "question", line: "测试全过，三处差异都改了。", ask: "要现在发布吗？" },
  ]);
});

test("a line with digits stays here when the owner asked for a secret or the name speaks of one", () => {
  const { home, rows } = codex();
  const said = (text: string, o: { asked?: string | null; name?: string }) => {
    const { thread, turn } = home.ended(text, o);
    const { state, line, ask } = rows().find((c) => c.key === waitingKey("codex", thread, turn))!;
    return { state, line, ask };
  };
  // Without the question nobody can tell, so the same words pass.
  expect(said("是 482137。", { asked: "工单号是多少？" })).toEqual({
    state: "finished",
    line: "是 482137。",
    ask: undefined,
  });
  const none = { state: "finished", line: undefined, ask: undefined } as const;
  expect(said("是 482137。", { asked: "验证码是多少？" })).toEqual(none);
  expect(said("Tiger26 已经设好。", { asked: "随便", name: "重置 WiFi 密码" })).toEqual(none);
  // What has no digits says nothing of it.
  expect(said("已经发到你的邮箱。", { asked: "验证码是多少？" }).line).toBe("已经发到你的邮箱。");
  // A question that has to stay here is still a question.
  expect(said("新的是 Tiger26，可以吗？", { asked: "WiFi 密码改成什么好？" })).toEqual({
    state: "question",
    line: undefined,
    ask: "…",
  });
  expect(said("新的那个可以吗？", { asked: "WiFi 密码改成什么好？" }).ask).toBe("新的那个可以吗？");
  // Each of the two is judged by itself.
  expect(said("两台路由器都查过了。\n\n改成 Tiger26 可以吗？", { asked: "WiFi 密码改成什么好？" })).toEqual({
    state: "question",
    line: "两台路由器都查过了。",
    ask: "…",
  });
});

test("a value that stands under its label in the reply stays here, and the session still waits", () => {
  const { home, rows } = codex();
  for (const text of [
    "弄好了。\n\nBasic auth：\n\n482137",
    "Key:\n\n482137",
    "482137\n\n上面是提取码。",
    "PIN 是\n\nK7Q2",
  ]) {
    const { thread, turn } = home.ended(text),
      row = rows().find((c) => c.key === waitingKey("codex", thread, turn));
    expect({ text, row }).toMatchObject({ text, row: { name: "账本对账", state: "finished" } });
    expect(row).not.toHaveProperty("line");
    expect(JSON.stringify(row)).not.toMatch(/482137|K7Q2/);
  }
});

test("a secret asked for later in the turn, or announced right before the reply, stays here as well", () => {
  const { home, rows } = codex();
  type Item = [type: string, json: unknown, after?: true];
  // What came between the first message and the reply, or after it, in the order it was written.
  const said = (last: string, ...items: Item[]) => {
    const thread = home.thread(),
      turn = home.turn(thread, { asked: "帮我登录后台。", at: now - 2 * minute });
    const add = (after?: true) =>
      items.forEach(([type, json, late], n) => {
        if (late === after) home.item(thread, turn, "item-" + n, type, json);
      });
    add();
    home.reply(thread, turn, last, { at: now - minute });
    add(true);
    const { line, ask } = rows().find((c) => c.key === waitingKey("codex", thread, turn))!;
    return line ?? ask;
  };
  const wrote = (text: string, after?: true): Item => [
      "userMessage",
      { content: [{ type: "text", text }] },
      after,
    ],
    told = (text: string): Item => ["agentMessage", { type: "agentMessage", text, phase: "commentary" }];
  const code = "是 482137。",
    pass = "Tiger26";
  expect(said(code)).toBe(code);
  expect(said(code, wrote("刚收到的验证码是多少？"))).toBeUndefined();
  expect(said(pass, told("临时密码如下："))).toBeUndefined();
  // Every message of the owner counts, wherever it stands, and only the last one of Codex.
  expect(said(code, wrote("刚收到的验证码是多少？"), wrote("快一点。"), told("正在查。"))).toBeUndefined();
  expect(said(code, wrote("刚收到的验证码是多少？", true))).toBeUndefined();
  expect(said(code, wrote("快一点。"), told("正在查。"))).toBe(code);
  expect(said(pass, told("临时密码如下："), told("已经发给你了。"))).toBe(pass);
  expect(said(pass, told("已经登录。"), told("临时密码如下："))).toBeUndefined();
  // What Codex did in between is not what it said.
  const ran: Item = ["commandExecution", { text: "临时密码如下：" }];
  expect(said(pass, told("临时密码如下："), ran)).toBeUndefined();
  expect(said(pass, told("正在查。"), ran)).toBe(pass);
  // What cannot be read may be such a message. An empty one says nothing.
  expect(said(code, ["userMessage", "{"])).toBeUndefined();
  expect(said(code, ["userMessage", { content: [{ type: "image" }] }])).toBeUndefined();
  expect(said(pass, ["agentMessage", "{"])).toBeUndefined();
  expect(said(pass, ["agentMessage", { text: 1 }])).toBeUndefined();
  expect(said(pass, told(""))).toBe(pass);
  // Without digits nothing of a secret is in the line. A question that must stay here is still one.
  expect(said("已经发给你了。", wrote("刚收到的验证码是多少？"), told("临时密码如下："))).toBe(
    "已经发给你了。",
  );
  expect(said("改成 Tiger26 可以吗？", told("临时密码如下："))).toBe("…");
});

test("what the owner wrote is not even read where nothing depends on it", () => {
  const { home, rows } = codex();
  const parse = spyOn(JSON, "parse");
  after.push(() => parse.mockRestore());
  const read = () => {
    parse.mockClear();
    rows();
    return parse.mock.calls.some(([text]) => text.includes(hidden));
  };
  home.ended("已经发到你的邮箱。");
  expect(read()).toBe(false);
  home.ended("是 482137。");
  expect(read()).toBe(true);
});

// The statements a look runs on the messages of the sessions, in their order: what they ask for.
function asking(rows: () => unknown) {
  const real = Database.prototype.prepare,
    asked: string[] = [];
  const prepare = spyOn(Database.prototype, "prepare").mockImplementation(function (
    this: Database,
    sql: string,
  ) {
    const query = real.call(this, sql);
    if (!/^\s*select[^]*\bfrom thread_items\b/.test(sql)) return query;
    const what = /item_id = \?\n? +and item_type/.test(sql)
      ? "reply"
      : /'userMessage'/.test(sql)
        ? "owner"
        : "before";
    for (const name of ["get", "all", "values", "iterate"] as const) {
      const run = query[name] as (...values: unknown[]) => unknown;
      query[name] = ((...values: unknown[]) => {
        asked.push(what);
        return run.apply(query, values);
      }) as never;
    }
    return query;
  } as typeof Database.prototype.prepare);
  after.push(() => prepare.mockRestore());
  return () => {
    asked.length = 0;
    rows();
    return [...asked];
  };
}

test("a turn is judged once, and after that only its reply is read", () => {
  const { home, clock, rows } = codex();
  const run = asking(rows);
  const line = () => rows().map((c) => c.line);
  const { thread } = home.ended("是 482137。", { asked: "工单号是多少？" });
  const all = ["reply", "owner", "before"];
  expect(run()).toEqual(all);
  for (let n = 0; n < 3; n++, clock.now += 5 * second) expect(run()).toEqual(["reply"]);
  expect(line()).toEqual(["是 482137。"]);
  // A new turn of the same session is another matter, whatever was found for the one before.
  const secret = home.turn(thread, { asked: "验证码是多少？" });
  expect(run()).toEqual([]);
  home.reply(thread, secret, "是 482137。", { at: now - minute });
  expect(run()).toEqual(["reply", "owner"]);
  expect(run()).toEqual(["reply"]);
  expect(line()).toEqual([undefined]);
  const last = home.turn(thread, { asked: "工单号是多少？" });
  home.reply(thread, last, "是 482137。", { at: now - minute });
  expect(run()).toEqual(all);
  expect(run()).toEqual(["reply"]);
  expect(line()).toEqual(["是 482137。"]);
  // The name is no part of the turn. It can change at any time, and it is at hand.
  const name = (to: string) => home.run("state_5.sqlite", "update threads set name = ?", to);
  name("重置 WiFi 密码");
  expect(run()).toEqual(["reply"]);
  expect(line()).toEqual([undefined]);
  name("账本对账");
  expect(line()).toEqual(["是 482137。"]);
  // What is not on offer is forgotten, so it is judged once more when it comes back.
  const archived = (is: number) => home.run("state_5.sqlite", "update threads set archived = ?", is);
  archived(1);
  expect(run()).toEqual([]);
  archived(0);
  expect(run()).toEqual(all);
});

test("a failed turn is judged once as well, and one without digits not at all", () => {
  const { home, rows } = codex();
  const run = asking(rows);
  home.ended("是 482137。", { asked: "工单号是多少？", status: "failed" });
  expect(run()).toEqual(["reply", "owner", "before"]);
  expect(run()).toEqual(["reply"]);
  expect(rows()).toMatchObject([{ state: "failed", line: "是 482137。" }]);
  home.ended("好了。", { name: "别的", asked: "验证码是多少？" });
  expect(run()).toEqual(["reply", "reply"]);
});

test("a look that fails forgets nothing of what was judged", () => {
  const { home, rows, watch } = codex();
  const run = asking(rows);
  home.ended("是 482137。", { asked: "工单号是多少？" });
  expect(run()).toEqual(["reply", "owner", "before"]);
  chmodSync(home.home, 0o775);
  expect(reason(watch)).toBe("mode:folder");
  chmodSync(home.home, 0o700);
  expect(run()).toEqual(["reply"]);
});

test("a message of another turn or another session has no say in what stays here", () => {
  const { home, rows } = codex();
  const thread = home.thread(),
    first = home.turn(thread, { asked: "验证码是多少？", at: now - 3 * minute });
  home.reply(thread, first, "临时密码如下：", { at: now - 2 * minute });
  home.ended("好了。", { name: "别的", asked: "WiFi 密码是多少？" });
  const last = home.turn(thread, { asked: "工单号是多少？" });
  // Written down late: it stands behind the first item of the newest turn and is none of it.
  home.item(thread, first, "late", "userMessage", { content: [{ text: "密码也告诉我。" }] });
  home.reply(thread, last, "是 482137。", { at: now - minute });
  expect(
    rows()
      .map((c) => c.line)
      .sort(),
  ).toEqual(["好了。", "是 482137。"].sort());
});

test("when what was asked cannot be read, a line with digits stays here as well", () => {
  const { home, rows } = codex();
  const lines = () => rows().map((c) => c.line);
  const ask = (o: Parameters<typeof home.turn>[1]) => {
    const thread = home.thread(),
      turn = home.turn(thread, o);
    home.reply(thread, turn, "是 482137。", { at: now - minute });
    return { thread, turn };
  };
  // Nobody asked anything: a turn that Codex began by itself.
  ask({ asked: null });
  expect(lines()).toEqual(["是 482137。"]);
  ask({ json: "{" });
  ask({ json: '{"type":"userMessage"}' });
  ask({ json: '{"type":"userMessage","content":"验证码是多少？"}' });
  const { thread, turn } = ask({});
  home.run(
    "thread_history_1.sqlite",
    "delete from thread_items where turn_id = ? and item_type = 'userMessage'",
    turn,
  );
  expect(lines()).toHaveLength(5);
  expect(lines().filter(Boolean)).toEqual(["是 482137。"]);
  expect(rows().some((c) => c.key === waitingKey("codex", thread, turn))).toBe(true);
  // A picture beside the words has no text. The words are read all the same.
  ask({
    json: JSON.stringify({
      content: [{ type: "image" }, { type: "text", text: "帮我看" }, { text: "验证码是多少？" }],
    }),
  });
  ask({ json: JSON.stringify({ content: [{ type: "image" }, { type: "text", text: "工单号是多少？" }] }) });
  ask({ json: JSON.stringify({ content: [{ type: "image" }] }) });
  expect(lines()).toHaveLength(8);
  expect(lines().filter(Boolean)).toEqual(["是 482137。", "是 482137。"]);
});

test("a reply without a text that can be read still waits, without a line", () => {
  const { home, rows } = codex();
  home.ended(null, { name: "没有" });
  home.ended("", { name: "空的" });
  for (const [name, json] of Object.entries({ 坏的: "{", 缺的: "{}", 数字: '{"text":12345}', 空值: "null" }))
    home.ended("", { name, json });
  // The row it names is something else.
  const other = home.ended(null, { name: "别的" });
  home.item(other.thread, other.turn, "thought", "reasoning", { text: "心里想的。" });
  home.run(
    "thread_history_1.sqlite",
    "update thread_turns set final_agent_item_id = 'thought' where turn_id = ?",
    other.turn,
  );
  const list = rows();
  expect(list.map((c) => c.name).sort()).toEqual(
    ["没有", "空的", "坏的", "缺的", "数字", "空值", "别的"].sort(),
  );
  for (const c of list)
    expect(Object.keys(c).sort()).toEqual(["at", "key", "name", "session", "source", "state"]);
});

test("a turn without the time of its end has the best time there is, and settles from the first look", () => {
  const { home, clock, rows } = codex();
  const thread = home.thread({ updated: now - 3 * minute }),
    turn = home.turn(thread, { at: now - 9 * minute });
  home.reply(thread, turn, "好了。", { at: null });
  // When it began says nothing about when it ended. That may have been just now.
  expect(rows()).toEqual([]);
  clock.now += 19 * second;
  expect(rows()).toEqual([]);
  clock.now += second;
  expect(rows()).toMatchObject([{ at: now - 9 * minute }]);
  home.run("thread_history_1.sqlite", "update thread_turns set started_at = null");
  expect(rows()).toMatchObject([{ at: now - 3 * minute }]);
  // The same for one that has neither time when it is seen first.
  const other = home.thread({ name: "另一个", updated: now - 3 * minute });
  home.reply(other, home.turn(other), "好了。", { at: null });
  home.run("thread_history_1.sqlite", "update thread_turns set started_at = null");
  expect(rows()).toHaveLength(1);
  clock.now += 20 * second;
  expect(rows()).toHaveLength(2);
  // A failed one waits for nothing.
  const failed = home.thread({ name: "失败" });
  home.reply(failed, home.turn(failed, { at: now - 9 * minute }), null, { at: null, status: "failed" });
  expect(rows().map((c) => c.state)).toContain("failed");
});

// Taken as it is, one in milliseconds makes old replies new, and a text or a zero hides new ones.
test("a time that is not one of the kind this version knows is a reason, not a date", () => {
  const { home, clock, watch } = codex();
  const ends = "column:thread_turns.completed_at";
  const one = home.ended("好了。", { at: now - 5 * minute });
  const set = (sql: string, turn = one.turn) =>
    home.run("thread_history_1.sqlite", `update thread_turns set ${sql} where turn_id = ?`, turn);
  const seconds = Math.floor((now - 5 * minute) / 1000);
  // Seen for as long as it takes to settle, so that every time in seconds is offered.
  expect(reason(watch)).toBe(1);
  clock.now += 20 * second;
  for (const status of ["completed", "failed"]) {
    set(`status = '${status}'`);
    for (const [what, value, said] of [
      ["milliseconds", "completed_at * 1000", ends],
      ["the first that is too large", "100000000000", ends],
      ["the last that is not", "99999999999", 1],
      ["endless", "9e999", ends],
      ["a text", "datetime(completed_at, 'unixepoch')", ends],
      ["an empty text", "''", ends],
      ["bytes", "x'31'", ends],
      ["zero", "0", ends],
      ["negative", "-1", ends],
      ["seconds", String(seconds), 1],
    ] as const) {
      set("completed_at = " + value);
      expect({ status, what, said: reason(watch) }).toEqual({ status, what, said });
      // Without it the start of the turn stands in, and has to be a time as well.
      if (said !== 1) {
        set(`started_at = completed_at, completed_at = null`);
        expect({ status, what, start: reason(watch) }).toEqual({ status, what, start: ends });
      }
      set(`started_at = ${seconds}, completed_at = ${seconds}`);
    }
  }
  // It is said at once and by status() as well, and goes with the next look that finds times.
  expect(reason(watch)).toBe(1);
  set("completed_at = completed_at * 1000");
  expect(watch.read()).toEqual({ unreadable: ends });
  expect(watch.status()).toMatchObject({ on: true, readable: false, reason: ends, waiting: 0 });
  set(`completed_at = ${seconds}`);
  expect(reason(watch)).toBe(1);
  // Only of the turns that count: an older one, one that was stopped and one at work have no say.
  const next = home.turn(one.thread);
  set("completed_at = 0");
  expect(reason(watch)).toBe(0);
  set("completed_at = 0, status = 'interrupted'", next);
  expect(reason(watch)).toBe(0);
});

test("a state of a turn that this version does not know is not the same as nobody waiting", () => {
  const { home, watch } = codex();
  const { thread, turn } = home.ended("好了。");
  const set = (status: string) =>
    home.run("thread_history_1.sqlite", "update thread_turns set status = ? where turn_id = ?", status, turn);
  for (const [status, said] of [
    ["completed", 1],
    ["failed", 1],
    ["inProgress", 0],
    ["interrupted", 0],
    ["succeeded", "column:thread_turns.status"],
    ["Completed", "column:thread_turns.status"],
    ["", "column:thread_turns.status"],
  ] as const) {
    set(status);
    expect({ status, said: reason(watch) }).toEqual({ status, said });
  }
  // Only the newest turn of a session has a say.
  home.turn(thread);
  expect(reason(watch)).toBe(0);
});

test("the time of a session stands in only when it is one in milliseconds", () => {
  const { home, clock, watch } = codex();
  const { thread } = home.ended("好了。");
  home.run("thread_history_1.sqlite", "update thread_turns set started_at = null, completed_at = null");
  const set = (value: string) =>
    home.run("state_5.sqlite", `update threads set updated_at_ms = ${value} where id = ?`, thread);
  expect(reason(watch)).toBe(0);
  clock.now += 20 * second;
  expect(reason(watch)).toBe(1);
  for (const [value, said] of [
    ["99999999999999", 1],
    ["100000000000000", "column:threads.updated_at_ms"],
    ["9e999", "column:threads.updated_at_ms"],
    ["datetime(updated_at, 'unixepoch')", "column:threads.updated_at_ms"],
  ] as const) {
    set(value);
    expect({ value, said: reason(watch) }).toEqual({ value, said });
  }
  // Where a turn has its own time this one still says which sessions are recent.
  home.run(
    "thread_history_1.sqlite",
    `update thread_turns set completed_at = ${Math.floor(now / 1000) - 60}`,
  );
  expect(reason(watch)).toBe("column:threads.updated_at_ms");
  set(String(now));
  expect(reason(watch)).toBe(1);
  // A clock that is far behind finds the same with a time that is too small, also when that of
  // another session is a good one.
  home.thread();
  clock.now = 5_000;
  home.run("thread_history_1.sqlite", "update thread_turns set completed_at = null, status = 'failed'");
  set("100000000000");
  expect(reason(watch)).toBe("column:threads.updated_at_ms");
  set("100000000001");
  expect(reason(watch)).toBe(1);
});

// It decides which sessions are looked at. In seconds all of them would be long over.
test("a latest time of all sessions that is none in milliseconds is a reason, not an empty list", () => {
  const { home, watch } = codex();
  const why = "column:threads.updated_at_ms";
  home.ended("好了。");
  const other = home.thread({ archived: true });
  const set = (value: string, where = "true") =>
    home.run("state_5.sqlite", `update threads set updated_at_ms = ${value} where ${where}`);
  expect(reason(watch)).toBe(1);
  // It lasts, so it is said at once.
  set("updated_at");
  expect(watch.read()).toEqual({ unreadable: why });
  expect(watch.status()).toMatchObject({ on: true, readable: false, reason: why, waiting: 0 });
  for (const [value, said] of [
    ["100000000000", why],
    ["100000000001", 0],
    [String(now), 1],
    ["99999999999999", 1],
    ["100000000000000", why],
    ["9e999", why],
    ["-1", why],
    ["0", why],
    ["datetime(updated_at, 'unixepoch')", why],
    ["x'31'", why],
    // A session without one is none that is recent.
    ["null", 0],
  ] as const) {
    set(value);
    expect({ value, said: reason(watch) }).toEqual({ value, said });
  }
  // One is enough, whoever wrote it, and one in seconds beside others is only old.
  set(String(now));
  set("'2026-12-31'", `id = '${other}'`);
  expect(reason(watch)).toBe(why);
  set("updated_at", `id = '${other}'`);
  expect(reason(watch)).toBe(1);
  home.run("state_5.sqlite", "delete from threads");
  expect(watch.read()).toEqual({ candidates: [] });
});

test("nothing of a session leaves but its id, its name and what its last reply says", () => {
  const { home, watch } = codex({ send: true });
  const { thread, turn } = home.ended("好了，要发布吗？");
  home.receipt(thread, turn);
  const queued = home.ended("好了。");
  home.queue(queued.thread);
  const failed = home.ended(null, { status: "failed" });
  const named = home.ended("是 482137。", { asked: "验证码是多少？", name: "重置 WiFi 密码" });
  const more = home.thread({ name: "后台" }),
    last = home.turn(more, { asked: `${hidden} 帮我登录。` });
  home.item(more, last, "later", "userMessage", { content: [{ text: `${hidden} 验证码是多少？` }] });
  home.item(more, last, "before", "agentMessage", { text: `${hidden} 临时密码如下：` });
  home.reply(more, last, "是 482137。", { at: now - minute });
  const secrets = [hidden, "482137", "验证码", "WiFi"];
  // The ids are kept for an answer. What was read to judge a line is not kept at all, neither after the
  // look that read it nor after the next one. Only the yes or no stays, and where nothing was asked not
  // even that.
  const held = () => {
    const kept = Bun.inspect(watch, { depth: 9 });
    expect(kept).toContain(thread);
    for (const inside of secrets) expect(kept).not.toContain(inside);
    const { ended } = watch as unknown as { ended: Map<string, object> };
    const judged = [...ended].map(([id, { turn: _, seen: __, ...more }]: [string, any]) => [id, more]);
    expect(Object.fromEntries(judged)).toEqual({
      [thread]: { secret: undefined },
      [queued.thread]: { secret: undefined },
      [failed.thread]: { secret: undefined },
      [named.thread]: { secret: undefined },
      [more]: { secret: true },
    });
  };
  const { home: _, ...status } = watch.status();
  held();
  const offer = watch.read();
  if ("unreadable" in offer) throw Error(offer.unreadable);
  // The thread is the session of its candidate, for this computer alone, and stands nowhere else.
  const threads = [thread, queued.thread, failed.thread, named.thread, more];
  expect(offer.candidates.map((c) => c.session).sort()).toEqual(threads.sort());
  const out = JSON.stringify([offer.candidates.map(({ session: _, ...rest }) => rest), status]);
  held();
  expect(out).toContain("要发布吗？");
  for (const inside of [...secrets, "alex", ...threads, turn, queued.turn, home.home])
    expect(out).not.toContain(inside);
});

test("seen is only what Codex itself says was read in its window", () => {
  const { home, rows } = codex();
  const seen = (published: (turn: string, older: string) => string | null, unread: string | null = null) => {
    const thread = home.thread(),
      older = home.turn(thread);
    home.reply(thread, older, "第一轮好了。", { at: now - 2 * minute });
    const turn = home.turn(thread);
    home.reply(thread, turn, "好了。", { at: now - minute });
    home.receipt(thread, published(turn, older), unread === "older" ? older : unread);
    return rows().find((c) => c.key === waitingKey("codex", thread, turn))!.seen;
  };
  expect(seen((turn) => turn)).toBe(true);
  // Marked unread by hand, not read since an older turn, an older reply read, nothing published.
  expect(seen((turn) => turn, "")).toBeUndefined();
  expect(seen((turn) => turn, "older")).toBeUndefined();
  expect(seen((_, older) => older)).toBeUndefined();
  expect(seen(() => null)).toBeUndefined();
  // Without a row nobody knows.
  const { thread, turn } = home.ended("好了。");
  expect(rows().find((c) => c.key === waitingKey("codex", thread, turn))!.seen).toBeUndefined();
  home.receipt(thread, turn);
  expect(rows().find((c) => c.key === waitingKey("codex", thread, turn))!.seen).toBe(true);
});

test("a message in the queue of Codex makes a session queued, and seen", () => {
  const { home, rows } = codex({ send: true });
  const asking = home.ended("要发布吗？", { name: "在问" }),
    failed = home.ended(null, { name: "失败", status: "failed" });
  home.ended("好了。", { name: "别的" });
  const state = () => Object.fromEntries(rows().map((c) => [c.name, [c.state, c.seen, c.canReply]]));
  const free = { 在问: ["question", undefined, true], 失败: ["failed", undefined, undefined] };
  expect(state()).toEqual({ ...free, 别的: ["finished", undefined, true] } as any);
  home.queue(asking.thread);
  home.queue(asking.thread);
  // It failed after the owner had written: he does not know that yet.
  home.queue(failed.thread);
  expect(state()).toEqual({
    ...free,
    在问: ["queued", true, undefined],
    别的: ["finished", undefined, true],
  } as any);
  expect(rows().find((c) => c.name === "在问")!.ask).toBe("要发布吗？");
  home.taken(asking.thread);
  expect(state()["在问"]).toEqual(["question", undefined, true]);
});

test("a session takes an answer only when sending is switched on by the owner of this computer", () => {
  const { config, home, watch, rows } = codex();
  home.ended("好了。");
  const file = join(config, "codex-send.enabled");
  const can = () => {
    const [{ canReply }] = rows();
    expect(watch.status().send).toBe(canReply === true);
    return canReply;
  };
  const write = (text: string, mode: number) => {
    rmSync(file, { force: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
  };
  expect(can()).toBeUndefined();
  write("", 0o600);
  expect(can()).toBe(true);
  write("1", 0o600);
  expect(can()).toBeUndefined();
  for (const mode of [0o640, 0o604, 0o620, 0o602]) {
    write("", mode);
    expect(can()).toBeUndefined();
  }
  write("", 0o600);
  linkSync(file, join(config, "second"));
  expect(can()).toBeUndefined();
  rmSync(file);
  symlinkSync(join(config, "second"), file);
  expect(can()).toBeUndefined();
  rmSync(file);
  mkdirSync(file, { mode: 0o700 });
  expect(can()).toBeUndefined();
});

const reason = (watch: CodexWatch) => {
  const offer = watch.read();
  return "unreadable" in offer ? offer.unreadable : offer.candidates.length;
};

test("without its marker nothing of Codex is read, and that is not the same as nobody waiting", () => {
  const { config, home, watch } = codex();
  home.ended("好了。");
  const file = join(config, "codex.json");
  expect(reason(watch)).toBe(1);
  rmSync(file);
  expect(reason(watch)).toBe("off");
  expect(watch.status()).toEqual({ on: false, readable: false, reason: "off", waiting: 0, send: false });
  writeFileSync(file, "{}");
  expect(reason(watch)).toBe("marker");
  // Switched on and not usable. Only "off" is the owner's word that nothing of Codex is to be kept.
  expect(watch.status()).toEqual({ on: true, readable: false, reason: "marker", waiting: 0, send: false });
  // Not even the folder is looked at.
  writeFileSync(file, JSON.stringify({ home: home.home, more: 1 }));
  chmodSync(home.home, 0o777);
  expect(reason(watch)).toBe("marker");
  chmodSync(home.home, 0o700);
  rmSync(file);
  home.on(config);
  expect(reason(watch)).toBe(1);
});

test("a folder or a store that is not the owner's alone is not read, and the reason names it", () => {
  const { config, home, watch } = codex({ live: true });
  home.ended("好了。");
  const back = (undo: () => void) => {
    undo();
    expect(reason(watch)).toBe(1);
  };
  expect(reason(watch)).toBe(1);
  chmodSync(home.home, 0o775);
  expect(reason(watch)).toBe("mode:folder");
  expect(watch.status()).toMatchObject({ on: true, home: home.home, readable: false, reason: "mode:folder" });
  back(() => chmodSync(home.home, 0o700));
  const moved = home.home + "-moved";
  renameSync(home.home, moved);
  expect(reason(watch)).toBe("missing:folder");
  symlinkSync(moved, home.home);
  expect(reason(watch)).toBe("link:folder");
  rmSync(home.home);
  writeFileSync(home.home, "");
  expect(reason(watch)).toBe("kind:folder");
  rmSync(home.home);
  back(() => renameSync(moved, home.home));
  for (const file of sided) {
    const path = join(home.home, file),
      aside = join(config, file);
    for (const mode of [0o664, 0o646]) {
      chmodSync(path, mode);
      expect(reason(watch)).toBe("mode:" + file);
    }
    back(() => chmodSync(path, 0o644));
    linkSync(path, aside);
    expect(reason(watch)).toBe("link:" + file);
    back(() => rmSync(aside));
    renameSync(path, aside);
    symlinkSync(aside, path);
    expect(reason(watch)).toBe("link:" + file);
    rmSync(path);
    mkdirSync(path);
    expect(reason(watch)).toBe("kind:" + file);
    rmSync(path, { recursive: true });
    back(() => renameSync(aside, path));
  }
  for (const file of three) {
    const aside = join(config, file);
    renameSync(join(home.home, file), aside);
    expect(reason(watch)).toBe("missing:" + file);
    back(() => renameSync(aside, join(home.home, file)));
  }
  // Of root: a marker can name such a folder, and nothing in it is read.
  writeFileSync(join(config, "codex.json"), JSON.stringify({ home: "/usr" }));
  expect(reason(watch)).toBe("owner:folder");
});

test("a newer store beside the one that is read says that Codex has moved on", () => {
  const { home, watch } = codex();
  home.ended("好了。");
  const put = (file: string) => {
    writeFileSync(join(home.home, file), "");
    const said = reason(watch);
    rmSync(join(home.home, file));
    return said;
  };
  for (const file of ["state_6.sqlite", "state_10.sqlite", "thread_history_2.sqlite", "queue_2.sqlite"])
    expect(put(file)).toBe("newer:" + file);
  // Older ones stay behind, and other names mean nothing.
  for (const file of [
    "state_4.sqlite",
    "thread_history_0.sqlite",
    "state_6.sqlite.bak",
    "my_state_6.sqlite",
    "state_x.sqlite",
    "logs_9.sqlite",
    "goals_7.sqlite",
  ])
    expect({ file, said: put(file) }).toEqual({ file, said: 1 });
  // It says so as well when nothing of the old one is left.
  rmSync(join(home.home, "state_5.sqlite"));
  expect(put("state_6.sqlite")).toBe("newer:state_6.sqlite");
});

test("a column or a table that is gone is named, also when it goes while Codex runs", () => {
  const { home, watch } = codex({ live: true });
  home.ended("好了。");
  expect(reason(watch)).toBe(1);
  for (const [store, table, columns] of [
    [
      "state_5.sqlite",
      "threads",
      "id name archived attached_thread_parent_id originator source updated_at_ms",
    ],
    ["state_5.sqlite", "thread_read_receipts", "thread_id first_unread_turn last_published_turn"],
    [
      "thread_history_1.sqlite",
      "thread_turns",
      "thread_id turn_id rollout_ordinal status started_at completed_at first_user_item_id final_agent_item_id",
    ],
    [
      "thread_history_1.sqlite",
      "thread_items",
      "thread_id turn_id item_id rollout_ordinal item_type item_json",
    ],
    ["queue_1.sqlite", "queued_items", "thread_id"],
  ] as const) {
    for (const column of columns.split(" ")) {
      home.run(store, `alter table ${table} rename column ${column} to moved`);
      expect(reason(watch)).toBe(`column:${table}.${column}`);
      home.run(store, `alter table ${table} rename column moved to ${column}`);
      expect(reason(watch)).toBe(1);
    }
    home.run(store, `alter table ${table} rename to moved`);
    expect(reason(watch)).toBe("table:" + table);
    home.run(store, `alter table moved rename to ${table}`);
    expect(reason(watch)).toBe(1);
  }
});

// The state a store is in for a moment while Codex opens or closes it, and one that stays broken.
for (const [what, said, spoil] of [
  ["only -wal", "side:state_5.sqlite", (dir: string) => rmSync(join(dir, "state_5.sqlite-shm"))],
  ["only -shm", "side:queue_1.sqlite", (dir: string) => rmSync(join(dir, "queue_1.sqlite-wal"))],
  [
    "a store that is no database",
    "failed:thread_history_1.sqlite",
    (dir: string) => writeFileSync(join(dir, "thread_history_1.sqlite"), "not-for-any-list ".repeat(500)),
  ],
] as const)
  test(`a look at ${what} is skipped, and after a minute of those the reason is said`, () => {
    const { config, home, clock, watch } = codex({ live: true });
    home.ended("好了。");
    const point = (dir: string) => writeFileSync(join(config, "codex.json"), JSON.stringify({ home: dir }));
    const good = home.killed("good"),
      bad = home.killed("bad");
    spoil(bad);
    // Nothing was seen before, so there is nothing to go on saying.
    point(bad);
    const first = snapshot(bad);
    expect(reason(watch)).toBe(said);
    expect(watch.status()).toMatchObject({ on: true, readable: false, reason: said, waiting: 0 });
    expect(snapshot(bad)).toBe(first);

    const swap = (from: string, to: string) => {
      renameSync(good, from);
      renameSync(to, good);
    };
    const aside = home.home + "-good";
    point(good);
    const before = watch.read();
    expect(before).toMatchObject({ candidates: [{ line: "好了。" }] });
    const { key } = "candidates" in before ? before.candidates[0] : { key: "" };
    for (let round = 0; round < 2; round++) {
      swap(aside, bad);
      const spoilt = snapshot(good);
      for (let n = 0; n < 12; n++, clock.now += 5 * second) {
        expect(watch.read()).toEqual(before);
        expect(watch.status()).toMatchObject({ readable: true, waiting: 1 });
        expect(watch.thread(key)).toBeDefined();
      }
      expect(watch.read()).toEqual({ unreadable: said });
      expect(watch.status()).toMatchObject({ readable: false, reason: said, waiting: 0 });
      expect(watch.thread(key)).toBeUndefined();
      clock.now += 5 * second;
      expect(watch.read()).toEqual({ unreadable: said });
      expect(snapshot(good)).toBe(spoilt);
      // It heals with the first look that works, and the minute begins anew.
      swap(bad, aside);
      expect(watch.read()).toEqual(before);
    }
  });

// With such a -wal SQLite tries for ten seconds before it gives up, and nothing else of Pocket goes
// on meanwhile. A Codex that is killed between the first bytes and the first change leaves one.
test("a -wal that holds no change yet does not hold Pocket up", () => {
  const { config, home, clock } = codex({ live: true });
  home.queue(home.ended("好了。").thread);
  const dir = home.killed();
  home.close();
  writeFileSync(join(config, "codex.json"), JSON.stringify({ home: dir }));
  const look = () => {
    const from = performance.now(),
      said = reason(new CodexWatch({ config, now: () => clock.now }));
    return { said, slow: performance.now() - from > 1000 };
  };
  expect(look()).toEqual({ said: 1, slow: false });
  for (const file of three) {
    const wal = join(dir, file + "-wal"),
      whole = readFileSync(wal);
    // The shape of a page is a power of two from 512 to 65536.
    const page = (size: number) => {
      const changed = Buffer.from(whole);
      changed.writeUInt32BE(size, 8);
      return changed;
    };
    for (const [what, bytes] of [
      ["only the first bytes", whole.subarray(0, 32)],
      ["not even those", whole.subarray(0, 20)],
      ["something else", Buffer.alloc(8192, "not a change ")],
      ["another beginning", Buffer.concat([Buffer.from([0]), whole.subarray(1)])],
      ["pages of no size", page(0)],
      ["pages of an odd size", page(4095)],
      ["pages that are too large", page(131072)],
    ] as const) {
      writeFileSync(wal, bytes);
      const kept = snapshot(dir);
      expect({ file, what, ...look() }).toEqual({ file, what, said: "side:" + file, slow: false });
      expect(snapshot(dir)).toBe(kept);
    }
    // An empty one says that nothing is in it alone. One from a computer with the other order of bytes
    // is no less of a -wal: SQLite sees at once that its sums are wrong here, and passes it over.
    const swapped = Buffer.from(whole);
    swapped[3] ^= 1;
    // Nor is one with the smallest or the largest page there is, whose sums are wrong here as well.
    for (const [what, bytes] of [
      ["an empty one", Buffer.alloc(0)],
      ["the other order of bytes", swapped],
      ["the smallest page", page(512)],
      ["the largest page", page(65536)],
    ] as const) {
      writeFileSync(wal, bytes);
      const said = file === "queue_1.sqlite" ? 1 : 0;
      expect({ file, what, ...look() }).toEqual({ file, what, said, slow: false });
    }
    writeFileSync(wal, whole);
    expect(look()).toEqual({ said: 1, slow: false });
  }
}, 300_000);

// The files of a killed Codex, which nobody has open, and what somebody without an earlier answer
// says of them. Whatever it says, the folder stays as it is.
function left() {
  const { config, home, clock } = codex({ live: true });
  home.queue(home.ended("好了。").thread);
  const dir = home.killed();
  home.close();
  writeFileSync(join(config, "codex.json"), JSON.stringify({ home: dir }));
  const look = () => {
    const kept = snapshot(dir),
      said = reason(new CodexWatch({ config, now: () => clock.now }));
    expect(snapshot(dir)).toBe(kept);
    return said;
  };
  return { config, clock, dir, look };
}

// SQLite takes it for a store that was deleted and removes the -wal, also on a connection that may
// only read. In there may be the only copy of the latest rows.
test("a store that was cut to nothing keeps what lies beside it", () => {
  const { dir, look } = left();
  for (const file of three) {
    const path = join(dir, file),
      whole = readFileSync(path);
    // The smallest store there can be is one page of 512 bytes.
    for (const [size, said] of [
      [0, "side:" + file],
      [1, "side:" + file],
      [511, "side:" + file],
      [512, "failed:" + file],
      [whole.length, 1],
    ] as const) {
      writeFileSync(path, whole.subarray(0, size));
      expect({ size, said: look() }).toEqual({ size, said });
    }
  }
});

// SQLite gives a side file in which nothing is the rights of its store when it opens it.
test("the rights of a side file stay as they are", () => {
  const { dir, look } = left();
  for (const file of three)
    for (const side of ["-wal", "-shm"]) {
      const path = join(dir, file + side),
        whole = readFileSync(path);
      // The rights of one of the two files were changed while Codex ran.
      chmodSync(path, 0o600);
      expect({ file, side, said: look() }).toEqual({ file, side, said: 1 });
      writeFileSync(path, "");
      expect({ file, side, said: look() }).toEqual({ file, side, said: "side:" + file });
      // With those of its store there is nothing to give it.
      chmodSync(path, 0o644);
      expect({ file, side, said: typeof look() }).toEqual({ file, side, said: "number" });
      writeFileSync(path, whole);
    }
});

test("the rights of an empty side file stay as they are when only those of its owner differ", () => {
  const { dir, look } = left();
  const path = join(dir, "queue_1.sqlite-wal");
  writeFileSync(path, "");
  // His right to write and his right to run. One that he cannot read, this test could not look at.
  for (const mode of [0o444, 0o744]) {
    chmodSync(path, mode);
    expect({ mode, said: look() }).toEqual({ mode, said: "side:queue_1.sqlite" });
  }
});

// SQLite sees what lies beside a store with the first statement and not when it opens the store. All
// that happens before that counts: a -wal that has gone by then is made anew on Linux.
test("what becomes of the files while a store is opened does not lead SQLite astray", () => {
  const { config, clock, dir } = left();
  const open = fs.openSync,
    shut = fs.closeSync;
  for (const file of three)
    for (const [what, change] of [
      ["the store is cut", (path: string) => writeFileSync(path, "")],
      ["the -wal goes", (path: string) => rmSync(path + "-wal")],
      ["both go", (path: string) => [path + "-wal", path + "-shm"].forEach((side) => rmSync(side))],
      ["other rights", (path: string) => [writeFileSync(path + "-wal", ""), chmodSync(path, 0o600)]],
    ] as const) {
      const path = join(dir, file),
        whole = ["", "-wal", "-shm"].map((side) => [path + side, readFileSync(path + side)] as const);
      let begun = false,
        kept = "";
      // When its first bytes have been read.
      const opens = spyOn(fs, "openSync").mockImplementation(((name: string, ...more: [number]) => {
        begun ||= name === path + "-wal";
        return open(name, ...more);
      }) as typeof fs.openSync);
      const closes = spyOn(fs, "closeSync").mockImplementation((fd) => {
        shut(fd);
        if (!begun || kept) return;
        change(path);
        kept = snapshot(dir);
      });
      after.push(
        () => opens.mockRestore(),
        () => closes.mockRestore(),
      );
      const said = reason(new CodexWatch({ config, now: () => clock.now }));
      opens.mockRestore();
      closes.mockRestore();
      expect({ file, what, said }).toEqual({ file, what, said: "side:" + file });
      expect(snapshot(dir)).toBe(kept);
      for (const [name, bytes] of whole) writeFileSync(name, bytes);
      chmodSync(path, 0o644);
    }
});

test("a Codex that is killed during its first change does not hold Pocket up", async () => {
  const sizes: number[] = [];
  // The kill may come too late. What it leaves then is read as ever.
  while (!sizes.includes(32) && sizes.length < 20) {
    const { home, clock, watch } = codex();
    home.ended("好了。");
    expect(reason(watch)).toBe(1);
    sizes.push(await home.cut("thread_history_1.sqlite"));
    const kept = home.snapshot(),
      from = performance.now(),
      first = reason(watch);
    expect(performance.now() - from).toBeLessThan(1000);
    clock.now += minute;
    expect([first, reason(watch)]).toEqual([1, sizes.at(-1) === 32 ? "side:thread_history_1.sqlite" : 1]);
    expect(home.snapshot()).toBe(kept);
  }
  // The moment is as long as the disk takes. Only on a Mac is it known to be long enough.
  if (process.platform === "darwin") expect(sizes).toContain(32);
}, 120_000);

// A look opens some files by itself, every five seconds. A few that stay open each time would leave
// Pocket without any after some hours.
test("a look leaves no file open, whatever it finds", () => {
  const { home, watch } = codex({ live: true });
  home.ended("好了。");
  const open = () => readdirSync("/dev/fd").length,
    looks = (n: number) => {
      const before = open();
      while (n--) watch.read();
      return open() - before;
    };
  expect(reason(watch)).toBe(1);
  expect(looks(20)).toBeLessThan(10);
  // One store is not read because of what its first bytes say.
  writeFileSync(join(home.home, "queue_1.sqlite-wal"), Buffer.alloc(20));
  expect(looks(20)).toBeLessThan(10);
  home.close();
  for (const file of three)
    for (const side of ["-wal", "-shm"]) rmSync(join(home.home, file + side), { force: true });
  expect(reason(watch)).toBe(1);
  expect(looks(20)).toBeLessThan(10);
});

test("a reason goes when what it names is repaired", () => {
  const { home, clock, watch } = codex({ live: true });
  home.ended("好了。");
  expect(reason(watch)).toBe(1);
  chmodSync(home.home, 0o775);
  expect(reason(watch)).toBe("mode:folder");
  // The owner did what it asks for. What comes now is told, not what is over.
  chmodSync(home.home, 0o700);
  const shm = join(home.home, "state_5.sqlite-shm"),
    bytes = readFileSync(shm);
  rmSync(shm);
  expect(reason(watch)).toBe("side:state_5.sqlite");
  expect(watch.status()).toMatchObject({ readable: false, reason: "side:state_5.sqlite" });
  // Nor does one that may pass outlast another.
  writeFileSync(shm, bytes);
  rmSync(join(home.home, "queue_1.sqlite-shm"));
  clock.now += 5 * second;
  expect(reason(watch)).toBe("side:queue_1.sqlite");
});

test("a clock that is put back does not keep an old answer for longer than a minute", () => {
  const { home, clock, watch } = codex({ live: true });
  home.ended("好了。");
  expect(reason(watch)).toBe(1);
  rmSync(join(home.home, "state_5.sqlite-shm"));
  expect(reason(watch)).toBe(1);
  clock.now -= 60 * minute;
  expect(reason(watch)).toBe(1);
  clock.now += minute;
  expect(reason(watch)).toBe("side:state_5.sqlite");
});

// Only in WAL mode do the side files say whether somebody has a store open.
test("a store that is not in WAL mode is not read as one that nobody changes", () => {
  const { home, watch } = codex();
  for (let n = 0; n < 12; n++) home.ended("好了。", { name: "第" + n });
  const store = "thread_history_1.sqlite",
    db = new Database(join(home.home, store));
  after.push(() => db.close());
  const bare = () => {
    for (const side of ["-wal", "-shm"]) rmSync(join(home.home, store + side), { force: true });
  };
  db.run("pragma journal_mode = delete");
  bare();
  // More than its memory may hold, so that a part of it is in the file before it is committed.
  db.run("pragma cache_size = 2");
  db.run("pragma cache_spill = 1");
  db.run("begin immediate");
  db.run("update thread_turns set status = 'inProgress'");
  db.run(`update thread_items set item_json = '${"y".repeat(9000)}'`);
  const before = home.snapshot();
  expect(watch.read()).toEqual({ unreadable: "side:" + store });
  expect(home.snapshot()).toBe(before);
  db.run("rollback");
  expect(watch.read()).toEqual({ unreadable: "side:" + store });
  db.run("pragma journal_mode = wal");
  db.close();
  bare();
  expect(reason(watch)).toBe(12);
});

test("a store with a journal beside it, or of which nothing can be told, is not read either", () => {
  const { config, home, clock, watch } = codex();
  home.ended("好了。");
  // One without an earlier answer to go on with.
  const fresh = () => reason(new CodexWatch({ config, now: () => clock.now }));
  for (const file of three) {
    const path = join(home.home, file),
      whole = readFileSync(path);
    expect(reason(watch)).toBe(1);
    writeFileSync(path + "-journal", "");
    expect(fresh()).toBe("side:" + file);
    rmSync(path + "-journal");
    expect(fresh()).toBe(1);
    // Either of the two bytes, and a store in the moment it is made.
    for (const at of [18, 19]) {
      const other = Buffer.from(whole);
      other[at] = 1;
      writeFileSync(path, other);
      expect(fresh()).toBe("side:" + file);
    }
    writeFileSync(path, "");
    expect(fresh()).toBe("side:" + file);
    writeFileSync(path, whole);
    // Like everything that may pass it changes nothing for a minute.
    writeFileSync(path + "-journal", "");
    expect(reason(watch)).toBe(1);
    rmSync(path + "-journal");
  }
});

// A net for what nobody thought of. One look that SQLite holds up stops everything Pocket does.
// `took`: how long the next look seems to take. `opened`: how many stores were opened so far.
function timed(o: { live?: boolean } = {}) {
  const { config, home, clock } = codex(o);
  const time = { took: 0, opened: 0, ms: 0, meanwhile: () => {} };
  const real = Database.prototype.close,
    open = fs.openSync;
  const close = spyOn(Database.prototype, "close").mockImplementation(function (this: Database) {
    if (this.filename.startsWith("file:")) {
      time.opened++;
      time.ms += time.took;
      time.took = 0;
      time.meanwhile();
      time.meanwhile = () => {};
    }
    return real.call(this);
  });
  after.push(() => close.mockRestore());
  // The first bytes of a file are read without SQLite.
  const files = spyOn(fs, "openSync").mockImplementation(((path: string, ...more: [number]) => {
    if (path.startsWith(join(home.home, ".."))) time.opened++;
    return open(path, ...more);
  }) as typeof fs.openSync);
  after.push(() => files.mockRestore());
  const watch = new CodexWatch({ config, now: () => clock.now, tick: () => time.ms });
  // What one more look says, and whether it opened anything.
  const next = (took = 0) => {
    const before = time.opened;
    time.took = took;
    return [reason(watch), time.opened > before];
  };
  return { config, home, clock, time, watch, next };
}

test("after a look that took too long no store is opened while the files are as they were", () => {
  const { home, clock, time, watch, next } = timed({ live: true });
  const { thread, turn } = home.ended("好了。");
  const key = waitingKey("codex", thread, turn);
  const found = watch.read();
  expect(found).toMatchObject({ candidates: [{ key, line: "好了。" }] });
  expect(next(2000)).toEqual([1, true]);
  expect(next()).toEqual([1, true]);
  // The next one is not made. The files are the same, so what this one found still holds.
  expect(next(2001)).toEqual([1, true]);
  const opened = time.opened,
    before = home.snapshot();
  for (let n = 0; n < 5; n++, clock.now += 5 * second) {
    expect(watch.read()).toEqual(found);
    expect(watch.status()).toEqual({ on: true, home: home.home, readable: true, waiting: 1, send: false });
    expect(watch.thread(key)).toEqual({ thread, turn });
  }
  expect(time.opened).toBe(opened);
  expect(home.snapshot()).toBe(before);
  // Codex wrote something.
  home.ended("也好了。");
  expect(next()).toEqual([2, true]);
  expect(next()).toEqual([2, true]);
});

test("a turn that had just ended before a slow look does not wait until something else changes", () => {
  const { home, clock, next } = timed({ live: true });
  const thread = home.thread({ updated: now - 2 * minute });
  home.reply(thread, home.turn(thread), "好了。", { at: now - 5 * second });
  // That nobody waits holds as well, but only until that turn has settled. No file tells when.
  expect(next(5000)).toEqual([0, true]);
  clock.now += 20 * second - 1;
  expect(next()).toEqual([0, false]);
  clock.now += 1;
  expect(next(5000)).toEqual([1, true]);
  // With nothing left out it is ten minutes again.
  clock.now += 10 * minute - 1;
  expect(next()).toEqual([1, false]);
  // The same with sessions beside it, whichever is looked at first, that have settled.
  home.reply(thread, home.turn(thread), "又好了。", { at: clock.now });
  for (const updated of [now - minute, now - 3 * minute]) {
    const other = home.thread({ updated });
    home.reply(other, home.turn(other), "好了。", { at: now - minute });
  }
  expect(next(5000)).toEqual([2, true]);
  clock.now += 20 * second;
  expect(next()).toEqual([3, true]);
});

test("a list that stands follows the switch for sending", () => {
  const { config, home, watch, next } = timed({ live: true });
  home.ended("好了。");
  const can = () => {
    const offer = watch.read();
    return "candidates" in offer && offer.candidates[0].canReply;
  };
  expect(next(5000)).toEqual([1, true]);
  expect(can()).toBeUndefined();
  home.on(config, true);
  expect(next(5000)).toEqual([1, true]);
  expect(can()).toBe(true);
  rmSync(join(config, "codex-send.enabled"));
  expect(can()).toBeUndefined();
});

test("a change of any of the files, or ten minutes, allows a slow look once more", () => {
  const { config, home, clock, next } = timed({ live: true });
  home.ended("好了。");
  // Of a killed Codex: nobody has these files open, and they can be exchanged one by one.
  const dir = home.killed();
  home.close();
  writeFileSync(join(config, "codex.json"), JSON.stringify({ home: dir }));
  const slow = () => {
    expect(next(5000)).toEqual([1, true]);
    expect(next()).toEqual([1, false]);
  };
  for (const file of sided) {
    const path = join(dir, file),
      whole = readFileSync(path);
    // The same bytes at another time, then in another file. Only the time tells of the first, see atStatement().
    slow();
    Bun.sleepSync(25);
    writeFileSync(path, whole);
    expect({ file, next: next() }).toEqual({ file, next: [1, true] });
    slow();
    writeFileSync(path + ".aside", whole);
    renameSync(path + ".aside", path);
    expect({ file, next: next() }).toEqual({ file, next: [1, true] });
  }
  // Each of the three things that are noted of a file counts by itself.
  const real = fs.lstatSync;
  for (const file of sided)
    for (const what of ["ino", "size", "ctimeMs"] as const) {
      slow();
      const other = spyOn(fs, "lstatSync").mockImplementation(((path: string, o?: object) => {
        const s = (real as any)(path, o);
        if (path === join(dir, file)) s[what] += 1;
        return s;
      }) as typeof fs.lstatSync);
      after.push(() => other.mockRestore());
      expect({ file, what, next: next() }).toEqual({ file, what, next: [1, true] });
      other.mockRestore();
    }
  // One that goes and one that comes.
  slow();
  const shm = join(dir, "queue_1.sqlite-shm");
  renameSync(shm, shm + ".aside");
  // A look was made: after the minute in which that may pass it is said.
  expect(next()).toEqual([1, false]);
  clock.now += minute;
  expect(next()).toEqual(["side:queue_1.sqlite", false]);
  renameSync(shm + ".aside", shm);
  expect(next()).toEqual([1, true]);

  slow();
  clock.now += 10 * minute - 1;
  expect(next()).toEqual([1, false]);
  clock.now += 1;
  // Slow again: ten minutes more.
  slow();
  clock.now += 10 * minute - 1;
  expect(next()).toEqual([1, false]);
  // A clock that is put back makes it no longer than that.
  clock.now -= 60 * minute;
  expect(next()).toEqual([1, false]);
  clock.now += 10 * minute;
  expect(next()[1]).toBe(true);
});

test("what Codex writes during a slow look is not missed", () => {
  const { home, time, next } = timed({ live: true });
  home.ended("好了。");
  time.meanwhile = () => home.ended("也好了。");
  // The queue, which is the first of the three, was held up. The new session is in the other two.
  expect(next(5000)).toEqual([2, true]);
  expect(next()).toEqual([2, true]);
});

test("a slow look that failed is not made again either, and switching off and on makes a new one", () => {
  const { config, home, clock, watch, next } = timed({ live: true });
  const { thread, turn } = home.ended("好了。");
  // One that is left out, for which a look that succeeds would be made again soon.
  home.ended("刚好。", { at: now });
  expect(next()).toEqual([1, true]);
  const store = join(home.home, "thread_history_1.sqlite"),
    whole = readFileSync(store);
  writeFileSync(store, "no database ".repeat(500));
  clock.now += 5 * second;
  // It failed in passing, so the list stays for now, but not for the minute it would have had.
  expect(next(10_500)).toEqual([1, true]);
  const from = clock.now;
  for (const passed of [0, 5 * second, minute, 10 * minute - 1]) {
    clock.now = from + passed;
    expect({ passed, next: next() }).toEqual({ passed, next: ["slow", false] });
    expect(watch.status()).toMatchObject({ on: true, readable: false, reason: "slow", waiting: 0 });
    expect(watch.thread(waitingKey("codex", thread, turn))).toBeUndefined();
  }
  expect(codexReasons).toContain("slow");
  // It is made once more after ten minutes, and fails as long as the store is broken.
  clock.now = from + 10 * minute;
  expect(next(10_500)).toEqual(["failed:thread_history_1.sqlite", true]);
  expect(next()).toEqual(["slow", false]);
  rmSync(join(config, "codex.json"));
  expect(next()).toEqual(["off", false]);
  home.on(config);
  expect(next()).toEqual(["failed:thread_history_1.sqlite", true]);
  writeFileSync(store, whole);
  expect(next(2001)).toEqual([2, true]);
  expect(next()).toEqual([2, false]);
  // Another folder is another matter.
  const other = makeCodexHome(folder(), { now });
  other.ended("好了。");
  other.on(config);
  expect(next()).toEqual([1, true]);
});

// One process of Codex was stopped with a lock in its hand, and another one goes on writing. Every look
// takes ten seconds then, and Pocket stands still that long.
test("after a slow look that failed the next one waits twenty times as long, ten minutes at most, whatever Codex writes", () => {
  const { home, clock, time, next } = timed({ live: true });
  home.ended("好了。");
  expect(next()).toEqual([1, true]);
  const store = join(home.home, "thread_history_1.sqlite"),
    whole = readFileSync(store);
  writeFileSync(store, "no database ".repeat(500));
  const failed = "failed:thread_history_1.sqlite";
  let first = true;
  for (const took of [2001, 10_500, 40_000]) {
    // It takes its time by both clocks, and the wait begins at its end.
    time.meanwhile = () => void (clock.now += took);
    // The first one keeps the list from before, and looks again when the minute for that is over.
    expect({ took, next: next(took) }).toEqual({ took, next: [first ? 1 : failed, true] });
    first = false;
    // The owner is told that Pocket tries again within ten minutes.
    const from = clock.now,
      wait = Math.min(20 * took, 10 * minute);
    for (let passed = 0; passed < wait; passed += 5 * second) {
      clock.now = from + passed;
      home.run("queue_1.sqlite", "pragma user_version = " + passed);
      expect({ took, passed, next: next() }).toEqual({ took, passed, next: ["slow", false] });
    }
    clock.now = from + wait - 1;
    expect(next()).toEqual(["slow", false]);
    clock.now = from + wait;
  }
  writeFileSync(store, whole);
  expect(next(5000)).toEqual([1, true]);
  // One that took long and found something is made again as soon as a file changes, as ever.
  expect(next()).toEqual([1, false]);
  home.ended("也好了。");
  expect(next()).toEqual([2, true]);
});

test("a look is timed by a clock that nobody sets", () => {
  const { config, home, clock } = codex();
  writeFileSync(join(home.home, "queue_1.sqlite"), "no database ".repeat(500));
  const watch = new CodexWatch({ config, now: () => clock.now });
  let ms = 0;
  const passed = spyOn(performance, "now").mockImplementation(() => (ms += 2001));
  after.push(() => passed.mockRestore());
  const first = reason(watch);
  passed.mockRestore();
  expect(first).toBe("side:queue_1.sqlite");
  expect(reason(watch)).toBe("slow");
});

test("a Codex that starts during a look makes it a skipped one", () => {
  const { home, watch } = codex();
  home.ended("好了。");
  const before = watch.read();
  expect(before).toMatchObject({ candidates: [{ line: "好了。" }] });
  home.ended("第二个也好了。");
  // Between opening and reading: the store was opened as one that nobody changes.
  const prepare = spyOn(Database.prototype, "prepare").mockImplementationOnce(function (this: Database, sql) {
    writeFileSync(join(home.home, "queue_1.sqlite-wal"), "");
    writeFileSync(join(home.home, "queue_1.sqlite-shm"), "");
    prepare.mockRestore();
    return this.prepare(sql as string);
  } as typeof Database.prototype.prepare);
  after.push(() => prepare.mockRestore());
  expect(watch.read()).toEqual(before);
  for (const side of ["-wal", "-shm"]) rmSync(join(home.home, "queue_1.sqlite" + side));
  const now = watch.read();
  expect("candidates" in now && now.candidates.length).toBe(2);
});

test("no statement of a look walks through a table", () => {
  const { home, rows } = codex();
  home.ended("是 482137。", { asked: "工单号是多少？" });
  const real = Database.prototype.prepare,
    plans: string[] = [];
  const prepare = spyOn(Database.prototype, "prepare").mockImplementation(function (
    this: Database,
    sql: string,
  ) {
    if (/^\s*select/.test(sql)) {
      const plan = real.call(this, "explain query plan " + sql);
      // Only what is walked and by which index: the rest is worded by each SQLite in its own way.
      for (const { detail } of plan.all() as { detail: string }[])
        plans.push(...(/^(?:SCAN|SEARCH) .*?(?= \(|$)/.exec(detail) ?? []));
      plan.finalize();
    }
    return real.call(this, sql);
  } as typeof Database.prototype.prepare);
  after.push(() => prepare.mockRestore());
  expect(rows()).toMatchObject([{ line: "是 482137。" }]);
  expect(plans).toEqual([
    // The queue is short, and every message in it counts.
    "SCAN queued_items USING COVERING INDEX queued_items_thread_order_idx",
    // The latest time of all sessions comes from this index alone. Its plan has the same words
    // whether one entry is read or all of them, and the table is not touched either way.
    "SEARCH threads USING COVERING INDEX idx_threads_updated_at_ms",
    "SEARCH t USING INDEX idx_threads_updated_at_ms",
    "SEARCH r USING INDEX sqlite_autoindex_thread_read_receipts_1",
    "SEARCH thread_turns USING INDEX idx_thread_turns_page",
    "SEARCH thread_items USING INDEX sqlite_autoindex_thread_items_1",
    // Not one that leads past everything the tools of a long turn put out.
    "SEARCH thread_items USING INDEX idx_thread_items_user_messages",
    "SEARCH thread_items USING COVERING INDEX idx_thread_items_by_turn_page",
    "SEARCH thread_items USING INDEX idx_thread_items_by_turn_page",
    "SEARCH thread_items USING INDEX sqlite_autoindex_thread_items_1",
  ]);
});

test("a key leads back to its session only while that waits", () => {
  const { config, home, watch } = codex();
  const { thread, turn } = home.ended("好了。");
  const key = waitingKey("codex", thread, turn);
  expect(watch.thread(key)).toBeUndefined(); // Nobody has looked.
  watch.read();
  expect(watch.thread(key)).toEqual({ thread, turn });
  for (const none of ["", thread, turn, waitingKey("codex", turn, thread), "toString", "__proto__"])
    expect(watch.thread(none)).toBeUndefined();
  const next = home.turn(thread);
  watch.read();
  expect(watch.thread(key)).toBeUndefined();
  home.reply(thread, next, "又好了。", { at: now - minute });
  watch.read();
  expect(watch.thread(key)).toBeUndefined();
  expect(watch.thread(waitingKey("codex", thread, next))).toEqual({ thread, turn: next });
  rmSync(join(config, "codex.json"));
  watch.read();
  expect(watch.thread(waitingKey("codex", thread, next))).toBeUndefined();
});

test("the state is told without a look before, and follows the marker", () => {
  const { config, home, watch } = codex({ send: true });
  home.ended("好了。");
  home.ended("也好了。");
  expect(watch.status()).toEqual({ on: true, home: home.home, readable: true, waiting: 2, send: true });
  const other = makeCodexHome(folder(), { now });
  other.on(config);
  other.ended("只有一个。");
  expect(watch.status()).toEqual({ on: true, home: other.home, readable: true, waiting: 1, send: true });
  rmSync(join(config, "codex.json"));
  expect(watch.status()).toEqual({ on: false, readable: false, reason: "off", waiting: 0, send: true });
});

test("another folder starts anew: nothing of the one before is said for it", () => {
  const { config, home, watch } = codex();
  const { thread, turn } = home.ended("好了。");
  expect(reason(watch)).toBe(1);
  const other = makeCodexHome(folder(), { now, live: true });
  after.push(other.close);
  other.on(config);
  rmSync(join(other.home, "state_5.sqlite-wal"));
  // A skipped look has no earlier answer to fall back on.
  expect(reason(watch)).toBe("side:state_5.sqlite");
  expect(watch.thread(waitingKey("codex", thread, turn))).toBeUndefined();
  // Nor has one after it was switched off and on again.
  rmSync(join(config, "codex.json"));
  expect(reason(watch)).toBe("off");
  other.on(config);
  expect(reason(watch)).toBe("side:state_5.sqlite");
});

test("a reason is never a text of the system or of a store", () => {
  // The system names the whole path when it may not even look.
  const config = join(pocket(), "codex.json");
  writeFileSync(config, "");
  const watch = new CodexWatch({ config: join(config, "inside"), now: () => now });
  expect(watch.status()).toMatchObject({ on: true, readable: false, reason: "marker" });
  expect(watch.read()).toEqual({ unreadable: "marker" });
  const { config: folder, home, watch: other } = codex();
  home.ended("好了。");
  expect(reason(other)).toBe(1);
  chmodSync(folder, 0);
  after.push(() => chmodSync(folder, 0o700));
  expect(other.status()).toMatchObject({ on: true, readable: false, reason: "marker" });
  expect(other.read()).toEqual({ unreadable: "marker" });
});

test("a side file that goes away between two checks is a passing thing", () => {
  const { home, watch } = codex({ live: true });
  home.ended("好了。");
  const before = watch.read();
  expect(before).toMatchObject({ candidates: [{ line: "好了。" }] });
  const wal = join(home.home, "queue_1.sqlite-wal"),
    real = fs.lstatSync;
  // It is there when it is looked for, and gone right after. The first time only its time is noted.
  let seen = 0;
  const gone = spyOn(fs, "lstatSync").mockImplementation(((path: string, o?: object) => {
    const s = (real as any)(path, o);
    if (path === wal && ++seen === 2) rmSync(wal, { force: true });
    return s;
  }) as typeof fs.lstatSync);
  after.push(() => gone.mockRestore());
  expect(watch.read()).toEqual(before);
  expect(fs.existsSync(wal)).toBe(false);
});

test("a message that Codex takes during a look never leaves its session as one nobody answered", () => {
  // After the first, the second or the last of the three stores was read.
  for (const [n, states] of [
    [1, []],
    [2, []],
    [3, ["queued"]],
  ] as const) {
    const { home, rows } = codex({ live: true });
    const { thread } = home.ended("好了。");
    home.queue(thread);
    const real = Database.prototype.close;
    let left = n as number;
    const close = spyOn(Database.prototype, "close").mockImplementation(function (this: Database) {
      real.call(this);
      if (--left) return;
      close.mockRestore();
      home.taken(thread);
      home.turn(thread);
    });
    after.push(() => close.mockRestore());
    expect({ n, states: rows().map((c) => c.state) as string[] }).toEqual({ n, states: [...states] });
    expect(rows()).toEqual([]);
  }
});

// macOS can still show a file that is being removed, with no name left to count.
test("a side file that is just being removed is a passing thing too", () => {
  const { home, watch } = codex({ live: true });
  home.ended("好了。");
  const before = watch.read();
  expect(before).toMatchObject({ candidates: [{ line: "好了。" }] });
  const wal = join(home.home, "queue_1.sqlite-wal"),
    real = fs.lstatSync;
  let seen = 0;
  const going = spyOn(fs, "lstatSync").mockImplementation(((path: string, o?: object) => {
    const s = (real as any)(path, o);
    if (path !== wal || ++seen !== 2) return s;
    rmSync(wal, { force: true });
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { nlink: 0 });
  }) as typeof fs.lstatSync);
  after.push(() => going.mockRestore());
  expect(watch.read()).toEqual(before);
  expect(seen).toBeGreaterThan(1);
});

test("a turn that ends once more, in another way or with another reply, is judged and settles anew", () => {
  const { home, clock, rows } = codex();
  const { thread, turn } = home.ended("是 482137。", { asked: "帮我登录后台。", status: "failed" });
  expect(rows()).toMatchObject([{ state: "failed", line: "是 482137。" }]);
  // What comes before another reply was not there when the turn was judged.
  home.item(thread, turn, "said", "agentMessage", { text: "临时密码如下：" });
  home.reply(thread, turn, "Tiger26", { at: now, status: "failed" });
  expect(rows().map((c) => [c.state, c.line])).toEqual([["failed", undefined]]);
  clock.now += minute;
  home.reply(thread, turn, "好了。", { at: clock.now });
  expect(rows()).toEqual([]);
  clock.now += 20 * second;
  expect(rows()).toMatchObject([{ state: "finished", line: "好了。" }]);
  // Only how it ended is other: the same reply, in a turn that ended well after all.
  const next = codex(),
    one = next.home.ended("没连上。", { status: "failed", at: now });
  expect(next.rows()).toMatchObject([{ state: "failed", line: "没连上。" }]);
  next.clock.now += minute;
  next.home.run(
    "thread_history_1.sqlite",
    "update thread_turns set status = 'completed', completed_at = ? where turn_id = ?",
    Math.floor(next.clock.now / 1000),
    one.turn,
  );
  expect(next.rows()).toEqual([]);
  next.clock.now += 20 * second;
  expect(next.rows()).toMatchObject([{ state: "finished", line: "没连上。" }]);
});

// Codex removes the -shm first and then the -wal, and a first statement that comes after that makes
// the -wal anew on Linux. So a side file with no name left is no side file any more.
test("a side file with no name left is gone already for the check before the first statement", () => {
  const { dir, look } = left();
  const real = fs.lstatSync;
  for (const file of three)
    for (const side of ["-wal", "-shm"]) {
      const path = join(dir, file + side);
      let seen = 0;
      const going = spyOn(fs, "lstatSync").mockImplementation(((name: string, o?: object) => {
        const s = (real as any)(name, o);
        // The first two times are before the store is opened.
        if (name !== path || ++seen !== 3) return s;
        return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { nlink: 0 });
      }) as typeof fs.lstatSync);
      after.push(() => going.mockRestore());
      const said = look();
      going.mockRestore();
      expect({ file, side, said }).toEqual({ file, side, said: "side:" + file });
    }
});

test("the next turn settles by itself also when neither of the two has a reply", () => {
  const { home, clock, rows } = codex();
  const { thread, turn } = home.ended(null, { at: now });
  expect(rows()).toEqual([]);
  clock.now += 20 * second;
  expect(rows()).toMatchObject([{ key: waitingKey("codex", thread, turn), state: "finished" }]);
  const next = home.turn(thread, { at: clock.now });
  home.reply(thread, next, null, { at: clock.now });
  expect(rows()).toEqual([]);
  clock.now += 20 * second;
  expect(rows()).toMatchObject([{ key: waitingKey("codex", thread, next), state: "finished" }]);
});

// Runs `then` when the first statement about these words comes, before SQLite gets it. The answer tells
// whether it came. Some systems count the times of a file in steps of several milliseconds (an older
// Linux in steps of four), and a change within the step of the one before does not show in them. What
// happens in the middle of a look here happens a moment after the files were made.
function atStatement(words: RegExp, then: () => void) {
  const real = Database.prototype.prepare;
  let came = false;
  const prepare = spyOn(Database.prototype, "prepare").mockImplementation(function (
    this: Database,
    sql: string,
  ) {
    if (!came && words.test(sql)) {
      came = true;
      Bun.sleepSync(25);
      then();
    }
    return real.call(this, sql);
  } as typeof Database.prototype.prepare);
  after.push(() => prepare.mockRestore());
  return () => {
    prepare.mockRestore();
    return came;
  };
}

// Nobody had the stores open, so they are read as files that nobody changes. A short Codex command may
// open one, write and close it again while they are being read. Then no side file tells of it.
test("a Codex that came, wrote and went in the middle of a look leaves no half-read list", () => {
  const { home, watch } = codex();
  home.ended("好了。");
  const came = atStatement(/from thread_turns/, () =>
    home.run("thread_history_1.sqlite", "update thread_turns set duration_ms = 7"),
  );
  expect(reason(watch)).toBe("side:thread_history_1.sqlite");
  expect(came()).toBeTrue();
  expect(reason(watch)).toBe(1);
  // With a list from before, that one stands until the next look.
  home.ended("也好了。");
  const again = atStatement(/from threads/, () =>
    home.run("state_5.sqlite", "update threads set name = '月度汇总'"),
  );
  expect(watch.read()).toMatchObject({ candidates: [{ name: "账本对账" }] });
  expect(again()).toBeTrue();
  expect(watch.read()).toMatchObject({ candidates: [{ name: "月度汇总" }, { name: "月度汇总" }] });
});

// SQLite holds that apart by itself. A Codex at work would keep Pocket from ever reading it.
test("a Codex that has the store open may write into it in the middle of a look", () => {
  const { home, rows } = codex({ live: true });
  home.ended("好了。");
  const file = join(home.home, "thread_history_1.sqlite"),
    before = fs.lstatSync(file).ctimeMs,
    // Another process, as Codex is: within one, SQLite does not keep the two connections apart.
    script = `new (require("bun:sqlite").Database)(process.argv[1]).run("pragma wal_checkpoint(passive)")`,
    came = atStatement(/from thread_turns/, () =>
      Bun.spawnSync([process.execPath, "--no-env-file", "-e", script, file]),
    );
  expect(rows()).toMatchObject([{ line: "好了。" }]);
  expect([came(), fs.lstatSync(file).ctimeMs > before]).toEqual([true, true]);
});

// A copy that is laid over a store cuts it first. SQLite that opens it then finds a store without tables.
test("a store that is cut to nothing just as it is opened is not one of another version", () => {
  const { home, watch } = codex();
  home.ended("好了。");
  const before = watch.read(),
    file = join(home.home, "thread_history_1.sqlite"),
    whole = readFileSync(file),
    fill = () => writeFileSync(file, whole),
    [open, shut, stat] = [fs.openSync, fs.closeSync, fs.lstatSync];
  expect(before).toMatchObject({ candidates: [{ line: "好了。" }] });
  // The copy is there when the tables are missed, or the next one has just begun.
  for (const next of [() => {}, () => writeFileSync(file, "")]) {
    const said: string[] = [];
    let begun = false;
    const spies = [
      spyOn(fs, "openSync").mockImplementation(((path: string, ...more: [number]) => {
        begun ||= path === file;
        return open(path, ...more);
      }) as typeof fs.openSync),
      // Its first bytes have been read: it is opened next.
      spyOn(fs, "closeSync").mockImplementation((fd) => {
        shut(fd);
        if (begun && !said.length && said.push("cut")) writeFileSync(file, "");
      }),
      spyOn(fs, "lstatSync").mockImplementation(((path: string, o?: object) => {
        if (path === file && said.length === 1 && said.push("filled")) fill();
        return (stat as any)(path, o);
      }) as typeof fs.lstatSync),
    ];
    after.push(() => spies.forEach((spy) => spy.mockRestore()));
    // The copy comes as the store is opened, in the first millisecond of the look. It shows in the times of
    // the file only when the step of the last change is over.
    Bun.sleepSync(25);
    const asked = atStatement(/\(thread_turns\)/, next),
      offer = watch.read();
    expect([asked(), ...said]).toEqual([true, "cut", "filled"]);
    spies.forEach((spy) => spy.mockRestore());
    // Like everything that passes it takes no list away.
    expect(offer).toEqual(before);
    fill();
    expect(watch.read()).toEqual(before);
  }
  // One that has no such table says so, as ever.
  home.run("thread_history_1.sqlite", "alter table thread_turns rename to turns_of_threads");
  expect(watch.read()).toEqual({ unreadable: "table:thread_turns" });
});
