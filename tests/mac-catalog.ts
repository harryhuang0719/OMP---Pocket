import { join } from "node:path";
import { readFileSync, readdirSync, existsSync, writeFileSync, symlinkSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { makeBridge } from "../src/collab.ts";
import { savedSessions } from "../src/mac-catalog.ts";
import { Desk } from "../src/desk.ts";
import { until, pause, launchFixture } from "../scripts/fixture.ts";
for (const mode of ["control", "view"] as const) {
  const b = makeBridge(),
    f = await launchFixture(b.relay, mode, true, mode === "control" ? "yolo" : "always-ask", true);
  const data = join(f.home, ".local/share/omp-pocket");
  const desk = new Desk(b, {
    data,
    work: join(f.home, "Workspaces/OMP-Pocket"),
    picker: { agent: f.agent, home: f.home },
    mac: f,
    fixture: f,
    discoverMac: true,
    model: "pocketlocal/echo-test",
  });
  const run = (line: string, room = "") => desk.command(room, crypto.randomUUID(), line);
  const refresh = async () => {
    await run("/mac");
    return (await desk.macList())!;
  };
  try {
    await until(() => f.saw("Echo Test") && b.pending() > 0, "live TUI at loopback");
    await f.type("/rename MockDesk");
    await pause(500);
    await f.type("记住代号 PAPER906");
    await until(() => f.requests.length >= 1, "first answer");
    await pause(1350);
    const before = f.requests.length;
    const list = await refresh();

    assert.equal(list.length, 1);
    assert.equal(list[0].state, mode === "control" ? "live" : "view");
    assert(!JSON.stringify(list).includes("PAPER906"));
    assert(!JSON.stringify(list).includes(f.home));
    assert.equal(b.snapshot().length, 0);
    await assert.rejects(() => run("/mac ../../outside"), /macNotFound/);
    const opened = await run("/mac " + list[0].key);
    const room = opened.select!,
      s = b.sessions.get(room)!;
    assert.equal(f.requests.length, before, "listing and opening never submit prompts");
    assert.equal(s.access, mode);
    assert.equal(s.info?.windowId, undefined);
    await assert.rejects(
      desk.park(list[0].key, "a".repeat(32), () => true),
      /notManaged/,
    );
    assert(s.live);
    assert.equal(s.snapshot().info?.macKey, list[0].key);
    assert(
      s.snapshot().rows.some((r) => r.role === "mac" && r.text.includes("PAPER906")),
      "projection of selected prior text",
    );
    if (mode === "view") {
      assert.throws(() => desk.post(room, crypto.randomUUID(), "followUp", "denied"), /view/);
      await assert.rejects(run("/skills", room), /view/);
      assert.equal(f.requests.length, before);
      console.log("PASS view-only active host never escalated, hidden before selection");
      continue;
    }
    desk.post(room, crypto.randomUUID(), "followUp", "代号是什么");
    await until(
      () => s.snapshot().rows.some((r) => r.role === "assistant" && r.text.includes("PAPER906")) && !s.busy,
      "reply on original host",
    );

    assert.equal(f.requests.filter((q) => q.at(-1)?.includes("代号是什么")).length, 1);
    console.log(
      "PASS active host selected on demand, original context, no path or unselected message in list",
    );
    const originalFiles = savedSessions(f.agent);
    const file = [...originalFiles.values()].find((v) => v.id.startsWith(list[0].key))!;
    assert(file);
    await f.type("/new");
    await until(() => s.ended, "prior room went away");
    // A native switch withdraws the old Collab endpoint before its on-disk
    // lease is released. Do not mistake that interval for a second writer.
    await until(
      async () => {
        await pause(230);
        const items = await refresh();

        return (
          items.some((x) => x.key === list[0].key && x.state === "saved") &&
          items.some((x) => x.key !== list[0].key && x.state === "live")
        );
      },
      "new host registered and native original no longer leased",
      12500,
    );
    const next = await refresh();
    assert(next.some((x) => x.state === "saved" && x.key === list[0].key));
    assert(next.some((x) => x.state === "live" && x.key !== list[0].key));
    const requestCount = f.requests.length;
    const preview = await desk.preview(list[0].key, () => true);
    assert.equal(preview.entry.state, "saved");
    assert(preview.preview.some((m) => m.text.includes("PAPER906")));
    assert(!JSON.stringify(preview).includes(f.home));
    assert(!existsSync(join(data, "mac.tmux.sock")));
    assert.equal(f.requests.length, requestCount);
    console.log("PASS explicit read-only preview, no native window and no model request");
    const again = await run("/mac " + list[0].key);
    const reopened = b.sessions.get(again.select!)!;
    assert.equal(reopened.access, "control");
    assert(reopened.info?.windowId, "Pocket host has an opaque verified handle");
    assert(reopened.snapshot().rows.some((r) => r.text.includes("PAPER906")));
    desk.post(reopened.id, crypto.randomUUID(), "followUp", "复核历史接续");
    await until(
      () => readFileSync(file.file, "utf8").includes("复核历史接续") && !reopened.busy,
      "native journal appended",
      17000,
    );
    const same = await run("/mac " + list[0].key);
    assert.equal(same.select, again.select);
    console.log(
      "PASS saved Mac session resumes on its original native ID in private tmux and accepts a new turn",
    );
    await run("/close", reopened.id);
    await pause(400);
    const relisted = await refresh();
    assert(relisted.some((r) => r.key === list[0].key && r.state === "live"));
    const connected = (await run("/mac " + list[0].key)).select!;
    assert(connected !== again.select);
    assert(
      b.sessions
        .get(connected)
        ?.snapshot()
        .rows.some((v) => v.text.includes("复核历史接续")),
    );
    console.log(
      "PASS closing the Pocket guest and selecting again keeps the original terminal and latest messages",
    );
    const w = b.sessions.get(connected)!;
    assert(w?.info?.windowId);
    await pause(750);
    const secret = w.info.windowId;
    desk.presence("", [connected]);
    await assert.rejects(
      desk.park(list[0].key, secret, () => true),
      /kept/,
    );
    desk.presence("", []);
    await assert.rejects(
      desk.park(list[0].key, "0".repeat(32), () => true),
      /notManaged/,
    );
    const closed = await desk.park(list[0].key, secret, () => true);
    assert.equal(closed.status, "parked");
    assert(w.ended);
    const closedList = await refresh();
    assert(closedList.some((row) => row.state === "saved" && row.key === list[0].key));
    assert(closedList.some((row) => row.state === "live" && row.key !== list[0].key));
    assert(readFileSync(file.file, "utf8").includes("复核历史接续"));
    console.log("PASS release idle background host only, native Mac intact, session still available");
    const oldFileCount = savedSessions(f.agent).size;
    const trap = join(f.agent, "sessions", "trap");
    mkdirSync(trap);
    symlinkSync(file.file, join(trap, "link_" + file.id + ".jsonl"));
    assert.equal(savedSessions(f.agent).size, oldFileCount);
    writeFileSync(join(trap, "copy_" + file.id + ".jsonl"), readFileSync(file.file));
    assert(!savedSessions(f.agent).has(file.id));
    console.log("PASS symlinks skipped and ambiguous duplicate IDs denied");
  } finally {
    await desk.shutdown();
    b.close();
    if (existsSync(join(data, "mac.tmux.sock")))
      Bun.spawnSync(["/opt/homebrew/bin/tmux", "-S", join(data, "mac.tmux.sock"), "kill-server"], {
        stderr: "ignore",
        stdout: "ignore",
      });
    await f.close();
  }
}
