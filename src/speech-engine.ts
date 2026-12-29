import {
  accessSync,
  constants,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { stagingFolder } from "./staging.ts";
import { voiceAudible, voiceLimit, voiceRate } from "./voice-types.ts";

export interface SpeechEngine {
  readonly pid?: number;
  transcribe(pcm: Uint8Array, signal: AbortSignal): Promise<string>;
}

const maxText = 2000;
const maxOutput = 3 * maxText + 2; // UTF-8 per UTF-16 code unit, plus the line ending.
const truncated = 65;
const modelFiles = [
  "chat_template.json",
  "config.json",
  "generation_config.json",
  "merges.txt",
  "model.safetensors",
  "preprocessor_config.json",
  "tokenizer_config.json",
  "vocab.json",
];

// Never search PATH, a project, an environment-selected cache or arbitrary Python environments.
function trusted(path: string) {
  const st = lstatSync(path);
  // Homebrew's two shared index directories are writable by macOS administrators.
  const admin = st.gid === 80 && (path === "/opt/homebrew/opt" || path === "/opt/homebrew/Cellar");
  if ((st.uid !== process.getuid!() && st.uid !== 0) || st.mode & (admin ? 0o002 : 0o022))
    throw new Error("voiceUnavailable");
  return st;
}

function directory(root: string, relative: string) {
  let path = root;
  for (const part of relative.split("/")) {
    path = join(path, part);
    if (!trusted(path).isDirectory()) throw new Error("voiceUnavailable");
  }
  return path;
}

function regular(path: string, executable = false) {
  const st = trusted(path);
  if (!st.isFile() || !st.size) throw new Error("voiceUnavailable");
  accessSync(path, executable ? constants.X_OK : constants.R_OK);
  return st.size;
}

function snapshot(home: string) {
  const repo = directory(home, ".cache/huggingface/hub/models--Qwen--Qwen3-ASR-0.6B");
  const snapshots = directory(repo, "snapshots");
  for (const revision of readdirSync(snapshots)) {
    if (!/^[0-9a-f]{40}$/.test(revision)) continue;
    try {
      const dir = directory(snapshots, revision);
      if (readdirSync(dir).some((name) => name.endsWith(".safetensors") && name !== "model.safetensors"))
        continue;
      const complete = modelFiles.every((name) => {
        const path = join(dir, name);
        let file = path;
        if (lstatSync(path).isSymbolicLink()) {
          const link = readlinkSync(path);
          const hash = basename(link);
          if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) return false;
          file = join(directory(repo, "blobs"), hash);
          if (link !== `../../blobs/${hash}` && link !== file) return false;
        }
        const size = regular(file);
        // The published, unsharded 0.6B weights. Reject truncated downloads and other model sizes.
        return name !== "model.safetensors" || size === 1_876_091_704;
      });
      if (complete) return dir;
    } catch {
      // A partial or evicted revision must not hide a complete one.
    }
  }
}

// -I excludes cwd/user imports; -S skips .pth files and sitecustomize. Add only the verified
// tool packages. Read through EOF before loading the model, rejecting even a short pipe write.
const input = `
import os, sys, resource, threading, time
from contextlib import redirect_stdout
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
# A hard-killed service cannot run its normal abort/drain path. Never leave
# the model running under init after the input pipe has already closed.
def watch_parent():
    while os.getppid() == ${process.pid}:
        time.sleep(0.5)
    os._exit(1)
threading.Thread(target=watch_parent, daemon=True).start()
raw = sys.stdin.buffer.read(${voiceLimit + 1})
if len(raw) != int(sys.argv[3]) or not ${voiceRate / 2} <= len(raw) <= ${voiceLimit} or len(raw) % 2:
    sys.exit(1)
sys.path.append(sys.argv[2])
with redirect_stdout(sys.stderr):
    import numpy as np
    wave = np.frombuffer(raw, dtype="<i2")
`;

const mlxASR = `${input}
    from mlx_qwen3_asr import Session
    import mlx.core as mx
    session = Session(model=sys.argv[1])
    mx.synchronize()
    mx.clear_cache()
    out = session.transcribe(audio=(wave, ${voiceRate}), max_new_tokens=1024)
    if out.truncated:
        sys.exit(${truncated})
print(out.text.strip())
`;

const linuxASR = `${input}
    from qwen_asr import Qwen3ASRModel
    wave = wave.astype(np.float32)
    wave /= 32768
    del raw
    model = Qwen3ASRModel.from_pretrained(sys.argv[1], local_files_only=True, use_safetensors=True,
                                         trust_remote_code=False, max_new_tokens=6144)
    text = model.transcribe(audio=(wave, ${voiceRate}))[0].text
print(text.strip())
`;

