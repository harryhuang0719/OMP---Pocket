import { test, expect } from "bun:test";
import {
  closing,
  explain,
  lead,
  outward,
  sealed,
  trouble,
  troubleText,
  Brief,
  type Reason,
  type Say,
} from "../src/brief.ts";
import { gist } from "../src/prose.ts";
import { RPC } from "../src/rpc.ts";
import { Session } from "../src/session.ts";
import { autoAlias, displayTitle, spokenTitle } from "../src/shared.ts";
import { english } from "../web/english.ts";
import { COLLAB_PROTO } from "@oh-my-pi/pi-wire";

// Joined here so that the release check does not take a made-up key for a real one.
const made = (...parts: string[]) => parts.join("");

test("the first line that says something, without markdown", () => {
  const cases: [string, string][] = [
    ["**异常清单已整理好，2 份样本缺日期。**\n\n- A03\n- A07", "异常清单已整理好，2 份样本缺日期。"],
    [
      "## 结论\n\n两份口径一致，差额来自四舍五入。\n\n| a | b |\n|---|---|",
      "两份口径一致，差额来自四舍五入。",
    ],
    ["**结论**\n\n两份口径一致。", "两份口径一致。"],
    ["好的。\n\n汇总表已生成，共 24 行。", "好的。汇总表已生成，共 24 行。"],
    ["结果如下：\n\n- 共 24 行\n- 缺 2 份", "结果如下：共 24 行；缺 2 份"],
    ["```sh\nrm -rf build\n```\n构建目录已清空。", "构建目录已清空。"],
    ["```sh\nunclosed fence rm -rf /", ""],
    ["| 列 | 值 |\n|---|---|\n| a | 1 |\n\n表里只有一行。", "表里只有一行。"],
    ["<!-- note -->\n> 先说结果：[报告](https://x.example/a?token=abc)已更新。", "先说结果：报告已更新。"],
    ["1. 先核对编号\n2. 再补日期", "先核对编号"],
    ["1、先核对编号", "先核对编号"],
    ["---\n\n已合并。改动 3 处，测试通过。", "已合并。改动 3 处，测试通过。"],
    ["Done.\n\nThe summary table has 24 rows.", "Done. The summary table has 24 rows."],
    ["# 汇总表已生成，等你确认", "汇总表已生成，等你确认"],
    ["> 两份口径一致吗？\n\n一致，差额来自四舍五入。", "一致，差额来自四舍五入。"],
    ["", ""],
  ];
  for (const [from, to] of cases) expect([from, lead(from)]).toEqual([from, to]);
  const long = "这一行很长，".repeat(30);
  expect([...lead(long)].length).toBeLessThanOrEqual(90);
  expect(lead(long)).toEndWith("…");
  expect(
    lead(
      "第一句说完了，结论是可以合并，没有遗留问题，测试也都通过了，没有新的告警。" +
        "后面还有很多补充说明，".repeat(12),
    ),
  ).toBe("第一句说完了，结论是可以合并，没有遗留问题，测试也都通过了，没有新的告警。");
});

test("a first line that says too little takes the next one along", () => {
  const cases: [string, string][] = [
    ["处理好了。\n\n## 改动\n- 改了三个文件", "处理好了。改了三个文件"],
    ["已经检查并处理好了。\n\n登录页不再跳转。", "已经检查并处理好了。登录页不再跳转。"],
    ["登录页跳转问题修好了。\n\n另外改了说明。", "登录页跳转问题修好了。另外改了说明。"],
    // Twelve characters stand on their own.
    ["登录页的跳转问题修好了。\n\n另外改了说明。", "登录页的跳转问题修好了。"],
    ["修好了。\n\n### 这一次一共改动了哪些文件和说明\n\n三个文件。", "修好了。三个文件。"],
    ["修好了。\n\n**改动**\n\n🎉\n\n三个文件。", "修好了。三个文件。"],
    ["修好了。\n\n```\nmake\n```\n\n| a |\n|---|\n\n三个文件。", "修好了。三个文件。"],
    ["Fixed it.\n\n## Changes\n- Three files changed", "Fixed it. Three files changed"],
    // A list says what it has to say in its first item.
    ["- 核对编号\n- 补上日期", "核对编号"],
    ["修好了。", "修好了。"],
    ["修好了。\n\n## 改动", "修好了。"],
  ];
  for (const [from, to] of cases) expect([from, lead(from)]).toEqual([from, to]);
});

test("a list that a colon announces belongs to the first line, in whole items", () => {
  const cases: [string, string][] = [
    ["做了三件事：\n- 修好登录\n- 补上测试\n- 更新说明", "做了三件事：修好登录；补上测试；更新说明"],
    [
      "**做了三件事：**\n\n1. 修好登录；\n\n2. 补上测试，\n\n3. **更新说明**。\n\n以上。",
      "做了三件事：修好登录；补上测试；更新说明",
    ],
    [
      "做了两件事：\n- 修好登录\n  - 跳转\n  - 超时\n\n  第二段说明。\n- [x] 补上测试\n\n还剩一件。\n- 更新说明",
      "做了两件事：修好登录；补上测试",
    ],
    ["1、x 后面没有空格也算：\n1、修好登录\n2、补上测试", "x 后面没有空格也算：修好登录；补上测试"],
    ["好的。\n\n做了两件事：\n- 修好登录\n- 补上测试", "好的。做了两件事：修好登录；补上测试"],
    ["改动如下：\n\n### 代码\n- 修好登录\n- 补上测试", "改动如下：修好登录；补上测试"],
    ["## 改动：\n- 修好登录\n- 补上测试", "改动：修好登录；补上测试"],
    ["**结论：**\n\n两份口径一致。", "两份口径一致。"],
    // Prose after a colon stays one line.
    ["结果如下：\n\n共 24 行。\n\n缺 2 份。", "结果如下：共 24 行。"],
    ["Result:\n\nThe table has 24 rows.", "Result: The table has 24 rows."],
    ["做了三件事：", "做了三件事："],
  ];
  for (const [from, to] of cases) expect([from, lead(from)]).toEqual([from, to]);
  // Up to 90 characters, and never half an item.
  const item = (n: number, size: number) => n + "号" + "改".repeat(size - 2);
  const text = "做了几件事：\n" + [1, 2, 3, 4, 5].map((n) => "- " + item(n, 26) + "。").join("\n");
  expect(lead(text)).toBe("做了几件事：" + [1, 2, 3].map((n) => item(n, 26)).join("；"));
  expect(lead("做了几件事：\n- " + item(1, 84) + "\n- 二")).toBe("做了几件事：" + item(1, 84));
  const cut = lead("做了几件事：\n- " + item(1, 85) + "\n- 二");
  expect([...cut].length).toBeLessThanOrEqual(90);
  expect(cut).toStartWith("做了几件事：1号改");
  expect(cut).toEndWith("…");
});

// One request: what OMP replied to it, minute by minute.
const replies = (...all: [minute: number, text: string][]) => {
  const b = new Brief();
  for (const [minute, text] of all)
    b.entry(
      entry("1", { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }),
      at(minute),
    );
  return b;
};
const at = (minute: number) => 1_700_000_000_000 + minute * 60_000;

test("a finished reply gives its question first, then its result, and nothing twice", () => {
  const cases: [string, string, string][] = [
    [
      "清单已整理好，共 24 行。\n\n缺日期的两份要剔除吗？",
      "缺日期的两份要剔除吗？",
      "清单已整理好，共 24 行。",
    ],
    ["清单已整理好，共 24 行。缺日期的两份要剔除吗？", "缺日期的两份要剔除吗？", "清单已整理好，共 24 行。"],
    ["缺日期的两份要剔除吗？", "缺日期的两份要剔除吗？", ""],
    // The options belong to the question, not to the result.
    ["两种都行。用哪一种？\n\n- 剔除\n- 保留", "用哪一种？", "两种都行。"],
    ["改好了。\n\n要不要我顺手把旧文件也删掉？", "要不要我顺手把旧文件也删掉？", "改好了。"],
    ["改好了。\n\n## 下一步\n要不要我顺手把旧文件也删掉？", "要不要我顺手把旧文件也删掉？", "改好了。"],
    [
      "Fixed the parser.\n\nShould I also remove the old file?",
      "Should I also remove the old file?",
      "Fixed the parser.",
    ],
    ["```\nmake\n```\n\n要继续吗？", "要继续吗？", ""],
    // Too long to be one question in English, but what comes before it is still the result.
    [
      "The parser is updated and every test passes. Should I also remove the old file?",
      "Should I also remove the old file?",
      "The parser is updated and every test passes.",
    ],
    // One question in two sentences. The sign that led to it goes.
    [
      "清单已整理好，共 24 行。这两份要剔除吗？还是保留并标注？",
      "这两份要剔除吗？还是保留并标注？",
      "清单已整理好，共 24 行。",
    ],
    [
      "Fixed the parser.\n\nIs that all? Or should I also remove the old file?",
      "Is that all? Or should I also remove the old file?",
      "Fixed the parser.",
    ],
    ["清单已整理好，共 24 行；要剔除那两份吗？", "要剔除那两份吗？", "清单已整理好，共 24 行"],
  ];
  for (const [text, ask, line] of cases) {
    expect(replies([0, text]).outcome).toEqual({ line, ask, at: at(0), size: text.length });
    expect(replies([0, text]).say("finished", at(0))).toEqual({ line, ask });
  }
  const said = replies([0, "这一次的结果说明写得比较长，".repeat(8) + "\n\n要继续吗？"]).say(
    "finished",
    at(0),
  );
  expect([...said.line!].length).toBeLessThanOrEqual(60);
  expect(said.ask).toBe("要继续吗？");
});

