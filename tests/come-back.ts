// A real OMP is closed in the middle of a task and opened again, as after a restart of the Mac. The
// session has to be back in Pocket without a tap, and the owner has to be told what was cut short.
// Everything happens in a throwaway HOME with a scripted model.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openSessions } from "../scripts/open-sessions.ts";
import { launchFixture, pause, until } from "../scripts/fixture.ts";
import { hosts, makeBridge } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { createService } from "../src/service.ts";
import { scratchRoot } from "./scratch.mjs";

const root = mkdtempSync(join(scratchRoot(), "opk-back-")),
  gate = makeBridge(),
  port = Number(new URL(gate.relay).port),
  f = await launchFixture(gate.relay, "control"),
  slow = "仅用于断线验证";
gate.close();
let boot = 0,
  round = 0;
async function pocket() {
  const trial = {
    socket: join(root, "s" + ++round),
    host: "desk.example.net",
    allow: async () => true,
    ensureRoom: async () => {},
    terminal: {
      port,
      devices: new Devices(root),
      open: (b: ReturnType<typeof makeBridge>) =>
        new Desk(b, {
          data: join(root, "data"),
          work: join(root, "work"),
          mac: f,
          picker: { agent: f.agent, home: f.home },
          discoverMac: true,
        }),
    },
  };
  const app = await createService({ trial }),
    desk = app.desk!,
    open = openSessions(root, desk, {
      boot: () => boot,
      interrupted: app.interrupted,
    });
  desk.awaited = open.awaited;
  const rooms = () => [...app.bridge.sessions.values()].filter((s) => s.live && !s.ended);
  return {
    app,
    desk,
    open,
    rooms,
    // Asked for by the page, so the list of saved sessions is fresh.
    async cut() {
      await desk.macList();
      return desk.library(true).completed.filter((t) => t.cut);
    },
    async end() {
      app.close();
      await desk.shutdown();
    },
  };
}
const command = (p: Awaited<ReturnType<typeof pocket>>, room: string, line: string) =>
  p.desk.command(room, crypto.randomUUID(), line, () => true, false);
async function works(p: Awaited<ReturnType<typeof pocket>>) {
  const [room] = p.rooms(),
    asked = f.requests.length;
  room!.send(crypto.randomUUID(), "followUp", slow);
  await until(() => f.requests.length > asked && room!.snapshot().stream, "OMP is at work");
  await pause(1200);
}
function pass(what: string, since?: number) {
  console.log("PASS", what + (since ? ", " + Math.round(performance.now() - since) + " ms" : ""));
}
let p = await pocket();
try {
  await until(() => p.app.bridge.pending() > 0, "OMP connects", 25000);
  const { sessionId } = hosts(f)[0]!,
    key = sessionId.slice(0, 13);
  await command(p, "", "/mac " + key);
  assert.equal(p.rooms().length, 1);

  await works(p);
  await f.quit("SIGHUP");
  await until(async () => (await p.cut()).length === 1, "the interruption is recorded", 6000);
  assert.deepEqual(
    p.desk.awaited().map((a) => a.ref),
    ["m:" + key],
  );
  pass("a closed window is told as an interruption");
  let since = performance.now();
  f.reopen(sessionId);
  await until(() => p.rooms().length === 1, "the session is back", 20000);
  assert.equal(p.rooms()[0]!.info?.macKey, key);
  assert(
    p
      .rooms()[0]!
      .snapshot()
      .rows.some((r) => r.text.includes(slow)),
  );
  assert.deepEqual(p.desk.awaited(), []);
  pass("the session is back after OMP was opened again", since);

  // The whole Mac: OMP and Pocket end together, and only later the owner opens OMP.
  await works(p);
  await pause(100); // Pocket has written down at once that a task runs.
  p.open.abandon();
  await p.end();
  await f.quit("SIGKILL");
  boot = Date.now() + 1000;
  p = await pocket();
  await until(async () => (await p.cut()).length === 2, "the interruption is told after the start", 6000);
  await pause(3000);
  since = performance.now();
  f.reopen(sessionId);
  await until(() => p.rooms().length === 1, "the session is back", 20000);
  pass("the same after both have ended", since);

  // Only the sharing stops. The task goes on.
  await works(p);
  const typed = f.type("/collab stop");
  await until(() => !p.rooms().length, "the sharing stops", 8000);
  await typed;
  await pause(10_000);
  assert.deepEqual(p.desk.awaited(), []);

  // Let go on the phone.
  await f.quit("SIGTERM");
  f.reopen(sessionId);
  await until(() => p.app.bridge.pending() > 0, "OMP connects", 20000);
  await pause(1500);
  assert.equal(p.rooms().length, 0);
  await command(p, "", "/mac"); // The list first, as on the phone.
  await command(p, "", "/mac " + key);
  assert.equal((await p.cut()).length, 2);
  pass("sharing that stops is no interruption, and is not taken up again");
  await command(p, p.rooms()[0]!.id, "/close");
  await pause(100);
  await f.quit("SIGTERM");
  f.reopen(sessionId);
  await until(() => p.app.bridge.pending() > 0, "OMP connects", 20000);
  await pause(5000);
  assert.equal(p.rooms().length, 0);
  assert.equal((await p.cut()).length, 2);
  pass("a session that was let go on the phone stays away");
} finally {
  p.open.abandon();
  await p.end().catch(() => {});
  await f.close();
  rmSync(root, { recursive: true, force: true });
}
process.exit(0);
