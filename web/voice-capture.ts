import { voiceAudible, voiceLimit, voiceRate, voiceSeconds } from "../src/voice-types.ts";

const maxBytes = 12 * 1024 * 1024;

// OfflineAudioContext resamples during decoding, but keeps the source channel count.
export function voicePCM(left: Float32Array, right?: Float32Array, recorded = false) {
  if (left.length < voiceRate / 4) throw new Error("voiceShort");
  // The recorder can include codec padding when the 60-second timer stops it.
  // Never silently truncate a file the user selected.
  if (!recorded && left.length > voiceLimit / 2) throw new Error("voiceLong");
  const frames = Math.min(left.length, voiceLimit / 2),
    pcm = new Uint8Array(frames * 2),
    view = new DataView(pcm.buffer);
  for (let i = 0; i < frames; i++) {
    const sample = right ? (left[i] + right[i]) * 0.5 : left[i];
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true);
  }
  if (!voiceAudible(pcm)) throw new Error("voiceSilent");
  return pcm;
}

async function decode(blob: Blob, signal: AbortSignal, recorded: boolean) {
  if (blob.size > maxBytes) throw new Error("voiceSize");
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  const audio = await new OfflineAudioContext(1, 1, voiceRate).decodeAudioData(bytes);
  signal.throwIfAborted();
  if (audio.sampleRate !== voiceRate || audio.numberOfChannels > 2) throw new Error("voiceFormat");
  return voicePCM(
    audio.getChannelData(0),
    audio.numberOfChannels === 2 ? audio.getChannelData(1) : undefined,
    recorded,
  );
}

// Don't give playlists, external URLs or arbitrary picker MIME types to a media element.
function audioType(header: Uint8Array) {
  const tag = (i: number) => String.fromCharCode(...header.subarray(i, i + 4));
  if (tag(0) === "RIFF" && tag(8) === "WAVE") return "audio/wav";
  if (tag(4) === "ftyp") return "audio/mp4";
  if (tag(0) === "OggS") return "audio/ogg";
  if (tag(0) === "\x1a\x45\xdf\xa3") return "audio/webm";
  if (header[0] === 0xff && (header[1] & 0xf6) === 0xf0) return "audio/aac";
  if (tag(0).startsWith("ID3") || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0)) return "audio/mpeg";
}

// A small compressed file can expand to hours of PCM. Probe duration first;
// reject unknown lengths rather than passing those files to decodeAudioData.
async function checkDuration(blob: Blob, signal: AbortSignal) {
  const audio = new Audio(),
    url = URL.createObjectURL(blob),
    { promise, resolve, reject } = Promise.withResolvers<number>(),
    fail = () => reject(signal.reason ?? new Error("voiceFormat")),
    timer = window.setTimeout(fail, 10000);
  try {
    audio.onloadedmetadata = () => resolve(audio.duration);
    audio.onerror = fail;
    signal.addEventListener("abort", fail);
    audio.preload = "metadata";
    audio.src = url;
    audio.load();
    const duration = await promise;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("voiceFormat");
    if (duration > voiceSeconds) throw new Error("voiceLong");
  } finally {
    signal.removeEventListener("abort", fail);
    clearTimeout(timer);
    audio.onloadedmetadata = audio.onerror = null;
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}

export async function readVoiceFile(file: File, signal: AbortSignal) {
  if (file.size > maxBytes) throw new Error("voiceSize");
  const type = audioType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  signal.throwIfAborted();
  if (!type) throw new Error("voiceFormat");
  await checkDuration(file.slice(0, file.size, type), signal);
  signal.throwIfAborted();
  return decode(file, signal, false);
}

export async function recordVoice(
  signal: AbortSignal,
  started: (stop: () => void) => void,
  stopped: () => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }),
    tracks = stream.getTracks(),
    { promise, resolve, reject } = Promise.withResolvers<Blob>(),
    chunks: Blob[] = [];
  let timer = 0,
    recorder: MediaRecorder | undefined,
    stopping = false,
    blob: Blob;
  function release() {
    for (const track of tracks) if (track.readyState !== "ended") track.stop();
  }
  function cancel() {
    release();
    reject(signal.reason);
  }
  try {
    // A permission prompt can outlive this dialog or even the selected host.
    signal.throwIfAborted();
    if (!tracks.some((track) => track.readyState === "live")) throw new Error("voiceMic");
    const mic = new MediaRecorder(stream);
    recorder = mic;
    mic.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    mic.onerror = () => reject(new Error("voiceMic"));
    mic.onstop = () => {
      if (!stopping) return reject(new Error("voiceMic"));
      if (!chunks.length) return reject(new Error("voiceShort"));
      resolve(chunks.length === 1 ? chunks[0] : new Blob(chunks));
    };
    mic.start();
    const start = performance.now();
    function stop() {
      if (stopping || mic.state === "inactive") return;
      stopping = true;
      mic.stop();
      release();
      if (performance.now() - start < 250) reject(new Error("voiceShort"));
      stopped();
    }
    signal.addEventListener("abort", cancel);
    timer = window.setTimeout(stop, voiceSeconds * 1000);
    started(stop);
    blob = await promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    release();
    if (recorder) {
      recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
  }
  signal.throwIfAborted();
  return decode(blob, signal, true);
}