test("a reply without a sentence gives no line, and the phone falls back to its own words", () => {
  for (const text of [
    "```ts\nconst rows = 24;\n```",
    "~~~\nmake\n~~~",
    "```\nnever closed",
    "| 编号 | 份数 |\n| --- | --- |\n| A03 | 2 |",
    "| 编号 | 份数 |\n|:--|--:|\n| A03 | 2 |\n\n```\nmake\n```",
    "运行方法：\n\n```sh\nmake\n```",
    "结果如下：\n\n| 编号 | 份数 |\n| --- | --- |\n| A03 | 2 |",
    "🎉",
    "✅ 👍🏽",
    "---",
    "## 结果",
  ]) {
    const b = replies([0, text]);
    expect([text, b.say("finished", at(0)).line, sealed(b.say("finished", at(0)))]).toEqual([
      text,
      text === "## 结果" ? "结果" : "",
      text === "## 结果" ? { line: "结果" } : {},
    ]);
  }
});

test("an announcement with nothing but code after it is left out, unless it says what to do", () => {
  const code = "\n\n```sh\nmake\n```";
  expect(gist("改好了。\n\n运行方法：" + code).line).toBe("改好了。");
  expect(gist("改好了，测试也通过了。运行方法：" + code).line).toBe("改好了，测试也通过了。");
  expect(gist("改好了，测试也通过了，运行方法：" + code).line).toBe("改好了，测试也通过了");
  expect(gist("把下面这段发给另一台电脑上的 OMP：" + code).line).toBe("把下面这段发给另一台电脑上的 OMP：");
});

test("the name of a tool leaves the Mac only when it cannot be a key", () => {
  for (const tool of ["bash", "StructuredOutput", "mcp__context7__query-docs", "mcp__files__read_shared_v2"])
    expect(sealed({ tool })).toEqual({ tool });
  for (const tool of [
    made("sk", "-", "9aBx7Kq2Lm8Vn4Rt"),
    made("mcp__x__", "9aBx7Kq2Lm8Vn4RtW6"),
    made("ghp", "_", "9aBx7Kq2Lm8Vn4RtW6yZ"),
  ])
    expect(sealed({ tool })).toEqual({ tool: "tool" });
});

test("a suggested choice loses the mark that OMP put on it", () => {
  const form = (label: string) =>
    ({
      id: "1",
      title: "选哪一种？",
      kind: "select",
      multiple: false,
      checked: [],
      markable: 1,
      pick: 0,
      choices: [{ label }],
    }) as any;
  for (const label of ["保留", "保留（推荐）", "保留 (推荐)", "保留 (Recommended)", "保留 [recommended]"])
    expect(new Brief().say("waiting", 0, form(label)).pick).toBe("保留");
  expect(new Brief().say("waiting", 0, form("（推荐）")).pick).toBe("（推荐）");
});

test("a question that has to stay on the Mac is still a question", () => {
  const b = replies([0, "配置改好了。\n\n要把密码写进 hunter2 那一份吗？"]);
  expect(b.outcome?.ask).toBe("…");
  expect(sealed(b.say("finished", at(0)))).toEqual({ line: "配置改好了。" });
  // The same for the question tool. This phone can still answer it.
  expect(sealed({ open: true, ask: "密码写 hunter2 对吗？" })).toEqual({ open: true });
});

test("what is harmless alone but may be the code that something else names stays here", () => {
  const step = { n: 2, of: 5, text: "登记动态码" };
  const cases: [Say, Say][] = [
    [
      { open: true, ask: "提取码用哪一个？", pick: "a8k3" },
      { open: true, ask: "提取码用哪一个？" },
    ],
    [{ open: true, ask: "用哪个密码？", pick: "hunter2" }, { open: true }],
    [{ line: "访问码已收到。", note: "482913" }, { line: "访问码已收到。" }],
    [{ step, line: "482913" }, { step }],
    [{ name: "帮我重置数据库密码", line: "新的是 Tiger26。" }, {}],
  ];
  for (const [from, to] of cases) expect([from, sealed(from)]).toEqual([from, to]);
  for (const say of [
    { open: true, ask: "用哪个版本？", pick: "v2.9" },
    { open: true, ask: "提取码用新的吗？", pick: "是" },
    { line: "表格更新好了，共 324 行。", note: "补了 2025 年的数。" },
    { step: { ...step, text: "登记动态" }, line: "324 pass" },
  ] satisfies Say[])
    expect(sealed(say)).toEqual(say);
  expect(sealed({ name: "登录页密码校验", line: "改好了三处，测试都过了。" })).toEqual({
    line: "改好了三处，测试都过了。",
  });

  // The next message may be it as well, whoever spoke of it.
  const says = (...all: [role: "user" | "assistant", text: string, stopReason?: string][]) => {
    const b = new Brief();
    for (const [n, [role, text, stopReason = "stop"]] of all.entries())
      b.entry(entry("" + n, { role, stopReason, content: [{ type: "text", text }] }), at(n));
    return b;
  };
  const asked = says(["user", "帮我重置数据库密码"], ["assistant", "已经重置，新的是 Tiger26。"]);
  expect(sealed(asked.say("finished", at(0)))).toEqual({});
  const added = says(
    ["assistant", "两份都建好了，数据库密码也已经重置。"],
    ["assistant", "新的是 Tiger26。"],
  );
  expect(sealed(added.say("finished", at(0)))).toEqual({});
  const mail = says(["assistant", "验证码发到邮箱了。", "toolUse"], ["assistant", "是 482913。", "toolUse"]);
  expect(sealed(mail.say("progress", at(0)))).toEqual({});
  const left = says(["user", "密码重置好了吗"], ["assistant", "改成 Tiger26 可以吗？"]);
  expect(left.outcome?.ask).toBe("…");
  // Only the next one, and only what looks like it.
  const later = says(
    ["user", "登录页的密码校验太慢"],
    ["assistant", "原因找到了，正在改。", "toolUse"],
    ["assistant", "改好了，324 pass。"],
  );
  expect(later.say("finished", at(0)).line).toBe("改好了，324 pass。");
  expect(says(["user", "密码校验太慢"], ["assistant", "改好了三处。"]).outcome?.line).toBe("改好了三处。");
});

test("a short reply soon after the main result only adds to it", () => {
  const main = "v2 已部署并重启成功，三项检查都通过了，可以接回来了。";
  const b = replies([0, main], [15, "补充：第二份表也已更新。"]);
  expect(b.outcome).toEqual({
    line: main,
    ask: "",
    at: at(0),
    size: main.length,
    note: "第二份表也已更新。",
    noted: at(15),
  });
  expect(b.say("finished", at(14))).toEqual({ line: main, ask: "", note: "第二份表也已更新。" });
  // The latest one counts, and the time runs from the main result.
  const last = replies([0, main], [1, "补充：甲改好了。"], [2, "补充一下，乙也改好了。"]).outcome!;
  expect([last.line, last.note, last.noted]).toEqual([main, "乙也改好了。", at(2)]);
  for (const [from, to] of [
    ["补充一下：乙也改好了，没有别的问题。", "乙也改好了，没有别的问题。"],
    ["补充说明，乙也改好了，没有别的问题。", "乙也改好了，没有别的问题。"],
    ["补充确认：乙也改好了，没有别的问题。", "乙也改好了，没有别的问题。"],
    ["Also: the docs are done.", "the docs are done."],
    ["补充材料已经放进清单了，一共三份。", "补充材料已经放进清单了，一共三份。"],
  ])
    expect(replies([0, main], [1, from]).outcome?.note).toBe(to);
  // Later or longer, it is a result of its own.
  for (const [minute, text] of [
    [15.01, "第二份表也已更新。"],
    [1, main],
    [1, "先说结论：" + main],
  ] as const) {
    const o = replies([0, main], [minute, text]).outcome!;
    expect([o.at, o.size, o.note]).toEqual([at(minute), text.length, undefined]);
  }
  // By the length of the text, not of the line that is shown.
  const wordy = "改好了，三项检查都通过。\n\n" + "细节写在这里。".repeat(20);
  expect(replies([0, wordy], [1, main]).outcome).toMatchObject({
    line: "改好了，三项检查都通过。",
    note: main,
  });
  // The same words again are no addition, and code alone says nothing.
  expect(replies([0, wordy], [1, "改好了，三项检查都通过。"]).say("finished", at(0)).note).toBeUndefined();
  expect(replies([0, wordy], [1, "```\nmake\n```"]).say("finished", at(0)).note).toBeUndefined();
});

test("a question or a failed background task is news, however short", () => {
  const main = "测试已经在后台跑了，另外把说明补齐了，改动都在分支上。";
  const asks = replies([0, main], [1, "要现在合并吗？"]);
  expect(asks.outcome).toMatchObject({ line: "", ask: "要现在合并吗？", at: at(1) });
  const b = replies([0, main]);
  b.broke = true;
  const say = (minute: number, text: string) =>
    b.entry(
      entry("1", { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }),
      at(minute),
    );
  say(1, "后台的测试没通过。");
  expect(b.outcome).toMatchObject({ line: "后台的测试没通过。", at: at(1) });
  expect(b.outcome?.note).toBeUndefined();
  // Only the reply that reports it.
  say(2, "已回退。");
  expect(b.outcome).toMatchObject({ line: "后台的测试没通过。", note: "已回退。" });
  // A question stays on the first line when only something short is added.
  const open = replies([0, "清单已整理好，共 24 行。缺日期的两份要剔除吗？"], [1, "补充：原件也放好了。"]);
  expect(open.say("finished", at(0))).toEqual({
    line: "清单已整理好，共 24 行。",
    ask: "缺日期的两份要剔除吗？",
    note: "原件也放好了。",
  });
});

test("a new request starts with no result, and a failed run leaves none", () => {
  const main = "清单已整理好，共 24 行，缺日期的两份已标注。";
  const short = (b: Brief) => {
    b.entry(
      entry("1", { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "改好了。" }] }),
      at(2),
    );
    return b.outcome!.line;
  };
  expect(short(replies([0, main]))).toBe(main);
  const next = replies([0, main]);
  next.begin();
  // Until there is a new one, the alert of the run before may still need its words.
  expect(next.say("finished", at(0)).line).toBe(main);
  expect(next.say("finished", at(1))).toEqual({});
  expect(short(next)).toBe("改好了。");
  const failed = replies([0, main]);
  failed.end(false);
  expect(short(failed)).toBe("改好了。");
  // In a history the last message of a run says so.
  for (const stopReason of ["error", "aborted"]) {
    const past = replies([0, main]);
    past.entry(entry("2", { role: "assistant", stopReason, content: [] }), at(1), true);
    expect(short(past)).toBe("改好了。");
  }
  // What OMP writes in the owner's name is no request.
  const reminded = replies([0, main]);
  reminded.entry(entry("2", { role: "user", synthetic: true, content: "清单还有一项没完成。" }), at(1));
  expect(short(reminded)).toBe(main);
});

