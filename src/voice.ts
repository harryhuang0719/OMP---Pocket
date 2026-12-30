import { Fault, requireThat } from "./session.ts";
import type { SpeechEngine } from "./speech-engine.ts";
import {
  voiceLeaseMs,
  voiceLimit,
  voicePiece,
  voiceRate,
  type VoiceRequest,
  type VoiceResult,
} from "./voice-types.ts";
import { sampleSpeechPeak } from "./resources.ts";

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validVoiceRequest(input: unknown): input is VoiceRequest {
  const q = input as VoiceRequest;
  if (
    !q ||
    typeof q !== "object" ||
    Array.isArray(q) ||
    q.op !== "voice" ||
    typeof q.id !== "string" ||
    !idPattern.test(q.id) ||
    typeof q.room !== "string" ||
    !idPattern.test(q.room) ||
    !Number.isSafeInteger(q.epoch) ||
    q.epoch < 0 ||
    typeof q.scope !== "string" ||
    !/^[a-f0-9]{64}$/.test(q.scope)
  )
    return false;
  if (q.kind === "cancel" || q.kind === "pulse") return Object.keys(q).length === 6;
  return (
    q.kind === "part" &&
    Object.keys(q).length === 9 &&
    Number.isSafeInteger(q.total) &&
    q.total >= voiceRate / 2 &&
    q.total <= voiceLimit &&
    q.total % 2 === 0 &&
    Number.isSafeInteger(q.offset) &&
    q.offset >= 0 &&
    q.offset < q.total &&
    q.offset % voicePiece === 0 &&
    q.data instanceof Uint8Array &&
    q.data.length === Math.min(q.total - q.offset, voicePiece)
  );
}

type Operation = {
  id: string;
  room: string;
  scope: string;
  epoch: number;
  channel: string;
  offset: number;
  bytes: Uint8Array;
  controller: AbortController;
  expires: number;
  sentAt: number;
  recognition?: Promise<string>;
};

// One current signed controller, at most one in-memory recording. No audio
// goes through the attachment store, task history or resumable draft vault.
export class VoiceInput {
  private work?: Operation;
  private lastStart = -Infinity;
  private peak?: ReturnType<typeof sampleSpeechPeak>;
  private readonly cancelled = new Map<string, number>();
  constructor(
    private engine: SpeechEngine,
    private now: () => number = Date.now,
  ) {}
  get busy() {
    return !!this.work;
  }
  get room() {
    return this.work?.room;
  }
  private measure() {
    const pid = this.engine.pid;
    if (!pid || this.work?.controller.signal.aborted) return;
    const next = sampleSpeechPeak(pid);
    if (
      next &&
      (!this.peak ||
        (next.peakKind === this.peak.peakKind && next.peakMB > this.peak.peakMB) ||
        (next.peakKind === "footprint" && this.peak.peakKind === "rss"))
    )
      this.peak = next;
  }
  resources() {
    const job = this.work;
    const state = !job
      ? "idle"
      : job.controller.signal.aborted
        ? "stopping"
        : job.recognition
          ? "running"
          : "receiving";
    return { state, pid: this.engine.pid, ...this.peak } as const;
  }
  clear() {
    const job = this.work;
    if (!job || job.controller.signal.aborted) return;
    this.measure();
    job.controller.abort();
    job.bytes.fill(0);
    // A terminating recognizer retains its slot until the OS reaps it.
    if (!job.recognition) this.work = undefined;
  }
  forget() {
    this.clear();
    this.peak = undefined;
    this.cancelled.clear();
  }
  async drain() {
    this.clear();
    await this.work?.recognition?.catch(() => {});
  }
  away(channel: string, at: number) {
    if (this.work?.channel === channel && this.work.sentAt <= at) this.clear();
  }
  sweep(valid: (room: string, channel: string) => boolean) {
    const job = this.work,
      now = this.now();
    if (job && (now >= job.expires || !valid(job.room, job.channel))) this.clear();
    for (const [id, until] of this.cancelled) if (now >= until) this.cancelled.delete(id);
  }
  async accept(
    q: VoiceRequest,
    channel: string,
    signal: AbortSignal,
    sentAt = this.now(),
  ): Promise<VoiceResult> {
    const now = this.now();
    if (this.work && now >= this.work.expires) this.clear();
    let job = this.work;
    const same =
      job &&
      job.channel === channel &&
      job.room === q.room &&
      job.id === q.id &&
      job.scope === q.scope &&
      job.epoch === q.epoch;
    const tag = channel + ":" + q.id;
    if (q.kind === "cancel") {
      if (same) this.clear();
      // Cancellation may overtake the first encrypted upload on mobile, also while another device speaks.
      if (!job || same || job.channel !== channel) {
        if (this.cancelled.size >= 128) this.cancelled.delete(this.cancelled.keys().next().value!);
        this.cancelled.set(tag, now + 60000);
      }
      return { offset: 0 };
    }
    requireThat(!signal.aborted && !this.cancelled.has(tag), 409, "voiceChanged");
    if (q.kind === "pulse") {
      // A ping can arrive before the first piece. Never let it start work.
      if (!job) return { offset: 0 };
      requireThat(same && !job.controller.signal.aborted, 409, "voiceChanged");
      job.expires = now + voiceLeaseMs;
      return { offset: job.offset };
    }
    requireThat(q.kind === "part", 400, "format");
    if (job) {
      requireThat(same, 409, "voiceBusy");
      requireThat(
        !job.controller.signal.aborted && q.offset === job.offset && q.total === job.bytes.length,
        409,
        "voiceChanged",
      );
    } else {
      requireThat(q.offset === 0, 409, "voiceChanged");
      requireThat(now - this.lastStart >= 1200, 429, "voiceBusy");
      this.lastStart = now;
      this.work = job = {
        id: q.id,
        room: q.room,
        scope: q.scope,
        epoch: q.epoch,
        channel,
        bytes: new Uint8Array(q.total),
        offset: 0,
        controller: new AbortController(),
        sentAt,
        expires: now + voiceLeaseMs,
      };
    }
    job.bytes.set(q.data, job.offset);
    job.offset += q.data.length;
    job.expires = now + voiceLeaseMs;
    if (job.offset < q.total) return { offset: job.offset };
    const abort = () => {
      if (this.work === job) this.clear();
    };
    signal.addEventListener("abort", abort, { once: true });
    this.peak = undefined;
    let sampler: ReturnType<typeof setInterval> | undefined;
    try {
      job.recognition = this.engine.transcribe(job.bytes, job.controller.signal);
      sampler = setInterval(() => this.measure(), 150);
      sampler.unref();
      const text = await job.recognition;
      requireThat(
        !job.controller.signal.aborted && !signal.aborted && this.now() < job.expires,
        409,
        "voiceChanged",
      );
      const clean = text.trim();
      requireThat(clean && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean), 400, "voiceSilent");
      requireThat(clean.length <= 2000, 400, "voiceLong");
      return { offset: job.offset, text: clean };
    } catch (e) {
      if (job.controller.signal.aborted || signal.aborted || this.now() >= job.expires)
        throw new Fault(409, "voiceChanged");
      const code =
        e instanceof Error &&
        ["voiceSilent", "voiceUnavailable", "voiceFailed", "voiceTimeout", "voiceLong", "voiceBusy"].includes(
          e.message,
        )
          ? e.message
          : "voiceFailed";
      throw new Fault(422, code);
    } finally {
      clearInterval(sampler);
      signal.removeEventListener("abort", abort);
      job.bytes.fill(0);
      if (this.work === job) this.work = undefined;
    }
  }
}
