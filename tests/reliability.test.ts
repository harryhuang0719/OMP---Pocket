import { test, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { commandProcesses, linuxMemory, measureMemory, type MemoryRoot } from "../src/memory.ts";
import {
  IdlePolicy,
  matchesCandidate,
  sampleSpeechPeak,
  scanResources,
  releaseChecked,
  type WindowSample,
} from "../src/resources.ts";
import { GRACE_MS, IdleWindows, type WindowEntry } from "../src/mac-windows.ts";
import { Fault, Session } from "../src/session.ts";
import { ConnectionLog, diagnosticText } from "../web/connection-log.ts";
import { acceptsGzip, precompress } from "../src/web-assets.ts";
import { pauseMarks, taskHistory, type HistoryFields } from "../src/task-history.ts";

const roots: string[] = [];
function tmp() {
  const path = mkdtempSync(join(scratchRoot(), "opk-check-"));
  roots.push(path);
  return path;
}
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});
const owned = (n: number): WindowEntry => ({
  key: "12345678-123" + n,
  token: String(n).repeat(32),
  activity: "local",
  fileStamp: 34,
  attached: false,
  host: {
    pid: 1_000_000_000 + n,
    sessionId: "fixture",
    instanceId: "fixture",
    generation: 1,
    access: "control",
    relayConnected: true,
    participants: 1,
    busy: false,
    inputRequired: false,
  },
});
test("interruption episodes coalesce repeated failures; reports use a narrow projection even for malformed fields", () => {
  const log = new ConnectionLog();
  log.lost("offline", 10);
  expect(log.snapshot().drops).toBe(0);
  log.connected(11);
  for (let n = 0; n < 200; n++) log.lost("timeout", 12 + n);
  expect(log.snapshot().drops).toBe(1);
  log.connected(1000);
  log.connected(1050);
  log.measure(45.7, 1070);
  const stats = log.snapshot();
  expect(stats).toMatchObject({ restoredAt: 1000, drops: 1, last: { ms: 46 } });
  const secret = "EXAMPLE_PRIVATE_PROJECT";
  const text = diagnosticText(
    "2.0.0",
    secret,
    stats,
    true,
    {
      omp: secret,
      version: "2.3.0-" + secret,
      services: [[secret, 12]],
      commands: [secret],
      mode: true,
      skills: 21,
      keepAwake: false,
      awake: false,
      searchTitle: secret,
      reason: secret,
      error: secret,
    },
    { stage: "ready", connected: 1, pending: 0 },
    6070,
  );
  expect(text).toContain("tools=12");
  expect(text).toContain("rtt_ms=46");
  expect(text).not.toContain(secret);
  expect(text).not.toContain("1070");
  log.lost("rate", 8000);
  log.connected(8500);
  expect(log.snapshot().drops).toBe(2);
  log.reset();
  expect(log.snapshot().drops).toBe(0);
  expect(log.snapshot().last).toBeUndefined();
});

test("the release preference is durable, owner-only, bounded and suspended on an invalid file", () => {
  const root = tmp(),
    policy = new IdlePolicy(root);
  expect(policy.minutes).toBe(5);
  for (const n of [0, 1, 4, 600, -1, "5", null, Number.NaN, {}, [15]]) expect(() => policy.set(n)).toThrow();
  for (const n of [5, 60, 15, 30] as const) {
    policy.set(n);
    expect(new IdlePolicy(root).minutes).toBe(n);
  }
  writeFileSync(join(root, "idle-policy-v2.sealed"), "damaged");
  expect(new IdlePolicy(root).minutes).toBeNull();
  expect(() => policy.set(5)).toThrow();
  expect(policy.minutes).toBeNull();
});
test("an extended grace period is observed continuously and ignores host suspension and clock changes", () => {
  const w = owned(1),
    timer = new IdleWindows(),
    grace = GRACE_MS * 3;
  const tick = (t: number) => timer.eligible([w], () => false, t, grace);
  for (let t = 0; t < grace; t += 15000) expect(tick(t)).toHaveLength(0);
  expect(tick(grace)).toEqual([w]);
  expect(tick(grace + 120000)).toHaveLength(0);
  expect(tick(1)).toHaveLength(0);
  expect(timer.elapsed(w, 1)).toBe(0);
});