test("a reply that ends with a question says so", () => {
  const cases: [string, string][] = [
    ["清单已整理好。\n\n缺日期的两份要剔除吗？", "缺日期的两份要剔除吗？"],
    ["两种都行。用哪一种？\n\n- 剔除\n- 保留", "用哪一种？"],
    ["改好了。要不要我顺手把旧文件也删掉？", "要不要我顺手把旧文件也删掉？"],
    ["为什么会这样？因为缓存没清。现在好了。", ""],
    ["Fixed. Should I also remove the old file?", "Should I also remove the old file?"],
    ["已完成。", ""],
    ["```\nwhat?\n```", ""],
    ["有两件事要定：\n\n1. 要剔除吗？\n2. 用哪个名字？", "用哪个名字？"],
    ["**要剔除吗？**\n\n| 份 | 日期 |\n|---|---|\n| A | 无 |", "要剔除吗？"],
    ["要不要把 https://a.example/x 也删掉？", "要不要把 … 也删掉？"],
    // A smile or a short remark after it changes nothing.
    ["改好了。要接着发布吗？🙂", "要接着发布吗？"],
    ["改好了。**要接着发布吗？**（默认不发布）", "要接着发布吗？"],
    ["Fixed the parser.\n\nGo on? (y/n)", "Go on?"],
    [
      "改好了。为什么会这样？（因为缓存没清，而且旧的记录一直留在那里，直到今天早上才第一次被发现并且清掉。）",
      "",
    ],
    ["？？", ""],
    ["？🙂", ""],
    // Nor does one short sentence, when the question leaves something to decide.
    ["线上仍是 #12。是否批准把 #13 部署到 https://a.example/x？ 这次不动账本。", "是否批准把 #13 部署到 …？"],
    ["改好了。要接着发布吗？谢谢。", "要接着发布吗？"],
    ["改好了。用哪个名字？等你定了我再动手。", "用哪个名字？"],
    ["改好了。要剔除吗？还是保留？默认保留。", "要剔除吗？还是保留？"],
    ["Fixed. Should I also remove the old file? The new one works.", "Should I also remove the old file?"],
    ["改好了。为什么会慢？索引没建。", ""],
    ["改好了。问题出在哪？缓存没清。", ""],
    ["还要改吗？不用了。都好了。", ""],
    ["Should I go on? No need. It works.", ""],
    ["您看这样安排是否可行？材料可以先发电子版，我这边核对后会尽快反馈修改稿。", ""],
    // The remark may stand on a line of its own.
    ["改好了。\n要接着发布吗？\n我等你确认。", "要接着发布吗？"],
    ["Fixed.\n\nShould I publish it?\n\nI will wait.", "Should I publish it?"],
    ["改好了。\n\n为什么会慢？\n\n索引没建。", ""],
    // Under a heading or with a plain no or yes, OMP answers itself.
    ["## 要不要换？\n\n先用旧的。", ""],
    ["**要不要换？**\n先用旧的。", ""],
    ["改好了。要重启吗？不用。", ""],
    ["改好了。\n要重启吗？\n不需要。", ""],
    ["Fixed. Do you need to restart it? No.", ""],
    ["改好了。要接着发布吗？不急，你定。", "要接着发布吗？"],
    ["改好了。要接着发布吗？不回复我就先不动。", "要接着发布吗？"],
    ["Fixed. Should I publish it? No rush.", "Should I publish it?"],
    ["Checked with Prof. Miller?", "Checked with Prof. Miller?"],
  ];
  for (const [from, to] of cases) expect([from, closing(from)]).toEqual([from, to]);
});

test("a question stays open under its options and after a word to the owner", () => {
  const list = (...lines: string[]) => "三份都核对完了。\n\n怎么处理？\n" + lines.join("\n"),
    nine = Array.from("一二三四五六七八九", (n, i) => i + 1 + ". 方案" + n);
  for (const text of [
    list("1. 剔除", "2. 保留", "", "我建议选 1。"),
    list("A. 剔除", "B. 保留"),
    list("（1）剔除", "（2）保留"),
    list("① 剔除", "② 保留"),
    list("**方案一**：剔除", "**方案二：** 保留"),
    list("- **A.** 剔除", "- **B.** 保留", "", "我倾向于先把 A 和 B 一起做完，剩下的单独处理授权和写入。"),
    list(...nine),
    list(...nine, "", "回复编号就行。", "", "不回的话我先保留。"),
    list("回复「剔除」就行。"),
    list("我建议剔除。这样汇总表最干净。"),
  ])
    expect([text, closing(text)]).toEqual([text, "怎么处理？"]);
  for (const [ask, ...remarks] of [
    ["你想怎么处理？", "等你定。", "我先停在这里。"],
    ["什么时候上线？", "周五前都行。", "定了告诉我。"],
    ["下一步做什么？", "你说了算。", "我建议先补测试。"],
    ["要保留几份？", "默认保留三份。", "回复数字就行。"],
    ["还有别的要求吗？", "没有我就发布了。", "没有的话我先合并。"],
    ["可以合并了吗？", "测试都过了。", "可以的话回一个字。"],
    ["要剔除吗？", "我先按剔除算。", "有问题随时告诉我。", "都可以，看你。", "不用急，明天说也行。"],
    ["Want me to publish it?", "Just say so.", "Otherwise I'll keep the draft."],
    ["Is that fine?", "Let me know.", "I'd keep it."],
    ["When do you need it?", "Friday works for me.", "No rush."],
  ])
    for (const remark of remarks)
      for (const gap of [/[a-z]/.test(ask) ? " " : "", "\n", "\n\n"])
        expect([ask + gap + remark, closing(ask + gap + remark)]).toEqual([ask + gap + remark, ask]);
});

test("a question that can only be for the owner stays open under a longer explanation", () => {
  for (const [ask, after] of [
    ["要我把这份也同步到共享目录吗？", "只放清单，细节留在原来的文件夹里，等你看过再决定要不要一起发出去。"],
    ["要我按推荐的写法改配置吗？", "\n\n我已经把这次的排查结论和复现方法记进了说明里。"],
    ["这样可以吗？", "\n\n另外八项正在各自的目录里实现和检查，完成后我来合并，再跑一遍完整的测试。"],
    ["你要先做哪一种？", "\n另外还有十来件别的事在排队，不在这次范围里，我没有处理。"],
    ["要不要现在提交？", "我建议提交。不然装完以后，每次读取失败，页面都会清空，还会显示一条看不懂的报错。"],
    [
      "Do you want me to publish it?",
      "\n\nThe notes are in the draft folder, and nothing else changes until then.",
    ],
  ] as const)
    expect([ask + after, closing("三份都核对完了。" + ask + after)]).toEqual([ask + after, ask]);
  // What stands below a whole page of text is no question any more.
  const page = "这一段说明这次改动的来龙去脉，以及为什么没有选另外两种做法，篇幅比较长。";
  expect(closing("要我现在发布吗？\n\n" + [page, page, page, page].join("\n\n"))).toBe("");
});

test("a question that OMP answers itself, or that only opens a part of the text, asks nothing", () => {
  for (const text of [
    "需要你做什么吗？不用，重启后自动生效。",
    "**会影响旧数据吗？** 不会，旧数据保持原样。",
    "**会影响旧数据吗？** 旧数据保持原样。",
    "是否兼容旧版？兼容。",
    "是否兼容旧版？都兼容，已经测过。",
    "有没有漏掉的？没有漏。",
    "需要重新登录吗？已经替你处理好了。",
    "要不要重启？不用重启，刷新就行。",
    "客户问过「什么时候交货？」已经回复周五。",
    "问题在哪？\n我查过了，是缓存没清。",
    "**改了什么？**\n- 日期格式\n- 汇总公式",
    "改了什么？\n- 日期格式\n- 汇总公式\n\n你刷新一下就能看到。",
    "怎么用？\n1. 打开设置\n2. 点「开启」\n\n有问题随时告诉我。",
    "为什么会慢？\n- 索引没建\n- 全表扫描",
    "哪些还没验证？\n- 真机\n- 推送",
    "效果怎么样？\n- 首页快了四成\n- 列表没有变化",
    "## 还有哪些没有改？\n\n- 配色保留\n- 字体保留",
    "## 这些文件对你有没有价值？\n\n- **作为资料：** 不必保存。\n- **作为数据：** 对搜索有用。",
    "**What changed?**\n- The date format\n- The total",
    "How to undo it?\n1. Open the settings\n2. Turn it off",
    "Does it touch the old data? It doesn't.",
    "Why was it slow?\nThe index was missing.",
  ])
    expect(["改好了。\n\n" + text, closing("改好了。\n\n" + text)]).toEqual(["改好了。\n\n" + text, ""]);
});

