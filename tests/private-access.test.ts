import { fixturePolicy } from "./search-policy.ts";
import { test, expect } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Client } from "../src/collab.ts";
import { Check } from "../src/health.ts";
import { KnowledgeAccess, knowledge, protectedInput } from "../src/knowledge.ts";
import { blankLibrary } from "../src/shared.ts";
import { expandPrivate, parseLine, skillRequest, skillDraft } from "../src/commands.ts";
import { parseSkills } from "../src/skills.ts";
import { scratchRoot } from "./scratch.mjs";
import { Lab } from "./alert-lab.ts";

const id = knowledge.skill;
const sample = {
  skills: ["project-notes", id, "agents/" + id],
  servers: [
    [id, 20],
    ["notes", 4],
  ] as [string, number][],
  commands: ["uv"],
  projectSkills: [id, "project-notes"],
};
const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBeTrue();
};
// The last answer is a minute old.
const expireNow = (access: any) => (access.checked.expires = 0);
const base = { mode: true, keepAwake: false, awake: false };
const library = () => ({
  ...blankLibrary(),
  favorites: [id, "project-notes"],
  shortcuts: [
    { alias: "plan", skill: id, instruction: "" },
    { alias: knowledge.alias, skill: "project-notes", instruction: "" },
    { alias: "brief", skill: "project-notes", instruction: "" },
  ],
});
function temp() {
  const parent = mkdtempSync(join(scratchRoot(), "opk-"));
  const home = join(parent, "user"),
    root = join(home, ".config/omp-pocket"),
    agent = join(home, ".omp/agent");
  const token = join(root, "search.token"),
    exe = join(root, "search-adapter");
  const marker = join(root, "private-search.enabled"),
    config = join(agent, "mcp.json");
  for (const path of [root, agent]) mkdirSync(path, { recursive: true, mode: 0o700 });
  copyFileSync(join(import.meta.dir, "mock-search.py"), exe);
  chmodSync(exe, 0o700);
  const setup = (extra: Record<string, unknown> = {}) =>
    writeFileSync(
      config,
      JSON.stringify({ mcpServers: { [id]: { command: exe, args: ["serve"], ...extra } } }),
      { mode: 0o600 },
    );
  const write = (f: string, x = "") => writeFileSync(f, x, { mode: 0o600 });
  const c: Client = { env: { HOME: home }, binary: "/usr/bin/false", cwd: home };
  const access = new KnowledgeAccess(c, root, fixturePolicy);
  setup();
  return {
    home,
    root,
    token,
    exe,
    marker,
    config,
    setup,
    c,
    access,
    write,
    close: () => rmSync(parent, { recursive: true, force: true }),
  };
}
test("the built-in command catalog and demo have no private commands, account, or private search", () => {
  for (const k of [id, knowledge.alias, id.replaceAll("-", "_")]) {
    expect(parseLine("/" + k)?.spec).toBeUndefined();
    const line = "/" + k + " test";
    expect(expandPrivate(line)).toBe(line);
    expect(skillDraft(line)).toBeFalse();
    expect(expandPrivate(line, knowledge)).toBe("/skill " + id + " test");
    expect(skillDraft(line, knowledge)).toBeTrue();
  }
  for (const f of [
    "OMP-Pocket.html",
    "进入手机终端.html",
    "web/index.html",
    "README.md",
    "README.en.md",
    "docs/USAGE.md",
    "docs/RELEASE.md",
    "docs/QA.md",
    "docs/LINUX.md",
    "docs/LINUX.en.md",
    "scripts/linux_doctor.py",
  ]) {
    const text = readFileSync(join(import.meta.dir, "..", f), "utf8");
    expect(text).not.toMatch(
      /private[._ -]?search\b|\/lookup\b|offline-test-grant|fixture-only-data|search\.token|query_index/i,
    );
  }
});
test("registration, a matching skill, a certificate path or a local opt-in cannot grant access alone", async () => {
  const { c, access, token, marker, setup, write, close } = temp();
  try {
    expect(await access.allowed()).toBeFalse();
    write(token, "offline-test-grant");
    expect(await access.allowed(true)).toBeFalse();
    write(marker, "not empty");
    expect(await access.allowed(true)).toBeFalse();
    write(marker);
    for (const key of [marker, token]) {
      chmodSync(key, 0o644);
      expect(await access.allowed(true)).toBeFalse();
      chmodSync(key, 0o600);
    }
    setup({ disabled: true });
    expect(await access.allowed(true)).toBeFalse();
    setup({ env: { ALT: "untrusted" } });
    expect(await access.allowed(true)).toBeFalse();
    setup({ command: "/usr/bin/false" });
    expect(await access.allowed(true)).toBeFalse();
    setup();
    unlinkSync(token);
    expect(await access.allowed(true)).toBeFalse();
    write(token + ".elsewhere", "offline-test-grant");
    symlinkSync(token + ".elsewhere", token);
    expect(await access.allowed(true)).toBeFalse();
    unlinkSync(token);
    write(token, "offline-test-revoked");
    const d = await new Check(access).run(c, true, async () => sample, base);
    expect(d.services).toEqual([["notes", 4]]);
    expect(d.skills).toBe(1);
    expect(d.probe).toBeUndefined();
    expect(d.searchTitle).toBeUndefined();
    expect((await access.directory(sample)).projectSkills).toEqual(["project-notes"]);
    expect(access.library(library(), true).shortcuts.map((s) => s.alias)).toEqual(["brief"]);
    expect(access.library(library(), true).favorites).toEqual(["project-notes"]);
  } finally {
    close();
  }
});
test("removing the local permit invalidates the catalog, shortcut and probe cache while signed in", async () => {
  const { c, access, token, marker, write, close } = temp();
  try {
    write(marker);
    write(token, "offline-test-grant");
    const check = new Check(access);
    expect((await check.run(c, false, async () => sample, base)).probe).toBeUndefined();
    const ok = await check.run(c, true, async () => sample, base);
    expect(ok.probe).toBe("ready");
    expect(ok.searchTitle).toBe(knowledge.title);
    expect(JSON.stringify(ok)).not.toMatch(/fixture-only-data|offline-test-grant/);
    expect(access.library(blankLibrary(), false).search).toBeUndefined();
    const visible = access.library(library(), true);
    expect(visible.search).toEqual(knowledge);
    unlinkSync(marker);
    expect(access.current).toBeFalse();
    expect(JSON.stringify(access.library(visible, true))).not.toContain(id);
    const hidden = await check.run(c, true, async () => sample, base);
    expect(hidden.probe).toBeUndefined();
    expect(hidden.searchTitle).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain(id);
  } finally {
    close();
  }
});
test("protect aliases, explicit references and incomplete tool summaries", async () => {
  const a = new KnowledgeAccess();
  const r = parseSkills(
    "<skills>\n- private-search: demo\n</skills>",
    "Session tool names: mcp__private_search_query_index.",
  );
  expect((await a.directory({ ...r, commands: [] })).servers).toEqual([]);
  for (const s of [
    "/lookup read",
    "mcp__private_search_query_index",
    "／PRIVATE_SEARCH",
    "/skill:private-search hello",
    "/skill agents/private-search read",
    "/queue /lookup hello",
    skillRequest("skill", id + " hello")!.text,
  ])
    expect(protectedInput(s)).toBeTrue();
  for (const s of [
    "常规说明 10 kg",
    "/skills",
    "/skill my-notes hi",
    "/lookup-other",
    "/skill code-review hello",
  ])
    expect(protectedInput(s)).toBeFalse();
});

