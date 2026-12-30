// What the owner sees on a locked phone, told as small stories. Everything between
// OMP and the lock screen is the real program, see alert-lab.ts. An alert is written
// as "title / line / line", with "rings" or "silent" in front.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ask, hour, Lab, minute, reading, result, second, soon, steps, table } from "./alert-lab.ts";
import type { Omp, Phone } from "./alert-lab.ts";
import type { Ticket } from "../src/shared.ts";
import type { Room } from "../web/ui.ts";
import { askingTicket, inboxCount } from "../web/inbox.ts";

let lab: Lab, phone: Phone, abroad: Phone;
// Two phones that may name the task, one in Chinese and one in English.
beforeEach(async () => {
  lab = new Lab();
  await lab.open();
  phone = await lab.phone(true);
  abroad = await lab.phone(true, "en-US");
});
afterEach(() => lab.close());

const missing = "两份样本缺日期，先记在清单里。";
const news = () => [phone, abroad].map((p) => p.news().join("\n"));
const ran = (at: number, line: string, step = "第 2/5 步：整理异常清单") =>
  `silent: 已运行 ${at} 分钟 · 样本核对 / ${step} / ${line}`;

test("progress names the step and the last sentence, and what is new waits for ten minutes", async () => {
  const omp = await lab.working();
  await lab.pass(3 * minute - 5 * second);
  expect(news()).toEqual(["", ""]);
  await lab.pass(8 * second);
  expect(news()).toEqual([
    "silent: 已运行 3 分钟 · 样本核对 / 第 2/5 步：整理异常清单 / " + reading,
    "silent: 3 min in · 样本核对 / Step 2/5: 整理异常清单 / " + reading,
  ]);
  await lab.pass(2 * minute);
  await omp.works(missing);
  await lab.pass(7 * minute + 45 * second);
  expect(news()).toEqual(["", ""]);
  await lab.pass(15 * second);
  expect(phone.news()).toEqual([ran(13, missing)]);
  expect(phone.screen).toEqual([ran(13, missing).replace("silent: ", "")]);
  expect(await phone.tap()).toBe("/#task=" + omp.room);
});

test("with nothing new the pauses grow, and the alert says for how long nothing came", async () => {
  const omp = await lab.omp();
  await omp.owner();
  await omp.lists(steps, 2);
  await lab.pass(20 * second);
  await omp.works(reading);
  await lab.pass(3 * minute);
  news();
  await lab.pass(337 * minute);
  const still = (at: number, min: number, step?: string) => ran(at, `已 ${min} 分钟没有新进展`, step);
  expect(phone.news()).toEqual([still(33, 32), still(93, 92), still(213, 212), still(333, 332)]);
  expect(abroad.news().at(-1)).toEndWith(" / Step 2/5: 整理异常清单 / Nothing new for 332 min");
  // Something new starts the pauses over.
  await omp.lists(steps, 3);
  await lab.pass(35 * minute);
  const step = "第 3/5 步：核对日期";
  expect(phone.news()).toEqual([ran(343, reading, step), still(373, 32, step)]);
});

test("a task without a list and without a word", async () => {
  const omp = await lab.omp();
  await omp.owner();
  await lab.pass(3 * minute + soon);
  expect(news()).toEqual([
    "silent: 已运行 3 分钟 · 样本核对 / 还在运行。",
    "silent: 3 min in · 样本核对 / Still running.",
  ]);
  await omp.fails("", "aborted");
  expect(news()).toEqual([
    "rings: 已停止 · 样本核对 / 这一轮已停止。",
    "rings: Stopped · 样本核对 / This turn was stopped.",
  ]);
});

test.each([
  ["no phone could get is followed by the next one after ten minutes", "no answer", [], [13]],
  ["one phone got is not repeated that early", 201, [3], []],
] as const)("progress that %s", async (_, answer, first, then) => {
  await lab.working();
  phone.answers = [answer];
  abroad.answers = [503];
  const come = (at: number) => expect.stringContaining(ran(at, ""));
  await lab.pass(4 * minute);
  expect(phone.news()).toEqual(first.map(come));
  await lab.pass(10 * minute);
  expect(phone.news()).toEqual(then.map(come));
});

test.each([
  ["gets the last progress: minute 1 to 25", 1, 25, 0, 3],
  ["gets the last progress: minute 31 to 88", 31, 88, 0, 33],
  ["gets nothing when the progress is out of date", 1, 4, 31, 0],
])("a phone that was off %s", async (_, off, on, asleep, at) => {
  await lab.working();
  await lab.pass(off * minute);
  phone.news();
  phone.off();
  await lab.pass((on - off) * minute);
  lab.sleep(asleep * minute);
  await phone.on();
  expect(phone.news()).toEqual(at ? [expect.stringContaining(ran(at, ""))] : []);
});

test.each(
  table(`
  a result || ${result}⏎⏎细节在汇总表里。 || ${result}
  a short first sentence || 都检查完了。⏎⏎三份样本都能用，没有新的异常。 || 都检查完了。三份样本都能用，没有新的异常。
  a heading in between || 处理好了。⏎⏎## 改动⏎- 改了三个文件 || 处理好了。改了三个文件
  a colon and a list || 改了三处：⏎⏎1. 表头改成中文；⏎2. 日期统一。⏎3. 剔除重复的两行 || 改了三处：表头改成中文；日期统一；剔除重复的两行
  a list of two levels || 做了两件事：⏎- 整理异常清单⏎  - 按日期排好⏎- 写好说明 || 做了两件事：整理异常清单；写好说明
  only code || \`\`\`ts⏎const total = 24;⏎\`\`\` || 打开 Pocket 查看结果。 || Open Pocket to see the result.
  only a table || | 样本 | 结果 |⏎| --- | --- |⏎| 甲 | 通过 | || 打开 Pocket 查看结果。 || Open Pocket to see the result.
  only an emoji || \u{1F389}\u{1F44D} || 打开 Pocket 查看结果。 || Open Pocket to see the result.
  only English || All three samples are checked and the report is ready. || All three samples are checked and the report is ready.
  `),
)("a finished task with %s", async (_, reply, line, english = line) => {
  await (await lab.omp()).answers(reply);
  expect(news()).toEqual(["rings: 已完成 · 样本核对 / " + line, "rings: Done · 样本核对 / " + english]);
  expect(await phone.tap()).toBe("/#task=" + lab.ticket);
});

test("a long list is cut between two items", async () => {
  const items = [1, 2, 3, 4, 5, 6].map((n) => `样本${n}的日期和编号都核对过了没有发现遗漏`);
  await (await lab.omp()).answers("这次核对了六份：\n- " + items.join("\n- "));
  const whole = "rings: 已完成 · 样本核对 / 这次核对了六份：" + items.slice(0, 3).join("；");
  expect(phone.news().map((n) => n.replace(/；?…$/, ""))).toEqual([whole]);
});