test("a question longer than 60 characters is part of the text, unless it can only be for the owner", () => {
  const ask = (n: number) => "要".repeat(n - 1) + "？";
  expect(closing("改好了。" + ask(60))).toBe(ask(60));
  expect(closing("改好了。" + ask(61))).toBe("");
  // Two in a row are one question, as long as they fit together.
  expect(closing(ask(54) + "还是先等等？")).toBe(ask(54) + "还是先等等？");
  expect(closing(ask(55) + "还是先等等？")).toBe("还是先等等？");
  // An English full stop does not end a sentence by itself, it may be part of a name.
  const long = "The parser is updated and every test passes, including the slow ones. ";
  expect(closing(long + "Should I also remove the old file?")).toBe("Should I also remove the old file?");
  // English letters take half the room. What was cut out of a question does not split it.
  const should = "Once the tests pass, should I move all of … over and delete the old copy?";
  expect(closing(should.replace("…", "https://a.example/x"))).toBe(should);
  expect(closing("Is it " + "really ".repeat(16) + "fine?")).toBe("");
  // A long one that waits for a yes or no is shown up to where the room ends.
  const file = "桌面上那两份已经加密的旧文件和上个月留下的备份";
  const cut = closing("都换好了。" + (file + "，").repeat(3) + "可以删了吗？");
  expect(cut).toStartWith((file + "，").repeat(2));
  expect(cut).toEndWith("…？");
  expect(cut).toHaveLength(60);
  expect(closing("Should I " + "really ".repeat(20) + "do it?")).toBe(
    "Should I " + "really ".repeat(15).trim() + "…?",
  );
  // The end of a long line counts, not its beginning.
  expect(closing("这一段说明很长，".repeat(400) + "到此为止。要继续吗？")).toBe("要继续吗？");
});

test("planted text of 120 KB does not hold up the service", () => {
  const signs = "`~<>-*_#|:：？?。；1、.)([]{}=&$\\/\"' \t\r甲a@!%+"
    .split("")
    .concat("```", "~~~", "<!--", "-->", "- ", "1. ", "[x] ", "**", "/a", "a=", "$(", "://");
  const size = 120_000,
    fill = (s: string) => s.repeat(Math.ceil(size / s.length)).slice(0, size);
  const slow: string[] = [];
  for (const sign of signs)
    for (const [name, text] of [
      ["one line", fill(sign)],
      ["short lines", fill(sign + "\n")],
      ["long lines", fill(sign.repeat(1200) + "\n")],
      ["after a colon", "做了几件事：\n" + fill("- " + sign.repeat(300) + "\n")],
      ["before a question", fill(sign.repeat(200) + "x\n") + "要继续吗？"],
      ["behind blanks", fill(" ".repeat(1200) + sign + "\n")],
    ]) {
      const entry = {
        id: "1",
        parentId: null,
        timestamp: "",
        type: "message",
        message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }], timestamp: 0 },
      } as any;
      let best = Infinity;
      for (let i = 0; i < 3 && best >= 50; i++) {
        const began = performance.now();
        new Brief().entry(entry, 1);
        best = Math.min(best, performance.now() - began);
      }
      if (best >= 50) slow.push(name + " of " + JSON.stringify(sign) + ": " + Math.round(best) + " ms");
    }
  expect(slow).toEqual([]);
});

test("the first line comes from the first 30 lines", () => {
  const many = (n: number) => "🎉\n".repeat(n) + "改好了。";
  expect([lead(many(29)), lead(many(30))]).toEqual(["改好了。", ""]);
});

