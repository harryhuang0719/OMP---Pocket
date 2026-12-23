// Same OMP binary, in a throwaway user profile. No normal sessions are enumerated.
import assert from "node:assert/strict";
import { makeBridge } from "../src/collab.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostLabel } from "../src/platform.ts";
import type { Session } from "../src/session.ts";
import { attachShared } from "../src/desktop.ts";
import { launchFixture, pause, until } from "../scripts/fixture.ts";
for (const access of ["control", "view"] as const) {
  const bridge = makeBridge(),
    f = await launchFixture(bridge.relay, access, false);
  const client = { binary: f.binary, cwd: f.cwd, env: f.env };
  // Fail an initial registry lookup and withhold the first welcome. All
  // permissions, registry responses and subsequent messages are real OMP.
  let lost: Session | undefined,
    grants = 0,
    exclude = access === "control";
  const original = bridge.grantShared;
  bridge.grantShared = async (...args) => {
    const s = await original(...args);
    grants++;
    if (access === "control" && !lost) {
      lost = s;
      s.receive = () => {};
    }
    return s;
  };
  const observe = attachShared(bridge, client, (pid) => exclude && pid === f.child.pid);
  try {
    await until(() => f.saw("Echo Test"), "TUI idle");
    await pause(350);
    await f.type("记住代号 PHONE251");
    await until(() => f.requests.length > 0, "initial local user turn");
    await pause(1400);
    assert.equal(bridge.sessions.size, 0, "unshared not discoverable");
    await f.type("/collab " + (access === "view" ? "view " : "") + bridge.relay);
    if (access === "control") {
      await until(() => observe.status().stage === "owner", "excluded process stays unclaimed");
      assert.equal(bridge.sessions.size, 0);
      const unavailable = join(f.home, "slow-registry");
      writeFileSync(unavailable, "#!/bin/sh\nsleep 0.35\nexit 1\n", { mode: 0o700 });
      client.binary = unavailable;
      exclude = false;
      observe.refresh();
      await until(() => observe.status().stage === "registry", "reports a delayed unavailable registry");
      assert.equal(bridge.sessions.size, 0);
      client.binary = f.binary;
      for (let i = 0; i < 5; i++) observe.refresh();
      await until(() => observe.status().stage === "welcoming" && !!lost, "pending guest after lost welcome");
      assert.equal(bridge.snapshot().length, 0);
      assert.equal(grants, 1);
      await until(() => observe.status().stage === "timeout", "pending handshake released", 16500);
      assert(!!lost && lost.ended);
    }
    await until(() => bridge.snapshot().length === 1, "explicit share located by local peer", 22000);
    assert.deepEqual(observe.status(), { connected: 1, pending: 0, stage: "ready" });
    const attempts = access === "control" ? 2 : 1;
    assert.equal(grants, attempts);
    for (let i = 0; i < 5; i++) observe.refresh();
    await observe.scan();
    assert.equal(grants, attempts);
    assert.equal(f.requests.length, 1);
    assert.equal(bridge.sessions.size, 1);
    const room = [...bridge.sessions.values()][0];
    assert(room.alias.startsWith(hostLabel() + " · "));
    assert.equal(room.access, access);
    if (access === "control")
      console.log(
        "PASS local owner filter, failed registry, dropped welcome and bounded reattach without a new turn",
      );
    assert.equal(room.snapshot().rows.length, 0);
    assert.equal(room.snapshot().info?.kind, "share");
    assert.ok(room.snapshot().info?.model);
    console.log("PASS", access, "explicit host connected; hidden history absent; no extra session opened");
    if (access === "control") {
      room.send(crypto.randomUUID(), "followUp", "代号是什么");
      await until(
        () => room.snapshot().rows.some((x) => x.role === "assistant" && x.text.includes("PHONE251")),
        "earlier context",
      );
      assert.ok(f.requests[1].join(" ").includes("记住代号 PHONE251"));
      console.log("PASS mobile question recalls context without transferring the old transcript");
    } else assert.throws(() => room.send(crypto.randomUUID(), "followUp", "拒绝"), /view/);
    await f.type("/collab stop");
    await until(() => room.ended, "room retired");
    await observe.scan();
    assert.equal(bridge.sessions.size, 0);
    assert.deepEqual(observe.status(), { connected: 0, pending: 0, stage: "idle" });
    console.log("PASS stopped room cannot receive another prompt");
  } finally {
    observe.stop();
    bridge.close();
    await f.close();
  }
}
