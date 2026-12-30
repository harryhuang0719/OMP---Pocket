// A real OMP executable in a throwaway HOME. Only its completion endpoint is simulated.
import { copyFileSync, constants, mkdirSync, mkdtempSync, rmSync, readFileSync, lstatSync } from "node:fs";
import { isolate } from "./isolation.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HOST, serviceLang, serviceShell, systemPath, type HostOS } from "../src/platform.ts";

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export async function until(fn: () => unknown, label: string, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await pause(70);
  }
  throw new Error("Timeout: " + label);
}

export const ASK_STEPS = "分步核对配置";
export const ASK_CHECK = "选择导出格式";
export const ASK_MANY = "同时复核两项";
export const ASK_TEXT = "补充项目标题";
export const PROBE = "运行 YOLO 写入测试";
export const MARKER = "omp-pocket-proof.txt";
export const PROOF = "yolo-local-proof-v1";
function answer(last: string) {
  last = last.replace(/[\s\S]*<\/system-reminder>/, "").trim();
  if (last.includes("复核合成公式")) {
    const equations = [
      "## 验算结果",
      "两个分组共 4 份样本，完成率为 $x^2$。保留价格 $20 和 $30。",
      "$$\\frac{1}{n}\\sum_{i=1}^{n}x_i = 42$$",
      "`$code$` 和 \\(\\sqrt{16}=4\\)",
      "$\\href{https://invalid.example}{blocked}$",
      "## 样本编号",
      ...Array.from({ length: 23 }, (_, i) => "- 第 " + (i + 1) + " 组"),
      "结尾定位",
    ];
    return equations.join("\n");
  }
  if (last.includes("仅用于断线验证"))
    return "正在复核异常清单。先核对样本编号，再检查缺失项，最后比对原始文件是否发生变化。完成这三步后，会在同一条会话中汇总结果。";
  if (last.includes("第二轮")) return "两台设备的消息在同一条记录里。你可以在 Mac 继续。";
  if (last.includes("汇报") || last.includes("进度"))
    return "已核对 8 份样本，其中 2 份缺少日期。\n\n接下来可以整理异常清单，保留原始文件。";
  if (last.includes("清单"))
    return "异常清单已整理好。\n\n• 样本 A03 缺少日期\n• 样本 A07 缺少日期\n\n原文件未修改。";
  return "已收到这条消息。这里运行的是本机测试模型。";
}
function plain(p: unknown) {
  if (typeof p === "string") return p;
  return Array.isArray(p)
    ? p
        .filter((b) => b?.type === "text")
        .map((b) => b.text)
        .join("")
    : "";
}