test("scan projects no ownership evidence and cannot release a shared, held, queued, waiting or active process", async () => {
  const s = new Session(
    "private name",
    "control",
    "s",
    () => {},
    () => {},
    () => {},
  );
  s.initManaged({ kind: "share", short: "abce0192" });
  try {
    const sample: WindowSample[] = [
      "idle",
      "queued",
      "waiting",
      "attached",
      "active",
      "protected",
      "busy",
      "unverified",
      "unseen",
    ].map((reason, i) => ({ reason: reason as WindowSample["reason"], entry: owned(i), idleMs: 5 }));
    const { targets, page } = scanResources([s], sample, 5, new Set());
    expect(page.rows).toHaveLength(10);
    expect(page.rows.at(-1)?.kind).toBe("shared");
    // A window that stays because nobody has seen its reply is idle for the owner: the button takes it.
    // It is said why it stays, and no idle time is counted for it.
    expect(page.rows.filter((r) => r.eligible).map((r) => [r.reason, r.idleMs])).toEqual([
      ["idle", 5],
      ["unseen", 0],
    ]);
    expect(targets.map((t) => t.token)).toEqual([sample[0], sample[8]].map((w) => w.entry.token));
    expect(JSON.stringify(page)).not.toMatch(/private name|fixture|fileStamp|pid|token|activity|instanceId/);
    const target = targets[0],
      original = sample[0].entry;
    expect(matchesCandidate(target, original)).toBe(true);
    for (const patch of [
      { token: "other" },
      { key: "other" },
      { activity: "changed" },
      { fileStamp: 1234 },
      { room: s },
    ])
      expect(matchesCandidate(target, { ...original, ...patch })).toBe(false);
    const own = { ...original, room: s, host: { ...original.host, participants: 2 } };
    // What this phone keeps, a draft for one, is kept whatever else is said of the window.
    for (const reason of ["idle", "unseen"] as const) {
      const kept = scanResources([s], [{ entry: own, reason, idleMs: 0 }], 5, new Set([s.id]));
      expect([kept.targets, kept.page.rows.map((r) => [r.reason, r.eligible])]).toEqual([
        [],
        [["protected", undefined]],
      ]);
    }
    expect(scanResources([s], sample, undefined, new Set()).targets).toHaveLength(0);
    expect(scanResources([s], sample, null, new Set()).targets).toHaveLength(0);
    const batch = [1, 2, 3, 4, 5].map((i) => ({ entry: owned(i), idleMs: 0, reason: "idle" as const }));
    expect(scanResources([], batch, 15, new Set()).targets).toHaveLength(4);
    // What nobody has seen goes last: those that the owner has seen are not left over for it.
    const mixed = batch.map((w, i) => ({ ...w, reason: i < 3 ? ("unseen" as const) : w.reason }));
    expect(scanResources([], mixed, 15, new Set()).targets.map((t) => t.token)).toEqual(
      [3, 4, 0, 1].map((i) => mixed[i].entry.token),
    );
    let calls = 0;
    const result = await releaseChecked(
      [target, { ...target, roomId: s.id }, target, target],
      new Set([s.id]),
      () => calls < 2,
      async () => {
        calls++;
        if (calls === 2) throw new Fault(409, "busy");
      },
    );
    expect(calls).toBe(2);
    expect(result).toEqual({ closed: 1, kept: 3, unknown: 0 });
    expect(
      await releaseChecked(
        [target],
        new Set(),
        () => true,
        async () => {
          throw new Fault(409, "macExit");
        },
      ),
    ).toEqual({ closed: 0, kept: 0, unknown: 1 });
  } finally {
    s.close();
  }
});

function procTree() {
  const root = tmp();
  function add(pid: number, parent: number, kb: number, children = "", birth = 100) {
    const base = join(root, String(pid));
    const task = join(base, "task", String(pid));
    mkdirSync(task, { recursive: true });
    writeFileSync(join(task, "children"), children);
    writeFileSync(join(base, "stat"), `${pid} (private ) name) S ${parent} ${"0 ".repeat(17)}${birth}\n`);
    writeFileSync(
      join(base, "status"),
      `Tgid:\t${pid}\nPPid:\t${parent}\nVmRSS:\t${kb} kB\nVmHWM:\t8192 kB\n`,
    );
  }
  return { root, add, source: linuxMemory(root) };
}

