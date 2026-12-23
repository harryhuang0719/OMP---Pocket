// Replacing Pocket must not answer, restart, or forget an in-flight native ask.
// All state and both hosts belong to this isolated fixture. No user terminal,
// production relay, account, or real model endpoint is used by this test.
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { makeBridge, hosts } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { privatePanes } from "../src/mac-windows.ts";
import { ASK_STEPS, launchFixture, pause, until } from "../scripts/fixture.ts";
import { restoreIdleView } from "../scripts/upgrade-view.ts";
import { stopTmux } from "./tmux.ts";

let bridge = makeBridge();
const port = Number(new URL(bridge.relay).port);
const f = await launchFixture(bridge.relay, "control", true, "yolo", true);
const data = join(f.home, ".local/share/omp-pocket"),
  mux = join(data, "mac.tmux.sock");
const make = () =>
  new Desk(bridge, {
    data,
    work: join(f.home, "Workspaces/OMP-Pocket"),
    mac: f,
    fixture: f,
    discoverMac: true,
    picker: { agent: f.agent, home: f.home },
    model: "pocketlocal/echo-test",
    nativeNew: () => true,
  });
let desk = make();
try {
  await until(() => bridge.pending() > 0, "test host ready");
  const newRoom = await desk.command("", crypto.randomUUID(), "/new 界面测试", () => true, false, true);
  let room = bridge.sessions.get(newRoom.select!)!;
  assert(room.info?.windowId && room.info.macKey);
  const token = room.info.windowId,
    short = room.info.macKey;
  const host = hosts(f).find((h) => h.sessionId.startsWith(short))!;
  assert(host && host.pid > 1);
  const sameHost = () => {
    const h = hosts(f).find((h) => h.sessionId === host.sessionId);
    assert(h && h.pid === host.pid && h.instanceId === host.instanceId && h.access === host.access);
    assert.equal(privatePanes(mux, f).get(host.sessionId)?.pid, host.pid);
  };
  const pending = async (previous?: string) => {
    await until(
      () => {
        const q = room.snapshot().question;
        return !!q && !q.sent && q.id !== previous;
      },
      "pending native prompt",
      14000,
    );
    return room.readQuestion(room.snapshot().question!.id);
  };
  room.send(crypto.randomUUID(), "followUp", ASK_STEPS);
  let question = await pending();
  // OMP can deliver ui-request before tool_execution_start. The restart
  // fixture saves both, so require the first question and its real progress
  // together. Later reattachments must still restore progress immediately.
  await until(
    () => {
      const view = room.snapshot();
      return (
        view.question?.id === question.id &&
        !view.question.sent &&
        !!view.progress?.start &&
        view.progress.steps > 0
      );
    },
    "first native question and its tool start",
    14000,
  );
  for (const [n, title] of ["选择输出类型", "输入报告标题", "选择页面方向"].entries()) {
    assert(question.title.includes(title));
    assert.equal(f.requests.length, 1);
    assert.equal(desk.canStop, false); // User-facing stop must still refuse to terminate a task.
    sameHost();
    if (n === 0) room.append("tool", "read  完成  2 ms");
    const previousProgress = room.snapshot().progress;
    assert(previousProgress?.start && previousProgress.steps > 0);
    const previous = question.id,
      previousRows = room.snapshot().rows;
    const transcript = previousRows.filter((x) => ["phone", "mac", "assistant"].includes(x.role));
    const plan = [
      {
        short,
        liveHost: { pid: host.pid, id: host.sessionId, access: host.access },
        keepQuestion: true,
        progress: previousProgress,
        prefix: [],
        contentHashes: transcript.map((x) => new Bun.CryptoHasher("sha256").update(x.text).digest("hex")),
        meta: transcript.map(({ at, role, receipt }) => ({ at, role, receipt })),
        insertions: previousRows.flatMap(({ at, role, text }, position) =>
          role === "tool" ? [{ at, role, text, position }] : [],
        ),
      },
    ];
    assert(!JSON.stringify(plan).includes(title));
    const path = join(data, "upgrade-view.once");
    writeFileSync(path, JSON.stringify(plan), { mode: 0o600, flag: "wx" });
    await desk.shutdown();
    bridge.close();
    await pause(n === 1 ? 1300 : 400);
    bridge = makeBridge(() => {}, port);
    desk = make();
    await restoreIdleView(data, desk);
    assert(!existsSync(path));
    const connected = bridge.sessions.get(desk.selected);
    assert(connected?.info?.windowId === token, "reattach the original window");
    room = connected;
    const next = await pending(previous);
    const { id: oldId, ...oldForm } = question,
      { id: nextId, ...nextForm } = next;
    assert.notEqual(oldId, nextId);
    assert.deepEqual(oldForm, nextForm);
    assert.deepEqual(
      room.snapshot().progress,
      previousProgress,
      "keep native start time and confirmed tool count",
    );
    assert.throws(() => room.reply(oldId, 0), /resolved/);
    assert.equal(f.requests.length, 1);
    assert.equal(
      room.snapshot().rows.filter((x) => x.text === ASK_STEPS).length,
      previousRows.filter((x) => x.text === ASK_STEPS).length,
    );
    assert.deepEqual(
      room.snapshot().rows.map(({ role, text, at, receipt }) => ({ role, text, at, receipt })),
      previousRows.map(({ role, text, at, receipt }) => ({ role, text, at, receipt })),
    );
    assert(room.needsInput && room.live && !room.snapshot().question?.sent);
    sameHost();
    console.log(
      "PASS",
      n + 1,
      "native PID, pending question, history and permissions retained; old answer ID rejected",
    );
    const answer =
      next.kind === "editor"
        ? "大屏测试"
        : next.choices.findIndex((x) => x.label === (n === 0 ? "表格" : "横屏"));
    assert.notEqual(answer, -1);
    room.reply(next.id, answer);
    if (n < 2) question = await pending(next.id);
  }
  await until(
    () => !room.busy && room.snapshot().rows.some((row) => row.text.includes("三步回答已确认")),
    "answer confirmed by host",
  );
  assert.equal(f.requests.length, 2);
  await pause(600);
  await desk.park(short, token, () => true);
  assert.equal(privatePanes(mux, f).size, 0);
  console.log("PASS 3 relay replacements, original host completed, no replay or extra model turn");
} finally {
  await desk.shutdown();
  bridge.close();
  stopTmux(mux);
  await f.close();
}
