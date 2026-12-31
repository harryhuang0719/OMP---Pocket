// Which OMP windows wait for the owner. Every conversation file here is made up, in a folder of
// its own that is removed afterwards.
import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeBridge, printed, sharedHosts, type Host } from "../src/collab.ts";
import { attachShared, peerPids } from "../src/desktop.ts";
import { journalTail, MacCatalog, savedSessions, tailBytes } from "../src/mac-catalog.ts";
import { OmpWatch, type Linked, type OmpWindow } from "../src/waiting-omp.ts";
import { waitingKey, type Candidate } from "../src/waiting-types.ts";
import { scratchRoot } from "./scratch.mjs";

const root = mkdtempSync(join(scratchRoot(), "opk-waiting-omp-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => void setSystemTime());
const minute = 60_000,
  hour = 60 * minute,
  noon = Date.UTC(2027, 0, 4, 12);
const text = (words: string) => [{ type: "text", text: words }];

// One conversation with its file. Times are minutes after noon.
class Talk implements OmpWindow {
  readonly id: string = crypto.randomUUID();
  readonly access = "control";
  readonly file: string;
  title?: string;
  folder?: string;
  // OMP's own list says that this window waits for input.
  asks?: boolean;
  private n = 0;
  constructor(more: { title?: string; folder?: string } = {}) {
    Object.assign(this, more);
    this.file = join(root, "2027-01-04_" + this.id + ".jsonl");
    this.raw(JSON.stringify({ type: "session", id: this.id, cwd: root }) + "\n");
  }
  raw(words: string) {
    appendFileSync(this.file, words, { mode: 0o600 });
    return this;
  }
  // The id of the entry that was written last.
  get last() {
    return "e" + this.n;
  }
  entry(at: number, e: object) {
    const timestamp = new Date(noon + at * minute).toISOString();
    return this.raw(JSON.stringify({ id: "e" + ++this.n, parentId: null, timestamp, ...e }) + "\n");
  }
  message(at: number, message: object) {
    return this.entry(at, { type: "message", message });
  }
  owner(at: number, words = "请核对样本") {
    return this.message(at, { role: "user", content: text(words) });
  }
  // Sent from Pocket on a phone. For OMP that is an entry of another kind.
  phone(at: number, words = "请核对样本") {
    const e = { customType: "collab-prompt", details: { from: "Pocket" }, display: true, content: words };
    return this.entry(at, { type: "custom_message", ...e });
  }
  calls(at: number, name: string, args: object = {}, words = "") {
    const call = { type: "toolCall", id: "call-" + this.n, name, arguments: args };
    const content = [...(words ? text(words) : []), call];
    return this.message(at, { role: "assistant", stopReason: "toolUse", content });
  }
  // What the call before came back with.
  result(at: number, toolName = "bash", toolCallId = "call-" + (this.n - 1)) {
    return this.message(at, {
      role: "toolResult",
      toolName,
      toolCallId,
      isError: false,
      content: text("(output)"),
    });
  }
  // The model did not answer, or the owner pressed Esc.
  fails(at: number, stopReason = "error") {
    const errorMessage = "529 overloaded, key sk-ant-SECRET123456";
    return this.message(at, { role: "assistant", stopReason, errorMessage, content: [] });
  }
  says(at: number, words: string, stopReason = "stop") {
    return this.message(at, { role: "assistant", stopReason, content: text(words) });
  }
}
const key = (t: Talk, anchor: string, ...more: string[]) => waitingKey("omp", t.id, anchor, ...more);
// One computer with these windows open.
function look(windows: OmpWindow[], more: Partial<ConstructorParameters<typeof OmpWatch>[0]> = {}) {
  const watch = new OmpWatch({ windows: () => windows, now: () => noon + 10 * hour, ...more });
  return async () => {
    const offer = await watch.read();
    if (!("candidates" in offer)) throw Error("unreadable: " + offer.unreadable);
    return offer.candidates;
  };
}

test("a finished reply waits since the time it was written", async () => {
  const talk = new Talk({ title: "账本对账" }).owner(0).says(2, "三处差异已经定位。明细在表里。");
  expect(await look([talk])()).toEqual([
    {
      key: key(talk, "e2"),
      source: "omp",
      name: "账本对账",
      state: "finished",
      at: noon + 2 * minute,
      line: "三处差异已经定位。明细在表里。",
      session: talk.id,
    },
  ]);
});

test("a message of a person ends the waiting, typed at the Mac or sent from Pocket", async () => {
  const mac = new Talk().owner(0).says(2, "整理好了。").owner(3, "再加一列"),
    phone = new Talk().owner(0).says(2, "整理好了。").phone(3, "再加一列");
  expect(await look([mac, phone])()).toEqual([]);
});

test("a message of another agent or of OMP itself leaves the reply waiting", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。");
  const content = text("样本 B 已经交接");
  talk.message(3, { role: "user", content, attribution: "agent" });
  talk.message(4, { role: "user", content, synthetic: true });
  talk.entry(5, { type: "custom_message", customType: "async-result", content: "(notice)", display: true });
  talk.entry(6, { type: "compaction", summary: "", firstKeptEntryId: "e1", tokensBefore: 1 });
  expect(await look([talk])()).toMatchObject([{ key: key(talk, "e2"), at: noon + 2 * minute }]);
});

test("work that OMP begins by itself takes the reply away until the next one is there", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。").calls(40, "bash");
  const again = look([talk]);
  expect(await again()).toEqual([]);
  talk.result(41);
  expect(await again()).toEqual([]);
  talk.says(45, "新的样本也核对过了。");
  expect(await again()).toMatchObject([
    { key: key(talk, "e5"), at: noon + 45 * minute, line: "新的样本也核对过了。" },
  ]);
});

test("a reply that ran into the limit of its length is a final reply too", async () => {
  const talk = new Talk().owner(0).says(2, "整理了前两份。", "length");
  expect(await look([talk])()).toMatchObject([{ key: key(talk, "e2"), state: "finished" }]);
});

test("an error of the model is a failure, without the words of an older reply", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。").calls(30, "bash").result(31).fails(32);
  expect(await look([talk])()).toEqual([
    {
      key: key(talk, "e5"),
      source: "omp",
      name: "",
      state: "failed",
      at: noon + 32 * minute,
      session: talk.id,
    },
  ]);
});

test("a run that the owner stopped offers nothing", async () => {
  const first = new Talk().owner(0).fails(2, "aborted"),
    later = new Talk().owner(0).says(2, "整理好了。").calls(30, "bash").fails(31, "aborted");
  expect(await look([first, later])()).toEqual([]);
});

test("an addition within a quarter of an hour keeps key and time, a later one is new", async () => {
  const talk = new Talk().owner(0).says(2, "三处差异已经定位，明细写在表里。");
  const again = look([talk]);
  await again();
  talk.calls(10, "bash").result(11).says(17, "补充：附注也改好了。");
  expect(await again()).toMatchObject([
    { key: key(talk, "e2"), at: noon + 2 * minute, line: "补充：附注也改好了。" },
  ]);
  // Counted from the first one, not from the last.
  talk.calls(18, "bash").result(19).says(17.1, "汇总表也重新导出了。");
  expect(await again()).toMatchObject([
    { key: key(talk, talk.last), at: noon + 17.1 * minute, line: "汇总表也重新导出了。" },
  ]);
  talk.says(30, "日志清理过了。");
  expect(await again()).toMatchObject([{ key: key(talk, "e8"), at: noon + 17.1 * minute }]);
  // By itself, hours later.
  talk.says(300, "夜间的核对也通过了。");
  expect(await again()).toMatchObject([{ key: key(talk, talk.last), at: noon + 300 * minute }]);
});

const over = (status: string) => ({
  ...{ type: "custom_message", customType: "async-result", content: "(notice)", display: true },
  details: { jobs: [{ jobId: "job-1", type: "bash", status }] },
});

test("a question, a longer reply, an announced result and what follows a failure are news, however soon", async () => {
  const told = (details: object) => ({ role: "toolResult", toolName: "bash", toolCallId: "call-2", details });
  // Whether the reply after the first one still counts as that one.
  const same = async (first: string, next: (t: Talk) => Talk) => {
    const talk = new Talk().owner(0).says(1, first),
      again = look([talk]);
    await again();
    const [now] = await (next(talk), again());
    expect(now!.at === noon + minute).toBe(now!.key === key(talk, "e2"));
    return now!.key === key(talk, "e2");
  };
  const plain = "三份都核对完了，差异三处。";
  expect({
    shorter: await same(plain, (t) => t.says(3, "附注也改好了。")),
    // As Brief counts: blanks around it left out.
    blanks: await same(plain, (t) => t.says(3, " 三份都核对过了，差异两处\n")),
    // Measured by the first one, not by the last.
    twice: await same(plain, (t) => t.says(3, "附注也好了。").says(4, "汇总表也重新导出了。")),
    long: await same(plain, (t) => t.says(3, "三份都核对过了，差异两处。")),
    question: await same(plain, (t) => t.says(3, "要我回退这次改动吗？")),
    announced: await same("测试在后台跑，跑完我再汇报。", (t) => t.says(3, "测试全过。")),
    failure: await same(plain, (t) => t.calls(3, "bash").result(4).fails(5).says(8, "结论有变。")),
    // OMP was told of a task in the background that is over.
    done: await same(plain, (t) => t.entry(3, over("completed")).says(4, "测试也过了。")),
    broke: await same(plain, (t) => t.entry(3, over("failed")).says(4, "有两项没过。")),
    late: await same(plain, (t) => t.entry(3, over("timed_out")).says(4, "测试没跑完。")),
    // OMP waited for it, or for a helper.
    waited: await same(plain, (t) =>
      t
        .calls(3, "bash")
        .message(4, told({ op: "wait", jobs: [{ id: "job-1", status: "failed" }] }))
        .says(5, "有两项没过。"),
    ),
    helper: await same(plain, (t) =>
      t
        .calls(3, "task")
        .message(4, told({ async: { state: "failed", type: "task", jobId: "job-1" } }))
        .says(5, "没有做完。"),
    ),
    fine: await same(plain, (t) =>
      t
        .calls(3, "bash")
        .message(4, told({ op: "wait", jobs: [{ id: "job-1", status: "completed" }] }))
        .says(5, "测试也过了。"),
    ),
  }).toEqual({
    ...{ shorter: true, blanks: true, twice: true, done: true, fine: true },
    ...{ long: false, question: false, announced: false, failure: false },
    ...{ broke: false, late: false, waited: false, helper: false },
  });
});

test("a task in the background that was cancelled is no failure, so what follows may be an addition", async () => {
  const talk = new Talk().owner(0).says(1, "三份都核对完了，差异三处。"),
    again = look([talk]);
  await again();
  talk.entry(3, over("cancelled")).says(4, "测试停掉了。");
  expect(await again()).toMatchObject([{ key: key(talk, "e2"), at: noon + minute, line: "测试停掉了。" }]);
});

// A mere announcement, and a look at it with a link or without.
const coming = "测试在后台跑，跑完我再汇报。";
function announced(words = coming, talk = new Talk().owner(0)) {
  talk.says(1, words);
  const anchor = talk.last,
    o = { now: noon + minute, state: undefined as Linked | undefined };
  const again = look([talk], { now: () => o.now, linked: () => o.state });
  // At this minute, and what the link says then.
  const at = async (minutes: number, state?: Linked) => {
    Object.assign(o, { now: noon + minutes * minute, state });
    return (await again())[0];
  };
  return { talk, at, key: key(talk, anchor) };
}

test("a reply that only says that a result will come is not offered while OMP is at it, and the result is", async () => {
  const talk = new Talk().owner(0).says(1, "三处差异已经定位。").says(2, coming),
    again = look([talk], { now: () => noon + 3.1 * minute });
  expect(await again()).toEqual([]);
  talk.says(3, "测试全过。");
  expect(await again()).toMatchObject([{ key: key(talk, "e4"), at: noon + 3 * minute, line: "测试全过。" }]);
  // Work that ends without a word leaves the last result standing.
  const silent = new Talk().owner(0).says(1, "三处差异已经定位。").says(2, coming);
  silent.calls(3, "bash").result(4).says(5, "");
  expect(await look([silent])()).toMatchObject([{ key: key(silent, "e2"), line: "三处差异已经定位。" }]);
  // One that says more, or asks, is offered with the rest.
  const more = new Talk().owner(0).says(1, "三处差异已经定位，测试在后台跑，跑完我再汇报。"),
    asks = new Talk().owner(0).says(1, coming + "要先发布吗？");
  const [rest, asked] = await look([more, asks])();
  expect(rest).toMatchObject({ key: key(more, "e2"), state: "finished", line: "三处差异已经定位。" });
  expect(asked).toMatchObject({ key: key(asks, "e2"), state: "question", ask: "要先发布吗？" });
  expect(asked).not.toHaveProperty("line");
  // Also when the question itself speaks of what is to come.
  const when = "测试在后台跑，要等它跑完再发布吗？";
  expect(await look([new Talk().owner(0).says(1, when)])()).toMatchObject([{ state: "question", ask: when }]);
});

test("only one short paragraph that says nothing else is a mere announcement", async () => {
  const long = (end: string) => "跑完我再汇报，".repeat(28) + end;
  const still = "The whole test suite is still running in the background, I will report when it is done.";
  const mere = {
    plain: coming,
    server: "开发服务器已在后台运行。",
    english: "Build is running in the background.",
    bold: "**测试在后台跑，跑完我再汇报。**",
    "a mark at the end": coming + " 🚀",
    "two lines": "测试已经放到后台运行了。\n跑完我再汇报。",
    "about a password": "密码重置脚本在后台跑，跑完我再汇报。",
    "200 characters": long("再汇报。"),
  };
  const more = {
    "201 characters": long("再汇报了。"),
    "two paragraphs": "测试已经放到后台运行了。\n\n另外三处差异都已经改好。",
    "two that sound alike": "开发服务器已经在后台运行。\n\n数据库也在后台运行。",
    "another line": "全部测试已经放到后台运行了\n另外三处差异都已经改好",
    // Of this line only the first sentence is shown.
    "after the first sentence": still + " Two rows were wrong.",
    "a list": "- 开发服务器已在后台运行\n- 数据库也在后台运行",
    "one item": "1、开发服务器已在后台运行",
  };
  const offered = async (all: Record<string, string>) => {
    const rows = [];
    for (const [what, words] of Object.entries(all)) {
      const row = await announced(words).at(1.1);
      rows.push([what, row ? (row.seen ?? row.line) : "not yet"]);
    }
    return Object.fromEntries(rows);
  };
  expect(await offered(mere)).toEqual(Object.fromEntries(Object.keys(mere).map((what) => [what, "not yet"])));
  // The others are replies. When the first line only announces something it is shown all the same.
  const shown = await offered(more);
  expect(Object.values(shown)).not.toContain("not yet");
  expect(shown).toMatchObject({
    "two paragraphs": "测试已经放到后台运行了。",
    "another line": "全部测试已经放到后台运行了",
    "after the first sentence": still,
  });
});

