import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { localSpeech } from "../src/speech-engine.ts";
import { voiceAudible, voiceLimit, voiceRate } from "../src/voice-types.ts";

const minimum = voiceRate / 2;
const frameBytes = (voiceRate / 50) * 2;
const signal = new AbortController().signal;

function audio(size = minimum, amplitude = 64, frames = 3) {
  // Exercise a nonzero, unaligned byteOffset, not just standalone ArrayBuffers.
  const pcm = Buffer.alloc(size + 1).subarray(1);
  for (let i = 0; i < frameBytes * frames; i += 2) pcm.writeInt16LE(i % 4 ? amplitude : -amplitude, i);
  return pcm;
}

test("voice detection ignores DC offset, short clicks, quiet noise and out-of-bounds audio", () => {
  expect(voiceAudible(Buffer.alloc(minimum))).toBe(false);
  expect(voiceAudible(Buffer.alloc(minimum, 127))).toBe(false);
  expect(voiceAudible(audio(minimum, 32767, 2))).toBe(false);
  expect(voiceAudible(audio(minimum, 63))).toBe(false);
  expect(voiceAudible(audio(minimum - 2))).toBe(false);
  expect(voiceAudible(audio(minimum + 1))).toBe(false);
  expect(voiceAudible(audio(voiceLimit + 2))).toBe(false);
  expect(voiceAudible(audio())).toBe(true);
  const late = Buffer.alloc(voiceLimit);
  late.set(audio().subarray(0, 3 * frameBytes), voiceLimit - 3 * frameBytes);
  expect(voiceAudible(late)).toBe(true);
});

// Only the synchronous discovery call sees this synthetic installation. The engine captures
// its own root, so tests never invoke an installed recognizer or read an actual user cache.
function discover(home: string) {
  const previous = process.env.HOME;
  process.env.HOME = home;
  try {
    return localSpeech();
  } finally {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  }
}

interface Fixture {
  home: string;
  exe: string;
  python: string;
  cfg: string;
  module: string;
  snapshot: string;
  weights: string;
  workspace: string;
  install(body: string, consume?: boolean): void;
  cleaned(): string;
}

function fixture(home: string): Fixture {
  const linux = process.platform === "linux";
  const tool = join(home, ".local/share/uv/tools", linux ? "qwen-asr" : "mlx-qwen3-asr");
  const python = join(tool, "bin/python");
  const bin = join(home, ".local/share/uv/python/cpython-3.12.11-test/bin");
  const exe = join(bin, "python3.12");
  const cfg = join(tool, "pyvenv.cfg");
  const packages = join(tool, "lib/python3.12/site-packages");
  const module = join(packages, linux ? "qwen_asr" : "mlx_qwen3_asr");
  const repo = join(home, ".cache/huggingface/hub/models--Qwen--Qwen3-ASR-0.6B");
  const snapshot = join(repo, "snapshots", "a".repeat(40));
  const weights = join(repo, "blobs", "b".repeat(64));
  const workspace = join(home, "workspace");
  const mkdir = (dir: string) => mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdir(join(tool, "bin"));
  mkdir(bin);
  mkdir(module);
  symlinkSync(exe, python);
  writeFileSync(cfg, `home = ${bin}\ninclude-system-site-packages = false\n`, { mode: 0o600 });
  writeFileSync(join(module, "__init__.py"), "# fixture", { mode: 0o600 });
  mkdir(snapshot);
  mkdir(join(repo, "blobs"));
  const configs = [
    "chat_template",
    "config",
    "generation_config",
    "preprocessor_config",
    "tokenizer_config",
    "vocab",
  ];
  for (const name of configs) writeFileSync(join(snapshot, name + ".json"), "{}", { mode: 0o600 });
  writeFileSync(join(snapshot, "merges.txt"), "empty", { mode: 0o600 });
  writeFileSync(weights, "", { mode: 0o600 });
  truncateSync(weights, 1_876_091_704); // Sparse, not an actual model.
  symlinkSync("../../blobs/" + "b".repeat(64), join(snapshot, "model.safetensors"));
  const install = (body: string, consume = true) => {
    const script = `#!/bin/sh
set -eu
pwd -P > '${workspace}'
test "$HF_HUB_OFFLINE:$TRANSFORMERS_OFFLINE:$HF_HUB_DISABLE_TELEMETRY" = 1:1:1
test "$HOME" = "$TMPDIR"
test . -ef "$HOME"
test "$(ls -ld . | cut -c 1-10)" = drwx------
test "$PATH" = /usr/bin:/bin
test -z "\${PYTHONPATH+x}\${HF_HOME+x}\${POCKET_TEST_PRIVATE+x}"
test -z "$(ls -A)"
test "$#" = 10
test "$1:$2:$3:$4:$5:$6" = '-I:-S:-B:-X:utf8:-c'
test "$8" = '${snapshot}'
test "$9" = '${packages}'
${consume ? "cat > /dev/null" : ""}
${body}
`;
    writeFileSync(exe, script, { mode: 0o700 });
  };
  install("exit 1");
  return {
    exe,
    python,
    cfg,
    module,
    home,
    weights,
    snapshot,
    workspace,
    install,
    cleaned() {
      const dir = readFileSync(workspace, "utf8").trim();
      rmSync(workspace);
      expect(existsSync(dir)).toBe(false);
      return dir;
    },
  };
}

