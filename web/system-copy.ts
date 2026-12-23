import { isEnglish, uiLabel, hostName } from "./locale.ts";

// OMP Pocket 1.5 hosts share the same saved rows with every device. Translate
// only known host receipts, scoped to their command. File contents, session
// names, user/model messages, and unknown output always pass through intact.
export function commandResult(line: string, result: string) {
  if (!isEnglish()) return result;
  const name = /^[/／]([\w-]+)/.exec(line)?.[1]?.toLowerCase();
  switch (name) {
    case "usage":
      if (result.startsWith("当前会话 · token\n"))
        return result
          .replace(/^当前会话 · token\n/, "Session · tokens\n")
          .replace(/^输入    /m, "Input      ")
          .replace(/^输出    /m, "Output     ")
          .replace(/^缓存读  /m, "Cache read ")
          .replace(/^工具    /m, "Tool calls ");
      return contextResult(result);
    case "context":
      return contextResult(result);
    case "model":
    case "switch":
    case "models":
      if (result === "主机未报告") return "Not reported by host";
      return result.replace(
        /^当前 (.+?)  ·  (\d+) 个可选模型$/,
        (_, model, n) => "Current " + model + "  ·  Models · " + n,
      );
    case "thinking":
    case "effort":
      return result === "主机未报告" ? "Not reported by host" : result.replace(/^可选 /, "Available ");
    case "tools":
      return result
        .replace(/^\* write · 临时文件$/, "* write · Temporary files")
        .replace(
          /^工具由原 (Mac|Linux|WSL2) 会话管理。( 正在运行 )?/,
          (_, host, running) => "Tools are managed on " + host + "." + (running ? " Running " : ""),
        );
    case "status":
    case "session": {
      const rows = result.split("\n");
      if (rows[0]?.startsWith("id       ") && rows.at(-1) === "access   YOLO · 独立工作目录")
        rows[rows.length - 1] = "access   YOLO · Isolated workspace";
      if (
        rows.length === 4 &&
        /^(隔离测试|(?:Mac|Linux|WSL2) (?:只读|主动)分享) · (空闲|运行中)$/.test(rows[1])
      ) {
        rows[1] = rows[1]
          .split(" · ")
          .map((label) =>
            label.endsWith("分享")
              ? label.replace("只读分享", "read-only").replace("主动分享", "shared")
              : uiLabel(label),
          )
          .join(" · ");
        if (rows[2] === "model  未知") rows[2] = "model  Unknown";
      }
      return rows.join("\n");
    }
    case "rename":
      return result
        .replace(/^会话已改名为 /, "Renamed session to ")
        .replace(/^已更新本机别名 · /, "Local alias updated · ");
    case "compact":
    case "clear":
    case "fresh":
    case "reset":
      return uiLabel(result).replace(/^OMP 已执行 \//, "OMP ran /");
    default:
      return result;
  }
}
function contextResult(s: string) {
  return s.replace(/^窗口  /, "Window  ").replace(/\n可见记录 (\d+)$/, "\nVisible messages $1");
}

export function toolText(value: string) {
  if (!isEnglish()) return value;
  return value.replace(
    /^([\w.:-]+|后台任务)(\s+)(完成|结束|已停止|转入后台|失败)(?=$|\s+(?:<1|\d+) ms$)/,
    (_, tool, gap, status) => (tool === "后台任务" ? "Background task" : tool) + gap + uiLabel(status),
  );
}

// The signed test room is backed by Pocket's fixed responder. The visible
// copy may change, but the marker sent to the fixture must stay backwards
// compatible. Do not apply this table to any native or workspace conversation.
const fixturePhrases = {
  mac: new Map([
    ["请汇报当前进度，保留原文件。", "Check progress and leave the originals intact."],
    ["第二轮，继续在电脑上确认。", "Continue the second turn on the Mac."],
  ]),
  phone: new Map([
    ["运行 YOLO 写入测试", "Test a YOLO write"],
    ["仅用于断线验证，开始一轮较长的测试。", "Run a longer test to check reconnection."],
  ]),
  assistant: new Map([
    [
      "已核对 8 份样本，其中 2 份缺少日期。\n\n接下来可以整理异常清单，保留原始文件。",
      "I checked 8 samples. Two are missing dates.\n\nI can list the exceptions and leave the original files intact.",
    ],
    ["已收到这条消息。这里运行的是本机测试模型。", "Message received by the local test model."],
    ["Mac 已自动写入测试文件，无需审批。", "Test file written on your Mac without an approval prompt."],
    ["工具已返回，暂未核实文件。", "The tool finished. The file hasn’t been verified yet."],
    [
      "两台设备的消息在同一条记录里。你可以在 Mac 继续。",
      "Both devices share this conversation. Continue on your Mac.",
    ],
    [
      "异常清单已整理好。\n\n• 样本 A03 缺少日期\n• 样本 A07 缺少日期\n\n原文件未修改。",
      "Two exceptions\n\n• A03 has a missing date\n• A07 has a missing date\n\nOriginal files unchanged.",
    ],
    [
      "正在复核异常清单。先核对样本编号，再检查缺失项，最后比对原始文件是否发生变化。完成这三步后，会在同一条会话中汇总结果。",
      "I’ll check sample IDs and missing fields, then verify that the originals are unchanged. The results will appear in this session.",
    ],
  ]),
};
export function testRoomLabel(room: { alias: string; lab?: boolean }) {
  return room.lab && room.alias === "数据导入复核" && isEnglish() ? "Import review" : room.alias;
}
export function testRoomLine<T extends { role: string; text: string }>(row: T): T {
  if (!Object.hasOwn(fixturePhrases, row.role)) return row;
  const phrase = fixturePhrases[row.role as keyof typeof fixturePhrases].get(row.text);
  if (!phrase) return row;
  return { ...row, text: (isEnglish() ? phrase : row.text).replace(/\bMac\b/g, hostName()) };
}
