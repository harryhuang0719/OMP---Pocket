// Real ImageMagick checks for the Linux photo path. Run inside the Linux test
// machines with the expected installation state, for example:
//   bun tests/image-linux.ts --converter=absent
//   bun tests/image-linux.ts --converter=present --heic=no
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HOST } from "../src/platform.ts";
import { findImageConverter, imageForModel, IMAGE_LIMITS } from "../src/attachments.ts";
import { scratchRoot } from "./scratch.mjs";

const flag = (name: string) =>
  process.argv.find((a) => a.startsWith("--" + name + "="))?.slice(name.length + 3);
const fault = (p: Promise<unknown>) =>
  p.then(
    () => "converted",
    (e) => e.status + " " + e.code,
  );
const jpegSize = (b: Buffer) => {
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return undefined;
};
// "16KP" → 16000, "256MiB" → 268435456, "unlimited" → Infinity. IM7 prints plain
// pixel counts as "16000P", so a final P is read as the pixel unit, not as peta.
const amount = (v: string) => {
  if (v === "unlimited") return Infinity;
  const m = /^([\d.]+)(?:([KMGTPE])(i?))??[BP]?$/.exec(v);
  assert(m, "unreadable resource value " + v);
  const power = m[2] ? "KMGTPE".indexOf(m[2]) + 1 : 0;
  return Number(m[1]) * (m[3] ? 1024 : 1000) ** power;
};
const resources = (tool: string, extra: readonly string[]) => {
  // IM7's magick takes the last argument as the output file once other options come first, so name one.
  const r = Bun.spawnSync([tool, ...extra, "-list", "resource", "null:"], {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
    stderr: "ignore",
  });
  assert.equal(r.exitCode, 0, "-list resource failed");
  const out: Record<string, number> = {};
  for (const line of r.stdout.toString().split("\n")) {
    const m = /^\s*(Width|Height|Area|Memory|Map|Disk|Thread|Time):\s*(\S+)/.exec(line);
    if (m) out[m[1]] = amount(m[2]);
  }
  return out;
};

if (HOST !== "linux") {
  console.log("SKIP tests/image-linux.ts：只在 Linux 上运行");
  process.exit(0);
}
const converter = flag("converter"),
  heic = flag("heic");
assert(converter === "present" || converter === "absent", "--converter=present|absent is required");
const png = readFileSync(join(import.meta.dir, "../web/omp/favicon-192x192.png"));
if (converter === "absent") {
  assert.equal(findImageConverter(), undefined, "a converter is still installed");
  assert.equal(await fault(imageForModel({ name: "a.png", bytes: png })), "503 imageTool");
  console.log("PASS no converter: a photo is refused with imageTool");
} else {
  assert(heic === "yes" || heic === "no", "--heic=yes|no is required with --converter=present");
  const tool = findImageConverter();
  assert(tool, "no converter found");
  const before = resources(tool, []),
    after = resources(
      tool,
      IMAGE_LIMITS.flatMap(([name, value]) => ["-limit", name, value]),
    );
  console.log("converter", tool, JSON.stringify({ before, after }));
  const wanted: Record<string, number> = {
    Width: 16000,
    Height: 16000,
    Area: 128e6,
    Memory: 256 * 2 ** 20,
    Map: 512 * 2 ** 20,
    Disk: 2 ** 30,
    Time: 10,
  };
  for (const name of ["Width", "Height", "Area", "Memory", "Map", "Disk", "Thread", "Time"]) {
    assert(name in before && name in after, name + " missing from -list resource");
    assert(after[name] <= before[name], name + " was loosened");
    if (name in wanted) assert.equal(after[name], Math.min(wanted[name], before[name]), name);
  }
  assert.equal(after.Thread, Math.min(2, before.Thread), "Thread");
  const photo = await imageForModel({ name: "a.png", bytes: png });
  assert.deepEqual(jpegSize(Buffer.from(photo.data, "base64")), { width: 192, height: 192 }, "no upscale");
  // Full-size phone photos (24 MP and 48 MP, 4:3) must convert within IMAGE_LIMITS (Review Focus 3).
  for (const [w, h] of [
    [5712, 4284],
    [8064, 6048],
  ] as const) {
    const dir = mkdtempSync(join(scratchRoot(), "opk-big-"));
    try {
      const file = join(dir, "big.jpg");
      // Annotated because tsc cannot infer the type through the assertion below inside this loop (TS7022).
      const made: Bun.SyncSubprocess<"pipe", "pipe"> = Bun.spawnSync(
        [tool, "-size", `${w}x${h}`, "gradient:white-black", "-quality", "90", file],
        {
          env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
          stderr: "pipe",
        },
      );
      assert.equal(made.exitCode, 0, `could not make a ${w}×${h} test photo: ${made.stderr}`);
      const big = await imageForModel({ name: "big.jpg", bytes: readFileSync(file) });
      assert.deepEqual(jpegSize(Buffer.from(big.data, "base64")), { width: 1600, height: 1200 }, `${w}×${h}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const probe = readFileSync(join(import.meta.dir, "../scripts/probe.heic"));
  if (heic === "yes") {
    const out = await imageForModel({ name: "probe.heic", bytes: probe });
    assert.deepEqual(jpegSize(Buffer.from(out.data, "base64")), { width: 16, height: 16 });
  } else assert.equal(await fault(imageForModel({ name: "probe.heic", bytes: probe })), "400 image");
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  assert.equal(await fault(imageForModel({ name: "a.png", bytes: svg })), "400 image");
  console.log(
    `PASS ${tool}: limits only tightened; PNG kept at 192×192; 24 MP and 48 MP JPEG scaled to 1600×1200; HEIC ${heic === "yes" ? "decoded to 16×16" : "refused with image"}; SVG refused`,
  );
}
