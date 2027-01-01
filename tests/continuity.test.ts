import { combine, grouped, versionOf, bounded, type Annotation } from "../web/review-model.ts";
import {
  answerAt,
  askingTicket,
  clearable,
  clearAll,
  codexGroup,
  destination,
  inboxCount,
  ticketVerb,
  toMiddle,
  unreadableAt,
  waitingWords,
} from "../web/inbox.ts";
import { alertRules, seenRows } from "../web/alerts.ts";
import { awayCounts, awayLabel, awayText, cutName } from "../web/away.ts";
import { noteLine, ran, stateWord, waited, waitsFor, whyLine } from "../web/brief.ts";
import { troubleText } from "../src/brief.ts";
import { artifact } from "../src/organizer.ts";
import type { Organize, Ticket } from "../src/shared.ts";
import type { WaitingItem } from "../src/waiting-types.ts";
import type { Room } from "../web/ui.ts";
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { ActivityLog, type Activity } from "../src/activity.ts";
import { Library, digest, titleFrom } from "../src/library.ts";
import { PowerGuard } from "../src/power.ts";
import { HistorySearch, readAnswer, projectMessage, answerHash } from "../src/records.ts";
import { Session } from "../src/session.ts";
import { Deliveries, bindProject } from "../src/deliveries.ts";
import { classifyRecall } from "../src/health.ts";
import { skillRequest } from "../src/commands.ts";
import { delimited } from "../web/document.ts";
const scratch = () => mkdtempSync(join(scratchRoot(), "omp-library-"));
const fake = () =>
  new Session(
    "Mac 123456",
    "control",
    crypto.randomUUID(),
    () => {},
    () => {},
    () => {},
  );
const ref = "m:12345678-f0a1",
  uuid = crypto.randomUUID();