test.each([
  [1, "后台还有 1 项在跑", "1 background task still running"],
  [2, "后台还有 2 项在跑", "2 background tasks still running"],
])("a finished task tells of %i commands that still run", async (count, zh, en) => {
  const omp = await lab.omp();
  await omp.owner();
  for (let n = 0; n < count; n++) await omp.leaves("job-" + n);
  await omp.ends(result);
  expect(news()).toEqual([
    `rings: 已完成 · 样本核对 / ${result} / ${zh}`,
    `rings: Done · 样本核对 / ${result} / ${en}`,
  ]);
});

test("a new alert takes the place of the older one of the same session only", async () => {
  const [one, two] = [await lab.omp(), await lab.omp("月度汇总")];
  await one.answers(result);
  await two.answers("汇总表写好了，三个月的数都对得上。");
  await one.answers("两份缺日期的样本已经剔除，汇总表也改了。", true);
  expect(phone.screen).toEqual([
    expect.stringContaining("已完成 · 月度汇总 / 汇总表写好了，三个月的数都对得上。"),
    expect.stringContaining("已完成 · 样本核对 / 两份缺日期的样本已经剔除，汇总表也改了。"),
  ]);
});

test("a late alert has its time and the number of the others", async () => {
  for (const p of [phone, abroad]) p.off();
  for (const name of ["日报", "周报", "月报"]) {
    await (await lab.omp(name)).answers(result);
    await lab.pass(minute);
  }
  await lab.pass(15 * minute);
  for (const p of [phone, abroad]) await p.on();
  expect(news()).toEqual([
    `rings: 已完成 · 月报 / ${result} / 09:02 · 另有 2 条没看`,
    `rings: Done · 月报 / ${result} / 09:02 · 2 more to see`,
  ]);
});

const added = `已完成 · 样本核对 / ${result} / 补充：备份也做好了。`;
test.each<[string, string, Partial<Record<"first" | "then" | "last", () => unknown>>]>([
  ["is quiet when the owner has read the result in Pocket", "silent", { then: () => phone.reads() }],
  ["is quiet while the phone still shows the result", "silent", {}],
  ["rings when the owner has only wiped the result away", "rings", { then: () => {} }],
  ["rings when Pocket was open for just a second", "rings", { then: () => phone.reads(second) }],
  ["rings when the phone was off", "rings", { first: () => phone.off(), last: () => phone.on() }],
  ["rings when the push service was busy", "rings", { first: () => (phone.answers = [503]) }],
  // The page went to sleep with the phone and told nobody.
  ["rings when a page of Pocket was open", "rings", { first: () => phone.look() }],
])("a short addition %s", async (_, sound, { first, then, last }) => {
  await first?.();
  const omp = await lab.finished();
  await lab.pass(2 * second);
  expect(phone.news().length).toBe(first ? 0 : 1);
  await then?.();
  if (then) phone.swipe();
  await omp.adds("备份也做好了。");
  await lab.pass(2 * minute);
  await last?.();
  expect(phone.news()).toEqual([sound + ": " + added]);
  expect(phone.screen).toEqual([added]);
});

const longer = "备份也做好了，放在原来的文件夹里，旧的三份已经归档，清单也一起更新过了。";
test.each(
  table(`
  comes after a quarter of an hour || 16 || completed || 备份也做好了。 || 已完成 · 样本核对 / 备份也做好了。
  is longer than the result || 1 || completed || ${longer} || 已完成 · 样本核对 / ${longer}
  asks something || 1 || completed || 备份也做好了。⏎⏎旧的要删掉吗？ || 等你回复 · 样本核对 / 旧的要删掉吗？ / 备份也做好了。
  tells of a failed command || 1 || failed || 检查没有跑完，有两份打不开。 || 已完成 · 样本核对 / 检查没有跑完，有两份打不开。
  `),
)("a later reply that %s is news of its own and rings", async (_, wait, status, words, alert) => {
  const omp = await lab.finished();
  await lab.pass(Number(wait) * minute);
  await phone.reads();
  phone.news();
  await omp.adds(words, status);
  expect(phone.news()).toEqual(["rings: " + alert]);
});

// OMP may have written 补充 itself. The phone does not say it twice.
test("an addition leaves the open question on top", async () => {
  const omp = await lab.finished(result + "\n\n" + ask);
  phone.news();
  await omp.adds("补充：备份也做好了。");
  expect(phone.news()).toEqual([`silent: 等你回复 · 样本核对 / ${ask} / ${result} / 补充：备份也做好了。`]);
  expect(await phone.tap()).toBe("/#task=" + omp.room);
  // Of several additions only the latest is told.
  await omp.adds("检查也通过了。");
  expect(phone.screen).toEqual([`等你回复 · 样本核对 / ${ask} / ${result} / 补充：检查也通过了。`]);
});

test("a short last word after a wait does not hide the result", async () => {
  const omp = await lab.omp();
  await omp.owner();
  await omp.starts("job-1");
  await omp.ends(result, "waits");
  await lab.pass(minute);
  expect(news()).toEqual(["", ""]);
  await omp.adds("补充一下，检查也通过了。");
  expect(news()).toEqual([
    `rings: 已完成 · 样本核对 / ${result} / 补充：检查也通过了。`,
    `rings: Done · 样本核对 / ${result} / Also: 检查也通过了。`,
  ]);
});

test.each([
  ["a second", second, ["rings: 已完成 · 样本核对 / " + result]],
  ["four seconds", 4 * second, []],
])("an alert on its way after Pocket was open for %s", async (_, ms, expected) => {
  phone.answers = [503];
  await (await lab.omp()).answers(result);
  await lab.pass(10 * second);
  await phone.reads(ms);
  await lab.pass(2 * minute);
  expect(phone.news()).toEqual(expected);
});

const sixty =
  "两份缺日期的样本里，有一份能从文件名推出日期，另一份只能去问供货的人，先补上能推出来的那一份，还是两份先从汇总表里剔除？";
test("a reply that ends with a question of at most 60 characters waits for the owner", async () => {
  expect([...sixty].length).toBe(60);
  const omp = await lab.omp();
  await omp.answers(result + "\n\n" + sixty);
  expect(news()).toEqual([
    `rings: 等你回复 · 样本核对 / ${sixty} / ${result}`,
    `rings: Reply needed · 样本核对 / ${sixty} / ${result}`,
  ]);
  // The answer is given in the session, a result has a page of its own.
  expect(await phone.tap()).toBe("/#task=" + omp.room);
  await omp.answers(result + "\n\n" + sixty.replace("两份先", "两份都先"));
  expect(phone.news()).toEqual(["rings: 已完成 · 样本核对 / " + result]);
  expect(await phone.tap()).toBe("/#task=" + lab.ticket);
});

test.each([
  ["in one line", "样本核对完了。" + ask, " / 样本核对完了。"],
  ["in two lines", "样本核对完了。\n\n" + ask, " / 样本核对完了。"],
  ["alone", ask, ""],
])("a question and its result are told once: %s", async (_, reply, rest) => {
  await (await lab.omp()).answers(reply);
  expect(phone.news()).toEqual(["rings: 等你回复 · 样本核对 / " + ask + rest]);
});