test("Linux knows a command of OMP by its mark, not by being a child process", () => {
  const { root, add, source } = procTree();
  const boot = (ms: number) =>
    writeFileSync(
      join(root, "uptime"),
      ((Date.now() - 1_700_000_000_000 - ms) / 1000).toFixed(2) + " 9.00\n",
    );
  writeFileSync(join(root, "stat"), "cpu  1 2 3\nbtime 1700000000\n");
  add(40, 1, 2048, "41 42 43 44 45 ", 250);
  for (const pid of [41, 42, 43, 44]) add(pid, 40, 512); // 45 has exited.
  writeFileSync(join(root, "41/environ"), "PATH=/bin\0OMP_BASH_SESSION=s@40\0");
  writeFileSync(join(root, "42/environ"), "PATH=/bin\0"); // A language server.
  writeFileSync(join(root, "43/environ"), "OMP_BASH_SESSION=s@7\0"); // Of another OMP.
  boot(600); // Last, because the clock runs on while the files above are written.
  const seen = commandProcesses(40, source)!;
  expect([...seen.children]).toEqual([41, 42, 43, 44]);
  expect(seen.commands).toBe(2); // 41, and 44 whose environment is closed to us.
  // "stat" has no fraction of a second. Without it, a command of an OMP that was killed and
  // reopened at once would count as one of the new OMP.
  expect(Math.abs(seen.since - 1_700_000_003_100)).toBeLessThan(100);
  // An uptime that does not fit, as in a container that counts from its own start, or none at all.
  boot(60_000);
  expect(commandProcesses(40, source)!.since).toBe(1_700_000_003_499);
  boot(-60_000);
  expect(commandProcesses(40, source)!.since).toBe(1_700_000_002_500);
  // The clock was set 8 hours on, as in WSL2 after the computer slept. OMP is no younger for it.
  const online = 1_700_000_004_000;
  writeFileSync(join(root, "stat"), "btime 1700028800\n");
  expect(commandProcesses(40, source)!.since).toBeGreaterThan(online);
  expect(commandProcesses(40, source, online)!.since).toBe(online);
  rmSync(join(root, "uptime"));
  expect(commandProcesses(40, source)!.since).toBe(0);
  expect([41, 42, 45].map(seen.alive)).toEqual([true, true, false]);
  expect(commandProcesses(46, source)).toBeUndefined();
});

test("memory separates nested OMP and speech trees, includes nonleader children and rounds only the sum", () => {
  const { root, add, source } = procTree();
  add(40, 1, 2048, "41 42 43 ");
  add(41, 40, 4096, "44 ");
  add(42, 40, 6144);
  add(43, 40, 512, "45 ");
  add(44, 41, 800);
  add(45, 43, 256);
  add(46, 40, 256);
  const thread = join(root, "40/task/88");
  mkdirSync(thread);
  writeFileSync(join(thread, "children"), "46 ");
  const roots = new Map<number, MemoryRoot>([
    [40, { sample: {} }],
    [41, { sample: {}, birth: "100" }],
    [42, { sample: {}, parent: 40 }],
  ]);
  measureMemory(roots, 1000, source);
  expect(roots.get(40)?.sample).toEqual({ memoryMB: 2, children: 3, childMemoryMB: 1 });
  expect(roots.get(41)?.sample).toEqual({ memoryMB: 4, children: 1, childMemoryMB: 1 });
  expect(roots.get(42)?.sample).toEqual({ memoryMB: 6, children: 0 });
  expect(source.read(42, 40)).toEqual({ peak: 8192 * 1024 });
  expect(source.read(42, 41)).toBeUndefined();
});

