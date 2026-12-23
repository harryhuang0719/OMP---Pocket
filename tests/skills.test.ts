import { test, expect } from "bun:test";
import { nativePath } from "../src/collab.ts";
import { parseSkills, summarize } from "../src/skills.ts";
import { parseLine, skillName, skillRequest } from "../src/commands.ts";
import { createMacJournal } from "../src/native-picker.ts";
import { savedSessions } from "../src/mac-catalog.ts";
import { join } from "node:path";
import { mkdtempSync, rmSync, mkdirSync, realpathSync, statSync, readFileSync, symlinkSync } from "node:fs";
import { scratchRoot } from "./scratch.mjs";

test("login item path preserves the selected CLI and adds per-user tools once", () => {
  const path = nativePath(
    "/Users/example",
    "/Users/example/.bun/bin:/opt/homebrew/bin:/usr/bin:/bin:.:../bad::/usr/bin",
  );
  expect(path.split(":").slice(0, 4)).toEqual([
    "/Users/example/.bun/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
    "/bin",
  ]);
  expect(path.split(":")).toContain("/Users/example/.local/bin");
  expect(path.split(":").every((v) => v.startsWith("/"))).toBeTrue();
  expect(nativePath("/Users/example", path)).toBe(path);
});
test("profile reports names only, using the complete MCP registry when its summary is truncated", () => {
  const text =
    '<skills>\n- library-search: fixture confidential\n- code-review: fixture confidential\n- agents/example: private-context\n- ../other: restricted\n</skills>\n## MCP Tool Commands\n- "lookup_record" → \x60mcp__library_search_lookup_record\x60 — private notes\n- "get-docs" → \x60mcp__context7_get_docs\x60 — fake\n## MCP Server Instructions\nprivate-strings';
  const info = parseSkills(
    text,
    "Session tool names: read, bash, mcp__library_search_lookup_record, mcp__library_search_query_index, mcp__context7_get_docs, mcp__example_search.\n",
  );
  expect(info.skills).toEqual(["agents/example", "code-review", "library-search"]);
  expect(info.servers).toEqual([
    ["library-search", 2],
    ["context7", 1],
    ["example", 1],
  ]);
  const out = summarize({ ...info, commands: ["code-review"] }, "library search");
  expect(out).toContain("library-search ×2");
  expect(out).not.toContain("code-review");
  expect(JSON.stringify(info)).not.toMatch(/private|restricted|confidential/);
  expect(() => parseSkills("Private system prompt")).toThrow("profileUnavailable");
});
test("OMP 19.7 command-first listings keep multi-part MCP server names for /health", () => {
  const text = [
    "<skills>\n- library-search: private note\n</skills>",
    "## MCP Tool Commands",
    '- \x60mcp__library_check\x60 (MCP tool "check") — internal',
    '- \x60mcp__library_search_query_index\x60 (MCP tool "query_index") — private',
    '- \x60mcp__work_tools_lookup_item\x60 (MCP tool "lookup-item") — private',
    '- \x60mcp__library_search_query_index\x60 (MCP tool "query_index") — duplicate',
    '- \x60mcp__wrong_get\x60 (MCP tool "other") — mismatched suffix',
    "## MCP Server Instructions",
    '- \x60mcp__ignored_a\x60 (MCP tool "a")',
  ].join("\r\n");
  const summary = parseSkills(text);
  expect(summary.servers).toEqual([
    ["library", 1],
    ["library-search", 1],
    ["work-tools", 1],
  ]);
  const live = parseSkills(
    text,
    "Session tool names: read, mcp__library_search_query_index, mcp__library_search_lookup_record, mcp__library_check.",
  );
  expect(live.servers).toEqual([
    ["library-search", 2],
    ["library", 1],
  ]);
  expect(JSON.stringify(live)).not.toMatch(/internal|private|duplicate|wrong|ignored/);
  expect(parseSkills(text, "Session tool names: bash, read.").servers).toEqual([]);
});
test("skill shorthand is normal task text, never a raw host command or arbitrary path", () => {
  for (const [line, name] of [
    ["/skill code-review 中文任务", "code-review"],
    ["/skill:code-review 中文任务", "code-review"],
    ["/skill agents/example 说明\\n换行", "agents/example"],
  ]) {
    const c = parseLine(line)!;
    const req = skillRequest(c.name, c.args)!;
    expect(req.skill).toBe(name);
    expect(req.text).toContain("skill://" + name);
    expect(req.text).toEndWith(req.task);
    expect(req.text).not.toMatch(/^[/!$^]/);
  }
  for (const path of [
    "/tmp/file",
    "./cmd",
    "../../file",
    "a//b",
    "a?cmd",
    "$USER",
    "skill://app",
    "foo;date",
    "a\\b",
    ".env",
    "foo/.bar",
  ]) {
    expect(skillName(path)).toBe(false);
    expect(skillRequest("skill", path + " test")).toBeUndefined();
  }
  expect(skillRequest("skill", "code-review")?.task).toBe("");
  expect(parseLine("/sandbox 来源")?.name).toBe("isolated");
});
test("new native session uses one real v3 journal, is visible in all Mac pickers and refuses directory aliases", () => {
  const home = mkdtempSync(join(scratchRoot(), "opk-mac-journal-"));
  try {
    const agent = join(home, ".omp/agent"),
      work = join(home, "Workspaces/OMP-Pocket");
    for (const p of [join(agent, "sessions/-tmp"), join(home, "tmp"), work])
      mkdirSync(p, { recursive: true, mode: 0o700 });
    const j = createMacJournal({ agent, home }, work, "新工作");
    const saved = savedSessions(agent).get(j.item.id)!;
    expect(saved.file).toBe(j.path);
    expect(saved.cwd).toBe(join(work, "Mac-" + j.item.short));
    expect(saved.alias).toBe("新工作");
    expect(statSync(j.path).nlink).toBe(1);
    expect(JSON.parse(readFileSync(j.path, "utf8")).version).toBe(3);
    for (const key of ["-", "-tmp"])
      expect(realpathSync(join(agent, "sessions", key, j.path.split("/").at(-1)!))).toBe(j.path);
    symlinkSync(work, join(home, "alt"));
    expect(() => createMacJournal({ agent, home }, join(home, "alt"), "other")).toThrow("picker");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("OMP 19.8 keeps grouped servers alongside the individual session tools", () => {
  const group = "- \x60mcp-work_tools\x60 — MCP server work-tools: 27 tools as subcommands";
  const text = [
    "<skills>",
    "- reports: private contents",
    "</skills>",
    "- \x60mcp-preamble\x60 — MCP server preamble: 13 tools as subcommands",
    "## More commands (help on demand)",
    group,
    group,
    "- \x60mcp-index_one\x60 — MCP server Index.One: 15 tools as subcommands",
    "- \x60mcp-small\x60 — MCP server small: 50 tools as subcommands",
    "- \x60mcp-unrelated\x60 — MCP server private: 20 tools as subcommands",
    "- \x60mcp-invalid\x60 — MCP server invalid: 0 tools as subcommands",
    "- \x60mcp-too_many\x60 — MCP server too-many: 123456789 tools as subcommands",
    "- \x60mcp-other\x60 — MCP server other: 90 tools as subcommands (example)",
    "# General",
    "- \x60mcp-footnote\x60 — MCP server footnote: 14 tools as subcommands",
  ].join("\r\n");
  const result = parseSkills(text, "Session tool names: bash, mcp__small_get, mcp__small_put.");
  expect(result).toEqual({
    skills: ["reports"],
    servers: [
      ["small", 2],
      ["work-tools", 27],
      ["index-one", 15],
    ],
  });
  expect(parseSkills("## More commands (help on demand)\n" + group).servers).toEqual([["work-tools", 27]]);
  expect(parseSkills("<skills>\n</skills>\n" + group).servers).toEqual([]);
});

test("a bare command-only profile remains readable without inventing an MCP service", () => {
  const tools = Array.from({ length: 26 }, (_, i) => "probe_" + i);
  for (const eol of ["\n", "\r\n"]) {
    const body = [
      "## More commands (help on demand)",
      ...tools.map((n) => "- \x60" + n + "\x60 — Internal-only example"),
    ].join(eol);
    const list = "Session tool names: bash, " + tools.join(", ") + "." + eol;
    const bare = parseSkills(body, list);
    expect(bare).toEqual({ skills: [], servers: [], sessionOnly: true });
    const info = { ...bare, commands: ["git", "uv"] };
    expect(summarize(info, "")).toContain("git  uv");
    expect(summarize(info, "")).toContain("只列出了会话命令");
    expect(summarize(info, "probe")).not.toContain("git");
    expect(JSON.stringify([bare, summarize(info, "probe")])).not.toMatch(/probe_|Internal-only|×26/);
  }
});
test("a missing registry, invalid entries or a mismatched bare command cannot pass discovery", () => {
  const line = "- \x60probe_1\x60 — Example";
  for (const [s, r] of [
    [line, ""],
    [line, "Session tool names: probe_2."],
    [line, "Session tool names: \nprobe_1."],
    ["Look for \x60probe_1\x60.", "Session tool names: probe_1."],
    ["- \x60mcp-fake\x60 — invalid", "Session tool names: mcp-fake."],
    ["- \x60../bad\x60 — invalid", "Session tool names: ../bad."],
  ])
    expect(() => parseSkills(s, r)).toThrow("profileUnavailable");
  const full = parseSkills(
    "<skills>\n- example: Demonstration\n</skills>\n" + line,
    "Session tool names: probe_1.",
  );
  expect(full).toEqual({ skills: ["example"], servers: [] });
  const grouped = parseSkills(
    "## More commands (help on demand)\n- \x60mcp-notes\x60 — MCP server notes: 27 tools as subcommands\n" +
      line,
    "Session tool names: probe_1.",
  );
  expect(grouped).toEqual({ skills: [], servers: [["notes", 27]] });
});
