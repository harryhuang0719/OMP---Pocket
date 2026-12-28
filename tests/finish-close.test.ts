import { expect, test } from "bun:test";
import type { HostFrame } from "@oh-my-pi/pi-wire";
import { ActivityLog, type Activity } from "../src/activity.ts";
import { FinishClose } from "../src/finish-close.ts";
import { Fault, Session, type RoomInfo } from "../src/session.ts";

const noop = () => {};
function managed(info: Partial<RoomInfo> = {}, access: "view" | "control" = "control") {
  const room = new Session("same title", access, crypto.randomUUID(), noop, noop, noop);
  room.initManaged({
    kind: "share",
    short: "abcdef12",
    macKey: "abcdef12-1234",
    windowId: "b".repeat(32),
    ...info,
  });
  const event = (type: "agent_start" | "agent_end") =>
    room.receive({ t: "event", event: { type } } as HostFrame);
  event("agent_start");
  const start = room.taskState.start;
  let at = start,
    attempts = 0;
  const state = { permit: true, protected: false, stored: true, current: true };
  const confirm = Promise.withResolvers<void>(),
    finished = Promise.withResolvers<void>();
  const released: string[] = [];
  const plans = new FinishClose({
    now: () => at,
    changed: noop,
    current: (s) => s === room && state.current,
    authorized: (owner) => owner === "phone" && state.permit,
    protected: () => state.protected,
    retained: (s, receipt, turn) => s === room && turn === start && receipt === "stored" && state.stored,
    async release(s, token, current) {
      attempts++;
      try {
        if (!current()) throw new Fault(409, "kept");
        await confirm.promise;
        if (!current()) throw new Fault(409, "stale");
        released.push(s.id + ":" + token);
      } finally {
        finished.resolve();
      }
    },
  });
  const notifications: Activity[] = [];
  const log = new ActivityLog(
    (e) => {
      notifications.push(e);
      plans.observe(e, "stored");
    },
    () => at,
  );
  const tick = (ms = 0) => {
    at += ms;
    log.sample([room.taskState]);
    plans.tick();
  };
  tick();
  const q = {
    op: "finishClose" as const,
    room: room.id,
    start,
    token: "b".repeat(32),
    epoch: 1,
    enabled: true,
  };
  const arm = () => plans.request(q, room, "phone");
  const end = () => {
    room.append("assistant", "saved answer");
    event("agent_end");
    tick();
    tick(850);
  };
  return {
    room,
    start,
    plans,
    state,
    q,
    tick,
    arm,
    end,
    event,
    notifications,
    released,
    attempts: () => attempts,
    async finishCheck() {
      confirm.resolve();
      await finished.promise;
      await Promise.resolve();
    },
  };
}

test("only the opted-in running Pocket window closes after the result, grace period and last viewer", async () => {
  const f = managed();
  expect(f.plans.view()).toBeUndefined();
  f.arm();
  expect(f.plans.view()).toEqual({ [f.room.id]: { start: f.q.start, state: "running" } });
  f.end();
  expect(f.notifications.map((x) => x.kind)).toEqual(["started", "finished"]);
  expect(f.plans.state(f.room.id)).toBe("settling");
  f.tick(1999);
  expect(f.attempts()).toBe(0);
  f.state.protected = true;
  f.tick(10000);
  expect(f.attempts()).toBe(0);
  f.plans.resume("phone");
  f.state.protected = false;
  f.tick();
  f.tick();
  expect(f.attempts()).toBe(1);
  expect(f.plans.busy).toBeTrue();
  await f.finishCheck();
  f.tick();
  expect(f.plans.view()).toBeUndefined();
  expect(f.released).toEqual([f.room.id + ":" + f.q.token]);
  expect(f.room.snapshot().rows.at(-1)?.text).toBe("saved answer");
});

test("a reply that asks the owner something keeps the window open for the answer", async () => {
  for (const [text, closes] of [
    ["导出好了。\n\n缺日期的两份要剔除吗？", false],
    ["要剔除缺日期的两份吗？", false],
    ["导出好了，两份缺日期的已剔除。", true],
  ] as const) {
    const h = managed();
    h.arm();
    h.room.receive({
      t: "entry",
      entry: {
        type: "message",
        id: "e1",
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
      },
    } as unknown as HostFrame);
    h.room.receive({ t: "event", event: { type: "agent_end", isTerminal: true } } as unknown as HostFrame);
    h.tick();
    h.tick(850);
    expect([text, !!h.plans.view()?.[h.room.id]]).toEqual([text, closes]);
    h.tick(60_000);
    expect([text, h.attempts()]).toEqual([text, closes ? 1 : 0]);
  }
  // A queued message went out right after the question, so the alert does not say that the task waits.
  const h = managed();
  const say = (id: string, text: string) =>
    h.room.receive({
      t: "entry",
      entry: {
        type: "message",
        id,
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
      },
    } as unknown as HostFrame);
  say("e1", "旧文件也要删掉吗？");
  h.room.receive({ t: "event", event: { type: "agent_end", isTerminal: true } } as unknown as HostFrame);
  h.tick();
  expect(h.room.say("finished", h.start).ask).toBe("旧文件也要删掉吗？");
  await Bun.sleep(5);
  h.event("agent_start");
  h.room.fromAgent("mac", "先留着", "e2");
  h.tick(5);
  expect(h.notifications.map((n) => n.kind)).toEqual(["started", "finished", "started"]);
  expect(h.room.say("finished", h.start)).toEqual({ line: "", ask: "" });
});

