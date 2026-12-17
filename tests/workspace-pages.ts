// OMP pages its RPC message snapshot oldest first. Exercise two complete
// pages and a partial page, using only a synthetic private history.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readdirSync, appendFileSync, readFileSync } from "node:fs";
import { makeBridge } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { launchFixture, pause } from "../scripts/fixture.ts";
import { hostOS } from "../src/platform.ts";
import { WORKSPACE_NOTICE } from "../src/workspace.ts";
// Outside macOS a resumed isolated workspace ends with Pocket's notice row.
const notice = hostOS() === "darwin" ? 0 : 1;

const b = makeBridge(),
  f = await launchFixture(b.relay, "control", false);
const data = join(f.home, ".local/share/omp-pocket");
const desk = new Desk(b, {
  work: join(f.home, "Workspaces/OMP-Pocket"),
  data,
  picker: { home: f.home, agent: f.agent },
  fixture: f,
  model: "pocketlocal/echo-test",
  effort: "off",
});
const command = (id: string, line: string) => desk.command(id, crypto.randomUUID(), line);
try {
  const one = await command("", "/new 长会话恢复");
  const short = desk.archive()[0].short;
  await command(one.select!, "/close");
  const store = join(data, short);
  const file = join(store, readdirSync(store).find((x) => x.endsWith(".jsonl"))!);
  let parent = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1)!).id;
  if (JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1)!).type === "session") parent = null;
  const items = [];
  for (let i = 1; i <= 529; i++) {
    const at = Date.now() - 530000 + i * 1000;
    const id = crypto.randomUUID().slice(0, 8);
    const entry = {
      id,
      type: "message",
      parentId: parent ?? null,
      timestamp: new Date(at).toISOString(),
      message: { role: "user", content: [{ type: "text", text: "历史 " + i }], timestamp: at },
    };
    items.push(JSON.stringify(entry));
    parent = id;
  }
  appendFileSync(file, items.join("\n") + "\n");
  await pause(320);
  const resumed = await command("", "/resume " + short);
  const room = b.sessions.get(resumed.select!)!;
  const tail = room.snapshot();
  assert.equal(tail.rows.length, 60);
  assert.equal(tail.rows.at(-1 - notice)!.text, "历史 529");
  if (notice) assert.deepEqual([tail.rows.at(-1)!.role, tail.rows.at(-1)!.text], ["tool", WORKSPACE_NOTICE]);
  const all = [...tail.rows];
  let more = tail.earlier;
  while (more) {
    const add = room.earlier(all[0].id);
    assert(add.rows.length > 0 && add.rows.length <= 40);
    more = add.more;
    all.unshift(...add.rows);
  }
  assert.equal(all.length, 529 + notice);
  for (const [i, r] of all.slice(0, 529).entries()) assert.equal(r.text, "历史 " + (i + 1));
  assert(!readFileSync(file, "utf8").includes(WORKSPACE_NOTICE));
  assert.equal(f.requests.length, 0);
  console.log("PASS real OMP RPC 529 messages, newest tail and all earlier pages in order; no inference");
} finally {
  await desk.shutdown();
  b.close();
  await f.close();
}