test("the distributed server never opts in through files or registration", async () => {
  const { home, c, token, marker, write, access, close, exe } = temp();
  try {
    write(marker);
    write(token, "offline-test-grant");
    const root = join(home, ".config/omp-pocket");
    const unconfigured = new KnowledgeAccess(c, root);
    expect(await unconfigured.allowed(true)).toBeFalse();
    expect(unconfigured.installed).toBeFalse();
    expect(await access.allowed(true)).toBeTrue();
    chmodSync(exe, 0o755);
    expect(await access.allowed()).toBeFalse();
    expect(access.probeClient()).toBeUndefined();
    chmodSync(exe, 0o700);
    const broken = new KnowledgeAccess(c, root, async () => {
      throw new Error("offline");
    });
    expect(await broken.allowed()).toBeFalse();
  } finally {
    close();
  }
});

test("a grouped MCP service requires a valid local grant even if its command is listed", async () => {
  const { access, token, marker, write, close } = temp();
  try {
    const command = "mcp-" + id.replaceAll("-", "_");
    const raw = parseSkills(
      [
        "<skills>",
        "- " + id + ": sample",
        "</skills>",
        "## More commands (help on demand)",
        "- \x60" + command + "\x60 — MCP server " + id + ": 27 tools as subcommands",
        "- \x60mcp-notes\x60 — MCP server notes: 14 tools as subcommands",
      ].join("\n"),
      "Session tool names: bash, read.",
    );
    const listed = { ...raw, commands: [] };
    expect(raw.servers).toEqual([
      [id, 27],
      ["notes", 14],
    ]);
    expect(protectedInput(command + " lookup")).toBeTrue();
    expect(protectedInput("mcp-notes search")).toBeFalse();
    expect((await new KnowledgeAccess().directory(listed, true)).servers).toEqual([["notes", 14]]);
    write(marker);
    write(token, "offline-test-grant");
    expect((await access.directory(listed, true)).servers).toEqual([
      [id, 27],
      ["notes", 14],
    ]);
    write(token, "offline-test-revoked");
    const denied = await access.directory(listed, true);
    expect(denied.servers).toEqual([["notes", 14]]);
    expect(denied.skills).toEqual([]);
    expect(JSON.stringify(denied)).not.toContain(id);
  } finally {
    close();
  }
});

