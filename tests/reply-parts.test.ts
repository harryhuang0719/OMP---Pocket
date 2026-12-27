import { expect, test } from "bun:test";
import { COLLAB_PROTO, type HostFrame, type SessionEntry } from "@oh-my-pi/pi-wire";
import { Session, type Mode } from "../src/session.ts";
import { liveRows, Transcript } from "../src/transcript.ts";
import { pointText, type WindowPage } from "../src/reading.ts";
import { marks, updates } from "../src/sync.ts";
import { projectReply, replyLimit, replyPartSize, validReplyRequest } from "../src/reply-parts.ts";

const uuid = () => crypto.randomUUID();
const note = "\n… 完整内容请在 Mac 查看";
const prefix = "a".repeat(6000);
const suffix = "only-on-demand";
const answer = prefix + suffix;
const astral = "\u{20000}";

function session({
  access = "control",
  lab = false,
  selected = false,
  count = 0,
}: {
  access?: Mode;
  lab?: boolean;
  selected?: boolean;
  count?: number;
} = {}) {
  const id = uuid();
  const room = new Session(
    "Fixture",
    access,
    id,
    () => {},
    () => {},
    () => {},
    lab,
    selected ? { macKey: "abcdef12", project: "Example" } : undefined,
  );
  room.receive({
    t: "welcome",
    proto: COLLAB_PROTO,
    header: { type: "session", id, cwd: "", timestamp: "", title: "Example" },
    entryCount: count,
    state: { cwd: "", participants: [], queuedMessageCount: 0, isStreaming: false },
    agents: [],
    readOnly: access === "view",
  });
  return room;
}

function entry(stopReason = "stop"): SessionEntry {
  return {
    type: "message",
    id: uuid(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      stopReason,
      content: [
        { type: "text", text: prefix },
        { type: "thinking", thinking: "private reasoning" },
        { type: "toolCall", arguments: { text: "private arguments" } },
        { type: "text", text: suffix },
      ],
    },
  } as unknown as SessionEntry;
}

test("the largest reply reconstructs exactly, even when both projection and page cuts hit a pair", () => {
  const room = session();
  for (const start of ["a".repeat(5999), "```mermaid\n".padEnd(31999, "b")]) {
    const firstPage = astral.padEnd(replyPartSize - 1, "界");
    const text = (start + firstPage + astral).padEnd(replyLimit - 1, "x") + "!";
    room.append("assistant", text);
    const row = room.snapshot().rows.at(-1)!;
    expect(row.text).toBe(start + note);
    expect(row.more).toEqual({ offset: start.length, total: 262144 });
    const first = room.replyPart(row.id, start.length, 0);
    expect(first).toEqual({ offset: start.length, total: text.length, text: firstPage });
    const cut = start.length;
    for (const bad of [cut - 1, cut + 1, cut + 2, cut + 32768, text.length])
      expect(() => room.replyPart(row.id, bad, 0)).toThrow("format");
    let result = row.text.slice(0, row.more!.offset) + first.text;
    while (result.length < text.length) {
      const part = room.replyPart(row.id, result.length, 0);
      expect(part.offset).toBe(result.length);
      expect(part.total).toBe(text.length);
      expect(part.text.length).toBeGreaterThan(0);
      expect(part.text.length).toBeLessThanOrEqual(32768);
      result += part.text;
    }
    expect(result).toBe(text);
    room.append("assistant", text + "!");
    const tooLong = room.snapshot().rows.at(-1)!;
    expect(tooLong.text).toBe(start + note);
    expect(tooLong.more).toBeUndefined();
    expect(() => room.replyPart(tooLong.id, start.length, 0)).toThrow("historyChanged");
  }
  expect(projectReply(prefix)).toEqual({ text: prefix });
  const drawing = "```svg\n".padEnd(32000, "x");
  expect(projectReply(drawing)).toEqual({ text: drawing });
  expect(projectReply(drawing + "x")).toEqual({
    text: drawing + note,
    more: { offset: 32000, total: 32001 },
  });
});