test("memory rejects reused roots, reparented and vanished children, and unknown or truncated readings", () => {
  const { add, source } = procTree();
  add(50, 1, 2048, "51 52 53 ");
  add(51, 49, 9999);
  add(52, 50, 0);
  add(54, 1, 9999, "", 101);
  add(55, 1, 800, "56 ".repeat(4000));
  add(56, 55, 2048);
  const roots = new Map<number, MemoryRoot>([
    [50, { sample: {} }],
    [54, { sample: {}, birth: "100" }],
    [55, { sample: {} }],
  ]);
  measureMemory(roots, 1000, source);
  expect(roots.get(50)?.sample).toEqual({ memoryMB: 2, children: 1, partial: true });
  expect(roots.get(54)?.sample).toEqual({ partial: true });
  expect(roots.get(55)?.sample).toEqual({ memoryMB: 1, partial: true });
});

test("resource scans isolate worker peaks and never expose process handles", () => {
  const speech = { state: "idle" as const, pid: process.pid, peakMB: 38, peakKind: "footprint" as const };
  const { page } = scanResources([], [], undefined, new Set(), 123, speech);
  expect(page.at).toBe(123);
  expect(page.speech).toEqual({ state: "idle", peakMB: 38, peakKind: "footprint" });
  expect(JSON.stringify(page)).not.toMatch(/pid|birth|parent|private|since|runtimeMs/);
  expect(sampleSpeechPeak(process.pid)).toBeUndefined();
  expect(sampleSpeechPeak(2 ** 32 + process.pid)).toBeUndefined();
  if (process.platform === "darwin" || process.platform === "linux") {
    expect(page.host?.memoryMB).toBeGreaterThan(0);
    if (process.platform === "darwin") expect(page.host?.footprintMB).toBeGreaterThan(0);
    else expect(page.host?.footprintMB).toBeUndefined();
  }
});

test("bounded task history does not claim delivery from activity alone", () => {
  let fields: HistoryFields = {};
  for (let i = 0; i < 5000; i++) {
    const extra = pauseMarks(fields, {
      room: "private",
      seq: i,
      start: 80,
      kind: i % 2 ? "resumed" : "waiting",
      steps: i,
      at: 200 + i,
    });
    fields = { ...fields, ...extra };
  }
  const row = {
    ...fields,
    created: 40,
    submittedAt: 39,
    queuedAt: 40,
    sentAt: 60,
    start: 80,
    steps: 5000,
    at: 5400,
  };
  const uncertain = taskHistory({ ...row, state: "uncertain" });
  expect(uncertain?.events.map((e) => e.kind)).toEqual(["submitted", "queued", "received"]);
  const done = taskHistory({ ...row, acknowledgedAt: 70, state: "finished" });
  expect(done?.clipped).toBe(true);
  expect(done?.events.filter((e) => e.kind === "waiting")).toHaveLength(6);
  expect(done?.events.at(-1)).toMatchObject({ kind: "finished", steps: 5000 });
  expect(JSON.stringify(done)).not.toContain("private");
  expect(taskHistory({ created: 1, state: "finished", steps: 2, at: 5 })?.events).toEqual([
    { kind: "finished", steps: 2, at: 5 },
  ]);
  expect(taskHistory({ ...row, state: "uncertain", submittedAt: 101 })?.events[0].kind).toBe("queued");
});

test("compress only fixed static bundles and honor explicit encoding preferences", () => {
  for (const h of [
    null,
    "",
    "br",
    "*",
    "gzip;q=0",
    "gzip;q=0.000, br",
    "gzip;q=9",
    "gzip; q=.3",
    "gzip, gzip;q=0",
  ])
    expect(acceptsGzip(h)).toBe(false);
  for (const h of ["gzip", "br, gzip, deflate", "gzip; q=0.004", "GZIP;q=1.0"])
    expect(acceptsGzip(h)).toBe(true);
  const input = "One static string. ".repeat(1000);
  const packed = precompress(
    new Map(
      ["/", "/app.js", "/app.css", "/mermaid.js", "/v1", "/trial", "/file", "/peer/v1"].map((p) => [
        p,
        [input, "text/plain"],
      ]),
    ),
  );
  expect([...packed.keys()]).toEqual(["/", "/app.js", "/app.css", "/mermaid.js"]);
  expect(new TextDecoder().decode(Bun.gunzipSync(packed.get("/app.js")!))).toBe(input);
});