// What may pass is a list with an end. Nothing here proves that a secret cannot pass.
test("an alert shows words, numbers, dates, versions and file names, and nothing else that is not Chinese", () => {
  for (const line of [
    "PR #12 已合并，CI 全绿，324 pass, 0 fail。",
    "营收 12.3 亿元（+15.2% YoY），毛利率 38.7%，EV/EBITDA 14.2x。",
    "0700.HK 收在 HK$512.5，600519.SH 收在 1,688.00。",
    "会议改到 2026-12-30 14:30，2024 2025 2026 三年并到一张表。",
    "gpt-6.3-astra 复核过，提交 abc1234 已推送，版本 v2.9.2。",
    "修好了 PushRegistry，改在 report_layer.py 和 push.ts:173。",
    "登录页的验证方式改好了，Cookie 保留 30 天。",
    "样本 N=1240，WACC=9.5%，C++ 和 Node.js 的示例都在。",
    // Several years, prices or units with a slash between them.
    "2026-2028 年净利润 1.2/1.8/2.5 亿元，对应 PE 35.1/23.4/16.8 倍。",
    "2026E/2027E/2028E 收入 12.3/14.5/17.8 亿元，1Q25/2Q25/3Q25 环比改善。",
    "目标价 45.0/52.5 元，A/H股溢价1.32倍，容量电价 330 元/kW/年。",
    "1.6T/3.2T/6.4T 光模块，PCIe 5.0/6.0 都支持，毛利率 38.7%/41.2%。",
    "600519.SH/000001.SZ 和 0700.HK/AAPL.US 都已更新，收入/EBITDA/净利润都对得上。",
    "IRR=25.3%，MOIC=2.4x/3.1x，WACC=9.5%~10%，EPS=US$1.2，GB300=-3.4pp。",
    "若 n<k 则停，m>3 继续；n>=100 且 p<0.05，PE > 15x 的剔除。",
    "2**10 是 1024，batch_size=32，max_tokens=4096，设置 PI_TUI_NATIVE=0。",
    // Words that only sound like a secret, and more kinds of files.
    "I reviewed your code and fixed 120 lines, author: tom1999.",
    "Used tokens=1200 today. The Treasury Secretary confirmed it, Turkey: 2026.",
    "Open Settings > Notifications to change it.",
    "改好了 a.xlsm、b.parquet、报告.key、model.pkl 和 纪要.eml。",
  ])
    expect(outward(line, 200)).toBe(line);
  const hidden: [string, string][] = [
    ["已发给 someone@mail.example，等回信。", "已发给 …，等回信。"],
    ["打开 short.example/3xYzAb 看", "打开 … 看"],
    ["请访问 bank．example 核验", "请访问 … 核验"],
    ["库在 10.0.0.8:6379", "库在 …"],
    ["电话 138-0013-8000 已核对", "电话 … 已核对"],
    ["卡在 6222 0202 0000 1234 567 上", "卡在 … 上"],
    [made("用 Ti", "ger2026! 能登录"), "用 …! 能登录"],
    [made("换成 AbCdEfGh", "IjKlMnOp 这把"), "换成 … 这把"],
    [made("用 7K2M-9Q", "XD-41PZ 找回"), "用 … 找回"],
    ["在 /Users/example 下", "在 … 下"],
    ["写到 /Users/example/Deal Room/底稿 v3.xlsx", "写到 底稿 v3.xlsx"],
    ["移到 ClientA/尽调/纪要.docx", "移到 纪要.docx"],
    ["【某某银行】您的账户异常", "某某银行 您的账户异常"],
    // Signs that only look like the ordinary ones, and invisible ones.
    ["电话 138\u20110013\u20118000 已登记", "电话 … 已登记"],
    ["卡在 6222\u00a00202\u00a00000\u00a01234 上", "卡在 … 上"],
    [made("恢复串 7K2M\u20119Q", "XD\u201141PZ 已保存"), "恢复串 … 已保存"],
    ["验\u200b证码是 482913", ""],
    [made("pass\u200bword hun", "ter2"), ""],
    ["提取码 a8k3，链接已发", ""],
    ["Your code is 482913", ""],
    ["Here is your code 482913", ""],
    ["token=482913", ""],
    ["key=1234567890", ""],
    ["Access tokens: ab12cd34", ""],
    // A folder stays here even when the kind of file is unknown or no file follows.
    ["移到 ClientA/尽调/纪要.hwp", "移到 纪要.hwp"],
    ["放在/kunde/angebot/x.docx 里", "放在x.docx 里"],
    ["接口/api/v2/orders 已改", "接口…orders 已改"],
    ["装在 /Applications/Some.app/Contents 里", "装在 Contents 里"],
    ["打开 bit.example/3xYzAb 或 bit.ly/3xYzAb", "打开 … 或 …"],
    // A setting with anything but a figure in it leaves a gap.
    ["设好了 API_BASE=somewhere-else 再跑", "设好了 API_BASE … 再跑"],
    ["Your verification code is 482913", ""],
    ["PIN 改成了 4829", ""],
    ["密碼 abc", ""],
  ];
  for (const [from, to] of hidden) expect([from, outward(from, 200)]).toEqual([from, to]);
});
test("nothing after a line about a password or a code is sent, since it may be the code", () => {
  const labels = [
    "验证码：",
    "短信验证码如下：",
    "数据库密码已经重置。",
    "密钥如下，请妥善保存。",
    "Wi-Fi 密码",
    "提取码：",
    "恢复码：",
    "PIN：",
    "Password",
    "Your one-time password:",
    "The new password is:",
    "Your verification code is:",
    "Access token:",
  ];
  const values = ["482913", "482 913", "hunter2", "Tiger26", "tiger-lily-88", "Xk29Qp7", "abcdefgh"];
  const layouts = [
    "L\nV",
    "L\n\nV",
    "L\n\n`V`",
    "L\n\n**V**",
    "L\n\n- V",
    "L\n\n> V",
    "## L\n\nV",
    "**L**\nV",
    "两份都建好了。\n\nL\n\nV",
    "L\n\nV\n\n五分钟内有效，请勿告诉他人。",
    "L\n\n新的是 V，请尽快修改。",
    "L\n\nV\n\n要继续吗？",
    "L\n\nV 可以吗？",
    "L\n\n```\nV\n```",
  ];
  for (const label of labels)
    for (const value of values)
      for (const layout of layouts) {
        const text = layout.replace("L", label).replace("V", value),
          say = gist(text);
        expect([text, (say.line + say.ask + lead(text)).includes(value)]).toEqual([text, false]);
      }
  // What stands before it is sent, and a question in plain words.
  expect(gist("两份都建好了。\n\n新密码：\n\nhunter2\n\n要继续吗？")).toEqual({
    line: "两份都建好了。",
    ask: "要继续吗？",
  });
  expect(gist("密码已经重置。\n\n新的是 Tiger26，可以吗？")).toEqual({ line: "", ask: "…" });
  expect(gist("验证码：\n492183 对吗？").ask).toBe("…");
  expect(lead("密码已经改好。\n登录页也更新了，可以试试。")).toBe("");
  // Words that only sound like it, and a folder in front of the colon.
  expect(lead("本轮共用 12,300 token\n编号都对得上")).toBe("本轮共用 12,300 token");
  expect(lead("Token 用量：\n- 输入 12,300\n- 输出 4,500")).toBe("Token 用量：输入 12,300；输出 4,500");
  expect(lead("清单放在 /Users/example/out/：\n- 清单.xlsx，共 24 行")).toBe(
    "清单放在 out：清单.xlsx，共 24 行",
  );
  expect(lead("I reviewed your code.\n\nThree functions can go.")).toBe("I reviewed your code.");
});
// Each line alone is harmless, and joined they are a label with its value. An alert looks at the whole.
test("a value that stands under its label is shown in a row no more than in an alert", () => {
  for (const [reply, line] of [
    ["弄好了。\n\nBasic auth：\n\n482137", ""],
    ["Key:\n\n482137", ""],
    ["482137\n\n上面是提取码。", ""],
    ["PIN 是\n\nK7Q2", ""],
    // Without a value under it a label says nothing of one.
    ["弄好了。\n\n换了一把新的 key。", "弄好了。换了一把新的 key。"],
  ])
    expect([reply, gist(reply), lead(reply, 60)]).toEqual([reply, { ask: "", line }, line]);
  const labels = [
    ...["Key:", "License key:", "激活 key：", "auth 头：", "Basic auth：", "新的 auth token：", "PIN 是"],
    ...["Your PIN is", "**Key:**", "## Key", "Credential:", "secret：", "Token：", "app key："],
  ];
  const below = [
    "上面是提取码。",
    "这是你的登录码。",
    "That is the PIN.",
    "以上是卡号后几位。",
    "记得改掉 pwd。",
  ];
  const values = ["482137", "4821", "Ab12cd34", "x7Kp2mQ9", "Tiger26x", "9f86d081", "K7Q2", "20271231"];
  const replies = values.flatMap((v) => [
    ...labels.flatMap((l) =>
      ["L\n\nV", "L\n\n`V`", "L\n\n**V**", "L\n\n- V", "弄好了。\n\nL\n\nV", "弄好了。\n\nL V"].map((way) => [
        v,
        way.replace("L", l).replace("V", v),
      ]),
    ),
    ...below.flatMap((l) =>
      ["V\n\nL", "**V**\n\nL", "已生成：\n\n- V\n- L"].map((way) => [v, way.replace("L", l).replace("V", v)]),
    ),
  ]);
  const more = replies.filter(([value, reply]) => {
    const said = gist(reply),
      alert = sealed(said);
    return (
      ((said.line + said.ask).includes(value) && !((alert.line ?? "") + (alert.ask ?? "")).includes(value)) ||
      (lead(reply).includes(value) && !outward(lead(reply), 90).includes(value))
    );
  });
  expect(more.map(([, reply]) => reply)).toEqual([]);
});
test("text planted to be slow cannot hold up the service", () => {
  const began = performance.now();
  lead(
    Array(100)
      .fill("key".repeat(380) + " secret")
      .join("\n"),
  );
  expect(performance.now() - began).toBeLessThan(1500);
  // The text of a question as well.
  const slow: string[] = [];
  for (const sign of [
    "<",
    "<a",
    "<a-",
    "<a b=",
    "</a",
    "<!--",
    "<!-",
    "-->",
    "<li>",
    "<script>",
    "&#1",
    "是",
  ])
    for (const end of ["", "a-", "<", "<!--", ">"]) {
      const html = (sign + end).repeat(80000).slice(0, 80000);
      let best = Infinity;
      for (let i = 0; i < 3 && best >= 100; i++) {
        const from = performance.now();
        explain({ html }, "x", ["a"]);
        best = Math.min(best, performance.now() - from);
      }
      if (best >= 100) slow.push(JSON.stringify(sign + end) + ": " + Math.round(best) + " ms");
    }
  expect(slow).toEqual([]);
});
test("nothing is missing from a line without a gap that shows it", () => {
  let seed = 7;
  const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    },
    one = (from: string) => from.split(" ")[Math.floor(next() * from.split(" ").length)];
  const figures =
      "45.0 52.5 12 7 1,234.5 +15.2% -3.4pp 38.7% 2.4x 1.6T 800G 2026E 2027 4Q24 Q3 H1 0.18 US$12.3 HK$512.5 ¥3.2 25bp 1.2bn",
    words =
      "EBITDA PE A H DRAM HBM3E GB300 0700.HK 600519.SH AAPL.US 收入 净利润 目标价 元 亿元 kW MWh 年 台 PCIe CoWoS-L MOIC n k 倍 光模块 user month",
    signs = "/ / / / 、 ， - ~ = = > < _>_ _<_ :_ ： （ ） ( ) × → _vs_ _|_ & + * 。 _ ** _>=_";
  const said = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "");
  let whole = 0;
  for (let n = 0; n < 6000; n++) {
    let line = one("样本 约_ 从_") + one(figures);
    for (let more = 1 + Math.floor(next() * 5); more--; )
      line += one(signs) + one(next() < 0.55 ? figures : words);
    line = line.replaceAll("_", " ");
    const shown = outward(line, 400);
    if (!shown || shown.includes("…")) continue;
    expect([line, said(shown)]).toEqual([line, said(line)]);
    whole++;
  }
  // Most of them arrive as they are.
  expect(whole).toBeGreaterThan(4500);
});
test("commands, paths, links and keys by their usual shapes are cut out", () => {
  const cases: [string, string][] = [
    ["清单在 `/Users/example/work/out/清单.xlsx`。", "清单在 清单.xlsx。"],
    ["清单在/Users/example/work/out/清单.xlsx，请看", "清单在清单.xlsx，请看"],
    ["见 ~/work/a.md 和 ../b/c.ts", "见 a.md 和 c.ts"],
    ["改了 src/session.ts 和 web/ui.ts", "改了 session.ts 和 ui.ts"],
    ["C:\\Users\\me\\x.docx 已保存", "x.docx 已保存"],
    ["跑 `bun run check` 就行", "跑 … 就行"],
    ["用 `git push --force origin main` 推送", "用 … 推送"],
    ["执行 rm -rf build && echo done，然后重试", "执行 …，然后重试"],
    ["地址是 https://a.example/reset?token=abcdef 请打开", "地址是 … 请打开"],
    ["a.example/reset?token=abcdef", ""],
    ["读/写/改 都测了，A/B 对照通过", "读/写/改 都测了，A/B 对照通过"],
    ["表格放到了项目/清单/结果.xlsx。", "表格放到了项目…结果.xlsx。"],
    ["进度 3/5，用时 1/2 小时", "进度 3/5，用时 1/2 小时"],
    ["`session.ts` 里的 **两处** 已改", "session.ts 里的 两处 已改"],
    ["密码改成了 hunter2", ""],
    ["验证码是 482913", ""],
    ["key: sk-ABCDEFGHIJKLMNOP1234", ""],
    ["AUTH_TOKEN=ab12 已设好", "AUTH_TOKEN … 已设好"],
    ["auth_token=ab12", ""],
    ["db_pwd: ab12cd34", ""],
    ["The token: 12345678", ""],
    ["$ git push origin main", ""],
    ["先跑 % make install", "先跑 …"],
    ["营收按 US$ terms 算，毛利率 38 % overall", "营收按 US$ terms 算，毛利率 38 % overall"],
    ["Go to /tmp/Project Alpha/Finance/Deals", "Go to Deals"],
    ["入口是 `/srv/data/exports/latest/`。", "入口是 latest。"],
    ["清单放在 /Users/example/Deal Room/out/，请看", "清单放在 out，请看"],
    ["用量：tokens: 12,300，比上次少", "用量：tokens: 12,300，比上次少"],
    ["跑 make all > out/log.txt", "跑 make …"],
    ["把 author 改成两位", "把 author 改成两位"],
    ["token " + made("ghp_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"), ""],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0.abc", ""],
    ["提交 abc1234 已推送", "提交 abc1234 已推送"],
    ["哈希 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 一致", "哈希 … 一致"],
    ["会话 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d 已接上", "会话 … 已接上"],
    ["隐\u202e藏\u200b字", "隐藏字"],
    ["…", ""],
  ];
  for (const [from, to] of cases) expect([from, outward(from, 100)]).toEqual([from, to]);
});

// Every secret in every position, with every kind of neighbour.
test("no generated secret survives in any position", () => {
  const secrets = [
    made("/Users/", "alice/private/plan.txt/inner"),
    "/private/tmp/alice-run/out",
    "~/alice-notes/deep/x",
    "https://alice.example/x?sig=9a8b7c6d5e4f3a2b1c0d",
    made("https://user:", "alicepw@host.example/"),
    "sk-alice0123456789abcdef",
    "AKIAALICE0123456789",
    "ghp_alice0123456789abcdefghijklmnop",
    "xoxb-alice-0123456789",
    "eyJhbGciOiJ9alice.eyJzdWIiOiIxalice",
    "alice0a1b2c3d4e5f6a7b8c9d0e1f2a3b",
    "-----BEGIN alice PRIVATE KEY-----",
    "curl -H alice https://h.example",
    "deploy --target alice --yes",
    "TOKEN=alice1",
    "client_auth: alice99x",
    "REGION=alice",
  ];
  const around = [
    ["", ""],
    ["结果在", "，请看。"],
    ["结果在 ", " 里"],
    ["（", "）"],
    ["「", "」"],
    ["**", "**"],
    ["`", "`"],
    ["- ", ""],
    ["> 1. ", "。"],
    ["[看这里](", ")"],
    ["看：", "；完"],
    ["\u200b", "\u200b"],
    ['"', '"'],
  ];
  const kept = new Set<string>();
  for (const s of secrets)
    for (const [a, b] of around) {
      const text = a + s + b;
      for (const out of [
        outward(text, 200),
        lead(text, 200),
        closing(text + "？", 200),
        sealed({ line: text, name: text, ask: text }).line ?? "",
      ])
        if (/alice/i.test(out) && !/^\W*(?:alice-run|inner|out|x)\W*$/.test(out))
          kept.add(s + " <= " + JSON.stringify(text) + " => " + out);
    }
  expect([...kept]).toEqual([]);
});

