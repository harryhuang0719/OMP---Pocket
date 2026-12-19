import { test, expect } from "bun:test";
import { blocks } from "../web/prose.ts";
import { groupedSkills } from "../web/quick-skills.ts";
import { createLookup, skillRows, skillCompletion } from "../web/skills.ts";
import { skillRequest, skillEcho, parseLine, type SkillDirectory } from "../src/commands.ts";

test("Markdown tables keep numbers, escaped separators, inline code and following prose", () => {
  const sample = [
    "**核对**",
    "",
    "| 项目 | 数值 | 比例 |",
    "|:---|---:|:---:|",
    "| a\\|b | 12 | 11% |",
    "| `x|y` | 42 | 39% |",
    "合计 54",
  ].join("\r\n");
  expect(blocks(sample)).toEqual([
    { kind: "paragraph", text: "**核对**" },
    {
      kind: "grid",
      header: ["项目", "数值", "比例"],
      align: ["left", "right", "center"],
      rows: [
        ["a|b", "12", "11%"],
        ["`x|y`", "42", "39%"],
      ],
    },
    { kind: "paragraph", text: "合计 54" },
  ]);
  expect(blocks("a|b\n---|---\n1|2\n3|4|5")).toEqual([
    { kind: "grid", header: ["a", "b"], align: ["", ""], rows: [["1", "2"]] },
    { kind: "paragraph", text: "3|4|5" },
  ]);
});
test("unrelated pipes, malformed dividers and code-like lines stay visible", () => {
  for (const s of [
    "a | b\nc | d",
    "x|y|z\n---|---\n1|2",
    "a|b\n-1|-2",
    "git log | head",
    "||| \n|||",
    "a | b\n---\n\nq",
  ]) {
    expect(blocks(s).some((b) => b.kind === "grid")).toBeFalse();
  }
  const far = "a|".repeat(80) + "b\n" + "---|".repeat(80) + "---";
  expect(blocks(far)).toEqual([{ kind: "paragraph", text: far }]);
});
test("paragraphs, lists and headings keep intentional newlines and ordered values", () => {
  expect(blocks("## 标题\n第一行\n第二行\n\n- 项目 A\n- 项目 B\n2. 第二\n4. 第四\n> 引用\n> 补充")).toEqual([
    { kind: "title", text: "标题" },
    { kind: "paragraph", text: "第一行\n第二行" },
    { kind: "list", items: [{ text: "项目 A" }, { text: "项目 B" }] },
    {
      kind: "list",
      items: [
        { text: "第二", number: 2 },
        { text: "第四", number: 4 },
      ],
    },
    { kind: "quote", text: "引用\n补充" },
  ]);
});
test("skills use exact installed names, recently used first and no synthetic results", () => {
  const names = ["abc", "code-review-tests", "project-notes", "code-review", "agents/Example", "apple"];
  const sorted = (s: string) =>
    skillRows(names, s, ["unknown", "apple", "code-review-tests"]).map((v) => v.name);
  expect(sorted("")).toEqual([
    "apple",
    "code-review-tests",
    "abc",
    "project-notes",
    "code-review",
    "agents/Example",
  ]);
  expect(sorted("code-review")).toEqual(["code-review", "code-review-tests"]);
  expect(sorted("项目笔记")).toEqual(["project-notes"]);
  expect(sorted("project_notes")).toEqual(["project-notes"]);
  expect(sorted("Pull request")).toEqual(["code-review"]);
  expect(sorted("example")).toEqual(["agents/Example"]);
  expect(sorted("unknown")).toEqual([]);
  expect(parseLine("/skill:agents/Example Hello")?.args).toBe("agents/Example Hello");
});
test("skill selection neither overwrites commands nor loses unsent text", () => {
  for (const value of ["/new 工作", "/mac 123", "!cmd", "^echo", "$cmd", "／context"])
    expect(skillCompletion("abc", value)).toBeUndefined();
  for (const value of ["", "/skill sam", "/skill:abc", "／skill old "])
    expect(skillCompletion("project-notes", value)).toBe("/skill project-notes ");
  for (const value of [
    "草稿\n第二行",
    "/skill abc 草稿\n第二行",
    "/skill code-review 草稿\n第二行",
    "/skill:old 草稿\n第二行",
  ])
    expect(skillCompletion("abc", value)).toBe("/skill abc 草稿\n第二行");
});
test("only the exact Pocket skill wrapper gets compacted and can be recalled as a command", () => {
  const msg = skillRequest("skill", "code-review 核对\n目录")!;
  expect(skillEcho(msg.text)).toEqual({
    skill: "code-review",
    task: "核对\n目录",
    command: "/skill code-review 核对\n目录",
  });
  expect(skillEcho(msg.text.replace("权限", "其他内容"))).toBeUndefined();
  expect(skillEcho("plain skill://code-review")).toBeUndefined();
  expect(skillEcho("quoted " + msg.text)).toBeUndefined();
});
test("lookup deduplicates requests, clears on account switch, and retries after a failure", async () => {
  const ids: string[] = [];
  const load = async (room: string): Promise<SkillDirectory> => {
    ids.push(room);
    if (ids.length === 1) throw Error("unavailable");
    return { skills: [room], servers: [], commands: [] };
  };
  const client = createLookup(load);
  const a = client.read("one");
  expect(client.read("one")).toBe(a);
  await expect(a).rejects.toThrow("unavailable");
  const good = client.read("one");
  expect((await good).skills).toEqual(["one"]);
  expect(client.read("one")).toBe(good);
  expect((await client.read("two")).skills).toEqual(["two"]);
  client.clear();
  await client.read("two");
  expect(ids).toEqual(["one", "one", "two", "two"]);
  await client.read("two", true);
  expect(ids).toEqual(["one", "one", "two", "two", "two"]);
});
test("one late failure cannot evict a different room's lookup", async () => {
  let fail: (e: Error) => void = () => {};
  const client = createLookup((room) =>
    room === "old"
      ? new Promise((_, reject) => (fail = reject))
      : Promise.resolve({ skills: [], servers: [], commands: [] }),
  );
  const stale = client.read("old"),
    fresh = client.read("new");
  fail(Error("expired"));
  await expect(stale).rejects.toThrow("expired");
  expect(client.read("new")).toBe(fresh);
});

