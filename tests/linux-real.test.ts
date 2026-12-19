// Linux only: these tests read the real procfs of the running kernel. Run them with `bun run linux:real`.
// They are not part of `check`; on any other system the file prints one SKIP line and skips them.
import { describe, expect, test } from "bun:test";
import { until } from "../scripts/fixture.ts";
import { procArgv, procRssKiB, procStamp, exitedChild } from "../src/mac-windows.ts";
import { HOST } from "../src/platform.ts";

if (HOST !== "linux") console.log("SKIP real /proc reads: this host is not Linux");

describe("task 6: procfs on the real kernel", () => {
  test.skipIf(HOST !== "linux")(
    "a zombie keeps its PID until its own parent collects it",
    async () => {
      // Hold our own child between waitid(WNOWAIT) and waitpid. Closing
      // stdin on failure releases both the pipe and the parent.
      const code = `
import os,sys
r,w = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(w)
    os.read(r, 1)
    os._exit(0)
os.close(r)
try:
    print(pid, flush=True)
    sys.stdin.readline()
    os.write(w, b"1")
    os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT)
    print("exited", flush=True)
    sys.stdin.readline()
finally:
    os.close(w)
    os.waitpid(pid, 0)
`;
      const parent = Bun.spawn(["python3", "-I", "-B", "-c", code], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      });
      const output = parent.stdout.getReader();
      const next = async () => new TextDecoder().decode((await output.read()).value).trim();
      try {
        const pid = Number(await next());
        const before = procStamp(pid);
        expect(before).toBeDefined();
        expect(exitedChild(before, before)).toBe(false);
        parent.stdin.write("exit\n");
        await parent.stdin.flush();
        expect(await next()).toBe("exited");
        expect(process.kill(pid, 0)).toBe(true);
        expect(exitedChild(before, procStamp(pid))).toBe(true);
      } finally {
        await parent.stdin.end();
        expect(await parent.exited).toBe(0);
      }
    },
    10000,
  );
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