test("streaming never grants a page; only final visible assistant text can be read", () => {
  const room = session();
  room.receive({
    t: "event",
    event: { type: "message_update", message: { role: "assistant", content: answer } },
  } as unknown as HostFrame);
  expect(room.snapshot().stream).toBe(prefix + note);
  expect(room.snapshot().rows).toEqual([]);
  for (const reason of ["toolUse", "error", "aborted"]) room.receive({ t: "entry", entry: entry(reason) });
  expect(room.snapshot().rows).toEqual([]);
  for (const role of ["mac", "phone", "output", "command", "tool", "error"] as const)
    room.append(role, answer);
  for (const row of room.snapshot().rows) {
    expect(row.text).toBe(prefix + note);
    expect(row.more).toBeUndefined();
    expect(() => room.replyPart(row.id, 6000, 0)).toThrow("historyChanged");
  }
  const final = entry();
  room.receive({ t: "entry", entry: final });
  room.receive({ t: "entry", entry: final });
  room.fromAgent("assistant", answer, uuid(), "length");
  const view = room.snapshot();
  expect(view.stream).toBe("");
  const replies = view.rows.filter((r) => r.role === "assistant");
  expect(replies).toHaveLength(2);
  expect(room.replyPart(replies[0].id, 6000, 0).text).toBe("\n" + suffix);
  expect(room.replyPart(replies[1].id, 6000, 0).text).toBe(suffix);
  expect(JSON.stringify([view, room.runLog()])).not.toMatch(/private|only-on-demand/);
});

test("only a selected native history can supply pages and not until the grant is live", () => {
  const first = entry(),
    last = entry("aborted");
  const share = session({ count: 2 });
  share.receive({ t: "snapshot-chunk", entries: [first, last], final: true });
  expect(share.snapshot().rows).toEqual([]);
  const native = session({ selected: true, count: 2 });
  native.receive({ t: "snapshot-chunk", entries: [first], final: false });
  const row = native.snapshot().rows[0];
  expect(() => native.replyPart(row.id, 6000, 0)).toThrow("closed");
  native.receive({ t: "snapshot-chunk", entries: [last], final: true });
  expect(native.snapshot().rows).toHaveLength(1);
  expect(native.replyPart(row.id, 6000, 0).text).toBe("\n" + suffix);
  expect(() => share.replyPart(row.id, 6000, 0)).toThrow("historyChanged");
  native.close();
  expect(() => native.replyPart(row.id, 6000, 0)).toThrow("closed");
  expect(native.snapshot().rows).toEqual([]);
});

test("viewer, lab and expired grants cannot read overflow", () => {
  for (const room of [session({ access: "view" }), session({ lab: true })]) {
    room.append("assistant", answer);
    room.fromAgent("assistant", answer, uuid());
    for (const row of room.snapshot().rows) {
      expect(row.more).toBeUndefined();
      expect(() => room.replyPart(row.id, 6000, 0)).toThrow("closed");
    }
  }
  const expired = session();
  expired.append("assistant", answer);
  const row = expired.snapshot().rows[0];
  expired.expires = Date.now() - 1;
  expect(() => expired.replyPart(row.id, 6000, 0)).toThrow("closed");
  expect(expired.snapshot().rows).toEqual([]);
});

