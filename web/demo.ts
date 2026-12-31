import { materialDemo, useDemoMaterials } from "./material-demo.ts";
import { projectReply, replyPartSize } from "../src/reply-parts.ts";
import type { QuotaReport, SessionUsage } from "../src/usage-types.ts";
import type { AgentReport, Assignment, TeamView, WorkGroup, Member, Target } from "../src/assignment.ts";
import { msg, onLanguageChange, isEnglish } from "./locale.ts";
import { toast } from "./render.ts";
import { applyQueueEdit, maxHeld, type QueueView } from "../src/turns.ts";
import { roomRef, type LibraryView } from "../src/shared.ts";
import { parseLine, type CmdReply } from "../src/commands.ts";
import type { WaitingItem } from "../src/waiting-types.ts";
import { createUI, type Send, type Room } from "./ui.ts";
const now = Date.now();
function base(id: string, alias: string, view = false): Room {
  return {
    id: id as Room["id"],
    alias,
    info: {
      kind: view ? "share" : "workspace",
      short: id.replace("demo-", "0a1f23f"),
      path: view ? undefined : "~/Workspaces/OMP-Pocket/" + id.replace("demo-", "0a1f23f"),
      model: "demo-model",
      provider: "openai-codex",
      effort: "max",
      window: 922000,
      tokens: 18420,
      yolo: !view,
    },
    access: view ? "view" : "control",
    working: false,
    expires: now + 3600000,
    waiting: false,
    stopping: false,
    tool: false,
    rows: [],
    stream: "",
    pending: null,
    saved: null,
    notice: "",
    lab: false,
  };
}
function row(
  role: "assistant" | "phone" | "mac" | "command" | "output" | "tool",
  text: string,
  offset: number,
  baseTime = Date.now(),
) {
  return {
    role,
    text,
    at: baseTime + offset,
    id: crypto.randomUUID(),
    receipt: role === "phone" ? "demo" : undefined,
  };
}
function diagramExample() {
  const en = isEnglish();
  const ready = en ? "Ready to import" : "可直接导入",
    missing = en ? "Missing dates" : "日期待补";
  return [
    en
      ? "Six of eight samples are ready. Check the dates on A03 and A07."
      : "8 份样本中有 6 份可以导入。A03 和 A07 还需要核对日期。",
    "```svg",
    '<svg viewBox="0 0 320 84" font-family="system-ui, sans-serif" font-size="15">',
    `<title>${ready} 6 / 8</title>`,
    '<rect x="4" y="9" width="230" height="18" rx="4" fill="var(--c2)"/>',
    '<rect x="238" y="9" width="78" height="18" rx="4" fill="var(--c3)"/>',
    `<text x="4" y="54" fill="currentColor">${ready}</text>`,
    `<text x="316" y="54" text-anchor="end" fill="currentColor">${missing}</text>`,
    '<g fill="var(--muted)" font-size="14"><text x="4" y="76">6 / 8</text><text x="316" y="76" text-anchor="end">2 / 8</text></g>',
    "</svg>",
    "```",
    en
      ? "Keep the originals. Only import a copy after its dates are verified."
      : "保留原件。副本通过日期检查后再导入。",
    "```mermaid",
    "flowchart LR",
    en ? "  A[Check dates] -->|Valid| B[Import]" : "  A[核对日期] -->|完整| B[导入]",
    en ? "  A -->|Missing| C[Request dates]" : "  A -->|缺失| C[补齐日期]",
    "```",
  ].join("\n");
}
const fullSamples = new WeakMap<Room["rows"][number], string>();
function longExample() {
  const en = isEnglish();
  const parts = [
    en
      ? "# Import audit\n\nTwo dates need a second look. The full reply includes the exceptions and the import rule."
      : "# 导入复核记录\n\n有两项日期需要复核。加载全文可以查看最后的异常表和导入规则。",
  ];
  for (let batch = 1; batch <= 16; batch++) {
    parts.push(en ? `## Batch ${batch}` : `## 第 ${batch} 批`);
    const lines = [];
    for (let i = 1; i <= 8; i++) {
      const sample = `B${String(batch).padStart(2, "0")}-${String(i).padStart(2, "0")}`;
      const missing = batch === 16 && (i === 3 || i === 7);
      const day = String(batch + i).padStart(2, "0");
      lines.push(
        `- ${sample} · ` +
          (missing
            ? en
              ? "Date missing. Keep the original and hold the copy for review."
              : "来源表缺少日期，保留原件。副本已单独列出，复核完成之前不导入，不回填推测日期。"
            : en
              ? `Recorded on 12/${day}. Source and copy agree on the date and sample number.`
              : `采集日期为 12 月 ${day} 日。原件与导入副本的样本编号、日期和记录状态一致，可以导入。`),
      );
    }
    parts.push(lines.join("\n"));
  }
  parts.push(
    en
      ? "## Final exceptions\n\n| Sample | Missing |\n| --- | --- |\n| B16-03 | Collected |\n| B16-07 | Updated |"
      : "## 异常汇总\n\n| 编号 | 缺失字段 |\n| --- | --- |\n| B16-03 | 采集日期 |\n| B16-07 | 更新日期 |",
  );
  parts.push(
    "```sql\nSELECT sample_id FROM samples WHERE collected IS NOT NULL AND updated IS NOT NULL;\n```",
  );
  const full = parts.join("\n\n");
  const sample = { ...row("assistant", "", 0), ...projectReply(full) };
  fullSamples.set(sample, full);
  return sample;
}
function samplesForLanguage() {
  const a = base("demo-a", msg("数据导入复核")),
    b = base("demo-b", msg("移动端适配")),
    c = base("demo-c", msg("夜间测试记录"), true);
  a.rows = [
    row("mac", msg("检查这批样本，先别改原文件。"), -218000),
    row("assistant", msg("已核对 8 份样本，其中 2 份缺少日期。其余 6 份可以正常导入。"), -190000),
    row("phone", msg("把异常单独列出来，原件保留。"), -90000),
    row(
      "assistant",
      msg(
        "两份异常已单列，原文件未改动。\n\n| 样本 | 异常 |\n| --- | --- |\n| A03 | 缺少采集日期 |\n| A07 | 缺少更新日期 |\n\n补齐日期后再导入这两份。",
      ),
      -54000,
    ),
  ];
  if (location.hash === "#long-reply")
    a.rows.push(row("phone", isEnglish() ? "Long reply example" : "长回复示例", -3000), longExample());
  if (location.hash === "#diagrams")
    a.rows.push(
      row("phone", isEnglish() ? "Diagram example" : "图表示例", -3000),
      row("assistant", diagramExample(), -2000),
    );
  b.rows = [
    row("phone", msg("窗口大小改变时保留输入。把视窗适配逻辑单独提取，给我看改动。"), -213000),
    row("tool", msg("read  完成  7 ms"), -209000),
    row("tool", msg("grep  完成  9 ms"), -207000),
    row("tool", msg("read  完成  6 ms"), -205000),
    row("tool", msg("edit  完成  12 ms"), -204000),
    row(
      "assistant",
      msg(
        '已把尺寸计算提取到 `viewport.ts`。\n\n```ts\nfunction fitViewport() {\n  const vv = window.visualViewport;\n  const height = vv?.height ?? innerHeight;\n  const root = document.documentElement;\n  root.style.setProperty("--vh", height + "px");\n}\n```\n\n旋转时只更新可用高度，保留原有输入焦点。',
      ),
      -193000,
    ),
    row("command", "/context", -130000),
    row("output", msg("上下文  18,420 / 922,000 tokens"), -126000),
    row("phone", msg("加一条切换会话的测试。"), -99300),
    row("tool", msg("bash  完成  410 ms"), -96200),
    row(
      "assistant",
      msg(
        "新增一条草稿隔离测试。\n\n```diff\n@@ draft.test.ts @@\n- expect(input).toBeEmpty();\n+ expect([input.value, input.selectionStart, input.selectionEnd]).toEqual([draft, position, position]);\n+ expect(input).toHaveValue(draft);\n```\n\n两条会话来回切换后，草稿与输入位置均保留。",
      ),
      -90000,
    ),
  ];
  c.rows = [
    row("mac", msg("核对部署前的检查结果。"), -864000),
    row("command", "/tools", -690000),
    row("output", "read  write  edit  grep  bash", -685000),
    row(
      "assistant",
      msg(
        "本地测试已完成。网络与设备实测单独记录。\n\n```text\n✓  session.create\n✓  input.composition\n✓  drafts.restore\n✓  viewport.rotate\n```",
      ),
      -590000,
    ),
  ];
  const desktops: import("../src/commands.ts").MacRecord[] = [
    { key: "91da002f", alias: msg("前端打包"), project: "Web", state: "live" as const, last: now - 90000 },
    {
      key: "826ca450",
      alias: msg("编译日志"),
      project: "Toolkit",
      state: "view" as const,
      last: now - 600000,
    },
    {
      key: "25da40ad",
      alias: msg("列表滚动优化"),
      project: "Mobile",
      state: "saved" as const,
      last: now - 3600000,
    },
  ];
  return { rooms: [a, b, c], desktops };
}
const { rooms, desktops } = samplesForLanguage();
const [a, b, c] = rooms;
const renamed = new WeakSet<Room>();
const initial = rooms.map((r) => ({ room: r, rows: [...r.rows] }));
const unreadExamples: ReturnType<typeof messageExamples> = [];
// These references only point at the built-in examples. Never translate a
// later message or a title the user chose, even if it matches an example.
onLanguageChange(() => {
  const next = samplesForLanguage();
  if (readingDemo && rooms.includes(readingDemo)) {
    if (!renamed.has(readingDemo)) readingDemo.alias = msg("发布前复核");
    const translated = readingLines();
    exampleRows.forEach((r, i) => (r.text = translated[i].text));
  }
  if (unreadExamples.length) {
    const translated = messageExamples();
    unreadExamples.forEach(({ room, rows }, i) => {
      if (!renamed.has(room)) room.alias = translated[i].room.alias;
      rows.forEach((line, j) => (line.text = translated[i].rows[j].text));
    });
  }
  initial.forEach(({ room, rows }, i) => {
    if (!renamed.has(room)) room.alias = next.rooms[i].alias;
    rows.forEach((r, j) => {
      const translated = next.rooms[i].rows[j];
      r.text = translated.text;
      const full = fullSamples.get(translated);
      if (full) {
        r.more = translated.more;
        fullSamples.set(r, full);
      }
    });
  });
  desktops.forEach((d, i) => (d.alias = next.desktops[i].alias));
  if (demoTransfers?.waiting) {
    const translated = codexSamples();
    for (const w of demoTransfers.waiting) {
      const { name, line, ask } = translated.find((x) => x.key === w.key) ?? w;
      Object.assign(w, { name, line, ask });
    }
  }
  samples.set("sample", msg("移动端示例"));
  if (samples.has("import")) samples.set("import", msg("样本导入"));
});
const archives = new Map<string, Room["rows"]>();
const ui = createUI(send, () => location.reload(), true, undefined, localRequest);
const localClient = { id: "", control: true, epoch: 1, connected: 1 };
const update = () => {
  for (const s of rooms) {
    if (s.rows.length > 60) {
      const prior = archives.get(s.id) ?? [];
      prior.push(...s.rows.splice(0, s.rows.length - 60));
      archives.set(s.id, prior.slice(-4036));
      s.earlier = true;
    }
  }
  ui.update(rooms, false, null, {
    desktop: desktops,
    version: 18,
    serverTime: Date.now(),
    client: localClient,
  });
};
// Explicitly requested, local-only. Never change the sample the reader
// was editing and never dispatch an OMP command for this walkthrough.
const tryUnread = document.getElementById("tryUnread") as HTMLButtonElement;
tryUnread.hidden = false;
let readingDemo: Room | undefined,
  exampleRows: Room["rows"] = [];
