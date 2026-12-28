// Does this OMP still say what Pocket expects to hear? OMP ships several versions a week, and a
// renamed field raises no error: the phone just stays at "running". So start the real program in a
// throwaway HOME, answer it from a script instead of a model, and ask Pocket's own code what the
// phone would show. No account, no network, none of the owner's files.
// A person runs it before a release or before moving to a new OMP. It takes 800 MB for half a
// minute, so nothing starts it in the background.
//
//   bun run omp:check [path to omp] [--record tests/omp-frames.txt]
import { chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliText } from "../src/cli-language.ts";
import { makeBridge, selectHost, type Client, type Host } from "../src/collab.ts";
import { ompVersion } from "../src/health.ts";
import { checkLease, createProjectJournal } from "../src/native-picker.ts";
import { RPC } from "../src/rpc.ts";
import type { Session } from "../src/session.ts";
import { profile } from "../src/skills.ts";
import { UsageProvider } from "../src/usage-provider.ts";
import { fixtureEnv, pause, until } from "./fixture.ts";
import { isolate } from "./isolation.ts";

// What stops being reliable on the phone when a check fails. Shown as is, so no field names here.
const AREAS = {
  connect: ["连接和新建会话", "connecting and new sessions"],
  messages: ["收发消息", "sending and receiving"],
  steps: ["进度内容", "progress details"],
  questions: ["回答提问", "answering questions"],
  running: ["运行状态", "running status"],
  lists: ["技能和用量", "skills and usage"],
  workspace: ["隔离工作区", "isolated workspaces"],
} as const;
type Area = keyof typeof AREAS;
type Result = { id: string; area: readonly [string, string]; ok: boolean; ms: number; note: string };
type Report = { omp: string; checks: Result[] };

type Call = { tool: string; args: object };
type Step = string | Call | { status: number };
const call = (tool: string, args: object): Call => ({ tool, args: { i: "核对样本文件", ...args } });
const input = (value = "") =>
  call("ask", { html: `<form><label>报告标题<input name="t" type="text" value="${value}"></label></form>` });
const LATER = "转入后台，完成后汇报。",
  DONE = "后台命令已完成。";
// What the scripted model does after "CHECK:<name>", one step per request.
const script: Record<string, Step[]> = {
  reply: ["收到。"],
  steer: ["已按插话调整。", DONE],
  todo: [
    call("todo", { op: "init", list: [{ phase: "核对", items: ["核对样本", "整理清单"] }] }),
    call("bash", { command: "true" }),
    call("todo", { op: "done", phase: "核对" }), // An open item makes OMP start another turn by itself.
    "清单已建好。",
  ],
  choice: [
    call("ask", {
      html: `<form><p>两种格式都保留原文件。</p><fieldset><legend>导出成哪种格式</legend>
<label><input type="radio" name="f" value="pdf">文档</label>
<label><input type="radio" name="f" value="csv" checked>表格 — 推荐，方便筛选</label></fieldset></form>`,
    }),
    "已按表格导出。",
  ],
  text: [input(), "标题已收到。"],
  suggested: [input("季度复核"), "标题已收到。"],
  failed: [{ status: 400 }],
  long: [call("bash", { command: "sleep 4" })],
  shell: [call("bash", { command: "sleep 2 &" }), LATER, DONE],
  // OMP moves a command to the background one second before its limit. A limit of 2 saves the usual minute.
  promoted: [call("bash", { command: "sleep 1.8", timeout: 2 }), LATER, DONE],
  cell: [call("eval", { language: "js", code: "await Bun.sleep(1800)", timeout: 2 }), LATER, DONE],
  lost: [call("bash", { command: "sleep 60", timeout: 2 }), LATER],
  wait: [call("bash", { command: "sleep 1.8", timeout: 2 }), call("wait", {}), "等到结果了。"],
};
const words = (content: any): string =>
  typeof content === "string" ? content : (content ?? []).map((part: any) => part.text ?? "").join("");