test("while a link says that OMP works an announcement is not offered", async () => {
  const { talk, at } = announced();
  for (const minutes of [1.1, 12, 300]) expect(await at(minutes, { working: true })).toBeUndefined();
  talk.says(301, "测试全过。");
  expect(await at(301.1, { working: false })).toMatchObject({
    ...{ key: key(talk, "e3"), at: noon + 301 * minute, line: "测试全过。" },
  });
});

test("what sounds like an announcement is a result when a link says that OMP is idle", async () => {
  const idle = { working: false },
    row = announced("开发服务器已在后台运行。");
  const now = await row.at(1.1, idle);
  expect(now).toEqual({
    ...{ key: row.key, source: "omp", name: "", state: "finished", at: noon + minute },
    ...{ line: "开发服务器已在后台运行。", session: row.talk.id },
  });
  // A link that is lost takes nothing back, neither at once nor later.
  for (const minutes of [2, 12, 60]) expect(await row.at(minutes)).toEqual(now!);
  expect(await row.at(61, idle)).toEqual(now!);
  // Until a link says something else. OMP had only just begun with it.
  expect(await row.at(62, { working: true })).toBeUndefined();
  expect(await row.at(63)).toEqual({ ...now!, seen: true });
  // The word of the link was about this reply and not about the next one.
  const next = announced("开发服务器已在后台运行。");
  await next.at(1.1, idle);
  next.talk.calls(2, "bash").result(2).says(3, coming);
  expect(await next.at(3.1)).toBeUndefined();
  expect(await next.at(3.2, idle)).toMatchObject({ key: key(next.talk, "e5"), at: noon + 3 * minute });
  next.talk.says(6, "测试全过。");
  expect(await next.at(6.1, idle)).toMatchObject({ key: key(next.talk, "e6"), at: noon + 6 * minute });
});

test("like any other reply it may only add something to the one before it", async () => {
  const idle = { working: false },
    before = () => new Talk().owner(0).says(0.5, "三份都核对完了，差异三处，明细写在表里。");
  const added = announced("开发服务器已在后台运行。", before());
  expect(await added.at(1.1, idle)).toMatchObject({
    ...{ key: key(added.talk, "e2"), at: noon + 0.5 * minute, line: "开发服务器已在后台运行。" },
  });
  added.talk.says(3, "测试全过。");
  expect(await added.at(3.1, idle)).toMatchObject({ key: key(added.talk, "e4"), at: noon + 3 * minute });
  // And only a person answers a question.
  const asked = announced(
    "开发服务器已在后台运行。",
    new Talk().owner(0).says(0.5, "三份都核对完了，差异三处。要发布吗？"),
  );
  expect(await asked.at(1.1, idle)).toMatchObject({
    ...{ key: key(asked.talk, "e2"), state: "question", ask: "要发布吗？" },
    line: "开发服务器已在后台运行。",
  });
});

test("without a link an announcement is listed as seen once it has stood for ten minutes", async () => {
  // Nothing stood before it. What did is the next test.
  const row = announced("开发服务器已在后台运行。"),
    { talk, at } = row;
  expect(await at(1.1)).toBeUndefined();
  expect(await at(10.9)).toBeUndefined();
  const listed: Candidate = {
    ...{ key: row.key, source: "omp", name: "", state: "finished", at: noon + minute },
    ...{ line: "开发服务器已在后台运行。", seen: true, session: talk.id },
  };
  expect(await at(11)).toEqual(listed);
  // Whatever OMP writes says that it is still there. The time stays that of the reply.
  talk.entry(12, over("completed"));
  expect(await at(12.1)).toBeUndefined();
  expect(await at(21.9)).toBeUndefined();
  expect(await at(22)).toEqual(listed);
  // A clock that was set back does not hide it for long.
  expect(await at(-60)).toEqual(listed);
  // A Pocket that has not seen it before.
  expect(await look([talk])()).toEqual([listed]);
  talk.says(23, "测试全过。");
  const [result] = await look([talk])();
  expect(result).toMatchObject({ key: key(talk, "e4"), at: noon + 23 * minute, line: "测试全过。" });
  expect(result).not.toHaveProperty("seen");
  // However soon it comes, however short it is, and also when the announcement itself was not shown.
  for (const words of [coming, "密码重置脚本在后台跑，跑完我再汇报。"]) {
    const quick = announced(words);
    await quick.at(1.1);
    quick.talk.says(2, "过了。");
    expect(await quick.at(2.1)).toMatchObject({ key: key(quick.talk, "e3"), at: noon + 2 * minute });
    expect(await quick.at(2.1)).not.toHaveProperty("seen");
  }
});

test("what stood before an announcement stands again when no result has come for ten minutes", async () => {
  const before = "三份都核对完了，差异三处。要我回退这次改动吗？",
    row = announced("开发服务器已在后台运行。", new Talk().owner(0).says(0.5, before)),
    { talk, at } = row;
  // With its own key, so its own mark says whether it was seen. The announcement took nothing back.
  const asked: Candidate = {
    ...{ key: key(talk, "e2"), source: "omp", name: "", state: "question", at: noon + 0.5 * minute },
    ...{ line: "三份都核对完了，差异三处。", ask: "要我回退这次改动吗？", session: talk.id },
  };
  // Nobody has a link, so OMP may still be at it.
  expect(await at(1.1)).toBeUndefined();
  expect(await at(10.9)).toBeUndefined();
  expect(await at(11)).toEqual(asked);
  // Whatever OMP writes says that it is still there.
  talk.entry(12, over("completed"));
  expect(await at(21.9)).toBeUndefined();
  expect(await at(22)).toEqual(asked);
  // A Pocket that has not seen it before.
  expect(await look([talk])()).toEqual([asked]);
  // The owner stopped what the announcement speaks of. That is no word about the reply.
  expect(await at(23, { working: false, stopped: true })).toEqual(asked);
  // A link that says that OMP is idle makes an addition of it, as before.
  expect(await at(24, { working: false })).toEqual({ ...asked, line: "开发服务器已在后台运行。" });
  // A finished reply that nobody answered stands again in the same way.
  const done = announced(coming, new Talk().owner(0).says(0.5, "整理好了。"));
  expect(await done.at(10.9)).toBeUndefined();
  expect(await done.at(11)).toEqual({
    ...{ key: key(done.talk, "e2"), source: "omp", name: "", state: "finished", at: noon + 0.5 * minute },
    ...{ line: "整理好了。", session: done.talk.id },
  });
  // The result is news all the same.
  done.talk.says(12, "测试全过。");
  expect(await done.at(12.1)).toMatchObject({ key: key(done.talk, "e4"), at: noon + 12 * minute });
});

test("a result that OMP still owed is news, also when it had said something else as well", async () => {
  for (const first of [
    "Tests are running, I will report.",
    "三处差异已经定位，测试在后台跑，跑完我再汇报。",
  ]) {
    const talk = new Talk().owner(0).says(1, first),
      again = look([talk]);
    expect(await again()).toMatchObject([{ key: key(talk, "e2"), at: noon + minute }]);
    talk.says(9, "Tests finished.");
    expect(await again()).toMatchObject([{ key: key(talk, "e3"), at: noon + 9 * minute }]);
  }
  // An addition may owe one too. It is still an addition itself.
  const more = new Talk().owner(0).says(1, "三份都核对完了，差异三处，明细写在表里。"),
    later = look([more]);
  await later();
  more.says(3, "附注改好了，测试在后台跑。");
  expect(await later()).toMatchObject([{ key: key(more, "e2"), at: noon + minute, line: "附注改好了。" }]);
  more.says(6, "测试全过。");
  expect(await later()).toMatchObject([{ key: key(more, "e4"), at: noon + 6 * minute }]);
  // Another mark at the end of the line is all that changed here. OMP owes nothing.
  const list = new Talk()
    .owner(0)
    .says(1, "- 三处差异已经定位；\n- 明细写在表里。")
    .says(3, "附注也改好了。");
  expect(await look([list])()).toMatchObject([{ key: key(list, "e2"), at: noon + minute }]);
});

test("what OMP adds after a result that it owed is measured by the reply that owed it", async () => {
  // Longer than the result and shorter than the first reply: an addition, as on the phone.
  const talk = new Talk().owner(0).says(1, "三处差异已经定位，测试在后台跑，跑完我再汇报。"),
    again = look([talk]);
  await again();
  talk.says(4, "测试全过。");
  expect(await again()).toMatchObject([{ key: key(talk, "e3"), at: noon + 4 * minute, line: "测试全过。" }]);
  talk.says(7, "汇总表重新导出了，见附件。");
  expect(await again()).toMatchObject([
    { key: key(talk, "e3"), at: noon + 4 * minute, line: "汇总表重新导出了，见附件。" },
  ]);
  // And a quarter of an hour counts from that reply, not from the result.
  talk.says(17, "归档了。");
  expect(await again()).toMatchObject([{ key: key(talk, "e5"), at: noon + 17 * minute, line: "归档了。" }]);
  // A question that the first reply asked stands for as long.
  const asked = new Talk().owner(0).says(1, coming + "要先发布吗？"),
    later = look([asked]);
  await later();
  asked.says(4, "测试全过。").says(7, "汇总表重新导出了，见附件。");
  expect(await later()).toMatchObject([
    {
      ...{ key: key(asked, "e3"), at: noon + 4 * minute, state: "question" },
      ...{ line: "汇总表重新导出了，见附件。", ask: "要先发布吗？" },
    },
  ]);
  asked.says(17, "归档了。");
  expect(await later()).toMatchObject([{ key: key(asked, "e5"), state: "finished", line: "归档了。" }]);
  expect((await later())[0]).not.toHaveProperty("ask");
});

test("an announcement takes no question back, and the result that follows it is news", async () => {
  const talk = new Talk().owner(0).says(1, "三份都核对完了。要我回退这次改动吗？").says(3, coming),
    again = look([talk], { now: () => noon + 5 * minute });
  expect(await again()).toEqual([]);
  talk.says(4, "测试全过。");
  expect(await again()).toMatchObject([
    {
      ...{ key: key(talk, "e4"), at: noon + 4 * minute, state: "question" },
      ...{ line: "测试全过。", ask: "要我回退这次改动吗？" },
    },
  ]);
  // One that is longer than the reply before it is a reply of its own, as it is without an announcement.
  const long = new Talk()
    .owner(0)
    .says(1, "要发布吗？")
    .says(3, coming)
    .says(4, "测试全过，共三百一十二项。");
  const [row] = await look([long])();
  expect(row).toMatchObject({ key: key(long, "e4"), state: "finished", line: "测试全过，共三百一十二项。" });
  expect(row).not.toHaveProperty("ask");
  // How long the announcement itself is does not matter: it is no reply to measure the next one by.
  const wordy = new Talk()
    .owner(0)
    .says(1, "三份都核对完了。要我回退这次改动吗？")
    .says(3, "全量测试还在后台跑，跑完我再第一时间向你汇报结果。")
    .says(4, "测试全过。");
  expect(await look([wordy])()).toMatchObject([
    { key: key(wordy, "e4"), state: "question", line: "测试全过。", ask: "要我回退这次改动吗？" },
  ]);
});

test("a question stands until a person answers it, whatever OMP adds to it", async () => {
  const talk = new Talk().owner(0).says(1, "三份都核对完了。要发布吗？");
  talk.calls(5, "bash").result(6).says(7, "日志清理完了。");
  const again = look([talk]);
  expect(await again()).toMatchObject([
    {
      key: key(talk, "e2"),
      state: "question",
      at: noon + minute,
      line: "日志清理完了。",
      ask: "要发布吗？",
    },
  ]);
  // An addition that is hidden takes no line away.
  const agent = { role: "user", content: text("新的登录密码是什么？"), attribution: "agent" },
    code = new Talk().owner(0).says(1, "三份都核对完了。要发布吗？").message(2, agent);
  expect(await look([code.says(3, "Tiger26 生效。")])()).toMatchObject([
    { key: key(code, "e2"), line: "三份都核对完了。", ask: "要发布吗？" },
  ]);
  // Later than that it is a result of its own.
  talk.says(30, "都归档了。");
  expect(await again()).toMatchObject([{ key: key(talk, "e6"), state: "finished" }]);
  expect((await again())[0]).not.toHaveProperty("ask");
  const answered = new Talk()
    .owner(0)
    .says(1, "三份都核对完了。要发布吗？")
    .owner(2, "发布")
    .says(3, "发布了。");
  expect(await look([answered])()).toMatchObject([{ key: key(answered, "e4"), state: "finished" }]);
});

test("the reply to the next message has a key of its own, however soon it comes", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。").owner(3, "再加一列").says(4, "加好了。");
  expect(await look([talk])()).toMatchObject([{ key: key(talk, "e4"), at: noon + 4 * minute }]);
  const failed = new Talk().owner(0).fails(2).owner(3, "再试一次").fails(4);
  expect(await look([failed])()).toMatchObject([{ key: key(failed, "e4"), at: noon + 4 * minute }]);
  // An end without words does not bring back what the owner has answered.
  const silent = new Talk().owner(0).says(2, "整理好了。").owner(3, "谢谢").says(4, "");
  expect(await look([silent])()).toEqual([]);
});

test("a reply without words neither waits by itself nor takes away the one before it", async () => {
  const silent = new Talk().owner(0).says(2, " "),
    talk = new Talk().owner(0).says(2, "三处差异已经定位。").calls(5, "bash").result(6).says(7, ""),
    // A failure that OMP got over in between changes nothing.
    over = new Talk().owner(0).says(2, "三处差异已经定位。").calls(5, "bash").result(6).fails(7).says(8, "");
  expect(await look([silent, talk, over])()).toMatchObject([
    { key: key(talk, "e2"), line: "三处差异已经定位。" },
    { key: key(over, "e2"), line: "三处差异已经定位。" },
  ]);
});