test("paging leaves receipts, row hashes, sync, scrollback and reading windows compact", () => {
  const room = session();
  const tx = uuid();
  room.send(tx, "followUp", "question");
  expect(() => room.replyPart(tx, 6000, 0)).toThrow("historyChanged");
  room.fromAgent("phone", "question", uuid());
  const before = room.snapshot();
  expect(before.rows[0].receipt).toBe(tx);
  room.append("assistant", answer);
  const view = room.snapshot();
  const row = view.rows[1];
  expect(row.more).toEqual({ offset: 6000, total: answer.length });
  expect(pointText(row)).toBe(JSON.stringify(["assistant", prefix + note]));
  expect(room.replyPart(row.id, 6000, 0).text).toBe(suffix);
  expect(room.snapshot()).toEqual(view);
  expect(JSON.stringify(updates([view], marks([before], true)))).not.toContain(suffix);
  row.more!.offset = 0;
  for (let i = 0; i < liveRows; i++) room.append("tool", "done");
  const tail = room.snapshot().rows;
  const earlier = room.earlier(tail[0].id);
  const located = room.locate({ after: before.rows[0].id }) as WindowPage;
  expect(earlier.rows[1].more).toEqual({ offset: 6000, total: answer.length });
  expect(located.rows[0]).toEqual(earlier.rows[1]);
  expect(JSON.stringify([earlier, located, tail])).not.toContain(suffix);
  expect(room.replyPart(row.id, 6000, 0).text).toBe(suffix);
  expect(room.receiptFor(tx)).toBe("observed");
});

test("tail reset invalidates the old generation and drops only its own suffixes; full clear drops all", () => {
  const room = session();
  room.append("assistant", answer);
  const old = room.snapshot().rows[0];
  for (let i = 1; i < liveRows; i++) room.append("tool", "done");
  room.append("assistant", prefix + "new");
  const recent = room.snapshot().rows.at(-1)!;
  expect(room.replyPart(recent.id, 6000, 0).text).toBe("new");
  room.clearLines(true);
  const revision = room.snapshot().historyRevision!;
  expect(() => room.replyPart(old.id, 6000, 0)).toThrow("historyChanged");
  expect(() => room.replyPart(recent.id, 6000, revision)).toThrow("historyChanged");
  expect(room.replyPart(old.id, 6000, revision).text).toBe(suffix);
  room.clearLines();
  expect(() => room.replyPart(old.id, 6000, room.snapshot().historyRevision!)).toThrow("historyChanged");
});

test("overflow eviction preserves projected rows; row eviction revokes even a tiny suffix", () => {
  const room = session();
  const max = answer.padEnd(replyLimit, "界");
  room.append("assistant", max);
  const first = room.snapshot().rows[0];
  for (let i = 1; i < 13; i++) room.append("assistant", max);
  const view = room.snapshot();
  expect(view.clipped).toBeUndefined();
  expect(view.rows[0].id).toBe(first.id);
  expect(view.rows[0].text).toBe(first.text);
  expect(view.rows[0].more).toBeUndefined();
  expect(() => room.replyPart(first.id, 6000, 0)).toThrow("historyChanged");
  expect(room.replyPart(view.rows[1].id, 6000, 0).total).toBe(replyLimit);
  for (const bySize of [true, false]) {
    const other = session();
    other.append("assistant", answer);
    const old = other.snapshot().rows[0];
    const body = bySize ? "```svg\n".padEnd(32000, "界") : "ok";
    for (let i = 0; i < (bySize ? 66 : Transcript.maxRows); i++) other.append("assistant", body);
    expect(other.snapshot().clipped).toBeTrue();
    expect(() => other.replyPart(old.id, 6000, 0)).toThrow("historyChanged");
  }
  expect(room.replyPart(view.rows.at(-1)!.id, 6000, 0).text.startsWith(suffix)).toBeTrue();
});

test("reply requests carry only finite, typed, bounded cursors and the exact grant", () => {
  const q = {
    op: "replyPart",
    room: uuid(),
    row: uuid(),
    epoch: 1,
    scope: "f".repeat(64),
    revision: 0,
    offset: 6000,
  };
  expect(validReplyRequest(q)).toBeTrue();
  for (const patch of [
    { op: "earlier" },
    { room: "" },
    { row: [q.row] },
    { scope: "f".repeat(63) },
    { epoch: -1 },
    { epoch: 1.5 },
    { revision: -1 },
    { revision: "0" },
    { offset: "6000" },
    { offset: 0.5 },
    { offset: -1 },
    { offset: NaN },
    { offset: Infinity },
    { offset: replyLimit },
    { size: 1 },
    { text: "extra" },
  ])
    expect(validReplyRequest({ ...q, ...patch })).toBeFalse();
});
