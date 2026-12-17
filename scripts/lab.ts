import { createService } from "../src/service.ts";
import { selectHost } from "../src/collab.ts";
import { launchFixture, pause, until, PROBE } from "./fixture.ts";
import { createInterface } from "node:readline";

export async function launchLab() {
  const app = await createService({ lab: true });
  const fixture = await launchFixture(app.bridge.relay);
  const stop = async () => {
    app.close();
    await fixture.close();
  };
  try {
    await until(() => app.bridge.pending() === 1, "OMP 本地连接");
    await pause(700);
    const h = selectHost(fixture, fixture.child.pid);
    const room = app.bridge.grant(fixture, h, "control", "数据导入复核", true);
    await until(() => room.live, "OMP 会话同步");
    await fixture.type("请汇报当前进度，保留原文件。");
    await until(() => room.snapshot().rows.some((r) => r.role === "assistant"), "本机模型响应");
    return { app, fixture, room, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

if (import.meta.main) {
  const { app, fixture, room, stop } = await launchLab();
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  let closing = false;
  async function end() {
    if (closing) return;
    closing = true;
    rl.close();
    await stop();
  }
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  rl.on("close", end);
  const pair = async () => console.log("本机一次性地址，有效两分钟，不要转发\n" + (await app.issue()));
  console.log("OMP Pocket · 本机验证。独立 OMP，YOLO，仅开放测试目录写入，模型为固定响应器。");
  console.log("在本机浏览器打开下方地址，可输入「" + PROBE + "」。");
  console.log("终端输入 mac 测试桌面回复，check 核验文件，pair 换设备，revoke 撤销配对，quit 退出。");
  await pair();
  for await (const line of rl) {
    switch (line.trim()) {
      case "mac":
        await fixture.type("第二轮，继续在电脑上确认。");
        break;
      case "check": {
        const receipt = fixture.proof();
        console.log(receipt ? "已验证测试文件内容 " + receipt : "暂未验证写入");
        break;
      }
      case "pair":
        await pair();
        break;
      case "revoke":
        app.revoke();
        console.log("配对已撤销");
        break;
      case "quit":
        await end();
        break;
      case "status":
        console.log("已配对", app.paired(), "进程连接", room.live, "消息数", room.snapshot().rows.length);
        break;
    }
  }
}