test("while OMP tries again a failure stays the same one, and the reply after it is a reply", async () => {
  const talk = new Talk().owner(0).fails(1);
  const again = look([talk]);
  expect(await again()).toMatchObject([{ key: key(talk, "e2"), state: "failed", at: noon + minute }]);
  talk.fails(2);
  expect(await again()).toMatchObject([{ key: key(talk, "e2"), state: "failed", at: noon + minute }]);
  talk.says(3, "整理好了。");
  expect(await again()).toMatchObject([{ key: key(talk, "e4"), state: "finished", at: noon + 3 * minute }]);
  // The next failure is another one.
  talk.calls(4, "bash").result(5).fails(6);
  expect(await again()).toMatchObject([{ key: key(talk, "e7"), state: "failed", at: noon + 6 * minute }]);
});

test("without a link a failure is offered once OMP has written nothing for two minutes", async () => {
  const talk = new Talk().owner(0).fails(1);
  let now = noon + 1.1 * minute,
    state: Linked | undefined;
  const again = look([talk], { now: () => now, linked: () => state });
  const at = async (minutes: number) => ((now = noon + minutes * minute), (await again())[0]);
  // OMP may be trying again.
  expect(await at(1.1)).toBeUndefined();
  expect(await at(2.9)).toBeUndefined();
  expect(await at(3)).toMatchObject({ key: key(talk, "e2"), state: "failed", at: noon + minute });
  // It did, and that is the same failure. Whatever it writes says that it is still there.
  talk.fails(4);
  expect(await at(5.9)).toBeUndefined();
  talk
    .entry(5.5, { type: "model_change", model: "a/b" })
    .entry(5.5, { type: "custom", timestamp: undefined });
  expect(await at(7.4)).toBeUndefined();
  expect(await at(7.5)).toMatchObject({ key: key(talk, "e2"), state: "failed", at: noon + minute });
  // A link knows it at once.
  talk.fails(8);
  expect(await at(8.1)).toBeUndefined();
  state = { working: false };
  expect(await at(8.2)).toMatchObject({ key: key(talk, "e2"), state: "failed" });
  // A clock that was set back does not hide it for long.
  state = undefined;
  expect(await at(-60)).toMatchObject({ key: key(talk, "e2"), state: "failed" });
});

test("a run that the owner stopped while OMP was about to try again is no failure", async () => {
  const talk = new Talk().owner(0).says(1, "整理好了。").owner(2).fails(3),
    other = new Talk().owner(0).says(1, "整理好了。"),
    phone = link({ working: false, stopped: true });
  expect(await look([talk], phone)()).toEqual([]);
  // It takes away nothing but a failure.
  expect(await look([other], phone)()).toMatchObject([{ key: key(other, "e2"), state: "finished" }]);
  phone.state.stopped = false;
  expect(await look([talk], phone)()).toMatchObject([{ key: key(talk, "e4"), state: "failed" }]);
});

test("what OMP says by itself after the owner stopped a run is news", async () => {
  const talk = new Talk().owner(0).says(1, "三份都核对完了，差异三处。"),
    again = look([talk]);
  await again();
  talk.calls(3, "bash").fails(4, "aborted");
  expect(await again()).toEqual([]);
  talk.says(7, "有两项没过。");
  expect(await again()).toMatchObject([
    { key: key(talk, "e5"), at: noon + 7 * minute, state: "finished", line: "有两项没过。" },
  ]);
});

test("a question of the ask tool waits until it has its answer, and what follows is news", async () => {
  const args = { questions: [{ question: "缺日期的两份要剔除吗？", options: [{ label: "剔除" }] }] };
  const talk = new Talk().owner(0).says(2, "三份都整理好了。").calls(4, "ask", args, "三份都读完了。");
  const again = look([talk]);
  expect(await again()).toEqual([
    {
      key: key(talk, "e3"),
      source: "omp",
      name: "",
      state: "question",
      at: noon + 4 * minute,
      line: "三份都读完了。",
      ask: "缺日期的两份要剔除吗？",
      session: talk.id,
    },
  ]);
  talk.result(6, "ask");
  expect(await again()).toEqual([]);
  // The owner has said something in between. This is no addition to the first reply.
  talk.says(7, "剔除了两份。");
  expect(await again()).toMatchObject([{ key: key(talk, "e5"), at: noon + 7 * minute, state: "finished" }]);
});

test("two questions in one message are open until both are answered, and other tools do not answer them", async () => {
  const html =
    "<form><p>Two rows.</p><fieldset><legend>要保留日志吗？</legend><input name=f></fieldset></form>";
  const call = (id: string, name = "ask") => ({ type: "toolCall", id, name, arguments: { html } });
  const talk = new Talk().owner(0);
  talk.message(1, {
    role: "assistant",
    stopReason: "toolUse",
    content: [call("a"), call("b"), call("c", "bash")],
  });
  const again = look([talk]),
    open = [{ key: key(talk, "e2"), state: "question", ask: "要保留日志吗？" }];
  expect(await again()).toMatchObject(open);
  talk.result(2, "bash", "c").result(3, "ask", "a");
  expect(await again()).toMatchObject(open);
  talk.result(4, "ask", "b");
  expect(await again()).toEqual([]);
});

test("a reply that ends with a question to the owner is a question, with and without words to show", async () => {
  const talk = new Talk().owner(0).says(2, "三份都核对完了。缺日期的两份要剔除吗？"),
    bare = new Talk().owner(0).says(2, "要现在发布吗？");
  const [first, second] = await look([talk, bare])();
  expect(first).toMatchObject({ state: "question", line: "三份都核对完了。", ask: "缺日期的两份要剔除吗？" });
  expect(second).toMatchObject({ state: "question", ask: "要现在发布吗？" });
  // What there is nothing to say about is left out.
  expect(Object.keys(second!)).not.toContain("line");
  expect(Object.keys((await look([new Talk().owner(0).says(2, "整理好了。")])())[0]!)).not.toContain("ask");
});

test("what may be the answer to a question about a password is not shown", async () => {
  const about = "新的登录密码是什么？",
    reply = "Tiger26 已经生效。";
  const line = async (talk: Talk) => (await look([talk])()).map((c) => [c.state, c.line, c.ask]);
  expect(await line(new Talk().owner(0, about).says(2, reply))).toEqual([["finished", undefined, undefined]]);
  expect(await line(new Talk().phone(0, about).says(2, reply))).toEqual([["finished", undefined, undefined]]);
  // Whoever spoke of it last: OMP between two tools, the form, or another agent.
  const between = new Talk()
    .owner(0)
    .calls(1, "bash", {}, "新密码生成好了，内容如下：")
    .result(2)
    .says(3, reply);
  expect(await line(between)).toEqual([["finished", undefined, undefined]]);
  const form = new Talk().owner(0).calls(1, "ask", { questions: [{ question: "请输入短信验证码" }] });
  // The question itself is about it and stays on the Mac, but it is a question.
  expect(await line(form)).toEqual([["question", undefined, "…"]]);
  expect(await line(form.result(2, "ask").says(3, reply))).toEqual([["finished", undefined, undefined]]);
  const agent = new Talk().owner(0);
  agent.message(1, { role: "user", content: text(about), attribution: "agent" }).says(2, reply);
  expect(await line(agent)).toEqual([["finished", undefined, undefined]]);
  // Nor in an announcement, once that is listed.
  const soon = new Talk().owner(0, about).says(2, "Tiger26 正在后台生效，跑完我再汇报。");
  expect(await line(soon)).toEqual([["finished", undefined, undefined]]);
  // A question with such digits is still a question.
  const asked = new Talk().owner(0, about).says(2, "要换成 Tiger26 吗？");
  expect(await line(asked)).toEqual([["question", undefined, "…"]]);
  // After that the talk is about something else.
  expect(
    await line(new Talk().owner(0, about).says(1, reply).owner(2, "谢谢").says(3, "共 128 行。")),
  ).toEqual([["finished", "共 128 行。", undefined]]);
  // And without digits there is nothing to hide.
  expect(await line(new Talk().owner(0, about).says(2, "已经重置，请查看邮件。"))).toEqual([
    ["finished", "已经重置，请查看邮件。", undefined],
  ]);
});

test("a value that stands under its label in the reply is not shown, and the window still waits", async () => {
  // In the reply, and in what OMP says before it asks.
  for (const words of [
    "弄好了。\n\nBasic auth：\n\n482137",
    "Key:\n\n482137",
    "482137\n\n上面是提取码。",
    "PIN 是\n\nK7Q2",
  ])
    for (const [talk, state, ask] of [
      [new Talk().owner(0).says(2, words), "finished", undefined],
      [
        new Talk().owner(0).calls(1, "ask", { questions: [{ question: "要继续吗？" }] }, words),
        ...["question", "要继续吗？"],
      ],
    ] as [Talk, string, string?][]) {
      const [row] = await look([talk])();
      expect([words, row!.state, row!.line, row!.ask]).toEqual([words, state, undefined, ask]);
    }
});

test("a message that asks for no password shows the digits again", async () => {
  const talk = new Talk()
    .owner(0)
    .says(1, "新的登录密码已经设好了。")
    .owner(2, "一共多少行？")
    .says(3, "共 128 行。");
  expect(await look([talk])()).toMatchObject([{ line: "共 128 行。" }]);
  // OMP itself went on to something else.
  const later = new Talk().owner(0).says(1, "新的登录密码已经设好了。").calls(2, "bash", {}, "现在数行数。");
  expect(await look([later.result(3).says(4, "共 128 行。")])()).toMatchObject([{ line: "共 128 行。" }]);
});

test("a form that speaks of a password anywhere hides the code in the reply", async () => {
  const reply = "Tiger26 已经生效。",
    asks = (...questions: object[]) => ({ type: "toolCall", name: "ask", arguments: { questions } }),
    which = { question: "用哪个账号？" };
  const forms: Record<string, (object | string)[]> = {
    "second question": [asks(which, { question: "新的登录密码是什么？" })],
    "second call": [asks(which), asks({ question: "请输入短信验证码" })],
    option: [asks({ question: "怎么登录？", options: [{ label: "短信" }, { label: "用验证码" }] })],
    "note under an option": [
      asks({ question: "怎么登录？", options: [{ label: "甲", description: "要密码" }] }),
    ],
    "plain option": [asks({ question: "怎么登录？", options: ["短信", "用验证码"] })],
    "above the legend": [
      "<form><p>请输入短信验证码</p><fieldset><legend>六位数字</legend><input name=c></fieldset></form>",
    ],
    "inside the field": ['<form><legend>六位数字</legend><input name=c placeholder="短信验证码"></form>'],
    "kind of field": ["<form><legend>新的一个</legend><input name=c type=password></form>"],
    "far down": [
      "<form><legend>哪些？</legend>" + "<p>一行</p>".repeat(90) + "<p>密码</p>" + "<p>一行</p>".repeat(90),
    ],
    "too long to read": ["<form><legend>哪些？</legend>" + "<p>一行</p>".repeat(9000)],
  };
  const shown: Record<string, unknown> = {};
  for (const [where, calls] of Object.entries(forms)) {
    const talk = new Talk().owner(0).message(1, {
      ...{ role: "assistant", stopReason: "toolUse" },
      content: calls.map((c, n) => ({
        ...(typeof c === "string" ? { type: "toolCall", name: "ask", arguments: { html: c } } : c),
        id: "ab"[n],
      })),
    });
    for (const id of ["a", "b"].slice(0, calls.length)) talk.result(2, "ask", id);
    const [now] = await look([talk.says(3, reply)])();
    shown[where] = now!.line ?? "hidden";
  }
  expect(shown).toEqual(Object.fromEntries(Object.keys(forms).map((where) => [where, "hidden"])));
  // And one that speaks of nothing like it hides nothing.
  const html = '<form><p>共 3 份</p><legend>剔除哪些？</legend><input name="c" type=checkbox> 甲</form>';
  const plain = new Talk().owner(0).calls(1, "ask", { html }).result(2, "ask").says(3, "共 128 行。");
  expect((await look([plain])())[0]).toMatchObject({ line: "共 128 行。" });
});

test("a code is not shown in the question itself when another question of the form is about it", async () => {
  const questions = [{ question: "用 Tiger26 吗？" }, { question: "登录密码要换吗？" }];
  const talk = new Talk().owner(0).calls(1, "ask", { questions }, "Tiger26 准备好了。");
  const [open] = await look([talk])();
  expect([open!.line, open!.ask]).toEqual([undefined, "…"]);
  // A message that arrives meanwhile does not end that.
  talk.phone(2, "稍等").result(3, "ask", "call-1").says(4, "Tiger26 已经生效。");
  expect((await look([talk])())[0]).not.toHaveProperty("line");
});

test("what a call to ask says before it is hidden after a question about a password", async () => {
  const before = new Talk().owner(0, "新的登录密码是什么？");
  before.calls(1, "ask", { questions: [{ question: "现在就换吗？" }] }, "Tiger26 已经生成。");
  const own = new Talk().owner(0);
  own.calls(1, "ask", { questions: [{ question: "要换成 Tiger26 吗？" }] }, "新的登录密码已经生成。");
  const [a, b] = await look([before, own])();
  expect(a).toMatchObject({ ask: "现在就换吗？" });
  expect(a).not.toHaveProperty("line");
  expect(b!.ask).toBe("…");
});

test("neither line carries a path or a key", async () => {
  const words = "已写进 /Users/example/work/client-atlas/plan.md。",
    question = "要用 sk-ant-api03-abcdefghijklmnop 发布吗？";
  const said = JSON.stringify(
    await look([
      new Talk().owner(0).says(1, words),
      new Talk().owner(0).says(1, question),
      new Talk().owner(0).calls(1, "ask", { questions: [{ question }] }, words),
    ])(),
  );
  for (const part of ["/Users", "client-atlas", "sk-ant"]) expect(said).not.toContain(part);
  expect(said.match(/plan\.md/g)).toHaveLength(2);
  expect(said.match(/"ask":"…"/g)).toHaveLength(2);
});

