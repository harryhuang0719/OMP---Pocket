import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { english } from "../web/english.ts";
import { MacCatalog } from "../src/mac-catalog.ts";
import type { DashboardItem } from "../src/work-items.ts";
import type { MacRecord } from "../src/commands.ts";
import type { HubProject } from "../src/project-hub.ts";
import { projectGroups, projectMatches, projectSearch, readProjectPins, waiting } from "../web/hub-model.ts";
function project(id: string, ...keys: string[]): HubProject {
  return { id, name: "Shared", available: true, keys };
}
function session(ref: string, state: DashboardItem["state"], at = 2): DashboardItem {
  return {
    id: state + "-" + at,
    ref: "m:" + ref,
    project: "Shared",
    room: "room-" + ref,
    at,
    state,
    steps: 2,
    files: 0,
    title: ref + " work",
  };
}
const saved = (key: string, last = 3): MacRecord => ({
  key,
  project: "Shared",
  alias: "Archive " + key,
  last,
  state: "saved",
});
test("membership uses host identity, rejects collisions, conflicts and path prefixes, and is independent of the picker limit", () => {
  const linked = { id: "browser-room", live: true, info: { macKey: "online" } };
  const item = (key: string, cwd: string) => ({ id: key, row: { key }, saved: { cwd } });
  const journal = [
    { ...item("online", "/else"), id: "host-uuid" },
    item("near", "/a/Shared/sibling"),
    item("other", "/b/Shared"),
    { ...item("moved", "/a/Shared"), host: { cwd: "/b/Shared" } },
    item("ambiguous", "/a/Shared"),
    item("ambiguous", "/else"),
    ...Array.from({ length: 63 }, (_, i) => item("file-" + i, "/a/Shared")),
  ];
  const catalog = Object.assign(Object.create(MacCatalog.prototype), {
    connected: new Map([["host-uuid", linked]]),
    hostRoots: new Map([["host-uuid", "/a/Shared"]]),
    index: new Map(journal.map((x, i) => [i, x])),
  }) as MacCatalog;
  const membership = catalog.projectKeys(new Set(["/a/Shared", "/b/Shared"]));
  expect(membership.get("/a/Shared")).toEqual([
    "online",
    ...Array.from({ length: 63 }, (_, i) => "file-" + i),
  ]);
  expect(membership.get("/b/Shared")).toEqual(["other"]);
  expect(catalog.projectKeys(new Set(["/b/Shared"])).has("/a/Shared")).toBe(false);
});
test("same labels, ambiguous keys, revoked registrations, demo references and archived rows cannot associate unrelated sessions", () => {
  const sample = { ...project("a", "x", "duplicate", "archived"), sampleRefs: ["m:sample"] };
  const items = ["x", "y", "unknown", "duplicate", "sample"].map((x) => session(x, "ready"));
  items.push({ ...session("archived", "finished"), unread: true });
  const groups = projectGroups(
    [sample, project("b", "y", "duplicate"), { ...project("z", "unknown"), available: false }],
    items,
    [saved("archived"), saved("x"), saved("unknown")],
    { "m:archived": { archived: true } },
  );
  expect(groups.map((g) => g.live.map((x) => x.ref))).toEqual([["m:x"], ["m:y"], []]);
  expect(groups.flatMap((g) => [...g.saved, ...g.results, ...g.attention])).toHaveLength(0);
  expect(projectGroups([sample], items, [], {}, true)[0].live.map((i) => i.ref)).toContain("m:sample");
});
test("questions, approvals and paused work precede more recent results and working sessions", () => {
  const projects = [
    {
      ...project("a", "one", "two", "three", "four", "five"),
      materials: { items: 2, versions: 5, updated: 99 },
    },
    project("b", "six"),
  ];
  const items = [
    session("one", "working", 18),
    session("two", "ready", 21),
    session("four", "paused"),
    { ...session("three", "finished", 15), room: "old", unread: true },
    session("three", "question", 3),
    session("five", "approval", 1),
    session("six", "queued", 362),
  ];
  const [first, second] = projectGroups(projects, items, [saved("three")], {});
  expect(first.source.id).toBe("a");
  expect(first.attention.map((i) => i.state)).toEqual(["question", "paused", "approval", "finished"]);
  expect(first.live.map((i) => i.state)).toEqual(["question", "paused", "approval", "working", "ready"]);
  expect(first.results[0].room).toBe("room-three");
  expect(first.saved).toHaveLength(0);
  expect(first.last).toBe(99);
  expect(second.last).toBe(362);
});
test("a result that ends with a question needs the owner, read or not", () => {
  const [g] = projectGroups(
    [project("a", "one", "two")],
    [
      session("one", "ready"),
      { ...session("two", "finished", 9), unread: true },
      { ...session("one", "finished", 5), asks: true },
      session("one", "finished", 4),
    ],
    [],
    {},
  );
  expect(g.attention.map((i) => [i.ref, i.at, waiting(i)])).toEqual([
    ["m:one", 5, true],
    ["m:two", 9, false],
  ]);
});
test("a saved result has no stale live pointer, search follows personal titles, not contents or old aliases", () => {
  const result = { ...session("abc", "finished"), room: "expired", topic: "private hint" };
  const g = projectGroups([project("a", "abc")], [result], [saved("abc")], {
    "m:abc": { title: "Café 汇报" },
  })[0];
  expect(g.results[0]).toMatchObject({ room: "", title: "Café 汇报" });
  expect(g.saved[0].alias).toBe("Café 汇报");
  for (const q of [" cafe\u0301 ", "汇报", "ABC", "shared", ""]) expect(projectSearch(g, q)).toBe(true);
  for (const q of ["archive", "private hint", "expired"]) expect(projectSearch(g, q)).toBe(false);
});
test("session search surfaces a less recent match and its receipts without leaking other tasks", () => {
  const keys = Array.from({ length: 75 }, (_, i) => "rec" + i);
  const [g] = projectGroups(
    [project("a", ...keys)],
    [session("rec4", "approval"), session("rec0", "finished"), session("rec3", "failed")],
    keys.map((key, i) => saved(key, i)),
    {},
  );
  const m = projectMatches(g, "archive rec0");
  expect(m.saved.map((x) => x.key)).toEqual(["rec0"]);
  expect(m.results.map((x) => x.ref)).toEqual(["m:rec0"]);
  expect(m.attention).toHaveLength(0);
  expect(projectMatches(g, "sHared")).toBe(g);
  expect(projectMatches(g, "")).toBe(g);
});
test("Home accepts only three distinct opaque project ids in preference order", () => {
  const keys = ["b", "a", "d", "c"].map((k) => k.repeat(32));
  const pins = readProjectPins(JSON.stringify(["/a/b", 1, null, {}, keys[0], ...keys]));
  expect(pins).toEqual(keys.slice(0, 3));
  for (const invalid of [null, "[]", "{}", "null", "not-json"]) expect(readProjectPins(invalid)).toEqual([]);
});
test("at the limit of windows no message asks for an idle one: a held one can be closed too", () => {
  const page = (name: string) => readFileSync(resolve(import.meta.dir, "../web", name), "utf8");
  for (const [file, zh, en] of [
    [
      "projects.ts",
      "窗口已满。请在 Mac 列表中关闭一个 Pocket 后台。",
      "Window limit reached. Close a Pocket window in Mac sessions.",
    ],
    [
      "ui.ts",
      "已有 6 条工作会话运行。可 /close 其中一条，之后用 /resume 恢复。",
      "Six sessions are open. Use /close on one of them. Reopen later with /resume.",
    ],
  ] as const) {
    expect(page(file)).toContain(zh);
    expect((english as Record<string, string>)[zh]).toBe(en);
  }
});