test("quick skills group only installed names, respect order, and avoid repeating recent favorites", () => {
  const names = ["team-doc", "team-sheets", "code-review", "project-notes", "impeccable", "a-test"];
  const filter = (q = "") =>
    groupedSkills(
      names,
      ["impeccable", "stale", "code-review"],
      ["code-review", "project-notes", "old"],
      q,
    ).map((g) => g.rows.map((r) => r.name));
  expect(filter()).toEqual([
    ["impeccable", "code-review"],
    ["project-notes"],
    ["team-doc", "team-sheets", "a-test"],
  ]);
  expect(filter("团队")).toEqual([["team-doc", "team-sheets"]]);
  expect(filter("项目笔记")).toEqual([["project-notes"]]);
  expect(filter("fictional-tool")).toEqual([[]]);
  expect(filter("stale")).toEqual([[]]);
  expect(groupedSkills([], [], [])).toEqual([]);
});

import { cellHighlight, column, quote, lineHighlight } from "../web/quote.ts";
import { railOrder } from "../web/rail.ts";

test("quotes cite physical spreadsheet rows, column letters and logical lines", () => {
  expect(column(0)).toBe("A");
  expect(column(25)).toBe("Z");
  expect(column(26)).toBe("AA");
  const sheet = {
    name: "指标",
    rows: [
      ["A", ""],
      ["25", "6"],
    ],
    rowIds: [3, 61],
    clipped: false,
  };
  const h = cellHighlight(sheet, { row: 1, col: 1 }, { row: 0, col: 0 });
  expect(h.where).toBe("工作表「指标」 A3:B61");
  expect(h.excerpt).toBe("A | （空）\n25 | 6");
  expect(quote("分析.xlsx", h)).toContain("> 25 | 6");
  const code = "source\n  /new\n$code\nend";
  expect(lineHighlight(code, 2, 3)).toEqual({ where: "第 2–3 行", excerpt: "  /new\n$code" });
  for (const [a, b] of [
    [-1, 1],
    [0, 1],
    [1.5, 2],
    [3, 2],
    [1, 5],
  ])
    expect(lineHighlight(code, a, b)).toBeUndefined();
  const excerpt = quote("draft\nfile", {
    where: "第 2 页",
    excerpt: "/new\n\u0001run\n" + "示例".repeat(500),
  });
  expect(excerpt).toStartWith("【引用 · draft file · 第 2 页】\n> /new\n> run");
  expect(excerpt).toEndWith("…");
});
test("custom controls are an allowlist, cannot hide the menu or feed CSS into the page", () => {
  const rows = [
    "dockSkills",
    "dockCopy",
    "findBtn",
    "dockCommand",
    "dockMac",
    "dockTasks",
    "create",
    "refToggle",
  ].map((id) => ({ id, show: true }));
  expect(railOrder(rows)).toEqual(rows);
  const withBookmarks = [...rows, { id: "dockBooks", show: false }];
  expect(railOrder(withBookmarks)).toEqual(withBookmarks);
  expect(railOrder(withBookmarks.slice(1))).toBeUndefined();
  expect(railOrder([...rows, { id: "dockTasks", show: false }])).toBeUndefined();
  expect(railOrder([...rows, { id: "openInfo", show: false }])).toBeUndefined();
  expect(railOrder(rows.map((r) => ({ ...r, id: "dockCommand" })))).toBeUndefined();
  expect(railOrder([...rows.slice(1), { id: "openInfo", show: false }])).toBeUndefined();
  expect(railOrder([{ id: "findBtn", show: 1 }])).toBeUndefined();
});
test("project preferences are intersected with installed skills and do not duplicate favorites", () => {
  const result = groupedSkills(["impeccable", "code-review", "git"], ["git"], ["code-review"], "", [
    "git",
    "code-review",
    "missing",
  ]);
  expect(result.map((g) => [g.label, g.rows.map((r) => r.name)])).toEqual([
    ["已收藏", ["git"]],
    ["项目常用", ["code-review"]],
    ["其他技能", ["impeccable"]],
  ]);
});