const supported = process.platform === "linux" || (process.platform === "darwin" && process.arch === "arm64");
function engineTest(name: string, body: (f: Fixture) => Promise<void>) {
  test.skipIf(!supported)(name, async () => {
    const home = realpathSync(mkdtempSync("/tmp/pocket-asr-test-"));
    try {
      expect(discover(home)).toBeUndefined();
      await body(fixture(home));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}

engineTest("missing, writable, evicted and redirected local components are unavailable", async (f) => {
  const engine = discover(f.home)!;
  for (const path of [f.home, f.module, join(f.module, "__init__.py"), f.cfg, f.exe, f.snapshot, f.weights]) {
    chmodSync(path, 0o722);
    await expect(engine.transcribe(audio(), signal)).rejects.toThrow(/^voiceUnavailable$/);
    chmodSync(path, 0o700);
  }
  const config = join(f.snapshot, "config.json");
  rmSync(config);
  expect(discover(f.home)).toBeUndefined();
  symlinkSync(f.exe, config);
  expect(discover(f.home)).toBeUndefined();
  rmSync(config);
  writeFileSync(config, "{}", { mode: 0o600 });
  truncateSync(f.weights, 1_876_091_703);
  expect(discover(f.home)).toBeUndefined();
  await expect(engine.transcribe(audio(), signal)).rejects.toThrow(/^voiceUnavailable$/);
  expect(existsSync(f.workspace)).toBe(false);
});

engineTest("rejects redirected venv, base interpreter and alternate model weights on each job", async (f) => {
  const engine = discover(f.home)!;
  const cfg = readFileSync(f.cfg);
  writeFileSync(f.cfg, `home = ${f.home}\n`);
  await expect(engine.transcribe(audio(), signal)).rejects.toThrow(/^voiceUnavailable$/);
  writeFileSync(f.cfg, cfg);
  rmSync(f.python);
  const redirect = join(f.home, "other-python");
  symlinkSync(f.exe, redirect);
  symlinkSync(redirect, f.python);
  await expect(engine.transcribe(audio(), signal)).rejects.toThrow(/^voiceUnavailable$/);
  rmSync(f.python);
  symlinkSync(f.exe, f.python);
  symlinkSync(f.weights, join(f.snapshot, "another.safetensors"));
  await expect(engine.transcribe(audio(), signal)).rejects.toThrow(/^voiceUnavailable$/);
  expect(existsSync(f.workspace)).toBe(false);
});

engineTest("follows uv's own link per minor version, and only to a version beside it", async (f) => {
  const real = dirname(dirname(f.exe)),
    link = join(dirname(real), "cpython-3.12-test"),
    away = join(f.home, "cpython-3.12.11-test");
  symlinkSync(real, link);
  writeFileSync(f.cfg, `home = ${join(link, "bin")}\n`);
  rmSync(f.python);
  symlinkSync(join(link, "bin/python3.12"), f.python);
  expect(discover(f.home)).toBeDefined();
  chmodSync(real, 0o722);
  expect(discover(f.home)).toBeUndefined();
  chmodSync(real, 0o700);
  renameSync(real, away);
  rmSync(link);
  symlinkSync(away, link);
  expect(discover(f.home)).toBeUndefined();
});

// What uv takes on a plain Ubuntu, where it has no Python of its own.
if (process.platform === "linux")
  engineTest("a tool can stand on the system's Python, named directly", async (f) => {
    const system = "/usr/bin/python3",
      lib = dirname(dirname(dirname(f.module))),
      detour = join(f.home, "python3");
    writeFileSync(f.cfg, "home = /usr/bin\n");
    renameSync(join(lib, "python3.12"), join(lib, "own"));
    renameSync(join(lib, "own"), join(lib, basename(realpathSync(system))));
    symlinkSync(system, detour);
    for (const link of [system, detour]) {
      rmSync(f.python);
      symlinkSync(link, f.python);
      expect(!!discover(f.home)).toBe(link === system);
    }
  });

engineTest("rejects malformed, too short, silent, oversized and cancelled clips before launch", async (f) => {
  const engine = discover(f.home)!;
  await expect(engine.transcribe(audio(minimum + 1), signal)).rejects.toThrow(/^voiceFailed$/);
  await expect(engine.transcribe(audio(minimum - 2), signal)).rejects.toThrow(/^voiceSilent$/);
  await expect(engine.transcribe(Buffer.alloc(voiceLimit), signal)).rejects.toThrow(/^voiceSilent$/);
  await expect(engine.transcribe(audio(voiceLimit + 2), signal)).rejects.toThrow(/^voiceLong$/);
  await expect(engine.transcribe(audio(), AbortSignal.abort("private"))).rejects.toThrow(/^voiceFailed$/);
  expect(existsSync(f.workspace)).toBe(false);
});

engineTest("pipes raw PCM through EOF without recording files or inherited caller settings", async (f) => {
  f.install(
    `first=$(dd bs=4 count=1 2>/dev/null | od -An -tx1 | tr -d ' \\n')
test "$first" = c0ff4000
rest=$(wc -c)
test "$((rest + 4))" = "\${10}"
test -z "$(ls -A)"
printf 'diagnostic' >&2
printf '  语音 test  \\n'`,
    false,
  );
  const engine = discover(f.home)!;
  const dirs = new Set<string>();
  for (const size of [minimum, voiceLimit]) {
    const previous = process.env.POCKET_TEST_PRIVATE;
    process.env.POCKET_TEST_PRIVATE = "private";
    let result: Promise<string>;
    try {
      result = engine.transcribe(audio(size), signal);
    } finally {
      if (previous === undefined) delete process.env.POCKET_TEST_PRIVATE;
      else process.env.POCKET_TEST_PRIVATE = previous;
    }
    expect(await result).toBe("语音 test");
    expect(engine.pid).toBeUndefined();
    dirs.add(f.cleaned());
  }
  expect(dirs.size).toBe(2);
});

engineTest("bounds bytes and UTF-16 length without returning partial or failed output", async (f) => {
  const engine = discover(f.home)!;
  const limit = "语".repeat(2000);
  f.install(`printf '${limit}\\n'`);
  expect(await engine.transcribe(audio(), signal)).toBe(limit);
  f.cleaned();
  for (const [body, code] of [
    [`printf '${"𠀀".repeat(1001)}'`, "voiceLong"],
    ["printf '%08000d' 0", "voiceLong"],
    ["printf 'private'; exit 1", "voiceFailed"],
    ["printf 'partial'; exit 65", "voiceLong"],
    ["printf '\\377'", "voiceFailed"],
    ["printf '  \\n'", "voiceSilent"],
  ]) {
    f.install(body);
    await expect(engine.transcribe(audio(), signal)).rejects.toThrow(new RegExp(`^${code}$`));
    f.cleaned();
  }
});

engineTest("a worker exiting with a full pipe cannot leak stderr or block the next job", async (f) => {
  const engine = discover(f.home)!;
  f.install("printf 'private' >&2; exit 1", false);
  await expect(engine.transcribe(audio(voiceLimit), signal)).rejects.toThrow(/^voiceFailed$/);
  expect(engine.pid).toBeUndefined();
  f.cleaned();
  f.install("printf 'ready'");
  expect(await engine.transcribe(audio(voiceLimit), signal)).toBe("ready");
  f.cleaned();
});

engineTest("abort and timeout reap the only worker even while a full input pipe is blocked", async (f) => {
  f.install("exec /bin/sleep 10", false);
  const engine = discover(f.home)!;
  for (const timeout of [false, true]) {
    const controller = new AbortController();
    const result = engine.transcribe(audio(voiceLimit), controller.signal);
    const pid = engine.pid!;
    expect(pid).toBeGreaterThan(0);
    await expect(engine.transcribe(audio(), signal)).rejects.toThrow(/^voiceBusy$/);
    expect(engine.pid).toBe(pid);
    controller.abort(new DOMException("private", timeout ? "TimeoutError" : "AbortError"));
    // Start the competing request before any async matcher can reap the worker.
    const [outcome, competing] = await Promise.allSettled([result, engine.transcribe(audio(), signal)]);
    expect(outcome.status === "rejected" && outcome.reason.message).toBe(
      timeout ? "voiceTimeout" : "voiceFailed",
    );
    expect(competing.status === "rejected" && competing.reason.message).toBe("voiceBusy");
    expect(engine.pid).toBeUndefined();
    expect(() => process.kill(pid, 0)).toThrow();
  }
});