test("a conversation that the owner cleared waits for nothing", async () => {
  const talk = new Talk().owner(0, "新的登录密码是什么？").says(2, "缺日期的两份要剔除吗？");
  talk.entry(3, { type: "reset_boundary" });
  const again = look([talk]);
  expect(await again()).toEqual([]);
  // What OMP says by itself after that adds to nothing.
  talk.says(4, "共 128 行。");
  expect(await again()).toMatchObject([{ key: key(talk, "e4"), at: noon + 4 * minute, line: "共 128 行。" }]);
});

test("a window is called by the title it was given, never by its folder, a path or a number", async () => {
  const name = async (title?: string, folder?: string) =>
    (await look([new Talk({ title, folder }).owner(0).says(2, "整理好了。")])())[0]!.name;
  expect(await name("账本对账", "ledger")).toBe("账本对账");
  // A project that Pocket began is called like its folder until somebody renames it.
  expect(await name("client-atlas", "client-atlas")).toBe("");
  expect(await name("Client-Atlas ", "/Users/example/work/client-atlas")).toBe("");
  expect(await name("/Users/example/work/client-atlas")).toBe("");
  expect(await name("~/work/client-atlas", "other")).toBe("");
  expect(await name("~/My Work", "other")).toBe("");
  expect(await name("work/client-atlas", "client-atlas")).toBe("");
  expect(await name("/review 2.14", "other")).toBe("/review 2.14");
  expect(await name("整理 ~/work/client-atlas/plan.md", "client-atlas")).toBe("整理 plan.md");
  // Numbers that Pocket gives, see spokenTitle().
  expect(await name("Mac 01a2c7", "x")).toBe("");
  expect(await name("Mac 01a2c7 · 账本对账", "x")).toBe("账本对账");
  expect(await name(undefined, "client-atlas")).toBe("");
  expect(await name("sk-ant-api03-abcdefghijklmnop", "x")).toBe("");
  expect(await name("一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十")).toHaveLength(24);
});

test("a folder in quotes, with a slash or behind an invisible letter is still a folder", async () => {
  const name = async (title: string, folder: string) =>
    (await look([new Talk({ title, folder }).owner(0).says(2, "整理好了。")])())[0]!.name;
  const names: Record<string, string> = {};
  for (const title of [
    ...["client-atlas/", "“client-atlas”", "`client-atlas`", "**client-atlas**", "client-atlas."],
    ...["\u200bclient-atlas", "“work/client-atlas/”", "`Client-Atlas`"],
  ])
    names[title] = await name(title, "client-atlas");
  for (const title of ["\u200b/Users/example/work/client-atlas", '"/Users/example/work/client-atlas"'])
    names[title] = await name(title, "other");
  names["`.config`"] = await name("`.config`", ".config");
  names["账本（旧）"] = await name("账本（旧）", "/Users/example/work/账本（旧）");
  // Longer than a name can be.
  const long = "client-atlas-".repeat(4) + "2026";
  names[long] = await name(long, long);
  names["[client-atlas]"] = await name("[client-atlas](https://example.com/x)", "client-atlas");
  expect(names).toEqual(Object.fromEntries(Object.keys(names).map((title) => [title, ""])));
  // Marks alone do not make a folder of a title.
  expect(await name("“账本对账”", "ledger")).toBe("“账本对账”");
  expect(await name("client-atlas 对账", "client-atlas")).toBe("client-atlas 对账");
  expect(await name("（）", "")).toBe("");
  expect(await name("账本对账", "")).toBe("账本对账");
});

test("a title that speaks of a password hides the digits of the reply under it", async () => {
  const about = "重置登录密码";
  const [given, asked] = await look([
    new Talk({ title: about }).owner(0).says(2, "Tiger26 已经生效。"),
    new Talk({ title: about }).owner(0).says(2, "要换成 Tiger26 吗？"),
  ])();
  expect([given!.name, given!.line]).toEqual(["", undefined]);
  expect([asked!.name, asked!.ask]).toEqual(["", "…"]);
});

test("while a linked session works its file has nothing to say", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。"),
    other = new Talk().owner(0).says(2, "整理好了。");
  let working = true;
  const linked = (id: string): Linked | undefined => (id === talk.id ? { working } : undefined);
  const again = look([talk, other], { linked });
  // The message of the owner is on its way, and OMP has not written it down yet.
  expect((await again()).map((c) => c.session)).toEqual([other.id]);
  working = false;
  expect((await again()).map((c) => c.session)).toEqual([talk.id, other.id]);
});

// A window that a device has opened. OMP counts as working while a form of its own is open.
const link = (state: Linked = { working: true }) => ({ state, linked: () => state });

test("an approval that only the link sees is a question, with the call it is about as its mark", async () => {
  const talk = new Talk().owner(0).says(1, "先看一下。").calls(2, "bash", { command: "SECRET" }, "先备份。"),
    phone = link();
  const again = look([talk], phone);
  expect(await again()).toEqual([]);
  phone.state.question = true;
  const open = {
    key: key(talk, "e3", "form"),
    source: "omp",
    name: "",
    state: "question",
    at: noon + 2 * minute,
    session: talk.id,
  } as const;
  expect(await again()).toEqual([open]);
  // Words of the owner that OMP takes up later do not make another question of it.
  talk.phone(3, "顺便看看日志");
  expect(await again()).toEqual([open]);
  Object.assign(phone.state, { question: false });
  expect(await again()).toEqual([]);
  talk.result(4, "bash", "call-2").calls(5, "bash");
  phone.state.question = true;
  expect(await again()).toMatchObject([{ key: key(talk, "e6", "form"), at: noon + 5 * minute }]);
});

test("the same question has one key, whether the file or the link tells of it", async () => {
  const talk = new Talk().owner(0).calls(2, "ask", { questions: [{ question: "要保留日志吗？" }] }),
    phone = link({ working: true, question: true });
  const open = [{ key: key(talk, "e2"), state: "question", ask: "要保留日志吗？" }];
  expect(await look([talk])()).toMatchObject(open);
  expect(await look([talk], phone)()).toMatchObject(open);
});

test("a question that is open when Pocket finds the link again is the same one", async () => {
  const talk = new Talk().owner(0).calls(2, "bash");
  let phone: ReturnType<typeof link> | undefined;
  const again = look([talk], { linked: () => phone?.state });
  // After a start of Pocket the window is there first, its link a moment later.
  expect(await again()).toEqual([]);
  phone = link({ working: true, question: true });
  // Whether the owner has seen it stands in the marks, under this key.
  const open = await again();
  expect(open).toMatchObject([{ key: key(talk, "e2", "form") }]);
  expect(open[0]).not.toHaveProperty("seen");
  // The same for a Pocket that has not seen the window before.
  expect(await look([talk], phone)()).toEqual(open);
  // A lost link does not make a new question of it.
  phone = undefined;
  await again();
  phone = link({ working: true, question: true });
  expect(await again()).toEqual(open);
  phone.state.question = false;
  await again();
  talk.result(3).calls(4, "bash");
  phone.state.question = true;
  const [next] = await again();
  expect(next!.key).toBe(key(talk, "e4", "form"));
  expect(next).not.toHaveProperty("seen");
});

test("only a form that no call tells of and that was open at the first look was seen before", async () => {
  const about = new Talk().owner(0).calls(2, "bash"),
    bare = new Talk(),
    phone = link({ working: true, question: true });
  const seen = async (again: () => Promise<Candidate[]>) => (await again()).map((c) => c.seen);
  // Its key comes from the time of this look, so after a start of Pocket no mark can be found for it.
  const again = look([about, bare], phone);
  expect(await seen(again)).toEqual([undefined, true]);
  expect(await seen(again)).toEqual([undefined, true]);
  phone.state.question = false;
  await again();
  phone.state.question = true;
  expect(await seen(again)).toEqual([undefined, undefined]);
  // It came while Pocket was watching, with the link there or before it.
  let state: Linked | undefined = { working: true };
  const later = look([about, bare], { linked: () => state });
  await later();
  // And a link that is lost and found makes no old question of it.
  for (const next of [{ working: true, question: true }, undefined, { working: true, question: true }]) {
    state = next;
    const rows = await seen(later);
    expect(rows).toEqual(next ? [undefined, undefined] : []);
  }
});

test("a form that belongs to no call waits since it was first seen", async () => {
  const talk = new Talk(),
    phone = link({ working: false, question: false });
  let now = noon;
  const again = look([talk], { ...phone, now: () => now });
  expect(await again()).toEqual([]);
  phone.state.question = true;
  const [open] = await again();
  expect(open).toMatchObject({ state: "question", at: noon });
  now += 5 * minute;
  expect(await again()).toEqual([open!]);
  phone.state.question = false;
  expect(await again()).toEqual([]);
  phone.state.question = true;
  const [next] = await again();
  expect(next!.at).toBe(noon + 5 * minute);
  expect(next!.key).not.toBe(open!.key);
});

// One message that asks for two commands.
const two = (names = ["bash", "bash"], args: object = {}) =>
  new Talk().owner(0).message(1, {
    ...{ role: "assistant", stopReason: "toolUse" },
    content: names.map((name, n) => ({ type: "toolCall", id: "ab"[n], name, arguments: args })),
  });

test("the second approval of one message is a new question", async () => {
  const talk = two(),
    phone = link({ working: true, question: "7" }),
    again = look([talk], phone);
  const [first] = await again();
  expect(first).toMatchObject({ key: key(talk, "e2", "form", "7"), at: noon + minute });
  // The owner allows the first at the Mac. It runs for a while, and then OMP asks for the second.
  phone.state.question = false;
  expect(await again()).toEqual([]);
  talk.result(20, "bash", "a");
  phone.state.question = "8";
  // It cannot have waited longer than since the first one was done.
  expect(await again()).toMatchObject([{ key: key(talk, "e2", "form", "8"), at: noon + 20 * minute }]);
  // No look fell between the two.
  const quick = two(),
    other = link({ working: true, question: "9" }),
    next = look([quick], other);
  expect(await next()).toMatchObject([{ key: key(quick, "e2", "form", "9") }]);
  other.state.question = "10";
  expect(await next()).toMatchObject([{ key: key(quick, "e2", "form", "10") }]);
});

test("a link that comes, goes or counts its requests anew makes no other question of an open form", async () => {
  // With the message that asks for it, and with none.
  for (const make of [two, () => new Talk().owner(0)]) {
    const talk = make();
    let state: Linked | undefined = { working: true, question: true },
      now = noon + 2 * minute;
    const again = look([talk], { linked: () => state, now: () => now });
    const step = async (next: Linked | undefined) => ((state = next), (now += 10_000), again());
    const open = (question: boolean | string) => step({ working: true, question });
    const bare = await again();
    // The name comes later. What is greater than it is the next request.
    expect(await open("7")).toEqual(bare);
    const [eighth] = await open("8");
    expect(eighth!.key).not.toBe(bare[0]!.key);
    expect(await open("3")).toEqual([eighth!]);
    expect(await step(undefined)).toEqual([]);
    expect(await open("2")).toEqual([eighth!]);
    expect(await open(true)).toEqual([eighth!]);
    // No numbers, so nothing says which came first.
    expect(await open("a")).toEqual([eighth!]);
    expect(await open("b")).toEqual([eighth!]);
    // For half an hour nobody could tell. That may be any form.
    if (make === two) continue;
    await step(undefined);
    now += 30 * minute;
    await step(undefined);
    expect((await open(true))[0]!.key).not.toBe(eighth!.key);
  }
});

test("the next form is another question, also when no look fell between the two", async () => {
  // OMP went on to another message.
  const talk = new Talk().owner(0).calls(1, "bash"),
    phone = link({ working: true, question: true }),
    again = look([talk], phone);
  expect(await again()).toMatchObject([{ key: key(talk, "e2", "form"), at: noon + minute }]);
  talk.result(3).calls(4, "bash");
  expect(await again()).toMatchObject([{ key: key(talk, "e4", "form"), at: noon + 4 * minute }]);
  // The link counts anew from one. What is greater than that is the next one.
  const other = two(),
    anew = link({ working: true, question: "8" }),
    next = look([other], anew),
    first = await next();
  anew.state.question = "1";
  expect(await next()).toEqual(first);
  anew.state.question = "2";
  expect(await next()).toMatchObject([{ key: key(other, "e2", "form", "2") }]);
});

test("an open form keeps its time when another command of the same message is done", async () => {
  const talk = two(),
    phone = link({ working: true, question: "7" }),
    again = look([talk], phone),
    before = await again();
  talk.result(20, "bash", "a");
  expect(await again()).toEqual(before);
});

test("a form that belongs to no call is not taken for an approval of long ago", async () => {
  const talk = new Talk().owner(0).calls(1, "bash"),
    phone = link({ working: true, question: true });
  let now = noon + 1.5 * minute;
  const again = look([talk], { ...phone, now: () => now });
  const [old] = await again();
  phone.state.question = false;
  await (talk.result(2).says(3, "整理好了。").owner(200, "好").says(201, "收到。"), again());
  Object.assign(phone.state, { working: false, question: true });
  now = noon + 300 * minute;
  const [open] = await again();
  expect(open).toMatchObject({ state: "question", at: now });
  expect(open!.key).not.toBe(old!.key);
  // Nor does the question at the end of a reply stand for it.
  const asks = new Talk().owner(0).says(1, "三份都核对完了。要发布吗？"),
    other = look([asks], { ...phone, now: () => now });
  expect(await other()).toMatchObject([{ state: "question", at: now }]);
  phone.state.question = false;
  expect(await other()).toMatchObject([{ key: key(asks, "e2"), ask: "要发布吗？" }]);
});

test("a form that belongs to no call is not taken for an approval of a run that was stopped or failed", async () => {
  for (const how of ["aborted", "error"]) {
    // As a link tells of it, and as OMP's own list does.
    for (const linked of [true, false]) {
      const talk = new Talk().owner(0).calls(1, "bash"),
        phone = link({ working: true, question: false });
      let now = noon + 1.5 * minute;
      const again = look([talk], { linked: () => (linked ? phone.state : undefined), now: () => now });
      const form = (open: boolean) => (linked ? (phone.state.question = open) : (talk.asks = open));
      form(true);
      const [old] = await again();
      expect(old).toMatchObject({ key: key(talk, "e2", "form"), at: noon + minute });
      form(false);
      await (talk.result(2).fails(3, how).owner(200, "好"), again());
      form(true);
      now = noon + 300 * minute;
      const [open] = await again();
      expect(open).toMatchObject({ state: "question", at: now });
      expect(open!.key).not.toBe(old!.key);
    }
  }
});

