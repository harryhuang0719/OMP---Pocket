import { cliText } from "./cli-language.ts";
import { createInterface } from "node:readline";
import { createService } from "./service.ts";
import { hosts, localClient, type Host } from "./collab.ts";
import { Fault } from "./session.ts";

const client = localClient();
const app = await createService();
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
let selected: Host[] = [];
const help = () => {
  console.log(
    cliText("OMP Pocket · 仅本机 127.0.0.1，不提供外网访问。", "OMP Pocket · Local only (127.0.0.1)."),
  );
  console.log(
    cliText(
      "在你要接入的 OMP 对话中单独执行以下整行",
      "Run this line on its own in the OMP session to share",
    ),
  );
  console.log("/collab " + app.bridge.relay);
  console.log(
    cliText(
      "已经在其他 relay 分享的会话不会自动迁移。请在原终端管理分享。",
      "A session on another relay stays there. Manage sharing from the original terminal.",
    ),
  );
  console.log(
    cliText(
      "在此输入 list，然后输入 chat 序号 会话别名（跟随原会话权限），或 view 序号 会话别名（只读）。",
      "Enter list, then chat NUMBER ALIAS to retain session permissions or view NUMBER ALIAS for read-only access.",
    ),
  );
  console.log(
    cliText(
      "只在别名中放可以给手机看的文字。YOLO 会话从手机发送也能自动调用工具。",
      "Aliases are visible on the phone. YOLO sessions can run tools automatically.",
    ),
  );
  console.log(
    cliText(
      "pair 生成一次性本机入口并替换旧设备，status 查看已授权项，drop 别名 撤销单条，revoke 撤销设备，quit 退出。",
      "pair replaces the device with a one-time local link. Use status, drop ALIAS, revoke or quit to manage it.",
    ),
  );
};
let ended = false;
function end() {
  if (ended) return;
  ended = true;
  rl.close();
  app.close();
}
process.on("SIGINT", end);
process.on("SIGTERM", end);
rl.on("close", end);
help();
for await (const command of rl) {
  const line = command.trim();
  try {
    const parts = /^(view|chat) ([1-9][0-9]*) (.+)$/.exec(line);
    if (line === "quit") {
      end();
      break;
    }
    if (line === "list") {
      selected = hosts(client);
      selected.forEach((h, i) =>
        console.log(
          i + 1 + ". PID " + h.pid + cliText(" · 代次 ", " · Generation ") + h.generation + " · " + h.access,
        ),
      );
      console.log(
        cliText("本机有 ", "Pending connections: ") +
          app.bridge.pending() +
          cliText(
            " 条等待接入的连接。列表包含其他 Collab 房间，只可接入上方本机地址。",
            ". Other Collab rooms may appear. Attach only to the local address above.",
          ),
      );
    } else if (parts) {
      const h = selected[Number(parts[2]) - 1];
      if (!h) throw new Fault(409, "pid");
      const room = app.bridge.grant(client, h, parts[1] === "chat" ? "control" : "view", parts[3]);
      console.log(cliText("正在与 OMP 核对房间…", "Checking the room with OMP…"));
      for (let i = 0; i < 300 && !room.live && !room.ended; i++) await Bun.sleep(100);
      if (!room.live) {
        room.close();
        throw new Fault(409, "handshake");
      }
      console.log(
        room.alias +
          cliText(" 已接入，权限 ", " attached with access ") +
          room.access +
          cliText("。现在可输入 pair。", ". Enter pair to continue."),
      );
    } else if (line.startsWith("drop ")) {
      const room = [...app.bridge.sessions.values()].find((s) => s.alias === line.slice(5));
      if (room) {
        room.close();
        console.log(
          cliText("授权已撤销，已交付的工作不会中止。", "Access revoked. Work already sent continues."),
        );
      } else console.log(cliText("没有这个别名。", "No such alias."));
    } else if (line === "status") {
      console.log(app.paired() ? cliText("设备已配对", "Device paired") : cliText("未配对", "Not paired"));
      for (const room of app.bridge.snapshot())
        console.log(
          room.alias,
          room.access,
          room.working ? cliText("运行中", "Working") : cliText("空闲", "Idle"),
        );
    } else if (line === "pair") {
      if (!app.bridge.snapshot().length)
        console.log(cliText("请先接入一个会话。", "Attach a session first."));
      else
        console.log(
          cliText(
            "本机一次性链接，两分钟内有效，请勿外传\n",
            "Private, single-use local link, valid for two minutes\n",
          ) + (await app.issue()),
        );
    } else if (line === "revoke") {
      app.revoke();
      console.log(cliText("设备已撤销。", "Device revoked."));
    } else help();
  } catch (e) {
    console.log(
      cliText("操作未完成，错误代码 ", "Action failed with code ") +
        (e instanceof Fault ? e.code : "local") +
        cliText(
          "。请在原会话核对 /collab 状态，并重新 list。",
          ". Check /collab in the original terminal, then run list again.",
        ),
    );
  }
}
