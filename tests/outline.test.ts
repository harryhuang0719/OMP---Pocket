import { test, expect } from "bun:test";
import { parseLine, skillRequest } from "../src/commands.ts";
import { turnsFor, filterTurns, excerpt } from "../web/outline.ts";
import type { Row } from "../src/transcript.ts";

function row(id: number, role: Row["role"], text: string): Row {
  return { id: String(id), at: 1000 * id, text, role };
}

test("outline is an on-device command, including full-width slash", () => {
  expect(parseLine("/outline")?.spec?.group).toBe("screen");
  expect(parseLine("／outline A03 采集")?.args).toBe("A03 采集");
});

test("paging never reassigns a leading reply to a later question", () => {
  const rows = [
    row(2, "assistant", "A03 had no date"),
    row(3, "tool", "private tool result"),
    row(4, "mac", "What about A07?"),
    row(5, "command", "/context"),
    row(6, "output", "usage"),
    row(7, "assistant", "Checking the file"),
    row(8, "assistant", "A07 lacks an update"),
    row(9, "phone", "next item"),
  ];
  const turns = turnsFor(rows);
  expect(turns.map((t) => t.prompt?.id)).toEqual(["9", "4", undefined]);
  expect(turns[2].replies[0].id).toBe("2");
  expect(filterTurns(turns, " A07 ")[0].replies.map((x) => x.id)).toEqual(["7", "8"]);
  expect(filterTurns(turns, "UPDate")[0].replies.map((x) => x.id)).toEqual(["8"]);
  expect(filterTurns(turns, "tool result")).toHaveLength(0);
  expect(filterTurns(turns, "/context")).toHaveLength(0);
  const more = turnsFor([row(1, "phone", "Check the date"), ...rows]);
  expect(more[2].prompt?.id).toBe("1");
  expect(more[2].replies[0].id).toBe("2");
  expect(turnsFor([])).toEqual([]);
});

test("skill boilerplate is not indexed, and user text remains literal", () => {
  const text = skillRequest("skill", "project-notes Check file a[b].md")!.text;
  const before = row(1, "phone", text);
  const turns = turnsFor([before, row(2, "assistant", "a[b].md is unchanged")]);
  expect(turns[0].prompt?.text).toBe("/skill project-notes Check file a[b].md");
  expect(filterTurns(turns, "请先用 read")).toHaveLength(0);
  expect(filterTurns(turns, "[b]")).toHaveLength(1);
  expect(filterTurns(turns, ".*")).toHaveLength(0);
  expect(before.text).toBe(text);
});

test("long excerpts show the hit with its spelling intact and safe emoji edges", () => {
  const text = "练习".repeat(900) + "🌙" + "a".repeat(13) + "Flow" + "🌙".repeat(200);
  const sample = excerpt(text, "FLoW");
  expect(sample.hit).toBe("Flow");
  expect(sample.before.startsWith("…🌙")).toBe(true);
  expect(sample.after.endsWith("…")).toBe(true);
  for (const s of Object.values(sample)) expect(s.isWellFormed()).toBe(true);
  expect(excerpt("<b>安全</b>", "安全")).toEqual({ before: "<b>", hit: "安全", after: "</b>" });
  expect(excerpt("工作区", "  ")).toEqual({ before: "", hit: "", after: "工作区" });
});

test("table search previews keep row context and literal pipes without delimiter noise", () => {
  const text = "See this table\n| ID | Result |\n| --- | --- |\n| A03 | left \\| right |\n| A07 | other |";
  const result = excerpt(text, "a03", true);
  expect(result).toEqual({ before: "", hit: "A03", after: " · left | right" });
  expect(excerpt(text, "a03").after).toContain("|");
  expect(excerpt("a | b", "a", true).after).toBe(" | b");
});
