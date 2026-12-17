import { test, expect } from "bun:test";
import { ReviewWatch } from "../src/review-watch.ts";
import type { Session } from "../src/session.ts";
import type { Activity } from "../src/activity.ts";
import type { Delivery } from "../src/transfer.ts";
import { cellProof } from "../web/review-proof.ts";
import { sanitizeReview } from "../web/review-vault.ts";
import {
  type ReviewData,
  type Issue,
  type Round,
  type Attempt,
  sameVersion,
  approveStats,
  promote,
  corrections,
  combine,
  invalidateRound,
  resultFile,
  versionOf,
} from "../web/review-model.ts";

const make = (name = "Review.pdf", index = 0): Delivery => ({
  key: "k" + index,
  folder: "Pocket-Out",
  name,
  modified: 3000 + index,
  size: 58,
  revision: "v" + index,
});
const file = make(),
  edited = make(file.name, 1);
function fixture() {
  let now = 200000,
    observed = true;
  const room = {
    id: crypto.randomUUID(),
    access: "control",
    live: true,
    busy: false,
    lab: false,
    ended: false,
    receiptFor: () => (observed ? "observed" : "unknown"),
  };
  const s = room as unknown as Session;
  const owner = { device: "phone", link: crypto.randomUUID() };
  const w = new ReviewWatch(() => now);
  w.track(s, crypto.randomUUID(), owner, [file.key], [file, make("Old.pdf", 4)]);
  const event = (kind: Activity["kind"], files = [edited], start = 200001) =>
    w.observe(s, { kind, room: room.id, at: now + 1, start, steps: 0, seq: 0 }, files);
  return { room, s, w, owner, event, step: (dt: number) => (now += dt), lose: () => (observed = false) };
}

test("owner-only, once-only notice bound to a confirmed task and file", () => {
  const { event, w, s, owner } = fixture();
  expect(w.watching(s)).toBe(true);
  expect(event("started")).toBeUndefined();
  expect(w.scan(s, [edited])).toBeUndefined();
  expect(event("progress")).toBeUndefined();
  expect(event("waiting")).toBeUndefined();
  expect(event("resumed")).toBeUndefined();
  expect(event("finished")).toEqual(owner);
  expect(w.ready(s, "another")).toBeUndefined();
  expect(w.ready(s, owner.device)).toBe(owner.link);
  expect(event("finished")).toBeUndefined();
  expect(w.scan(s, [edited])).toBeUndefined();
  expect(w.watching(s)).toBeFalse();
  event("started", [], 200005);
  expect(w.ready(s, owner.device)).toBeUndefined();
});
test("a new file with a compatible extension is only a candidate, unrelated output is silent", () => {
  const { event, s, w, owner } = fixture();
  event("started");
  expect(event("finished", [file, make("Other.xlsx", 9), make("Old.pdf", 6)])).toBeUndefined();
  expect(w.scan(s, [make("R2.PDF", 8)])).toEqual(owner);
  expect(w.scan(s, [make("R3.pdf", 9)])).toBeUndefined();
});
test("late files require an idle session, a short settle window, and no newer task", () => {
  const { event, s, w, room, owner } = fixture();
  event("started");
  event("finished", [file]);
  room.busy = true;
  expect(w.scan(s, [edited])).toBeUndefined();
  room.busy = false;
  expect(w.scan(s, [edited])).toEqual(owner);
  for (const newer of [true, false]) {
    const x = fixture();
    x.event("started");
    x.event("finished", [file]);
    if (newer) x.event("started", [], 200006);
    else x.step(120001);
    expect(x.w.scan(x.s, [edited])).toBeUndefined();
  }
});
test("a stale, failed, interrupted or unconfirmed request can never announce a review", () => {
  for (const why of [
    "ended",
    "closed",
    "expired",
    "view",
    "lab",
    "failed",
    "stopped",
    "unknown",
    "old",
    "previous",
  ]) {
    const x = fixture();
    if (why !== "previous") x.event("started");
    if (why === "failed" || why === "stopped") x.event(why);
    if (why === "ended") x.room.ended = true;
    if (why === "closed") x.room.live = false;
    if (why === "expired") x.step(86400000);
    if (why === "view") x.room.access = "view";
    if (why === "lab") x.room.lab = true;
    if (why === "unknown") x.lose();
    expect(x.event("finished", [edited], why === "old" ? 198000 : 200001)).toBeUndefined();
    expect(x.w.scan(x.s, [edited])).toBeUndefined();
  }
});

