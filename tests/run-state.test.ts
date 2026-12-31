// What the owner is told, and what may be closed, for frames recorded from a
// real OMP. For a new OMP version record them again and compare the two files.
import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { createECDH, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COLLAB_PROMPT_MESSAGE_TYPE, COLLAB_PROTO, type HostFrame } from "@oh-my-pi/pi-wire";
import { ActivityLog, type Activity } from "../src/activity.ts";
import { Brief } from "../src/brief.ts";
import { call, enterTrial, newIdentity, sleeping } from "../src/channel.ts";
import { makeBridge } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { FinishClose } from "../src/finish-close.ts";
import { HostJobs, LATE_MS, UNSEEN_MS } from "../src/host-jobs.ts";
import { MacCatalog } from "../src/mac-catalog.ts";
import { windowState, type WindowEntry } from "../src/mac-windows.ts";
import { commandProcesses, type Processes } from "../src/memory.ts";
import { trackProcess } from "../src/resources.ts";
import { createService } from "../src/service.ts";
import { NAME, Session, type Outbound } from "../src/session.ts";
import { unseal, worker } from "./lock-screen.ts";
import { scratchRoot } from "./scratch.mjs";

afterEach(() => setSystemTime());
type Line = { at: number; f: any };
const sections = new Map(
  readFileSync(join(import.meta.dir, "omp-19.8.15-frames.txt"), "utf8")
    .split(/^# /m)
    .slice(1)
    .map((part): [string, string[]] => {
      const [name, ...lines] = part.trim().split("\n");
      return [name!, lines];
    }),
);
const recording = (name: string): Line[] => sections.get(name)!.map((l) => JSON.parse(l));
const token = "b".repeat(32);
const table = (o: Partial<Processes> = {}): Processes => ({
  since: 1,
  children: new Set(),
  commands: 0,
  alive: () => false,
  ...o,
});
const ends = (l: Line) => l.f.t === "event" && l.f.event.type === "agent_end";
const starts = (l: Line) => l.f.t === "event" && l.f.event.type === "agent_start";

// The recorded frames against a clock that follows the recording, with the
// one-second timer of the service in between.
function play(lines: Line[], o: { plan?: boolean; processes?: () => Processes | undefined } = {}) {
  const live = lines.find((l) => l.f.t === "entry")!;
  const base = Date.parse(live.f.entry.timestamp) - live.at;
  let now = base + lines[0].at;
  setSystemTime(now);
  const sent: Outbound[] = [],
    events: Activity[] = [],
    closed: number[] = [];
  const room = new Session(
    "demo",
    "control",
    "session",
    (m) => sent.push(m),
    () => {},
    () => {},
    false,
    {
      macKey: "abcdef12-1234",
      project: "demo",
      windowId: token,
    },
  );
  // The recorded commands left no process behind unless a test says so.
  room.watchProcesses(o.processes ?? (() => table({ children: new Set([4242]) })));
  const plans = new FinishClose({
    now: () => now,
    changed() {},
    current: () => !room.ended,
    authorized: () => true,
    protected: () => false,
    retained: () => true,
    async release(_room, _token, valid) {
      if (valid()) closed.push(now - base);
    },
  });
  const log = new ActivityLog(
    (e) => {
      events.push(e);
      plans.observe(e, "stored");
    },
    () => now,
  );
  let armed = !o.plan;
  const to = (at: number) => {
    while (now < at) {
      now = Math.min(at, now + 1000);
      setSystemTime(now);
      room.tick();
      log.sample([room.taskState]);
      plans.tick();
    }
  };
  let next = 0;
  // Up to and including the n-th frame that matches, or to the end.
  const until = (match?: (l: Line) => boolean, n = 1) => {
    while (next < lines.length) {
      const line = lines[next++];
      to(base + line.at);
      room.receive(line.f as HostFrame);
      log.sample([room.taskState]);
      const { start, working } = room.taskState;
      if (!armed && working) {
        plans.request(
          { op: "finishClose", room: room.id, start, token, epoch: 1, enabled: true },
          room,
          "phone",
        );
        armed = true;
      }
      if (match?.(line) && !--n) return;
    }
  };
  return {
    room,
    sent,
    events,
    closed,
    plans,
    until,
    wait: (ms: number) => to(now + ms),
    // Without the regular signs of life of a long task.
    kinds: () =>
      events
        .map((e) => e.kind)
        .filter((k) => k !== "progress")
        .join(" "),
    window: (endWork = false) =>
      windowState(
        {
          room,
          leftover: room.leftover,
          attached: false,
          host: { access: "control", participants: 2, inputRequired: false, busy: false },
        } as unknown as WindowEntry,
        endWork,
      ),
  };
}

for (const [name, what] of [
  ["wait", "a background command fetched with the wait tool"],
  ["read", "a background command looked up with read proc://"],
  ["background", "a command that outlives the 60 second window"],
  ["cell", "a Python cell that outlives the 60 second window"],
  ["held", "a command started with & and a timeout"],
  ["killed", "a background command the agent stops itself"],
  ["helper", "a helper agent that works in the background"],
  ["retried", "an overloaded model that answers after a retry"],
  ["failed-job", "a failing background command the agent deals with"],
] as const)
  test(what + " is one task: one notice, then the window closes on request", () => {
    const p = play(recording(name), { plan: true });
    p.until();
    p.wait(5000);
    expect(p.kinds()).toBe("started finished");
    expect(p.room.taskState).toMatchObject({ working: false, result: undefined, leftover: 0 });
    expect(p.closed).toHaveLength(1);
    // Nothing was announced and nothing closed before OMP said the run is over.
    const last = recording(name).filter(ends).at(-1)!;
    expect(last.f.event.isTerminal).toBeTrue();
    expect(p.closed[0]).toBeGreaterThan(last.at);
  });

for (const [name, work] of [
  ["background", "Run the check"],
  ["cell", "Run a long cell"],
  ["held", "Run the check"],
])
  test(name + ": while OMP waits for its job the task goes on and the window stays", () => {
    const p = play(recording(name), { plan: true });
    p.until(ends);
    p.wait(60_000);
    expect(p.room.snapshot()).toMatchObject({
      working: true,
      background: 1,
      backgroundWork: [work], // The agent's own words for the call.
      resumes: true,
    });
    expect(p.kinds()).not.toContain("finished");
    expect(p.window(true)).toBe("busy");
    expect(p.closed).toEqual([]);
    const { start, steps } = p.room.taskState;
    p.until(starts);
    expect(p.room.taskState).toMatchObject({ start, steps });
  });

test("messages written while a background job runs go out one by one after the task", async () => {
  const p = play(recording("background"));
  p.until(ends);
  const uuid = () => crypto.randomUUID();
  expect(p.room.send(uuid(), "followUp", "first").status).toBe("queued");
  expect(p.room.send(uuid(), "followUp", "second").status).toBe("queued");
  await Bun.sleep(260);
  expect(p.sent).toEqual([]);
  p.until();
  await Bun.sleep(260);
  expect(p.sent).toEqual([{ t: "prompt", text: "first", followUp: true }]);
  expect(p.room.snapshot().queue?.items.map((i) => i.text)).toEqual(["second"]);
  p.room.close();
});

test("a command started with & keeps the window, and OMP's own report completes the choice to close", () => {
  const p = play(recording("leftover"), { plan: true });
  p.until(ends);
  p.wait(3000);
  expect(p.kinds()).toBe("started finished");
  expect(p.events.at(-1)).toMatchObject({ leftover: 1, backgroundWork: ["Run the check"] });
  expect(p.plans.view()![p.room.id]).toMatchObject({ state: "running", leftover: 1 });
  expect([p.room.releasable, p.room.closable]).toEqual([true, false]); // The owner can go on writing.
  expect(p.window()).toBe("busy");
  expect(p.window(true)).toBe("idle"); // Closing by hand stays possible.
  expect(p.closed).toEqual([]);
  p.until();
  p.wait(5000);
  expect(p.kinds()).toBe("started finished started finished");
  expect(p.events.at(-1)!.leftover).toBeUndefined();
  expect(p.closed).toHaveLength(1);
});

test("a leftover command is over when its process is gone, even if OMP never reports it", () => {
  let live = table({ children: new Set([4242]), commands: 1 });
  const p = play(recording("quick"), { plan: true, processes: () => live });
  p.until();
  p.wait(3000);
  expect(p.room.leftover).toBe(1);
  expect(p.closed).toEqual([]);
  live = table();
  p.wait(1000);
  expect(p.room.leftover).toBe(0);
  expect(p.closed).toEqual([]); // OMP may be about to report on it.
  p.wait(3000);
  expect(p.closed).toHaveLength(1);
});

test("a named service runs outside OMP, and is over when its own process is", () => {
  let up = true;
  const p = play(recording("service"), { plan: true, processes: () => table({ alive: () => up }) });
  p.until((l) => ends(l) && l.f.event.isTerminal);
  p.wait(3000);
  expect(p.kinds()).toBe("started finished");
  expect(p.room.leftover).toBe(1);
  expect(p.window()).toBe("busy");
  expect(p.closed).toEqual([]);
  up = false;
  p.wait(4000);
  expect(p.room.leftover).toBe(0);
  expect(p.closed).toHaveLength(1);
});

test("the page speaks of a retry until the model answers again", () => {
  const p = play(recording("retried"));
  p.until((l) => l.f.event?.type === "auto_retry_start");
  expect(p.room.snapshot().retry).toBe(1);
  p.until(starts);
  expect(p.room.snapshot().retry).toBe(1);
  p.until((l) => l.f.event?.type === "message_update");
  expect(p.room.snapshot().working).toBeTrue();
  expect(p.room.snapshot().retry).toBeUndefined();
});

test("an overload counts as a failure only when OMP gives up", () => {
  const p = play(recording("gave-up"), { plan: true });
  p.until((l) => l.f.event?.type === "auto_retry_start");
  expect(p.room.snapshot()).toMatchObject({ working: true, retry: 1, notice: "" });
  p.room.send(crypto.randomUUID(), "followUp", "next");
  p.until(ends);
  expect(p.room.taskState.result).toBeUndefined();
  expect(p.room.snapshot().queue?.paused).toBeUndefined();
  p.until((l) => ends(l) && l.f.event.isTerminal);
  p.wait(3000);
  expect(p.kinds()).toBe("started failed");
  expect(p.room.snapshot().queue?.paused).toBe("failed");
  expect(p.plans.view()).toBeUndefined();
  expect(p.closed).toEqual([]);
});

test("OMP is not done while its stop hooks still look at the answer", () => {
  // After a job's report OMP says it is idle, then runs the hooks, then ends the loop.
  const lines = recording("background"),
    end = lines.findLastIndex(ends),
    last = lines[end]!;
  const idle = lines.findLast((l) => l.f.t === "state" && !l.f.state.isStreaming)!;
  const p = play([...lines.slice(0, end), { ...idle, at: last.at }, { ...last, at: last.at + 8000 }], {
    plan: true,
  });
  p.until((l) => l.at === last.at && l.f.t === "state");
  p.wait(7000);
  expect(p.room.taskState.working).toBeTrue();
  expect(p.kinds()).toBe("started");
  expect(p.window(true)).toBe("busy");
  p.until();
  p.wait(5000);
  expect(p.kinds()).toBe("started finished");
  expect(p.closed).toHaveLength(1);
  // An end that never comes cannot keep the phone locked. The last word stands.
  const lost = play([...lines.slice(0, end), { ...idle, at: last.at }]);
  lost.until();
  lost.wait(LATE_MS - 5000);
  expect(lost.kinds()).toBe("started");
  lost.wait(10_000);
  expect(lost.kinds()).toBe("started finished");
  // OMP may still be at work, so only the owner may close the window.
  expect([lost.window(), lost.window(true)]).toEqual(["busy", "idle"]);
});

test("Stop works while OMP only waits, and the command it leaves behind is not lost", () => {
  const lines = recording("stopped");
  const p = play(lines);
  p.until(ends);
  p.room.send(crypto.randomUUID(), "stop", "");
  expect(p.sent).toEqual([{ t: "abort" }]);
  p.until(ends);
  p.wait(2000);
  expect(p.kinds()).toBe("started stopped");
  expect(p.room.leftover).toBe(1);
  expect(p.window()).toBe("busy");
  p.until();
  expect(p.room.leftover).toBe(0);
});

test("Stop is a stop even when OMP waits for something without an id, or never answers", () => {
  const unnamed = recording("stopped").filter((l) => !JSON.stringify(l).includes('"jobId"'));
  const answered = play(unnamed);
  answered.until(ends);
  answered.room.send(crypto.randomUUID(), "stop", "");
  answered.until(ends);
  expect(answered.room.snapshot()).toMatchObject({ working: false, notice: "本轮已停止。" });
  const p = play(unnamed);
  p.until(ends);
  p.wait(30 * 60_000); // For example a helper agent that was woken again.
  expect(p.room.snapshot()).toMatchObject({ working: true, background: 1, resumes: true });
  p.room.send(crypto.randomUUID(), "stop", "");
  p.wait(9000);
  expect(p.room.taskState).toMatchObject({ working: true, stopping: true });
  p.wait(3000);
  expect(p.room.taskState).toMatchObject({ working: false, stopping: false });
  expect([p.window(), p.window(true)]).toEqual(["busy", "idle"]);
  p.until(ends); // The answer after all.
  p.wait(2000);
  expect(p.kinds()).toBe("started stopped");
});

test("Esc on the Mac while OMP only waits is a stop, not a success", () => {
  const p = play(recording("escaped"), { plan: true });
  p.until(ends, 2);
  p.wait(5000);
  expect(p.kinds()).toBe("started stopped");
  expect(p.room.leftover).toBe(1);
  expect(p.window()).toBe("busy");
  p.until();
  p.wait(5000);
  expect(p.room.leftover).toBe(0);
  expect(p.window()).toBe("idle");
  expect(p.closed).toEqual([]);
});

for (const [name, stop] of [
  ["stopped-helper", (p) => p.room.send(crypto.randomUUID(), "stop", "")],
  ["escaped-helper", () => {}], // Esc on the Mac is in the recording.
] as [string, (p: ReturnType<typeof play>) => void][])
  test(name + ": the task is stopped, and the helper agent keeps the window until it is done", () => {
    const p = play(recording(name), { plan: true });
    p.until(ends);
    p.wait(2000);
    expect(p.room.snapshot()).toMatchObject({ working: true, background: 1, resumes: true });
    stop(p);
    p.until(ends);
    p.wait(3000);
    expect(p.kinds()).toBe("started stopped");
    expect(p.room.leftover).toBe(1);
    expect(p.window()).toBe("busy");
    p.until();
    p.wait(5000);
    expect(p.kinds()).toBe("started stopped");
    expect(p.window()).toBe("idle");
    expect(p.closed).toEqual([]);
  });

test("Esc is a stop for a new link too, which knows the job from the history only", () => {
  const p = play(recording("escaped-relinked"));
  p.until(ends);
  p.wait(3000);
  expect(p.room.taskState).toMatchObject({ working: false, result: "stopped", leftover: 1 });
  expect(p.window()).toBe("busy");
});

test("Stop between two attempts of an overloaded model is a stop, not a failure", () => {
  const p = play(recording("stopped-retry"), { plan: true });
  p.until();
  p.wait(3000);
  expect(p.kinds()).toBe("started stopped");
  expect(p.room.leftover).toBe(0);
  expect(p.closed).toEqual([]);
});

test("OMP tidying up its context between tasks is not a task, but not a moment to close", () => {
  const p = play(recording("compacted"));
  p.until((l) => l.f.t === "state" && l.f.state.isCompacting);
  expect(p.window()).toBe("busy");
  p.until();
  p.wait(3000);
  expect(p.kinds()).toBe("started finished started finished started finished");
  expect(p.window()).toBe("idle");
});

test.each([
  ["relinked", ["Run the check"]],
  ["relinked-helper", []], // A helper agent, started without a description.
])("a new link learns from the history what still runs: %s", (name, backgroundWork) => {
  const p = play(recording(name));
  p.until((l) => l.f.t === "snapshot-chunk" && l.f.final);
  expect(p.room.taskState).toMatchObject({ working: false, leftover: 1, backgroundWork });
  expect(p.window()).toBe("busy");
  p.until();
  p.wait(3000);
  expect(p.kinds()).toBe("started finished");
  expect(p.room.leftover).toBe(0);
  expect(p.window()).toBe("idle");
});

test("the link outlives its limit while the task runs, then ends 12 hours after the last one", () => {
  const p = play(recording("background"));
  p.until(ends);
  p.room.expires = Date.now() - 1;
  p.room.expire();
  expect(p.room.ended).toBeFalse();
  p.until();
  p.wait(2000);
  expect(p.kinds()).toBe("started finished");
  const day = 12 * 3600_000;
  expect(p.room.expires - Date.now()).toBeGreaterThan(day - 60_000);
  setSystemTime(Date.now() + day);
  p.room.expire();
  expect(p.room.ended).toBeTrue();
});

test("an OMP that does not say whether its run is over is judged by its job ids", () => {
  const lines = recording("background").map((l) =>
    ends(l) ? { ...l, f: { t: "event", event: { type: "agent_end" } } } : l,
  );
  const p = play(lines, { plan: true });
  p.until(ends);
  p.wait(60_000);
  expect(p.room.snapshot()).toMatchObject({ working: true, background: 1 });
  p.until();
  p.wait(5000);
  expect(p.kinds()).toBe("started finished");
  expect(p.closed).toEqual([]); // As before: a choice made for the first turn only.
});

test("/clear on the Mac ends a waiting run although OMP sends nothing about it", () => {
  const p = play(recording("cleared"), { plan: true });
  p.until(ends);
  // The next frame is the owner's next task. Until then OMP seems to wait, for
  // a command it would have ended after 5 minutes.
  p.wait(5 * 60_000);
  expect(p.room.taskState.working).toBeTrue();
  p.wait(2.5 * 60_000);
  expect(p.kinds()).toBe("started stopped");
  expect(p.room.leftover).toBe(0);
  expect(p.window()).toBe("idle");
  expect(p.closed).toEqual([]);
  p.until();
  p.wait(3000);
  expect(p.kinds()).toBe("started stopped started finished");
});

test("/clear while OMP waits for a helper agent: over two minutes after the helper is gone", () => {
  const p = play(recording("cleared-helper"));
  p.until(ends);
  p.wait(10 * 60_000); // However long the helper takes.
  expect(p.room.taskState.working).toBeTrue();
  p.until();
  p.wait(LATE_MS - 5000);
  expect(p.room.taskState.working).toBeTrue();
  p.wait(10_000);
  expect(p.kinds()).toBe("started stopped");
  expect(p.window()).toBe("idle");
});

test("a helper agent may take long, and OMP a moment to go on after it", () => {
  const p = play(recording("helper"));
  p.until(ends);
  p.wait(10 * 60_000);
  p.until((l) => l.f.t === "bus" && l.f.data.status === "completed");
  p.wait(30_000);
  expect(p.room.taskState.working).toBeTrue();
  p.until();
  p.wait(3000);
  expect(p.kinds()).toBe("started finished");
});

test("without a deadline OMP may wait as long as it takes, and Stop is the way out", async () => {
  const lines = recording("background");
  const details = lines.map((l) => l.f.event?.result?.details ?? l.f.entry?.message?.details);
  for (const d of details) if (d?.async) d.timeoutDisabled = true;
  const p = play(lines);
  p.until(ends);
  p.wait(9 * 3600_000);
  expect(p.room.taskState.working).toBeTrue();
  expect(p.kinds()).toBe("started");
  p.room.send(crypto.randomUUID(), "stop", "");
  p.until(ends); // Without a word from OMP the next frame is hours away. This one is its report.
  expect(p.room.taskState.stopping).toBeFalse();
});

test("job rules: what opens an entry, and every way it closes", () => {
  let now = 1_000_000_000_000;
  let read: Processes | undefined = table({ since: now - 5000 });
  const jobs = new HostJobs(() => now);
  jobs.processes = () => read;
  const later = (ms: number) => ((now += ms), jobs.left());
  const async = (jobId: string, more = {}) =>
    jobs.note({ async: { state: "running", jobId, type: "bash" }, ...more });
  // Started by an earlier OMP on the same conversation.
  jobs.note({ async: { state: "running", jobId: "old", type: "bash" } }, { at: now - 60_000 });
  expect(jobs.left()).toBe(0);
  // Permanent helpers are children too, but not commands.
  read = table({ since: now - 5000, children: new Set([7, 8, 9]) });
  expect(later(2000)).toBe(0);
  // A process number: over when the process is, however long that takes.
  jobs.note({ backgroundJobs: [{ id: "server", pid: 9, observeOnly: true }] });
  expect(later(20 * UNSEEN_MS)).toBe(1);
  read = table({ children: new Set([7]) });
  expect(later(2000)).toBe(0);
  // OMP's own deadline, when the report never comes.
  async("build", { timeoutSeconds: 300 });
  expect(jobs.patience).toBe(300_000 + LATE_MS);
  expect(later(300_000 + LATE_MS - 1)).toBe(1);
  expect(later(1)).toBe(0);
  jobs.note({ backgroundJobs: [{ id: "held", observeOnly: false, deadlineAt: now + 40_000 }] });
  expect(later(40_000 + LATE_MS - 1)).toBe(1);
  expect(later(1)).toBe(0);
  // No deadline, no process number: kept while a command is seen, then for two hours.
  jobs.note({ backgroundJobs: [{ id: "loop", observeOnly: true }] });
  read = table({ children: new Set([7]), commands: 1 });
  expect(later(UNSEEN_MS + 2000)).toBe(1);
  read = table();
  expect(later(UNSEEN_MS - 1000)).toBe(1);
  expect(later(2000)).toBe(0);
  // Every way OMP reports an end.
  for (const [report, status] of [
    [{ op: "wait", jobs: [{ id: "x", status: "completed" }] }, "completed"],
    [{ proc: { job: { id: "x", status: "failed" } } }, "failed"],
    [{ proc: { jobs: [{ id: "x", status: "cancelled" }] } }, "cancelled"],
    [
      { proc: { op: "cancel", jobs: [], cancelled: [{ id: "x", status: "already_completed" }] } },
      "completed",
    ],
    [{ async: { state: "failed", jobId: "x", type: "bash" } }, "failed"],
  ] as const) {
    async("x");
    expect(jobs.patience).toBe(Infinity);
    expect(jobs.note({ jobs: [{ id: "x", status: "running" }] }).settled).toEqual([]);
    expect(jobs.note(report).settled).toEqual([{ jobId: "x", status }]);
    expect(jobs.settle("x")).toBeTrue();
    expect(jobs.left()).toBe(0);
  }
  // After an interruption OMP still reports on them. Otherwise it would have
  // held the run open for them, so they are gone.
  async("x");
  jobs.note({ backgroundJobs: [{ id: "server", observeOnly: true }] });
  jobs.release(true);
  expect(jobs.left()).toBe(2);
  jobs.release(false);
  expect(jobs.left()).toBe(1);
  jobs.clear();
  // Unknown to OMP's messages, but alive.
  read = table({ children: new Set([7]), commands: 1 });
  expect(later(2000)).toBe(1);
});

test("a window without a phone link is read from the conversation file", () => {
  const lines = sections.get("journal")!;
  const at = (test: (e: any) => boolean) => lines.findIndex((l) => test(JSON.parse(l)));
  const started = at((e) => !!e.message?.details?.async),
    boundary = at((e) => e.type === "reset_boundary");
  expect(started).toBeGreaterThan(-1);
  expect(boundary).toBeGreaterThan(started);
  const count = (part: string[]) => {
    const jobs = new HostJobs(() => Date.parse(JSON.parse(lines[boundary]!).timestamp));
    jobs.replay(part);
    return jobs.left();
  };
  expect(count(lines.slice(0, started))).toBe(0);
  expect(count(lines.slice(0, boundary))).toBe(1);
  expect(count(lines.slice(0, boundary + 1))).toBe(0);
  expect(count(["{broken", ...lines.slice(0, boundary)])).toBe(1);
  const helper = sections.get("journal-helper")!,
    report = helper.findIndex((l) => JSON.parse(l).customType === "async-result");
  const agents = (part: string[]) => {
    const jobs = new HostJobs(() => Date.parse(JSON.parse(part.at(-1)!).timestamp));
    jobs.replay(part);
    return jobs.left();
  };
  expect(agents(helper.slice(0, report))).toBe(1);
  expect(agents(helper)).toBe(0);
});

test("the question at the end of a conversation file keeps a window without a phone link", () => {
  const now = Date.now(),
    line = (o: object, age = 60_000) =>
      JSON.stringify({ id: crypto.randomUUID(), timestamp: new Date(now - age).toISOString(), ...o });
  const omp = (text: string, stopReason = "stop") => ({
      type: "message",
      message: { role: "assistant", stopReason, content: [{ type: "text", text }] },
    }),
    mac = { type: "message", message: { role: "user", content: "核对样本" } },
    phone = {
      type: "custom_message",
      customType: "collab-prompt",
      content: "剔除",
      details: { from: "Pocket" },
    },
    question = omp("清单整理好了。缺日期的两份要剔除吗？");
  const cases: [string, string[], boolean][] = [
    ["asked", [line(mac), line(question)], true],
    ["asked, then a report", [line(mac), line(question), "{broken", line(omp("后台的检查通过了。"))], true],
    ["answered on the Mac", [line(question), line(mac)], false],
    ["answered on the phone", [line(question), line(phone)], false],
    ["answered with a skill", [line(question), line(skill("user").raw)], false],
    ["told to go on", [line(question), line(goOn({ userInitiated: true }).raw)], false],
    ["reminded by OMP", [line(question), line(goOn({ synthetic: true }).raw)], true],
    ["cleared", [line(question), line({ type: "reset_boundary" })], false],
    ["a day ago", [line(question, 25 * 3600_000)], false],
    ["nothing asked", [line(mac), line(omp("清单整理好了。"))], false],
    ["still at it", [line(mac), line(omp("先看目录，好吗？", "toolUse"))], false],
  ];
  for (const [name, lines, asks] of cases) {
    const brief = new Brief();
    brief.replay(lines);
    expect([name, brief.asks()]).toEqual([name, asks]);
    const entry = {
      asks,
      attached: false,
      host: { access: "control", participants: 1, inputRequired: false, busy: false },
    } as unknown as WindowEntry;
    expect([name, windowState(entry), windowState(entry, true)]).toEqual([
      name,
      asks ? "waiting" : "idle",
      "idle",
    ]);
  }
});

// The list of windows on the Mac, with one window in it that no phone is linked to. Only OMP's
// own answer and the look at its process are made up.
test("nothing automatic closes such a window either, and what is in doubt stays open", async () => {
  const root = mkdtempSync(join(scratchRoot(), "opk-window-")),
    tmux = join(root, "bin/tmux"),
    which = spyOn(Bun, "which").mockReturnValue(tmux),
    id = crypto.randomUUID(),
    key = id.slice(0, 13),
    file = join(root, "agent/sessions/demo/2026-12-28_" + id + ".jsonl"),
    bridge = makeBridge(),
    socket = join(root, "data/mac.tmux.sock");
  for (const dir of ["agent", "agent/sessions", "agent/sessions/demo", "bin", "data"])
    mkdirSync(join(root, dir), { mode: 0o700 });
  const pane = ["mac-" + id, process.pid, 0, 1, 1, 0, 0, 1, 1, "%1"].join("\t");
  writeFileSync(tmux, `#!/bin/sh\necho '${pane}'\n`, { mode: 0o700 });
  const mux = Bun.listen({ unix: socket, socket: { data() {} } });
  chmodSync(socket, 0o600);
  // Nobody has seen the reply of this session.
  let unseen = false;
  const catalog = new MacCatalog(bridge, {
    client: { cwd: root, env: {}, binary: "omp" },
    data: join(root, "data"),
    agent: join(root, "agent"),
    ignore: () => undefined,
    unseen: (session) => unseen && session === id,
  });
  const host = {
    ...{ sessionId: id, pid: process.pid, access: "control", participants: 1 },
    ...{ inputRequired: false, busy: false },
  };
  Object.assign(catalog, {
    active: () => [host],
    own: (h: typeof host, saved: { last: number }) => ({
      ...{ key, token, host: h, attached: false, activity: "1", fileStamp: saved.last },
    }),
  });
  const said = (role: string, text: string, more = {}) => ({
    ...{ type: "message", id: "e", parentId: null, timestamp: new Date().toISOString() },
    message: { role, stopReason: "stop", content: [{ type: "text", text }], ...more },
  });
  let written = Date.now() - 60_000;
  const write = (...entries: object[]) => {
    const head = { type: "session", id, cwd: root, timestamp: new Date().toISOString() };
    writeFileSync(file, [head, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n", { mode: 0o600 });
    utimesSync(file, new Date(), new Date((written += 1000)));
  };
  // Refused for a reason, or "closed" once every check has passed. Then this test steps back.
  const close = (automatic: boolean, endWork = false) => {
    let steps = 0;
    return catalog.park(key, token, () => !steps++, automatic, undefined, endWork).catch((e) => e.message);
  };
  const state = () => catalog.samples().map((w) => [w.reason, w.leftover])[0];
  try {
    write(said("user", "核对样本"), said("assistant", "清单整理好了。缺日期的两份要剔除吗？"));
    expect([state(), await close(true), await close(false)]).toEqual([
      ["waiting", undefined],
      "waiting",
      "closed",
    ]);
    write(said("assistant", "清单整理好了。缺日期的两份要剔除吗？"), said("user", "剔除"));
    expect([state(), await close(true)]).toEqual([["idle", undefined], "closed"]);
    // A reply that nobody has seen keeps the window from being closed for idleness, and from that alone:
    // what else closes by itself, on success or with all that are idle, gets through.
    unseen = true;
    expect([state(), await close(true), await close(false)]).toEqual([
      ["unseen", undefined],
      "closed",
      "closed",
    ]);
    // The looks of ten minutes close nothing. Once it is seen the five minutes begin. What they would close is
    // only counted: the process of this window is this test.
    let at = Date.now(),
      closed = 0;
    const park = spyOn(catalog, "park").mockImplementation(async () => (closed++, { status: "parked" }));
    const looks = (count: number) => {
      for (; count; count--) catalog.background((at += 15_000));
      return closed;
    };
    expect(looks(40)).toBe(0);
    unseen = false;
    expect([looks(20), looks(1)]).toEqual([0, 1]);
    park.mockRestore();
    unseen = true;
    const details = { async: { state: "running", jobId: "check-1", type: "bash" } };
    write(said("toolResult", "", { toolName: "bash", toolCallId: "c1", details }));
    // Work that is left counts before that.
    expect([state(), await close(true), await close(false), await close(false, true)]).toEqual([
      ["busy", 1],
      "background",
      "background",
      "closed",
    ]);
    unseen = false;
    // OMP wrote on while the file was read.
    expect((catalog as any).unattended(host, { file, last: 1 })).toEqual({ leftover: 1 });
    // Once the clock was set on, as in WSL2 after the computer slept, Linux dates the start of OMP
    // later than its jobs. OMP was online before them. One that came online after them never had them.
    const ago = (hours: number) => Date.now() - hours * 3600_000;
    const job = said("toolResult", "", { toolName: "bash", toolCallId: "c1", details });
    for (const [startedAt, left] of [
      [ago(2), ["busy", 1]],
      [Date.now(), ["idle", undefined]],
    ]) {
      Object.assign(host, { startedAt });
      write({ ...job, timestamp: new Date(ago(1)).toISOString() });
      expect(state()).toEqual(left as any);
    }
    const room = new Session("demo", "control", "session", ...([() => {}, () => {}, () => {}] as const));
    trackProcess(room, process.pid, ago(2));
    expect((room as any).jobs.processes().since).toBeWithin(ago(2) - 5000, ago(2) + 1);
    room.close();
  } finally {
    which.mockRestore();
    catalog.shutdown();
    bridge.close();
    mux.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("only commands that OMP marked as its own count, not every child process", async () => {
  const run = (env: Record<string, string>) =>
    Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 20000)"], {
      env: { PATH: "/usr/bin:/bin", ...env },
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
  const started = Date.now();
  const mine = run({ OMP_BASH_SESSION: "s@" + process.pid }),
    helper = run({}),
    foreign = run({ OMP_BASH_SESSION: "s@1" });
  try {
    await Bun.sleep(200);
    const seen = commandProcesses(process.pid)!;
    for (const child of [mine, helper, foreign]) expect(seen.children.has(child.pid)).toBeTrue();
    expect(seen.commands).toBe(1);
    // Not the age of this process: a shell that ran tsc first may have turned into it.
    expect(Math.abs(commandProcesses(mine.pid)!.since - started)).toBeLessThan(1000);
    expect(seen.since).toBeLessThanOrEqual(started);
    expect(seen.alive(mine.pid)).toBeTrue();
    mine.kill();
    await mine.exited;
    expect(commandProcesses(process.pid)!.commands).toBe(0);
    expect(seen.alive(mine.pid)).toBeFalse();
  } finally {
    for (const child of [mine, helper, foreign]) child.kill();
  }
});

test("an open phone page does not make the wait for a job run out sooner", async () => {
  const bridge = makeBridge(() => {});
  try {
    const room = new Session(
      "demo",
      "control",
      "session",
      () => {},
      () => {},
      () => {},
      false,
      {
        macKey: "abcdef12-1234",
        project: "demo",
      },
    );
    bridge.sessions.set(room.id, room);
    room.receive({
      t: "welcome",
      proto: COLLAB_PROTO,
      header: { type: "session", id: "session", cwd: "", timestamp: "", title: "Example" },
      entryCount: 0,
      state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false },
      agents: [],
      readOnly: false,
    } as any);
    const tell = (event: object) => room.receive({ t: "event", event } as any);
    tell({ type: "agent_start" });
    tell({
      type: "tool_execution_end",
      toolCallId: "a",
      toolName: "bash",
      result: { details: { async: { state: "running", jobId: "job-1", type: "bash" }, timeoutSeconds: 10 } },
    });
    tell({ type: "agent_end", isTerminal: false, awaitingAsyncWork: true });
    // Every poll asks for a snapshot, several times a second while any session writes.
    for (let i = 0; i < 1000; i++) bridge.snapshot();
    expect(room.taskState.working).toBe(true);
    expect(room.taskState.result).toBeUndefined();
    // The seconds come from the bridge's own timer, once each.
    let seconds = 0;
    room.tick = () => void seconds++;
    await Bun.sleep(1200);
    expect(seconds).toBeWithin(1, 3);
  } finally {
    bridge.close();
  }
});

// A conversation written here, in the order the recordings show: a run starts before
// the message that began it.
type Told =
  | { by: "mac" | "phone" | "guest" | "omp"; say: unknown; stop?: string; error?: string }
  | { job: string; end: string }
  // As OMP wrote it, for what has no words of its own here.
  | { raw: object };
let written = 0;
function entry(m: Told, at: number) {
  const base = { id: "e" + ++written, parentId: null, timestamp: new Date(at).toISOString() };
  if ("raw" in m) return { ...base, ...m.raw };
  if ("job" in m)
    return {
      ...base,
      type: "custom_message",
      customType: "async-result",
      content: "",
      display: true,
      details: { jobs: [{ jobId: m.job, status: m.end, type: "bash" }] },
    };
  return m.by === "phone" || m.by === "guest"
    ? {
        ...base,
        type: "custom_message",
        customType: COLLAB_PROMPT_MESSAGE_TYPE,
        content: m.say,
        display: true,
        details: { from: m.by === "phone" ? NAME : "Another guest" },
      }
    : {
        ...base,
        type: "message",
        message: {
          role: m.by === "mac" ? "user" : "assistant",
          content: m.by === "mac" ? m.say : [{ type: "text", text: m.say }],
          stopReason: m.stop ?? "stop",
          timestamp: at,
          ...(m.error ? { errorMessage: m.error } : {}),
        },
      };
}
const welcome = (entryCount = 0, more = {}) => ({
  t: "welcome",
  proto: COLLAB_PROTO,
  header: { type: "session", id: "session", cwd: "", timestamp: "", title: "Example" },
  entryCount,
  state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false, ...more },
  agents: [],
  readOnly: false,
});
// A command that OMP moved to the background and will report on.
const moved = (jobId: string) => ({
  type: "tool_execution_end",
  toolCallId: "call-" + jobId,
  toolName: "bash",
  result: { details: { async: { state: "running", jobId, type: "bash" } } },
});
function chat(history: Told[] = [], age = 0, state = {}) {
  let now = Date.parse("2026-12-28T05:00:00Z");
  setSystemTime(now);
  const sent: Outbound[] = [],
    events: Activity[] = [];
  const room = new Session(
    "样本核对",
    "control",
    "session",
    (m) => sent.push(m),
    () => {},
    () => {},
    false,
    { macKey: "abcdef12-1234", project: "demo", windowId: token },
  );
  room.watchProcesses(() => table());
  const log = new ActivityLog(
    (e) => events.push(e),
    () => now,
  );
  const sample = () => log.sample([room.taskState]);
  const frame = (f: object) => {
    room.receive(f as HostFrame);
    sample();
  };
  const c = {
    room,
    sent,
    events,
    event: (event: object) => frame({ t: "event", event }),
    tell: (m: Told) => frame({ t: "entry", entry: entry(m, now) }),
    start: () => c.event({ type: "agent_start" }),
    end: (isTerminal = true) => c.event({ type: "agent_end", isTerminal }),
    // One whole run, and the moment after which it is reported.
    run(...all: Told[]) {
      c.start();
      for (const m of all) c.tell(m);
      c.end();
      c.wait(1000);
    },
    job: (jobId: string) => c.event(moved(jobId)),
    state: (more: object) => frame({ t: "state", state: welcome(0, more).state }),
    wait(ms: number) {
      for (const to = now + ms; now < to; ) {
        now = Math.min(to, now + 1000);
        setSystemTime(now);
        room.tick();
        sample();
      }
    },
    skip(ms: number) {
      now += ms;
      setSystemTime(now);
    },
    kinds: () => events.map((e) => e.kind).join(" "),
    window: (byHand = false) =>
      windowState(
        {
          room,
          leftover: room.leftover,
          attached: false,
          host: { access: "control", participants: 2, inputRequired: false, busy: false },
        } as unknown as WindowEntry,
        byHand,
      ),
  };
  room.receive(welcome(history.length, state) as any);
  if (history.length)
    room.receive({
      t: "snapshot-chunk",
      final: true,
      entries: history.map((m, i) => entry(m, now - age - (history.length - i) * 1000)),
    } as any);
  return c;
}
const asked = "清单已整理好，共 24 行，缺日期的两份单独列在最后。\n\n缺日期的两份要剔除吗？";
const told = "清单已整理好，共 24 行，缺日期的两份单独列在最后，编号也都核对过了。";
const request: Told = { by: "mac", say: "核对样本" };
// As OMP 19.8.15 writes them: a call of a skill, and a word that makes the agent go on.
const skill = (attribution: string, customType = "skill-prompt") => ({
  raw: { type: "custom_message", customType, content: "", display: true, attribution },
});
const goOn = (more: object) => ({
  raw: { type: "message", message: { role: "developer", content: "", attribution: "agent", ...more } },
});

test("a run that ends with a question waits for the owner, until they write or a day has passed", () => {
  const ask = () => {
    const c = chat();
    c.start();
    c.tell(request);
    c.tell({ by: "omp", say: asked });
    // The run may still go on. Only its end makes this a question to the owner.
    expect([c.room.asks, c.room.snapshot().asks]).toEqual([false, undefined]);
    c.end();
    expect([c.room.asks, c.room.snapshot().asks, c.room.taskState.asks]).toEqual([true, true, true]);
    c.wait(1000);
    expect(c.kinds()).toBe("started finished");
    expect(c.events[1].asks).toBeTrue();
    return c;
  };
  const answers: [string, (c: ReturnType<typeof chat>) => void][] = [
    ["on the Mac", (c) => c.tell({ by: "mac", say: "剔除" })],
    ["on the Mac, a picture without a word", (c) => c.tell({ by: "mac", say: [{ type: "image" }] })],
    ["on another phone", (c) => c.tell({ by: "phone", say: "剔除" })],
    ["in another program", (c) => c.tell({ by: "guest", say: "剔除" })],
    ["on the Mac, by calling a skill", (c) => c.tell(skill("user"))],
    ["on the Mac, with the answer to a side question", (c) => c.tell(skill("user", "btw-inject"))],
    ["on the Mac, by telling OMP to go on", (c) => c.tell(goOn({ userInitiated: true }))],
  ];
  for (const [where, answer] of answers) {
    const c = ask();
    c.start();
    // Who began this run shows in the next frame. Until then the question stands.
    expect([where, c.room.asks]).toEqual([where, true]);
    answer(c);
    c.end();
    c.wait(1000);
    expect([where, c.room.asks]).toEqual([where, false]);
  }
  // From this phone it counts as soon as it is on its way.
  const sending = ask();
  sending.room.send(crypto.randomUUID(), "followUp", "剔除");
  expect(sending.room.asks).toBeFalse();
  // Or when it was written before the question came. A queue that was held up answers nothing.
  const early = chat();
  early.start();
  early.tell(request);
  early.room.send(crypto.randomUUID(), "followUp", "剔除");
  early.tell({ by: "omp", say: asked });
  early.end();
  expect(early.room.asks).toBeFalse();
  early.room.pauseQueue("manual");
  expect(early.room.asks).toBeTrue();
  const queued = ask();
  queued.state({ queuedMessageCount: 1 });
  expect(queued.room.asks).toBeFalse();
  const late = ask();
  late.skip(24 * 3600_000 - 5000);
  expect(late.room.asks).toBeTrue();
  late.skip(5000);
  expect(late.room.asks).toBeFalse();
});

test("OMP going on by itself does not answer a question to the owner", () => {
  const c = chat();
  c.run(request, { by: "omp", say: asked });
  for (const say of [
    "后台的检查通过了。",
    "",
    "后台又跑了一遍，结果和前面一致，" + "没有新的问题，".repeat(9),
  ]) {
    c.run({ job: "bg-1", end: "completed" }, { by: "omp", say });
    expect([say, c.room.asks]).toEqual([say, true]);
  }
  // The last of them is a result of its own. The question stays above it, so it is cut like one.
  expect(c.room.say("finished", 0)).toEqual({
    ask: "缺日期的两份要剔除吗？",
    line: "后台又跑了一遍，结果和前面一致，" + "没有新的问题，".repeat(6) + "没…",
  });
  // Not even by failing, or by ending without a word.
  c.run({ job: "bg-2", end: "completed" }, { by: "omp", say: "", stop: "error" });
  expect([c.events.at(-1)!.kind, c.room.asks]).toEqual(["failed", true]);
  c.run();
  expect(c.events.at(-1)).toMatchObject({ kind: "finished", asks: true });
  expect(c.room.asks).toBeTrue();
  // Nor with a skill or a reminder of its own, or with a message from another agent.
  for (const first of [
    skill("agent"),
    skill("user", "goal-continuation"),
    goOn({ synthetic: true }),
    { raw: { type: "message", message: { role: "user", content: "看完了", attribution: "agent" } } },
  ]) {
    c.run(first, { by: "omp", say: "后台又看了一遍。" });
    expect([first, c.room.asks]).toEqual([first, true]);
  }
  c.start();
  c.tell({ job: "bg-3", end: "completed" });
  expect([c.room.taskState.working, c.room.asks]).toEqual([true, true]);
});

test("a question on the way to the result is not one to the owner", () => {
  const c = chat();
  c.start();
  c.tell(request);
  c.job("bg-1");
  c.tell({ by: "omp", say: "测试在后台跑。要不要先看说明？" });
  c.end(false);
  c.wait(5000);
  expect(c.room.asks).toBeFalse();
  c.start();
  c.tell({ job: "bg-1", end: "completed" });
  c.tell({ by: "omp", say: told });
  c.end();
  c.wait(1000);
  expect([c.kinds(), c.room.asks]).toEqual(["started finished", false]);
  // Followed by a short addition only, it is still the last thing the owner was asked.
  const b = chat();
  b.start();
  b.tell(request);
  b.job("bg-1");
  b.tell({ by: "omp", say: asked });
  b.end(false);
  b.start();
  b.tell({ job: "bg-1", end: "completed" });
  b.tell({ by: "omp", say: "后台的检查通过了。" });
  b.end();
  expect(b.room.asks).toBeTrue();
  expect(b.room.say("finished", 0)).toEqual({
    ask: "缺日期的两份要剔除吗？",
    line: "清单已整理好，共 24 行，缺日期的两份单独列在最后。",
    note: "后台的检查通过了。",
  });
});

test("a helper agent that failed is news, however OMP learned of it", () => {
  const c = chat();
  c.run(request, { by: "omp", say: told });
  // OMP goes on by itself, starts a helper in the background and fetches its result with `wait`.
  c.start();
  c.event({ type: "tool_execution_start", toolCallId: "task-1", toolName: "task", args: {} });
  c.event({
    type: "tool_execution_end",
    toolCallId: "task-1",
    toolName: "task",
    result: { details: { async: { state: "running", jobId: "Helper", type: "task" } } },
  });
  c.event({
    type: "tool_execution_end",
    toolCallId: "wait-1",
    toolName: "wait",
    result: { details: { jobs: [{ jobId: "Helper", status: "failed", type: "task" }] } },
  });
  c.tell({ by: "omp", say: "编号检查没有做完。" });
  c.end();
  c.wait(3000);
  expect(c.events.at(-1)).toMatchObject({ kind: "finished" });
  expect(c.events.at(-1)!.adds).toBeUndefined();
  expect(c.room.say("finished", 0).line).toBe("编号检查没有做完。");
});

test("OMP adding to its result is told apart from a new result and from the owner", () => {
  const c = chat();
  c.run(request, { by: "omp", say: told });
  const last = () => {
    const [end, start] = c.events.slice().reverse();
    return { own: start.own, adds: end.adds, leftover: end.leftover };
  };
  expect(last()).toEqual({ own: undefined, adds: undefined, leftover: undefined });
  c.run({ job: "bg-1", end: "completed" }, { by: "omp", say: "后台的检查通过了。" });
  expect(last()).toMatchObject({ own: true, adds: true });
  // Without a word there is nothing new either.
  c.run({ job: "bg-2", end: "completed" }, { by: "omp", say: "" });
  expect(last()).toMatchObject({ own: true, adds: true });
  // Longer, later, a question or a failed command: that is news.
  for (const [end, say] of [
    ["completed", told + "后台的检查也通过了。"],
    ["completed", "要现在合并吗？"],
    ["failed", "后台的检查没通过。"],
  ]) {
    const d = chat();
    d.run(request, { by: "omp", say: told });
    d.run({ job: "bg-1", end }, { by: "omp", say });
    expect([say, d.events.at(-1)!.adds]).toEqual([say, undefined]);
    expect([say, d.room.taskState.adds]).toEqual([say, false]);
  }
  // The same when the agent looks the failed command up itself, before its run is over.
  const looked = chat();
  looked.start();
  looked.tell(request);
  looked.job("bg-1");
  looked.tell({ by: "omp", say: told });
  looked.end(false);
  looked.start();
  const jobs = [{ id: "bg-1", type: "bash", status: "failed" }];
  looked.event({
    ...{ type: "tool_execution_end", toolCallId: "w", toolName: "wait" },
    result: { details: { op: "wait", jobs } },
  });
  looked.tell({ by: "omp", say: "后台的检查没通过。" });
  looked.end();
  expect(looked.room.say("finished", 0)).toEqual({ ask: "", line: "后台的检查没通过。" });
  const later = chat();
  later.run(request, { by: "omp", say: told });
  later.wait(16 * 60_000);
  later.run({ job: "bg-1", end: "completed" }, { by: "omp", say: "后台的检查通过了。" });
  expect(later.events.at(-1)!.adds).toBeUndefined();
  // The owner's next request has a result of its own, however short.
  c.run({ by: "mac", say: "谢谢" }, { by: "omp", say: "不客气。" });
  expect(last()).toMatchObject({ own: undefined, adds: undefined });
});

test("a run that follows at once leaves the result before it as it was", () => {
  for (const [first, own] of [
    [{ job: "bg-1", end: "completed" }, true],
    [{ by: "mac", say: "另外看一下说明" }, undefined],
  ] as [Told, true | undefined][]) {
    const c = chat();
    c.start();
    c.tell(request);
    c.tell({ by: "omp", say: asked });
    c.end();
    c.skip(200);
    c.start();
    c.tell(first);
    expect(c.kinds()).toBe("started finished started");
    // Who wrote at once needs no reminder of the question.
    expect([own, c.events[1].asks, c.events[2].own]).toEqual([own, own, own]);
    expect([own, c.room.asks]).toEqual([own, !!own]);
  }
});

test("who began a run is clear from the first thing OMP does in it", () => {
  const text = [{ type: "text", text: "正在看结果" }];
  for (const event of [
    { type: "message_update", message: { role: "assistant", content: text } },
    { type: "tool_execution_start", toolCallId: "t", toolName: "bash", intent: "看结果" },
  ]) {
    const c = chat();
    c.run(request, { by: "omp", say: told });
    c.start();
    c.wait(5000);
    expect(c.kinds()).toBe("started finished");
    c.event(event);
    expect(c.events.at(-1)).toMatchObject({ kind: "started", own: true });
  }
  // The owner writes while OMP waits for a command: a task of its own from there on.
  const c = chat();
  c.start();
  c.tell(request);
  c.job("bg-1");
  c.end(false);
  c.wait(60_000);
  c.start();
  const { start } = c.room.taskState;
  c.tell({ by: "mac", say: "另外看一下说明" });
  expect(c.room.taskState).toMatchObject({ start: start + 60_000, steps: 0, unclear: false });
});

test("a new link knows from the history what the last reply asked", () => {
  const cases: [Told[], number, boolean][] = [
    [[request, { by: "omp", say: asked }], 0, true],
    [[request, { by: "omp", say: asked }, { by: "phone", say: "剔除" }], 0, false],
    [[request, { by: "omp", say: asked }, { by: "omp", say: "后台的检查通过了。" }], 0, true],
    [[request, { by: "omp", say: asked }, { by: "mac", say: [{ type: "image" }] }], 0, false],
    [[request, { by: "omp", say: asked }], 24 * 3600_000, false],
    [[request, { by: "omp", say: told }], 0, false],
  ];
  for (const [history, age, asks] of cases) {
    const c = chat(history, age);
    expect([history.length, age, c.room.asks]).toEqual([history.length, age, asks]);
  }
  // While OMP is still at it, nobody knows yet whether this was its last word.
  const c = chat([request, { by: "omp", say: asked }], 0, { isStreaming: true });
  expect(c.room.asks).toBeFalse();
  c.end();
  expect(c.room.asks).toBeTrue();
  // It has been at it since the owner last said something, in words or with a skill.
  for (const last of [{ by: "phone", say: "剔除" } as Told, skill("user")]) {
    const c = chat([request, { by: "omp", say: asked }, last], 60_000, { isStreaming: true });
    expect([last, Date.now() - c.room.taskState.start]).toEqual([last, 61_000]);
  }
  expect(chat([request, { by: "omp", say: asked }]).room.taskState.start).toBe(0);
});

test("the workbench line says what the alert says", () => {
  const c = chat(),
    ticket = (kind = "finished", at = Date.now(), reply = true, start = 0) =>
      c.room.summary({ kind, start, at, reply });
  c.run(request, { by: "omp", say: told });
  expect(ticket()).toEqual({ note: told });
  const first = Date.now();
  c.wait(1000);
  c.run({ job: "bg-1", end: "completed" }, { by: "omp", say: "后台的检查通过了。" });
  expect(ticket()).toEqual({ note: told + "后台的检查通过了。" });
  expect(ticket("finished", first)).toEqual({ note: told });
  const before = Date.now();
  c.wait(1000);
  c.run({ job: "bg-2", end: "completed" }, { by: "omp", say: asked });
  expect(ticket()).toEqual({
    note: "缺日期的两份要剔除吗？清单已整理好，共 24 行，缺日期的两份单独列在最后。",
    asks: true,
  });
  // An older ticket gets neither the words nor the question of a later reply, nor does a
  // later one that came without words.
  expect(ticket("finished", before)).toEqual({});
  expect(ticket("finished", Date.now() + 9000, false, Date.now() + 5000)).toEqual({});
  for (const kind of ["stopped", "review"]) expect([kind, ticket(kind)]).toEqual([kind, {}]);
  // A failure has its reason from its own run, or none.
  const failed = chat(),
    why = (from: number, to: number) =>
      failed.room.summary({ kind: "failed", start: Date.now() - from, at: Date.now() - to, reply: false })
        .why;
  failed.room.failed("529 overloaded_error");
  failed.wait(60_000);
  expect([why(90_000, 30_000), why(30_000, 0), why(120_000, 90_000)]).toEqual(["busy", undefined, undefined]);
  // Answered, it is a result like any other.
  c.start();
  c.tell({ by: "mac", say: "剔除" });
  expect(ticket()).toEqual({ note: "清单已整理好，共 24 行，缺日期的两份单独列在最后。" });
  // The question itself may have to stay on the Mac.
  const secret = chat();
  secret.run(request, { by: "omp", say: "配置改好了。\n\n密码是 hunter2 对吗？" });
  expect(secret.room.summary({ kind: "finished", start: 0, at: Date.now(), reply: true })).toEqual({
    note: "配置改好了。",
    asks: true,
  });
});

test("nothing automatic closes a window whose reply waits for the owner, who may close it", () => {
  const c = chat();
  c.run(request, { by: "omp", say: asked });
  expect(c.room.releasable).toBeTrue();
  expect([c.window(), c.window(true), c.room.closable]).toEqual(["waiting", "idle", false]);
  // The link stays too, or the question would leave the phone with it.
  c.skip(13 * 3600_000);
  c.room.expire();
  expect(c.room.ended).toBeFalse();
  c.skip(11 * 3600_000);
  expect([c.window(), c.room.closable]).toEqual(["idle", true]);
  c.room.expire();
  expect(c.room.ended).toBeTrue();
});

test("a window whose run never got its end stays open until OMP speaks again", () => {
  for (const stop of [false, true]) {
    const c = chat();
    c.start();
    c.tell(request);
    c.event({
      type: "tool_execution_end",
      toolCallId: "a",
      toolName: "bash",
      result: { details: { async: { state: "running", jobId: "bg-1", type: "bash" }, timeoutSeconds: 1 } },
    });
    c.tell({ by: "omp", say: told });
    c.room.receive({
      t: "state",
      state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false },
    } as any);
    if (stop) c.room.send(crypto.randomUUID(), "stop", "");
    c.wait(LATE_MS + 10_000);
    expect([stop, c.kinds().split(" ").at(-1)]).toEqual([stop, stop ? "stopped" : "finished"]);
    expect([stop, c.window(true)]).toEqual([stop, "idle"]);
    expect([stop, c.window(), c.room.closable]).toEqual([stop, "busy", false]);
    c.end();
    expect([stop, c.window(), c.room.closable]).toEqual([stop, "idle", true]);
  }
});

test("an end that never comes holds up neither a later task nor the message written for after it", async () => {
  const c = chat();
  // The first run ends as it should, and nothing is left of it for the second one.
  c.run(request, { by: "omp", say: told });
  c.start();
  c.tell({ by: "mac", say: "再核对编号" });
  expect(c.room.send(crypto.randomUUID(), "followUp", "接着发布").status).toBe("queued");
  c.tell({ by: "omp", say: "编号没有断，都对得上。" });
  c.state({ isStreaming: false });
  c.wait(LATE_MS - 5000);
  expect(c.kinds()).toBe("started finished started");
  expect(c.sent).toEqual([]);
  c.wait(10_000);
  expect(c.kinds()).toBe("started finished started finished");
  // OMP sends nothing more by itself, so nothing else would send this one.
  await Bun.sleep(260);
  expect(c.sent).toEqual([{ t: "prompt", text: "接着发布", followUp: true }]);
  c.room.close();
});

// The whole way. OMP's frames go to the real service, the page talks to it through its encrypted
// channel, the alert is encrypted for a phone, and the phone's worker shows it. The one-second
// timers are turned by hand. The push service is answered here, so nothing leaves this computer.
const minute = 60_000;
async function openPocket(root: string, detail = true) {
  let now = +new Date(2026, 11, 28, 14, 0),
    seconds: (() => void)[] = [],
    late: { payload: any; until: number } | undefined;
  setSystemTime(now);
  const host = "desk.example.net",
    endpoint = "https://web.push.apple.com/QAtoken",
    pair = createECDH("prime256v1"),
    auth = randomBytes(16),
    phone = worker(),
    devices = new Devices(root),
    { fetch: send, setInterval: every } = globalThis;
  pair.generateKeys();
  let socket = "",
    serial = 0,
    organizer: Desk["organizer"],
    app: Awaited<ReturnType<typeof createService>>;
  async function start() {
    seconds = [];
    socket = join(root, "web" + ++serial + ".sock");
    globalThis.setInterval = ((turn: () => void) => {
      seconds.push(turn);
      return every(() => {}, 2 ** 30);
    }) as any;
    try {
      app = await createService({
        trial: {
          socket,
          host,
          allow: async () => true,
          ensureRoom: async () => {},
          terminal: {
            devices,
            port: 0,
            open: (b) => {
              const desk = new Desk(b, { work: join(root, "work"), data: join(root, "data") });
              // As the Mac's own list of windows would.
              organizer = desk.organizer;
              Object.assign(organizer, { identity: (ref: string) => ref.slice(2).padEnd(64, "0") });
              return desk;
            },
          },
        },
      });
    } finally {
      globalThis.setInterval = every;
    }
  }
  const t = {
    phone,
    sent: [] as { at: number; ttl: number; payload: any }[],
    // What the push service answers next, and whether the phone is within reach.
    answers: [] as (number | "none")[],
    online: true,
    page: undefined as any,
    channel: undefined as unknown as Awaited<ReturnType<typeof enterTrial>>,
    get app() {
      return app;
    },
    screen: () => phone.shown.map((c) => c.title + "\n" + c.body),
    // What the page of a result shows, which is where the tap on its alert leads.
    async opens(id = phone.shown[0].data.room) {
      const { o } = organizer as unknown as { o: { mac(): unknown } },
        { mac } = o;
      o.mac = () => ({ list: async () => {}, readable: () => [], permitRecord: async () => true });
      try {
        return (await organizer.result(id, () => true)).answer;
      } finally {
        o.mac = mac;
      }
    },
    rang: () => !phone.events.at(-1)!.silent,
    async pass(ms: number) {
      for (const end = now + ms; now < end; ) {
        now = Math.min(end, now + 1000);
        setSystemTime(now);
        for (const turn of seconds) turn();
        await Bun.sleep(0);
      }
    },
    // The phone is found again. The push service kept only the last message.
    async back() {
      t.online = true;
      if (late && late.until > now) await phone.push(late.payload);
      late = undefined;
    },
    // The page of Pocket comes to the front. It asks for the news, and its next request names
    // what it has got. Then its farewell.
    async look() {
      for (let i = 0; i < 2; i++) {
        app.bridge.change(); // Otherwise the answer would wait for news.
        const { page } = t;
        t.page = await call(t.channel, {
          op: "sync",
          since: page?.revision ?? 0,
          marks: [],
          ...(page
            ? { catalogId: page.catalogId, focus: "", hold: [], visible: true, cursor: page.activityCursor }
            : {}),
        });
      }
    },
    lock: () => sleeping(t.channel, []),
    async rows() {
      const { items } = await call(t.channel, { op: "board" });
      return items.map((i: any) => [i.state, i.title, i.note, i.asks]);
    },
    async restart() {
      app.close();
      await start();
    },
    close() {
      globalThis.fetch = send;
      app?.close();
    },
    room(name = "样本核对", history: Told[] = []) {
      const room: Session = new Session(
        name,
        "control",
        "session",
        () => {},
        app.bridge.change,
        () => app.bridge.sessions.delete(room.id),
        false,
        { macKey: crypto.randomUUID().slice(0, 13), project: "demo", windowId: token },
      );
      room.watchProcesses(() => table({ children: new Set([4242]) }));
      app.bridge.sessions.set(room.id, room);
      room.receive(welcome(history.length, { sessionName: name }) as any);
      if (history.length)
        room.receive({
          t: "snapshot-chunk",
          final: true,
          entries: history.map((m, i) => entry(m, now - (history.length - i) * 1000)),
        } as any);
      const frame = async (f: object) => {
        room.receive(f as HostFrame);
        await Bun.sleep(0);
      };
      const c = {
        room,
        event: (event: object) => frame({ t: "event", event }),
        tell: (m: Told) => frame({ t: "entry", entry: entry(m, now) }),
        start: () => c.event({ type: "agent_start" }),
        end: (isTerminal = true) => c.event({ type: "agent_end", isTerminal }),
        job: (jobId: string) => c.event(moved(jobId)),
        // A command that goes on although the run is over. OMP reports it all the same.
        apart: (id: string) =>
          c.event({
            type: "tool_execution_end",
            toolCallId: "call-" + id,
            toolName: "bash",
            result: { details: { backgroundJobs: [{ id, observeOnly: true, pid: 4242 }] } },
          }),
        plan(done: number, ...items: string[]) {
          const tasks = items.map((content, i) => ({
            content,
            status: i < done ? "completed" : i === done ? "in_progress" : "pending",
          }));
          const message = {
            role: "toolResult",
            toolName: "todo",
            details: { op: "init", phases: [{ tasks }] },
          };
          const base = { id: "e" + ++written, parentId: null, timestamp: new Date(now).toISOString() };
          return frame({ t: "entry", entry: { ...base, type: "message", message } });
        },
        // One whole run, and the second after which it is reported.
        async run(...all: Told[]) {
          await c.start();
          for (const m of all) await c.tell(m);
          await c.end();
          await t.pass(1000);
        },
      };
      return c;
    },
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url === endpoint) {
      const payload = JSON.parse(unseal(Buffer.from(init.body as Uint8Array), pair, auth)),
        ttl = Number(new Headers(init.headers).get("ttl")),
        answer = t.answers.shift() ?? 201;
      t.sent.push({ at: now, ttl, payload });
      if (answer === "none") throw new TypeError("offline");
      if (answer === 201 && t.online) await phone.push(payload);
      else if (answer === 201) late = { payload, until: now + ttl * 1000 };
      return new Response(null, { status: answer });
    }
    if (!url.startsWith("/")) throw Error("a request to somewhere else");
    return send("http://localhost" + url, {
      unix: socket,
      method: "POST",
      body: String(init.body),
      headers: { host, origin: "https://" + host, "content-type": "application/jose" },
    });
  }) as any;
  await start();
  const key = await newIdentity();
  devices.confirm((await enterTrial("", undefined, key).catch((e) => e)).code);
  t.channel = await enterTrial("", undefined, key);
  const keys = { auth: auth.toString("base64url"), p256dh: pair.getPublicKey("base64url") };
  await call(t.channel, { op: "push", mode: "all", subscription: { endpoint, keys } });
  if (detail) await call(t.channel, { op: "pushDetail", detail: true });
  await t.look();
  await t.lock();
  return t;
}
async function pocket(run: (t: Awaited<ReturnType<typeof openPocket>>) => Promise<void>, detail?: boolean) {
  const root = mkdtempSync(join(scratchRoot(), "opk-way-"));
  let t: Awaited<ReturnType<typeof openPocket>> | undefined;
  try {
    t = await openPocket(root, detail);
    await run(t);
  } finally {
    t?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("the whole way: what a task says from its first step to its last word", () =>
  pocket(async (t) => {
    const c = t.room();
    await c.start();
    await c.tell(request);
    await c.plan(1, "读取样本", "整理 A03", "核对编号");
    await c.tell({ by: "omp", say: "样本都读完了，现在开始整理。", stop: "toolUse" });
    await t.pass(3 * minute);
    expect(t.screen()).toEqual([
      "已运行 3 分钟 · 样本核对\n第 2/3 步：整理 A03\n样本都读完了，现在开始整理。",
    ]);
    expect([t.rang(), t.sent[0].ttl]).toEqual([false, 30 * 60]);
    await t.pass(30 * minute);
    expect(t.screen()).toEqual(["已运行 33 分钟 · 样本核对\n第 2/3 步：整理 A03\n已 33 分钟没有新进展"]);
    expect([t.rang(), t.sent[1].ttl]).toEqual([false, 60 * 60]);
    t.phone.pref.selected = "en";
    await t.pass(60 * minute);
    expect(t.screen()).toEqual(["93 min in · 样本核对\nStep 2/3: 整理 A03\nNothing new for 93 min"]);
    t.phone.pref.selected = "zh";
    // It ends with a question while a command of its own still runs.
    await c.apart("b1");
    await c.tell({ by: "omp", say: asked });
    await c.end();
    await t.pass(1000);
    expect(t.screen()).toEqual([
      "等你回复 · 样本核对\n缺日期的两份要剔除吗？\n清单已整理好，共 24 行，缺日期的两份单独列在最后。\n后台还有 1 项在跑",
    ]);
    expect(t.rang()).toBeTrue();
    await t.phone.tap(t.phone.shown[0].data);
    expect(t.phone.destinations.at(-1)).toBe("/#task=" + c.room.id);
    // The workbench reads the same state, once and on the row of the result.
    expect(await t.rows()).toEqual([
      ["ready", "样本核对", undefined, undefined],
      ["finished", "样本核对", asked.split("\n\n").reverse().join(""), true],
    ]);
    // The answer is a request of its own. Its result opens as a result.
    await c.run(
      { by: "mac", say: "剔除" },
      { by: "omp", say: "两份都剔除了，清单现在共 22 行，编号没有断。" },
    );
    expect(t.screen()).toEqual([
      "已完成 · 样本核对\n两份都剔除了，清单现在共 22 行，编号没有断。\n后台还有 1 项在跑",
    ]);
    await t.phone.tap(t.phone.shown[0].data);
    expect(await t.rows()).toEqual([
      ["ready", "样本核对", undefined, undefined],
      ["finished", "样本核对", "两份都剔除了，清单现在共 22 行，编号没有断。", undefined],
      ["finished", "样本核对", undefined, undefined],
    ]);
    const ticket = t.app.desk!.library(true).completed[0];
    expect(t.phone.destinations.at(-1)).toBe("/#task=" + ticket.id);
    // OMP goes on by itself when that command reports.
    await t.pass(5 * minute);
    await c.run({ job: "b1", end: "completed" }, { by: "omp", say: "补充：编号检查也通过了。" });
    expect(t.screen()).toEqual([
      "已完成 · 样本核对\n两份都剔除了，清单现在共 22 行，编号没有断。\n补充：编号检查也通过了。",
    ]);
    expect(t.rang()).toBeFalse();
  }));

test("the whole way: an addition rings unless the owner has the result already", () =>
  pocket(async (t) => {
    const c = t.room(),
      main: Told = { by: "omp", say: told },
      add: Told[] = [
        { job: "b1", end: "completed" },
        { by: "omp", say: "编号检查也通过了。" },
      ],
      both = "已完成 · 样本核对\n" + told + "\n补充：编号检查也通过了。";
    const first = async (reply = main) => {
      t.phone.shown = [];
      await c.start();
      await c.apart("b1");
      for (const m of [request, reply]) await c.tell(m);
      await c.end();
      await t.pass(1000);
    };
    // The push service is out of reach, so the first one never left this Mac.
    t.answers.push("none", "none", "none");
    await first();
    await t.pass(10_000);
    await c.run(...add);
    await t.pass(minute);
    expect([t.screen(), t.rang()]).toEqual([[both], true]);
    // It left, and the phone was switched off.
    t.online = false;
    await first();
    await t.pass(minute);
    await c.run(...add);
    expect(t.screen()).toEqual([]);
    await t.back();
    expect([t.screen(), t.rang()]).toEqual([[both], true]);
    // It is on the lock screen right now.
    await first();
    expect([t.screen(), t.rang()]).toEqual([["已完成 · 样本核对\n" + told + "\n后台还有 1 项在跑"], true]);
    await t.pass(minute);
    await c.run(...add);
    expect([t.screen(), t.rang()]).toEqual([[both], false]);
    // A glance of two seconds at Pocket is not enough. Four seconds are.
    for (const [ms, rang] of [
      [2000, true],
      [4000, false],
    ] as const) {
      await first();
      await t.pass(minute);
      t.phone.shown = []; // Swiped away.
      await t.look();
      await t.pass(ms);
      await t.lock();
      await c.run(...add);
      expect([ms, t.screen(), t.rang()]).toEqual([ms, [both], rang]);
    }
    // The question of the result stays first. The addition does not answer it.
    await first({ by: "omp", say: asked });
    await c.run(...add);
    expect([t.screen(), t.rang()]).toEqual([
      [
        "等你回复 · 样本核对\n缺日期的两份要剔除吗？\n清单已整理好，共 24 行，缺日期的两份单独列在最后。\n补充：编号检查也通过了。",
      ],
      false,
    ]);
    // A failed command is news, and so is a question.
    await first();
    await c.run({ job: "b1", end: "failed" }, { by: "omp", say: "编号检查没有通过，缺两个编号。" });
    expect([t.screen(), t.rang()]).toEqual([["已完成 · 样本核对\n编号检查没有通过，缺两个编号。"], true]);
    await first();
    await c.run(add[0], { by: "omp", say: "编号缺了两个，要补上吗？" });
    expect([t.screen(), t.rang()]).toEqual([["等你回复 · 样本核对\n编号缺了两个，要补上吗？"], true]);
  }));

test("the whole way: one alert when the result came while OMP still waited for a command", () =>
  pocket(async (t) => {
    const c = t.room();
    await c.start();
    await c.tell(request);
    await c.job("b1");
    await c.tell({ by: "omp", say: told });
    await c.end(false);
    await t.pass(minute);
    expect(t.sent).toHaveLength(0);
    await c.run({ job: "b1", end: "completed" }, { by: "omp", say: "编号检查也通过了。" });
    await t.pass(minute);
    expect(t.sent).toHaveLength(1);
    expect(t.screen()).toEqual(["已完成 · 样本核对\n" + told + "\n补充：编号检查也通过了。"]);
    expect(t.rang()).toBeTrue();
    // The tap leads to the result, not to the few words that came after it.
    expect(await t.opens()).toBe(told);
  }));

test("the whole way: an answer on the Mac takes back a question that is still on its way", () =>
  pocket(async (t) => {
    const c = t.room();
    t.answers.push("none", "none");
    await c.run(request, { by: "omp", say: asked });
    await c.start();
    await c.tell({ by: "mac", say: "剔除" });
    await t.pass(30_000);
    expect(t.sent).toHaveLength(1);
    t.answers.length = 0;
    await c.tell({ by: "omp", say: "两份都剔除了，清单现在共 22 行。" });
    await c.end();
    await t.pass(1000);
    expect(t.screen()).toEqual(["已完成 · 样本核对\n两份都剔除了，清单现在共 22 行。"]);
    // The same while OMP is going on by itself. That alone answers nothing.
    for (const [answered, count] of [
      [false, 3],
      [true, 1],
    ] as const) {
      t.sent.length = 0;
      t.answers.splice(0, 9, "none", "none");
      await c.start();
      await c.tell(request);
      await c.apart("b2");
      await c.tell({ by: "omp", say: asked });
      await c.end();
      await t.pass(1000);
      await c.start();
      await c.tell({ job: "b2", end: "completed" });
      if (answered) await c.tell({ by: "mac", say: "剔除" });
      await t.pass(minute);
      expect([answered, t.sent.length]).toEqual([answered, count]);
      await c.end();
      await t.pass(1000);
    }
  }));

test("the whole way: a session that Pocket meets with its question open waits on the workbench", () =>
  pocket(async (t) => {
    // Pocket did not see the end of that run, so there is no result to carry the question.
    const c = t.room("样本核对", [request, { by: "omp", say: asked }]);
    expect(await t.rows()).toEqual([["ready", "样本核对", undefined, true]]);
    // With a result it is that one, and only once.
    await c.run({ by: "mac", say: "再看一遍" }, { by: "omp", say: asked });
    expect((await t.rows()).map((r: any) => [r[0], r[3]])).toEqual([
      ["ready", undefined],
      ["finished", true],
    ]);
    await c.start();
    expect((await t.rows()).filter((r: any) => r[0] === "working")).toEqual([
      ["working", "样本核对", undefined, undefined],
    ]);
  }));

test("the whole way: a question survives a restart as a state without words", () =>
  pocket(async (t) => {
    const c = t.room();
    t.answers.push("none");
    await c.run(request, { by: "omp", say: asked });
    await t.restart();
    await t.pass(minute);
    expect(t.sent.map((x) => x.payload.asks)).toEqual([true, true]);
    expect(t.screen()).toEqual(["OMP Pocket\n任务已完成，等你回复"]);
    expect(t.rang()).toBeTrue();
    await t.phone.tap(t.phone.shown[0].data);
    expect(t.phone.destinations.at(-1)).toBe("/#task=" + c.room.id);
  }));

test("the whole way: what a device that shows only the status reads", () =>
  pocket(async (t) => {
    const c = t.room();
    await c.start();
    await c.tell(request);
    await c.plan(1, "读取样本", "整理 A03");
    await t.pass(3 * minute);
    await t.pass(30 * minute);
    await c.apart("b1");
    await c.tell({ by: "omp", say: asked });
    await c.end();
    await t.pass(1000);
    await c.run({ by: "mac", say: "剔除" }, { by: "omp", say: "", stop: "error", error: "529 overloaded" });
    await c.run({ by: "mac", say: "再试一次" }, { by: "omp", say: told });
    expect(t.phone.events.map((e) => [e.title, e.body, !e.silent])).toEqual([
      ["OMP Pocket", "任务仍在进行 · 已运行 3 分钟", false],
      ["OMP Pocket", "任务仍在进行 · 已运行 33 分钟", false],
      ["OMP Pocket", "任务已完成，等你回复", true],
      ["OMP Pocket", "任务遇到问题", true],
      ["OMP Pocket", "任务已完成", true],
    ]);
    // Not a word, a name or a step was in what the push service got.
    expect(JSON.stringify(t.sent)).not.toMatch(/样本|整理|剔除|say|step/);
  }, false));

test("the whole way: a failure, a made-up name and replies without a sentence", () =>
  pocket(async (t) => {
    const c = t.room("Mac 01a2b6");
    await c.start();
    await c.tell(request);
    await c.plan(1, "读取样本", "整理 A03");
    await c.tell({ by: "omp", say: "", stop: "error", error: "429 usage limit retry-after-ms=9720000" });
    await c.end();
    await t.pass(1000);
    expect(t.screen()).toEqual(["失败\n模型额度用完了，约 16:42 恢复\n停在第 2/2 步：整理 A03"]);
    await t.phone.tap(t.phone.shown[0].data);
    expect(t.phone.destinations.at(-1)).not.toBe("/#task=" + c.room.id);
    for (const [say, body] of [
      ["```ts\nconst rows = 24;\n```", "打开 Pocket 查看结果。"],
      ["| 编号 | 份数 |\n| --- | --- |\n| A03 | 2 |", "打开 Pocket 查看结果。"],
      ["🎉", "打开 Pocket 查看结果。"],
      ["All samples are sorted.", "All samples are sorted."],
    ]) {
      await c.run(request, { by: "omp", say });
      expect([say, t.screen()]).toEqual([say, ["已完成\n" + body]]);
    }
    const named = t.room("Mac 01a2b7 · 清单");
    t.phone.shown = [];
    await named.run(request, { by: "omp", say: told });
    expect(t.screen()).toEqual(["已完成 · 清单\n" + told + "\n另有 1 条没看"]);
  }));

test("the whole way: progress that nobody received comes again after ten minutes", () =>
  pocket(async (t) => {
    const c = t.room();
    await c.start();
    await c.tell(request);
    await c.plan(0, "读取样本", "整理 A03");
    t.answers.push("none", 503);
    await t.pass(33 * minute);
    const from = t.sent[0].at - 3 * minute;
    expect(t.sent.map((x) => (x.at - from) / minute)).toEqual([3, 13, 23]);
    expect(t.phone.events.map((e) => e.title)).toEqual(["已运行 23 分钟 · 样本核对"]);
    await t.pass(20 * minute);
    expect(t.sent.slice(3).map((x) => (x.at - from) / minute)).toEqual([53]);
  }));