test("a message that arrives while an ask is open does not make another question of it", async () => {
  const talk = new Talk()
    .owner(0)
    .calls(2, "ask", { questions: [{ question: "要保留日志吗？" }] }, "读完了。");
  const phone = link({ working: true, question: "4" }),
    again = look([talk], phone);
  const before = await again();
  expect(before).toMatchObject([{ key: key(talk, "e2"), line: "读完了。", ask: "要保留日志吗？" }]);
  talk.phone(3, "顺便看看日志");
  expect(await again()).toEqual(before);
  // From the file alone nobody can tell whether the form is still there.
  expect(await look([talk])()).toEqual([]);
  // Once it has its answer it is over, and the next form of that message is another question.
  talk.result(4, "ask", "call-1");
  phone.state.question = "5";
  expect(await again()).toMatchObject([{ key: key(talk, "e2", "form", "5"), at: noon + 4 * minute }]);
  // OMP went on without an answer. A form that is open now is not that one, and the next one is over
  // with its own answer.
  const args = { questions: [{ question: "要保留日志吗？" }] },
    past = new Talk().owner(0).calls(2, "ask", args).calls(5, "bash");
  expect(await look([past], phone)()).toMatchObject([
    { key: key(past, "e3", "form", "5"), at: noon + 5 * minute },
  ]);
  expect(await look([past.calls(6, "ask", args)])()).toMatchObject([{ key: key(past, "e4") }]);
  expect(await look([past.result(7, "ask")])()).toEqual([]);
  const cleared = new Talk().owner(0).calls(2, "ask", { questions: [{ question: "要保留日志吗？" }] });
  cleared.entry(3, { type: "reset_boundary" });
  const now = noon + 9 * minute;
  expect(await look([cleared], { ...phone, now: () => now })()).toMatchObject([{ at: now }]);
});

test("a form that OMP's own list tells of is a question too, and the same one once a link is there", async () => {
  const talk = new Talk().owner(0).calls(2, "bash", {}, "先备份。");
  let state: Linked | undefined;
  const again = look([talk], { linked: () => state });
  expect(await again()).toEqual([]);
  talk.asks = true;
  const open = await again();
  expect(open).toEqual([
    {
      ...{ key: key(talk, "e2", "form"), source: "omp", name: "", state: "question" },
      ...{ at: noon + 2 * minute, session: talk.id },
    },
  ]);
  state = { working: true, question: "7" };
  expect(await again()).toEqual(open);
  // With a link its word counts. The list may be half a minute old.
  talk.asks = false;
  expect(await again()).toEqual(open);
  state = { working: true, question: false };
  talk.asks = true;
  expect(await again()).toEqual([]);
  state = { working: false };
  expect(await again()).toEqual([]);
  // The other way round: the link names it, and then only the list is left.
  const other = new Talk().owner(0).calls(2, "bash");
  const later = look([other], { linked: () => state });
  state = { working: true, question: "7" };
  const named = await later();
  expect(named).toMatchObject([{ key: key(other, "e2", "form", "7") }]);
  state = undefined;
  other.asks = true;
  expect(await later()).toEqual(named);
  state = { working: true, question: "7" };
  expect(await later()).toEqual(named);
  // The next request came while only the list was there. Its number says so.
  state = undefined;
  await later();
  state = { working: true, question: "8" };
  expect(await later()).toMatchObject([{ key: key(other, "e2", "form", "8") }]);
});

test("the list of OMP is older than the file, so whatever waits in the file comes first", async () => {
  const ask = { questions: [{ question: "要保留日志吗？" }] };
  const talks = {
    reply: new Talk().owner(0).calls(1, "bash").result(2).says(3, "整理好了。"),
    question: new Talk().owner(0).calls(1, "bash").result(2).says(3, "要发布吗？"),
    failure: new Talk().owner(0).calls(1, "bash").result(2).fails(3),
    form: new Talk().owner(0).calls(1, "ask", ask),
    // Over as well, with nothing to offer.
    announced: new Talk().owner(0).calls(1, "bash").result(2).says(3, "测试在后台跑，跑完我再汇报。"),
    silent: new Talk().owner(0).calls(1, "bash").result(2).says(3, ""),
    // Only here the file has nothing to say.
    works: new Talk().owner(0).calls(1, "bash").result(2),
  };
  let now = noon + 3.1 * minute;
  for (const talk of Object.values(talks)) talk.asks = true;
  const again = look(Object.values(talks), { now: () => now });
  const states = async () => {
    const rows = await again();
    return Object.entries(talks).map(([name, talk]) => {
      const row = rows.find((c) => c.session === talk.id);
      return [
        name,
        row && row.state + " " + (row.key === key(talk, talk.last) ? "of the file" : "of the list"),
      ];
    });
  };
  const expected = (failure?: string) => ({
    ...{ reply: "finished of the file", question: "question of the file", failure },
    ...{ form: "question of the file", announced: undefined, silent: undefined },
    works: "question of the list",
  });
  expect(Object.fromEntries(await states())).toEqual(expected());
  now += 2 * minute;
  expect(Object.fromEntries(await states())).toEqual(expected("failed of the file"));
});

test("a form that only the list tells of and that no call is about is over when the list says no more", async () => {
  const talk = new Talk().owner(0);
  talk.asks = true;
  let now = noon + minute;
  const again = look([talk], { now: () => now });
  const [old] = await again();
  // It was there before Pocket looked.
  expect(old).toMatchObject({ state: "question", at: now, seen: true });
  now += minute;
  expect(await again()).toEqual([old!]);
  talk.asks = false;
  expect(await again()).toEqual([]);
  talk.asks = true;
  const [next] = await again();
  expect(next).toMatchObject({ state: "question", at: now });
  expect(next!.key).not.toBe(old!.key);
  expect(next).not.toHaveProperty("seen");
});

test("a file is read again only after its size or its time has changed", async () => {
  const talks = Array.from({ length: 12 }, () => new Talk().owner(0).says(2, "甲方的表整理好了。")),
    date = (n: number) => new Date(noon + n * minute);
  // Other words of the same length. Whoever reads the file sees them.
  const swap = (t: Talk, at: number) => {
    writeFileSync(t.file, readFileSync(t.file, "utf8").replace("甲方", "乙方"));
    utimesSync(t.file, date(at), date(at));
  };
  for (const t of talks) utimesSync(t.file, date(2), date(2));
  const again = look(talks),
    lines = async () => (await again()).map((c) => c.line!.slice(0, 2));
  expect(await lines()).toEqual(Array(12).fill("甲方"));
  for (const t of talks) swap(t, 2);
  expect(await lines()).toEqual(Array(12).fill("甲方"));
  swap(talks[3]!, 3);
  expect(await lines()).toEqual(talks.map((_, n) => (n === 3 ? "乙方" : "甲方")));
  talks[4]!.says(5, "整理了乙方。");
  utimesSync(talks[4]!.file, date(2), date(2));
  expect((await lines())[4]).toBe("整理");
});

test("a file that cannot be read this time leaves the last answer standing", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。"),
    other = new Talk().owner(0).says(2, "整理好了。");
  const again = look([talk, other]),
    before = await again();
  expect(before).toHaveLength(2);
  chmodSync(talk.owner(3).file, 0);
  expect(await again()).toEqual(before);
  chmodSync(talk.file, 0o600);
  expect(await again()).toEqual(before.slice(1));
});

test("a file that is a link, somebody else's or gone offers nothing, whatever it said before", async () => {
  const one = () => new Talk().owner(0).says(2, "整理好了。");
  const spoil: Record<string, (t: Talk) => void> = {
    linked: (t) => (renameSync(t.file, t.file + ".real"), symlinkSync(t.file + ".real", t.file)),
    twice: (t) => linkSync(t.file, t.file + ".other"),
    shared: (t) => chmodSync(t.file, 0o620),
    gone: (t) => rmSync(t.file),
    folder: (t) => (rmSync(t.file), mkdirSync(t.file)),
  };
  for (const [how, change] of Object.entries(spoil)) {
    const talk = one(),
      fine = one(),
      again = look([talk, fine]);
    expect([how, (await again()).length]).toEqual([how, 2]);
    change(talk);
    expect([how, (await again()).map((c) => c.session)]).toEqual([how, [fine.id]]);
    // The same for a Pocket that has not seen it before.
    expect([how, (await look([talk])()).length]).toEqual([how, 0]);
  }
  const again = look([one()]);
  expect(await again()).toHaveLength(1);
  const user = spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
  try {
    expect(await again()).toEqual([]);
  } finally {
    user.mockRestore();
  }
  expect(await again()).toHaveLength(1);
});

test("a last line that is only half there counts once it is whole", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。");
  const again = look([talk]),
    before = await again();
  expect(before).toMatchObject([{ key: key(talk, "e2") }]);
  const whole = JSON.stringify({
    ...{ type: "message", id: "e3", parentId: "e2", timestamp: new Date(noon + 3 * minute).toISOString() },
    message: { role: "user", content: text("再加一列") },
  });
  talk.raw(whole.slice(0, 90));
  expect(await again()).toEqual(before);
  expect(await look([talk])()).toEqual(before);
  // OMP may leave out the line break at the very end.
  talk.raw(whole.slice(90));
  expect(await again()).toEqual([]);
  // A broken line in the middle does not hide what comes after it.
  talk.raw("\n{broken\nnull\n").says(4, "加好了。");
  expect(await again()).toMatchObject([{ key: key(talk, "e3"), at: noon + 4 * minute }]);
});

test("read() never throws, says why it cannot tell, and does not call that nobody", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。");
  const cannot = (windows: () => any, linked?: () => any) => new OmpWatch({ windows, linked }).read();
  expect(await cannot(() => Object.assign([], { unreadable: "lsof" }))).toEqual({ unreadable: "lsof" });
  const fault = () => {
    throw Error("/Users/example/secret");
  };
  expect(await cannot(fault)).toEqual({ unreadable: "failed" });
  expect(await cannot(async () => fault())).toEqual({ unreadable: "failed" });
  expect(await cannot(() => [talk], fault)).toEqual({ unreadable: "failed" });
  expect(await cannot(() => [])).toEqual({ candidates: [] });
});

test("a second look while one is under way waits for the same answer", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。");
  let asked = 0,
    go = () => {};
  const windows = () => (asked++, new Promise<OmpWindow[]>((done) => (go = () => done([talk]))));
  const watch = new OmpWatch({ windows }),
    both = [watch.read(), watch.read()];
  await Bun.sleep(5);
  expect(asked).toBe(1);
  go();
  const [a, b] = await Promise.all(both);
  expect(a).toMatchObject({ candidates: [{ session: talk.id }] });
  expect(b).toBe(a!);
  const next = watch.read();
  expect(asked).toBe(2);
  go();
  await next;
});

test("a window that is closed offers nothing, and is forgotten after a quarter of an hour", async () => {
  // A form that belongs to no call, so what is known of it is all there is to tell it by.
  const talk = new Talk().owner(0),
    fine = new Talk().owner(0).says(2, "整理好了。"),
    phone = link({ working: false, question: false });
  let open = [talk, fine],
    now = noon + 5 * minute;
  const again = look([], {
    windows: () => open,
    linked: (id) => (id === talk.id ? phone.state : undefined),
    now: () => now,
  });
  const row = async () => (await again()).find((c) => c.session === talk.id);
  await again();
  phone.state.question = true;
  const before = await row();
  expect(before).toMatchObject({ state: "question", at: now });
  expect(before).not.toHaveProperty("seen");
  // Away for less than that it is the same window, whatever was looked at meanwhile.
  for (const minutes of [0, 7, 8]) {
    open = [fine];
    now += minutes * minute;
    expect((await again()).map((c) => c.session)).toEqual([fine.id]);
  }
  open = [talk, fine];
  expect(await row()).toEqual(before!);
  // After that it is a window that this Pocket sees for the first time.
  open = [fine];
  now += 15 * minute + 1;
  await again();
  open = [talk, fine];
  const back = await row();
  expect(back).toMatchObject({ state: "question", at: now, seen: true });
  expect(back!.key).not.toBe(before!.key);
  // The clock is set back by an hour meanwhile. That does not make an hour more of it.
  open = [fine];
  now -= hour;
  await again();
  now += 15 * minute + 1;
  await again();
  open = [talk, fine];
  expect((await row())!.key).not.toBe(back!.key);
});

test("a connection that drops for a moment changes nothing, neither for a question nor for a reply", async () => {
  // Nobody has seen the question yet.
  const asks = new Talk().owner(0).calls(2, "bash"),
    // The first reply is out of sight by now, and what OMP added to it carries its key.
    long = new Talk().owner(0).says(2, "三份都整理好了，明细写在表里。");
  let open: OmpWindow[] & { unreadable?: string } = [asks, long],
    state: Linked | undefined = { working: true },
    now = noon + 6 * minute;
  const watch = new OmpWatch({
    windows: () => open,
    linked: (id) => (id === asks.id ? state : undefined),
    now: () => now,
  });
  await watch.read();
  for (const at of [3, 4]) await (flood(long, at, 60), watch.read());
  long.says(6, "补充：附注也改好了。");
  state = { working: true, question: true };
  const before = await watch.read();
  expect(before).toMatchObject({
    candidates: [{ key: key(asks, "e2", "form") }, { key: key(long, "e2") }],
  });
  expect(JSON.stringify(before)).not.toContain("seen");
  // OMP is back after a second or more, and Pocket links it again.
  open = [];
  state = undefined;
  now += 5000;
  expect(await watch.read()).toEqual({ candidates: [] });
  open = [asks, long];
  state = { working: true, question: true };
  expect(await watch.read()).toEqual(before);
  // Looks that cannot tell forget nothing either.
  for (let i = 0; i < 3; i++) {
    open = Object.assign([], { unreadable: "registry" });
    now += 5 * minute;
    expect(await watch.read()).toEqual({ unreadable: "registry" });
  }
  open = [];
  expect(await watch.read()).toEqual({ candidates: [] });
  open = [asks, long];
  expect(await watch.read()).toEqual(before);
});

test("a window that is listed twice waits once", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。");
  expect(await look([talk, talk])()).toHaveLength(1);
});