const form =
  '<form><h2>缺日期的样本怎么处理</h2><p>两份样本缺日期，<b>原始文件</b>里也查不到。</p><ul><li>剔除后，汇总表少两行</li><li>保留则日期一栏留空</li></ul><p>缺日期的两份样本，选哪一种？</p><label><input type="radio" name="p" value="drop">剔除这两份</label><label><input type="radio" name="p" value="keep" checked>保留并标注缺日期</label></form>';
test("the text around a question and the preselected option come from the call itself", () => {
  expect(explain({ html: form }, "缺日期的两份样本，选哪一种？", ["剔除这两份", "保留并标注缺日期"])).toEqual(
    {
      why: "缺日期的样本怎么处理\n两份样本缺日期，原始文件里也查不到。\n· 剔除后，汇总表少两行\n· 保留则日期一栏留空",
      pick: 1,
    },
  );
  const two =
    '<form><fieldset><legend>一、范围</legend><p>先定范围。</p><label><input type=radio name=a value=1 checked> 全部</label><label><input type=radio name=a value=2> 最近一周</label></fieldset><fieldset><legend>二、格式</legend><p>表格方便核对 &amp; 筛选。</p><p>用什么格式？</p><select name="b"><option value=x>表格</option><option value=y selected>文档</option></select><p>两种都能再改。</p></fieldset></form>';
  expect(explain({ html: two }, "先定范围。", ["全部", "最近一周"])).toEqual({ why: "一、范围", pick: 0 });
  expect(explain({ html: two }, "用什么格式？", ["表格", "文档"])).toEqual({
    why: "二、格式\n表格方便核对 & 筛选。\n两种都能再改。",
    pick: 1,
  });
  // Two questions with the same answers. Each has its own preselected one.
  const yesNo = (name: string, title: string, yes: boolean) =>
    `<fieldset><p>${title}</p><label><input type=radio name=${name} value=1${yes ? " checked" : ""}> 是</label><label><input type=radio name=${name} value=2${yes ? "" : " checked"}> 否</label></fieldset>`;
  const same = "<form>" + yesNo("a", "现在发布？", false) + yesNo("b", "留一份备份？", true) + "</form>";
  expect(explain({ html: same }, "现在发布？", ["是", "否"]).pick).toBe(1);
  expect(explain({ html: same }, "留一份备份？", ["是", "否"]).pick).toBe(0);
  const open =
    "<form>" +
    yesNo("a", "现在发布？", false).replace(" checked", "") +
    yesNo("b", "留一份备份？", true) +
    "</form>";
  expect(explain({ html: open }, "现在发布？", ["是", "否"]).pick).toBeUndefined();
  expect(explain({ html: '<form><p>写一个标题</p><input name="t"></form>' }, "写一个标题", [])).toEqual({});
  expect(
    explain({ html: "<form><p>选一个</p><label><input type=radio name=q> 甲</label></form>" }, "选一个", [
      "甲",
    ]),
  ).toEqual({});
  expect(
    explain(
      { questions: [{ question: "选哪个", options: [{ label: "甲" }, { label: "乙" }], recommended: 1 }] },
      "选哪个",
      ["甲", "乙"],
    ),
  ).toEqual({ pick: 1 });
  for (const bad of [
    null,
    undefined,
    4,
    "x",
    {},
    { html: 3 },
    { html: "<form" },
    { html: "<script>alert(1)</script>" },
  ])
    expect(explain(bad, "选哪个", ["甲"]).pick).toBeUndefined();
});

test("provider errors become plain reasons", () => {
  const cases: [string, string][] = [
    ["401 Your login has expired. Please sign in again. (type=authentication_error)", "login"],
    ["429 You have hit your usage limit. Resets in 3 hours. retry-after-ms=14010000", "quota"],
    ["529 Overloaded (type=overloaded_error)", "busy"],
    ["429 Too many requests retry-after-ms=20000", "busy"],
    ["429 rate_limit_error: exceeds your account's rate limit retry-after-ms=9000000", "quota"],
    ["fetch failed: ECONNRESET", "network"],
    ["400 This model's maximum context length is 65536 tokens.", "context"],
    ["something odd", "other"],
  ];
  for (const [text, kind] of cases) expect([text, trouble(text).kind]).toEqual([text, kind]);
  expect(trouble("429 usage limit retry-after-ms=10800000", 1000).until).toBe(10801000);
});

test("a list with nothing open shows no step, and a second turn drops the old sentence", () => {
  const b = new Brief();
  const todo = (tasks: [string, string][], op = "done") =>
    b.entry(
      {
        id: "x",
        parentId: null,
        timestamp: "",
        type: "message",
        message: {
          role: "toolResult",
          toolName: "todo",
          toolCallId: "t",
          content: [],
          isError: false,
          timestamp: 0,
          details: { op, phases: [{ tasks: tasks.map(([content, status]) => ({ content, status })) }] },
        },
      },
      1,
    );
  todo([
    ["核对编号", "completed"],
    ["整理清单", "in_progress"],
    ["不做了", "abandoned"],
    ["汇总", "pending"],
  ]);
  expect(b.view(true)?.step).toEqual({ n: 2, of: 3, text: "整理清单" });
  todo([
    ["核对编号", "completed"],
    ["整理清单", "pending"],
  ]);
  expect(b.view(true)?.step).toEqual({ n: 2, of: 2, text: "整理清单" });
  expect(b.view(false)).toBeUndefined();
  todo([["核对编号", "completed"]]);
  expect(b.view(true)).toBeUndefined();
});

const noop = () => {};
function native(entries: any[], streaming = true) {
  const id = crypto.randomUUID();
  const s = new Session("核对", "control", id, noop, noop, noop, false, {
    macKey: "abcdef12-1234",
    project: "demo",
  });
  s.receive({
    t: "welcome",
    proto: COLLAB_PROTO,
    header: { type: "session", id, cwd: "", timestamp: "", title: "Example" },
    entryCount: entries.length,
    state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: streaming },
    agents: [],
    readOnly: false,
  } as any);
  s.receive({ t: "snapshot-chunk", final: true, entries } as any);
  return s;
}
const entry = (id: string, message: object) =>
  ({
    id,
    parentId: null,
    timestamp: new Date(Date.UTC(2026, 11, 28, 1, 0, Number(id))).toISOString(),
    type: "message",
    message: { timestamp: 0, ...message },
  }) as any;
const call = (id: string, name: string, args: object, text: string) =>
  entry(id, {
    role: "assistant",
    stopReason: "toolUse",
    content: [
      { type: "text", text },
      { type: "toolCall", id: name + id, name, arguments: args },
    ],
  });
const list = (id: string, ...tasks: [string, string][]) =>
  entry(id, {
    role: "toolResult",
    toolName: "todo",
    toolCallId: "todo" + id,
    content: [],
    isError: false,
    details: { op: "init", phases: [{ tasks: tasks.map(([content, status]) => ({ content, status })) }] },
  });

test("a phone that joins late sees the step, the note and the call from history", () => {
  const s = native([
    entry("1", { role: "user", content: "核对样本" }),
    call("2", "todo", { op: "init", i: "Plan the work" }, "先列步骤。"),
    list("3", ["核对编号", "completed"], ["整理清单", "in_progress"]),
    call("4", "bash", { command: "echo SECRET", i: "Collecting exceptions" }, "正在对照原始文件。"),
  ]);
  const now = s.snapshot().now;
  expect(now?.step).toEqual({ n: 2, of: 2, text: "整理清单" });
  expect(now?.doing).toBe("Collecting exceptions");
  expect(now?.said?.text).toBe("正在对照原始文件。");
  expect(JSON.stringify([s.snapshot(), s.say("progress", 0)])).not.toContain("SECRET");
  expect(s.say("progress", 0)).toEqual({
    step: { n: 2, of: 2, text: "整理清单" },
    line: "正在对照原始文件。",
  });
});

test("an open list from an earlier request does not describe the current one", () => {
  const s = native([
    entry("1", { role: "user", content: "写周报" }),
    list("2", ["收集材料", "completed"], ["写稿", "in_progress"], ["校对", "pending"]),
    entry("3", { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "先停在这里。" }] }),
    entry("4", { role: "user", content: "服务器为什么慢？" }),
    call("5", "bash", { command: "top", i: "Reading the load" }, ""),
  ]);
  expect(s.snapshot().now).toEqual({ doing: "Reading the load" });
  expect(s.say("progress", 0)).toEqual({ line: "Reading the load" });
  expect(s.say("stopped", 0)).toEqual({});
  // Looking at the list, or failing to change it, is not touching it.
  const view = list("6", ["收集材料", "completed"], ["写稿", "in_progress"]);
  view.message.details.op = "view";
  const refused = list("7", ["收集材料", "completed"], ["写稿", "in_progress"]);
  refused.message.isError = true;
  for (const e of [view, refused]) s.receive({ t: "entry", entry: e } as any);
  expect(s.say("stopped", 0)).toEqual({});
  // Touched for this request, the list counts again.
  s.receive({
    t: "entry",
    entry: list("8", ["收集材料", "completed"], ["写稿", "completed"], ["校对", "in_progress"]),
  } as any);
  expect(s.say("progress", 0)).toEqual({ step: { n: 3, of: 3, text: "校对" }, line: "" });
});

test("while OMP waits for a command, a progress alert carries what the agent said last", () => {
  const s = native([
    entry("1", { role: "user", content: "跑一遍测试" }),
    call("2", "bash", { command: "make test", i: "Running the tests" }, "先看一下目录。"),
    entry("3", {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "测试在后台跑，跑完我来汇报。" }],
    }),
  ]);
  expect(s.say("progress", 0)).toEqual({ line: "测试在后台跑，跑完我来汇报。" });
});

test("a recovery time belongs to the quota notice only", () => {
  const s = native([], false);
  const end = (id: string, stopReason: string, errorMessage?: string) =>
    s.receive({
      t: "entry",
      entry: entry(id, { role: "assistant", stopReason, errorMessage, content: [] }),
    } as any);
  end("1", "error", "429 You have hit your usage limit. retry-after-ms=10800000");
  expect(s.snapshot().notice).toStartWith("模型额度");
  expect(s.snapshot().until).toBeGreaterThan(Date.now() + 10000000);
  end("2", "aborted");
  expect([s.snapshot().notice, s.snapshot().until]).toEqual(["本轮已停止。", undefined]);
});