function nextStep(messages: any[]): Step {
  const at = messages.findLastIndex((m) => m.role === "user" && /CHECK:\w+/.test(words(m.content)));
  const steps = script[/CHECK:(\w+)/.exec(words(messages[at]?.content))?.[1] ?? ""] ?? ["收到。"];
  return steps[Math.min(messages.slice(at).filter((m) => m.role === "assistant").length, steps.length - 1)];
}
function model(key: string) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.headers.get("authorization") !== "Bearer " + key) return new Response(null, { status: 403 });
      if (path === "/v1/models")
        return Response.json({ object: "list", data: [{ id: "m", object: "model" }] });
      if (path !== "/v1/chat/completions") return new Response(null, { status: 404 });
      const step = nextStep(((await req.json()) as any).messages);
      if (typeof step === "object" && "status" in step)
        return Response.json({ error: { message: "check" } }, { status: step.status });
      const run = typeof step === "object" && {
        index: 0,
        id: "call_" + crypto.randomUUID().replaceAll("-", ""),
        type: "function",
        function: { name: step.tool, arguments: JSON.stringify(step.args) },
      };
      const send = (delta: object, finish_reason: string | null = null) =>
        "data: " +
        JSON.stringify({
          id: "c",
          created: 1,
          model: "m",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n";
      const body =
        send({ role: "assistant", content: run ? "" : step, ...(run ? { tool_calls: [run] } : {}) }) +
        send({}, run ? "tool_calls" : "stop");
      return new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    },
  });
}
// Just enough of an MCP server to be listed. $1 is the number of tools.
const MCP = String.raw`#!/bin/sh
tools=$(i=0; while [ $i -lt $1 ]; do [ $i -gt 0 ] && printf ,; printf '{"name":"tool_%s","description":"check","inputSchema":{"type":"object"}}' $i; i=$((i+1)); done)
while read -r line; do
  id=$(printf %s "$line" | sed -nE 's/.*"id":("[^"]*"|[0-9]+).*/\1/p')
  case "$line" in
    *'"initialize"'*) r='{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"check","version":"1"}}' ;;
    *'"tools/list"'*) r="{\"tools\":[$tools]}" ;;
    *) r='{}' ;;
  esac
  [ -n "$id" ] && printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$r"
done
`;

