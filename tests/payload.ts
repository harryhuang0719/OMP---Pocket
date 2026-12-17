import { Session } from "../src/session.ts";
import { marks, merge, updates } from "../src/sync.ts";
import { box, importKey, secret } from "../src/channel.ts";
import { COLLAB_PROTO } from "@oh-my-pi/pi-wire";
import assert from "node:assert/strict";
const r = new Session(
  "会话测试",
  "control",
  "t",
  () => {},
  () => {},
  () => {},
);
r.receive({
  t: "welcome",
  proto: COLLAB_PROTO,
  header: { id: "t", type: "session", timestamp: "", cwd: "" },
  entryCount: 0,
  state: { isStreaming: false, queuedMessageCount: 0, cwd: "", participants: [] },
  agents: [],
});
function append(text: string) {
  r.receive({
    t: "entry",
    entry: {
      id: crypto.randomUUID(),
      type: "message",
      timestamp: "",
      parentId: null,
      message: { role: "user", timestamp: Date.now(), content: text },
    },
  });
}
const key = await importKey(secret());
const msg = (rows: unknown) => ({
  reply: crypto.randomUUID(),
  value: { revision: 100, rooms: rows, lab: true, proof: null },
});
for (let i = 0; i < 60; i++) append("示例".repeat(80));
const before = [r.snapshot()];
append("追加一条同样长度的测试消息。".padEnd(160, "字"));
const after = [r.snapshot()];
const patch = updates(after, marks(before));
assert.deepEqual(merge(before, patch), after);
const full = (await box(key, msg(after))).length;
const diff = (await box(key, msg(patch))).length;
const idle = (await box(key, msg(updates(after, marks(after))))).length;
console.log(
  JSON.stringify(
    {
      roomCount: 1,
      retainedRows: 60,
      charactersPerRow: 160,
      oneNewRow: true,
      payload: "compact JWE response only, bytes (origin headers excluded)",
      full,
      delta: diff,
      idle,
      reductionPercent: Math.round((1 - diff / full) * 1000) / 10,
      restoredIdentical: true,
    },
    null,
    2,
  ),
);
