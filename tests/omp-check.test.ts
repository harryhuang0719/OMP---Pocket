import { expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostFrame } from "@oh-my-pi/pi-wire";
import { verdict } from "../scripts/omp-check.ts";
import { cliText } from "../src/cli-language.ts";
import { Session } from "../src/session.ts";

// What the real OMP sent, written by `bun run omp:check --record tests/omp-frames.txt`.
// Messages typed by hand agreed with Pocket's own mistakes, so the tests passed and the phone was wrong.
const [version, ...lines] = readFileSync(join(import.meta.dir, "omp-frames.txt"), "utf8")
  .trim()
  .split("\n");
const frames: Record<string, HostFrame[]> = {};
for (const line of lines) {
  const [, name, frame] = /^(\w+) (.*)$/.exec(line)!;
  (frames[name] ??= []).push(JSON.parse(frame));
}
// May Pocket close this window? Asked after the history and at every end of a turn.
function replay(...names: string[]) {
  const all = names.flatMap((name) => frames[name]);
  const begin = all.findIndex((frame) => frame.t === "welcome");
  const { header } = all[begin] as Extract<HostFrame, { t: "welcome" }>;
  const quiet = () => {};
  const picked = names.includes("shared") ? undefined : { macKey: "check", project: "check" };
  const room = new Session("核对", "control", header.id, quiet, quiet, quiet, false, picked);
  const free: boolean[] = [];
  // At the time of the recording. Later, its commands would count as overdue.
  const times = JSON.stringify(all).match(/20\d\d-\d\d-\d\dT[\d:.]+Z/g)!;
  setSystemTime(new Date(times.sort().at(-1)!));
  for (const frame of all.slice(begin)) {
    room.receive(structuredClone(frame));
    if (frame.t === "snapshot-chunk" || (frame.t === "event" && frame.event.type === "agent_end"))
      free.push(room.closable);
  }
  room.close();
  setSystemTime();
  return free;
}
for (const [what, names, free] of [
  ["a command moved to the background", ["connect", "promoted"], [true, false, true]],
  ["an eval cell moved to the background", ["connect", "cell"], [true, false, true]],
  ["a command started with &", ["connect", "shell"], [true, false, true]],
  ["a background command fetched with the wait tool", ["connect", "wait"], [true, true]],
  ["a message sent during a command", ["connect", "long", "steer"], [true, false]],
  ["the phone reconnects during that command", ["rejoin"], [false, true]],
  ["the phone reconnects to a shared window during that command", ["shared"], [false]],
] as const)
  test("recorded from " + version + ": " + what, () => {
    expect(replay(...names)).toEqual([...free]);
  });

test("a failed check names what not to rely on, each part once", () => {
  const result = (id: string, ok: boolean) => ({
    id,
    area: ["运行状态", "running status"] as const,
    ok,
    ms: 1,
    note: "",
  });
  expect(verdict({ omp: "19.9.1", checks: [result("wait", true)] })).toBe("OMP 19.9.1  1/1");
  const checks = [result("wait", false), result("cell", false), result("shell", true)];
  expect(verdict({ omp: "19.9.1", checks }).split("\n")).toEqual([
    "OMP 19.9.1  1/3",
    cliText(
      "这个版本的 OMP 和手机端对不上：运行状态。以电脑上显示的为准。",
      "This OMP version does not match Pocket: running status. Trust the computer for these.",
    ),
  ]);
});

test("without a standalone OMP the check says what to type", () => {
  const root = join(import.meta.dir, "..");
  for (const args of [[], [join(root, "no-such-omp")], [join(root, "omp-pocket")]]) {
    const run = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/omp-check.ts", ...args], {
      cwd: root,
      env: { PATH: "/usr/bin:/bin", OMP_POCKET_LANG: "zh" },
    });
    expect(run.stderr.toString()).toBe(
      "请在命令后面写上独立版 OMP 的路径，例如 bun run omp:check ~/.local/bin/omp。\n",
    );
    expect(run.exitCode).toBe(1);
  }
});

test("only a person starts the check", async () => {
  // It takes 800 MB for half a minute, so the service, the health page and the doctor leave it alone.
  const root = join(import.meta.dir, ".."),
    users: string[] = [];
  for (const file of new Bun.Glob("{src,scripts,web}/**/*.{ts,py}").scanSync(root))
    if (/omp-check\.(ts|json)["']/.test(await Bun.file(join(root, file)).text())) users.push(file);
  expect(users).toEqual([]);
});