test("a failure says in the session what the alert says, and where the next step is taken", () => {
  // The model's own words for it, the notice in a shared session, and in an isolated one.
  const cases: [Reason, string, string, string?][] = [
    ["login", "401 login has expired", "模型登录失效，请到 Mac 上重新登录。"],
    [
      "quota",
      "429 usage limit reached",
      "模型额度用完了，可以到 Mac 上换一个已登录的模型。",
      "模型额度用完了，可以用 /model 换一个已登录的模型。",
    ],
    ["busy", "529 overloaded", "模型服务繁忙，多次重试没成功，可以稍后再发一次。"],
    ["network", "fetch failed", "Mac 连不上模型，请检查 Mac 的网络。"],
    [
      "context",
      "prompt is too long",
      "对话太长，模型收不下，请到 Mac 上压缩上下文，或开新会话。",
      "对话太长，模型收不下，请用 /compact 压缩上下文，或开新会话。",
    ],
    ["other", "something odd", "OMP 没能完成这一轮，可以用 /session 查看模型和会话状态。"],
  ];
  for (const [kind, error, shared, isolated = shared] of cases)
    for (const [where, notice] of [
      ["share", shared],
      ["workspace", isolated],
    ] as const) {
      const s = new Session("核对", "control", crypto.randomUUID(), noop, noop, noop);
      s.initManaged({ kind: where, short: "abcdef12" });
      s.receive({ t: "event", event: { type: "agent_start" } } as any);
      const m = { role: "assistant", stopReason: "error", errorMessage: error, content: [] };
      s.receive({ t: "entry", entry: entry("1", m) } as any);
      s.receive({ t: "event", event: { type: "agent_end", isTerminal: true } } as any);
      expect([kind, where, s.snapshot().notice]).toEqual([kind, where, notice]);
      s.failed(error);
      expect([kind, where, s.snapshot().notice]).toEqual([kind, where, notice]);
      expect([notice, Object.hasOwn(english, notice)]).toEqual([notice, true]);
    }
  for (const text of Object.values(troubleText)) expect(text).not.toMatch(/\/(?:compact|model)/);
  // The time belongs to a used-up quota, wherever it is.
  for (const kind of ["share", "workspace"] as const) {
    const s = new Session("核对", "control", crypto.randomUUID(), noop, noop, noop);
    s.initManaged({ kind, short: "abcdef12" });
    s.failed("429 usage limit retry-after-ms=10800000");
    expect(s.snapshot().until).toBeGreaterThan(Date.now() + 10000000);
    s.failed("529 overloaded");
    expect(s.snapshot().until).toBeUndefined();
  }
});

test("a name that Pocket made up never reaches an alert", () => {
  const cases: [string, string][] = [
    ["Mac 01a2b6", ""],
    ["Mac 01a2b6 · demo", "demo"],
    ["Pocket 4f2a", ""],
    ["WSL2 01A2B6 · 样本 · 核对", "样本 · 核对"],
    ["Linux 01a2b6", ""],
    ["样本核对", "样本核对"],
    ["demo · Mac 01a2b6", "demo · Mac 01a2b6"],
    ["Mac 01a2b", "Mac 01a2b"],
    ["Pocket 4f2a 的说明", "Pocket 4f2a 的说明"],
    ["", ""],
  ];
  for (const [from, to] of cases) expect([from, spokenTitle(from)]).toEqual([from, to]);
  expect(autoAlias.test("Mac 01a2b6 · demo")).toBeTrue();
  expect(autoAlias.test("样本核对")).toBeFalse();
  // Inside the app such a session keeps its number, unless OMP has named it.
  expect(displayTitle(undefined, "Mac 01a2b6")).toBe("Mac 01a2b6");
  expect(displayTitle({ auto: "样本核对" } as any, "Mac 01a2b6")).toBe("样本核对");
});

test("a conversation the model refuses is a failure, unless OMP shortens it and goes on", () => {
  // As OMP 19.8.15 sends them: a way to shorten that does not work is followed by the next one.
  const no = { willRetry: false, skipped: true },
    yes = { willRetry: true };
  for (const [ends, notice] of [
    [[no], "对话太长"],
    [[no, no], "对话太长"],
    [[yes], ""],
    [[no, no, yes], ""],
    [[{ willRetry: false, aborted: true }], ""],
  ] as const) {
    const s = native([], false),
      tell = (event: object) => s.receive({ t: "event", event } as any);
    tell({ type: "agent_start" });
    for (const end of ends) {
      tell({ type: "auto_compaction_start", reason: "overflow", action: "shake" });
      tell({ type: "auto_compaction_end", action: "shake", aborted: false, ...end });
      expect([ends, s.taskState.result]).toEqual([ends, undefined]);
    }
    if (ends.at(-1) === yes) {
      tell({ type: "agent_end", isTerminal: false });
      tell({ type: "agent_start" });
      s.receive({
        t: "entry",
        entry: entry("9", {
          role: "assistant",
          stopReason: "stop",
          content: [{ type: "text", text: "好了。" }],
        }),
      } as any);
    }
    tell({ type: "agent_end", isTerminal: true });
    expect([ends, s.snapshot().notice.slice(0, 4)]).toEqual([ends, notice]);
    expect(s.taskState.result).toBe(notice ? "failed" : undefined);
    if (notice) expect(s.say("failed", 0).why).toBe("context");
  }
  // Routine upkeep that frees little is not a failure.
  const s = native([], false);
  s.receive({ t: "event", event: { type: "agent_start" } } as any);
  s.receive({
    t: "event",
    event: { type: "auto_compaction_start", reason: "threshold", action: "x" },
  } as any);
  s.receive({ t: "event", event: { type: "auto_compaction_end", aborted: false, willRetry: false } } as any);
  expect(s.snapshot().notice).toBe("");
});

test("a model that only sends empty replies has not finished the task", () => {
  const s = native([], false),
    tell = (event: object) => s.receive({ t: "event", event } as any),
    reply = (id: string, text: string) =>
      s.receive({
        t: "entry",
        entry: entry(id, { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }),
      } as any);
  const gaveUp = {
    type: "auto_retry_end",
    success: false,
    attempt: 3,
    finalError: "Assistant returned empty stop after retry cap; try switching models",
  };
  tell({ type: "agent_start" });
  reply("1", "测试在后台跑，跑完我来汇报。");
  tell({ type: "agent_end", isTerminal: false, awaitingAsyncWork: true });
  tell({ type: "agent_start" });
  reply("2", "");
  tell(gaveUp);
  tell({ type: "agent_end", isTerminal: true });
  expect(s.taskState.result).toBe("failed");
  expect(s.say("failed", 0)).toEqual({ why: "other", until: undefined });
  // An answer after all is an answer.
  tell({ type: "agent_start" });
  reply("3", "");
  tell(gaveUp);
  reply("4", "都通过了。");
  tell({ type: "agent_end", isTerminal: true });
  expect(s.taskState.result).toBeUndefined();
  expect(s.say("finished", 0).line).toBe("都通过了。");
});

test("an isolated session says what it does and how it ended", () => {
  const s = native([], false);
  // The bridge without its process: only the packets that OMP would send.
  const rpc = Object.assign(Object.create(RPC.prototype), {
    session: s,
    jobs: new Map(),
    activity: new Map(),
    people: new Map(),
    refresh: async () => {},
    verified: true,
  });
  const say = (stopReason: string, text: string, errorMessage?: string) =>
    rpc.receive({
      type: "message_end",
      message: { role: "assistant", stopReason, errorMessage, content: [{ type: "text", text }] },
    });
  rpc.receive({ type: "agent_start" });
  say("toolUse", "先核对编号。");
  rpc.receive({
    type: "tool_execution_start",
    toolCallId: "a",
    toolName: "bash",
    intent: "Checking ids",
    args: { command: "SECRET" },
  });
  expect(s.snapshot().now).toMatchObject({ doing: "Checking ids", said: { text: "先核对编号。" } });
  say("stop", "**编号都对上了。**");
  expect(s.say("finished", 0)).toEqual({ line: "编号都对上了。", ask: "" });
  say("error", "", "401 login has expired");
  expect([s.snapshot().notice.slice(0, 4), s.say("failed", 0).why]).toEqual(["模型登录", "login"]);
  // What it says next is a result of its own, however short.
  say("stop", "好了。");
  expect(s.say("finished", 0)).toEqual({ line: "好了。", ask: "" });
  // A question at the end waits for the owner here too.
  say("stop", "名单也对过了，要现在发出去吗？");
  rpc.receive({ type: "agent_end" });
  expect([s.asks, s.snapshot().asks]).toEqual([true, true]);
  rpc.receive({ type: "agent_start" });
  rpc.receive({ type: "message_end", message: { role: "user", content: "先不发" } });
  expect([s.asks, s.snapshot().asks]).toEqual([false, undefined]);
  // Clearing the conversation from the phone takes its question along.
  say("stop", "先放着了。还要改名单吗？");
  rpc.receive({ type: "agent_end" });
  expect(s.asks).toBeTrue();
  s.clearLines();
  expect([s.asks, s.snapshot().asks, s.snapshot().rows]).toEqual([false, undefined, []]);
  expect(JSON.stringify(s.snapshot())).not.toContain("SECRET");
});

test("an approval names the tool and the purpose, never the command", () => {
  const s = native([call("1", "bash", { command: "echo SECRET", i: "Comparing two exports" }, "")]);
  s.receive({
    t: "ui-request",
    request: {
      reqId: 7,
      kind: "select",
      approval: true,
      title: "Allow tool: bash\nCommand: echo SECRET",
      options: ["Approve", "Deny"],
    },
  } as any);
  expect(s.snapshot().now?.approve).toEqual({ tool: "bash", doing: "Comparing two exports" });
  expect(s.say("waiting", 0)).toEqual({ tool: "bash", line: "Comparing two exports" });
  expect(JSON.stringify([s.snapshot(), s.runLog()])).not.toContain("SECRET");
  s.receive({ t: "ui-request-end", reqId: 7 } as any);
  expect(s.snapshot().now?.approve).toBeUndefined();
});

