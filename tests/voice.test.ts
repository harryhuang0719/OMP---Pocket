import { expect, test } from "bun:test";
import { validVoiceRequest, VoiceInput } from "../src/voice.ts";
import { voiceLeaseMs, voiceLimit, voicePiece, type VoiceRequest } from "../src/voice-types.ts";
import { transcribeVoice, appendDictation } from "../web/voice-transfer.ts";

const grant = { room: crypto.randomUUID(), scope: "a".repeat(64), epoch: 5 };
const base = { op: "voice" as const, id: crypto.randomUUID(), ...grant };
const part = {
  ...base,
  kind: "part" as const,
  total: voiceLimit,
  offset: 0,
  data: new Uint8Array(voicePiece).fill(51),
};
const cancel = { ...base, kind: "cancel" as const };
const pulse = { ...base, kind: "pulse" as const };
const single = { ...part, total: part.data.length };
const signal = new AbortController().signal;

test("accept only exact bounded PCM pieces or scoped cancellation and renewal", () => {
  for (const valid of [part, cancel, pulse, single, { ...part, offset: voicePiece * 2 }])
    expect(validVoiceRequest(valid)).toBeTrue();
  for (const invalid of [
    null,
    {},
    { ...cancel, data: part.data },
    { ...pulse, data: part.data },
    ...[
      { id: "x" },
      { scope: "" },
      { room: "" },
      { epoch: -1 },
      { total: voiceLimit + 2 },
      { total: voiceLimit - 1 },
      { total: 0 },
      { total: 7998, data: part.data.subarray(0, 7998) },
      { offset: -1 },
      { offset: voicePiece - 1 },
      { offset: voiceLimit },
      { data: "not PCM" },
      { data: part.data.subarray(2) },
      { file: "input.wav" },
      { model: "other" },
    ].map((patch) => ({ ...part, ...patch })),
  ])
    expect(validVoiceRequest(invalid)).toBeFalse();
});

test("pieces are ordered, single-owner and short-lived; a foreign cancellation cannot steal a recording", async () => {
  let now = 0,
    calls = 0;
  const host = new VoiceInput(
    {
      async transcribe() {
        calls++;
        return "text";
      },
    },
    () => now,
  );
  const send = (q: VoiceRequest, channel = "a") => host.accept(q, channel, signal);
  const second = { ...part, offset: voicePiece };
  await expect(send(second)).rejects.toThrow("voiceChanged");
  expect(await send(part)).toEqual({ offset: voicePiece });
  await expect(send(part)).rejects.toThrow("voiceChanged");
  await expect(send(second, "b")).rejects.toThrow("voiceBusy");
  await send(cancel, "b");
  await send({ ...cancel, epoch: 4 });
  await send({ ...cancel, scope: "b".repeat(64) });
  await expect(send({ ...second, total: 2 * voicePiece })).rejects.toThrow("voiceChanged");
  expect(await send(second)).toEqual({ offset: 2 * voicePiece });
  now = 30000;
  host.sweep(() => true);
  await expect(send({ ...second, offset: 2 * voicePiece })).rejects.toThrow("voiceChanged");
  await send(part);
  host.sweep(() => false);
  await expect(send(second)).rejects.toThrow("voiceChanged");
  await expect(send(part)).rejects.toThrow("voiceBusy");
  expect(calls).toBe(0);
});

test("a recording that was cancelled while another device spoke does not start afterwards", async () => {
  let now = 0,
    calls = 0;
  const words = Promise.withResolvers<string>(),
    host = new VoiceInput({ transcribe: () => (calls++, words.promise) }, () => now),
    first = host.accept({ ...single, id: crypto.randomUUID() }, "phone", signal);
  // The small cancellation overtakes the recording.
  await host.accept(cancel, "tablet", signal);
  words.resolve("text");
  expect((await first).text).toBe("text");
  now += 5000;
  await expect(host.accept(single, "tablet", signal)).rejects.toThrow("voiceChanged");
  expect(calls).toBe(1);
});

test("only the active voice transfer extends the lease; a vanished page cannot leave a worker behind", async () => {
  let now = 100,
    calls = 0;
  const done = Promise.withResolvers<string>();
  let worker: AbortSignal | undefined;
  const host = new VoiceInput(
    {
      transcribe(_, signal) {
        calls++;
        worker = signal;
        return done.promise;
      },
    },
    () => now,
  );
  await host.accept(pulse, "owner", signal);
  await host.accept(cancel, "owner", signal);
  await expect(host.accept(single, "owner", signal)).rejects.toThrow("voiceChanged");
  expect(calls).toBe(0);
  const id = crypto.randomUUID();
  const result = host.accept({ ...single, id }, "owner", signal);
  host.away("owner", 99);
  host.away("another", now);
  now += voiceLeaseMs - 1;
  expect(await host.accept({ ...pulse, id }, "owner", signal)).toEqual({ offset: single.total });
  now += voiceLeaseMs - 1;
  await expect(host.accept({ ...pulse, id }, "new", signal)).rejects.toThrow("voiceChanged");
  await expect(host.accept({ ...pulse, id, epoch: 4 }, "owner", signal)).rejects.toThrow("voiceChanged");
  host.sweep(() => true);
  expect(worker?.aborted).toBe(false);
  expect(host.resources().state).toBe("running");
  now++;
  host.sweep(() => true);
  expect(worker?.aborted).toBe(true);
  expect(host.resources().state).toBe("stopping");
  await expect(host.accept({ ...pulse, id }, "owner", signal)).rejects.toThrow("voiceChanged");
  await expect(host.accept({ ...single, id: crypto.randomUUID() }, "owner", signal)).rejects.toThrow(
    "voiceBusy",
  );
  let drained = false;
  const drain = host.drain().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  done.resolve("must not return stale text");
  await expect(result).rejects.toThrow("voiceChanged");
  await drain;
  expect(drained).toBe(true);
  expect(host.busy).toBe(false);
  expect(host.resources().state).toBe("idle");
  expect(calls).toBe(1);
});