// uv links to a managed CPython, a Linux system interpreter or Homebrew's versioned framework.
// Check both the venv's configured base (stdlib) and the actual executable before each spawn.
function interpreter(uv: string, tool: string, version: string) {
  const cfg = join(tool, "pyvenv.cfg");
  if (regular(cfg) > 8192) return;
  const homes = [...readFileSync(cfg, "utf8").matchAll(/^[ \t]*home[ \t]*=(.*)$/gim)];
  if (homes.length !== 1) return;
  const bin = homes[0][1].trim();
  const minor = version.slice("python".length);
  let target = join(bin, version);
  if (process.platform === "darwin" && bin === `/opt/homebrew/opt/python@${minor}/bin`) {
    const brew = directory("/", "opt/homebrew");
    const opt = directory(brew, "opt");
    const cellar = directory(brew, "Cellar");
    const formula = `python@${minor}`;
    const linked = realpathSync(join(opt, formula));
    const release = basename(linked);
    if (!/^3\.\d+\.\d+(?:_\d+)?$/.test(release) || !release.startsWith(`${minor}.`)) return;
    const keg = directory(cellar, `${formula}/${release}`);
    if (linked !== keg) return;
    directory(keg, "bin");
    const framework = directory(keg, `Frameworks/Python.framework/Versions/${minor}/bin`);
    if (realpathSync(target) !== join(framework, version)) return;
    target = join(framework, version);
  } else if (process.platform === "linux" && bin === "/usr/bin") {
    directory("/", "usr/bin");
  } else {
    // Once uv has a Python, it starts tools through a link per minor version in the same folder:
    // cpython-3.13-… → cpython-3.13.11-….
    const own = directory(uv, "python");
    const build = basename(dirname(bin));
    const real = realpathSync(join(own, build));
    if (bin !== join(own, build, "bin") || dirname(real) !== own) return;
    if (![build, basename(real)].every((name) => /^cpython-[\w.-]+$/.test(name))) return;
    target = join(directory(own, `${basename(real)}/bin`), version);
  }
  regular(target, true);
  const python = join(directory(tool, "bin"), "python");
  if (lstatSync(python).isSymbolicLink()) {
    const link = readlinkSync(python);
    if ((link !== join(bin, version) && link !== join(bin, "python3")) || realpathSync(python) !== target)
      return;
  } else {
    regular(python, true);
  }
  return python;
}

function command(home: string) {
  try {
    const mlx = process.platform === "darwin" && process.arch === "arm64";
    if (!mlx && process.platform !== "linux") return;
    const root = trusted(home);
    if (!root.isDirectory() || root.uid !== process.getuid!() || realpathSync(home) !== home) return;
    const uv = directory(home, ".local/share/uv");
    const tool = directory(uv, mlx ? "tools/mlx-qwen3-asr" : "tools/qwen-asr");
    const lib = directory(tool, "lib");
    const versions = readdirSync(lib).filter((name) => /^python3\.\d+$/.test(name));
    if (versions.length !== 1) return;
    const packages = directory(lib, `${versions[0]}/site-packages`);
    regular(join(directory(packages, mlx ? "mlx_qwen3_asr" : "qwen_asr"), "__init__.py"));
    const python = interpreter(uv, tool, versions[0]);
    const model = python && snapshot(home);
    if (python && model)
      return [python, "-I", "-S", "-B", "-X", "utf8", "-c", mlx ? mlxASR : linuxASR, model, packages];
  } catch {
    // Missing, unreadable or unsafe local installation. Never attempt setup or fallback.
  }
}

class SpeechError extends Error {}

function launch(cmd: string[], cwd: string) {
  return Bun.spawn(cmd, {
    cwd,
    env: {
      HOME: cwd,
      TMPDIR: cwd,
      PATH: "/usr/bin:/bin",
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
      HF_HUB_DISABLE_TELEMETRY: "1",
      PYTHONNOUSERSITE: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONUTF8: "1",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
}

type Worker = Bun.Subprocess<"pipe", "pipe", "ignore">;

async function send(child: Worker, pcm: Uint8Array) {
  await child.stdin.write(pcm);
  await child.stdin.end();
}

async function transcript(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let output = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return (output + decoder.decode()).trim();
    bytes += value.byteLength;
    if (bytes > maxOutput) throw new SpeechError("voiceLong");
    output += decoder.decode(value, { stream: true });
  }
}

async function recognize(child: Worker, pcm: Uint8Array, signal: AbortSignal) {
  const reader = child.stdout.getReader();
  let timedOut = false;
  const stop = () => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    void reader.cancel().catch(() => {});
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, 90_000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    // Observe both ends immediately: early worker exit or cancellation can break a pending write.
    const [status, text] = await Promise.all([child.exited, transcript(reader), send(child, pcm)]);
    if (signal.aborted || timedOut) throw new SpeechError("voiceFailed");
    if (status === truncated) throw new SpeechError("voiceLong");
    if (status !== 0) throw new SpeechError("voiceFailed");
    if (!text) throw new SpeechError("voiceSilent");
    if (text.length > maxText) throw new SpeechError("voiceLong");
    return text;
  } catch (error) {
    if (timedOut || (signal.aborted && signal.reason?.name === "TimeoutError"))
      throw new SpeechError("voiceTimeout");
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    if (child.exitCode === null && !child.signalCode) stop();
    await child.exited;
  }
}

export function localSpeech(): SpeechEngine | undefined {
  const home = process.env.HOME;
  if (!home || !isAbsolute(home) || !command(home)) return;
  let pid: number | undefined;
  return {
    get pid() {
      return pid;
    },
    async transcribe(pcm, signal) {
      if (pid !== undefined) throw new Error("voiceBusy");
      if (signal.aborted)
        throw new Error(signal.reason?.name === "TimeoutError" ? "voiceTimeout" : "voiceFailed");
      if (pcm.length > voiceLimit) throw new Error("voiceLong");
      if (pcm.length % 2) throw new Error("voiceFailed");
      if (!voiceAudible(pcm)) throw new Error("voiceSilent");
      const cmd = command(home); // Revalidate the installation before each launch.
      if (!cmd) throw new Error("voiceUnavailable");
      try {
        const dir = stagingFolder("voice");
        try {
          cmd.push(String(pcm.length));
          const child = launch(cmd, dir);
          pid = child.pid;
          return await recognize(child, pcm, signal);
        } finally {
          pid = undefined;
          rmSync(dir, { recursive: true, force: true });
        }
      } catch (error) {
        if (error instanceof SpeechError) throw error;
        throw new Error("voiceFailed");
      }
    },
  };
}
