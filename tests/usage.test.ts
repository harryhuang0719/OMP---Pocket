import { expect, test } from "bun:test";
import { COLLAB_PROTO, type HostFrame, type SessionEntry } from "@oh-my-pi/pi-wire";
import { Session, type Mode } from "../src/session.ts";
import { workspaceUsage } from "../src/session-usage.ts";

const values = { input: 328, output: 25, cacheRead: 117, cacheWrite: 0, cost: { total: 0.007 } };
function entry(message: object): SessionEntry {
  return {
    id: crypto.randomUUID(),
    type: "message",
    parentId: null,
    timestamp: new Date().toISOString(),
    message,
  } as SessionEntry;
}
const question = entry({ role: "user", content: "message outside a share" });
const history = entry({
  role: "assistant",
  stopReason: "stop",
  content: [{ type: "text", text: "historical answer" }],
  usage: values,
});
function open(selected: boolean, access: Mode = "control", lab = false) {
  const id = crypto.randomUUID();
  const s = new Session(
    "Fixture",
    access,
    id,
    () => {},
    () => {},
    () => {},
    lab,
    selected ? { macKey: "abcdef12", project: "Example" } : undefined,
  );
  s.receive({
    t: "welcome",
    proto: COLLAB_PROTO,
    header: { id, type: "session", cwd: "", title: "Example", timestamp: "" },
    entryCount: 2,
    agents: [],
    readOnly: access === "view",
    state: {
      cwd: "",
      participants: [],
      queuedMessageCount: 0,
      isStreaming: false,
      contextUsage: { tokens: 8000, contextWindow: 100000, percent: 8 },
    },
  });
  s.receive({ t: "snapshot-chunk", entries: [question, history], final: true });
  return s;
}
test("reported workspace statistics are neither context occupancy nor sums with fabricated zeroes", () => {
  const detail = {
    userMessages: 2,
    assistantMessages: 3,
    toolCalls: 8,
    tokens: values,
    cost: 0,
    contextUsage: { tokens: 1200, contextWindow: 1048576 },
    sessionFile: "private",
    messages: ["private"],
  };
  expect(workspaceUsage(detail)).toEqual({
    source: "workspace",
    prompts: 2,
    requests: 3,
    tools: 8,
    input: 328,
    output: 25,
    cacheRead: 117,
    cacheWrite: 0,
    cost: 0,
    context: 1200,
    window: 1048576,
  });
  const invalid = workspaceUsage({
    tokens: { input: -1, cacheWrite: NaN, output: 0 },
    toolCalls: 2.5,
    assistantMessages: 1e18,
    cost: { total: Infinity },
  });
  expect(JSON.parse(JSON.stringify(invalid))).toEqual({ source: "workspace", output: 0 });
});
test("a selected native snapshot counts each model step and tool call once, without exposing a ledger in sync", () => {
  const s = open(true);
  s.receive({ t: "entry", entry: history });
  s.fromAgent("phone", "next question", crypto.randomUUID());
  s.receive({ t: "entry", entry: entry({ role: "user", synthetic: true, content: "not a prompt" }) });
  const step = {
    role: "assistant",
    stopReason: "toolUse",
    content: [
      { type: "toolCall", name: "read", id: "a", arguments: { path: "sensitive" } },
      { type: "toolCall", name: "read", id: "b", arguments: {} },
    ],
    usage: values,
  };
  s.receive({ t: "event", event: { type: "message_update", message: step } } as unknown as HostFrame);
  s.receive({ t: "entry", entry: entry({ ...step, synthetic: true }) });
  const tool = entry(step);
  s.receive({ t: "entry", entry: tool });
  s.receive({ t: "entry", entry: tool });
  s.receive({ t: "entry", entry: entry({ role: "toolResult", toolName: "read", content: [] }) });
  s.append("tool", "read");
  s.append("command", "/context");
  s.append("output", "not a response");
  expect(s.sessionUsage()).toEqual({
    source: "snapshot",
    prompts: 2,
    requests: 2,
    tools: 2,
    input: 656,
    output: 50,
    cacheRead: 234,
    cacheWrite: 0,
    cost: 0.014,
    context: 8000,
    window: 100000,
  });
  expect(JSON.stringify(s.snapshot())).not.toMatch(/cacheRead|0\.014|sensitive/);
  s.close();
  expect(() => s.sessionUsage()).toThrow("closed");
});
test("ordinary shares exclude all prior activity and stop reporting totals with missing terms", () => {
  const s = open(false);
  expect(s.sessionUsage()).toMatchObject({
    source: "attached",
    since: s.started,
    requests: 0,
    prompts: 0,
    tools: 0,
  });
  expect(s.sessionUsage().input).toBeUndefined();
  s.fromAgent("mac", "first prompt", crypto.randomUUID());
  const end = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] };
  for (const usage of [values, { output: 0 }, values])
    s.receive({ t: "entry", entry: entry({ ...end, usage }) });
  const report = s.sessionUsage();
  expect(report).toMatchObject({
    partial: true,
    prompts: 1,
    tools: 0,
    requests: 3,
    output: 50,
    context: 8000,
  });
  for (const k of ["input", "cost", "cacheRead", "cacheWrite"] as const) expect(report[k]).toBeUndefined();
  expect(JSON.stringify(s.snapshot())).not.toContain("historical answer");
  s.close();
});
test("no native usage is available on a guest or in the lab", () => {
  for (const s of [open(false, "view"), open(false, "control", true)]) {
    expect(() => s.sessionUsage()).toThrow("closed");
    s.close();
  }
});
