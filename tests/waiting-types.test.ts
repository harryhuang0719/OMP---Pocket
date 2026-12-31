// The contract of "who is waiting for me": the key that stands for one reply.
import { expect, test } from "bun:test";
import { able, lifecycleVersion } from "../src/lifecycle.ts";
import { isWaitingKey, waitingKey } from "../src/waiting-types.ts";

test("a key has the shape of a random id, is the same for the same reply and another for the next", () => {
  // Made up, in the shape of the ids that Codex gives its sessions.
  const thread = "01234567-89ab-7def-8123-456789abcdef";
  const first = waitingKey("codex", thread, "turn-1");
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(first).toHaveLength(36);
  expect(waitingKey("codex", thread, "turn-1")).toBe(first);
  expect(waitingKey("codex", thread, "turn-2")).not.toBe(first);
  expect(waitingKey("omp", thread, "turn-1")).not.toBe(first);
  // Two parts are never read as one.
  expect(waitingKey("codex", "ab", "c")).not.toBe(waitingKey("codex", "a", "bc"));
  // Nothing that a command accepts can be read out of it.
  expect(first).not.toContain(thread.slice(0, 8));
  expect(isWaitingKey(first)).toBe(true);
  for (const bad of [
    thread.toUpperCase(),
    first + "0",
    first.slice(1),
    "",
    7,
    null,
    undefined,
    "../" + first,
  ])
    expect(isWaitingKey(bad)).toBe(false);
});

// A page asks a computer for `waitingSeen` only when that computer says it is this new.
test("a computer that takes waitingSeen says so with its version", () => {
  expect(able.waiting).toBe(31);
  expect(lifecycleVersion).toBeGreaterThanOrEqual(able.waiting);
});