test("backgrounding and a lost connection clear partial audio and reject late workers", async () => {
  let now = 1;
  const done = Promise.withResolvers<string>();
  let worker: AbortSignal | undefined;
  const host = new VoiceInput(
    {
      transcribe(_, signal) {
        worker = signal;
        return done.promise;
      },
    },
    () => now,
  );
  await host.accept(part, "phone", signal);
  expect(host.resources().state).toBe("receiving");
  host.away("phone", now);
  expect(host.busy).toBe(false);
  now += voiceLeaseMs;
  await expect(host.accept({ ...part, offset: voicePiece }, "phone", signal)).rejects.toThrow("voiceChanged");
  const result = host.accept({ ...single, id: crypto.randomUUID() }, "phone", signal);
  host.away("phone", now);
  expect(worker?.aborted).toBe(true);
  done.resolve("late");
  await expect(result).rejects.toThrow("voiceChanged");
  expect(host.busy).toBe(false);
});

test("the one minute boundary reaches one recognizer; all host bytes are wiped after use", async () => {
  const pcm = new Uint8Array(voiceLimit);
  pcm[0] = 1;
  pcm[voicePiece + 9] = 2;
  pcm[voiceLimit - 1] = 3;
  let copy: Uint8Array | undefined,
    calls = 0;
  const host = new VoiceInput({
    async transcribe(bytes) {
      calls++;
      copy = bytes;
      expect(bytes).toEqual(pcm);
      return "  测试结果。\n";
    },
  });
  const offsets: number[] = [];
  const text = await transcribeVoice(
    pcm,
    grant,
    signal,
    (q) => {
      expect(validVoiceRequest(q)).toBeTrue();
      if (q.kind === "part") offsets.push(q.offset);
      return host.accept(q, "a", signal);
    },
    () => true,
  );
  expect(text).toBe("测试结果。");
  expect(calls).toBe(1);
  expect(offsets).toEqual([0, voicePiece, voicePiece * 2]);
  expect(copy!.some(Boolean)).toBeFalse();
  expect(pcm[voiceLimit - 1]).toBe(3);
});

test("controller loss, explicit cancel or HTTP abort discards a result even if the recognizer ignores the signal", async () => {
  for (const mode of ["cancel", "take", "abort"]) {
    const incoming = new AbortController();
    const deferred = Promise.withResolvers<string>();
    let bytes: Uint8Array | undefined,
      stopped = false;
    const host = new VoiceInput({
      transcribe(b, s) {
        bytes = b;
        s.addEventListener("abort", () => {
          stopped = true;
        });
        return deferred.promise;
      },
    });
    const result = host.accept(single, "a", incoming.signal);
    if (mode === "cancel") await host.accept(cancel, "a", signal);
    else if (mode === "take") host.clear();
    else incoming.abort();
    deferred.resolve("private transcript");
    await expect(result).rejects.toThrow("voiceChanged");
    expect(stopped).toBeTrue();
    expect(bytes!.some(Boolean)).toBeFalse();
  }
});
test("interrupted transfers never resend audio or pass a late transcript to another room", async () => {
  for (const mode of ["grant", "ack", "offline"]) {
    const requests: VoiceRequest[] = [];
    const result = transcribeVoice(
      part.data,
      grant,
      signal,
      async (q) => {
        requests.push(q);
        if (q.kind !== "part") return { offset: 0 };
        if (mode === "offline") throw Error("network");
        return { offset: mode === "ack" ? 0 : q.total, text: "private transcript" };
      },
      () => mode !== "grant" || !requests.length,
    );
    await expect(result).rejects.toThrow(mode === "offline" ? "network" : "voiceChanged");
    expect(requests.map((q) => q.kind)).toEqual(["part", "cancel"]);
    expect(requests[1]).toEqual({ ...cancel, id: requests[0].id });
  }
});
test("recognizer failure details and unreviewable text do not reach the phone", async () => {
  for (const [raw, reason] of [
    ["\t", "voiceSilent"],
    ["a\x00b", "voiceSilent"],
    ["a".repeat(2001), "voiceLong"],
    ["", "voiceFailed"],
  ]) {
    const host = new VoiceInput({
      async transcribe() {
        if (!raw) throw Error("/private/tool/input.wav");
        return raw;
      },
    });
    await expect(host.accept(single, "a", signal)).rejects.toThrow(new RegExp("^" + reason + "$"));
  }
});
test("dictation preserves whitespace and the exact length boundary, never activates a command or a file reference", () => {
  expect(appendDictation("原文  ", "  下一句。 ", 2000)).toBe("原文  \n下一句。");
  expect(appendDictation("first\n", "second", 12)).toBe("first\nsecond");
  expect(appendDictation("", " hello ", 5)).toBe("hello");
  expect(() => appendDictation("first", "second", 11)).toThrow("voiceLong");
  expect(() => appendDictation("", "\n", 2000)).toThrow("voiceSilent");
  for (const line of [" /usage reset", "／close", "!echo", "$job", "^note", "check @/private"])
    expect(() => appendDictation("", line, 2000)).toThrow("voiceCommand");
  expect(() => appendDictation("/new", "speech", 2000)).toThrow("voiceCommand");
  expect(() => appendDictation("read @secret.txt", "speech", 2000)).toThrow("voiceCommand");
  expect(appendDictation("", "person@example.test", 2000)).toBe("person@example.test");
});
