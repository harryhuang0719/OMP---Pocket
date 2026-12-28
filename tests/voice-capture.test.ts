import { expect, test } from "bun:test";
import { voiceLimit, voiceRate } from "../src/voice-types.ts";
import { readVoiceFile, voicePCM } from "../web/voice-capture.ts";

test("short stereo memos mix to mono signed little-endian PCM and clamp rather than wrap", () => {
  const left = new Float32Array(voiceRate / 4),
    right = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) left[i] = i % 2 ? -1 : 1;
  right.set([0, 0, 2, -2]);
  const pcm = voicePCM(left, right);
  expect(pcm.length).toBe(8000);
  expect([...pcm.subarray(0, 8)]).toEqual([0, 0x40, 0, 0xc0, 0xff, 0x7f, 0, 0x80]);
  expect(() => voicePCM(left.subarray(1))).toThrow("voiceShort");
  expect(() =>
    voicePCM(
      left,
      left.map((x) => -x),
    ),
  ).toThrow("voiceSilent");
  expect(() => voicePCM(left.fill(0.25))).toThrow("voiceSilent");
});

test("never trim a selected memo silently, but keep recorder padding out of the upload", () => {
  const padded = new Float32Array(voiceLimit / 2 + 1);
  for (let i = 0; i < 1600; i++) padded[i] = i % 2 ? -0.125 : 0.125;
  padded[padded.length - 2] = 0.5;
  padded[padded.length - 1] = -0.5;
  expect(() => voicePCM(padded)).toThrow("voiceLong");
  const pcm = voicePCM(padded, undefined, true);
  expect(pcm.byteLength).toBe(voiceLimit);
  expect([...pcm.subarray(-2)]).toEqual([0, 0x40]);
});

test("a playlist disguised as a memo never reaches the media loader", async () => {
  const file = new File(["#EXTM3U\n#EXTINF:1,clip\nsegment.aac\n"], "memo.m4a", { type: "audio/mp4" });
  await expect(readVoiceFile(file, new AbortController().signal)).rejects.toThrow("voiceFormat");
});