// The fixture OMP's whole environment. Only localhost bypasses the unreachable proxy.
export function fixtureEnv(
  home: string,
  agent: string,
  key: string,
  os: HostOS = HOST,
): Record<string, string> {
  return {
    PATH: systemPath(os),
    HOME: home,
    TMPDIR: home,
    USER: "pocket",
    LOGNAME: "pocket",
    SHELL: serviceShell(os),
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LANG: serviceLang(os),
    OMP_SKIP_SETUP: "1",
    PI_CODING_AGENT_DIR: agent,
    PI_CONFIG_DIR: ".omp",
    OMP_DAEMON_IDLE_GRACE_MS: "300",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
    PI_NO_DESKTOP_NOTIFY: "1",
    PI_PYTHON_SKIP_CHECK: "1",
    DO_NOT_TRACK: "1",
    OMP_POCKET_FAKE_KEY: key,
  };
}
export async function launchFixture(
  relay: string,
  access: "view" | "control" = "control",
  startup = true,
  approval: "yolo" | "always-ask" = "yolo",
  homePicker = false,
  taskTrial = false,
) {
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(relay)) throw new Error("Local relay required");
  const source = Bun.which("omp");
  if (!source) throw new Error("需要本机 omp");
  const home = mkdtempSync(join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "opk-"));
  const binary = join(home, "omp");
  copyFileSync(source, binary, constants.COPYFILE_FICLONE);
  const cwd = join(home, "work");
  const agent = join(home, ".omp/agent");
  mkdirSync(cwd, { mode: 0o700 });
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  const requests: string[][] = [];
  const imageCounts: number[] = [];
  let wanted = "";
  function proof() {
    if (!wanted) return null;
    try {
      const file = join(cwd, MARKER);
      const info = lstatSync(file);
      if (info.isFile() && info.size < 120 && readFileSync(file, "utf8").trim() === wanted)
        return wanted.slice(-6);
    } catch {
      /* No output yet. */
    }
    return null;
  }
  const localKey = crypto.randomUUID();
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 2 * 1024 * 1024,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.headers.get("origin") || req.headers.get("authorization") !== "Bearer " + localKey)
        return new Response(null, { status: 403 });
      if (path === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "echo-test", object: "model", owned_by: "local" }],
        });
      if (path !== "/v1/chat/completions" || req.method !== "POST") return new Response("", { status: 404 });
      const body = (await req.json()) as any;
      const messages = body.messages
        .filter((m: any) => m.role === "user" || m.role === "assistant")
        .map((m: any) => plain(m.content));
      requests.push(messages);
      const lastHuman = body.messages.findLast((m: any) => m.role === "user");
      imageCounts.push(
        Array.isArray(lastHuman?.content)
          ? lastHuman.content.filter(
              (part: any) => part.type === "image_url" && part.image_url?.url?.startsWith("data:image/"),
            ).length
          : 0,
      );
      if (requests.length > 32) requests.shift();
      const last = body.messages.at(-1);
      const toolResult = last?.role === "tool";
      const write = last?.role === "user" && plain(last.content).trim().split("\n").at(-1) === PROBE;
      const currentText = messages.at(-1) ?? "";
      const question =
        last?.role === "user" &&
        [ASK_CHECK, ASK_TEXT, ASK_MANY, ASK_STEPS].some((name) => currentText.includes(name));
      const asked =
        toolResult &&
        messages.some((v: string) =>
          [ASK_CHECK, ASK_TEXT, ASK_MANY, ASK_STEPS].some((name) => v.includes(name)),
        );
      const saved = messages
        .slice(0, -1)
        .reverse()
        .map((x: string) => x.match(/记住代号[ ：:]*([a-zA-Z0-9_-]{1,20})[。.]?$/)?.[1])
        .find(Boolean);
      const text = taskTrial
        ? toolResult
          ? "Waiting for two checks."
          : "Both rows checked."
        : asked
          ? /(?:大屏测试|MobileQA)/.test(plain(last.content)) &&
            /csv|表格/.test(plain(last.content)) &&
            /landscape|横屏/.test(plain(last.content))
            ? "三步回答已确认"
            : /(?:date|日期)/.test(plain(last.content)) && /(?:name|名称)/.test(plain(last.content))
              ? "两个选项已收到"
              : plain(last.content).includes("csv") || plain(last.content).includes("表格")
                ? "收到选择：表格"
                : plain(last.content).includes("复核稿")
                  ? "收到标题：复核稿"
                  : "收到其他答案"
          : toolResult
            ? proof()
              ? "Mac 已自动写入测试文件，无需审批。"
              : "工具已返回，暂未核实文件。"
            : currentText.includes("代号是什么")
              ? saved
                ? "这条会话里记录的代号是 " + saved + "。"
                : "还没收到代号。试试发「记住代号 A17」。"
              : /记住代号[ ：:]*([a-zA-Z0-9_-]{1,20})[。.]?$/.test(currentText)
                ? "已记录。接下来可以问我「代号是什么」。"
                : answer(currentText);
      const id = "chatcmpl-" + crypto.randomUUID();
      const created = Math.floor(Date.now() / 1000);
      const base = { id, created, model: "echo-test" };
      if (!body.stream)
        return Response.json({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        });
      const stream = new ReadableStream({
        async start(controller) {
          const put = (delta: object, finish_reason: string | null = null) => {
            const frame = {
              ...base,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta, finish_reason }],
            };
            controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(frame) + "\n\n"));
          };
          try {
            put({ role: "assistant", content: "" });
            if (taskTrial && requests.length === 1 && currentText.includes("POCKET_ROLE_TRIAL")) {
              const args = {
                context: "Local QA only. Return READY. Do not use any tools.",
                i: "Check two constant strings",
                wake: "all",
                tasks: [
                  { task: "Confirm sample row A03", solutionSpace: "read-only sample", agent: "scout" },
                  { task: "Check sample row A07", solutionSpace: "read-only sample", agent: "reviewer" },
                ],
              };
              put({
                tool_calls: [
                  {
                    index: 0,
                    id: "call_" + crypto.randomUUID().replaceAll("-", ""),
                    type: "function",
                    function: { name: "task", arguments: JSON.stringify(args) },
                  },
                ],
              });
              put({}, "tool_calls");
            } else if (question) {
              const html = currentText.includes(ASK_STEPS)
                ? '<form><fieldset><legend>选择输出类型</legend><label><input type="radio" name="export" value="plain">文字</label><label><input type="radio" name="export" value="csv">表格</label></fieldset><label>输入报告标题<input name="report" type="text" required></label><fieldset><legend>选择页面方向</legend><label><input type="radio" name="direction" value="portrait">竖屏</label><label><input type="radio" name="direction" value="landscape">横屏</label></fieldset></form>'
                : currentText.includes(ASK_MANY)
                  ? '<form><fieldset><legend>选择要核对的内容</legend><label><input type="checkbox" name="checks" value="name">名称</label><label><input type="checkbox" name="checks" value="date">日期</label></fieldset></form>'
                  : currentText.includes(ASK_TEXT)
                    ? '<form><label>项目标题<input name="title" type="text" required></label></form>'
                    : '<form><fieldset><legend>请选择导出格式</legend><label><input type="radio" name="format" value="pdf">文档</label><label><input type="radio" name="format" value="csv">表格</label></fieldset></form>';
              put({
                tool_calls: [
                  {
                    index: 0,
                    id: "call_" + crypto.randomUUID().replaceAll("-", ""),
                    type: "function",
                    function: { name: "ask", arguments: JSON.stringify({ html, i: "确认合成测试内容" }) },
                  },
                ],
              });
              put({}, "tool_calls");
            } else if (write) {
              wanted = PROOF + "-" + crypto.randomUUID().slice(0, 6).toUpperCase();
              const args = { path: MARKER, content: wanted + "\n", i: "写入本地测试回执" };
              put({
                tool_calls: [
                  {
                    index: 0,
                    id: "call_" + crypto.randomUUID().replaceAll("-", ""),
                    type: "function",
                    function: { name: "write", arguments: JSON.stringify(args) },
                  },
                ],
              });
              put({}, "tool_calls");
            } else {
              for (const chunk of text.match(/.{1,4}/gsu) ?? []) {
                await pause(
                  text.startsWith("正在复核异常清单") ? 260 : text.startsWith("## 验算结果") ? 14 : 80,
                );
                put({ content: chunk });
              }
              put({}, "stop");
            }
            controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            controller.close();
          } catch {
            /* Cancelled locally. */
          }
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      });
    },
  });
  const env = fixtureEnv(home, agent, localKey);
  await Bun.write(
    join(agent, "models.yml"),
    JSON.stringify({
      providers: {
        pocketlocal: {
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:" + fake.port + "/v1",
          apiKey: "OMP_POCKET_FAKE_KEY",
          authHeader: true,
          models: [
            {
              id: "echo-test",
              name: "Echo Test",
              reasoning: false,
              input: ["text", "image"],
              contextWindow: 65536,
              maxTokens: 2048,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );
  await Bun.write(
    join(agent, "config.yml"),
    JSON.stringify({
      startup: { quiet: true, setupWizard: false, changelogMode: "hidden" },
      update: { auto: false },
      collab: { autoStart: startup ? access : "off", relayUrl: relay, displayName: "Mac" },
      spelling: { autocomplete: "off" },
      composer: { predictions: false },
      autoResume: false,
      memory: { backend: "off" },
      tools: { approvalMode: approval },
    }),
  );
  let output = "";
  const decoder = new TextDecoder();
  const term = new Bun.Terminal({
    rows: 34,
    cols: 115,
    data(_term, bytes) {
      output = (output + decoder.decode(bytes, { stream: true })).slice(-80000);
    },
  });
  const flags = [
    "--model",
    "pocketlocal/echo-test",
    "--no-tools",
    "--tools",
    taskTrial ? "task" : "write,ask",
    "--no-extensions",
    "--no-skills",
    "--no-rules",
    "--no-context-files",
    "--no-lsp",
    "--no-title",
    "--offline",
    "--no-judge",
    "--no-spotlight",
    "--motion",
    "none",
    "--approval-mode",
    approval,
  ];
  const command = isolate(home, binary, [fake.port!, Number(new URL(relay).port)]);
  if (homePicker) {
    env.HOME = join(home, "user");
    env.TMPDIR = join(home, "transient");
    mkdirSync(env.HOME, { mode: 0o700 });
    mkdirSync(env.TMPDIR, { mode: 0o700 });
    mkdirSync(join(env.HOME, "tmp"), { mode: 0o700 });
  }
  const start = (...more: string[]) =>
    Bun.spawn([...command, ...flags, ...more], {
      cwd: homePicker ? join(env.HOME, "tmp") : cwd,
      env,
      terminal: term,
    });
  let child = start();
  let closed = false;
  return {
    home: env.HOME,
    cwd,
    agent,
    env,
    binary,
    get child() {
      return child;
    },
    // The owner closes this window with `signal`. Later OMP opens the same session again.
    async quit(signal: NodeJS.Signals) {
      child.kill(signal);
      await child.exited;
    },
    reopen(session: string) {
      child = start("--resume", session);
    },
    imageCounts,
    requests,
    proof,
    // Never dump a terminal buffer: a /collab QR, links or other capabilities could be in it.
    key(text: string) {
      term.write(text);
    },
    clearOutput() {
      output = "";
    },
    saw(word: string) {
      return Bun.stripANSI(output).includes(word);
    },
    async type(line: string) {
      if (closed || term.closed) throw new Error("test terminal closed");
      term.write(line);
      await pause(135);
      term.write("\r");
    },
    async close() {
      if (closed) return;
      closed = true;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await Promise.race([child.exited, pause(2000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await child.exited;
      if (!term.closed) term.close();
      fake.stop(true);
      await pause(1200);
      rmSync(home, { recursive: true, force: true });
    },
  };
}
