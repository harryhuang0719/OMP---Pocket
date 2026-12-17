// macOS-only checks of the sips path. Not part of `check`: run with `bun test tests/mac-sips.test.ts` on a Mac.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { imageForModel } from "../src/attachments.ts";
import { HOST } from "../src/platform.ts";

const repo = join(import.meta.dir, "..");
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

if (HOST !== "darwin") console.log("SKIP tests/mac-sips.test.ts：sips 只在 macOS 上有，这台不是 macOS");
test.skipIf(HOST !== "darwin")("[macOS only] sips reads scripts/probe.heic as 16×16", () => {
  const r = Bun.spawnSync([
    "/usr/bin/sips",
    "-g",
    "pixelWidth",
    "-g",
    "pixelHeight",
    join(repo, "scripts/probe.heic"),
  ]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout.toString()).toContain("pixelWidth: 16");
  expect(r.stdout.toString()).toContain("pixelHeight: 16");
});
test.skipIf(HOST !== "darwin")(
  "[macOS only] photos still convert with sips and still enlarge to 1600",
  async () => {
    const favicon = readFileSync(join(repo, "web/omp/favicon-192x192.png"));
    const out = await imageForModel({ name: "a.png", bytes: favicon }, "darwin", []);
    expect(jpegSize(Buffer.from(out.data, "base64"))).toEqual({ width: 1600, height: 1600 });
  },
);