const id = digest(uuid);
const resolver = (r: string) => (r === ref ? id : undefined);
const now = Date.now();
const event: Activity = {
  start: now - 2000,
  at: now,
  kind: "finished",
  seq: 1,
  room: crypto.randomUUID(),
  steps: 3,
};
test("completed work outlives grants and service restarts but is private, bound and expires", () => {
  const dir = scratch();
  let t = now;
  try {
    const book = new Library(dir, () => t);
    const k = book.record(event, ref, id, [digest("secret.docx")], answerHash("test message"))!;
    expect(k).toHaveLength(36);
    const restored = new Library(dir, () => t);
    const all = restored.view(resolver);
    expect(all.completed).toHaveLength(1);
    expect(restored.task(k, resolver).count).toBe(1);
    expect(restored.view(resolver, false, false).completed).toHaveLength(0);
    expect(restored.view(() => undefined).completed).toHaveLength(0);
    expect(() => restored.task(k, () => digest("replacement"))).toThrow("recordGone");
    expect(JSON.stringify(all)).not.toContain(digest("secret.docx"));
    const file = join(dir, "library-v1.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toMatch(/test message|secret\.docx/);
    t += 7 * 86400000 + 1;
    expect(restored.view(resolver).completed.length).toBe(0);
    for (let i = 0; i < 100; i++) restored.record({ ...event, at: t + i }, ref, id, []);
    expect(restored.view(resolver).completed).toHaveLength(96);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("prefs only touch permitted names and installed skills, no shadowed verbs", () => {
  const dir = scratch();
  try {
    const l = new Library(dir),
      set = new Set(["local", "project-notes"]);
    l.edit({ kind: "pin", value: true, ref }, resolver);
    l.edit({ kind: "title", title: "我的工作", ref }, resolver);
    l.edit({ kind: "archive", ref, value: true }, resolver);
    expect(l.view(resolver).marks[ref].pinned).toBeFalsy();
    expect(l.view(resolver).marks[ref].archived).toBeTrue();
    expect(l.view(() => uuid).marks[ref]).toBeUndefined();
    expect(() => l.edit({ kind: "title", ref, title: "name" }, () => undefined)).toThrow("stale");
    for (const alias of [
      "close",
      "new",
      "lookup",
      "health",
      "preview",
      "split",
      "notify",
      "resume",
      "help",
      "/ui",
      "..",
      "@test",
      "x;run",
    ])
      expect(() =>
        l.edit({ kind: "shortcut", skill: "local", alias, instruction: "" }, resolver, set),
      ).toThrow();
    expect(() => l.edit({ kind: "favorite", skill: "other", value: true }, resolver, set)).toThrow();
    l.edit({ kind: "favorite", skill: "local", value: true }, resolver, set);
    l.edit({ kind: "shortcut", skill: "local", alias: "brief", instruction: "只读核对" }, resolver, set);
    const restored = new Library(dir);
    expect(restored.view(resolver).favorites).toEqual(["local"]);
    expect(restored.view(resolver).shortcuts[0].alias).toBe("brief");
    restored.edit({ kind: "favorite", skill: "project-notes", value: true }, resolver, set);
    const move = { kind: "moveFavorite" as const, first: "project-notes", second: "local" };
    restored.edit(move, resolver);
    expect(new Library(dir).view(resolver).favorites).toEqual(["local", "project-notes"]);
    expect(() => restored.edit(move, resolver)).toThrow("stale");
    expect(() => restored.edit({ ...move, first: "other" }, resolver)).toThrow("stale");
    expect(() => restored.edit({ ...move, first: "local" }, resolver)).toThrow("stale");
    expect(restored.view(resolver).favorites).toEqual(["local", "project-notes"]);
    expect(restored.view(resolver, false, false).favorites).toEqual([]);
    expect(restored.view(resolver, false, false).shortcuts).toEqual([]);
    restored.edit({ kind: "shortcut", skill: "", alias: "brief", instruction: "" }, resolver);
    expect(restored.view(resolver).shortcuts).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("unsafe metadata files fail closed without repairing, unlinking or overwriting data", () => {
  const dir = scratch();
  try {
    const f = join(dir, "something");
    writeFileSync(f, "private");
    symlinkSync(f, join(dir, "library-v1.json"));
    const l = new Library(dir);
    expect(l.view(resolver).storageIssue).toBeTrue();
    expect(() => l.edit({ kind: "keepAwake", value: true }, resolver)).toThrow("library");
    expect(readFileSync(f, "utf8")).toBe("private");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("exit at a confirmed boundary records exactly once, never when the host was still working", () => {
  const s = fake(),
    log: Activity[] = [];
  const feed = new ActivityLog((e) => log.push(e));
  const status = { ...s.taskState, live: true, working: true };
  feed.sample([status]);
  feed.flush(status);
  expect(log.map((e) => e.kind)).toEqual(["started"]);
  feed.sample([status]);
  status.working = false;
  feed.sample([status]);
  feed.flush(status);
  feed.flush(status);
  expect(log.map((e) => e.kind)).toEqual(["started", "started", "finished"]);
});
test("history files never follow new or changed documents, paths or links", async () => {
  const dir = scratch();
  try {
    const s = fake();
    s.live = true;
    s.updateInfo({ kind: "share", short: "12345678", macKey: ref.slice(2) });
    const out = join(dir, "Pocket-Out");
    mkdirSync(out);
    bindProject(s, dir);
    const target = join(out, "file.csv");
    writeFileSync(target, "one,two\n1,2");
    const d = new Deliveries(dir);
    const item = d.list(s)[0];
    const l = new Library(dir);
    const k = l.record({ ...event, room: s.id }, ref, id, [item.key])!;
    const t = l.task(k, resolver);
    const src = { ref, file: "", cwd: dir, alias: "", id: uuid, last: now };
    s.close();
    writeFileSync(join(out, "later.csv"), "never");
    expect(d.recover(t, src).map((q) => q.name)).toEqual(["file.csv"]);
    expect((await d.pastFile(k, item.key, 0, () => true)).bytes.length).toBe(11);
    await expect(d.pastFile(k, item.key, 0, () => false)).rejects.toThrow();
    // Linux before 6.13 stamps file times at clock-tick granularity, so a same-size rewrite within one tick
    // keeps size, mtime and ctime. Rewrite only once a probe outside Pocket-Out is stamped after the target.
    const probe = join(dir, "clock-probe");
    for (const end = Date.now() + 2000; Date.now() < end; ) {
      writeFileSync(probe, "x");
      if (statSync(probe).mtimeMs > statSync(target).mtimeMs) break;
    }
    expect(statSync(probe).mtimeMs).toBeGreaterThan(statSync(target).mtimeMs);
    writeFileSync(target, "replacement");
    await expect(d.pastFile(k, item.key, 0, () => true)).rejects.toThrow();
    expect(d.recover(t, src)).toEqual([]);
    rmSync(target);
    symlinkSync(join(out, "later.csv"), target);
    expect(d.recover(t, src)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("full-text search ignores tool blobs, hidden reasoning and synthetic entries; exact result digest", async () => {
  const dir = scratch();
  try {
    const file = join(dir, "test.jsonl"),
      src = { file, id: uuid, ref, cwd: dir, alias: "a", last: now };
    const user = (v: string) => JSON.stringify({ type: "message", message: { role: "user", content: v } });
    const internal = [
      { type: "message", message: { role: "user", content: "secret", synthetic: true } },
      { type: "message", message: { role: "toolResult", content: "secret" } },
      {
        type: "message",
        message: {
          role: "assistant",
          stopReason: "stop",
          content: [{ type: "thinking", thinking: "secret" }],
        },
      },
      { type: "title", title: "secret" },
    ];
    const answer = (v: string) =>
      JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          stopReason: "stop",
          content: [
            { type: "text", text: v },
            { type: "thinking", thinking: "secret" },
          ],
        },
      });
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "session", cwd: dir, id: uuid }),
        user("历史 9054"),
        ...internal.map((x) => JSON.stringify(x)),
        user("x".repeat(300000)),
        answer("目标内容"),
        answer("其他内容"),
      ].join("\n"),
    );
    const search = new HistorySearch();
    expect((await search.find("secret", "", [src], () => true)).matches.length).toBe(0);
    expect((await search.find("历史", "", [src], () => true)).matches[0].preview).toBe("历史 9054");
    expect(await readAnswer(src, answerHash("目标内容"), () => true)).toBe("目标内容");
    expect(await readAnswer(src, answerHash("没有命中"), () => true)).toBe("");
    await expect(search.find("历史", "", [src], () => false)).rejects.toThrow();
    expect((await search.find("历史", "", [{ ...src, id: "another" }], () => true)).matches).toHaveLength(0);
    expect(projectMessage("malformed")).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("one idle sleep assertion across multiple long tasks, released on approval, timeout, disable and exit", () => {
  let leases = 0;
  const guard = new PowerGuard(() => {
    leases++;
    return {
      stop: () => {
        leases--;
      },
    };
  }, true);
  const a = fake(),
    b = fake();
  const state = { ...a.taskState, working: true, live: true };
  const jobs = [
    { id: a.id, access: a.access, lab: false, taskState: state },
    { id: b.id, access: b.access, lab: false, taskState: state },
  ];
  guard.sample(jobs, true, 0);
  guard.sample(jobs, true, 59999);
  expect(leases).toBe(0);
  guard.sample(jobs, true, 60000);
  expect(leases).toBe(1);
  state.waiting = true;
  guard.sample(jobs, true, 70000);
  expect(leases).toBe(0);
  state.waiting = false;
  guard.sample(jobs, true, 80000);
  guard.sample(jobs, true, 150000);
  expect(leases).toBe(1);
  guard.sample(jobs, false, 151000);
  expect(leases).toBe(0);
  guard.sample(jobs, true, 4 * 3600000 + 80001);
  expect(leases).toBe(0);
  guard.sample([], true, 15000000);
  guard.sample(jobs, true, 16000000);
  guard.sample(jobs, true, 17000000);
  expect(leases).toBe(1);
  guard.close();
  expect(leases).toBe(0);
});
test("diagnostics distinguish registration from vector and degraded recall without echoing evidence", () => {
  expect(
    classifyRecall({
      missing: ["canary probe stale; degraded to lexical"],
      evidence: [{ private: "hidden" }],
    }),
  ).toEqual({ probe: "keyword", reason: "没有近期有效的向量检查结果" });
  for (const [issue, reason] of [
    ["embedding coverage below 0.9", "覆盖率"],
    ["daily text quota exhausted", "额度"],
    ["embed space drift latched", "向量空间"],
  ]) {
    const status = classifyRecall({
      missing: [issue + "; degraded to lexical"],
      evidence: [{ score_vec: 0.7 }],
    });
    expect(status.probe).toBe("keyword");
    expect(status.reason).toContain(reason!);
  }
  expect(classifyRecall({ missing: [], evidence: [{ score_vec: 0.1 }] }).probe).toBe("ready");
  expect(classifyRecall({ missing: [], evidence: [] }).probe).toBe("unknown");
  expect(classifyRecall({})).toEqual({ probe: "unavailable" });
});
test("human default titles and bounded tables", () => {
  expect(titleFrom(skillRequest("project-notes", "请帮我查项目进度。下半句")!.text)).toBe("查项目进度");
  for (const text of [
    "请读 /tmp/report",
    "密码 123",
    "口令",
    "附件",
    "secret token",
    "person@example.org",
    "API_KEY",
  ])
    expect(titleFrom(text)).toBeUndefined();
  expect(delimited('a,b,c\n"中,文","multi\nrow","a""b"', ",").rows[1]).toEqual([
    "中,文",
    "multi\nrow",
    'a"b',
  ]);
  expect(delimited("x\n".repeat(501), ",").clipped).toBeTrue();
});

import { boundedImage } from "../web/pixels.ts";
import { extractParts } from "../web/document.ts";
import { zipSync, strToU8 } from "fflate";
import { expandShortcut } from "../web/shortcuts.ts";

test("only bounded pixel surfaces, bounded ZIP expansion and private aliases", () => {
  const h = new Uint8Array(40);
  const d = new DataView(h.buffer);
  d.setUint32(0, 0x89504e47);
  d.setUint32(12, 0x49484452);
  d.setUint32(16, 512);
  d.setUint32(20, 50);
  expect(boundedImage(h)).toBeTrue();
  d.setUint32(16, 6200);
  d.setUint32(20, 4500);
  expect(boundedImage(h)).toBeFalse();
  expect(boundedImage(new Uint8Array(0))).toBeFalse();
  const ok = zipSync({ "a.xml": strToU8("ok"), "../external": strToU8("unchecked") });
  expect(Object.keys(extractParts(ok, /^a\.xml$/))).toEqual(["a.xml"]);
  const bad = zipSync({ "a.xml": new Uint8Array(7 * 1024 * 1024) });
  new DataView(bad.buffer).setUint32(22, 1, true);
  expect(() => extractParts(bad, /^a\.xml$/)).toThrow();
  const alias = { alias: "brief", instruction: "只读核验", skill: "local" };
  expect(expandShortcut(alias, "")).toBe("/skill local 只读核验 ");
  expect(expandShortcut(alias, "请看这份资料")).toBe("/skill local 只读核验\n请看这份资料");
});
test("search continuation follows saved IDs, omits withdrawn records and ignores reordering", async () => {
  const folder = scratch();
  try {
    const many = Array.from({ length: 43 }, (_, i) => {
      const item = {
        alias: "Test",
        cwd: folder,
        last: now,
        id: crypto.randomUUID(),
        ref: "w:" + String(i).padStart(8, "0"),
        file: join(folder, i + ".jsonl"),
      };
      writeFileSync(
        item.file,
        [
          JSON.stringify({ type: "session", id: item.id, cwd: folder }),
          JSON.stringify({ type: "message", message: { role: "user", content: "history " + i } }),
        ].join("\n"),
      );
      return item;
    });
    const q = new HistorySearch(),
      one = await q.find("history", "", many, () => true);
    expect(one.matches).toHaveLength(32);
    expect(one.cursor.length).toBe(36);
    await expect(q.find("different", one.cursor, many, () => true)).rejects.toThrow("stale");
    const two = await q.find(
      "history",
      one.cursor,
      [...many].reverse().filter((s) => s.ref !== many[32].ref),
      () => true,
    );
    expect(two.matches).toHaveLength(10);
    expect(two.matches[0].ref).toBe(many[33].ref);
    expect(two.cursor).toBe("");
    expect(new Set(one.matches.concat(two.matches).map((m) => m.ref)).size).toBe(42);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
// `mb` megabytes of what the owner wrote, in lines of about `width` times 7 bytes, then the last line.
function longJournal(folder: string, i: number, mb: number, last: string, width = 25000) {
  const item = {
    ref: "m:" + i.toString(16).padStart(8, "0"),
    alias: "Test",
    last: now,
    id: crypto.randomUUID(),
    cwd: folder,
    file: join(folder, i + ".jsonl"),
  };
  const line = (content: string) => JSON.stringify({ type: "message", message: { role: "user", content } });
  writeFileSync(
    item.file,
    [
      JSON.stringify({ type: "session", id: item.id, cwd: folder }),
      ...Array.from({ length: Math.round((mb * 125000) / width) }, () => line("样本 ".repeat(width))),
      line(last),
    ].join("\n"),
  );
  return item;
}
test("one request reads through a history far larger than the old 32 MB step", async () => {
  const folder = scratch();
  try {
    const many = [0, 1, 2, 3].map((i) =>
      longJournal(folder, i, 12, i === 3 ? "松江的样本在这里" : "别的内容"),
    );
    const page = await new HistorySearch().find("松江", "", many, () => true);
    expect(page.matches.map((m) => m.ref)).toEqual([many[3].ref]);
    expect([page.cursor, page.done, page.rest]).toEqual(["", 4, 0]);
    const none = await new HistorySearch().find("没有这个词", "", many, () => true);
    expect([none.matches.length, none.cursor, none.done, none.rest]).toEqual([0, "", 4, 0]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
test("a request that runs out of time stops inside a file and the next one goes on from there", async () => {
  const folder = scratch();
  try {
    // Some 800 lines in each file, and a request reads 128 KB at a time.
    const many = [0, 1, 2].map((i) =>
      longJournal(folder, i, 1, i === 1 ? "松江的样本在这里" : "别的内容", 150),
    );
    // Always late: every request still gets somewhere.
    const search = new HistorySearch({ bytes: 2 ** 30, ms: -1 });
    const found: string[] = [];
    let cursor = "",
      pages = 0,
      done = 0,
      rest = -1;
    do {
      const page = await search.find("松江", cursor, many, () => true);
      found.push(...page.matches.map((m) => m.ref));
      expect(page.done + page.rest).toBe(3 - done);
      done += page.done;
      ({ cursor, rest } = page);
    } while (cursor && ++pages < 100);
    expect(found).toEqual([many[1].ref]);
    expect([cursor, done, rest]).toEqual(["", 3, 0]);
    // Several requests for a file of a megabyte, and far fewer than it has lines.
    expect(pages).toBeGreaterThan(9);
    expect(pages).toBeLessThan(100);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
test("what one device searches leaves the place of another device alone", async () => {
  const folder = scratch();
  try {
    const many = [0, 1, 2].map((i) => longJournal(folder, i, 1, i === 2 ? "松江的样本在这里" : "别的内容"));
    const search = new HistorySearch({ bytes: 600_000, ms: 3600 });
    const first = await search.find("松江", "", many, () => true, "phone");
    expect(first.cursor).not.toBe("");
    // The tablet looks for something else, to the end.
    let other = await search.find("别的", "", many, () => true, "tablet");
    while (other.cursor) other = await search.find("别的", other.cursor, many, () => true, "tablet");
    // The phone goes on where it was.
    const found = first.matches.map((m) => m.ref);
    for (let cursor = first.cursor; cursor; ) {
      const page = await search.find("松江", cursor, many, () => true, "phone");
      found.push(...page.matches.map((m) => m.ref));
      cursor = page.cursor;
    }
    expect(found).toEqual([many[2].ref]);
    // The place of one device is nothing to another.
    const again = await search.find("松江", "", many, () => true, "phone");
    expect(again.cursor).not.toBe("");
    await expect(search.find("松江", again.cursor, many, () => true, "tablet")).rejects.toThrow("stale");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
test("a new search of the same device ends the one before it and is not turned away", async () => {
  const folder = scratch();
  try {
    const many = [0, 1, 2].map((i) => longJournal(folder, i, 12, i === 2 ? "松江的样本在这里" : "别的内容"));
    const search = new HistorySearch();
    const before = search
      .find("松江", "", many, () => true, "phone")
      .then(
        () => "read to the end",
        (e) => String(e.message),
      );
    const next = await search.find("别的", "", many, () => true, "phone");
    expect(await before).toBe("closed");
    expect([next.matches.length, next.cursor]).toEqual([2, ""]);
    // Another device is not ended by it.
    const [a, b] = await Promise.all([
      search.find("松江", "", many, () => true, "phone"),
      search.find("松江", "", many, () => true, "tablet"),
    ]);
    expect([a.matches.length, b.matches.length]).toEqual([1, 1]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
import { makeBridge } from "../src/collab.ts";
import { MacCatalog, savedSessions } from "../src/mac-catalog.ts";

test("a new journal cannot be missed by an overlapping catalog refresh after closing a session", async () => {
  const home = scratch(),
    bridge = makeBridge(),
    agent = join(home, "agent"),
    binary = join(home, "local-omp");
  mkdirSync(agent, { mode: 0o700 });
  mkdirSync(join(home, "Workspaces"), { mode: 0o700 });
  // A busy lease is a useful stop point. Discovery must see this exact ID
  // without retrying creation, opening a window or sending anything.
  writeFileSync(
    binary,
    `#!/bin/sh
[ "$1" = session ] && [ "$2" = lease ] || { echo unexpected >> calls; exit 1; }
echo "$5" >> calls
printf '{"held":["%s"],"unknown":[]}\\n' "$5"
`,
    { mode: 0o700 },
  );
  const catalog = new MacCatalog(bridge, {
    client: { cwd: home, env: { PATH: "/usr/bin:/bin" }, binary },
    data: join(home, "data"),
    agent,
    ignore: () => undefined,
  });
  try {
    const pending = catalog.list(true); // files captured, lease check has yielded
    const creating = catalog.create(
      { home, agent },
      join(home, "Workspaces/OMP-Pocket"),
      "Check",
      () => true,
    );
    const another = catalog.list(true);
    await expect(creating).rejects.toThrow("macHeld");
    const files = savedSessions(agent);
    expect(files.size).toBe(1);
    const [id] = files.keys();
    const [first, second] = await Promise.all([pending, another]);
    expect(first).toEqual(second);
    expect(second).toMatchObject([{ key: id.slice(0, 13), state: "held" }]);
    expect(readFileSync(join(home, "calls"), "utf8")).toBe(id + "\n");
    expect(bridge.sessions.size).toBe(0);
  } finally {
    catalog.shutdown();
    bridge.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("uncertain leases never become free; only a confirmed ID can repeat discovery and a held session never launches", async () => {
  const home = scratch(),
    bridge = makeBridge(),
    agent = join(home, "agent"),
    binary = join(home, "local-omp");
  mkdirSync(agent, { mode: 0o700 });
  mkdirSync(join(home, "Workspaces"), { mode: 0o700 });
  const logs = join(home, "calls");
  const script = `#!/bin/sh
[ "$1" = session ] && [ "$2" = lease ] || { echo unexpected >> calls;exit 1; }
echo lease >> calls
case "$(cat answer)" in
fail) exit 1 ;;
bad) echo '{"held":"bad","unknown":[]}' ;;
free) echo '{"held":[],"unknown":[]}' ;;
busy) printf '{"held":["%s"],"unknown":[]}\\n' "$5" ;;
stale) printf '{"unknown":["%s"],"held":[]}\\n' "$5" ;;
esac
`;
  writeFileSync(binary, script, { mode: 0o700 });
  const catalog = new MacCatalog(bridge, {
    client: { cwd: home, env: { PATH: "/usr/bin:/bin" }, binary },
    data: join(home, "data"),
    agent,
    ignore: () => undefined,
  });
  const set = (s: string) => {
    writeFileSync(join(home, "answer"), s);
    writeFileSync(logs, "");
  };
  try {
    set("fail");
    await expect(
      catalog.create({ home, agent }, join(home, "Workspaces/OMP-Pocket"), "", () => true),
    ).rejects.toThrow("lease");
    expect(readFileSync(logs, "utf8")).toBe("lease\nlease\n");
    expect(savedSessions(agent).size).toBe(1);
    const row = (await catalog.list())[0];
    expect(row.state).toBe("unverified");
    expect(catalog.identity(row.key)).toBeUndefined();
    const id = [...savedSessions(agent).keys()][0];
    for (const how of ["bad", "stale"]) {
      set(how);
      await expect(catalog.connect(row.key, () => true, false)).rejects.toThrow("lease");
      expect(readFileSync(logs, "utf8")).toBe("lease\n");
      expect(catalog.identity(row.key)).toBeUndefined();
    }
    set("busy");
    await expect(catalog.connect(row.key, () => true, id)).rejects.toThrow("macHeld");
    expect(readFileSync(logs, "utf8")).toBe("lease\n");
    expect((await catalog.list())[0].state).toBe("held");
    set("free");
    expect((await catalog.list(true))[0].state).toBe("saved");
    expect(catalog.identity(row.key)).toBe(id);
    expect(bridge.sessions.size).toBe(0);
  } finally {
    catalog.shutdown();
    bridge.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("read receipts are explicit, survive restart and remain bound to the exact source", () => {
  const dir = scratch(),
    load = () => new Library(dir, () => now);
  try {
    const book = load();
    const ticket = book.record(event, ref, id, [digest("report.pdf")], undefined, artifact(["report.pdf"]))!;
    expect(book.view(resolver).completed[0]).toMatchObject({ id: ticket, unread: true, format: "pdf" });
    const change = { kind: "reviewTask", id: ticket, read: true } as const;
    expect(() => book.edit(change, () => digest("replacement"))).toThrow("recordGone");
    expect(() => book.edit({ ...change, read: 1 as any }, resolver)).toThrow("format");
    expect(load().task(ticket, resolver).unread).toBeTrue();
    book.edit(change, resolver);
    const reopened = load();
    expect(reopened.task(ticket, resolver).unread).toBeUndefined();
    expect(reopened.view(resolver, false, false).completed).toHaveLength(0);
    reopened.edit({ ...change, read: false }, resolver);
    expect(load().task(ticket, resolver).unread).toBeTrue();
    for (const kind of ["failed", "stopped", "finished"] as const) {
      const old = reopened.record({ ...event, kind }, ref, id, [])!;
      expect(!!reopened.task(old, resolver).unread).toBe(kind !== "finished");
    }
    const file = join(dir, "library-v1.json");
    expect(readFileSync(file, "utf8")).not.toContain("report.pdf");
    const data = JSON.parse(readFileSync(file, "utf8"));
    for (const r of data.tasks) {
      delete r.unread;
      delete r.format;
    }
    writeFileSync(file, JSON.stringify(data));
    expect(inboxCount([], load().view(resolver).completed)).toBe(0);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
test("one tap clears what the owner saw, in one write, and can be taken back", () => {
  const dir = scratch(),
    load = () => new Library(dir, () => now);
  try {
    const book = load(),
      three = [0, 1, 2].map((i) => book.record({ ...event, start: now + i }, ref, id, [digest("a" + i)])!),
      [first = "", second = "", later = ""] = three,
      unread = () =>
        load()
          .view(resolver)
          .completed.filter((t) => t.unread)
          .map((t) => t.id);
    const change = { kind: "caughtUp", tasks: [first, second], asked: [], value: true } satisfies Organize;
    for (const bad of [
      { ...change, tasks: "all" },
      { ...change, tasks: [1] },
      { ...change, tasks: Array(97).fill(first) },
      { ...change, asked: [{ room: event.room, at: "now" }] },
      { ...change, asked: undefined },
      { ...change, value: 1 },
    ])
      expect(() => book.edit(bad as any, resolver)).toThrow("format");
    // One that is gone by now does not keep the others. What came in between stays new.
    const inode = () => statSync(join(dir, "library-v1.json")).ino;
    book.edit({ ...change, tasks: [first, crypto.randomUUID(), second] }, resolver);
    const written = inode();
    expect(unread()).toEqual([later]);
    book.edit({ ...change, value: false }, resolver);
    expect(inode()).not.toBe(written);
    expect(unread()).toEqual([later, second, first]);
    // Another conversation has this place now.
    book.edit(change, () => digest("replacement"));
    expect(unread()).toHaveLength(3);
    // Another device has opened one of them meanwhile. Taking back the tap does not undo that.
    book.edit({ kind: "reviewTask", id: first, read: true }, resolver);
    book.edit(change, resolver);
    book.edit({ ...change, value: false }, resolver);
    expect(unread()).toEqual([later, second]);
    book.edit(change, resolver);
    book.edit({ kind: "reviewTask", id: second, read: true }, resolver);
    book.edit({ ...change, value: false }, resolver);
    expect(unread()).toEqual([later]);
    // The owner saw the question. Its result was recorded while the tap was on its way.
    const { at } = book.view(resolver).completed.find((t) => t.id === later)!,
      asked = { ...change, tasks: [], asked: [{ room: event.room, at }] };
    book.edit(asked, resolver, undefined, () => ref);
    expect(unread()).toEqual([]);
    book.edit({ ...asked, value: false }, resolver, undefined, () => ref);
    expect(unread()).toEqual([later]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
test("return digest deduplicates tickets and events; finalizing work can arrive after the user returns", () => {
  const first = crypto.randomUUID(),
    second = crypto.randomUUID(),
    third = crypto.randomUUID(),
    activity = { ...event, room: first };
  const ticket: Ticket = {
    ...activity,
    kind: "finished",
    count: 2,
    id: uuid,
    ref,
    reply: true,
    unread: true,
  };
  const idle = fake().snapshot();
  const paused = { revision: 2, items: [], paused: "manual" as const };
  const pending = { ...idle, id: third, waiting: true, question: { id: uuid, sent: false } };
  const rooms: Room[] = [{ ...idle, id: first }, { ...idle, id: second, waiting: false }, pending];
  const tasks = [ticket, ticket, { ...ticket, start: now + 1, at: now + 20 }, { ...ticket, at: now - 200 }];
  const activities: Activity[] = [
    activity,
    { ...event, room: second, kind: "waiting" },
    { ...event, room: third, kind: "waiting" },
    { ...event, room: third, kind: "waiting" },
    { ...event, room: "c", kind: "waiting" },
    { ...event, kind: "failed", room: second, at: now + 1450 },
    { ...event, kind: "stopped", room: third, at: now + 400 },
    { ...event, kind: "failed", room: third, at: now + 5500 },
  ];
  const summary = awayCounts(now - 100, tasks, activities, rooms, {
    at: now,
    idle: new Set([first, second]),
  });
  expect(summary).toEqual({ waiting: 1, stopped: 0, cut: 0, failed: 1, done: 1, files: 2 });
  expect(awayLabel(summary)).toBe("1 条待处理 · 1 项失败 · 1 项完成 · 2 份成果");
  expect(awayLabel(awayCounts(now, [ticket], [event], rooms))).toBe("");
  expect(
    inboxCount(
      [
        pending,
        { ...pending, question: { id: uuid, sent: true } },
        { ...idle, working: true, queue: paused },
        { ...pending, queue: paused },
      ],
      [ticket],
    ),
  ).toBe(4);
});
test("a waiting session says in the same words what it waits for", () => {
  const idle: Room = fake().snapshot(),
    held = { ...idle, waiting: true };
  for (const [room, word] of [
    [{ ...held, question: { id: uuid, sent: false } }, "等你回复"],
    [{ ...held, now: { approve: { tool: "bash" } } }, "等你批准"],
    [{ ...held, now: { approve: { tool: "" } } }, "等你批准"],
    [held, "等你处理"],
    // The answer is on its way. The owner has nothing left to do.
    [{ ...held, question: { id: uuid, sent: true } }, ""],
    [{ ...idle, asks: true }, "等你回复"],
    [{ ...held, asks: true }, "等你处理"],
    [{ ...idle, asks: true, working: true }, ""],
    [idle, ""],
  ] as [Room, string][]) {
    const kind = waitsFor(room);
    expect(kind && stateWord(kind)).toBe(word);
  }
  expect((["finished", "failed", "stopped", "review"] as const).map(stateWord)).toEqual([
    "已完成",
    "失败",
    "已停止",
    "等你验收",
  ]);
});
test("a reply that ends with a question is one thing to do until somebody answers", () => {
  const info = { kind: "share", macKey: ref.slice(2) } as Room["info"];
  const asks: Room = { ...fake().snapshot(), info, asks: true, askedAt: now + 4 };
  const old: Ticket = { ...event, kind: "finished", count: 0, id: uuid, ref, reply: true, room: asks.id };
  const last: Ticket = { ...old, id: crypto.randomUUID(), start: now + 2, at: now + 5, unread: true };
  expect(inboxCount([asks], [last, old])).toBe(1);
  expect(inboxCount([asks], [{ ...last, unread: undefined }, old])).toBe(1);
  expect(inboxCount([asks], [])).toBe(1);
  // An older result nobody opened is another thing to do.
  expect(inboxCount([asks], [last, { ...old, unread: true }])).toBe(2);
  // Reopened after a restart the session has a new number, but the same record.
  expect(inboxCount([asks], [{ ...last, room: crypto.randomUUID() }])).toBe(1);
  expect(inboxCount([{ ...asks, asks: undefined }], [last])).toBe(1);
  expect(inboxCount([{ ...asks, asks: undefined }], [{ ...last, unread: undefined }])).toBe(0);
  // OMP went on by itself since and failed. Then there are two, and the question has its reply.
  const failed: Ticket = { ...last, id: crypto.randomUUID(), kind: "failed", at: now + 9 };
  expect(askingTicket(asks, [failed, last])?.id).toBe(last.id);
  // It stays with the result that asked, whatever OMP said since, and is on none from before.
  const since: Ticket = { ...failed, kind: "finished", start: now + 200, at: now + 209 };
  expect(askingTicket(asks, [since, last])?.id).toBe(last.id);
  // Also when the owner has removed that one from the list.
  expect(askingTicket(asks, [since])).toBeUndefined();
  // After a new link a later run may seem to have begun before the question.
  expect(askingTicket(asks, [{ ...since, start: now }, last])?.id).toBe(last.id);
  expect(askingTicket({ ...asks, askedAt: last.at + 1 }, [last])).toBeUndefined();
  expect(inboxCount([asks], [failed, { ...last, unread: undefined }])).toBe(2);
});
test("a failure tells when it is over as long as that is still to come", () => {
  const later = Date.now() + 5_400_000;
  expect(whyLine("quota", later)).toMatch(/^模型额度用完，约 .*\d\d:\d\d 恢复。$/);
  expect(noteLine(troubleText.quota, later)).toMatch(/登录的模型。约 .*\d\d:\d\d 恢复。$/);
  for (const until of [undefined, Date.now() - 1]) {
    expect(whyLine("quota", until)).toBe("模型额度用完");
    expect(noteLine(troubleText.quota, until)).toBe(troubleText.quota);
    expect(noteLine("", until)).toBe("");
  }
});
test("the return strip names the most pressing session and counts every request once", () => {
  const a = crypto.randomUUID(),
    b = crypto.randomUUID(),
    c = crypto.randomUUID();
  const idle = fake().snapshot();
  const ticket = (room: string, start: number, more: Partial<Ticket> = {}): Ticket => ({
    ...event,
    kind: "finished",
    count: 0,
    id: crypto.randomUUID(),
    ref: "",
    reply: true,
    room,
    start: now + start,
    at: now + start + 5,
    ...more,
  });
  const names: Record<string, string> = { [a]: "样本核对", [b]: "月度汇总", [c]: "" };
  const text = (tasks: Ticket[], events: Activity[] = [], rooms: Room[] = []) =>
    awayText(now, tasks, events, rooms, (room) => names[room]).join("");
  const first = ticket(a, 10);
  expect(text([])).toBe("");
  expect(text([first])).toBe("离开期间：样本核对已完成");
  expect(text([ticket(b, 5), first, ticket(b, 1)])).toBe("离开期间：样本核对已完成，另有 2 项");
  expect(text([first, ticket(b, 5, { kind: "stopped" })])).toBe("离开期间：样本核对已完成，另有 1 项");
  expect(text([first, ticket(b, 5, { kind: "failed" })])).toBe("离开期间：月度汇总失败，另有 1 项");
  // Whatever waits for the owner comes first. A question at the end of a reply waits too.
  const rooms: Room[] = [{ ...idle, id: a, asks: true }];
  expect(text([ticket(b, 20, { kind: "failed" }), first], [], rooms)).toBe(
    "离开期间：样本核对等你回复，另有 1 项",
  );
  // What it asks only now does not belong to the time away.
  const asked = [{ ...rooms[0], askedAt: now + 900 }];
  expect(text([ticket(b, 20, { kind: "failed" }), first], [], asked)).toBe(
    "离开期间：月度汇总失败，另有 1 项",
  );
  // OMP went on by itself after the question, and failed.
  expect(text([ticket(a, 30, { kind: "failed" }), first], [], rooms)).toBe(
    "离开期间：样本核对等你回复，另有 1 项",
  );
  const waiting: Activity = { ...event, room: b, kind: "waiting", at: now + 3 };
  const held: Room = { ...idle, id: b, waiting: true, now: { approve: { tool: "bash" } } };
  expect(text([first], [waiting], [held])).toBe("离开期间：月度汇总等你批准，另有 1 项");
  // OMP went on by itself and added a line to the result it had already reported.
  const more = ticket(a, 60),
    added: Activity = { ...event, ...more, kind: "finished", adds: true };
  expect(text([more, first], [added], [{ ...idle, id: a }])).toBe("离开期间：样本核对已完成");
  expect(awayCounts(now, [more, first], [added], [{ ...idle, id: a }]).done).toBe(1);
  expect(text([more, first], [added], rooms)).toBe("离开期间：样本核对等你回复");
  // Without a name of its own the counts say more than a number would.
  expect(text([ticket(c, 40), first])).toBe("离开期间 · 2 项完成");
  // Only the name may be cut, so it stands apart from what happened.
  names[a] = "Sample review";
  expect(awayText(now, [first], [], [], (room) => names[room])).toEqual([
    "离开期间：",
    "Sample review",
    " 已完成",
  ]);
});
test("a name is cut by its width, and never in the middle of a character", () => {
  expect(cutName("样本核对", 8)).toBe("样本核对");
  expect(cutName("样本核对", 7)).toBe("样本核…");
  expect(cutName("Sample review", 13)).toBe("Sample review");
  expect(cutName("Sample review", 7)).toBe("Sample…");
  expect(cutName("🙂🙂🙂", 4)).toBe("🙂🙂…");
});
test("one file or a fenced patch gets the appropriate preview affordance", () => {
  const t: Ticket = { ...event, kind: "finished", id: uuid, ref, reply: true, count: 1 };
  for (const [name, label] of [
    ["report.xlsx", "看表格"],
    ["PREVIEW.PDF", "看 PDF"],
    ["thumb.png", "看图片"],
    ["Module.ts", "看代码"],
    ["deck.pptx", "看文稿"],
    ["intro.docx", "看文档"],
  ]) {
    expect(ticketVerb({ ...t, format: artifact([name!]) }, true)).toBe(label!);
  }
  expect(ticketVerb({ ...t, count: 2, format: "sheet" }, true)).toBe("看成果");
  expect(ticketVerb({ ...t, kind: "failed", format: "image" }, true)).toBe("核对");
  expect(ticketVerb({ ...t, count: 0, format: artifact([], "```diff\n-x\n+y\n```") }, true)).toBe("看改动");
  expect(ticketVerb({ ...t, count: 0, format: artifact([], "展示 diff") }, true)).toBe("看回复");
});

test("file review preserves caller text and source grouping, requires the same folder and live version", () => {
  const item: Annotation = {
    file: { key: "r1", folder: "Pocket-Out", name: "原件.csv", modified: now, size: 20 },
    id: uuid,
    place: { index: 0, name: "地区", left: 0, top: 10, zoom: 1 },
    mark: { where: "工作表「地区」 B3", excerpt: "1280\n核对" },
    text: "请保留分组",
  };
  expect(versionOf(item, undefined)).toBe("unchecked");
  expect(versionOf(item, [])).toBe("missing");
  expect(versionOf(item, [{ ...item.file, folder: "" }])).toBe("missing");
  expect(versionOf(item, [{ ...item.file, key: "new" }])).toBe("changed");
  expect(versionOf(item, [item.file])).toBe("current");
  expect(versionOf(item, [item.file, item.file])).toBe("missing");
  const b = {
    ...item,
    file: { ...item.file, name: "说明.pdf", key: "r3" },
    mark: { where: "第 2 页" },
    text: "保留注明",
  };
  const text = combine([item, b, { ...item, text: "第二个问题" }]);
  expect(grouped([item, b, item])).toHaveLength(2);
  expect(text.match(/原件.csv/g)).toHaveLength(1);
  expect(text).toContain("第 2 页");
  expect(text).toContain("> 1280\n> 核对");
  expect(text).toContain("第二个问题");
  expect(combine([])).toBe("");
  const h = bounded({ where: "第 2 行", excerpt: "a".repeat(779) + "🌙结尾" });
  expect(h.excerpt).toEndWith("a…");
  const long = Array.from({ length: 18 }, (_, i) => ({ ...item, text: "保留批注" + i, mark: h }));
  expect(combine(long).length).toBeLessThanOrEqual(2000);
  expect(combine(long)).toContain("保留批注17");
  expect(combine(long.map((n) => ({ ...n, text: "x".repeat(500) }))).length).toBeGreaterThan(2000);
});

for (const existingAlias of [
  "review",
  "accept",
  "outline",
  "quote",
  "bookmarks",
  "progress",
  "unread",
  "artifacts",
  "reader",
  "voice",
]) {
  test("an existing /" + existingAlias + " alias can still be edited and removed but not recreated", () => {
    const dir = scratch();
    const change = {
      kind: "shortcut" as const,
      skill: "existing",
      alias: existingAlias,
      instruction: "keep",
    };
    try {
      const file = join(dir, "library-v1.json");
      const b = new Library(dir, () => now);
      const installed = new Set(["existing"]);
      b.edit({ ...change, alias: "previous" }, resolver, installed);
      const prior = JSON.parse(readFileSync(file, "utf8"));
      prior.shortcuts[0].alias = existingAlias;
      writeFileSync(file, JSON.stringify(prior));
      const fresh = new Library(dir, () => now);
      fresh.edit({ ...change, instruction: "still available" }, resolver, installed);
      expect(fresh.view(resolver).shortcuts[0].instruction).toBe("still available");
      fresh.edit({ ...change, skill: "" }, resolver);
      expect(fresh.view(resolver).shortcuts).toHaveLength(0);
      expect(() => fresh.edit(change, resolver, installed)).toThrow("shortcut");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// Rows of another agent, as the computer sends them.
const codex = (n: number, more: Partial<WaitingItem> = {}): WaitingItem => ({
  key: "00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  source: "codex",
  name: "样本 " + n,
  state: "finished",
  at: now - n * 60_000,
  line: "第 " + n + " 份核对完了。",
  seen: false,
  canReply: false,
  ...more,
});
test("a row of Codex says how it stands in the words of the menu on the Mac", () => {
  const line = "三处差异已定位。",
    ask = "先改哪一处？";
  for (const [more, words] of [
    [{ state: "queued", line, ask }, "已排队"],
    [{ state: "failed", line, ask }, "失败：" + line],
    [{ state: "failed", line: undefined }, "失败"],
    [{ state: "question", line, ask }, ask],
    // A question that must not be shown arrives as dots.
    [{ state: "question", line, ask: "…" }, line],
    [{ state: "question", line: undefined, ask: "…" }, "有问题要问你"],
    [{ state: "question", line: undefined }, "有问题要问你"],
    [{ state: "finished", line, ask }, line],
    [{ state: "finished", line: undefined, ask }, ask],
    [{ state: "finished", line: undefined, ask: "…" }, "写完了"],
    [{ state: "finished", line: undefined }, "写完了"],
  ] as [Partial<WaitingItem>, string][])
    expect([more, waitingWords(codex(1, more))]).toEqual([more, words]);
  const mac = readFileSync(join(import.meta.dir, "../macos/Waiting.swift"), "utf8");
  for (const [zh, en] of [
    ["已排队", "Queued"],
    ["失败：", "Failed: "],
    ["失败", "Failed"],
    ["有问题要问你", "Has a question for you"],
    ["写完了", "Finished"],
  ])
    expect(mac).toContain(`say("${zh}", "${en}")`);
});
test("a row of Codex can only be read, and says where to answer", () => {
  for (const state of [undefined, "finished", "failed", "question"] as const) {
    expect(answerAt("", state)).toBe("请在电脑上的 Codex 窗口里回复");
    expect(answerAt("书房", state)).toBe("请在 书房 上的 Codex 窗口里回复");
  }
  // His answer waits there already. One more would be a second one.
  expect(answerAt("", "queued")).toBe("已排队，在电脑上打开这个会话就会处理");
  expect(answerAt("书房", "queued")).toBe("已排队，在 书房 上打开这个会话就会处理");
});
test("when Codex cannot be read the line says where the reason is to be found", () => {
  expect(unreadableAt()).toBe("Mac 现在读不到 Codex，在 Mac 上运行 ./omp-pocket codex 看原因");
  expect(unreadableAt("书房")).toBe("书房 现在读不到 Codex，在那台电脑上运行 ./omp-pocket codex 看原因");
});
test("a wait of a day or more is told in days, as in the menu on the Mac", () => {
  const minute = 60_000,
    day = 24 * 60 * minute;
  for (const [ms, words] of [
    [0, "1 分钟"],
    [42 * minute, "42 分钟"],
    [day - 1, "23 小时 59 分"],
    [day, "1 天"],
    [2 * day - 1, "1 天"],
    [7 * day - 1, "6 天"],
  ] as const)
    expect([ms, waited(ms)]).toEqual([ms, words]);
  expect(readFileSync(join(import.meta.dir, "../macos/Waiting.swift"), "utf8")).toMatch(
    /24 \* 60\), "天", "day"/,
  );
  // How long a session has been at work is told as before.
  expect(ran(7 * day - minute)).toBe("167 小时 59 分");
});
test("the group of Codex shows what the computer sent and in that order, or is not there", () => {
  const rows = [codex(3), codex(1), codex(2, { seen: true, name: "" })];
  expect(codexGroup({ waiting: rows })).toEqual({ rows, unreadable: false });
  // "Cannot read" is never the same as "nobody waits".
  expect(codexGroup({ waiting: [], waitingUnreadable: true })).toEqual({ rows: [], unreadable: true });
  expect(codexGroup({ waitingUnreadable: true })).toEqual({ rows: [], unreadable: true });
  expect(codexGroup({ waiting: rows, waitingUnreadable: true })).toEqual({ rows, unreadable: true });
  // An older computer, one that does not watch Codex, and one where nobody waits.
  for (const none of [undefined, {}, { waiting: [] }]) expect(codexGroup(none)).toBeUndefined();
  // Switched off while the list is open.
  expect(codexGroup({}, rows)).toBeUndefined();
});
test("while a list stays open its rows neither move nor turn grey, and a new one comes last", () => {
  const [a, b, c] = [codex(1), codex(2), codex(3)],
    shown = codexGroup({ waiting: [a, b] })!.rows;
  // Seen, in another order, with other words. One session went on, and another has finished since.
  const later = [c, { ...b, seen: true, state: "queued" as const, line: undefined }];
  expect(codexGroup({ waiting: later }, shown)?.rows).toEqual([a, b, c]);
  expect(codexGroup({ waiting: [] }, shown)?.rows).toEqual([a, b]);
  expect(codexGroup({ waiting: [], waitingUnreadable: true }, shown)).toEqual({
    rows: [a, b],
    unreadable: true,
  });
  // Opened again.
  expect(codexGroup({ waiting: later })?.rows).toEqual(later);
});
test("rows of Codex that nobody has seen count with what counts today", () => {
  const ticket: Ticket = { ...event, kind: "finished", count: 0, id: uuid, ref, reply: true, unread: true };
  const rows = [codex(1), codex(2, { seen: true }), codex(3, { state: "failed" })];
  expect(inboxCount([], [ticket], rows)).toBe(3);
  expect(inboxCount([], [ticket], [rows[1]])).toBe(1);
  expect(inboxCount([], [ticket], undefined)).toBe(1);
  expect(inboxCount([], [], [codex(4, { state: "queued", seen: true })])).toBe(0);
});

test("an alert leads to a result, to a session, or to the list, and there to its row of Codex", () => {
  const ticket = (id: string, room: string): Ticket => ({
    ...{ ...event, kind: "finished", count: 0, ref, reply: true },
    id,
    room,
  });
  const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
  // The second session is gone. Its last result comes first.
  const open = { id: id(1) } as Room,
    results = [ticket(id(11), open.id), ticket(id(12), id(2)), ticket(id(13), id(2))],
    rows = [codex(1), codex(2, { seen: true }), codex(3, { state: "queued" })];
  const leads = (to: string, more: { waiting?: WaitingItem[]; allowed?: boolean } = {}) =>
    destination(to, { rooms: [open], results, waiting: rows, allowed: true, ...more });
  for (const row of rows) expect(leads(row.key)).toEqual({ row: row.key });
  // A reply that is gone, a session nobody knows and an alert that names nothing: the list as it is.
  for (const none of [codex(4).key, id(3), ""]) expect([none, leads(none)]).toEqual([none, {}]);
  for (const waiting of [[], undefined]) expect(leads(codex(1).key, { waiting })).toEqual({});
  // Everything of OMP as before, with and without rows of Codex.
  for (const waiting of [rows, undefined]) {
    expect(leads(open.id, { waiting })).toEqual({ room: open.id });
    expect(leads(id(11), { waiting })).toEqual({ result: results[0] });
    expect(leads(id(2), { waiting })).toEqual({ result: results[1] });
    // A page that may only watch is not shown a result.
    expect(leads(id(11), { waiting, allowed: false })).toEqual({});
    expect(leads(open.id, { waiting, allowed: false })).toEqual({ room: open.id });
  }
});

test("the list goes to the row of an alert until that stands in the middle, a tall one at its top", () => {
  const list = { top: 100, height: 400 };
  for (const [row, way] of [
    // Below the list, above it, and there already.
    [{ top: 900, height: 60 }, 630],
    [{ top: -200, height: 60 }, -470],
    [{ top: 270, height: 60 }, 0],
    // As tall as the list, and taller: a phone on its side with the largest text.
    [{ top: 900, height: 400 }, 800],
    [{ top: 900, height: 520 }, 800],
  ] as const)
    expect([row, toMiddle(row, list)]).toEqual([row, way]);
});

test("the alerts page says when a Mac lets an alert wait, and nothing new without that", () => {
  const push = { mode: "all", key: "", failed: false } as const,
    rule =
      "你在 Mac 前、菜单栏程序（2.15 或更新）也开着时，完成、失败和以问句结尾的结果先不响，进度也不发。等你离开（Mac 锁屏，或 5 分钟没碰键盘鼠标），没看过的结果合成一条响一次。弹出题目、等你批准、改稿回来和菜单栏里不列的会话，照旧马上响。",
    progress = "工作中的进展要选「关键节点和进度」才会提醒。",
    status =
      "在 Pocket 里看过的不再推送。锁屏只显示状态、时间和还没看的条数，不含会话名、命令、正文和文件名。",
    words =
      "在 Pocket 里看过的不再推送。文字由 OMP 或 Codex 写，可能含文件名，人名、公司名和金额也会照原样显示。Pocket 会去掉链接、路径和像密钥的字符，但认不全，请不要把密码和验证码写进对话。锁屏时想隐藏，可在 iPhone「设置 → 通知 → OMP Pocket → 显示预览」选「解锁时」。";
  for (const [more, before, after] of [
    [{}, "", status],
    [{ detail: null }, "", status],
    [{ detail: false, mode: "important" }, "", status],
    [{ detail: false, mode: "off" }, "", status],
    [{ detail: true }, "", words],
    [{ detail: true, mode: "important" }, progress, words],
  ] as const) {
    // As in 2.14.1, but for the name of Codex, whose replies an alert can show since 2.15.0.
    expect(alertRules({ ...push, ...more })).toBe(before + after);
    expect(alertRules({ ...push, ...more, rests: true })).toBe(before + rule + after);
  }
});

// The page looks once a second. The test moves the clock.
function watcher(more: { demo?: boolean; site?: string; version?: number; control?: boolean } = {}) {
  const [a, b] = [codex(1), codex(2)];
  const at = {
    now: 5_000_000,
    hidden: false,
    // A phone. What a browser says of the focus there is nobody's business.
    fine: false,
    focused: false,
    online: true,
    front: [a.key] as string[] | undefined,
    sent: [] as unknown[],
    list: [a, b],
    epoch: 7,
    refuse: false,
  };
  const rows = seenRows({
    demo: false,
    site: "",
    ...more,
    catalog: () => ({
      version: more.version ?? 31,
      client: { id: uuid, control: more.control ?? true, epoch: at.epoch, connected: 1 },
      library: { waiting: at.list } as any,
    }),
    online: () => at.online,
    hidden: () => at.hidden,
    fine: () => at.fine,
    focused: () => at.focused,
    now: () => at.now,
    front: () => at.front,
    request: async (q) => {
      at.sent.push(q);
      if (at.refuse) throw Error("epoch");
      return { waiting: at.list.map((w) => (q.keys.includes(w.key) ? { ...w, seen: q.seen ?? true } : w)) };
    },
    replace: (waiting) => void (at.list = waiting),
  });
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      at.now += 1000;
      rows.look();
      await Promise.resolve();
    }
  };
  return { a, b, at, rows, pass };
}
test("a row of Codex in front for three seconds is told as seen, once, and the answer is the list", async () => {
  const { a, b, at, rows, pass } = watcher();
  rows.look();
  await pass(2);
  expect(at.sent).toEqual([]);
  await pass(1);
  expect(at.sent).toEqual([{ op: "waitingSeen", epoch: 7, keys: [a.key] }]);
  expect(at.list).toEqual([{ ...a, seen: true }, b]);
  // The other one is scrolled to later and has its own three seconds.
  at.front = [a.key, b.key];
  await pass(3);
  expect(at.sent).toHaveLength(1);
  await pass(1);
  expect(at.sent.slice(1)).toEqual([{ op: "waitingSeen", epoch: 7, keys: [b.key] }]);
  await pass(20);
  expect(at.sent).toHaveLength(2);
  // Opened again: the computer knows of both by now. Then another page takes one back.
  rows.again();
  await pass(4);
  expect(at.sent).toHaveLength(2);
  at.list = [a, { ...b, seen: true }];
  rows.again();
  await pass(4);
  expect(at.sent.slice(2)).toEqual([{ op: "waitingSeen", epoch: 7, keys: [a.key] }]);
});
test("a glance is not a look: hidden, covered, scrolled away or asleep, the three seconds start over", async () => {
  const breaks: [string, (w: ReturnType<typeof watcher>) => void | Promise<void>][] = [
    [
      "covered or scrolled away",
      async ({ at, a, pass }) => {
        at.front = [];
        await pass(1);
        at.front = [a.key];
      },
    ],
    [
      "hidden",
      async ({ at, pass }) => {
        at.hidden = true;
        await pass(9);
        at.hidden = false;
      },
    ],
    // Shorter than two looks. The page hears of it by itself.
    ["hidden for a moment", ({ rows }) => rows.again()],
    // A lid that was closed says nothing before, and the clock is hours on.
    ["asleep", ({ at }) => void (at.now += 3_600_000)],
    [
      "offline",
      async ({ at, pass }) => {
        at.online = false;
        await pass(5);
        at.online = true;
      },
    ],
  ];
  for (const [name, gap] of breaks) {
    const w = watcher();
    w.rows.look();
    await w.pass(2);
    await gap(w);
    await w.pass(3);
    expect([name, w.at.sent]).toEqual([name, []]);
    await w.pass(1);
    expect([name, w.at.sent.length]).toEqual([name, 1]);
  }
});
test("on a desk a window counts as in front only while the owner works in it, on a phone while it is not hidden", async () => {
  for (const [fine, focused, told] of [
    [true, true, 1],
    [true, false, 0],
    [false, true, 1],
    [false, false, 1],
  ] as const) {
    const w = watcher();
    Object.assign(w.at, { fine, focused });
    await w.pass(12);
    expect([fine, focused, w.at.sent.length]).toEqual([fine, focused, told]);
  }
  // Another tab is in front of it.
  const tab = watcher();
  Object.assign(tab.at, { fine: true, focused: true, hidden: true });
  await tab.pass(12);
  expect(tab.at.sent).toEqual([]);
  // A report that did not arrive is made again after another program was in front, and only then. What
  // was taken back stays so.
  const missed = watcher();
  Object.assign(missed.at, { fine: true, focused: true });
  const leaves = async () => {
    missed.at.focused = false;
    await missed.pass(5);
    missed.at.focused = true;
    await missed.pass(20);
    return missed.at.sent.splice(0).length;
  };
  missed.at.refuse = true;
  await missed.pass(20);
  expect(missed.at.sent.splice(0)).toHaveLength(1);
  missed.at.refuse = false;
  await missed.pass(60);
  expect(missed.at.sent).toEqual([]);
  expect(await leaves()).toBe(1);
  await missed.rows.send([missed.a.key], false);
  missed.at.sent.splice(0);
  expect(await leaves()).toBe(0);
  // Back from another program: three seconds from then on.
  const w = watcher();
  Object.assign(w.at, { fine: true, focused: true });
  await w.pass(3);
  w.at.focused = false;
  await w.pass(9);
  w.at.focused = true;
  await w.pass(3);
  expect(w.at.sent).toEqual([]);
  await w.pass(1);
  expect(w.at.sent).toHaveLength(1);
});
test("nothing is told from a page that nobody looks at, of another computer, of the demo or to an older one", async () => {
  for (const more of [
    { site: "https://office.example.com" },
    { demo: true },
    { version: 30 },
    { version: 0 },
    { control: false },
  ]) {
    const w = watcher(more);
    await w.pass(12);
    expect([more, w.at.sent, w.at.list]).toEqual([more, [], [w.a, w.b]]);
  }
  for (const state of [{ hidden: true }, { online: false }, { front: [] }, { front: undefined }]) {
    const w = watcher();
    Object.assign(w.at, state);
    await w.pass(12);
    expect([state, w.at.sent]).toEqual([state, []]);
  }
});
test("a computer that refuses is not asked again and again, and a stale answer changes nothing", async () => {
  const w = watcher();
  w.at.refuse = true;
  await w.pass(12);
  expect(w.at.sent).toHaveLength(1);
  expect(w.at.list).toEqual([w.a, w.b]);
  // The page belongs to another pairing by the time the answer is there.
  const other = watcher();
  other.rows.look();
  await other.pass(2);
  other.at.now += 1000;
  other.rows.look();
  other.at.epoch++;
  await Bun.sleep(0);
  expect(other.at.sent).toHaveLength(1);
  expect(other.at.list).toEqual([other.a, other.b]);
});
test("one tap marks all as seen with a message for OMP and one for Codex, and so does its undo", async () => {
  const ticket: Ticket = { ...event, kind: "finished", count: 0, id: uuid, ref, reply: true, unread: true };
  const room: Room = { ...fake().snapshot(), asks: true, askedAt: now + 9000 };
  const rows = [codex(1), codex(2, { seen: true }), codex(3)],
    keys = [rows[0].key, rows[2].key];
  const said: unknown[] = [];
  let saves = true;
  const to = {
    manage: async (change: Organize) => (said.push(change), true),
    saw: async (keys: string[], seen: boolean) => (said.push({ keys, seen }), saves),
  };
  const all = clearable([room], [ticket], rows);
  expect(all).toEqual({ tasks: [uuid], asked: [{ room: room.id, at: now + 9000 }], keys, count: 4 });
  const change = { kind: "caughtUp", tasks: all.tasks, asked: all.asked };
  expect(await clearAll(all, true, to)).toBe(true);
  expect(said.splice(0)).toEqual([
    { keys, seen: true },
    { ...change, value: true },
  ]);
  expect(await clearAll(all, false, to)).toBe(true);
  expect(said.splice(0)).toEqual([
    { keys, seen: false },
    { ...change, value: false },
  ]);
  // The rows keep their look in the open list, but are done.
  expect(clearable([], [], rows, all, new Set(keys)).count).toBe(0);
  // Only rows of Codex, only results of OMP: nothing is sent for what is not there.
  const alone = clearable([], [], rows);
  expect(alone).toEqual({ tasks: [], asked: [], keys, count: 2 });
  await clearAll(alone, true, to);
  await clearAll(clearable([], [ticket], [rows[1]]), true, to);
  expect(said.splice(0)).toEqual([
    { keys, seen: true },
    { kind: "caughtUp", tasks: [uuid], asked: [], value: true },
  ]);
  // When Codex says no, OMP hears nothing: its results would leave the list, and with them the way back.
  saves = false;
  expect(await clearAll(all, true, to)).toBe(false);
  expect(said).toEqual([{ keys, seen: true }]);
});
test("a tap on mark all, and its undo, is the last word on a row until the list is opened again", async () => {
  const { a, at, rows, pass } = watcher();
  rows.look();
  await pass(1);
  expect(await rows.send([a.key], true)).toBe(true);
  expect(await rows.send([a.key], false)).toBe(true);
  expect(at.sent).toEqual([
    { op: "waitingSeen", epoch: 7, keys: [a.key], seen: true },
    { op: "waitingSeen", epoch: 7, keys: [a.key], seen: false },
  ]);
  // Otherwise the undo would last three seconds.
  await pass(12);
  expect(at.sent).toHaveLength(2);
  expect(at.list[0].seen).toBe(false);
  // The demo has no computer. Its rows change on the page alone.
  const demo = watcher({ demo: true });
  expect(await demo.rows.send([demo.b.key], true)).toBe(true);
  expect(demo.at.list).toEqual([demo.a, { ...demo.b, seen: true }]);
  expect(demo.at.sent).toEqual([]);
  // A page of another computer cannot say it.
  const peer = watcher({ site: "https://office.example.com" });
  expect(await peer.rows.send([peer.a.key], true)).toBe(false);
  expect(peer.at.sent).toEqual([]);
});