// Output of tools that OMP wrote down, enough to push everything before it out of the part that is read.
const flood = (t: Talk, at: number, kilobytes = 100) => {
  for (let i = 0; i < 5; i++)
    t.calls(at, "bash").message(at, {
      ...{ role: "toolResult", toolName: "bash", toolCallId: "call", isError: false },
      content: text("x".repeat(kilobytes * 1024)),
    });
  return t;
};

test("of a long conversation only the end is read", async () => {
  const talk = flood(new Talk().owner(0).says(1, "三份都整理好了。"), 2).says(5, "都核对过了。");
  expect(statSync(talk.file).size).toBeGreaterThan(tailBytes);
  // Whoever reads all of it finds the first reply, and gives this one its key.
  expect(await look([talk])()).toMatchObject([{ key: key(talk, talk.last), line: "都核对过了。" }]);
});

test("a file that grew keeps the key of a reply that is out of sight by now", async () => {
  const talk = new Talk().owner(0).says(2, "三份都整理好了，明细写在表里。");
  const again = look([talk]),
    old = { key: key(talk, "e2"), at: noon + 2 * minute };
  expect(await again()).toMatchObject([old]);
  // OMP goes on by itself, at most 384 KB from one look to the next.
  for (const at of [3, 4, 5]) {
    flood(talk, at, 50);
    expect(await again()).toEqual([]);
  }
  talk.says(6, "补充：附注也改好了。");
  expect(await again()).toMatchObject([{ ...old, line: "补充：附注也改好了。" }]);
});

test("what nobody saw between two looks is not guessed", async () => {
  const talk = new Talk().owner(0).says(2, "整理好了。");
  const again = look([talk]);
  await again();
  // A message of the owner in the part that was never read, and an answer to it.
  flood(talk.owner(3), 4).says(6, "加好了。");
  expect(await again()).toMatchObject([{ key: key(talk, talk.last), at: noon + 6 * minute }]);
  // The file is another one now.
  const other = new Talk().owner(0).says(9, "三份都换过了。");
  flood(other, 10).says(11, "补充一点。");
  const first = flood(new Talk().owner(0).says(2, "整理好了。"), 3, 200);
  const replaced = look([first]);
  first.says(4, "好了。");
  await replaced();
  writeFileSync(first.file, readFileSync(other.file));
  expect(await replaced()).toMatchObject([{ key: key(first, other.last), at: noon + 11 * minute }]);
});

test("a file that changes while it is read is not taken for the one that was looked at", () => {
  const talk = new Talk().owner(0).says(2, "整理好了。"),
    { mtimeMs } = statSync(talk.file);
  expect(journalTail(talk.file, mtimeMs)).toHaveLength(4);
  expect(() => journalTail(talk.file, mtimeMs - 1)).toThrow();
});

test("half a line at the end of a long file does not lose the key", async () => {
  const talk = new Talk().owner(0).says(2, "三份都整理好了。"),
    again = look([talk]);
  await again();
  for (const at of [3, 4]) await (flood(talk, at, 60), again());
  const before = await (talk.says(5, "附注也改好了。"), again());
  expect(before[0]!.key).toBe(key(talk, "e2"));
  const line = JSON.stringify({
    type: "custom",
    id: "x1",
    timestamp: new Date(noon).toISOString(),
    data: "x",
  });
  for (const part of [line.slice(0, 30), line.slice(30) + "\n"])
    expect(await (talk.raw(part), again())).toEqual(before);
});

test("a reply whose question is out of sight shows no digits, unless that question was seen before", async () => {
  const long = flood(new Talk().owner(0, "新的登录密码是什么？"), 1).says(5, "Tiger26 已经生效。");
  expect((await look([long])())[0]).not.toHaveProperty("line");
  // All of the longest file that is read whole is in sight.
  const whole = new Talk().says(5, "共 128 行。"),
    pad = (length: number) => JSON.stringify({ type: "custom", data: "x".repeat(length) }) + "\n";
  whole.raw(pad(tailBytes - statSync(whole.file).size - pad(0).length));
  expect(statSync(whole.file).size).toBe(tailBytes);
  expect(await look([whole])()).toMatchObject([{ line: "共 128 行。" }]);
  // Seen while it was in sight, and it was about something else.
  const talk = new Talk().owner(0, "一共多少行？");
  const again = look([talk]);
  await again();
  flood(talk, 1, 50);
  await again();
  flood(talk, 2, 50).says(5, "共 128 行。");
  expect((await again())[0]).toMatchObject({ line: "共 128 行。" });
  // And it was about a password.
  const about = new Talk().owner(0, "新的登录密码是什么？");
  const later = look([about]);
  await later();
  flood(about, 1, 50);
  await later();
  flood(about, 2, 50).says(5, "Tiger26 已经生效。");
  expect((await later())[0]).not.toHaveProperty("line");
});

test("a line that was hidden stays hidden when the question about it moves out of sight", async () => {
  const talk = new Talk().owner(0, "新的登录密码是什么？");
  const { size } = statSync(talk.file);
  talk.says(2, "Tiger26 已经生效。");
  const again = look([talk]),
    before = await again();
  expect(before[0]).not.toHaveProperty("line");
  // Something that is no message pushes the question out, and the reply is the first line in sight.
  const entry = (data: string) => JSON.stringify({ type: "custom", customType: "notes", data }) + "\n",
    room = tailBytes + size - 1 - statSync(talk.file).size - entry("").length;
  talk.raw(entry("x".repeat(room)));
  expect(statSync(talk.file).size - tailBytes).toBe(size - 1);
  expect(await again()).toEqual(before);
});

test("an entry without an id is told by its time, and one without a time by that of its message", async () => {
  const talk = new Talk().owner(0);
  const message = { role: "assistant", stopReason: "stop", content: text("整理好了。") };
  const again = look([talk]);
  talk.entry(2, { type: "message", id: undefined, message });
  const time = new Date(noon + 2 * minute).toISOString();
  expect(await again()).toMatchObject([{ key: key(talk, time), at: noon + 2 * minute }]);
  talk.owner(3).entry(4, {
    type: "message",
    timestamp: undefined,
    message: { ...message, timestamp: noon + 4 * minute },
  });
  expect(await again()).toMatchObject([{ key: key(talk, "e4"), at: noon + 4 * minute }]);
});

test("two replies without id and time of the entry are two, and a time ahead does not hold the key", async () => {
  const said = (at: number) => ({
    ...{ role: "assistant", stopReason: "stop", content: text("整理好了。") },
    timestamp: noon + at * minute,
  });
  const bare = { type: "message", id: undefined, timestamp: undefined },
    talk = new Talk().owner(0).entry(2, { ...bare, message: said(2) }),
    again = look([talk]);
  const [one] = await again();
  const [other] = await (talk.owner(30).entry(31, { ...bare, message: said(31) }), again());
  expect(other!.key).not.toBe(one!.key);
  // Written while the clock was a day ahead.
  const day = 24 * 60,
    ahead = new Talk().owner(0).says(day, "三份都整理好了。").says(300, "夜间也过了。"),
    failed = new Talk().owner(0).fails(day).fails(300);
  expect(await look([ahead, failed])()).toMatchObject([
    { key: key(ahead, "e3"), at: noon + 300 * minute },
    { key: key(failed, "e3"), at: noon + 300 * minute },
  ]);
});

test("a picture that is longer than all that is read ends the waiting too", async () => {
  // More than is read at first, and more than is read at all.
  for (const kilobytes of [500, 4500]) {
    const talk = new Talk().owner(0).says(2, "整理好了。");
    const again = look([talk]),
      before = await again();
    const image = { type: "image", mimeType: "image/png", data: "A".repeat(kilobytes * 1024) };
    const whole = JSON.stringify({
      ...{ type: "message", id: "e3", parentId: "e2", timestamp: new Date(noon + 3 * minute).toISOString() },
      message: { role: "user", content: [image] },
    });
    // Half of it is there, and no other line can be seen.
    talk.raw(whole.slice(0, -40));
    expect(await again()).toEqual(before);
    talk.raw(whole.slice(-40) + "\n");
    expect(await again()).toEqual([]);
    expect(await look([talk])()).toEqual([]);
  }
});

test("a long entry that is nobody's message leaves waiting what waits before it", async () => {
  const note = (kilobytes: number) => ({
    ...{ type: "compaction", summary: "x".repeat(kilobytes * 1024) },
    ...{ firstKeptEntryId: "e1", tokensBefore: 1 },
  });
  const ask = { questions: [{ question: "要保留日志吗？" }] },
    reply = new Talk().owner(0).says(2, "整理好了。"),
    form = new Talk().owner(0).calls(2, "ask", ask),
    code = new Talk().owner(0, "新的登录密码是什么？").says(2, "Tiger26 已经生效。"),
    again = look([reply, form, code]),
    before = await again();
  expect(before.map((c) => [c.state, c.line, c.ask])).toEqual([
    ["finished", "整理好了。", undefined],
    ["question", undefined, "要保留日志吗？"],
    ["finished", undefined, undefined],
  ]);
  for (const talk of [reply, form, code]) talk.entry(3, note(420));
  expect(await again()).toEqual(before);
  // Also for a Pocket that has not seen it before, and while the next line is half there.
  for (const talk of [reply, form, code]) talk.raw('{"type":"custom"');
  expect(await again()).toEqual(before);
  expect(await look([reply, form, code])()).toEqual(before);
  // The longest that is still read back.
  const far = new Talk().owner(0).says(2, "整理好了。").entry(3, note(3500));
  expect(await look([far])()).toMatchObject([{ key: key(far, "e2") }]);
  // A person wrote after it, and an approval is open all the same. Its call says which one it is.
  const open = new Talk().owner(0).calls(2, "bash").entry(3, note(420)).phone(4, "顺便看看日志");
  expect(await look([open], link({ working: true, question: true }))()).toEqual([
    {
      ...{ key: key(open, "e2", "form"), source: "omp", name: "", state: "question" },
      ...{ at: noon + 2 * minute, session: open.id },
    },
  ]);
  // Work that ends without a word does not either.
  const silent = flood(new Talk().owner(0).says(2, "整理好了。"), 3).says(4, "");
  expect(await look([silent])()).toMatchObject([{ key: key(silent, "e2"), line: "整理好了。" }]);
  // What another agent or a tool says after it settles nothing.
  const agent = { role: "user", content: text("样本 B 已经交接"), attribution: "agent" },
    between = new Talk().owner(0).says(2, "整理好了。").entry(3, note(420)).message(4, agent);
  expect(await look([between])()).toMatchObject([{ key: key(between, "e2"), line: "整理好了。" }]);
  // Several of them, and what was asked is out of sight again.
  const long = flood(new Talk().owner(0, "新的登录密码是什么？"), 1, 1000).says(2, "Tiger26 已经生效。");
  long.entry(3, note(420));
  expect(await look([long])()).toMatchObject([{ key: key(long, "e12"), state: "finished" }]);
  expect((await look([long])())[0]).not.toHaveProperty("line");
});

test("the answer of a tool behind a long entry does not say what an open form belongs to", async () => {
  // Two commands of one message. The first is done, and the second waits for a yes.
  const both = two()
    .entry(2, { type: "custom", data: "x".repeat(420 * 1024) })
    .result(3, "bash", "a");
  expect(await look([both], link({ working: true, question: "8" }))()).toMatchObject([
    { key: key(both, "e2", "form", "8"), at: noon + 3 * minute },
  ]);
});

test("a linked session is called as Pocket calls it elsewhere", async () => {
  const talk = new Talk({ title: "New session", folder: "ledger" }).owner(0).says(2, "整理好了。");
  const name = async (called?: string) =>
    (await look([talk], { linked: () => ({ working: false, name: called }) })())[0]!.name;
  expect(await name("季度对账")).toBe("季度对账");
  expect(await name("ledger")).toBe("");
  // It has no better one.
  expect(await name("")).toBe("New session");
  expect(await name()).toBe("New session");
});

// Lines that OMP 19.8.15 wrote itself, see the head of that file.
test("the conversation files of a real OMP are understood", async () => {
  const recorded = readFileSync(join(import.meta.dir, "omp-19.8.15-frames.txt"), "utf8");
  const lines = (name: string) =>
    recorded
      .split("\n# " + name + "\n")[1]!
      .split("\n\n")[0]!
      .trim()
      .split("\n");
  const cleared = new Talk(),
    helped = new Talk();
  const states: unknown[] = [];
  const again = look([cleared]);
  for (const line of lines("journal")) {
    const [open] = await (cleared.raw(line + "\n"), again());
    states.push(open?.line ?? null);
  }
  expect(states).toEqual([null, null, null, "Tests are running。", null, null, "Second answer."]);
  // A task in the background failed, and OMP says so in fewer words than it had before.
  const failed = new Talk();
  for (const line of lines("failed-job")) {
    const { f } = JSON.parse(line);
    if (f.t === "entry") failed.raw(JSON.stringify(f.entry) + "\n");
  }
  expect(await look([failed])()).toMatchObject([
    { key: key(failed, "e8"), line: "Two tests fail, I fixed them." },
  ]);
  // A helper came back after thirteen seconds, and OMP had said that it would report.
  helped.raw(lines("journal-helper").join("\n") + "\n");
  expect(await look([helped])()).toMatchObject([
    { key: key(helped, "e6"), at: Date.parse("2026-12-28T12:55:41.220Z"), line: "All done." },
  ]);
});