test("a run that OMP never ended is reported, but closes nothing", () => {
  const h = managed();
  h.arm();
  h.room.append("assistant", "saved answer");
  // OMP calls itself idle and then says nothing more, for example inside a slow stop hook.
  h.room.receive({
    t: "state",
    state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false },
  } as unknown as HostFrame);
  for (let i = 0; i < 130; i++) h.room.tick();
  h.tick();
  h.tick(850);
  expect(h.notifications.map((n) => n.kind)).toEqual(["started", "finished"]);
  // The page stops promising it at once.
  expect(h.plans.view()).toBeUndefined();
  h.tick(60_000);
  h.event("agent_end");
  h.tick(60_000);
  expect([h.plans.view(), h.attempts()]).toEqual([undefined, 0]);
});

test("OMP starting again without a word does not leave the choice open", () => {
  const h = managed();
  h.arm();
  h.room.append("assistant", "saved answer");
  const end = () =>
    h.room.receive({ t: "event", event: { type: "agent_end", isTerminal: true } } as unknown as HostFrame);
  end();
  h.tick();
  h.tick(850);
  expect(h.plans.state(h.room.id)).toBe("settling");
  // The choice waits for the event about the new run. This one ends before there is any.
  h.event("agent_start");
  h.tick(5);
  expect(h.plans.state(h.room.id)).toBe("settling");
  end();
  h.tick(5000);
  expect([h.plans.view(), h.attempts()]).toEqual([undefined, 0]);
});

test("no opt-in, wrong turn, stale token, viewer, lab, workspace and personal terminals cannot arm", () => {
  const f = managed();
  for (const change of [{ room: crypto.randomUUID() }, { start: f.q.start + 1 }, { token: "0".repeat(32) }])
    expect(() => f.plans.request({ ...f.q, ...change }, f.room, "phone")).toThrow();
  expect(() => f.plans.request(f.q, f.room, "other")).toThrow("stale");
  f.end();
  f.tick(4000);
  expect(() => f.arm()).toThrow("stale");
  expect(f.attempts()).toBe(0);
  for (const bad of [
    managed({ windowId: undefined }),
    managed({ macKey: undefined }),
    managed({ kind: "workspace" }),
    managed({ kind: "lab" }),
    managed({}, "view"),
  ])
    expect(bad.arm).toThrow("notManaged");
});

test("only the owner can cancel the exact turn, including after success while the window is retained", () => {
  for (const settled of [true, false]) {
    const f = managed();
    f.arm();
    if (settled) f.end();
    const undo = { ...f.q, enabled: false };
    expect(() => f.plans.request(undo, f.room, "other")).toThrow("stale");
    expect(() => f.plans.request({ ...undo, start: undo.start - 1 }, f.room, "phone")).toThrow("stale");
    f.plans.request(undo, f.room, "phone");
    if (!settled) f.end();
    f.tick(6000);
    expect(f.plans.view()).toBeUndefined();
    expect(f.attempts()).toBe(0);
  }
});

test("failures, stopped work, missing results, takeover and new activity invalidate the plan", () => {
  for (const mode of [
    "fail",
    "stop",
    "lost",
    "take",
    "new",
    "resultRemoved",
    "changed",
    "noTicket",
    "gone",
  ]) {
    const f = managed();
    f.arm();
    if (mode === "fail" || mode === "stop") f.room.warning(mode === "fail" ? "failed" : "本轮已停止。");
    if (mode === "lost") f.state.stored = false;
    if (mode === "take") f.plans.resume("new controller");
    if (mode === "noTicket") f.plans.observe({ ...f.notifications[0], kind: "finished" });
    f.end();
    if (mode === "new") f.event("agent_start");
    if (mode === "changed") f.room.append("mac", "new request");
    if (mode === "gone") f.state.current = false;
    if (mode === "resultRemoved") f.state.stored = false;
    f.tick(10000);
    expect(f.plans.view()).toBeUndefined();
    expect(f.attempts()).toBe(0);
  }
});

test("revalidate on both sides of native inspection and never retry a refused close", async () => {
  for (const mode of ["protected", "permit", "current", "stored", "take", "new"] as const) {
    const f = managed();
    f.arm();
    f.end();
    f.tick(2000);
    expect(f.attempts()).toBe(1);
    if (mode === "take") f.plans.clear();
    else if (mode === "new") f.event("agent_start");
    else f.state[mode] = mode === "protected";
    await f.finishCheck();
    f.tick(5000);
    expect(f.released).toEqual([]);
    expect(f.attempts()).toBe(1);
    expect(f.plans.view()).toBeUndefined();
    if (mode === "protected") expect(f.room.snapshot().notice).toContain("/resources");
  }
});