test("reading the library never waits for the access check, and hears of a changed answer once", async () => {
  const { c, root, token, marker, write, close } = temp();
  try {
    write(marker);
    write(token, "offline-test-grant");
    let calls = 0;
    const access = new KnowledgeAccess(c, root, async () => {
      calls++;
      await Bun.sleep(600);
      return true;
    });
    let told = 0;
    access.onChange = () => told++;
    const at = performance.now();
    access.renew();
    access.renew();
    expect(performance.now() - at).toBeLessThan(100);
    expect(access.library(library(), true).search).toBeUndefined();
    await until(() => told > 0);
    expect(access.library(library(), true).search).toEqual(knowledge);
    expect(calls).toBe(1);
    // Known and fresh: nothing starts.
    access.renew();
    await Bun.sleep(100);
    expect([told, calls]).toEqual([1, 1]);
  } finally {
    close();
  }
});
test("while an old answer is checked again the entry stays, and a refusal takes it away", async () => {
  const { c, root, token, marker, write, close } = temp();
  try {
    write(marker);
    write(token, "offline-test-grant");
    let answer = true,
      takes = 0;
    const access = new KnowledgeAccess(c, root, async () => {
      await Bun.sleep(takes);
      return answer;
    });
    expect(await access.allowed()).toBeTrue();
    answer = false;
    takes = 400;
    expireNow(access);
    let told = 0;
    access.onChange = () => told++;
    access.renew();
    // It may be shown, but it is not a permission to send.
    expect(access.library(library(), true).search).toEqual(knowledge);
    expect(access.current).toBeFalse();
    await until(() => told > 0);
    expect(access.library(library(), true).search).toBeUndefined();
    expect(JSON.stringify(access.library(library(), true))).not.toContain(id);
    // A removed permit takes effect at once, without a check.
    answer = true;
    takes = 0;
    expect(await access.allowed(true)).toBeTrue();
    unlinkSync(marker);
    expect(access.library(library(), true).search).toBeUndefined();
  } finally {
    close();
  }
});
test("a provider that the integration cannot check is told apart from a refusal", async () => {
  const { c, root, token, marker, write, close } = temp();
  try {
    write(marker);
    write(token, "offline-test-grant");
    let answer: boolean | "outdated" = false;
    const access = new KnowledgeAccess(c, root, async () => answer);
    expect(await access.allowed(true)).toBeFalse();
    expect(access.outdated).toBeFalse();
    expect((await new Check(access).run(c, true, async () => sample, base)).searchOutdated).toBeUndefined();
    answer = "outdated";
    expect(await access.allowed(true)).toBeFalse();
    expect(access.outdated).toBeTrue();
    const d = await new Check(access).run(c, true, async () => sample, base);
    expect(d.searchOutdated).toBeTrue();
    expect(JSON.stringify(d)).not.toContain(id);
    unlinkSync(marker);
    expect(access.outdated).toBeFalse();
  } finally {
    close();
  }
});
test("a page that syncs does not wait for the check, and gets the entry once the answer is there", async () => {
  const lab = new Lab(false, (home) => {
    const root = join(home, ".config/omp-pocket"),
      exe = join(root, "search-adapter");
    for (const d of [root, join(home, ".omp/agent")]) mkdirSync(d, { recursive: true, mode: 0o700 });
    writeFileSync(join(root, "private-search.enabled"), "", { mode: 0o600 });
    writeFileSync(join(root, "search.token"), "offline-test-grant", { mode: 0o600 });
    writeFileSync(exe, "#!/bin/sh\n", { mode: 0o700 });
    writeFileSync(
      join(home, ".omp/agent/mcp.json"),
      JSON.stringify({ mcpServers: { [id]: { command: exe, args: ["serve"] } } }),
      { mode: 0o600 },
    );
    return {
      operatorRoot: root,
      searchPolicy: async () => {
        await Bun.sleep(1500);
        return true;
      },
    };
  });
  try {
    await lab.open();
    const phone = await lab.phone(),
      at = performance.now();
    let page = await phone.call({ op: "sync", since: 0, marks: [] });
    expect(performance.now() - at).toBeLessThan(1000);
    expect(page.library.search).toBeUndefined();
    // The page waits as always. The answer of the service wakes it.
    for (let i = 0; i < 6 && !page.library?.search; i++)
      page = { ...page, ...(await phone.call({ op: "sync", since: page.revision, marks: [] })) };
    expect(page.library.search).toEqual(knowledge);
    expect(performance.now() - at).toBeLessThan(6000);
  } finally {
    await lab.close();
  }
});

test("a policy that never answers is a refusal after a while, and the next check asks again", async () => {
  const { c, root, token, marker, write, close } = temp();
  try {
    write(marker);
    write(token, "offline-test-grant");
    let calls = 0;
    const access = new KnowledgeAccess(
      c,
      root,
      () => {
        calls++;
        return new Promise(() => {});
      },
      150,
    );
    const at = performance.now();
    expect(await access.allowed(true)).toBeFalse();
    expect(performance.now() - at).toBeLessThan(1500);
    access.renew();
    expect(await access.allowed(true)).toBeFalse();
    expect(calls).toBe(2);
    expect(access.library(library(), true).search).toBeUndefined();
  } finally {
    close();
  }
});