// A computer with OMP windows. The program "omp" and what it lists are made up. A window is a small
// program of our own that holds a connection to Pocket as OMP does.
function computer() {
  const home = mkdtempSync(join(root, "mac-")),
    agent = join(home, "agent"),
    store = join(agent, "sessions", "demo"),
    binary = join(home, "omp"),
    list: Partial<Host>[] = [],
    children: Bun.Subprocess[] = [];
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const bridge = makeBridge();
  let ignored: number | undefined;
  const tell = (text = JSON.stringify({ version: 1, hosts: list })) =>
    writeFileSync(join(home, "list"), text);
  const program = (body = "cat list") =>
    writeFileSync(binary, `#!/bin/sh\necho "$*" >> calls\n${body}\n`, { mode: 0o700 });
  program();
  tell();
  const client = { cwd: home, env: { PATH: "/usr/bin:/bin" }, binary },
    catalog = new MacCatalog(bridge, {
      client,
      data: join(home, "data"),
      agent,
      ignore: () => ignored,
    });
  const online = async (count: number) => {
    for (let i = 0; bridge.pending() !== count && i < 200; i++) await Bun.sleep(10);
    expect(bridge.pending()).toBe(count);
  };
  return {
    ...{ home, agent, bridge, client, catalog, list, tell, program },
    ignore: (pid: number) => (ignored = pid),
    calls: () =>
      existsSync(join(home, "calls")) ? readFileSync(join(home, "calls"), "utf8").split("\n").length - 1 : 0,
    file: (id: string) => join(store, "2027-01-04T12-00-00_" + id + ".jsonl"),
    save(id: string, title?: string, cwd = "/work/ledger") {
      const head = JSON.stringify({ type: "session", id, cwd });
      const lines = title === undefined ? [head] : [JSON.stringify({ type: "title", title }), head];
      writeFileSync(this.file(id), lines.join("\n") + "\n", { mode: 0o600 });
      return this.file(id);
    },
    // An OMP with this session connects.
    async open(more: Partial<Host> = {}) {
      const room = "room-" + String(children.length).padStart(8, "0"),
        go = "const s = new WebSocket(process.argv[1]); s.onclose = s.onerror = () => process.exit()",
        child = Bun.spawn([process.execPath, "-e", go, bridge.relay + "/r/" + room + "?role=host"], {
          stdio: ["ignore", "ignore", "ignore"],
        });
      children.push(child);
      await online(children.filter((c) => c.exitCode === null && !c.killed).length);
      const host = {
        ...{ pid: child.pid, instanceId: "instance-" + children.length, sessionId: crypto.randomUUID() },
        ...{ generation: 1, access: "control" as const, relayConnected: true },
        ...more,
      };
      list.push(host);
      tell();
      return host.sessionId;
    },
    // The window is closed.
    async shut(id: string) {
      const n = list.findIndex((h) => h.sessionId === id),
        child = children.find((c) => c.pid === list[n]!.pid)!;
      list.splice(n, 1);
      tell();
      child.kill();
      await child.exited;
      await online(children.filter((c) => c.exitCode === null && !c.killed).length);
    },
    links: (id: string, session: object = { live: true, ended: false }) =>
      (catalog as any).connected.set(id, session),
    async [Symbol.asyncDispose]() {
      catalog.shutdown();
      bridge.close();
      for (const c of children) c.kill();
      await Promise.all(children.map((c) => c.exited));
    },
  };
}

test("every window that shares itself is listed, linked or not, with its file and its title", async () => {
  await using mac = computer();
  const plain = await mac.open({ sessionName: "账本对账", cwd: "/work/ledger" }),
    linked = await mac.open({ access: "view" }),
    fresh = await mac.open(),
    lab = await mac.open();
  mac.save(plain, "An older title");
  mac.save(linked, "季度 / 对账");
  mac.save(lab);
  mac.ignore(mac.list.find((h) => h.sessionId === lab)!.pid!);
  mac.links(linked);
  // In OMP's list, but not a window of this Pocket, or not one that shares its words.
  for (const more of [
    {},
    { pid: mac.list[0]!.pid, access: "none" as any },
    { pid: mac.list[0]!.pid, sessionId: "x" },
  ]) {
    const id = crypto.randomUUID();
    mac.save(id);
    mac.list.push({ ...mac.list[0], pid: process.pid, sessionId: id, ...more });
  }
  mac.tell();
  expect(await mac.catalog.shared()).toEqual([
    { id: plain, file: mac.file(plain), title: "账本对账", folder: "ledger", access: "control" },
    { id: linked, file: mac.file(linked), title: "季度 / 对账", folder: "ledger", access: "view" },
  ] as any);
  // The folder that OMP works in now, not the one it was started in.
  const moved = await mac.open({ cwd: "/work/ledger/src" });
  mac.save(moved, "ledger");
  expect((await mac.catalog.shared()).find((w) => w.id === moved)!.folder).toBe("src");
  await mac.shut(moved);
  // It has no file until something was said in it.
  mac.save(fresh);
  const ids = async () => (await mac.catalog.shared()).map((w) => w.id);
  expect(await ids()).toEqual([plain, linked, fresh]);
  // Nobody waits for a link when every window has one.
  spyOn(mac.bridge, "pending").mockReturnValue(0);
  expect(await ids()).toEqual([plain, linked, fresh]);
});

test("that a window waits for input is taken from OMP's list, and only from a plain yes", async () => {
  await using mac = computer();
  for (const inputRequired of [true, false, undefined, "true", 1]) {
    const id = await mac.open({ inputRequired: inputRequired as any, inputKind: "approval" });
    mac.save(id);
  }
  expect((await mac.catalog.shared()).map((w) => w.asks)).toEqual([true, ...Array(4).fill(undefined)]);
  // One look at that list costs one start of OMP, as before.
  expect(mac.calls()).toBe(1);
});

test("once the file is newer than OMP's list, the list no longer says that the window waits for input", async () => {
  await using mac = computer();
  let now = Date.now();
  const pass = (seconds: number) => setSystemTime((now += seconds * 1000));
  pass(0);
  const file = mac.save(await mac.open({ inputRequired: true }));
  // The clock of a file is finer than ours.
  const wrote = () => utimesSync(file, (now + 0.7) / 1000, (now + 0.7) / 1000);
  // What the list says, and how often OMP was asked for it.
  const ask = async () => {
    const before = mac.calls(),
      [window] = await mac.catalog.shared();
    return [window!.asks, mac.calls() - before];
  };
  wrote();
  expect(await ask()).toEqual([true, 1]);
  pass(11);
  expect(await ask()).toEqual([true, 1]);
  // The owner answers at the Mac, and OMP writes that down. Its list is still the old one.
  pass(5);
  wrote();
  pass(1);
  expect(await ask()).toEqual([undefined, 0]);
  // OMP does not answer, so it is still the old one.
  mac.program("exit 1");
  pass(30);
  expect(await ask()).toEqual([undefined, 1]);
  // The next one is newer than the file, and a form is open.
  mac.program();
  expect(await ask()).toEqual([true, 1]);
});

test("of the saved conversations only the wanted ones are opened, by the same rules", async () => {
  await using mac = computer();
  const [one, two, twice] = Array.from({ length: 3 }, () => crypto.randomUUID()) as [string, string, string];
  for (const id of [one, two, twice]) mac.save(id, "账本对账");
  const other = join(mac.agent, "sessions", "other");
  mkdirSync(other, { mode: 0o700 });
  writeFileSync(join(other, "x_" + twice + ".jsonl"), readFileSync(mac.file(twice)), { mode: 0o600 });
  expect([...savedSessions(mac.agent, new Set([one, twice])).keys()]).toEqual([one]);
  expect([...savedSessions(mac.agent).keys()].sort()).toEqual([one, two].sort());
});

test("without a window nothing is started, and that nobody is there is no fault", async () => {
  await using mac = computer();
  expect(await mac.catalog.shared()).toEqual([]);
  // A session that ended stays in the catalog until somebody asks for the list of sessions.
  mac.links(crypto.randomUUID(), { live: false, ended: true });
  const none = await mac.catalog.shared();
  expect([none.length, none.unreadable, mac.calls()]).toEqual([0, undefined, 0]);
});

test("a list that cannot be had is no empty list, and says why", async () => {
  await using mac = computer();
  mac.save(await mac.open());
  const why = async () => {
    const list = await mac.catalog.shared();
    expect(list).toHaveLength(0);
    return list.unreadable;
  };
  mac.program("exit 1");
  expect(await why()).toBe("registry");
  mac.program("echo '{broken'");
  expect(await why()).toBe("registry");
  mac.program();
  mac.tell('{"version":2,"hosts":[]}');
  expect(await why()).toBe("version");
  mac.tell();
  // As on a Linux whose owner makes folders that a group may write to.
  chmodSync(join(mac.agent, "sessions"), 0o770);
  expect(await why()).toBe("folder");
  chmodSync(join(mac.agent, "sessions"), 0o700);
  expect(await mac.catalog.shared()).toHaveLength(1);
  // The connection says that somebody is there, and lsof finds nobody.
  await mac.shut(mac.list[0]!.sessionId!);
  const pending = spyOn(mac.bridge, "pending").mockReturnValue(1);
  expect(await why()).toBe("lsof");
  // The window was closed while it was looked for.
  pending.mockReturnValueOnce(1).mockReturnValue(0);
  expect(await why()).toBeUndefined();
});

test("project folders and files that may not be read are not the same as nobody", async () => {
  const reasons: Record<string, unknown> = {};
  // As on a Linux whose owner makes folders that a group may write to.
  for (const [what, mode] of [
    ["folder of the group", 0o770],
    ["closed folder", 0],
    ["file of the group", 0o664],
  ] as const) {
    await using mac = computer();
    const id = await mac.open(),
      path = what.startsWith("file") ? mac.save(id) : join(mac.agent, "sessions", "demo");
    mac.save(id);
    const before = statSync(path).mode & 0o777,
      ask = async () => {
        const list = await mac.catalog.shared();
        return list.unreadable ?? list.length;
      };
    chmodSync(path, mode);
    reasons[what] = await ask();
    chmodSync(path, before);
    expect(await ask()).toBe(1);
    // In a window in which nothing was said yet there is nothing to read, and the conversation of a
    // window that is closed does not matter.
    await mac.shut(id);
    await mac.open();
    if (what.startsWith("file")) chmodSync(path, mode);
    expect(await ask()).toBe(0);
  }
  expect(reasons).toEqual({
    "folder of the group": "folder",
    "closed folder": "folder",
    "file of the group": "folder",
  });
});

test("while OMP takes its time everything else goes on", async () => {
  await using mac = computer();
  mac.save(await mac.open());
  mac.program("sleep 0.6\ncat list");
  const start = performance.now(),
    list = mac.catalog.shared();
  let first = "";
  void list.then(() => (first ||= "list"));
  await Bun.sleep(20);
  first ||= "timer";
  expect([first, performance.now() - start < 400]).toEqual(["timer", true]);
  expect(await list).toHaveLength(1);
});

test("OMP is asked every half a minute, and at once when a window came or went", async () => {
  await using mac = computer();
  let now = Date.now();
  const pass = (seconds: number) => setSystemTime((now += seconds * 1000));
  const ask = async () => {
    const before = mac.calls(),
      { length } = await mac.catalog.shared();
    return [length, mac.calls() - before];
  };
  pass(0);
  mac.save(await mac.open());
  // OMP is in its own list a moment after it has connected. Until then no answer is kept.
  expect(await ask()).toEqual([1, 1]);
  pass(9);
  expect(await ask()).toEqual([1, 1]);
  pass(2);
  expect(await ask()).toEqual([1, 1]);
  pass(5);
  expect(await ask()).toEqual([1, 0]);
  pass(24);
  expect(await ask()).toEqual([1, 0]);
  pass(2);
  expect(await ask()).toEqual([1, 1]);
  const next = await mac.open();
  mac.save(next);
  expect(await ask()).toEqual([2, 1]);
  pass(11);
  expect(await ask()).toEqual([2, 1]);
  expect(await ask()).toEqual([2, 0]);
  await mac.shut(next);
  expect(await ask()).toEqual([1, 1]);
  // The clock was set back.
  pass(11);
  expect(await ask()).toEqual([1, 1]);
  pass(-3600);
  expect(await ask()).toEqual([1, 1]);
  pass(11);
  expect(await ask()).toEqual([1, 1]);
  expect(await ask()).toEqual([1, 0]);
});

test("an answer that OMP owes does not take the windows away, for two minutes", async () => {
  await using mac = computer();
  let now = Date.now();
  const pass = (seconds: number) => setSystemTime((now += seconds * 1000));
  const ask = async () => {
    const list = await mac.catalog.shared();
    return list.unreadable ?? list.length;
  };
  pass(0);
  mac.save(await mac.open());
  await ask();
  pass(11);
  expect(await ask()).toBe(1);
  mac.program("exit 1");
  pass(40);
  expect(await ask()).toBe(1);
  pass(75);
  expect(await ask()).toBe(1);
  pass(10);
  expect(await ask()).toBe("registry");
  mac.program();
  expect(await ask()).toBe(1);
  // Who came since is not in the last answer.
  mac.program("exit 1");
  mac.save(await mac.open());
  expect(await ask()).toBe("registry");
});

// Programs that never give Pocket its answer. The numbers of their processes are written down: what such
// a program has started is not Pocket's to end, and the tests end it.
const silent = {
  "does not listen when it is told to end": "echo $$ >> pids\ntrap '' TERM\nwhile :; do sleep 0.1; done",
  "waits for another program": "echo $$ >> pids\nsleep 60 &\necho $! >> pids\nwait",
  "has left its output to another program": "sleep 60 &\necho $! >> pids\ncat list",
};
const pids = (home: string) =>
  existsSync(join(home, "pids"))
    ? readFileSync(join(home, "pids"), "utf8").trim().split("\n").map(Number)
    : [];
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const ends = (home: string) => {
  for (const pid of pids(home)) if (runs(pid)) process.kill(pid, "SIGKILL");
};
const within = <T>(answer: Promise<T>, ms: number) =>
  Promise.race([answer, Bun.sleep(ms).then(() => "still at it" as const)]);