async function checkOmp(source: string, record?: (name: string, frame: any) => void): Promise<Report> {
  // src/staging.ts knows this place and name, in case the check itself is killed.
  const home = mkdtempSync((process.platform === "darwin" ? "/private" : "") + "/tmp/opk-check");
  const agent = join(home, ".omp/agent"),
    work = join(home, "work"),
    program = join(home, "omp"),
    binary = join(home, "omp-check");
  const key = crypto.randomUUID(),
    fake = model(key),
    bridge = makeBridge(),
    env = fixtureEnv(home, agent, key),
    client: Client = { binary, cwd: work, env };
  const report: Report = { omp: "", checks: [] };
  const windows: { child: Bun.Subprocess; term: Bun.Terminal }[] = [];
  // The folder holds 140 MB. Stopping the check half way must not leave it behind.
  const clear = () => {
    for (const { child } of windows) child.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  };
  process.once("exit", clear);
  const need = (ok: unknown, note: string) => {
    if (!ok) throw new Error(note);
  };
  async function check(area: Area, id: string, run: () => Promise<string | void>) {
    const began = performance.now();
    const add = (ok: boolean, note: string) =>
      report.checks.push({ id, area: AREAS[area], ok, ms: Math.round(performance.now() - began), note });
    await run().then(
      (note) => add(true, note ?? ""),
      (error) => add(false, String(error?.message ?? error).slice(0, 160)),
    );
  }
  function open(...args: string[]) {
    const term = new Bun.Terminal({ rows: 34, cols: 115, data() {} });
    const flags = "extensions skills rules context-files lsp title judge spotlight".split(" ");
    const child = Bun.spawn(
      [
        binary,
        "--model",
        "local/m",
        "--offline",
        "--motion",
        "none",
        ...flags.map((f) => "--no-" + f),
        ...args,
      ],
      { cwd: work, env, terminal: term },
    );
    windows.push({ child, term });
    return { child, term };
  }
  // Take a window over exactly as the phone's list does, then keep what the phone would show at each stop.
  let doing = "connect",
    quiet = true, // OMP's own word that nothing is left to do, independent of Pocket's view.
    stops: { releasable: boolean }[] = [];
  const events: any[] = [];
  async function takeOver(pid: number, alias: string, shared = false) {
    let host!: Host;
    await until(() => {
      try {
        return (host = selectHost(client, pid));
      } catch {}
    }, "the window is not listed");
    // A shared window was not picked from the list, so Pocket shows none of its history.
    const picked = shared ? undefined : { macKey: host.sessionId.slice(0, 13), project: "check" };
    const room = bridge.grant(client, host, "control", alias, false, picked) as Session;
    const receive = room.receive.bind(room);
    room.receive = (frame) => {
      record?.(doing, frame);
      receive(frame);
      if (frame.t !== "event") return;
      const event = frame.event as any;
      events.push(event);
      if (event.type === "agent_start") quiet = false;
      if (event.type !== "agent_end") return;
      quiet = event.isTerminal !== false;
      stops.push({ releasable: room.closable });
    };
    await until(() => room.live, "the window does not answer", 6000);
    return { room, host };
  }
  try {
    for (const dir of [agent, work]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(source, program, constants.COPYFILE_FICLONE);
    const boxed = isolate(home, program, [fake.port!, Number(new URL(bridge.relay).port)]);
    writeFileSync(binary, "#!/bin/sh\nexec " + boxed.map((a) => "'" + a + "'").join(" ") + ' "$@"\n');
    chmodSync(binary, 0o700);
    const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const local = {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:" + fake.port + "/v1",
      apiKey: "OMP_POCKET_FAKE_KEY",
      authHeader: true,
      models: [{ id: "m", name: "M", input: ["text"], contextWindow: 65536, maxTokens: 2048, cost }],
    };
    writeFileSync(join(agent, "models.yml"), JSON.stringify({ providers: { local } }));
    writeFileSync(
      join(agent, "config.yml"),
      JSON.stringify({
        startup: { quiet: true, setupWizard: false, changelogMode: "hidden" },
        update: { auto: false },
        collab: { autoStart: "control", relayUrl: bridge.relay, displayName: "Mac" },
        autoResume: false,
        memory: { backend: "off" },
        tools: { approvalMode: "yolo" },
      }),
    );
    // The first start of a new copy takes seconds, because macOS reads all of it. Get that over with.
    await Bun.spawn([binary, "--version"], { cwd: work, env, stdin: "ignore", stdout: "ignore" }).exited;
    await check("connect", "version", async () => {
      report.omp = await ompVersion(client);
      need(report.omp, "omp --version");
    });
    const first = open("--no-tools", "--tools", "bash,eval,wait,todo,ask");
    let room!: Session,
      host!: Host,
      joined = 1;
    await check("connect", "take over", async () => {
      await until(() => bridge.pending() > 0, "OMP does not connect", 25000);
      ({ room, host } = await takeOver(first.child.pid, "核对"));
    });
    // Several checks end with the same words. Only what came after the request counts.
    let since = 0;
    const said = (text: string) =>
      room.snapshot().rows.some((r) => r.role === "assistant" && r.at >= since && r.text === text);
    const reply = (text: string) => until(() => said(text), "the reply never arrives", 9000);
    const idle = () => until(() => room.closable, "the phone keeps showing it as running", 4000);
    async function say(name: string, action: "followUp" | "steer" = "followUp") {
      const tx = crypto.randomUUID();
      doing = name;
      stops = [];
      events.length = 0;
      since = Date.now();
      room.send(tx, action, "CHECK:" + name);
      await until(() => room.receiptFor(tx) === "observed", "a sent message is not confirmed", 6000);
    }
    async function asked() {
      await until(() => room.snapshot().question, "the phone has no question to answer", 5000);
      return room.readQuestion(room.snapshot().question!.id);
    }
    async function rejoin(shared = false) {
      room.close();
      ({ room } = await takeOver(first.child.pid, "核对" + ++joined, shared));
    }
    // One that fails must not spoil the next: wait for OMP itself, then start again from what it says.
    async function turn(area: Area, id: string, run: () => Promise<string | void>) {
      if (!room) return;
      await check(area, id, run);
      await until(() => quiet, "", 9000).catch(() => {});
      if (!report.checks.at(-1)!.ok) await rejoin().catch(() => {});
    }
    await turn("messages", "reply", async () => {
      await say("reply");
      await reply("收到。");
      await idle();
    });
    await turn("steps", "progress", async () => {
      await say("todo");
      await reply("清单已建好。");
      const start = events.find((e) => e.type === "tool_execution_start" && e.toolName === "bash");
      need(start?.intent === "核对样本文件", "a tool call carries no intent");
      const list = events.find((e) => e.type === "tool_execution_end" && e.toolName === "todo");
      const items = list?.result?.details?.phases?.flatMap((phase: any) => phase.tasks) ?? [];
      const current = items.filter((item: any) => item.status === "in_progress");
      need(current.length === 1 && current[0].content === "核对样本", "the todo list has no current item");
      await idle();
    });
    await turn("questions", "choice", async () => {
      await say("choice");
      const q = await asked();
      const at = q.kind === "select" ? q.choices.findIndex((c) => c.label.startsWith("表格")) : -1;
      need(at >= 0, "the options are missing");
      room.reply(q.id, at);
      await reply("已按表格导出。");
    });
    await turn("questions", "text", async () => {
      await say("text");
      room.reply((await asked()).id, "复核稿");
      await reply("标题已收到。");
    });
    await turn("questions", "suggested", async () => {
      // Pocket leaves a prefilled field to the computer on purpose, but it must show that OMP waits.
      await say("suggested");
      await until(() => room.snapshot().waiting, "the phone does not show that OMP is waiting", 5000);
      const offered = !!room.snapshot().question;
      first.term.write("\r");
      await until(() => !room.snapshot().waiting, "the question never closes", 4000);
      return offered ? "answerable on the phone" : "left to the computer";
    });
    await turn("running", "failed", async () => {
      await say("failed");
      await until(() => stops.length, "the turn does not end", 8000);
      need(room.taskState.result === "failed", "a failed turn looks finished");
      await idle();
    });
    await turn("running", "interrupt", async () => {
      // A message sent during a command moves that command to the background.
      await say("long");
      await until(() => room.snapshot().tool, "the phone shows no running tool", 5000);
      await say("steer", "steer");
      await reply("已按插话调整。");
      await until(() => stops.length, "the turn does not end", 3000);
      need(!stops[0].releasable, "a command still runs, the phone says finished");
      for (const shared of [true, false]) {
        doing = shared ? "shared" : "rejoin";
        await rejoin(shared);
        const what = shared ? "a shared window" : "a window picked from the list";
        need(!room.closable, "after reconnecting to " + what + ", the phone forgets the running command");
      }
      await reply(DONE);
      await idle();
    });
    // OMP calls a turn with a "&" command finished at once, so that one comes last.
    for (const [id, what] of [
      ["promoted", "a long command"],
      ["cell", "a long eval cell"],
      ["wait", ""],
      ["shell", "a command started with &"],
    ])
      await turn("running", id, async () => {
        await say(id);
        await until(() => stops.length, "the turn does not end", 6000);
        if (what) need(!stops[0].releasable, what + " still runs, the phone says finished");
        await reply(what ? DONE : "等到结果了。");
        await idle();
      });
    if (room)
      await check("connect", "lease", async () => {
        await checkLease(crypto.randomUUID(), client);
        const held = await checkLease(host.sessionId, client).then(
          () => false,
          () => true,
        );
        need(held, "a session open on the computer is offered as free");
      });
    if (room)
      await check("running", "restart", async () => {
        // A command that dies with OMP never reports back. The history still says that it started.
        await say("lost");
        await until(() => stops.length, "the turn does not end", 6000);
        room.close();
        first.child.kill("SIGKILL");
        await first.child.exited;
        doing = "restart";
        const again = open("--resume", host.sessionId);
        ({ room } = await takeOver(again.child.pid, "重开"));
        await idle();
        again.child.kill("SIGTERM");
      });
    first.child.kill("SIGTERM");
    await check("connect", "new session", async () => {
      // Pocket writes the header of a new session itself. OMP has to accept it and keep its ID.
      const journal = createProjectJournal({ home, agent }, work, "手机新建");
      doing = "new";
      const second = open("--resume", journal.path);
      const next = await takeOver(second.child.pid, "新会话");
      second.child.kill("SIGTERM");
      need(next.host.sessionId === journal.item.id, "OMP opens another session");
    });
    await check("connect", "config", async () => {
      const ask = Bun.spawn([binary, "config", "get", "collab.autoStart", "--json"], { cwd: work, env });
      need(JSON.parse(await new Response(ask.stdout).text()).value === "control", "config get --json");
    });
    await check("lists", "usage", async () => {
      need((await new UsageProvider(client).read(true)).state !== "unavailable", "usage --json");
    });
    await check("lists", "skills and MCP", async () => {
      const skill = join(agent, "skills/check-one");
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), "---\nname: check-one\ndescription: Check\n---\nCheck\n");
      writeFileSync(join(home, "mcp.sh"), MCP, { mode: 0o700 });
      // A hyphenated name broke 1.0.0, a server with 20 tools 1.4.x. Above 12 servers OMP lists them differently.
      const sizes: [string, number][] = [["big-list", 20]];
      for (let i = 1; i <= 12; i++) sizes.push(["s" + i, 2]);
      const mcpServers = Object.fromEntries(
        sizes.map(([name, n]) => [
          name,
          { command: "/bin/sh", args: [join(home, "mcp.sh"), String(n), name] },
        ]),
      );
      writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers }));
      const found = await profile(client);
      rmSync(join(agent, "mcp.json"));
      need(found.skills.includes("check-one"), "a skill is missing");
      for (const [name, n] of sizes)
        need(
          found.servers.some(([id, count]) => id === name && count === n),
          name + " is not listed with its " + n + " tools",
        );
    });
    await check("workspace", "workspace", async () => {
      const [directory, store] = [join(home, "box"), join(home, "store")];
      for (const dir of [directory, store]) mkdirSync(dir, { mode: 0o700 });
      const box = await RPC.start({
        directory,
        store,
        sessionId: crypto.randomUUID(),
        alias: "隔离",
        short: "abcd1234",
        model: "local/m",
        onChange() {},
        onClose() {},
        fixture: { binary, env },
      });
      try {
        box.session.send(crypto.randomUUID(), "followUp", "CHECK:reply");
        const seen = () => box.session.snapshot().rows.some((r) => r.text === "收到。");
        await until(seen, "the reply never arrives", 9000);
      } finally {
        await box.finish();
      }
    });
  } finally {
    bridge.close();
    for (const { child, term } of windows) {
      if (child.exitCode === null) child.kill("SIGTERM");
      await Promise.race([child.exited, pause(3000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await child.exited;
      if (!term.closed) term.close();
    }
    fake.stop(true);
    await pause(600);
    clear();
    process.off("exit", clear);
  }
  return report;
}

export function verdict({ omp, checks }: Report) {
  const failed = checks.filter((c) => !c.ok);
  const sum = "OMP " + omp + "  " + (checks.length - failed.length) + "/" + checks.length;
  if (!failed.length) return sum;
  const areas = [...new Set(failed.map((c) => cliText(...c.area)))];
  return (
    sum +
    "\n" +
    cliText(
      "这个版本的 OMP 和手机端对不上：" + areas.join("、") + "。以电脑上显示的为准。",
      "This OMP version does not match Pocket: " + areas.join(", ") + ". Trust the computer for these.",
    )
  );
}

if (import.meta.main) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => process.exit(1));
  const args = process.argv.slice(2);
  const file = args.includes("--record") ? args.splice(args.indexOf("--record"), 2)[1] : undefined;
  const source = args.find((a) => !a.startsWith("--")) ?? Bun.which("omp") ?? "";
  const start = Bun.file(source).slice(0, 2);
  const head = await start.text().catch(() => "");
  // The sandbox runs a copy of this one file, so a script that starts OMP is no use.
  if (!head || head === "#!") {
    console.error(
      cliText(
        "请在命令后面写上独立版 OMP 的路径，例如 bun run omp:check ~/.local/bin/omp。",
        "Add the path of a standalone OMP, for example bun run omp:check ~/.local/bin/omp.",
      ),
    );
    process.exit(1);
  }
  const frames: [string, unknown][] = [];
  const report = await checkOmp(source, (name, frame) => frames.push([name, frame]));
  for (const c of report.checks)
    console.log(
      c.ok ? "  ok  " : "  ×   ",
      c.id.padEnd(15),
      (c.ms / 1000).toFixed(1).padStart(4) + " s ",
      c.note,
    );
  console.log(verdict(report));
  if (file) {
    // One message per line. The three keys left out are long and Pocket never reads them.
    const short = (key: string, value: unknown) => (/^(trace|history|compat)$/.test(key) ? undefined : value);
    const lines = frames.map(([name, frame]) => name + " " + JSON.stringify(frame, short));
    writeFileSync(file, ["OMP " + report.omp, ...lines, ""].join("\n"));
  }
  process.exit(report.checks.every((c) => c.ok) ? 0 : 1);
}