const attempt = (from?: string): Attempt => ({
  tx: crypto.randomUUID(),
  link: crypto.randomUUID(),
  at: Date.now(),
  from,
});
const source = {
  file,
  place: { index: 1, zoom: 1, left: 0, top: 0 },
  mark: { where: "第 2 页" },
  proof: { kind: "page" as const, image: "data:image/jpeg;base64,SECRET" },
};
const checked = { ...source, file: edited };
const pin = (text: string): Issue => ({ ...source, id: crypto.randomUUID(), text });
function batch(): Round {
  return {
    link: crypto.randomUUID(),
    at: Date.now(),
    index: 0,
    notes: [
      { ...pin("approved"), decision: { kind: "pass", checked } },
      { ...pin("old text"), reason: "further changes", decision: { kind: "redo", checked } },
    ],
  };
}
test("revision survives key rotation only in the same directory, missing/ambiguous candidates are never guessed", () => {
  const rotated = { ...file, key: "fresh key" };
  expect(sameVersion(file, rotated)).toBeTrue();
  expect(sameVersion(file, { ...rotated, folder: "" })).toBeFalse();
  expect(sameVersion(file, { ...rotated, revision: undefined })).toBeFalse();
  expect(versionOf(source, [rotated])).toBe("current");
  const alt = make("v2.pdf", 6);
  const n = pin("A");
  expect(resultFile(n, [alt])).toBeUndefined();
  n.replacement = alt;
  expect(resultFile(n, [edited])).toBeUndefined();
  expect(resultFile(n, [edited, alt])).toBe(alt);
  expect(resultFile(n, [alt, alt])).toBeUndefined();
});
test("only confirmed corrections can be sent, promote once and keep independent annotations", () => {
  const r = batch();
  expect(approveStats(r)).toEqual({ pass: 1, redo: 1, open: 0 });
  const text = combine(corrections(r));
  expect(text).toContain("further changes");
  expect(text).not.toMatch(/SECRET|approved|old text/);
  expect(corrections(r)[0].file.key).toBe(edited.key);
  r.notes[1].editing = true;
  expect(approveStats(r)).toEqual({ pass: 1, redo: 0, open: 1 });
  expect(corrections(r)).toHaveLength(0);
  r.notes[1].editing = false;
  const b: ReviewData = { notes: [pin("another batch")], rounds: [r], attempt: attempt(r.link) };
  const next = promote(b)!;
  expect(next.notes.map((x) => x.text)).toEqual(["further changes"]);
  expect(next.notes[0].proof).toBe(checked.proof);
  expect(b.notes[0].text).toBe("another batch");
  expect(promote(b)).toBeUndefined();
  expect(b.rounds).toHaveLength(1);
  const fresh: ReviewData = { notes: [pin("original")], rounds: [], message: "edited", attempt: attempt() };
  expect(promote(fresh)?.notes[0].text).toBe("original");
  expect(fresh.notes).toHaveLength(0);
  expect(fresh.message).toBeUndefined();
});
test("file replacement invalidates only affected decisions, preserving the user's edited text", () => {
  const r = batch();
  r.draft = "edited text";
  const other = make("second.pdf", 2);
  r.notes[1].replacement = other;
  r.notes[1].decision = { kind: "redo", checked: { ...checked, file: other } };
  expect(invalidateRound(r, [other, edited])).toBeFalse();
  expect(invalidateRound(r, [other, make("Review.pdf", 8)])).toBeTrue();
  expect(approveStats(r)).toEqual({ pass: 0, redo: 1, open: 1 });
  expect(r.staleDraft).toBe("edited text");
  expect(r.draft).toBeUndefined();
  expect(invalidateRound(r, [])).toBeTrue();
  expect(approveStats(r).open).toBe(2);
});
test("restored review data cannot supply scope, controller or an invalid index", () => {
  const r = batch(),
    x = { rounds: [r], notes: [], scope: "untrusted", pending: "forged" };
  expect(sanitizeReview(x)).not.toHaveProperty("scope");
  expect(sanitizeReview(x)).not.toHaveProperty("pending");
  expect(() => sanitizeReview({ ...x, attempt: attempt("fake") })).toThrow();
  r.index = 99;
  expect(() => sanitizeReview(x)).toThrow();
});
test("real source addresses and sparse rows are respected, renamed sheets and lost locations fail closed", () => {
  const sheet = {
    name: "实验",
    rows: [
      ["a", "", "20"],
      ["x", "y", "42"],
    ],
    rowIds: [2, 8],
    clipped: false,
  };
  const mark = { where: "工作表「实验」 B8:C8", target: { cells: { top: 8, bottom: 8, left: 1, right: 2 } } };
  const result = cellProof(sheet, mark);
  expect(result.proof.cells).toEqual([
    { key: "B8", value: "y" },
    { key: "C8", value: "42" },
  ]);
  expect(result.mark.excerpt).toContain("42");
  expect(() => cellProof({ ...sheet, name: "实验2" }, mark)).toThrow("location");
  expect(() => cellProof({ ...sheet, rowIds: [2, 6] }, mark)).toThrow("location");
  const large = { ...sheet, rows: Array.from({ length: 14 }, () => Array(14).fill("7")), rowIds: undefined };
  const partial = cellProof(large, { where: "工作表「实验」" });
  expect(partial.proof.clipped).toBeTrue();
  expect(partial.proof.cells).toHaveLength(120);
});
