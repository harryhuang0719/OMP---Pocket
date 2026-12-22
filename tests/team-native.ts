// OMP 19.8.6. Two real collab hosts, separate throwaway homes and loopback
// model endpoints. The first host delegates to two real OMP children.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import { launchFixture, until, pause } from "../scripts/fixture.ts";
import { makeBridge, selectHost } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { ActivityLog } from "../src/activity.ts";
import { Tasks } from "../src/tasks.ts";
import { teamView, dispatchTeam } from "../src/team.ts";
import type { Assignment } from "../src/assignment.ts";

const root = mkdtempSync(join(scratchRoot(), "opk-team-"));
const fixtures: Awaited<ReturnType<typeof launchFixture>>[] = [];
const owner = crypto.randomUUID();
const tasks = new Tasks(root, (stamp) => stamp === owner);
function sample() {
  log.sample([...bridge.sessions.values()].map((s) => s.taskState));
}
const bridge = makeBridge(sample);
const desk = new Desk(bridge, { data: join(root, "data"), work: join(root, "work"), operatorRoot: root });
const log = new ActivityLog((e) => {
  tasks.event(e, undefined, bridge.sessions.get(e.room));
});
try {
  for (const [i, label] of ["Primary", "Independent"].entries()) {
    const device = await launchFixture(bridge.relay, "control", true, "yolo", false, i === 0);
    fixtures.push(device);
    await until(() => bridge.pending() === 1 && device.saw("Echo Test"), "test host ready", 30000);
    await pause(440);
    const s = bridge.grant(device, selectHost(device, device.child.pid), "control", label);
    await until(() => s.live && s.info?.kind === "share", "connected");
  }
  await pause(120);
  const board = teamView(desk, tasks, owner);
  assert.equal(board.targets.length, 2);
  const plan: Assignment = {
    id: crypto.randomUUID(),
    title: "Check dates",
    parts: board.targets.map(({ id, mark }, i) => ({
      room: id,
      mark,
      role: i ? "review" : "research",
      text: i ? "Check the date fields" : "POCKET_ROLE_TRIAL",
    })),
  };
  const send = () =>
    dispatchTeam(
      desk,
      tasks,
      owner,
      plan,
      () => true,
      () => owner,
    );
  assert.equal(send().submitted, 2);
  assert.equal(send().reused, true);
  const parent = bridge.sessions.get(plan.parts[0].room)!;
  await until(() => parent.agentReport()?.children.length === 2, "two children", 18000);
  await until(
    () => {
      sample();
      return (
        tasks.groups(owner, bridge.sessions.values())[0]?.members.every((m) => m.state === "finished") &&
        !parent.taskState.working
      );
    },
    "both sessions finished",
    30000,
  );
  const agents = parent.agentReport()!;
  assert.deepEqual(agents.children.map((c) => c.role).sort(), ["reviewer", "scout"]);
  assert(agents.children.every((c) => c.phase === "completed"));
  assert.doesNotMatch(JSON.stringify(agents), /A03|A07|POCKET_ROLE_TRIAL|loopback|localhost/);
  const replies = tasks.groups(owner, bridge.sessions.values())[0].members;
  assert.equal(replies.length, 2);
  for (const m of replies) {
    const room = bridge.sessions.get(m.room!)!;
    const rows = room.snapshot().rows;
    assert.equal(rows.filter((x) => x.role === "phone").length, 1);
    assert.equal(log.list().filter((e) => e.kind === "finished" && e.room === room.id).length, 1);
    assert.equal(log.list().filter((e) => e.kind === "started" && e.room === room.id).length, 1);
    assert(m.replyId);
    assert.equal(rows.at(-1)?.id, m.replyId);
    assert(room.releasable);
  }
  assert.equal(parent.snapshot().rows.at(-1)?.text, "Both rows checked.");
  assert(fixtures[0].requests.length >= 4);
  assert.equal(fixtures[1].requests.length, 1);
  console.log(
    "PASS two real OMP sessions, two native agents, one completion per turn and final reply receipts",
  );
} finally {
  desk.organizer.close();
  bridge.close();
  await Promise.all(fixtures.map((f) => f.close()));
  rmSync(root, { recursive: true, force: true });
}
