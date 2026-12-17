import { cliText } from "../src/cli-language.ts";
import { createService } from "../src/service.ts";
import { selectHost } from "../src/collab.ts";
import { launchFixture, pause, until, PROBE } from "./fixture.ts";
import { createInterface } from "node:readline";
import { HOST, type HostOS } from "../src/platform.ts";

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

export function labBanner(os: HostOS = HOST) {
  const banner = cliText(
    "OMP Pocket · 本机验证。独立 OMP，YOLO，仅开放测试目录写入，模型为固定响应器。",
    "OMP Pocket · Local test with scripted replies. YOLO writes are limited to the temporary folder.",
  );
  return os === "darwin" ? banner : banner + cliText("Linux 无系统沙箱。", " No system sandbox on Linux.");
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
  const pair = async () =>
    console.log(
      cliText(
        "本机一次性地址，有效两分钟，不要转发\n",
        "Local one-time link. Expires in two minutes. Keep it private.\n",
      ) + (await app.issue()),
    );
  console.log(labBanner());
  console.log(
    cliText(
      "在本机浏览器打开下方地址，可输入「" + PROBE + "」。",
      "Open the link in a local browser. Use /proof to test a write.",
    ),
  );
  console.log(
    cliText(
      "终端输入 mac 测试桌面回复，check 核验文件，pair 换设备，revoke 撤销配对，quit 退出。",
      "Use mac for a desktop reply, check to verify the write, pair to change devices, revoke to revoke trust, or quit to exit.",
    ),
  );
  await pair();
  for await (const line of rl) {
    switch (line.trim()) {
      case "mac":
        await fixture.type("第二轮，继续在电脑上确认。");
        break;
      case "check": {
        const receipt = fixture.proof();
        console.log(
          receipt
            ? cliText("已验证测试文件内容 ", "Test file verified ") + receipt
            : cliText("暂未验证写入", "Write not verified yet"),
        );
        break;
      }
      case "pair":
        await pair();
        break;
      case "revoke":
        app.revoke();
        console.log(cliText("配对已撤销", "Pairing revoked"));
        break;
      case "quit":
        await end();
        break;
      case "status":
        console.log(
          cliText("已配对", "Paired"),
          app.paired(),
          cliText("进程连接", "Connected"),
          room.live,
          cliText("消息数", "Messages"),
          room.snapshot().rows.length,
        );
        break;
    }
  }
}
