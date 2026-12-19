import { test, expect } from "bun:test";
import type { Row } from "../src/transcript.ts";
import { parseLine, skillRequest } from "../src/commands.ts";
import { excerpt, outlineRow, type Stop } from "../web/outline.ts";
import { citationPlan, orderedSelection } from "../web/selection.ts";
import { quote } from "../web/quote.ts";

const item = (id: string, role: Stop["role"], text: string, at = 123456): Stop => ({ id, role, text, at });
test("quote runs only on this screen, with a literal optional filter", () => {
  expect(parseLine("／quote A03 日期")?.spec?.group).toBe("screen");
  expect(parseLine("／quote A03 日期")?.args).toBe("A03 日期");
});
const ask = item("q", "phone", "请核实 A03\n/new not a command");
const answer = item("a", "assistant", "A03 的日期是 12/02。");
const picks = new Map([
  [answer.id, answer],
  [ask.id, ask],
]);
const tooLong = item("long", "assistant", "✍️🌙".repeat(1000));

test("selected questions and replies keep transcript order even when the timestamps or selection order disagree", () => {
  const rows: Row[] = [ask, { ...ask, id: "tool", role: "tool", text: "secret test fixture" }, answer];
  const valid = orderedSelection(rows, picks)!;
  expect(valid).toEqual([ask, answer]);
  expect([...picks.keys()]).toEqual(["a", "q"]);
  const plan = citationPlan(valid, "原草稿", 2000);
  expect(plan.value).toStartWith("原草稿\n");
  expect(plan.full.indexOf("核实")).toBeLessThan(plan.full.indexOf("12/02"));
  expect(plan.value).toContain("\n> /new not a command");
  expect(plan.value).not.toContain("secret");
  expect(plan.value).toContain(plan.full);
  expect(plan.shortened).toBe(false);
});
test("displayed identities are revalidated and stale or partial selections are refused", () => {
  for (const stale of [
    { ...answer, text: "different" },
    { ...answer, role: "mac" as const },
    { ...answer, at: 456 },
    { ...answer, role: "tool" as const },
  ]) {
    expect(orderedSelection([ask, stale], picks)).toBeUndefined();
  }
  expect(orderedSelection([ask], picks)).toBeUndefined();
  expect(orderedSelection([ask, ask], picks)).toBeUndefined();
  expect(orderedSelection([answer, ask, ask], picks)).toBeUndefined();
});
test("full copy and preview are separate, all messages get space and no partial Unicode is written", () => {
  const rows = [ask, tooLong, answer];
  const plan = citationPlan(rows, "草稿\n", 2000);
  expect(plan.shortened).toBe(true);
  expect(plan.value.length).toBeLessThanOrEqual(2000);
  expect(plan.value.isWellFormed()).toBe(true);
  expect(plan.value).toContain("核实");
  expect(plan.value).toContain("12/02");
  expect(plan.value).toContain("…");
  expect(plan.full).toContain(tooLong.text);
  expect(plan.full).not.toContain("草稿");
  expect(plan.value).toStartWith("草稿\n【引用");
  expect(quote("原文", { where: "x", excerpt: tooLong.text }).length).toBeLessThan(820);
});
test("commands and full composers are left in place, while real skill drafts allow bounded additions", () => {
  for (const draft of ["/new", "／stop", " $shell", "!cmd", "^test", "/skill only", "原".repeat(1990)]) {
    const plan = citationPlan([ask], draft, 2000);
    expect(plan.value).toBe("");
    expect(plan.reason.length).toBeGreaterThan(0);
    expect(plan.full).toContain("A03");
  }
  const plan = citationPlan([tooLong, answer], "/skill project-notes summarize", 2000);
  expect(plan.value).toStartWith("/skill project-notes summarize\n");
  expect(skillRequest("skill", plan.value.slice(7).trim())!.text.length).toBeLessThanOrEqual(2000);
  const input = skillRequest("skill", "project-notes Goal")!;
  const row = outlineRow(item("m", "mac", input.text))!;
  expect(row.text).toBe("/skill project-notes Goal");
  expect(citationPlan([row], "", 2000).value).toContain("> /skill project-notes Goal");
});
test("the outline hides table separators, not original table cells or their Markdown", () => {
  const reply = "Dates found\n\n| User | Date |\n| --- | --- |\n| A03 | 12/02 |";
  expect(excerpt(reply, "", true).after).toBe("Dates found");
  expect(excerpt(reply, "A03", true).hit).toBe("A03");
  const next = item("n", "assistant", reply, new Date(2026, 3, 3, 0, 6).getTime());
  const first = item("f", "mac", "which date?", new Date(2026, 3, 2, 23, 59).getTime());
  const plan = citationPlan([first, next], "", 2000);
  expect(plan.value).toContain("2026-04-02 23:59");
  expect(plan.value).toContain("2026-04-03 00:06");
  expect(plan.value).toContain("> | --- | --- |");
});