// One message with several calls, and what OMP then asks for them.
type Call = [name: string, args: { [name: string]: unknown; i?: string }];
function together(...calls: Call[]) {
  const content = calls.map(([name, args], n) => ({ type: "toolCall", id: "c" + n, name, arguments: args }));
  const s = native([entry("1", { role: "assistant", stopReason: "toolUse", content })]);
  for (const [n, [toolName, args]] of calls.entries())
    s.receive({
      t: "event",
      event: { type: "tool_execution_start", toolCallId: "c" + n, toolName, args: {}, intent: args.i },
    } as any);
  let reqId = 0;
  const ask = (request: object) =>
    s.receive({ t: "ui-request", request: { reqId: ++reqId, kind: "select", ...request } } as any);
  return {
    s,
    approval: (title: string) => ask({ approval: true, title, options: ["Approve", "Deny"] }),
    asks: (title: string, options: string[]) => ask({ title, options, selectionMarker: "radio" }),
    ends: (id: number) => s.receive({ t: "ui-request-end", reqId: id } as any),
    now: () => s.snapshot().now?.approve,
    why: () => s.readQuestion(s.snapshot().question!.id).why,
  };
}

test("an approval gives the reason of its own command, or none", () => {
  const drop: Call = ["bash", { command: "rm -r out", i: "删掉旧的导出目录" }],
    look: Call = ["bash", { command: "ls", i: "列出现有文件" }];
  for (const calls of [
    [drop, look],
    [look, drop],
  ]) {
    const t = together(...calls);
    t.approval("Allow tool: bash\nCommand: rm -r out");
    expect(t.now()).toEqual({ tool: "bash", doing: "删掉旧的导出目录" });
    expect(t.s.say("waiting", 0)).toEqual({ tool: "bash", line: "删掉旧的导出目录" });
    // The next one waits behind it, and then has a reason of its own.
    t.approval("Allow tool: bash\nReason: Prompt required by bash pattern: ls\nCommand: ls");
    expect(t.now()?.doing).toBe("删掉旧的导出目录");
    t.ends(1);
    expect(t.now()).toEqual({ tool: "bash", doing: "列出现有文件" });
    t.ends(2);
    expect(t.now()).toBeUndefined();
  }
  const long = "python3 report.py --all " + "x".repeat(3000),
    chain = 'cd out && rm -r "a b" && ls';
  const cases: [title: string, doing: string | undefined, ...calls: Call[]][] = [
    // Whatever else is in the message, such as a file that is read beside it.
    ["Command: rm -r out", "删掉旧的导出目录", drop, ["read", { path: "README.md", i: "看一眼说明文件" }]],
    // OMP shortens a long command and lists the parts of a chain.
    [
      `Command: ${long.slice(0, 2000)}[…${long.length - 2000}ch elided…]`,
      "出报告",
      ["bash", { command: long, i: "出报告" }],
      look,
    ],
    [
      'Command:\n  ✓ cd out (allowed: cd *)\n  ? rm -r "a b" (prompt: rm *)\n  ? ls (requires approval)',
      "收拾一下",
      look,
      ["bash", { command: chain, i: "收拾一下" }],
    ],
    [
      "Command: cat <<A\nrm -r out\nA",
      "写一段",
      drop,
      ["bash", { command: "cat <<A\nrm -r out\nA", i: "写一段" }],
    ],
    ["Command: ls\npwd", undefined, drop, look],
    // A helper may ask as well. Its command is in no message of this session.
    ["Command: make tools", undefined, look],
    ["Command: ls", undefined, ["bash", { command: "make && ls", i: "编译" }]],
    ["Command:\n  ? ls (requires approval)", undefined, ["bash", { command: "make && ls", i: "编译" }]],
    ["Command: ls", undefined, look, look],
    // Other tools name the file, the pattern or all they were given.
    [
      "Path: out/b.md",
      "改第二份",
      ["write", { path: "out/a.md", i: "改第一份" }],
      ["write", { path: "out/b.md", i: "改第二份" }],
    ],
    [
      "File: b.md",
      "改第二份",
      ["write", { input: "[a.md#1]", i: "改第一份" }],
      ["write", { input: "[b.md#1]", i: "改第二份" }],
    ],
    [
      'Arguments:\n{\n  "to": "b",\n  "n": 2\n}',
      "发第二份",
      ["write", { to: "a", n: 1, i: "发第一份" }],
      ["write", { to: "b", n: 2, i: "发第二份" }],
    ],
    // Code stands on the lines below its label. The language alone tells nothing.
    [
      "Language: python\nCode:\nprint(1)\nprint(2)",
      "算第二个",
      ["eval", { language: "python", code: "print(1)", i: "算第一个" }],
      ["eval", { language: "python", code: "print(1)\nprint(2)", i: "算第二个" }],
    ],
    [
      "Language: python\nCode:\nprint(3)",
      undefined,
      ["eval", { language: "python", code: "print(1)", i: "算" }],
    ],
    ["", "只有一个", ["write", { i: "只有一个" }]],
    ["", undefined, ["write", { i: "两个" }], ["write", { i: "中的哪个" }]],
  ];
  for (const [title, doing, ...calls] of cases) {
    const t = together(...calls),
      tool = calls.find(([name]) => name !== "read")![0];
    t.approval(["Allow tool: " + tool, title].filter(Boolean).join("\n"));
    expect([title.slice(0, 60), t.now()]).toEqual([
      title.slice(0, 60),
      { tool, ...(doing ? { doing } : {}) },
    ]);
  }
});

test("a question takes the text and the suggestion of its own call, or none", () => {
  const html = (title: string, before: string, on = -1) =>
    `<form><p>${before}</p><fieldset><legend>${title}</legend>` +
    ["是", "否"]
      .map((c, i) => `<label><input type=radio name=f${i === on ? " checked" : ""}>${c}</label>`)
      .join("") +
    "</fieldset></form>";
  const calls: Call[] = [
    ["ask", { html: html("要删掉旧的导出目录吗？", "目录有 2 GB。") }],
    ["ask", { html: html("要保留日志吗？", "日志很小。", 0) }],
  ];
  for (const order of [calls, calls.toReversed()]) {
    const t = together(...order);
    t.asks("要删掉旧的导出目录吗？", ["是", "否"]);
    expect(t.s.say("waiting", 0)).toEqual({ open: true, ask: "要删掉旧的导出目录吗？" });
    expect(t.why()).toBe("目录有 2 GB。");
    t.ends(1);
    t.asks("要保留日志吗？", ["是", "否"]);
    expect(t.s.say("waiting", 0)).toEqual({ open: true, ask: "要保留日志吗？", pick: "是" });
    expect(t.why()).toBe("日志很小。");
    // In words of its own, so it could belong to either.
    t.ends(2);
    t.asks("第三个问题？", ["是", "否"]);
    expect(t.s.say("waiting", 0)).toEqual({ open: true, ask: "第三个问题？" });
    expect(t.why()).toBeUndefined();
  }
  // Neither can a form with two questions tell which one an unknown title is.
  const two = html("甲？", "", 0) + html("乙？", "", 1).replaceAll("name=f", "name=g");
  expect(explain({ html: two }, "丙？", ["是", "否"])).toEqual({});
  expect(explain({ html: html("甲？", "只有这一个。", 0) }, "丙？", ["是", "否"])).toEqual({
    why: "只有这一个。\n甲？",
    pick: 0,
  });
});

test("there is news exactly when a progress alert would read differently", () => {
  const b = new Brief();
  const steps: [string, () => void][] = [
    ["first call", () => b.entry(call("1", "bash", { i: "Reading files" }, ""), 1)],
    ["same call again", () => b.entry(call("2", "bash", { i: "Reading files" }, ""), 2)],
    ["another call", () => b.entry(call("3", "bash", { i: "Comparing totals" }, ""), 3)],
    ["a list", () => b.entry(list("4", ["甲", "in_progress"], ["乙", "pending"]), 4)],
    ["a call under a list", () => b.entry(call("5", "bash", { i: "Sorting" }, ""), 5)],
    ["a sentence", () => b.entry(call("6", "bash", { i: "Sorting" }, "两边对上了。"), 6)],
    ["the same sentence", () => b.entry(call("7", "bash", { i: "Sorting" }, "**两边对上了。**"), 7)],
    ["next step", () => b.entry(list("8", ["甲", "completed"], ["乙", "in_progress"]), 8)],
  ];
  const long = new Brief();
  long.entry(call("1", "bash", {}, "这一句是过程说明。".repeat(400)), 1);
  expect([...long.view(true)!.said!.text].length).toBeLessThanOrEqual(600);
  let mark = b.mark,
    said = JSON.stringify(sealed(b.say("progress", 0)));
  const news: string[] = [];
  for (const [name, act] of steps) {
    act();
    const next = JSON.stringify(sealed(b.say("progress", 0)));
    expect([name, b.mark !== mark]).toEqual([name, next !== said]);
    if (b.mark !== mark) news.push(name);
    mark = b.mark;
    said = next;
  }
  expect(news).toEqual(["first call", "another call", "a list", "a sentence", "next step"]);
});

test("the filter stays fast on the longest text it may see", () => {
  const worst = [
    "word ".repeat(1200),
    "a/".repeat(3000),
    "`".repeat(6000),
    "[".repeat(6000),
    "*a ".repeat(2000),
    "<a".repeat(3000),
    "a-".repeat(3000),
    "字/".repeat(3000),
    "--a ".repeat(1500),
    "&a=".repeat(2000),
    "$(".repeat(3000),
    "a.".repeat(3000),
  ];
  for (const text of worst) {
    const start = performance.now();
    outward(text, 90);
    lead(text.repeat(6));
    expect([text.slice(0, 6), performance.now() - start < 400]).toEqual([text.slice(0, 6), true]);
  }
});

test("a Linux home folder without a file name is left out", () => {
  expect(outward("看 /root/ 里的内容", 80)).toBe("");
});