test("a long result is cut to 60 characters under the question", async () => {
  const long = "三份样本里有一份完全对得上，另外两份缺日期，".repeat(4) + "备注也写好了。";
  await (await lab.omp()).answers(long + "\n\n" + ask);
  const [title, first, second, ...more] = phone.news().join("\n").split(" / ");
  expect([title, first, more]).toEqual(["rings: 等你回复 · 样本核对", ask, []]);
  expect([...second].length).toBeLessThanOrEqual(60);
  expect(long).toStartWith(second.replace(/…$/, ""));
});

test.each<[string, (omp: Omp) => Promise<void>, string[]]>([
  ["is not sent any more when the owner has answered on the Mac", (omp) => omp.owner("剔除"), []],
  ["is not sent any more when the owner has answered in Pocket", (omp) => omp.owner("剔除", true), []],
  ["is still sent when OMP goes on by itself", (omp) => omp.reports("job-1"), ["rings: 等你回复"]],
])("a question on its way %s", async (_, next, titles) => {
  phone.answers = [503];
  const omp = await lab.finished(result + "\n\n" + ask);
  await lab.pass(20 * second);
  await next(omp);
  await lab.pass(2 * minute);
  expect(phone.news().map((alert) => alert.split(" · ")[0])).toEqual(titles);
});

// OMP does it by itself after five quiet minutes with a long conversation.
test("shortening the conversation between two tasks is no task, for a new link either", async () => {
  const omp = await lab.omp(undefined, undefined, [
    ["user", "核对三月的样本"],
    ["assistant", result],
  ]);
  await lab.pass(4 * minute);
  await omp.compacts();
  expect(news()).toEqual(["", ""]);
  // The next task is one, and its own shortening belongs to it.
  await omp.owner();
  await lab.pass(minute);
  await omp.compacts();
  expect(news()).toEqual(["", ""]);
  await omp.ends(result);
  expect(phone.news()).toEqual(["rings: 已完成 · 样本核对 / " + result]);
});

test("a question that is still on its way outlives the shortening of the conversation", async () => {
  const omp = await lab.omp();
  await omp.owner();
  await omp.works("", "核对日期");
  phone.answers = Array(60).fill("no answer");
  await omp.ends(result + "\n\n" + ask);
  await lab.pass(5 * minute);
  let during: object = {};
  const shortened = omp.compacts(70 * second);
  await lab.settle();
  during = { asks: omp.session.asks, doing: omp.session.snapshot().now?.doing };
  await shortened;
  phone.answers = [];
  await lab.pass(10 * minute);
  expect(during).toEqual({ asks: true, doing: undefined });
  expect(phone.news()).toEqual([`rings: 等你回复 · 样本核对 / ${ask} / ${result}`]);
});

test("a task that was going on when Pocket linked to it ends when OMP says so", async () => {
  const omp = await lab.omp(undefined, undefined, [["user", "核对三月的样本"]], true);
  await lab.pass(minute);
  await omp.ends(result, "hook");
  await lab.pass(30 * second);
  expect(phone.news()).toEqual([]);
  expect(omp.session.closable).toBeFalse();
  await omp.hookDone();
  await lab.pass(soon);
  expect(phone.news()).toEqual(["rings: 已完成 · 样本核对 / " + result]);
});

test("a question rings although a progress alert was due in the same moment", async () => {
  const omp = await lab.omp();
  await omp.owner();
  await omp.works("先跑一遍完整的检查。");
  await lab.pass(16 * minute);
  phone.news();
  await omp.works("检查跑完了，有两份样本缺日期。");
  await omp.asks("缺日期的两份怎么处理？", ["剔除", "保留"], 0);
  expect(phone.news().at(-1)).toBe("rings: 等你回复 · 样本核对 / 缺日期的两份怎么处理？ / OMP 推荐：剔除");
});

// "The check runs in the background, I will report" is no result. What it said besides that stays.
test.each<[string, string, string, string]>([
  [
    "it is over",
    "检查已经在后台跑，跑完我再汇报。",
    "有三项没通过，都是日期格式。",
    "有三项没通过，都是日期格式。",
  ],
  [
    "part of it is over",
    "格式都改好了，检查在后台跑，跑完我再汇报。",
    "检查全部通过。",
    "格式都改好了。 / 补充：检查全部通过。",
  ],
  [
    "it is in English",
    "The build is running in the background. I'll report when it is done.",
    "It passed.",
    "It passed.",
  ],
  [
    "it is the result",
    "后台服务已经换成新版本，三处配置都改了。",
    "检查全部通过。",
    "后台服务已经换成新版本，三处配置都改了。 / 补充：检查全部通过。",
  ],
])("what OMP only announced is left out once %s", async (_, first, then, alert) => {
  const waiting = await lab.omp();
  await waiting.owner();
  await waiting.starts("job-1");
  await waiting.ends(first, "waits");
  await lab.pass(2 * minute);
  await waiting.adds(then);
  expect(phone.news()).toEqual(["rings: 已完成 · 样本核对 / " + alert]);
  // The same after a command that OMP left alone. A real result rings then, an addition does not.
  const gone = await lab.finished(first);
  expect(phone.news()).toEqual([
    "rings: 已完成 · 样本核对 / " + first + " / 后台还有 1 项在跑 / 另有 1 条没看",
  ]);
  await lab.pass(minute);
  await gone.adds(then);
  const rings = alert.includes("补充") ? "silent" : "rings";
  expect(phone.news()).toEqual([`${rings}: 已完成 · 样本核对 / ${alert} / 另有 1 条没看`]);
});

test("after a restart the question of a reply is still sent, but not one that a tool has asked", async () => {
  const status = await lab.phone(false);
  for (const p of [phone, status]) p.answers = [503, 503];
  await (await lab.omp()).answers(result + "\n\n" + ask);
  await (await lab.working()).asks("导出成哪种格式？", ["文档", "表格"]);
  await lab.restart();
  await lab.pass(5 * minute);
  expect(status.news()).toEqual([expect.stringMatching(/^rings: OMP Pocket \/ 任务已完成，等你回复/)]);
  expect(phone.news()).toEqual([expect.stringMatching(/^rings: .*等你回复/)]);
  // Only the state was kept, never the words.
  expect(phone.letters.join()).not.toMatch(/样本|缺日期|格式/);
});

