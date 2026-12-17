// Linux only: these tests read the real procfs of the running kernel. Run them with `bun run linux:real`.
// They are not part of `check`; on any other system the file prints one SKIP line and skips them.
import { describe, expect, test } from "bun:test";
import { until } from "../scripts/fixture.ts";
import { procArgv, procRssKiB } from "../src/mac-windows.ts";
import { HOST } from "../src/platform.ts";

if (HOST !== "linux") console.log("SKIP real /proc reads: this host is not Linux");

describe("task 6: procfs on the real kernel", () => {
  test.skipIf(HOST !== "linux")(
    "a live child's argv and VmRSS are read exactly",
    async () => {
      const argv = [process.execPath, "-e", "setInterval(() => {}, 1000)", "季度 复盘", "--resume"];
      const child = Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"] });
      try {
        await until(() => procArgv(child.pid)?.[3] === "季度 复盘", "child argv in /proc", 5000);
        expect(procArgv(child.pid)).toEqual(argv);
        expect(procRssKiB(child.pid)).toBeGreaterThan(0);
      } finally {
        child.kill();
        await child.exited;
      }
      expect(procArgv(child.pid)).toBeUndefined();
    },
    15000,
  );
});
