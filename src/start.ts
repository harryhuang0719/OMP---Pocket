import { createInterface } from "node:readline";
import { createService } from "./service.ts";
import { hosts, localClient, type Host } from "./collab.ts";
import { Fault } from "./session.ts";

const client = localClient();
const app = await createService();
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
let selected: Host[] = [];
const help = () => {
  console.log("OMP Pocket · 仅本机 127.0.0.1，不提供外网访问。");
  console.log("在你要接入的 OMP 对话中单独执行以下整行");
  console.log("/collab " + app.bridge.relay);
  console.log("已经在其他 relay 分享的会话不会自动迁移。请在原终端管理分享。");
  console.log(
    "在此输入 list，然后输入 chat 序号 会话别名（跟随原会话权限），或 view 序号 会话别名（只读）。",
  );
  console.log("只在别名中放可以给手机看的文字。YOLO 会话从手机发送也能自动调用工具。");
  console.log(
    "pair 生成一次性本机入口并替换旧设备，status 查看已授权项，drop 别名 撤销单条，revoke 撤销设备，quit 退出。",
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
        console.log(i + 1 + ". PID " + h.pid + " · 代次 " + h.generation + " · " + h.access),
      );
      console.log(
        "本机有 " +
          app.bridge.pending() +
          " 条等待接入的连接。列表包含其他 Collab 房间，只可接入上方本机地址。",
      );
    } else if (parts) {
      const h = selected[Number(parts[2]) - 1];
      if (!h) throw new Fault(409, "pid");
      const room = app.bridge.grant(client, h, parts[1] === "chat" ? "control" : "view", parts[3]);
      console.log("正在与 OMP 核对房间…");
      for (let i = 0; i < 300 && !room.live && !room.ended; i++) await Bun.sleep(100);
      if (!room.live) {
        room.close();
        throw new Fault(409, "handshake");
      }
      console.log(room.alias + " 已接入，权限 " + room.access + "。现在可输入 pair。");
    } else if (line.startsWith("drop ")) {
      const room = [...app.bridge.sessions.values()].find((s) => s.alias === line.slice(5));
      if (room) {
        room.close();
        console.log("授权已撤销，已交付的工作不会中止。");
      } else console.log("没有这个别名。");
    } else if (line === "status") {
      console.log(app.paired() ? "设备已配对" : "未配对");
      for (const room of app.bridge.snapshot())
        console.log(room.alias, room.access, room.working ? "运行中" : "空闲");
    } else if (line === "pair") {
      if (!app.bridge.snapshot().length) console.log("请先接入一个会话。");
      else console.log("本机一次性链接，两分钟内有效，请勿外传\n" + (await app.issue()));
    } else if (line === "revoke") {
      app.revoke();
      console.log("设备已撤销。");
    } else help();
  } catch (e) {
    console.log(
      "操作未完成，错误代码 " +
        (e instanceof Fault ? e.code : "local") +
        "。请在原会话核对 /collab 状态，并重新 list。",
    );
  }
}