const waits: Record<string, (omp: Omp) => Promise<void>> = {
  question: (omp) => omp.asks("缺日期的两份样本，选哪一种？", ["直接剔除", "保留并标注缺日期"], 1),
  "question with a code": (omp) => omp.asks("校验码 4821 还能用吗？", ["能", "不能"]),
  command: (omp) => omp.approval("bash", "清掉旧的构建文件", "rm -r build"),
  "first of two commands": (omp) =>
    omp.approval("bash", "清掉旧的构建文件", "rm -r build", ["列出现有文件", "ls"]),
  "command of a helper": (omp) =>
    omp.waits({
      approval: true,
      title: "Allow tool: bash\nCommand: make tools",
      options: ["Approve", "Deny"],
    }),
  "text in an editor": (omp) => omp.waits({ kind: "editor", title: "改一下标题", prefill: "季度复核" }),
};
test.each(
  table(`
  question || 等你回复 · 样本核对 / 缺日期的两份样本，选哪一种？ / OMP 推荐：保留并标注缺日期 || Reply needed · 样本核对 / 缺日期的两份样本，选哪一种？ / OMP suggests: 保留并标注缺日期
  question with a code || 等你回复 · 样本核对 / 打开 Pocket 看题目。 || Reply needed · 样本核对 / Open Pocket to read it.
  command || 等你批准 · 样本核对 / 想运行 bash。OMP 说明：清掉旧的构建文件 / 请到 Mac 上核对命令后再批准。 || Approval needed · 样本核对 / Wants to run bash. OMP says: 清掉旧的构建文件 / Check the command on your Mac before approving.
  first of two commands || 等你批准 · 样本核对 / 想运行 bash。OMP 说明：清掉旧的构建文件 / 请到 Mac 上核对命令后再批准。 || Approval needed · 样本核对 / Wants to run bash. OMP says: 清掉旧的构建文件 / Check the command on your Mac before approving.
  command of a helper || 等你批准 · 样本核对 / 想运行 bash。 / 请到 Mac 上核对命令后再批准。 || Approval needed · 样本核对 / Wants to run bash. / Check the command on your Mac before approving.
  text in an editor || 等你处理 · 样本核对 / 请到 Mac 上处理。 || Needs you · 样本核对 / Continue on your Mac.
  `),
)("OMP waits for the owner with a %s", async (name, zh, en) => {
  const omp = await lab.working();
  await waits[name](omp);
  expect(news()).toEqual(["rings: " + zh, "rings: " + en]);
  expect(await phone.tap()).toBe("/#task=" + omp.room);
  // Nothing moves on until the answer.
  await lab.pass(45 * minute);
  expect(news()).toEqual(["", ""]);
});

test.each(
  table(`
  401 Your login has expired. || 失败 · 样本核对 / 模型登录失效，请到 Mac 上重新登录 || Failed · 样本核对 / Model sign-in expired. Sign in again on your Mac
  429 You have hit your usage limit. retry-after-ms=10800000 || 失败 · 样本核对 / 模型额度用完了，约 12:00 恢复 || Failed · 样本核对 / Model quota used up. Back around 12:00
  429 You have hit your usage limit. || 失败 · 样本核对 / 模型额度用完了，可以换一个已登录的模型 || Failed · 样本核对 / Model quota used up. You can switch to another signed-in model
  529 Overloaded || 失败 · 样本核对 / 模型服务繁忙，多次重试没成功，可以稍后再发一次 || Failed · 样本核对 / The model service stayed busy after several retries. Try again later
  fetch failed: ECONNRESET || 失败 · 样本核对 / Mac 连不上模型，请检查 Mac 的网络 || Failed · 样本核对 / Your Mac cannot reach the model. Check its network
  400 The maximum context length is 65536 tokens. || 失败 · 样本核对 / 对话太长，模型收不下，请压缩上下文或开新会话 || Failed · 样本核对 / The conversation is too long for the model. Compact it or start a new session
  400 something odd || 失败 · 样本核对 / OMP 没能完成这一轮，请打开 Pocket 查看 || Failed · 样本核对 / OMP could not finish this turn. Open Pocket for details
  stopped by the owner || 已停止 · 样本核对 || Stopped · 样本核对
  `),
)("a task that did not get to its end: %s", async (error, zh, en) => {
  await (await lab.working()).fails(error, error.startsWith("stopped") ? "aborted" : "error");
  expect(news()).toEqual([
    `rings: ${zh} / 停在第 2/5 步：整理异常清单`,
    `rings: ${en} / Stopped at step 2/5: 整理异常清单`,
  ]);
});

test("a quota that comes back tomorrow has a date", async () => {
  await (await lab.working()).fails("429 You have hit your usage limit. retry-after-ms=57600000");
  const alert = /^rings: 失败 · 样本核对 \/ 模型额度用完了，约 .*5.* 01:00 恢复 \/ 停在/;
  expect(phone.news()).toEqual([expect.stringMatching(alert)]);
});

test("a retry that works out is no failure", async () => {
  const omp = await lab.omp();
  await omp.owner();
  await omp.retries("529 Overloaded");
  await lab.pass(soon);
  await omp.ends(result);
  expect(phone.news()).toEqual(["rings: 已完成 · 样本核对 / " + result]);
});

test("a phone that did not ask for words gets the short texts and nothing else", async () => {
  const never = await lab.phone(),
    status = await lab.phone(false, "en-US"),
    omp = await lab.working();
  await lab.pass(3 * minute + soon);
  await omp.ends(result);
  await omp.answers(ask);
  for (const how of ["error", "aborted"]) {
    await omp.owner();
    await omp.fails("529 Overloaded", how);
  }
  await omp.owner();
  await omp.asks("导出成哪种格式？", ["文档", "表格"]);
  const [zh, en] = [never.news(), status.news()];
  expect(zh.map((text, i) => [text, en[i]])).toEqual(
    table(`
    silent: OMP Pocket / 任务仍在进行 · 已运行 3 分钟 || silent: OMP Pocket / Task in progress · 3 min elapsed
    rings: OMP Pocket / 任务已完成 || rings: OMP Pocket / Task completed
    rings: OMP Pocket / 任务已完成，等你回复 || rings: OMP Pocket / Task completed, reply needed
    rings: OMP Pocket / 任务遇到问题 || rings: OMP Pocket / Task failed
    rings: OMP Pocket / 任务已停止 || rings: OMP Pocket / Task stopped
    rings: OMP Pocket / 任务正在等待处理 || rings: OMP Pocket / Task needs your attention
    `),
  );
  for (const word of ["样本核对", "整理异常清单", reading, result, ask, "导出成哪种格式"]) {
    expect(phone.letters.join()).toContain(word);
    expect([...never.letters, ...status.letters].join()).not.toContain(word);
  }
});

test("words that the owner does not want any more do not come with the second attempt", async () => {
  phone.answers = [503];
  await lab.finished();
  await phone.call({ op: "pushDetail", detail: false });
  await lab.pass(2 * minute);
  expect(phone.news()).toEqual(["rings: OMP Pocket / 任务已完成"]);
  expect(phone.letters.join()).not.toMatch(/样本|汇总表/);
});

