import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import {
  IdlePolicy,
  elapsedSeconds,
  matchesCandidate,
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
  expect(elapsedSeconds("2-02:11:01")).toBe(180661);
  expect(elapsedSeconds("09:59")).toBe(599);
  expect(elapsedSeconds("12:61")).toBeUndefined();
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
    ].map((reason, i) => ({ reason: reason as WindowSample["reason"], entry: owned(i), idleMs: 5 }));
    const { targets, page } = scanResources([s], sample, 5, new Set());
    expect(page.rows).toHaveLength(9);
    expect(page.rows.at(-1)?.kind).toBe("shared");
    expect(page.rows.filter((r) => r.eligible)).toHaveLength(1);
    expect(targets).toHaveLength(1);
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
    expect(
      scanResources([s], [{ entry: own, reason: "idle", idleMs: 0 }], 5, new Set([s.id])).targets,
    ).toHaveLength(0);
    expect(scanResources([s], sample, undefined, new Set()).targets).toHaveLength(0);
    expect(scanResources([s], sample, null, new Set()).targets).toHaveLength(0);
    const batch = [1, 2, 3, 4, 5].map((i) => ({ entry: owned(i), idleMs: 0, reason: "idle" as const }));
    expect(scanResources([], batch, 15, new Set()).targets).toHaveLength(4);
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
