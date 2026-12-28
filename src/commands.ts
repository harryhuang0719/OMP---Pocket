export type Flavor = "workspace" | "share" | "lab" | "all" | "screen";
export type CommandSpec = { name: string; hint: string; desc: string; group: Flavor; aliases: string[] };
const D = (
  name: string,
  desc: string,
  group: Flavor = "all",
  hint = "",
  aliases: string[] = [],
): CommandSpec => ({ name, hint, desc, group, aliases });
// Pre-existing user shortcuts take precedence over later local panels.
export const legacyShortcut = (name: string) =>
  [
    "review",
    "accept",
    "outline",
    "artifacts",
    "reader",
    "voice",
    "quote",
    "bookmarks",
    "progress",
    "unread",
    "home",
    "hosts",
    "recover",
    "relay",
    "agents",
    "team",
    "materials",
    "resources",
    "hub",
    "back",
    "next",
  ].includes(name);
export const definitions = [
  D("command", "打开完整命令表", "screen", "", ["commands", "help", "?"]),
  D("new", "新建默认会话", "all", "[名称]"),
  D("materials", "收取与选用项目材料", "screen"),
  D("hub", "按项目继续工作，查看待办、会话与成果", "screen", "[项目名]"),
  D("project", "选取 Mac 登记的项目目录", "screen", "", ["projects"]),
  D("isolated", "独立目录 · 仅工作区工具", "all", "[名称]", ["sandbox"]),
  D("resume", "切换或恢复会话", "all", "[编号]", ["sessions"]),
  D("home", "打开多主机工作台", "screen"),
  D("back", "返回刚才的列表和位置", "screen"),
  D("next", "查看这轮的下一项待办", "screen"),
  D("agents", "查看子任务、分派会话和汇总回复", "screen", "", ["team"]),
  D("hosts", "查看与切换电脑", "screen"),
  D("recover", "核对发送记录与暂停队列", "screen"),
  D("relay", "交接草稿和批注", "screen"),
  D("tasks", "跨项目待办、成果与任务历史", "screen"),
  D("review", "汇总当前会话的文件批注", "screen"),
  D("accept", "逐条验收改稿", "screen"),
  D("resources", "查看进程、内存和空闲回收", "screen"),
  D("health", "连接、工具状态和长任务保活", "screen"),
  D("search", "查找已授权的会话正文", "screen", "[关键词]"),
  D("shortcut", "管理技能快捷命令", "screen"),
  D("notify", "设置任务通知", "screen"),
  D("get", "取回本会话的成果文件", "screen"),
  D("recent", "搜索最近使用的手机与 Mac 会话", "screen", "[关键词]"),
  D("focus", "切换专注模式", "screen"),
  D("changes", "分栏预览会话代码和补丁", "screen", "", ["diff"]),
  D("attach", "显示 Mac 主动分享的命令", "screen", "", ["connect"]),
  D("handoff", "交给 Mac 的 OMP 继续", "workspace"),
  D("mac", "Mac 在线和历史会话", "all", "[编号]", ["desktop"]),
  D("session", "会话信息、工作目录和权限", "all", "", ["status"]),
  D("model", "查看模型或切换到指定模型", "all", "[模型 ID]", ["models", "switch"]),
  D("effort", "查看或切换推理强度", "all", "[级别]", ["thinking"]),
  D("context", "查看上下文用量", "all"),
  D("tools", "列出当前可调用的工具", "all"),
  D("skills", "浏览技能、MCP 和命令行工具", "all", "[关键词]"),
  D("skill", "搜索技能并填入输入框", "share", "<名称> <任务>"),
  D("usage", "用量中心 · 账号额度、会话消耗和上下文", "all", "[show]"),
  D("voice", "语音输入 · 转写后加入草稿", "screen"),
  D("rename", "重命名当前会话", "all", "<名字>"),
  D("compact", "让 OMP 压缩当前上下文", "workspace", "[重点]"),
  D("fresh", "刷新模型连接，保留会话", "workspace"),
  D("clear", "清空 OMP 上下文，保留工作文件", "workspace"),
  D("ls", "查看工作目录里的文件", "workspace", "[相对目录]", ["files"]),
  D("read", "读取工作目录中的文本", "workspace", "<相对路径>"),
  D("queue", "管理队列，或追加下一轮消息", "all", "[消息]"),
  D("steer", "向正在执行的任务补充说明", "all", "<消息>"),
  D("stop", "停止本轮", "all", "", ["abort"]),
  D("cancel", "撤回队首，暂停剩余任务", "all"),
  D("history", "查看当前会话的输入历史", "screen"),
  D("unread", "跳到第一条新消息", "screen", "[all]"),
  D("bookmarks", "查找本机收藏的消息", "screen", "[关键词]"),
  D("progress", "查看本轮进度和文件", "screen"),
  D("outline", "按提问或回复跳转", "screen", "[关键词]"),
  D("artifacts", "查看本会话的图表、表格、文件和代码", "screen", "[关键词]"),
  D("reader", "沉浸阅读", "screen"),
  D("quote", "多选消息，按原顺序复制或引用", "screen", "[关键词]"),
  D("find", "搜索当前终端输出", "screen", "[关键词]"),
  D("pin", "预览最近回复", "screen"),
  D("split", "分栏预览文件、回复和代码", "screen", "", ["preview"]),
  D("unpin", "关闭预览", "screen"),
  D("viewport", "显示当前视窗和布局", "screen"),
  D("copy", "复制最近一次回复", "screen"),
  D("font", "调整工作台和会话字号", "screen", "[11–18]"),
  D("wrap", "切换代码自动换行", "screen"),
  D("time", "显示或隐藏时间", "screen"),
  D("cls", "清屏，不动模型上下文", "screen"),
  D("lab", "打开独立测试环境"),
  D("proof", "在临时目录测试自动写入", "lab"),
  D("slow", "测试排队、补充和停止", "lab"),
  D("close", "关闭 Pocket 会话，原 Mac 终端保留"),
  D("disconnect", "断开当前设备", "screen", "", ["leave"]),
];
// This descriptor is present only on a verified controller snapshot.
export function expandPrivate(line: string, service?: import("./shared.ts").PrivateSearch) {
  if (!service) return line;
  const m = /^[/／]([^\s]+)([\s\S]*)$/.exec(line.trimStart());
  if (!m || ![service.alias, service.skill, service.skill.replaceAll("-", "_")].includes(m[1].toLowerCase()))
    return line;
  return "/skill " + service.skill + m[2];
}
export function skillDraft(line: string, service?: import("./shared.ts").PrivateSearch) {
  return /^\s*[/／](?:skill\s+\S+|skill:\S+)\s+/i.test(expandPrivate(line, service));
}
export function parseLine(line: string) {
  const raw = line.trim().replace(/^／/, "/");
  const match = raw.match(/^\/([^\s]*)(?:[ \t]+([\s\S]*))?$/);
  if (!match) return null;
  const name = match[1].toLowerCase() || "command";
  const namedSkill = match[1].slice(6);
  if (name.startsWith("skill:") && skillName(namedSkill))
    return {
      name: "skill",
      args: [namedSkill, match[2]?.trim()].filter(Boolean).join(" "),
      spec: definitions.find((c) => c.name === "skill"),
    };
  const spec = definitions.find((c) => c.name === name || c.aliases.includes(name));
  return { name: spec?.name ?? name, args: match[2]?.trim() ?? "", spec };
}
// Skill shortcuts produce an ordinary user prompt. No raw slash or shell
// command is sent to the host, and prompts still go through normal OMP policy.
export function skillName(name: string) {
  return name.length <= 80 && /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]*)?$/.test(name);
}
const skillLead = "请先用 read 读取当前 OMP 技能 skill://";
export function skillRequest(name: string, args: string) {
  const parts = name === "skill" ? /^(\S+)(?:\s+([\s\S]*))?$/.exec(args) : undefined;
  const skill = name === "skill" ? parts?.[1] : name;
  if (!skill || !skillName(skill)) return;
  const task = (name === "skill" ? (parts?.[2] ?? "") : args).trim();
  const text =
    skillLead +
    skill +
    "，按技能说明和当前会话权限完成以下任务。若无法读取或执行，请明确说明原因。\n\n" +
    task;
  return { skill, task, text };
}