test("a program that never answers is not waited for: the question fails in its time, as it always does", async () => {
  // In place of the lsof of this computer, for the next question.
  let lsof = "";
  const real = Bun.spawn,
    spawn = spyOn(Bun, "spawn").mockImplementation(((command: string[], o: object) =>
      command[0]!.endsWith("/lsof")
        ? real([lsof, ...command.slice(1)], { ...o, cwd: join(lsof, "..") })
        : real(command, o)) as typeof Bun.spawn);
  const homes: string[] = [];
  const said = (answer: Promise<unknown>, ms: number) =>
    within(
      answer.then(
        () => "an answer",
        (e) => e.code,
      ),
      // This computer may be busy.
      ms + 3000,
    );
  try {
    await Promise.all(
      Object.entries(silent).flatMap(([what, body]) =>
        // When whoever asks gives up, and in the time of the program itself when nobody does.
        [300, undefined].flatMap((ms) =>
          ["lsof", "registry"].map(async (code) => {
            const home = mkdtempSync(join(root, "silent-")),
              binary = join(home, "program"),
              signal = ms ? AbortSignal.timeout(ms) : new AbortController().signal;
            homes.push(home);
            writeFileSync(join(home, "list"), JSON.stringify({ version: 1, hosts: [] }));
            writeFileSync(binary, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
            lsof = binary;
            const answer =
              code === "lsof"
                ? said(peerPids(1, signal), ms ?? 2000)
                : said(
                    sharedHosts({ binary, cwd: home, env: { PATH: "/usr/bin:/bin" } }, signal),
                    ms ?? 5500,
                  );
            expect({ what, ms, said: await answer }).toEqual({ what, ms, said: code });
            await Bun.sleep(200);
            // The program itself is gone. The one that has ended by itself has written down another one.
            if (body.includes("$$"))
              expect({ what, runs: runs(pids(home)[0]!) }).toEqual({ what, runs: false });
          }),
        ),
      ),
    );
  } finally {
    spawn.mockRestore();
    homes.forEach(ends);
  }
}, 30_000);

test("while OMP never answers its list says why, is asked for again, and is there once OMP does", async () => {
  const timeout = AbortSignal.timeout;
  // A question may take six seconds. That is long for a test, and only here they are used up.
  let most = 6000;
  const short = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(Math.min(ms, most)));
  try {
    for (const [what, body] of Object.entries(silent)) {
      await using mac = computer();
      const id = await mac.open(),
        watch = new OmpWatch({ windows: () => mac.catalog.shared() }),
        message = { role: "assistant", stopReason: "stop", content: text("三份样本都核对完了。") },
        entry = { type: "message", id: "e1", timestamp: new Date().toISOString(), message };
      appendFileSync(mac.save(id), JSON.stringify(entry) + "\n");
      // What a look comes to, and how often OMP was asked for it.
      const look = async () => {
        const before = mac.calls(),
          offer = await within(watch.read(), 7000);
        if (typeof offer === "string") return [offer];
        return ["unreadable" in offer ? offer.unreadable : offer.candidates.length, mac.calls() - before];
      };
      expect(await look()).toEqual([1, 1]);
      try {
        mac.program(body);
        // The lsof of this computer has to be done by then, or it is the one that is named.
        most = 1800;
        for (let n = 0; n < 2; n++) expect([what, ...(await look())]).toEqual([what, "registry", 1]);
        mac.program();
        most = 6000;
        expect([what, ...(await look())]).toEqual([what, 1, 1]);
      } finally {
        ends(mac.home);
      }
    }
  } finally {
    short.mockRestore();
  }
}, 30_000);

// A cold OMP or a locked store can hold up everything for seconds. The time of the question is over then,
// and its answer has long been there.
test("an answer that came while Pocket itself was held up still counts", async () => {
  const home = mkdtempSync(join(root, "held-")),
    binary = join(home, "program");
  writeFileSync(binary, "#!/bin/sh\necho here\n", { mode: 0o700 });
  const said: [number, string][] = [],
    never = new AbortController().signal;
  for (const ms of [0, 400, 550, 700, 850, 1000]) {
    const answer = printed([binary], 500, never).catch(() => "none");
    Bun.sleepSync(ms);
    said.push([ms, (await answer).trim()]);
  }
  expect(said).toEqual([0, 400, 550, 700, 850, 1000].map((ms) => [ms, "here"]));
});

// What a program leaves behind must not add up here: one question every five seconds is a lot in a week.
test("nothing stays open here for a program that has left its output to another one", async () => {
  const home = mkdtempSync(join(root, "left-")),
    binary = join(home, "program"),
    open = () => readdirSync("/dev/fd").length;
  writeFileSync(binary, "#!/bin/sh\n" + silent["has left its output to another program"] + "\n", {
    mode: 0o700,
  });
  try {
    const before = open();
    for (let n = 0; n < 10; n++)
      await expect(printed([binary], 150, new AbortController().signal, { cwd: home })).rejects.toThrow();
    await Bun.sleep(100);
    expect(pids(home).filter(runs).length).toBeGreaterThan(5);
    expect(open() - before).toBeLessThan(5);
  } finally {
    ends(home);
  }
});

// The signal of a computer that only shares its windows lives as long as the service.
test("a question leaves nothing at the signal that it was asked with, and one that is over asks nothing", async () => {
  const home = mkdtempSync(join(root, "asked-")),
    binary = join(home, "program"),
    { signal } = new AbortController(),
    [on, off] = [spyOn(signal, "addEventListener"), spyOn(signal, "removeEventListener")];
  writeFileSync(binary, "#!/bin/sh\necho here >> asked\necho here\n", { mode: 0o700 });
  expect(await printed([binary], 5000, signal, { cwd: home })).toBe("here\n");
  expect(on.mock.calls.length).toBeGreaterThan(0);
  expect(off.mock.calls).toEqual(on.mock.calls);
  await expect(printed([binary], 5000, AbortSignal.abort(), { cwd: home })).rejects.toThrow();
  expect(readFileSync(join(home, "asked"), "utf8")).toBe("here\n");
});

// A computer that only shares its windows asks with a signal that ends with the service and no sooner.
test("a scan for shared windows ends although OMP never answers, and the next one asks again", async () => {
  await using mac = computer();
  await mac.open();
  mac.program(silent["has left its output to another program"]);
  const note = spyOn(console, "warn").mockImplementation(() => {}),
    share = attachShared(mac.bridge, mac.client);
  try {
    expect(await within(share.scan(), 9000)).not.toBe("still at it");
    expect([share.status().stage, mac.calls()]).toEqual(["registry", 1]);
    mac.program();
    await within(share.scan(), 9000);
    // It has the list, and what it gets for a link is none.
    expect(share.status().stage).not.toBe("registry");
    expect(mac.calls()).toBeGreaterThan(1);
  } finally {
    share.stop();
    note.mockRestore();
    ends(mac.home);
  }
}, 30_000);

test("a catalog that is shut down no longer listens to the relay, and lists nobody", async () => {
  await using mac = computer();
  mac.save(await mac.open());
  const watch = mac.bridge.watchHosts.bind(mac.bridge);
  let listening = 0;
  spyOn(mac.bridge, "watchHosts").mockImplementation((listener) => {
    const stop = watch(listener);
    listening++;
    return () => (listening--, stop());
  });
  expect(await mac.catalog.shared()).toHaveLength(1);
  expect(await mac.catalog.shared()).toHaveLength(1);
  expect(listening).toBe(1);
  mac.catalog.shutdown();
  const none = await mac.catalog.shared();
  expect([listening, none.length, none.unreadable]).toEqual([0, 0, undefined]);
});

test("the beginning of a file is read again only after the file has changed", async () => {
  await using mac = computer();
  const id = await mac.open(),
    date = (n: number) => new Date(noon + n * minute);
  const titles = async () => (await mac.catalog.shared()).map((w) => w.title);
  utimesSync(mac.save(id, "甲方对账"), date(1), date(1));
  expect(await titles()).toEqual(["甲方对账"]);
  utimesSync(mac.save(id, "乙方对账"), date(1), date(1));
  expect(await titles()).toEqual(["甲方对账"]);
  utimesSync(mac.file(id), date(2), date(2));
  expect(await titles()).toEqual(["乙方对账"]);
  // OMP may move it to another project.
  rmSync(mac.file(id));
  expect(await titles()).toEqual([]);
  mac.save(id, "丙方对账");
  expect(await titles()).toEqual(["丙方对账"]);
});

test("the windows of a computer, looked at through their files", async () => {
  await using mac = computer();
  const id = await mac.open({ sessionName: "ledger" }),
    watch = new OmpWatch({ windows: () => mac.catalog.shared() });
  const said = { role: "assistant", stopReason: "stop", content: text("三处差异已经定位。") };
  const entry = { type: "message", id: "e1", parentId: null, timestamp: new Date(noon).toISOString() };
  appendFileSync(mac.save(id), JSON.stringify({ ...entry, message: said }) + "\n");
  expect(await watch.read()).toEqual({
    candidates: [
      {
        ...{ key: waitingKey("omp", id, "e1"), source: "omp", name: "", state: "finished" },
        ...{ at: noon, line: "三处差异已经定位。", session: id },
      },
    ],
  });
  mac.program("exit 1");
  expect(await watch.read()).toEqual({ unreadable: "registry" });
  await mac.shut(id);
  expect(await watch.read()).toEqual({ candidates: [] });
});

test("a result that OMP still owed is news, wherever in the reply it said so", async () => {
  const done = "三处差异已经定位，都改好了，明细写在表里。",
    later = "全量测试还在后台跑，跑完我再汇报。";
  for (const first of [
    done + "\n\n" + later,
    done + "\n- 附注也改好了\n- " + later,
    done + "\n\n要等测试在后台跑完再发布吗？",
    "All three rows are fixed, see the table.\n\nThe full suite is still running, I will report.",
  ]) {
    const talk = new Talk().owner(0).says(1, first),
      again = look([talk]);
    expect(await again()).toMatchObject([{ key: key(talk, "e2"), at: noon + minute }]);
    talk.says(9, "有两项没过。");
    expect(await again()).toMatchObject([{ key: key(talk, "e3"), at: noon + 9 * minute }]);
  }
  // Another mark at the end of a line is no promise.
  const list = new Talk()
    .owner(0)
    .says(1, done + "\n- 附注改好了；  \n- 表头改好了，")
    .says(3, "页码也改好了。");
  expect(await look([list])()).toMatchObject([{ key: key(list, "e2"), at: noon + minute }]);
});

test("an announcement is no result when the owner stopped what it speaks of", async () => {
  const { talk, at } = announced();
  const stopped = { working: false, stopped: true };
  expect(await at(1.1, { working: true })).toBeUndefined();
  // He pressed Esc while OMP waited for its work in the background. That writes nothing into the file.
  expect(await at(2, stopped)).toBeUndefined();
  expect(await at(12, stopped)).toMatchObject({ line: coming, seen: true });
  expect(await at(13)).toMatchObject({ line: coming, seen: true });
  talk.says(14, "过了。");
  expect(await at(14.1, { working: false })).not.toHaveProperty("seen");
});

test("the result that a reply with a question still owed is news, and the question stands", async () => {
  const talk = new Talk().owner(0).says(1, coming + "要先发布吗？"),
    again = look([talk]);
  expect(await again()).toMatchObject([{ key: key(talk, "e2"), state: "question", ask: "要先发布吗？" }]);
  talk.says(9, "测试全过。");
  expect(await again()).toMatchObject([
    {
      ...{ key: key(talk, "e3"), at: noon + 9 * minute, state: "question" },
      ...{ line: "测试全过。", ask: "要先发布吗？" },
    },
  ]);
});

test("an answer that is written while OMP is asked for its list is newer than that list", async () => {
  await using mac = computer();
  const file = mac.save(await mac.open({ inputRequired: true }));
  utimesSync(file, Date.now() / 1000 - 5, Date.now() / 1000 - 5);
  expect((await mac.catalog.shared())[0]!.asks).toBe(true);
  mac.program(`cat list; sleep 0.05; touch '${file}'`);
  expect((await mac.catalog.shared())[0]!.asks).toBeUndefined();
});

test("the word of a lost link holds when something is written that is nobody's message", async () => {
  const row = announced("开发服务器已在后台运行。");
  const now = await row.at(1.1, { working: false });
  row.talk.entry(2, { type: "model_change", model: "a/b" });
  expect(await row.at(2.1)).toEqual(now!);
});

test("work that ends without a word after the owner stopped a run leaves the last result standing", async () => {
  const talk = new Talk().owner(0).says(1, "三份都核对完了，差异三处。");
  talk.calls(2, "bash").fails(3, "aborted").calls(4, "bash").result(5).says(6, "");
  expect(await look([talk])()).toMatchObject([{ key: key(talk, "e2"), at: noon + minute }]);
});

test("after a reply that only announces, or a longer announcement, the result is what others add to", async () => {
  const both = "单元测试和浏览器测试都在后台跑，跑完我再逐个汇报。";
  for (const before of [
    (t: Talk) => t.says(3, "单元测试和浏览器测试都在后台跑。\n\n跑完我再逐个汇报，先不用等我。"),
    (t: Talk) => t.says(3, "- 单元测试在后台跑\n- 浏览器测试也在后台跑"),
    (t: Talk) => t.says(1, "三份都核对完了，差异三处。").says(3, both),
  ]) {
    const talk = before(new Talk().owner(0)).says(8, "单元测试全过。"),
      again = look([talk]),
      first = talk.last;
    expect(await again()).toMatchObject([{ key: key(talk, first), at: noon + 8 * minute }]);
    // Shorter than that result: an addition, and a quarter of an hour counts from the result.
    talk.says(19, "归档了。");
    expect(await again()).toMatchObject([{ key: key(talk, first), at: noon + 8 * minute }]);
    // Longer than that: the second result, on the phone too.
    talk.says(20, "浏览器测试有两项没过。");
    expect(await again()).toMatchObject([{ key: key(talk, talk.last), at: noon + 20 * minute }]);
  }
  // An announcement that only adds changes nothing of that.
  const long = new Talk().owner(0).says(1, "三份都核对完了，差异三处，明细写在表里，附注的口径也统一了。");
  long.says(3, both).says(8, "单元测试全过。").says(9, "浏览器测试也全过。");
  expect(await look([long])()).toMatchObject([{ key: key(long, "e4"), at: noon + 8 * minute }]);
});

test("a mark inside a promise does not hide it", async () => {
  for (const first of [
    "All three rows are fixed and the table is updated. The full suite is **still** running.",
    "三处差异已经定位，都改好了，全量测试在**后台**运行。",
    "三处差异已经定位，都改好了，明细写在表里。\n\n全量测试还**在**跑。",
    "三处差异已经定位，都改好了，全量测试[正在](http://localhost:3000)运行。",
  ]) {
    const talk = new Talk().owner(0).says(1, first).says(4, "有两项没过。");
    expect(await look([talk])()).toMatchObject([{ key: key(talk, "e3"), at: noon + 4 * minute }]);
  }
});

test("a task in the background that failed takes no question back", async () => {
  for (const first of [coming + "要先发布吗？", "三份都核对完了。要先发布吗？"]) {
    const talk = new Talk().owner(0).says(1, first).entry(4, over("failed")).says(4.1, "有两项没过。");
    expect(await look([talk])()).toMatchObject([
      { key: key(talk, "e4"), state: "question", line: "有两项没过。", ask: "要先发布吗？" },
    ]);
    // What is longer than that report is a reply of its own, as in Brief.
    talk.says(5, "两项都修好了。");
    expect(await look([talk])()).toMatchObject([{ key: key(talk, "e5"), state: "finished" }]);
  }
});