test.each<[string, string, string?]>([
  ["Mac 01a2b6", ""],
  ["WSL2 0c4d5e", ""],
  ["Linux 9f8e7d", ""],
  ["Pocket 4f2a", ""],
  ["Mac 01a2b6 · demo", " · demo"],
  ["Mac 账本", " · Mac 账本"],
  // Without a name of its own a session is called after the first words from Pocket.
  ["Mac 3c4d5e", " · 核对三月的样本", "核对三月的样本"],
])("a session called %s has the title 已完成%s", async (name, shown, first = "") => {
  const omp = await lab.omp(name);
  await omp.owner(first, !!first);
  await omp.ends(result);
  expect(news()).toEqual([`rings: 已完成${shown} / ${result}`, `rings: Done${shown} / ${result}`]);
});

// The first is what the app shows for a session without a title: its folder with a code, a date or
// a process number. The second is the title in OMP.
test.each([
  ["acme-deal · 3810ce", "", ""],
  ["acme-deal · 12-29 14:05", "", ""],
  ["Mac · acme-deal 54321", "", ""],
  ["Mac · 样本核对 54321", "样本核对", " · 样本核对"],
  ["样本核对 · 0b1c2d3e", "样本核对", " · 样本核对"],
  ["Mac 01a2b6", "Mac 01a2b6", ""],
])("the folder of the session %s, called %p in OMP, stays on the Mac", async (name, called, shown) => {
  const omp = await lab.omp(name, called);
  await omp.answers(result);
  expect(news()).toEqual([`rings: 已完成${shown} / ${result}`, `rings: Done${shown} / ${result}`]);
  // OMP gives it a title later on, or another one.
  omp.called = "三月样本";
  await omp.answers("又核对了一遍，没有变化。");
  expect(phone.news()).toEqual(["rings: 已完成 · 三月样本 / 又核对了一遍，没有变化。"]);
});

test("the first words from Pocket name a session in a folder as well, until it has a title", async () => {
  const omp = await lab.omp("acme-deal · 3810ce", "");
  await omp.answers(result);
  expect(phone.news()).toEqual([`rings: 已完成 / ${result}`]);
  await omp.owner("核对三月的样本", true);
  await omp.ends(result);
  expect(phone.news()).toEqual([`rings: 已完成 · 核对三月的样本 / ${result}`]);
  // A name that the owner gives in Pocket comes first.
  omp.called = "Sample check";
  await lab.app.desk!.organizer.edit({ kind: "title", ref: "m:" + omp.key, title: "三月" }, () => true);
  await omp.answers(result);
  expect(phone.news()).toEqual([`rings: 已完成 · 三月 / ${result}`]);
});

test.each([
  ["something new", missing, missing],
  ["nothing new", "", "已 304 分钟没有新进展"],
])("a Mac that slept for five hours sends one alert when it wakes: %s", async (_, words, line) => {
  const omp = await lab.working();
  await lab.pass(3 * minute + soon);
  phone.news();
  await omp.works(words);
  await lab.pass(minute);
  lab.sleep(5 * hour);
  await lab.pass(9 * minute);
  expect(phone.news()).toEqual([ran(304, line)]);
});

// The workbench as a page gets it: a session, its results, and which of them waits for an answer.
// The page works that out once more for the inbox, and has to come to the same.
const board = async () => {
  const { items } = await phone.call({ op: "board" }),
    { rooms, library } = await phone.look(),
    done: Ticket[] = library.completed,
    asking = rooms.flatMap((r: Room) => (r.asks ? [askingTicket(r, done)?.id ?? r.id] : []));
  await phone.lock();
  const ids: string[] = items.filter((i: any) => i.asks).map((i: any) => i.id);
  expect(ids.sort()).toEqual(asking.sort());
  return items.map((i: any) => [i.state, i.title, i.why ?? i.note ?? "", i.asks ? "asks" : ""].join(" | "));
};
test("one open question is one thing to do on the workbench, whatever became of its result", async () => {
  const omp = await lab.finished(result + "\n\n" + ask),
    asked = "finished | 样本核对 | " + ask + result + " | asks";
  expect(await board()).toEqual(["ready | 样本核对 |  | ", asked]);
  // OMP goes on by itself and fails. The question still stands, with its words.
  await omp.reports("job-1", "failed");
  await omp.fails("529 overloaded_error");
  expect(await board()).toEqual(["ready | 样本核对 |  | ", "failed | 样本核对 | busy | ", asked]);
  for (const { id } of lab.tickets)
    await lab.app.desk!.organizer.edit({ kind: "forgetTask", id }, () => true);
  expect(await board()).toEqual(["ready | 样本核对 |  | asks"]);
  // No later result takes its place.
  await omp.reports("job-2");
  await omp.ends("备份也做好了。");
  expect(await board()).toEqual(["ready | 样本核对 |  | asks", "finished | 样本核对 | 备份也做好了。 | "]);
  await omp.owner("剔除");
  expect((await board()).join()).not.toContain("asks");
});

test("an open question keeps its words, whatever OMP says and does after it", async () => {
  const omp = await lab.finished(result + "\n\n" + ask),
    asked = "finished | 样本核对 | " + ask + " | asks";
  // By itself OMP says something, waits for a command and then fails.
  await omp.reports("job-1", "failed");
  await omp.starts("job-2");
  await omp.ends("有两份打不开，我在后台再跑一次检查。", "waits");
  await omp.reports("job-2");
  await omp.fails("529 overloaded_error");
  expect(await board()).toEqual(["ready | 样本核对 |  | ", "failed | 样本核对 | busy | ", asked]);
  phone.news();
  // A run without a word has nothing to show. What asked stays where it is.
  await omp.reports("job-3");
  await omp.ends("");
  expect(phone.news()).toEqual(["rings: 等你回复 · 样本核对 / " + ask]);
  const before = ["finished | 样本核对 |  | ", "failed | 样本核对 |  | "];
  expect(await board()).toEqual(["ready | 样本核对 |  | ", ...before, asked]);
  // So does the next result, which has words of its own.
  await omp.reports("job-4");
  await omp.ends(result);
  expect(await board()).toEqual([
    "ready | 样本核对 |  | ",
    "finished | 样本核对 | " + result + " | ",
    ...before,
    asked,
  ]);
});

test("a few words that OMP adds do not take the question away from its result", async () => {
  const omp = await lab.finished(result + "\n\n" + ask);
  await omp.adds("备份也做好了。");
  expect(await board()).toEqual([
    "ready | 样本核对 |  | ",
    "finished | 样本核对 | 备份也做好了。 | ",
    "finished | 样本核对 | " + ask + result + " | asks",
  ]);
  // Answered, both are one result again, told in the newest row.
  await omp.owner("剔除");
  expect((await board()).slice(1)).toEqual([
    "finished | 样本核对 | " + result + "备份也做好了。 | ",
    "finished | 样本核对 |  | ",
  ]);
});

