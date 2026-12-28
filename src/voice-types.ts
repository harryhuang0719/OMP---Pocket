// Only raw mono signed PCM16 little-endian. The caller never chooses a host
// file, URL, decoder, model, language prompt or executable.
export const voiceRate = 16000;
export const voiceSeconds = 60;
export const voiceLimit = voiceSeconds * voiceRate * 2;
export const voicePiece = 20 * voiceRate * 2;
// Only an active foreground transfer renews this lease. Do not rely on the
// HTTP connection closing: a tunnel can keep its upstream request alive.
export const voiceLeaseMs = 5000;
export const voicePulseMs = 1250;
export type VoiceGrant = { room: string; scope: string; epoch: number };
export type VoiceRequest = VoiceGrant & { op: "voice"; id: string } & (
    | { kind: "cancel" | "pulse" }
    | { kind: "part"; offset: number; total: number; data: Uint8Array }
  );
export type VoiceResult = { offset: number; text?: string };

export function voiceAudible(pcm: Uint8Array): boolean {
  if (pcm.length % 2 || pcm.length < voiceRate / 2 || pcm.length > voiceLimit) return false;
  // Three audible 20 ms frames, discounting DC bias and isolated clicks.
  const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const frame = voiceRate / 50;
  let audible = 0;
  for (let i = 0; i + frame * 2 <= pcm.length; ) {
    let sum = 0;
    let energy = 0;
    for (let j = 0; j < frame; j++, i += 2) {
      const x = samples.getInt16(i, true);
      sum += x;
      energy += x * x;
    }
    if (energy - (sum * sum) / frame >= frame * 64 ** 2 && ++audible === 3) return true;
  }
  return false;
}
