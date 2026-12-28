import {
  voicePiece,
  voicePulseMs,
  type VoiceRequest,
  type VoiceGrant,
  type VoiceResult,
} from "../src/voice-types.ts";

export async function transcribeVoice(
  pcm: Uint8Array,
  grant: VoiceGrant,
  signal: AbortSignal,
  send: (request: VoiceRequest, signal?: AbortSignal) => Promise<VoiceResult>,
  valid: () => boolean,
) {
  const base = { op: "voice" as const, id: crypto.randomUUID(), ...grant };
  const lease = new AbortController(),
    active = AbortSignal.any([signal, lease.signal]);
  let offset = 0;
  const fresh = () => !active.aborted && valid();
  // Only this user action can keep its recognizer alive. Session sync, an
  // observer in another tab, and a buffering reverse proxy cannot renew it.
  async function pulse() {
    if (!fresh()) return lease.abort();
    try {
      await send({ ...base, kind: "pulse" }, AbortSignal.any([active, AbortSignal.timeout(2500)]));
      if (!active.aborted) timer = setTimeout(pulse, voicePulseMs);
    } catch {
      lease.abort();
    }
  }
  let timer = setTimeout(pulse, voicePulseMs);
  try {
    while (offset < pcm.length && fresh()) {
      const data = pcm.subarray(offset, offset + voicePiece);
      const result = await send({ ...base, kind: "part", offset, total: pcm.length, data }, active);
      offset += data.length;
      if (!fresh() || result.offset !== offset) throw Error("voiceChanged");
      if (offset === pcm.length && result.text) return result.text;
    }
    throw Error("voiceChanged");
  } catch (error) {
    // Never retry an interrupted recording automatically. An explicit retry
    // uses a fresh id. Cancellation is scoped even if the tab was superseded.
    if (!active.aborted) void send({ ...base, kind: "cancel" }, AbortSignal.timeout(4000)).catch(() => {});
    if (lease.signal.aborted) throw Error("offline");
    throw error;
  } finally {
    clearTimeout(timer);
    lease.abort();
  }
}

export function appendDictation(existing: string, transcript: string, max: number) {
  const text = transcript.trim();
  if (!text || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw Error("voiceSilent");
  const next = existing + (existing && !existing.endsWith("\n") ? "\n" : "") + text;
  // A transcription must never silently become a command, shell action or
  // a local file reference. Let the user correct it in the review field.
  if (/^\s*[/／!$^]/u.test(next) || /(?:^|\s)@\S/.test(next)) throw Error("voiceCommand");
  if (next.length > max) throw Error("voiceLong");
  return next;
}