test("a result points to its own answer in the open conversation", async () => {
  const omp = await lab.finished(result);
  await omp.adds("备份也做好了。");
  const { rooms, library } = await phone.look(),
    { rows } = rooms.find((r: Room) => r.info?.macKey === omp.key),
    said = (t: Ticket) => rows.find((r: { id: string }) => r.id === t.row)?.text;
  expect(library.completed.map(said)).toEqual(["备份也做好了。", result]);
  // Nothing of it is kept with the task.
  expect(JSON.stringify(lab.tickets)).toContain(library.completed[0].id);
  expect(JSON.stringify(lab.app.desk!.organizer["store"]["data"])).not.toContain(library.completed[0].row);
});

test("a result still points to its answer after Pocket was linked again", async () => {
  const omp = await lab.finished(result),
    began = lab.now;
  const again = await lab.again(omp, [
    ["user", "请接着做", began - second],
    ["assistant", result, began],
    ["user", "再看一眼", began + second],
    ["assistant", "看过了，没有别的问题。", began + second],
  ]);
  const { rooms, library } = await phone.look(),
    { rows } = rooms.find((r: Room) => r.info?.macKey === again.key);
  expect(rows.find((r: { id: string }) => r.id === library.completed[0].row)?.text).toBe(result);
});

test("a question stays with its result when Pocket links again while OMP goes on", async () => {
  const omp = await lab.omp(),
    began = lab.now,
    answer = result + "\n\n" + ask;
  await omp.owner();
  await lab.pass(second);
  const said = lab.now;
  await omp.ends(answer);
  await omp.reports("job-1");
  // The new link does not know when this run began. It takes the last words of the owner.
  const words: Parameters<typeof lab.again>[1] = [
    ["user", "请接着做", began],
    ["assistant", answer, said],
  ];
  const again = await lab.again(omp, words, true);
  await again.ends("备份也做好了。");
  expect(await board()).toEqual([
    "ready | 样本核对 |  | ",
    "finished | 样本核对 | " + result + "备份也做好了。 | ",
    "finished | 样本核对 | " + ask + result + " | asks",
  ]);
});

test("the owner can leave questions at that, all at once, and take it back", async () => {
  const said = result + "\n\n" + ask,
    omp = await lab.finished(said),
    other = await lab.omp("月度汇总");
  await other.owner();
  await other.ends(result);
  const waiting = await lab.link("发布说明"); // Never gets a result of its own.
  await waiting.owner();
  await waiting.ends(said);
  const { client, rooms, library } = await phone.look(),
    open = rooms.filter((r: Room) => r.asks),
    change = {
      kind: "caughtUp",
      tasks: library.completed.filter((t: Ticket) => t.unread).map((t: Ticket) => t.id),
      asked: open.map((r: Room) => ({ room: r.id, at: r.askedAt! })),
    },
    organize = (value: boolean) =>
      phone.call({ op: "organize", epoch: client.epoch, change: { ...change, value } }),
    counts = async () => {
      const now = await phone.look();
      return inboxCount(now.rooms, now.library.completed);
    };
  expect(open).toHaveLength(2);
  expect(await counts()).toBe(3);
  await organize(true);
  expect(await counts()).toBe(0);
  expect((await board()).join()).not.toContain("asks");
  await organize(false);
  expect(await counts()).toBe(3);
  expect((await board()).filter((row: string) => row.endsWith("asks"))).toHaveLength(2);
  await organize(true);
  // What OMP adds by itself does not bring the old question back, also after Pocket has started again.
  await lab.pass(soon);
  phone.news();
  await omp.reports("job-1");
  await omp.ends("备份也做好了。");
  expect((await board()).join()).not.toContain("asks");
  await lab.pass(soon);
  expect(phone.news().join()).not.toContain(ask);
  const asked = lab.now;
  await lab.again(omp, [
    ["user", "核对三月的样本", asked - minute],
    ["assistant", said, library.completed.find((t: Ticket) => t.ref === "m:" + omp.key).at],
  ]);
  await lab.pass(second);
  expect((await board()).join()).not.toContain("asks");
});

test("a question that is cleared before its result is in the list does not come back with it", async () => {
  const omp = await lab.working();
  await omp.says(result + "\n\n" + ask);
  const { client, rooms, library } = await phone.look(),
    r = rooms.find((r: Room) => r.asks);
  expect(library.completed).toHaveLength(0);
  const leave = (value: boolean) =>
      phone.call({
        op: "organize",
        epoch: client.epoch,
        change: { kind: "caughtUp", tasks: [], asked: [{ room: r.id, at: r.askedAt }], value },
      }),
    open = async () => {
      const { rooms, library } = await phone.look();
      return [library.completed.length, inboxCount(rooms, library.completed)];
    };
  await leave(true);
  await lab.pass(soon);
  expect(await open()).toEqual([1, 0]);
  await leave(false);
  await lab.pass(soon);
  expect(await open()).toEqual([1, 1]);
  expect((await phone.look()).library.completed[0].unread).toBe(true);
});

test("a cleared question that never got a result stays cleared when its session is linked again", async () => {
  const said = result + "\n\n" + ask,
    history: [string, string, number][] = [
      ["user", "核对三月的样本", lab.now - 2 * minute],
      ["assistant", said, lab.now - minute],
    ],
    omp = await lab.omp("样本核对", "样本核对", history as any);
  const asks = async () => (await phone.look()).rooms.find((r: Room) => r.asks);
  const { client } = await phone.look(),
    r = await asks();
  const leave = (value: boolean) =>
    phone.call({
      op: "organize",
      epoch: client.epoch,
      change: { kind: "caughtUp", tasks: [], asked: [{ room: r.id, at: r.askedAt }], value },
    });
  await leave(true);
  const next = await lab.again(omp, history as any);
  await lab.pass(second);
  expect(await asks()).toBeUndefined();
  // Another question is another matter.
  await next.owner();
  await next.ends(said);
  expect((await asks()).id).toBe(next.room);
});

test("a later question of the same session counts again", async () => {
  const omp = await lab.finished(result + "\n\n" + ask),
    { client, rooms } = await phone.look(),
    r = rooms.find((r: Room) => r.asks);
  const leave = (at: number) =>
    phone.call({
      op: "organize",
      epoch: client.epoch,
      change: { kind: "caughtUp", tasks: [], asked: [{ room: r.id, at }], value: true },
    });
  await leave(r.askedAt - 1); // Not the one that stands there now.
  expect((await phone.look()).rooms.some((r: Room) => r.asks)).toBe(true);
  await leave(r.askedAt);
  expect((await phone.look()).rooms.some((r: Room) => r.asks)).toBe(false);
  await lab.pass(second);
  await omp.owner("再看一眼");
  await omp.ends("看过了。\n\n要现在发出去吗？");
  expect((await phone.look()).rooms.some((r: Room) => r.asks)).toBe(true);
});

test("a question that no result asked is one of the session itself", async () => {
  // The owner went on on the Mac while the session had no link.
  const omp = await lab.omp();
  await omp.answers(result);
  await lab.again(omp, [
    ["user", "再看看月度汇总"],
    ["assistant", "月度汇总有两处对不上。\n\n要按发票改吗？"],
  ]);
  // A link passed on by hand never gets a result of its own.
  const linked = await lab.link("月度汇总");
  await linked.owner();
  await linked.ends(result + "\n\n" + ask);
  expect(await board()).toEqual([
    "ready | 样本核对 |  | asks",
    "ready | 月度汇总 |  | asks",
    "finished | 样本核对 |  | ",
  ]);
});

