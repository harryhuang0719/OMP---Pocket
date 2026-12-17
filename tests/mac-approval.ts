// Verify that historical continuation does not force a project into YOLO.
import { makeBridge } from "../src/collab.ts";
import { launchFixture, until, pause, MARKER, PROBE } from "../scripts/fixture.ts";
import { Desk } from "../src/desk.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const bridge = makeBridge(),
  f = await launchFixture(bridge.relay, "control", false, "always-ask", true);
const data = join(f.home, ".local/share/omp-pocket");
const d = new Desk(bridge, {
  mac: f,
  fixture: f,
  picker: { agent: f.agent, home: f.home },
  discoverMac: true,
  data,
  work: join(f.home, "Workspaces/OMP-Pocket"),
  model: "pocketlocal/echo-test",
});
try {
  await until(() => f.saw("Echo Test"), "local TUI");
  await pause(550);
  await f.type("记录进度");
  await until(() => f.requests.length === 1, "one harmless turn");
  await pause(1300);
  await f.type("/new");
  await pause(1200);
  const item = (await d.macList())!.find((x) => x.state === "saved");
  assert(item, "history exists");
  const room = (await d.command("", crypto.randomUUID(), "/mac " + item.key)).select!;
  const live = bridge.sessions.get(room)!;
  const before = f.requests.length;
  assert(live.live);
  d.post(room, crypto.randomUUID(), "followUp", PROBE);
  await until(() => live.snapshot().waiting, "approval prompt in original policies");
  assert.equal(live.snapshot().question, undefined, "host authorization stays on Mac");
  assert(live.info?.windowId);
  await assert.rejects(
    d.park(item.key, live.info.windowId, () => true),
    /waiting|busy/,
  );
  assert(live.live && live.snapshot().waiting);
  assert.equal(f.requests.length, before + 1);
  assert(!existsSync(join(f.home, "tmp", MARKER)));
  assert(!existsSync(join(f.cwd, MARKER)));
  console.log(
    "PASS resumed Mac history retains always-ask. Approval waits in the original TUI, no write performed.",
  );
} finally {
  await d.shutdown();
  bridge.close();
  if (existsSync(join(data, "mac.tmux.sock")))
    Bun.spawnSync(["/opt/homebrew/bin/tmux", "-S", join(data, "mac.tmux.sock"), "kill-server"], {
      stderr: "ignore",
      stdout: "ignore",
    });
  await f.close();
}