function readingLines() {
  return [
    row("mac", msg("断网时，那条消息到底发出去了吗？"), -630000),
    row("assistant", msg("先看回执。电脑收到过，就不要再发一次。"), -600000),
    row("mac", msg("把这个规则放进测试清单。"), -570000),
    row(
      "assistant",
      msg("已加入。先测最容易重复发送的情况。\n\n1. 点击发送\n2. 电脑收到后断网\n3. 手机重连，核对回执"),
      -540000,
    ),
    row("mac", msg("也测一下没有送到的情况。"), -510000),
    row(
      "assistant",
      msg("会保留原文，等你确认后再处理。测试时用同一段文字，分别记录两次操作的回执。"),
      -480000,
    ),
    row("mac", msg("如果有附件呢？"), -450000),
    row("assistant", msg("图片和文件分开测。先确认文件有没有传完，再检查消息有没有送达。"), -420000),
    row("mac", msg("测试里要保留原文件。"), -390000),
    row(
      "assistant",
      msg(
        "只用样本副本。\n\n| 样本 | 检查项 |\n| --- | --- |\n| .png | 重传 |\n| .csv | 同名替换 |\n| .pdf | 中途取消 |",
      ),
      -360000,
    ),
    row("mac", msg("再看一下两台一起用。"), -330000),
    row("assistant", msg("iPad 和手机可以同时操作。两边的草稿各自保留。"), -300000),
    row("mac", msg("先列出待核对的项目，等测试结果。"), -270000),
    row(
      "assistant",
      msg("还要看三项。\n\n- 回执是否对应同一条消息\n- 切换设备时草稿是否保留\n- 连接恢复后是否有重复消息"),
      -240000,
    ),
    row("mac", msg("重连后，电脑收到了几次？"), -210000),
    row("assistant", msg("只收到一次。原消息已送达，重连时找回了回执。"), -180000),
    row("mac", msg("没送到的那条呢？"), -150000),
    row("assistant", msg("仍在草稿里，没有自动重发。"), -120000),
    row("mac", msg("最后看一下 iPad 上的草稿。"), -90000),
    row(
      "assistant",
      msg(
        "两台设备的草稿都在，互相看不到。\n\n| 检查项 | 结果 |\n| --- | --- |\n| 重复消息 | 0 条 |\n| 未发草稿 | 已保留 |\n| 两台一起用 | 通过 |",
      ),
      -60000,
    ),
  ];
}
tryUnread.onclick = () => {
  if (readingDemo && rooms.includes(readingDemo)) {
    if (
      readingDemo.rows.length !== exampleRows.length ||
      readingDemo.working ||
      readingDemo.rows.some((r, i) => r !== exampleRows[i])
    ) {
      toast(msg("刷新离线演示可重置示例任务。"));
      return;
    }
  } else {
    readingDemo = base("demo-d", msg("发布前复核"));
    exampleRows = readingLines();
    rooms.push(readingDemo);
  }
  const sample = readingDemo;
  sample.rows = exampleRows.slice(0, -6);
  update();
  ui.positionDemo(sample.id, sample.rows[0].id);
  sample.rows = exampleRows.slice();
  update();
};
function messageExamples() {
  return [
    {
      room: base("demo-e", msg("重连检查")),
      pending: 4,
      rows: [
        ...readingLines().slice(0, 4),
        row("mac", msg("断开网络，再连一次。"), -260000),
        row("assistant", msg("已断开，原草稿还在。"), -240000),
        row("mac", msg("重新连接后，回到了哪一条？"), -201000),
        row("tool", msg("read  完成  7 ms"), -200000),
        row("assistant", msg("第 22 条，和离开前一致。"), -180000),
        row("assistant", msg("草稿也恢复了，没有重复发送。"), -162000),
      ],
    },
    {
      room: base("demo-f", msg("导出核对")),
      pending: 3,
      rows: [
        row("mac", msg("导出的表格有几行？"), -120000),
        row("assistant", msg("共 24 行，正在核对日期。"), -105000),
        row("mac", msg("最后一行的日期齐了吗？"), -86000),
        row("tool", msg("read  完成  7 ms"), -79000),
        row("assistant", msg("日期已补齐。原文件保留在项目里。"), -69000),
      ],
    },
  ];
}
const tryRooms = document.getElementById("tryUnreadRooms") as HTMLButtonElement;
tryRooms.onclick = () => {
  if (unreadExamples.length) return;
  tryRooms.dataset.used = "1";
  unreadExamples.push(...messageExamples());
  for (const { room, rows, pending } of unreadExamples) {
    room.rows = rows.slice(0, -pending);
    rooms.push(room);
  }
  update();
  for (const { room, rows } of unreadExamples) room.rows = rows.slice();
  update();
};
function setQueue(s: Room, next: QueueView) {
  s.queue = next.items.length ? next : undefined;
  s.pending = next.paused ? null : (next.items[0] ?? null);
}
function advance(s: Room) {
  if (!s.queue || s.queue.paused || s.working || !rooms.includes(s)) return;
  const [item, ...items] = s.queue.items;
  setQueue(s, { revision: s.queue.revision + 1, items });
  if (item) simulate(s, { op: "send", room: s.id, tx: item.id, action: "followUp", text: item.text });
}
const samples = new Map<string, string>([
  ["pocket", "OMP Pocket"],
  ["import", msg("样本导入")],
  ["sample", msg("移动端示例")],
]);
const followUps = new Map<string, number>();
// The built-in inbox sample is opt-in. It lives only in this document.
const sheetId = crypto.randomUUID(),
  patchId = crypto.randomUUID();