test("a question is answered as soon as a person writes, and only then", async () => {
  const fresh = () => lab.tickets.map((t) => !!t.unread),
    omp = await lab.finished(result + "\n\n" + ask);
  // Another agent writes to OMP. That is no answer.
  await omp.reports("job-1");
  await omp.hears("后台的检查通过了。");
  await omp.ends("后台的检查也看过了。");
  expect(fresh()).toEqual([true, true]);
  // The owner sends a picture without a word. OMP has a lot to do after that.
  await omp.reports("job-2");
  await omp.steers();
  expect(fresh()).toEqual([false, false]);
  for (let n = 0; n < 70; n++) await omp.works();
  await omp.ends(result);
  expect(fresh()).toEqual([true, false, false]);
});

test("a reply that the owner has answered is no longer new", async () => {
  const fresh = () => lab.tickets.map((t) => !!t.unread),
    asks = result + "\n\n" + ask,
    omp = await lab.finished(asks),
    { room } = omp;
  expect(fresh()).toEqual([true]);
  // In Pocket.
  await phone.call({ op: "send", room, tx: crypto.randomUUID(), action: "followUp", text: "剔除" });
  await lab.settle();
  expect(fresh()).toEqual([false]);
  await omp.ends(asks);
  // While OMP goes on by itself.
  await omp.reports("job-1");
  await omp.steers("剔除");
  await omp.ends(asks);
  expect(fresh()).toEqual([true, false, false]);
  // Without a word from the owner it is no answer, not even a day later.
  lab.sleep(25 * hour);
  await omp.adds("备份也做好了。");
  expect(fresh()).toEqual([true, true, false, false]);
  // On the Mac. Only what asked has been read for certain, not what came after it.
  await omp.owner("再核对一遍");
  expect(fresh()).toEqual([true, false, false, false]);
});

test("the result of a closed session keeps the name of the session", async () => {
  const omp = await lab.omp();
  await omp.answers(result);
  await lab.closes(omp);
  expect(await board()).toEqual(["finished | 样本核对 |  | "]);
});

test("the page behind a failure says why this run failed and what to do", async () => {
  const omp = await lab.omp(),
    page = async (n: number) => {
      const { notice, until } = await phone.call({ op: "result", id: lab.tickets[n].id });
      return [notice, until && until > lab.now];
    };
  await omp.owner();
  await omp.fails("You have hit your usage limit. retry-after-ms=5400000");
  const quota = ["模型额度用完了，可以到 Mac 上换一个已登录的模型。", true],
    login = ["模型登录失效，请到 Mac 上重新登录。", undefined];
  expect(await page(0)).toEqual(quota);
  await lab.pass(10 * second);
  await omp.owner();
  await omp.fails("401 Unauthorized");
  expect([await page(0), await page(1)]).toEqual([login, quota]);
  // An error that OMP gets over is no reason for anything.
  await omp.owner();
  await omp.retries("529 Overloaded");
  await omp.ends(result);
  expect([await page(0), await page(1), await page(2)]).toEqual([[undefined, undefined], login, quota]);
});

// Three windows in which something is left, and one that is through.
const names = ["asks", "runs", "has hooks", "done"];
async function windows(ready: (omp: Omp) => unknown = () => {}) {
  const all = (await lab.several(names)).map((omp) => omp.withWindow());
  for (const omp of all) {
    await omp.owner();
    await ready(omp);
  }
  await all[0].ends(result + "\n\n" + ask);
  await all[1].leaves("job-1");
  await all[1].ends(result);
  await all[2].ends(result, "hook");
  await all[3].ends(result);
  await lab.pass(3 * minute);
  return { all, open: () => names.filter((_, i) => all[i].open) };
}
const wish = ({ room, token, session }: Omp) =>
  phone.op("finishClose", { room, token, start: session.taskState.start, enabled: true });
async function release() {
  const { check } = await phone.op("resources", { keep: [] });
  await phone.op("releaseIdle", { keep: [], check });
  await lab.settle();
}
test.each<[string, (omp: Omp) => unknown, () => unknown]>([
  ["when its task is done", wish, () => lab.pass(10 * second)],
  ["that nobody has used for a while", () => {}, () => lab.pass(7 * minute)],
  ["together with all that are idle", () => {}, release],
])(
  "Pocket closes a window %s, unless something is left in it",
  async (_, ready, close) => {
    const { all, open } = await windows(ready);
    await close();
    expect(open()).toEqual(["asks", "runs", "has hooks"]);
    // The owner answers, the command ends, the hooks are through.
    await all[1].adds("备份也做好了。");
    await all[2].hookDone();
    for (const omp of all.filter((o) => o.open)) {
      await omp.owner("剔除");
      await lab.pass(second);
      await Promise.resolve(ready(omp)).catch(() => {}); // The first wish may still stand.
      await omp.ends("两份都剔除了。");
    }
    await close();
    expect(open()).toEqual([]);
  },
  30_000,
);

test("the owner can close any of these windows by hand", async () => {
  const { all, open } = await windows();
  for (const [i, { key, token, room }] of all.entries())
    await phone.call({ op: "park", key, token, room, ...(i === 1 ? { endWork: true } : {}) });
  expect(open()).toEqual([]);
}, 30_000);

// The same words in every place where OMP or the owner can put some.
async function everywhere(words: (place: string) => string, tool: string) {
  const all = await lab.several([words("名字"), "甲", "乙", "丙", "丁"]);
  for (const omp of all) await omp.owner(words("提问"));
  const [one, two, three, four, five] = all;
  await one.lists([words("步骤"), "检查结果"], 1);
  await one.works(words("句子"));
  await two.works("", words("用途"));
  await three.asks(words("题目") + "？", ["不用", words("建议")], 1);
  await four.approval(tool, words("理由"), words("脚本"));
  await five.fails("500 " + words("报错"));
  await lab.pass(3 * minute + soon);
  await one.ends(words("结果") + "\n\n" + words("结尾") + "，要继续吗？");
  await two.leaves("job-1");
  await two.ends(result + "\n\n" + "细节都在汇总表里。".repeat(30));
  await two.adds(words("追加"));
}
const shown = "名字 步骤 句子 用途 题目 建议 理由 结果 结尾 追加".split(" ");
const key = ["sk", "proj", "9aB3xY7kLm2QpR5tVw8Z"].join("-");
test.each<[string, string, RegExp, string?]>([
  ["harmless words", "说明", /提问|脚本|报错/],
  ["a command", "`git push --force origin main && rm -rf build`", /git push|--force|rm -rf/],
  ["a path", "/Users/example/private/samples.csv", /Users|example|private/],
  ["a link", "https://files.example.net/share/q8zk?id=w7xv", /https|example|q8zk|w7xv/],
  ["a key", key, /sk-|9aB|w8Z/],
  ["a key as the name of a tool", "说明", /sk-|9aB|w8Z/, key],
  ["a password", "密码是 hunter2", /hunter2/],
])("what never leaves the Mac, wherever it stands: %s", async (_, secret, never, tool = "bash") => {
  await everywhere((place) => `整理${place}，${secret}，再继续`, tool);
  const alerts = phone.news(),
    all = [...phone.letters, ...alerts].join("\n");
  expect(alerts.length).toBe(8);
  // The harmless words show that each of these places does reach the phone.
  if (secret === "说明") for (const place of shown) expect(all).toContain("整理" + place);
  expect(all).not.toMatch(never);
});

