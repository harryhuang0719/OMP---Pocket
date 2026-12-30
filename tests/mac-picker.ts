import { launchFixture, until, pause } from "../scripts/fixture.ts";
import { makeBridge } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { checkLease } from "../src/native-picker.ts";
import { join } from "node:path";
import { readdirSync, readFileSync, realpathSync, lstatSync } from "node:fs";
import assert from "node:assert/strict";
const bridge = makeBridge(),
  f = await launchFixture(bridge.relay, "control", false, "yolo", true);
const work = join(f.home, "Workspaces/OMP-Pocket"),
  data = join(f.home, ".local/share/omp-pocket");
const opts = {
  work,
  data,
  picker: { home: f.home, agent: f.agent },
  fixture: f,
  model: "pocketlocal/echo-test",
  effort: "off",
};
const desk = new Desk(bridge, opts);
const cmd = (room: string, line: string) => desk.command(room, crypto.randomUUID(), line);
try {
  await until(() => f.saw("Echo Test"), "TUI");
  await pause(350);
  const mobile = await cmd("", "/new PocketOrange019");
  const room = mobile.select!,
    short = desk.archive()[0].short;
  const store = join(data, short);
  const files = readdirSync(store).filter((f) => f.endsWith(".jsonl"));
  assert.equal(files.length, 1);
  const file = files[0],
    original = join(store, file);
  const id = JSON.parse(readFileSync(join(data, "sessions.json"), "utf8"))[0].id;
  for (const dir of ["-", "-tmp", "-Workspaces-OMP-Pocket-" + short]) {
    const link = join(f.agent, "sessions", dir, file);
    assert(lstatSync(link).isSymbolicLink());
    assert.equal(realpathSync(link), original);
  }
  assert.equal(f.requests.length, 0);
  console.log("PASS title-only record, home and workspace references point to one journal, no inference");
  await f.type("/resume");
  await until(() => f.saw("PocketOrange019"), "zero-turn title in the usual Mac ~/tmp picker", 5500);
  console.log("PASS zero-turn native /resume");
  await pause(250);
  f.clearOutput();
  f.key("\t");
  // OMP can reuse the unchanged title row when toggling scope. Only the
  // all-projects listing draws the workspace path next to this entry.
  await until(() => f.saw("OMP-Pocket") && f.saw(short), "workspace path in all-projects /resume", 5800);
  console.log("PASS native /resume all projects including this phone session");
  f.key("\x1b");
  await pause(470);
  const session = bridge.sessions.get(room)!;
  session.send(crypto.randomUUID(), "followUp", "记住代号 WKTEST362");
  await assert.rejects(() => cmd(room, "/handoff"), /busy/);
  await until(
    () =>
      session.snapshot().rows.some((x) => x.role === "assistant" && x.text.includes("已记录")) &&
      !session.busy,
    "local phone turn",
  );
  await pause(450);
  await assert.rejects(() => checkLease(id, f), /desktop/);
  await assert.rejects(() => cmd(room, "/handoff unexpected"), /busy|args/);
  const handed = await cmd(room, "/handoff");
  assert.equal(handed.status, "handoff");
  assert.equal(handed.text, "/resume " + short);
  await pause(480);
  await checkLease(id, f);
  f.clearOutput();
  await f.type("/resume " + short);
  await until(() => f.saw("WKTEST362"), "native /resume by short code after release", 6800);
  await pause(350);
  await f.type("代号是什么");
  await until(() => f.requests.length >= 2, "TUI second message");
  assert(f.requests.at(-1)?.some((v) => v.includes("WKTEST362")));
  await until(() => readFileSync(original, "utf8").includes("代号是什么"), "desktop turn in source");
  assert.equal(realpathSync(join(f.agent, "sessions", "-", file)), original);
  await assert.rejects(() => cmd("", "/resume " + short), /desktop/);
  console.log(
    "PASS Mac recalls mobile context and appends to original; phone cannot take over active Mac writer",
  );
  await f.type("/rename PocketOnDesktop");
  await until(
    () => readFileSync(original, "utf8").includes("PocketOnDesktop"),
    "Mac title saved in same journal",
  );
  assert.equal(
    realpathSync(join(f.agent, "sessions", "-tmp", file)),
    original,
    "title update kept the link to the source",
  );
  await f.type("/new");
  await pause(1250);
  const next = (await cmd("", "/resume " + short)).select!;
  assert.equal(bridge.sessions.get(next)?.alias, "PocketOnDesktop");
  assert(
    bridge.sessions
      .get(next)
      ?.snapshot()
      .rows.some((x) => x.text.includes("代号是什么")),
  );
  console.log("PASS phone reopens same ID and sees Mac turn after Mac releases it");
} finally {
  await desk.shutdown();
  bridge.close();
  await f.close();
}