const questions = new Map<string, { title: string; kind: "editor" | "select" }>();
let startedInbox = false;
// Sessions of Codex in every state, as a computer that watches it would send them: those that nobody
// has seen first. None of it comes from a real project.
function codexSamples(): WaitingItem[] {
  const row = (n: number, state: WaitingItem["state"], minutes: number, seen: boolean, name: string) => ({
    key: "00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
    source: "codex" as const,
    canReply: false,
    at: now - minutes * 60000,
    name,
    state,
    seen,
  });
  return [
    {
      ...row(1, "question", 6, false, msg("旧照片归档")),
      line: msg("两个文件夹里有 38 张重复的照片。"),
      ask: msg("只留较大的那一张吗？"),
    },
    {
      ...row(2, "finished", 42, false, msg("社区图书角借还登记表与逾期提醒草稿的整理和核对")),
      line: msg(
        "登记表里 214 条借还记录都对上了，其中 9 本逾期超过两周，已经按楼栋分好组，提醒的草稿放在同一个文件夹，没有发出去。还有 3 本找不到借阅人，门牌号也对不上。",
      ),
    },
    { ...row(3, "failed", 95, false, msg("阳台浇水计时")), line: msg("缺少温度传感器的读数，没有算完。") },
    { ...row(4, "queued", 130, true, msg("菜谱换算成两人份")) },
    { ...row(5, "finished", 1390, true, ""), line: msg("周末的骑行路线排好了，全程 46 公里。") },
  ];
}
document.addEventListener("demo-inbox", (event) => {
  if (startedInbox) {
    toast(msg("刷新离线演示可重置示例任务。"));
    return;
  }
  const book = (event as CustomEvent<LibraryView>).detail;
  demoTransfers = book;
  startedInbox = true;
  book.waiting = codexSamples();
  for (const [s, project, alias, title, kind] of [
    [a, msg("样本导入"), msg("日期补齐"), msg("A03、A07 缺少日期，导入时如何处理？"), "editor"],
    [b, "OMP Pocket", msg("适配复测"), msg("先在哪台设备上复测？"), "select"],
  ] as const) {
    const id = crypto.randomUUID(),
      r = base(id, alias);
    s.info!.project = project;
    Object.assign(r.info!, {
      kind: "share",
      macKey: id.slice(0, 13),
      short: id.slice(0, 13),
      path: undefined,
      yolo: false,
      project,
    });
    r.question = { id: crypto.randomUUID(), sent: false };
    r.working = r.waiting = true;
    // Keep this tour in guide order regardless of how long the second sample takes to create.
    r.rows = [
      row(
        "mac",
        s === a ? msg("处理缺失的样本日期，先等我确认。") : msg("安排下一轮移动端复测。"),
        s === a ? -25000 : -26000,
        now,
      ),
    ];
    questions.set(r.id, { title, kind });
    rooms.push(r);
    const key = roomRef(s);
    if (rooms.includes(s) && key)
      book.completed.push({
        id: s === a ? sheetId : patchId,
        room: s.id,
        ref: key,
        kind: "finished",
        start: now - 102000,
        at: now - (s === a ? 59000 : 60000),
        steps: 3,
        unread: true,
        count: s === a ? 1 : 0,
        reply: true,
        format: s === a ? "sheet" : "patch",
      });
  }
  // Finished, and its last sentence is a question. The next message answers it.
  const id = crypto.randomUUID(),
    r = base(id, msg("发布说明"));
  Object.assign(r.info!, {
    kind: "share",
    macKey: id.slice(0, 13),
    short: id.slice(0, 13),
    path: undefined,
    yolo: false,
    project: "OMP Pocket",
  });
  r.rows = [
    row("mac", msg("整理这一版的发布说明。"), -420000, now),
    row(
      "assistant",
      msg("发布说明写好了，分成改动和已知问题两节。\n\n已知问题要放到最前面吗？"),
      -240000,
      now,
    ),
  ];
  r.asks = true;
  r.askedAt = now - 240000;
  rooms.push(r);
  const ticket = crypto.randomUUID();
  exampleResults.set(ticket, { title: r.alias, answer: r.rows[1].text });
  book.completed.push({
    id: ticket,
    // The session was opened again since. Only its record is still the same.
    room: crypto.randomUUID(),
    ref: roomRef(r),
    kind: "finished",
    start: now - 420000,
    at: now - 240000,
    steps: 6,
    unread: true,
    count: 0,
    reply: true,
  });
  update();
});
let demoTransfers: LibraryView | undefined;
const sampleTeams: WorkGroup[] = [];
const exampleResults = new Map<string, { title: string; answer: string }>();
const toTarget = (r: Room): Target => ({
  id: r.id,
  mark: r.id + "." + (r.rows.at(-1)?.id ?? ""),
  label: r.alias,
  short: r.info!.short,
  kind: r.info?.kind === "share" ? "share" : "workspace",
  project: r.info?.project,
  reason: r.waiting ? "waiting" : r.working ? "busy" : undefined,
  ...(r === rooms.find((q) => q.question && !q.question.sent && q.info?.kind === "share")
    ? { agents: sampleAgents() }
    : {}),
});
function sampleAgents(): AgentReport {
  return {
    hidden: 0,
    children: [
      {
        number: 1,
        role: "explore",
        phase: "completed",
        started: now - 30120,
        elapsed: 4130,
        calls: 4,
        tokens: 1140,
      },
      {
        number: 2,
        role: "reviewer",
        phase: "completed",
        started: now - 29740,
        elapsed: 5280,
        calls: 7,
        tokens: 2090,
      },
    ],
  };
}
function demoTeam(): TeamView {
  const targets = rooms.filter((r) => r.access === "control" && !r.lab && r.info).map(toTarget);
  return { targets, groups: sampleTeams.slice(), unavailable: false };
}
function sampleDispatch(p: Assignment) {
  if (!sampleTeams.some((g) => g.id === p.id)) {
    const v = demoTeam();
    if (p.parts.some((q) => !v.targets.some((t) => t.id === q.room && t.mark === q.mark && !t.reason)))
      throw Error("stale");
    const members: Member[] = p.parts.map((part, index) => {
      const s = rooms.find((r) => r.id === part.room)!;
      const ticket = crypto.randomUUID();
      const reply =
        (isEnglish() ? "Offline example · " : "离线示例 · ") +
        (index % 2 === 0
          ? isEnglish()
            ? "Two rows have missing dates. Keep the original data intact."
            : "两行缺少日期，请保留原数据。"
          : isEnglish()
            ? "Check A03 and A07 separately. Do not infer the missing dates."
            : "分别核对 A03 和 A07，避免补入推测的日期。");
      s.rows.push(row("phone", part.text, 0), row("assistant", reply, 1));
      const ref = roomRef(s);
      exampleResults.set(ticket, { title: s.alias, answer: reply });
      demoTransfers?.completed.unshift({
        id: ticket,
        ref,
        room: s.id,
        kind: "finished",
        start: Date.now() - 1,
        at: Date.now(),
        steps: 0,
        count: 0,
        reply: true,
        unread: true,
      });
      return {
        id: crypto.randomUUID(),
        ref,
        room: s.id,
        label: s.alias,
        role: part.role,
        index,
        state: "finished",
        steps: 0,
        at: Date.now(),
        ticket,
        available: false,
      };
    });
    sampleTeams.unshift({
      id: p.id,
      created: Date.now(),
      at: Date.now(),
      size: members.length,
      members,
      title: p.title,
    });
    update();
  }
  return { id: p.id, reused: false, submitted: p.parts.length, unknown: 0, unsent: 0 };
}
// A demonstrable round trip without a server, test credentials or model calls.
async function localRequest(q: import("./center.ts").Auxiliary) {
  if (q.op === "usage") {
    const room = rooms.find((r) => r.id === q.room);
    if (
      !room ||
      room.lab ||
      room.access !== "control" ||
      q.scope !== "demo-" + room.id ||
      q.epoch !== localClient.epoch
    )
      throw Error("view");
    if (q.kind === "session")
      return {
        source: "workspace",
        context: room.info?.tokens,
        window: room.info?.window,
        input: 21530,
        output: 4420,
        cacheRead: 33750,
        cacheWrite: 920,
        requests: 9,
        tools: 6,
        prompts: 4,
      } satisfies SessionUsage;
    const time = Date.now(),
      hour = 3600000;
    return {
      state: "ok",
      checkedAt: time,
      accounts: [
        {
          provider: "openai-codex",
          number: 1,
          state: "ok",
          plan: "Plus",
          fetchedAt: time,
          windows: [
            {
              meter: "standard",
              unit: "percent",
              durationMs: 5 * hour,
              remainingFraction: 0.64,
              resetsAt: time + 2 * hour,
            },
            {
              meter: "standard",
              unit: "percent",
              durationMs: 7 * 24 * hour,
              remainingFraction: 0.09,
              resetsAt: time + 42 * hour,
            },
          ],
        },
        {
          provider: "anthropic",
          number: 1,
          state: "ok",
          plan: "Pro",
          fetchedAt: time,
          windows: [
            {
              meter: "standard",
              unit: "percent",
              durationMs: 5 * hour,
              remainingFraction: 0.78,
              resetsAt: time + hour,
            },
            {
              meter: "standard",
              unit: "percent",
              durationMs: 7 * 24 * hour,
              remainingFraction: 0.34,
              resetsAt: time + 104 * hour,
            },
          ],
        },
      ],
    } satisfies QuotaReport;
  }
  if (q.op === "materials" && samples.has(q.project)) return materialDemo(q);
  if (q.op === "team") return demoTeam();
  if (q.op === "dispatchTeam") return sampleDispatch(q.plan);
  if (q.op === "result" && exampleResults.has(q.id)) return { ...exampleResults.get(q.id), files: [] };
  if (q.op === "runLog") {
    const r = rooms.find((r) => r.id === q.room);
    if (!r || r.access !== "control") throw Error("view");
    const first = r.rows.findLastIndex((v) => v.role === "phone" || v.role === "mac");
    const turn = r.rows.slice(Math.max(0, first));
    const calls = turn
      .filter((v) => v.role === "tool")
      .map((row) => ({
        name: row.text.split(/\s+/)[0],
        at: row.at,
        end: row.at + (Number(row.text.match(/(\d+) ms/)?.[1]) || 0),
        state: "done" as const,
      }));
    const end = turn.findLast((r) => r.role === "assistant")?.at;
    return {
      start: r.progress?.start ?? turn[0]?.at ?? 0,
      steps: calls.length,
      calls,
      skipped: 0,
      agents: r.info ? toTarget(r).agents : undefined,
      end,
      files: [],
    };
  }
  if (q.op === "inbox" || q.op === "projectHeadings")
    return {
      questions: rooms.flatMap((r) =>
        r.question && questions.has(r.id) ? [{ room: r.id, key: r.question.id, ...questions.get(r.id) }] : [],
      ),
      projects: [],
      filenames: { [sheetId]: msg("样本检查.csv") },
    };
  if (q.op === "result") {
    if (q.id !== sheetId && q.id !== patchId) throw Error("recordGone");
    const file = q.id === sheetId;
    return {
      title: file ? a.alias : b.alias,
      files: file
        ? [{ name: msg("样本检查.csv"), key: "demo-sheet", folder: "Pocket-Out", size: 181, modified: now }]
        : [],
      answer: file
        ? a.rows.findLast((r) => r.role === "assistant")?.text
        : b.rows.findLast((r) => r.role === "assistant" && r.text.includes("draft.test.ts"))?.text,
    };
  }
  if (q.op === "replyPart") {
    const s = rooms.find((room) => room.id === q.room);
    if (
      !s ||
      s.access !== "control" ||
      s.lab ||
      q.epoch !== localClient.epoch ||
      q.scope !== "demo-" + s.id ||
      q.revision !== (s.historyRevision ?? 0)
    )
      throw Error("stale");
    const source =
      s.rows.find((row) => row.id === q.row) ?? archives.get(s.id)?.find((row) => row.id === q.row);
    const full = source && fullSamples.get(source);
    if (!full || !source?.more || q.offset < source.more.offset || q.offset >= full.length)
      throw Error("historyChanged");
    return { offset: q.offset, total: full.length, text: full.slice(q.offset, q.offset + replyPartSize) };
  }
  if (q.op === "earlier") {
    const s = rooms.find((r) => r.id === q.room);
    if (!s) throw Error("closed");
    const all = [...(archives.get(s.id) ?? []), ...s.rows];
    const i = all.findIndex((r) => r.id === q.before);
    if (i < 0) throw Error("historyChanged");
    return { rows: all.slice(Math.max(0, i - 40), i), more: i > 40, clipped: false };
  }
  if (q.op === "queueChange") {
    const s = rooms.find((r) => r.id === q.room);
    if (!s?.queue || s.queue.revision !== q.revision) throw Error("queueStale");
    const next = applyQueueEdit(s.queue, q.edit);
    if (!next) throw Error("queueStale");
    setQueue(s, next);
    advance(s);
    update();
    return { revision: next.revision };
  }
  if (q.op === "projectCreate") {
    if ([...samples.values()].includes(q.name)) throw Error("projectExists");
    const id = crypto.randomUUID();
    samples.set(id, q.name);
    return { id };
  }
  if (q.op === "projects" || q.op === "projectHub") {
    const projects = [...samples].reverse().map(([id, name]) => {
      const keys = rooms.filter((r) => r.info?.macKey && r.info.project === name).map((r) => r.info!.macKey!);
      if (id === "sample") keys.push("25da40ad");
      return {
        id,
        name,
        model: "",
        thinking: "",
        skills: id === "sample" ? ["impeccable"] : [],
        keys,
        available: true,
      };
    });
    if (q.op === "projects") return { projects };
    return {
      projects: await Promise.all(
        projects.map(async (p) => {
          const summary = (await materialDemo({
            op: "materials",
            kind: "list",
            epoch: q.epoch,
            project: p.id,
          })) as import("../src/material-types.ts").MaterialList;
          const sample = p.id === "import" ? a : p.id === "pocket" ? b : undefined;
          return {
            ...p,
            sampleRefs: startedInbox && sample ? [roomRef(sample)] : [],
            materials: {
              items: new Set(summary.items.map((x) => x.series)).size,
              versions: summary.items.length,
              updated: Math.max(0, ...summary.items.map((x) => x.added)),
            },
          };
        }),
      ),
    };
  }
  if (q.op === "project" && samples.has(q.id)) {
    const sample = samples.get(q.id)!;
    const id = crypto.randomUUID(),
      r = base(id, q.title || sample);
    Object.assign(r.info!, {
      kind: "share",
      path: undefined,
      yolo: false,
      macKey: id.slice(0, 13),
      project: sample,
      short: id.slice(0, 13),
    });
    r.rows = [row("mac", msg("请复核新版本的移动端体验。"), 0)];
    r.working = r.waiting = true;
    r.question = { id: crypto.randomUUID(), sent: false };
    rooms.push(r);
    update();
    return { select: r.id };
  }
  if (q.op === "question" || q.op === "answer") {
    const r = rooms.find((r) => r.id === q.room);
    if (!r || r.question?.id !== q.key || q.epoch !== localClient.epoch) throw Error("resolved");
    const sample = questions.get(r.id);
    if (sample) {
      if (q.op === "question")
        return sample.kind === "editor"
          ? { id: q.key, kind: "editor", title: sample.title }
          : {
              id: q.key,
              kind: "select",
              title: sample.title,
              multiple: false,
              checked: [],
              markable: 2,
              choices: [
                { label: "iPhone Duo", detail: msg("折叠与键盘") },
                { label: "iPad", detail: msg("分栏与浮窗") },
              ],
            };
      const answer =
        sample.kind === "editor" ? String(q.choice).trim() : q.choice === 0 ? "iPhone Duo" : "iPad";
      if (!answer) throw Error("answer");
      r.waiting = r.working = false;
      delete r.question;
      questions.delete(r.id);
      r.rows.push(
        row("tool", msg("ask  完成"), 0),
        row("assistant", msg("已收到「") + answer + msg("」。这是离线示例，未执行真实任务。"), 0),
      );
      update();
      return { status: "submitted" };
    }
    const choices = [
      { label: msg("手机"), detail: msg("查看键盘和单手操作") },
      { label: "iPad", detail: msg("检查分栏预览和旋转") },
    ];
    const previous = followUps.get(r.id);
    if (q.op === "question")
      return previous !== undefined
        ? { id: q.key, kind: "editor", title: msg("还想重点检查什么？") }
        : {
            id: q.key,
            kind: "select",
            title: msg("先检查哪个屏幕？"),
            why: msg("这次主要改了分栏，问题在 iPad 上最先看得出来。手机可以随后再查。"),
            choices,
            pick: 1,
            checked: [],
            multiple: false,
            markable: 2,
          };
    if (previous === undefined) {
      if (q.choice !== 0 && q.choice !== 1) throw Error("answer");
      followUps.set(r.id, q.choice);
      r.question = { id: crypto.randomUUID(), sent: false };
      update();
      return { status: "submitted" };
    }
    if (typeof q.choice !== "string" || !q.choice.trim()) throw Error("answer");
    followUps.delete(r.id);
    r.working = r.waiting = false;
    delete r.question;
    r.rows.push(
      row("tool", msg("ask  完成"), 0),
      row(
        "assistant",
        (previous === 0 ? msg("已选择手机。") : msg("已选择 iPad。")) +
          msg("重点检查「") +
          q.choice.trim().slice(0, 128) +
          msg("」。\n\n输入 /preview 可以核对示例表格。"),
        0,
      ),
    );
    update();
    return { status: "submitted" };
  }
  throw Error("unavailable");
}
const timers = new Map<string, number>();
function simulate(s: Room, q: Extract<Send, { op: "send" }>) {
  clearTimeout(timers.get(s.id));
  s.notice = "";
  s.saved = null;
  s.working = true;
  delete s.asks;
  s.progress = { start: Date.now(), steps: 0 };
  s.stream = "";
  s.pending = s.queue && !s.queue.paused ? s.queue.items[0] : null;
  s.rows.push(row("phone", q.text, 0));
  const diagrams = /^(图表示例|diagram example)$/i.test(q.text.trim());
  const long = /^(长回复示例|long reply example)$/i.test(q.text.trim()) ? longExample() : undefined;
  const answer = long
    ? long.text
    : diagrams
      ? diagramExample()
      : /重复|duplicate/i.test(q.text)
        ? msg("模拟复核完成。编号没有重复，仍有两项日期需要补齐。")
        : q.action === "steer"
          ? msg("已按这条补充调整当前步骤。演示不会操作真实文件。")
          : msg("已收到「") + q.text.slice(0, 55) + msg("」。\n\n这是本地演示回复，未向 Mac 发送指令。");
  const letters = Array.from(answer);
  const step = long ? 640 : diagrams ? 32 : 2;
  let n = 0;
  const plan = [msg("读取样本"), msg("整理异常清单"), msg("核对结果")];
  function reach(k: number) {
    s.now = { step: { n: k, of: plan.length, text: plan[k - 1] } };
    s.backgroundWork = k === 2 ? [msg("查找重复记录")] : undefined;
  }
  reach(1);
  function tick() {
    reach(n < letters.length * 0.7 ? 2 : 3);
    s.stream = letters.slice(0, n).join("");
    n += step;
    if (n > letters.length + step - 1) {
      s.rows.push(long ?? row("assistant", answer, 0));
      s.stream = "";
      s.working = false;
      delete s.progress;
      delete s.now;
      delete s.backgroundWork;
      advance(s);
    } else timers.set(s.id, window.setTimeout(tick, 110));
    update();
  }
  timers.set(s.id, window.setTimeout(tick, 1050));
  update();
}
const mockFiles = new Map<string, string>();
async function send(q: Send): Promise<CmdReply | void> {
  if (q.op === "upload") {
    mockFiles.set(q.id, q.name);
    return {
      status: "received",
      offset: q.offset + (typeof q.data === "string" ? atob(q.data).length : q.data.length),
    };
  }
  if (q.op === "discard") {
    for (const id of q.ids) mockFiles.delete(id);
    return {};
  }
  if (q.op === "preview") {
    const entry = desktops.find((d) => d.key === q.key);
    if (!entry || entry.state !== "saved") throw Error("stale");
    return {
      entry,
      token: "offline",
      preview: [
        { role: "mac", text: msg("回到项目时，保留上次阅读的那一行。") },
        { role: "assistant", text: msg("已为列表保存滚动位置，下一步检查横竖屏切换。") },
      ],
    };
  }
  if (q.op === "park") {
    const entry = desktops.find((d) => d.key === q.key && d.windowId === q.token);
    if (!entry) throw Error("notManaged");
    entry.state = "saved";
    delete entry.windowId;
    const idx = rooms.findIndex((r) => r.info?.macKey === q.key);
    if (idx >= 0) rooms.splice(idx, 1);
    update();
    return { status: "parked" };
  }
  const s = rooms.find((r) => r.id === q.room)!;
  if (q.op === "command") {
    const c = parseLine(q.line)!;
    if (c.name === "skills") {
      return {
        status: "ok",
        directory: {
          skills: [
            "code-review",
            "code-review-tests",
            "design-review",
            "project-notes",
            "file-search",
            "impeccable",
            "team-doc",
            "team-mail",
            "team-sheets",
            "release-notes",
            "research-report",
            "work-memory",
          ],
          servers: [
            ["context7", 2],
            ["notes-demo", 3],
            ["github", 26],
            ["browser-demo", 20],
            ["shadcn", 7],
          ],
          commands: ["git", "uv", "gh", "rg", "bun"],
        },
      };
    }
    if (c.name === "mac") {
      const entry = desktops.find((i) => i.key === c.args);
      if (!entry) return {};
      let room = rooms.find((r) => r.info?.macKey === entry.key);
      if (!room) {
        room = base(crypto.randomUUID(), entry.alias, entry.state === "view");
        if (entry.state === "saved") {
          entry.windowId = crypto.randomUUID().replaceAll("-", "");
          entry.state = "live";
        }
        Object.assign(room.info!, {
          windowId: entry.windowId,
          kind: "share",
          short: entry.key,
          macKey: entry.key,
          project: entry.project,
          yolo: false,
          path: undefined,
        });
        room.rows = [
          row("mac", msg("检查上一次提交。"), -20000),
          row("assistant", msg("本地示例，改动已核对。"), -12000),
        ];
        rooms.push(room);
      }
      update();
      return { select: room.id };
    }
    if (c.name === "new" || c.name === "isolated" || c.name === "lab") {
      const id = crypto.randomUUID(),
        r = base(id, c.name === "lab" ? msg("隔离演示") : c.args || "Pocket " + id.slice(0, 4));
      r.info!.short = id.slice(0, 8);
      if (c.name === "lab") {
        r.lab = true;
        r.info!.kind = "lab";
        r.info!.model = "echo-test";
      }
      rooms.push(r);
      update();
      return { select: r.id };
    }
    if (!s) throw Error("session");
    if (c.name === "cancel") {
      if (!s.queue) throw Error("nothing");
      const [item, ...items] = s.queue.items;
      s.saved = { id: item.id, text: item.text, uncertain: false };
      setQueue(s, { revision: s.queue.revision + 1, paused: "manual", items });
      update();
      return {};
    }
    if (c.name === "close") {
      clearTimeout(timers.get(s.id));
      rooms.splice(rooms.indexOf(s), 1);
      update();
      return { select: "" };
    }
    if (c.name === "rename") {
      s.alias = c.args;
      renamed.add(s);
    }
    if (c.name === "clear") {
      s.rows = [];
      archives.delete(s.id);
      delete s.earlier;
    }
    if (c.name === "effort" && c.args) s.info!.effort = c.args;
    if (c.name === "ls" || c.name === "read") {
      if (s.info?.kind !== "workspace") throw Error("host");
      const sample: Record<string, string> = {
        "/ls": "src/\ntests/\nREADME.md",
        "/ls src": "viewport.ts",
        "/ls tests": "draft.test.ts",
        "/read src/viewport.ts":
          "export function viewportHeight(visible: number, layout: number) {\n  return Math.min(visible, layout);\n}",
        "/read tests/draft.test.ts": "expect(input).toHaveValue(draft);",
        "/read README.md": msg("# 离线演示\n\n这里仅展示样例文件。"),
      };
      const text = sample[q.line.trim()];
      if (!text) throw Error("path");
      s.rows.push({ ...row("command", q.line, 0), receipt: q.tx }, row("output", text, 0));
      update();
      return { status: "ok" };
    }
    const demo: Record<string, string> = {
      session: s.alias + "  #" + s.info!.short + msg(" · 离线演示"),
      model: s.info!.model + msg(" · 离线样本"),
      tools: "ls   read   write   edit   grep   bash",
      context: msg("18,420 / 922,000 tokens · 演示值"),
      effort: s.info!.effort || "—",
      rename: msg("演示会话已改名。"),
      clear: msg("演示消息已清空。"),
    };
    s.rows.push(
      { id: crypto.randomUUID(), role: "command", text: q.line, at: Date.now() },
      {
        id: crypto.randomUUID(),
        role: "output",
        text: demo[c.name] || msg("离线演示中不可执行此操作。"),
        at: Date.now(),
      },
    );
    update();
    return {};
  }
  if (q.review) {
    if (s.working || s.queue || s.waiting) throw Error("busy");
    simulate(s, q);
    update();
    return { status: "received" };
  }
  if (q.materials) {
    const names = useDemoMaterials(q.materials);
    simulate(s, { ...q, text: (q.text || msg("请查看附件。")) + msg("\n附件  ") + names });
    return { status: "received" };
  }
  if (q.files?.length) {
    const names = q.files.map((id) => mockFiles.get(id)).join(isEnglish() ? ", " : "、");
    for (const id of q.files) mockFiles.delete(id);
    simulate(s, { ...q, text: (q.text || msg("请查看附件。")) + msg("\n附件  ") + names });
    return { status: "received" };
  }
  if (q.action === "stop") {
    clearTimeout(timers.get(s.id));
    s.stream = "";
    s.working = false;
    s.notice = msg("本轮演示已停止。");
    followUps.delete(s.id);
    s.waiting = false;
    delete s.question;
    if (s.queue?.items.length === 1) {
      const p = s.queue.items[0];
      s.saved = { id: p.id, text: p.text, uncertain: false };
      delete s.queue;
    } else if (s.queue) {
      s.queue = { ...s.queue, paused: "stopped", revision: s.queue.revision + 1 };
    }
    delete s.progress;
    delete s.now;
    delete s.backgroundWork;
    s.pending = null;
  } else if ((s.working || s.queue) && q.action === "followUp") {
    const queue = s.queue ?? { revision: 0, items: [] };
    if (queue.items.length >= maxHeld) throw Error("queueFull");
    setQueue(s, {
      ...queue,
      revision: queue.revision + 1,
      items: [
        ...queue.items,
        { text: q.text, id: q.tx, at: Date.now(), action: "followUp", status: "queued" },
      ],
    });
  } else simulate(s, q);
  update();
}
update();
// Deep links used by the terminal walkthrough preserve the sample conversation.
if (!["#terminal", "#diagrams", "#long-reply"].includes(location.hash)) ui.openHomeDemo();