// What the texts are searched for, over and over again.
const pieces = "样本¦a ¦？¦？\n¦- 甲\n¦1. a\n¦| 甲 ¦`¦```diff\n¦[a](¦**¦<a¦/a¦1 ¦：\n".split("¦");
test("a reply of 120 KB holds nothing up", async () => {
  const omp = await lab.omp(),
    slow: string[] = [];
  for (const start of ["", "改了几处：\n"])
    for (const piece of pieces) {
      const times: number[] = [];
      while (times.length < 3) {
        const began = performance.now();
        await omp.answers(start + piece.repeat(120_000 / piece.length));
        times.push(performance.now() - began);
        expect(phone.news().length).toBe(1);
      }
      if (Math.min(...times) >= 100) slow.push(start + piece);
    }
  expect(slow).toEqual([]);
});

const cut = [
  "rings: 已中断 · 样本核对 / OMP 在这一轮中途关闭了。 / 停在第 2/5 步：整理异常清单",
  "rings: Interrupted · 样本核对 / OMP closed in the middle of this turn. / Stopped at step 2/5: 整理异常清单",
];
test("a window that closes in the middle of a task is an interruption, on the phone and in the list", async () => {
  const plain = await lab.phone(),
    omp = await lab.working();
  await lab.pass(minute);
  const at = lab.now;
  await lab.hangsUp(omp, 0);
  await lab.pass(soon);
  expect(news()).toEqual(cut);
  expect(plain.news()).toEqual(["rings: OMP Pocket / 任务已中断"]);
  expect(lab.tickets).toHaveLength(1);
  expect(lab.tickets[0]).toMatchObject({ kind: "stopped", cut: true, unread: true, room: omp.room, at });
  expect(await phone.tap()).toBe("/#task=" + lab.ticket);
  // It is told once.
  await lab.pass(5 * minute);
  expect(news()).toEqual(["", ""]);
});

test("a process that needs a few seconds to end is an interruption at the time it hung up", async () => {
  const omp = await lab.working(),
    at = lab.now;
  await lab.hangsUp(omp, 6 * second);
  expect(news()).toEqual(["", ""]);
  await lab.pass(soon);
  expect(news()).toEqual(cut);
  expect(lab.tickets[0]).toMatchObject({ cut: true, at });
});

test("nothing is interrupted when only the sharing stops, or a window without a task closes", async () => {
  const omp = await lab.working();
  await lab.hangsUp(omp);
  await lab.pass(2 * minute);
  // Closed much later, and nobody can say any more what it did in the meantime.
  await omp.exits();
  await lab.pass(minute);
  expect(news()).toEqual(["", ""]);
  expect(lab.tickets).toEqual([]);
  const idle = await lab.omp("月度汇总");
  await idle.answers(result);
  news();
  await lab.hangsUp(idle, 0);
  await lab.pass(minute);
  expect(news()).toEqual(["", ""]);
  expect(lab.tickets.map((t) => [t.kind, t.cut])).toEqual([["finished", undefined]]);
});

test("a turn whose result is known is not told a second time as interrupted", async () => {
  const omp = await lab.working(),
    { start, steps } = omp.session.taskState,
    guest = { key: omp.key, id: omp.id, pid: 1, access: "control", run: { room: omp.room, start, steps } };
  await omp.ends(result);
  await lab.pass(soon);
  news();
  // Pocket ended before it had written down that the turn was over.
  await lab.app.interrupted(guest, lab.now);
  expect(lab.tickets.map((t) => [t.kind, t.cut])).toEqual([["finished", undefined]]);
  expect(news()).toEqual(["", ""]);
  // One that nobody knows is told, once. A question before any turn has no start of its own.
  const next = { ...guest, run: { room: omp.room, start: lab.now + 1, steps: 2 } };
  await lab.app.interrupted(next, lab.now + second);
  await lab.app.interrupted(next, lab.now + second);
  await lab.pass(soon);
  expect(lab.tickets.map((t) => t.kind)).toEqual(["stopped", "finished"]);
  expect(news().map((n) => n.split(" / ")[0])).toEqual(["rings: 已中断", "rings: Interrupted"]);
  const asked = { ...guest, run: { room: crypto.randomUUID(), start: 0, steps: 0 } };
  await lab.app.interrupted(asked, lab.now);
  await lab.app.interrupted(asked, lab.now);
  expect(lab.tickets).toHaveLength(3);
});

test("a session that is linked again while its hang-up is looked into counts once, and can be let go", async () => {
  const omp = await lab.working();
  await lab.hangsUp(omp);
  await lab.pass(second);
  const open = () => lab.app.desk!.attached().map((g) => g.key);
  expect(open()).toEqual([omp.key]);
  const again = await lab.again(omp, []);
  expect(open()).toEqual([omp.key]);
  await lab.pass(second);
  again.session.close(); // On the phone.
  expect(open()).toEqual([]);
  await lab.pass(minute);
  expect(lab.gone).toEqual([]);
  expect(lab.tickets).toEqual([]);
});

test("a session that was only read comes back too, and its task is nobody's interruption", async () => {
  const omp = await lab.watched();
  await lab.hangsUp(omp, 0);
  await lab.pass(soon);
  expect(lab.gone).toEqual(["m:" + omp.key]);
  expect(news()).toEqual(["", ""]);
  expect(lab.tickets).toEqual([]);
});

test("a question goes with its window, and the alert about it is replaced", async () => {
  const omp = await lab.working();
  await omp.asks("导出成哪种格式", ["文档", "表格"], 1);
  news();
  await lab.hangsUp(omp, 0);
  await lab.pass(soon);
  expect(news()).toEqual(cut);
  expect(phone.screen).toEqual([cut[0]!.replace("rings: ", "")]);
});

test("an interruption that nobody could be told is told after the restart, with its state only", async () => {
  const omp = await lab.working();
  phone.answers = ["no answer"];
  abroad.answers = ["no answer"];
  await lab.hangsUp(omp, 0);
  await lab.pass(soon);
  expect(news()).toEqual(["", ""]);
  await lab.restart();
  await lab.pass(20 * second);
  expect(news()).toEqual(["rings: OMP Pocket / 任务已中断", "rings: OMP Pocket / Task interrupted"]);
});
