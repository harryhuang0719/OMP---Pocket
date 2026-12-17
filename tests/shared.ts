// Same OMP binary, in a throwaway user profile. No normal sessions are enumerated.
import assert from "node:assert/strict";
import { makeBridge } from "../src/collab.ts";
import { attachShared } from "../src/desktop.ts";
import { launchFixture, pause, until } from "../scripts/fixture.ts";
for (const access of ["control", "view"] as const) {
  const bridge = makeBridge(),
    f = await launchFixture(bridge.relay, access, false);
  const observe = attachShared(bridge, f);
  try {
    await until(() => f.saw("Echo Test"), "TUI idle");
    await pause(350);
    await f.type("记住代号 PHONE251");
    await until(() => f.requests.length > 0, "initial local user turn");
    await pause(1400);
    assert.equal(bridge.sessions.size, 0, "unshared not discoverable");
    await f.type("/collab " + (access === "view" ? "view " : "") + bridge.relay);
    await until(() => bridge.snapshot().length === 1, "explicit share located by local peer");
    const room = [...bridge.sessions.values()][0];
    assert.equal(room.access, access);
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
    observe.scan();
    assert.equal(bridge.sessions.size, 0);
    console.log("PASS stopped room cannot receive another prompt");
  } finally {
    observe.stop();
    bridge.close();
    await f.close();
  }
}