// Only shorten the wrapper we generated, never arbitrary prompts or tool output.
export function skillEcho(text: string) {
  if (!text.startsWith(skillLead)) return;
  const end = text.indexOf("，", skillLead.length),
    body = text.indexOf("\n\n", end);
  if (end < 0 || body < 0) return;
  const req = skillRequest(text.slice(skillLead.length, end), text.slice(body + 2));
  if (req?.task && req.text === text)
    return { skill: req.skill, task: req.task, command: "/skill " + req.skill + " " + req.task };
}

// Data for a trusted controller. No prompts, tool schemas, credentials or file paths.
export const validProjectName = (name: unknown): name is string =>
  typeof name === "string" &&
  name === name.trim() &&
  name.length <= 34 &&
  !name.startsWith(".") &&
  /^[\p{L}\p{N} _·().-]+$/u.test(name) &&
  /[\p{L}\p{N}]/u.test(name);

export type SkillDirectory = {
  sessionOnly?: true;
  projectSkills?: string[];
  skills: string[];
  servers: [string, number][];
  commands: string[];
};
export type CmdReply = {
  directory?: SkillDirectory;
  token?: string;
  offset?: number;
  preview?: import("./transfer.ts").Preview["preview"];
  entry?: MacRecord;
  text?: string;
  select?: string;
  status?: string;
  kind?: string;
  options?: string[];
};
export type MacRecord = {
  key: string;
  alias: string;
  project: string;
  last: number;
  state: "live" | "view" | "held" | "unverified" | "saved" | "missing";
  windowId?: string;
};
export type Archive = { short: string; alias: string; last: number; active: boolean };
export const testWrite = "运行 YOLO 写入测试";
export const testSlow = "仅用于断线验证，开始一轮较长的测试。";
