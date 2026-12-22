import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { makeBridge } from "../src/collab.ts";
import { Session, type Outbound } from "../src/session.ts";
import { Desk } from "../src/desk.ts";
import { Tasks } from "../src/tasks.ts";
import { dispatchTeam, parseAssignment, teamView } from "../src/team.ts";
import type { Assignment } from "../src/assignment.ts";
import { Delegates } from "../src/delegates.ts";

const uuid = () => crypto.randomUUID(),
  owner = "owner.111",
  viewer = "reader.222";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
function make(role: "control" | "view" = "control", scope = uuid(), post: (m: Outbound) => void = () => {}) {
  const s = new Session(
    "Review",
    role,
    scope,
    post,
    () => {},
    () => {},
  );
  s.initManaged({ kind: "share", macKey: scope.slice(0, 8), short: scope.slice(0, 8) });
  cleanup.push(() => s.close());
  return s;
}
function fixture() {
  const root = mkdtempSync(join(scratchRoot(), "opk-squad-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const bridge = makeBridge();
  cleanup.push(() => bridge.close());
  const desk = new Desk(bridge, { work: join(root, "work"), data: join(root, "data"), operatorRoot: root });
  cleanup.push(() => desk.organizer.close());
  let current = owner,
    fail = -1;
  const valid = new Set([owner, viewer]);
  const trusted = (s: string) => valid.has(s);
  const ledger = new Tasks(root, trusted);
  const log: { target: number; msg: Outbound }[] = [];
  const rooms = [0, 1, 2, 3].map((n) => {
    const s = make("control", uuid(), (m) => {
      log.push({ target: n, msg: m });
      if (n === fail) throw Error("channel closed");
    });
    bridge.sessions.set(s.id, s);
    return s;
  });
  const plan = (): Assignment => ({
    id: uuid(),
    title: "Screen review",
    parts: rooms.slice(0, 3).map((s, i) => ({
      room: s.id,
      mark: s.assignmentMark,
      role: ["research", "test", "review"][i] as "test",
      text: "sample note " + i,
    })),
  });
  const send = (a: Assignment, book = ledger) =>
    dispatchTeam(
      desk,
      book,
      owner,
      a,
      () => current === owner,
      () => current,
    );
  return {
    root,
    bridge,
    desk,
    ledger,
    rooms,
    plan,
    send,
    log,
    restart: () => new Tasks(root, trusted),
    switch: () => (current = viewer),
    revoke: () => valid.clear(),
    fail: (n: number) => (fail = n),
  };
}
function start(s: Session) {
  s.receive({ t: "event", event: { type: "agent_start" } });
}
function end(s: Session) {
  s.receive({ t: "event", event: { type: "agent_end" } });
}
const startTool = (s: Session, key: string) =>
  s.receive({
    t: "event",
    event: {
      type: "tool_execution_start",
      toolName: "task",
      toolCallId: key,
      args: { secret: "private prompt" },
    },
  });
const child = (id: string, status = "running", agent = "explore") => ({
  id,
  agent,
  status,
  requests: 2,
  toolCount: 5,
  currentTool: "read",
  currentToolArgs: "private path",
  recentOutput: ["private answer"],
  task: "private wording",
  durationMs: 4712,
  tokens: 4380,
});
const tick = (s: Session, key: string, record: any) =>
  s.receive({
    t: "bus",
    channel: "task:subagent:progress",
    data: { progress: record, parentToolCallId: key, sessionFile: "private file", detached: true },
  });
const finish = (s: Session, key: string, id: string, status = "completed") =>
  s.receive({
    t: "bus",
    channel: "task:subagent:lifecycle",
    data: { agent: "reviewer", id, status, index: 0, parentToolCallId: key },
  });
test("one explicit assignment, exact per-session prompts and per-device recovery, no switch or replay", () => {
  const x = fixture(),
    plan = x.plan(),
    before = x.desk.selected;
  const initial = x.send(plan);
  expect(initial).toEqual({ id: plan.id, submitted: 3, unknown: 0, unsent: 0, reused: false });
  expect(x.log.map((x) => [x.target, x.msg.t === "prompt" && x.msg.text])).toEqual([
    [0, "sample note 0"],
    [1, "sample note 1"],
    [2, "sample note 2"],
  ]);
  expect(x.desk.selected).toBe(before);
  expect(x.send(plan).reused).toBe(true);
  expect(x.send(plan, x.restart()).reused).toBe(true);
  expect(() => x.send({ ...plan, title: "Different" })).toThrow("taskChanged");
  expect(x.log).toHaveLength(3);
  const book = teamView(x.desk, x.ledger, owner);
  expect(book.groups[0].members).toHaveLength(3);
  expect(JSON.stringify(book)).not.toContain("sample note");
  expect(x.ledger.groups(viewer, x.rooms)).toHaveLength(0);
  expect(readFileSync(join(x.root, "tasks-v2.sealed")).includes("sample note")).toBe(false);
  x.revoke();
  x.ledger.prune(true);
  expect(x.restart().groups(owner, x.rooms)).toEqual([]);
});
test("every destination must still be idle, current and independently authorized before any work starts", () => {
  for (const kind of ["stale", "busy", "wrong", "readonly", "control", "queue", "workspace", "lab"]) {
    const x = fixture(),
      last = x.rooms[2],
      a = x.plan();
    if (kind === "stale") last.append("mac", "Desktop changed");
    if (kind === "busy") start(last);
    if (kind === "control") x.switch();
    if (kind === "wrong") a.parts[2].room = uuid();
    if (kind === "queue") {
      start(last);
      last.send(uuid(), "followUp", "later");
    }
    if (kind === "workspace") a.parts[2].text = "@file:separate";
    if (kind === "readonly" || kind === "lab") {
      const v = make(kind === "readonly" ? "view" : "control");
      if (kind === "lab") Object.assign(v, { lab: true });
      x.bridge.sessions.set(v.id, v);
      a.parts[2].room = v.id;
      a.parts[2].mark = v.assignmentMark;
    }
    expect(() => x.send(a)).toThrow();
    expect(x.log).toHaveLength(0);
    expect(x.ledger.groups(owner, x.rooms)).toHaveLength(0);
  }
});
test("rejected plans cannot add capabilities, duplicate a room, smuggle a slash command or overflow the envelope", () => {
  const x = fixture(),
    p = x.plan();
  for (const overrides of [
    { text: "/close" },
    { text: "$echo" },
    { text: "" },
    { role: "owner" },
    { permission: true },
    { text: "x".repeat(1801) },
    { text: "x\n\u0001y" },
  ]) {
    const plan = { ...p, parts: [p.parts[0], { ...p.parts[1], ...overrides }] };
    expect(() => parseAssignment(plan)).toThrow("teamPlan");
  }
  for (const plan of [
    null,
    {},
    { ...p, parts: p.parts.slice(0, 1) },
    { ...p, parts: [p.parts[1], p.parts[1]] },
    { ...p, title: "\n" },
    { ...p, origin: "https://office.example.test" },
    { ...p, parts: p.parts.map((q) => ({ ...q, text: "界".repeat(1800) })) },
  ])
    expect(() => parseAssignment(plan)).toThrow();
  expect(x.log).toHaveLength(0);
});
test("lost middle send leaves a visible uncertain and an unsent receipt, never replayed on reboot", () => {
  const x = fixture(),
    p = x.plan();
  x.fail(1);
  expect(x.send(p)).toMatchObject({ submitted: 1, unknown: 1, unsent: 1 });
  expect(x.log.map((l) => l.target)).toEqual([0, 1]);
  x.rooms[0].fromAgent("phone", p.parts[0].text, uuid());
  const e = { room: x.rooms[0].id, start: Date.now(), at: Date.now(), steps: 2, seq: 1 };
  x.ledger.event({ ...e, kind: "started" });
  x.ledger.event({ ...e, kind: "finished" }, "ticket");
  const restored = x.restart();
  const members = restored.groups(owner, [])[0].members;
  expect(members.map((x) => x.state)).toEqual(["finished", "uncertain", "unsent"]);
  expect(members[0].ticket).toBe("ticket");
  expect(members[0].available).toBe(false);
  expect(restored.list(owner, []).items.find((i) => i.id === members[2].id)?.text).toBe("sample note 2");
  expect(x.send(p, restored).reused).toBe(true);
  expect(x.log).toHaveLength(2);
});
test("only an observed native task in this room may create a subagent row", () => {
  const room = make(),
    key = "job-private";
  start(room);
  tick(room, "elsewhere", child(key));
  expect(room.agentReport()).toBeUndefined();
  room.receive({
    t: "agents",
    agents: [
      {
        id: key,
        displayName: "private output",
        kind: "sub",
        status: "running",
        createdAt: 1,
        lastActivity: 2,
        hasSessionFile: true,
      },
    ],
  });
  expect(room.agentReport()).toBeUndefined();
  startTool(room, key);
  tick(room, key, child("private/id"));
  tick(room, key, { ...child("private/id"), toolCount: 2 });
  const sub = room.agentReport()!;
  expect(sub.children[0]).toMatchObject({
    calls: 5,
    role: "explore",
    tokens: 4380,
    phase: "running",
    tool: "read",
  });
  expect(JSON.stringify(sub)).not.toContain("private");
  expect(JSON.stringify(room.runLog())).not.toContain("private");
  finish(room, key, "private/id");
  tick(room, key, child("private/id"));
  expect(room.agentReport()!.children[0].phase).toBe("completed");
  end(room);
  start(room);
  expect(room.agentReport()).toBeUndefined();
  const view = make("view");
  start(view);
  startTool(view, key);
  tick(view, key, child("a"));
  expect(view.agentReport()).toBeUndefined();
  for (const kind of ["workspace", "lab"] as const) {
    const s = new Session(
      "private",
      "control",
      uuid(),
      () => {},
      () => {},
      () => {},
    );
    s.initManaged({ kind, short: "aa00aa00" });
    start(s);
    startTool(s, key);
    tick(s, key, child("a"));
    expect(s.agentReport()).toBeUndefined();
    s.close();
  }
});
test("detached native children hold the window and queue through the parent's end", async () => {
  const calls: Outbound[] = [];
  const s = make("control", uuid(), (m) => calls.push(m));
  start(s);
  startTool(s, "batch");
  s.receive({
    t: "event",
    event: {
      type: "tool_execution_update",
      toolCallId: "batch",
      toolName: "task",
      args: null,
      partialResult: { details: { progress: [child("a"), child("b")] } },
    },
  });
  s.receive({
    t: "event",
    event: {
      type: "tool_execution_end",
      toolCallId: "batch",
      toolName: "task",
      result: {
        details: {
          async: { state: "running", type: "task", jobId: "a", jobIds: ["a", "b"] },
          progress: [child("a"), child("b")],
        },
      },
    },
  });
  end(s);
  expect(s.snapshot().background).toBe(2);
  expect(s.releasable).toBe(false);
  expect(s.taskState.working).toBe(true);
  s.send(uuid(), "followUp", "after both");
  finish(s, "batch", "b");
  await Bun.sleep(300);
  expect(calls).toHaveLength(0);
  expect(s.snapshot().agents?.active).toBe(1);
  const began = s.taskState.start;
  finish(s, "batch", "a");
  await Bun.sleep(310);
  expect(calls).toHaveLength(0);
  expect(s.releasable).toBe(false);
  start(s);
  expect(s.taskState.start).toBe(began);
  s.receive({
    t: "entry",
    entry: {
      id: uuid(),
      parentId: null,
      timestamp: new Date().toISOString(),
      type: "custom_message",
      customType: "async-result",
      content: "hidden",
      details: {
        jobs: [
          { jobId: "a", status: "completed" },
          { jobId: "b", status: "completed" },
        ],
      },
      display: false,
    },
  });
  s.fromAgent("assistant", "Combined answer", uuid());
  end(s);
  await Bun.sleep(331);
  expect(calls).toHaveLength(1);
  expect(s.snapshot().agents).toEqual({ total: 2, active: 0, failed: 0 });
});
test("only fixed role/tool tokens and bounded counters are exposed, no stale events after close", () => {
  const d = new Delegates();
  d.open("call");
  for (let i = 0; i < 45; i++)
    d.bus("task:subagent:progress", {
      parentToolCallId: "call",
      progress: {
        ...child("row" + i, "running", "private role"),
        currentTool: "secret.tool",
        toolCount: -1,
        tokens: Infinity,
      },
    });
  expect(d.view()?.hidden).toBe(1);
  expect(d.view()?.children.length).toBeLessThanOrEqual(32);
  expect(d.view()?.children[0]).toMatchObject({ role: "task", tokens: 0, calls: 0 });
  expect(JSON.stringify(d.view())).not.toMatch(/private|secret/);
  d.settle();
  expect(d.view()?.children.every((row) => row.phase === "unknown")).toBe(true);
});

test("late tool updates retire known detached children but cannot add or reopen others", () => {
  const d = new Delegates();
  d.open("task");
  d.tool(
    "task",
    { details: { progress: [child("a")], async: { type: "task", jobId: "child", state: "running" } } },
    true,
  );
  d.settle();
  expect(d.background).toBe(1);
  d.tool("task", { details: { progress: [child("a", "completed"), child("b")] } });
  d.tool("task", { details: { progress: [child("a")] } });
  expect(d.background).toBe(0);
  expect(d.counts()).toEqual({ total: 1, active: 0, failed: 0 });
  expect(d.view()!.children[0].phase).toBe("completed");
});
test("an async job list resolves by registered ID, never by an unrelated job", () => {
  const d = new Delegates();
  d.open("task");
  d.tool(
    "task",
    { details: { progress: [child("a")], async: { type: "task", state: "running", jobId: "job-1" } } },
    true,
  );
  d.settle();
  d.jobs({ jobs: [{ jobId: "job-2", status: "completed" }] });
  expect(d.background).toBe(1);
  d.jobs({ jobs: [{ jobId: "job-1", status: "failed" }] });
  expect(d.background).toBe(0);
  expect(d.counts()).toEqual({ total: 1, active: 0, failed: 1 });
});

test("a shared reply is fixed at completion, never taken from a later or unconfirmed prompt", () => {
  const x = fixture(),
    plan = x.plan();
  x.send(plan);
  const s = x.rooms[0];
  const input = x.ledger.groups(owner, x.rooms)[0].members[0];
  s.fromAgent("phone", plan.parts[0].text, uuid());
  const e = { room: s.id, start: Date.now(), at: Date.now(), steps: 2, seq: 1 };
  x.ledger.event({ ...e, kind: "started" });
  s.fromAgent("assistant", "Interim", uuid());
  s.fromAgent("assistant", "Combined answer", uuid());
  const final = s.snapshot().rows.at(-1)!.id;
  x.ledger.event({ ...e, kind: "finished" }, undefined, s);
  s.fromAgent("mac", "Unrelated", uuid());
  s.fromAgent("assistant", "Another answer", uuid());
  expect(s.assignmentReply(input.id)).toBe(final);
  expect(s.assignmentReply(uuid())).toBeUndefined();
  expect(x.restart().groups(owner, x.rooms)[0].members[0].replyId).toBe(final);
});
test("a host without a wake releases the queue after the bounded delivery window", async () => {
  const calls: Outbound[] = [];
  const s = make("control", uuid(), (m) => calls.push(m));
  start(s);
  startTool(s, "job");
  s.receive({
    t: "event",
    event: {
      type: "tool_execution_end",
      toolCallId: "job",
      toolName: "task",
      result: {
        details: { async: { state: "running", type: "task", jobId: "quiet" }, progress: [child("quiet")] },
      },
    },
  });
  end(s);
  s.send(uuid(), "followUp", "next");
  finish(s, "job", "quiet");
  expect(s.releasable).toBe(false);
  await Bun.sleep(2940);
  expect(calls).toHaveLength(1);
}, 6500);
