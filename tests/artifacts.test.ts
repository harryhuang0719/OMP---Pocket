import { expect, test } from "bun:test";
import { parseLine, skillRequest } from "../src/commands.ts";
import type { Row } from "../src/transcript.ts";
import { collectResults } from "../web/artifact-model.ts";

const row = (id: number, role: Row["role"], text: string): Row => ({
  role,
  text,
  id: String(id),
  at: id * 1000,
});
const grid = "| A\\|B | `a|b` |\n| :-- | --: |\n| x | 42 |";
const svg = '<svg viewBox="0 0 22 18"><title>Capacity</title></svg>';
test("gallery counts only assistant output and preserves block order, alignment, CRLF and escaped pipes", () => {
  const example = [
    "````html",
    svg,
    "```",
    grid,
    "````",
    grid,
    svg,
    "~~~mmd",
    "flowchart LR",
    " A --> B",
    "~~~",
    "```js",
    grid,
  ].join("\r\n");
  const prompt = skillRequest("skill", "project-notes Audit the output")!.text;
  const rows = [
    row(1, "mac", svg),
    row(2, "phone", prompt),
    row(3, "tool", svg),
    row(4, "output", example),
    row(5, "assistant", example),
  ];
  const result = collectResults(rows);
  expect(result.map((x) => x.kind)).toEqual(["code", "table", "diagram", "diagram"]);
  expect(result.map((x) => x.kind !== "file" && x.block)).toEqual([0, 1, 2, 3]);
  expect(result[1]).toMatchObject({
    title: "A|B · `a|b`",
    text: grid,
    from: { turn: 2, prompt: "/skill project-notes Audit the output" },
  });
  expect(result[2]).toMatchObject({ title: "SVG · Capacity", text: svg, at: 5000 });
  expect(result[3]).toMatchObject({ lang: "mmd", text: "flowchart LR\n A --> B" });
  expect(
    collectResults([row(6, "assistant", "```mermaid\nA --> B"), row(7, "assistant", "a|b\n--|broken")]),
  ).toEqual([]);
});

test("an outbox item links only to an exact visible assistant ID, not a similarly named replacement or a prompt", () => {
  const file = { name: "review.csv", size: 32, folder: "Pocket-Out", modified: 16000, key: "v1" };
  const files = [file, { ...file, key: "v2" }, { ...file, key: "v3" }];
  const outputs = { files, origins: { v1: "4", v3: "3" } };
  const rows = [row(1, "assistant", svg), row(3, "mac", "Question"), row(4, "assistant", "File created")];
  const results = collectResults(rows, outputs);
  expect(results.map((x) => x.from?.row.id)).toEqual(["4", undefined, undefined, "1"]);
  expect(results[0].from?.prompt).toBe("Question");
  expect(results.at(-1)?.from?.prompt).toBe("");
  expect(collectResults(rows.slice(0, 2), outputs).some((x) => x.kind === "file" && x.from)).toBe(false);
  expect(parseLine("／artifacts review.csv")?.args).toBe("review.csv");
  expect(parseLine("/reader")?.spec?.group).toBe("screen");
});
