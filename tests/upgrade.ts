import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { makeBridge } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { restoreIdleView } from "../scripts/upgrade-view.ts";
import { launchFixture, until, pause } from "../scripts/fixture.ts";
const tmp = mkdtempSync("/private/tmp/opk-restore-");
const helper = makeBridge(),
  f = await launchFixture(helper.relay, "control", false);
function setup() {
  const b = makeBridge();
  const d = new Desk(b, {
    work: join(tmp, "work"),
    data: join(tmp, "data"),
    fixture: f,
    model: "pocketlocal/echo-test",
    effort: "off",
  });
  return {
    d,
    b,
    async close() {
      await d.shutdown();
      b.close();
    },
  };
}
let main = setup();
try {
  const result = await main.d.command("", randomUUID(), "/new 工作区恢复验证");
  const key = result.select!;
  const session = main.b.sessions.get(key)!;
  await main.d.command(key, randomUUID(), "/context");
  main.d.post(key, randomUUID(), "followUp", "记住代号 U6");
  await until(
    () => !session.busy && session.snapshot().rows.some((r) => r.role === "assistant"),
    "prior answer",
  );
  await pause(200);
  await main.d.command(key, randomUUID(), "/tools");
  const old = session.snapshot(),
    prior = f.requests.length;
  assert.deepEqual(
    old.rows.map((r) => r.role),
    ["command", "output", "phone", "assistant", "command", "output"],
  );
  const plan = [
    {
      short: old.info!.short,
      prefix: old.rows.slice(0, 2).map(({ role, text, at }) => ({ role, text, at })),
      meta: old.rows.slice(2, 4).map(({ role, at, receipt }) => ({ role, at, receipt })),
      insertions: old.rows.slice(4).map(({ role, text, at }, i) => ({ role, text, at, position: i + 2 })),
      contentHashes: old.rows.slice(2, 4).map((r) => createHash("sha256").update(r.text).digest("hex")),
    },
  ];
  const extra = await main.d.command("", randomUUID(), "/new 待补充内容");
  const idle = main.b.sessions.get(extra.select!)!.snapshot();
  assert.equal(idle.rows.length, 0);
  plan.push({ short: idle.info!.short, prefix: [], meta: [], insertions: [], contentHashes: [] });
  const marker = join(tmp, "upgrade-view.once");
  await main.close();
  writeFileSync(marker, JSON.stringify(plan), { mode: 0o600 });
  main = setup();
  await restoreIdleView(tmp, main.d);
  assert(!existsSync(marker));
  const recovered = main.b.snapshot()[0];
  assert.notEqual(recovered.id, key);
  assert.equal(recovered.info?.short, old.info?.short);
  assert.deepEqual(
    recovered.rows.map((r) => [r.role, r.at, r.text]),
    old.rows.map((r) => [r.role, r.at, r.text]),
  );
  assert.equal(recovered.rows[2].receipt, old.rows[2].receipt);
  const second = main.b.snapshot().find((item) => item.info?.short === idle.info?.short);
  assert(second && second.rows.length === 0 && !second.working);
  assert.equal(main.d.selected, second.id);
  assert.equal(prior, f.requests.length);
  await main.close();
  main = setup();
  await restoreIdleView(tmp, main.d);
  assert.equal(main.b.sessions.size, 0);
  assert.equal(main.d.archive().length, 2);
  console.log(
    "PASS idle workspace restored with same six rows including interleaved commands plus selected empty second room, no inference and no reused channel ID; next ordinary login has no automatic session",
  );
} finally {
  await main.close();
  helper.close();
  await f.close();
  rmSync(tmp, { force: true, recursive: true });
}
