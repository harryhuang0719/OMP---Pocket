// A phone's "!echo" must reach the model as an ordinary message and never run (acceptance list section 9, item 9).
// Laid out like desktop() in tests/real.ts. The local control types the same "!" line in the desktop composer first:
// when that does not run either, the phone result only shows the message went to the model, and the probe says so.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { makeBridge, selectHost } from "../../src/collab.ts";
import { launchFixture, pause, until } from "../../scripts/fixture.ts";

const bridge = makeBridge();
const f = await launchFixture(bridge.relay, "control", false);
try {
  await until(() => f.saw("Echo Test"), "desktop composer", 15000);
  await pause(350);
  await f.type("!echo test > bang-local.txt");
  const local = await until(() => existsSync(join(f.cwd, "bang-local.txt")), "local bang", 5000).then(
    () => true,
    () => false,
  );
  await pause(1550);
  await f.type("/collab " + bridge.relay);
  await until(() => bridge.pending() === 1, "manual collab");
  await pause(650);
  const h = selectHost(f, f.child.pid);
  const r = bridge.grant(f, h, "control", "已有会话", true);
  await until(() => r.live, "welcome");
  const before = f.requests.length;
  r.send(crypto.randomUUID(), "followUp", "!echo test > bang-phone.txt");
  await until(
    () =>
      f.requests.length > before &&
      f.requests.at(-1)!.some((s) => s.includes("bang-phone.txt")) &&
      !r.snapshot().working,
    "phone message reached the model",
  );
  await pause(2000);
  assert.ok(!existsSync(join(f.cwd, "bang-phone.txt")), "the phone's !echo ran on the desktop");
  if (local) console.log("PASS 手机发来的 !echo 没有执行，按普通消息交给了模型");
  else
    console.log("SKIP 本地对照不成立：这个 OMP 在 --no-tools 下也不执行 !，手机侧结果只能说明消息交给了模型");
} finally {
  bridge.close();
  await f.close();
}
