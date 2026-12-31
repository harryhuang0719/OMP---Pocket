import { fixturePolicy } from "./search-policy.ts";
import { join } from "node:path";
// Browser test fixture ONLY. Fresh private Unix origin and synthetic identity, no cloud calls.
import {
  appendFileSync,
  copyFileSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { request } from "node:http";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createService } from "../src/service.ts";
import { authorize, HOST, ISSUER } from "../src/access.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { makeBridge } from "../src/collab.ts";
import { savedSessions } from "../src/mac-catalog.ts";
import { HistorySearch } from "../src/records.ts";
import { privatePanes, procStamp } from "../src/mac-windows.ts";
import { checkLease } from "../src/native-picker.ts";
import { launchFixture, until, pause } from "../scripts/fixture.ts";
import { pilotRoom } from "../scripts/pilot.ts";
import { createInterface } from "node:readline";
import { artifacts } from "./artifacts.ts";
import { makeCodexHome } from "./codex-home.ts";
import { scratchRoot } from "./scratch.mjs";
import { stopTmux } from "./tmux.ts";
const root = mkdtempSync(join(scratchRoot(), "opk-")),
  socket = root + "/preview.sock";
// Also after an error, which never comes to end().
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const id = { aud: "b".repeat(64), email: "lab-preview@example.invalid" };
const keys = await generateKeyPair("RS256"),
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "test" }] });
const token = await new SignJWT({ type: "app", email: id.email })
  .setProtectedHeader({ alg: "RS256", kid: "test" })
  .setSubject("test")
  .setIssuedAt()
  .setIssuer(ISSUER)
  .setAudience([id.aud])
  .setExpirationTime("30m")
  .sign(keys.privateKey);
const lab = pilotRoom();
const macBrowse = process.argv[2] === "desktop";
const nativeNew = process.argv[2] === "native";
const shareOnly = process.argv[2] === "share-only";
const daily = process.argv[2] === "terminal" || macBrowse || nativeNew || shareOnly;
// Paired devices and a made-up folder of Codex. No OMP is started, whatever a page asks for.
const codexOnly = process.argv[2] === "codex";
const paired = daily || codexOnly;
// Without its socket nobody could stop this one any more.
if (macBrowse || nativeNew) process.prependListener("exit", () => stopTmux(root + "/data/mac.tmux.sock"));
const fakeHost = daily ? makeBridge() : undefined;
const relayPort = macBrowse || shareOnly ? Number(new URL(fakeHost!.relay).port) : 0;
if (macBrowse || shareOnly) fakeHost!.close();
const fixture = daily
  ? await launchFixture(
      macBrowse || shareOnly ? "ws://127.0.0.1:" + relayPort : fakeHost!.relay,
      "control",
      false,
      "yolo",
      macBrowse || nativeNew,
    )
  : undefined;
const privateTest = process.argv[3] === "health" || process.argv[3] === "unlicensed";
if (nativeNew && fixture && process.argv[3] === "bare") {
  mkdirSync(fixture.agent + "/tools", { recursive: true, mode: 0o700 });
  writeFileSync(
    fixture.agent + "/tools/check.ts",
    `export default pi=>Array.from({length:26},(_,i)=>({name:"fixture_probe_"+i,label:"Example",description:"LOCAL_FIXTURE_ONLY",parameters:pi.zod.object({}),async execute(){throw Error("inventory only");}}))`,
    { mode: 0o600 },
  );
} else if (nativeNew && fixture) {
  if (privateTest) {
    const dirRoot = fixture.home + "/.config/omp-pocket";
    mkdirSync(dirRoot, { recursive: true, mode: 0o700 });
    writeFileSync(dirRoot + "/private-search.enabled", "", { mode: 0o600, flag: "wx" });
    writeFileSync(
      fixture.home + "/.config/omp-pocket/search.token",
      process.argv[3] === "health" ? "offline-test-grant" : "offline-test-revoked",
      { mode: 0o600, flag: "wx" },
    );
    const command = dirRoot + "/search-adapter";
    writeFileSync(command, await Bun.file(new URL("./mock-search.py", import.meta.url)).text(), {
      mode: 0o700,
      flag: "wx",
    });
    writeFileSync(
      fixture.agent + "/mcp.json",
      JSON.stringify({ mcpServers: { "private-search": { command, args: ["serve"] } } }),
      { mode: 0o600, flag: "wx" },
    );
  }
  const samples = [
    "sample-check",
    privateTest ? "private-search" : "project-notes",
    "code-review",
    "code-review-tests",
    "impeccable",
    "release-verification-and-third-party-review",
    "team-notes",
    "data-analysis",
    ...Array.from({ length: 40 }, (_, i) => "mock-service-" + String(i + 1).padStart(2, "0")),
  ];
  for (const name of samples) {
    const skill = fixture.agent + "/skills/" + name;
    mkdirSync(skill, { recursive: true, mode: 0o700 });
    writeFileSync(
      skill + "/SKILL.md",
      "---\nname: " + name + "\ndescription: Synthetic mobile command check.\n---\nOnly for local tests.\n",
    );
  }
}
const dev = new Devices(root);
const codex = codexOnly ? makeCodexHome(root, { live: true }) : undefined,
  codexConfig = root + "/config";
if (codex) mkdirSync(codexConfig, { mode: 0o700 });
const internal = await createService({
  lab: true,
  trial: {
    socket,
    allow: authorize(id, jwks),
    ensureRoom: codexOnly
      ? async () => {
          throw Error("no OMP here");
        }
      : lab.ensureRoom,
    proof: lab.proof,
    terminal: fixture
      ? {
          port: relayPort,
          devices: dev,
          open: (b) =>
            new Desk(b, {
              work: fixture.home + "/Workspaces/OMP-Pocket",
              operatorRoot: fixture.home + "/.config/omp-pocket",
              searchPolicy: privateTest ? fixturePolicy : undefined,
              picker: { home: fixture.home, agent: fixture.agent },
              data: root + "/data",
              ...(macBrowse || nativeNew ? { discoverMac: true, mac: fixture } : {}),
              ...(shareOnly ? { discoverMac: false, mac: fixture } : {}),
              nativeNew: () => nativeNew,
              fixture,
              model: "pocketlocal/echo-test",
              effort: "off",
              lab: {
                start: async (b) => {
                  await lab.ensureRoom(b);
                  return lab.session!;
                },
                end: lab.close,
                reset: lab.retire,
                proof: lab.proof,
                pid: () => lab.fixture?.child.pid,
              },
            }),
        }
      : codexOnly
        ? {
            port: 0,
            devices: dev,
            open: (b) =>
              new Desk(b, { work: root + "/work", data: root + "/data", codex: { config: codexConfig } }),
          }
        : undefined,
  },
});
if (shareOnly && fixture) {
  await until(() => fixture.saw("Echo Test"), "share fixture ready");
  await pause(400);
}
if (macBrowse && fixture) {
  const outdir = fixture.home + "/tmp/Pocket-Out";
  mkdirSync(outdir, { recursive: true, mode: 0o700 });
  writeFileSync(outdir + "/本轮成果.txt", "only explicitly delivered");
  writeFileSync(fixture.home + "/tmp/不应显示.txt", "private");
  await until(() => fixture.saw("Echo Test"), "fixture loaded");
  await pause(470);
  await fixture.type("记住代号 OLD319");
  await until(() => fixture.requests.length >= 1, "saved turn");
  await pause(1150);
  await fixture.type("/rename 归档验收");
  await pause(480);
  await fixture.type("/new");
  await pause(1250);
  await fixture.type("记住代号 NOW427");
  await until(() => fixture.requests.some((r) => r.at(-1)?.includes("NOW427")), "live turn");
  await pause(1150);
  await fixture.type("/rename 当前验收");
  await pause(470);
  await fixture.type("/collab " + internal.bridge.relay);
  await until(() => internal.bridge.pending() > 0, "local active room");
}
const test = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  maxRequestBodySize: 1100 * 1024,
  idleTimeout: 40,
  async fetch(req, srv) {
    const local = "127.0.0.1:" + srv.port,
      origin = "http://" + local;
    if (
      req.headers.get("host") !== local ||
      (req.method === "POST" && req.headers.get("origin") !== origin) ||
      req.headers.has("x-forwarded-for") ||
      req.headers.has("cf-connecting-ip")
    )
      return new Response(null, { status: 403 });
    const body = await req.text();
    const path = new URL(req.url).pathname;
    const headers = {
      host: HOST,
      origin: "https://" + HOST,
      "content-type": req.headers.get("content-type") || "",
      "Cf-Access-Jwt-Assertion": token,
      ...(process.argv[3] === "reliability"
        ? { "accept-encoding": req.headers.get("accept-encoding") ?? "" }
        : {}),
    };
    return new Promise<Response>((resolve) => {
      const upstream = request(
        { socketPath: socket, path, method: req.method, headers, agent: false },
        (res) => {
          const parts: Buffer[] = [];
          res.on("data", (chunk) => parts.push(chunk));
          res.on("end", () => {
            const h: Record<string, string> = {};
            for (const name of [
              "content-type",
              "content-encoding",
              "vary",
              "content-security-policy",
              "cache-control",
              "x-content-type-options",
              "x-frame-options",
            ])
              if (res.headers[name]) h[name] = String(res.headers[name]);
            resolve(new Response(Buffer.concat(parts), { status: res.statusCode, headers: h }));
          });
        },
      );
      req.signal.addEventListener("abort", () => upstream.destroy(), { once: true });
      upstream.on("error", () => resolve(new Response(null, { status: 502 })));
      upstream.end(body);
    });
  },
});
const rl = createInterface({ input: process.stdin, terminal: false });
console.log("READY http://127.0.0.1:" + test.port + "/");
let named: { room: string; folder: string } | undefined;
let closing = false;
async function end() {
  if (closing) return;
  closing = true;
  rl.close();
  test.stop(true);
  await internal.desk?.shutdown();
  internal.close();
  if (!macBrowse && !shareOnly) fakeHost?.close();
  if (macBrowse || nativeNew) stopTmux(root + "/data/mac.tmux.sock");
  await fixture?.close();
  codex?.close();
  await lab.close();
  process.exit(0);
}
const ttl = setTimeout(() => void end(), 30 * 60 * 1000);
ttl.unref();
rl.on("close", end);
process.on("SIGTERM", end);
process.on("SIGINT", end);
const seenPanes = new Set<number>();
// Keep raw PID probes unchanged. Also track the specific child of each pane
// for the multi-window test: a Linux parent may reap it at a later point.
const seenChildren = new Map<number, { id: string; start?: string }>();
// A suite does not wait the twenty seconds in which Codex may go on by itself.
if (codex) Object.assign(internal.desk!.waits.codex!, { settleMs: 0 });
// The made-up sessions of Codex by their names, each with the turn that it is in or that it ended last.
const threads = new Map<string, { thread: string; turn: string; busy: boolean }>();
function codexStarts(name: string) {
  const now = Date.now(),
    thread = threads.get(name)?.thread ?? codex!.thread({ name, updated: now }),
    begun = { thread, turn: codex!.turn(thread, { at: now - 60_000 }), busy: true };
  threads.set(name, begun);
  return begun;
}
function codexEnds(name: string, words: string, status = "completed") {
  const at = threads.get(name),
    one = at?.busy ? at : codexStarts(name);
  one.busy = false;
  // Codex writes whole seconds. Rounded down it could have ended before Pocket looked for the first time.
  codex!.reply(one.thread, one.turn, words, { at: Date.now() + 1000, status });
}
let searchRequests = 0,
  searchAsOlder = false;
for await (const l of rl) {
  if (privateTest && fixture && ["test-grant", "test-revoke"].includes(l)) {
    writeFileSync(
      fixture.home + "/.config/omp-pocket/search.token",
      l === "test-grant" ? "offline-test-grant" : "offline-test-revoked",
      { mode: 0o600 },
    );
    internal.bridge.change();
    console.log("updated");
    continue;
  }
  if (nativeNew && fixture && (l === "intake-samples" || l === "intake-stub" || l === "intake-ready")) {
    const dir = join(
      fixture.home,
      "Library/Mobile Documents/iCloud~is~workflow~my~workflows/Documents/OMP-Pocket-Inbox",
    );
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = (await import("node:fs")).statSync(dir, { bigint: true });
    writeFileSync(
      join(root, "data/intake-v1.json"),
      JSON.stringify({ version: 1, dev: String(stat.dev), ino: String(stat.ino) }),
      { mode: 0o600 },
    );
    if (l === "intake-stub") {
      const file = join(dir, "季度更新.xlsx");
      writeFileSync(file, "", { mode: 0o600 });
      (await import("node:fs")).truncateSync(file, 38551);
      console.log("stub");
      continue;
    }
    if (l === "intake-ready") {
      const samples = join(root, "generated");
      artifacts(samples);
      copyFileSync(join(samples, "Book.xlsx"), join(dir, "季度更新.xlsx"));
      console.log("ready");
      continue;
    }
    writeFileSync(join(dir, "经营表.csv"), "年份,口径,备注\n2025,验收,待核实\n", { mode: 0o600 });
    writeFileSync(join(dir, "管理层纪要.txt"), "请确认下周会面时间。", { mode: 0o600 });
    console.log("fixture-intake");
    continue;
  }
  if (
    nativeNew &&
    fixture &&
    (l === "project-add" || l === "project-remove" || l === "project-files" || l === "project-edit")
  ) {
    const root = join(fixture.home, "Projects", "Sample");
    if (l === "project-add") {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      internal.desk!.projects.local({
        action: "add",
        root,
        name: "数据导入",
        skills: ["code-review"],
        thinking: "off",
      });
    } else if (l === "project-remove") internal.desk!.projects.local({ action: "remove", name: "数据导入" });
    else {
      const dir = join(root, "Pocket-Out");
      artifacts(dir);
      writeFileSync(
        join(dir, "代码.ts"),
        "// 样本检查\nconst total = 8;\nconst passed = 6;\nconst pending = total - passed;",
      );
      if (l === "project-edit")
        writeFileSync(join(dir, "Table.csv"), "类别,名称,状态\n样例,项目 A,更新完毕\n");
    }
    console.log("fixture-" + l);
    continue;
  }
  if (
    nativeNew &&
    fixture &&
    ["project-sheet", "replace-sheet", "project-patch", "project-fail", "unreadable-report"].includes(l)
  ) {
    const s = internal.bridge.sessions.get(internal.desk!.selected);
    if (!s?.live || !s.info?.windowId) throw Error("no test window");
    const dir = join(fixture.home, "Projects", "Sample", "Pocket-Out");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (l !== "replace-sheet") {
      s.receive({ t: "event", event: { type: "agent_start" } });
      await pause(160);
    }
    if (l === "project-sheet" || l === "replace-sheet") {
      writeFileSync(
        join(dir, "样本检查.csv"),
        l === "replace-sheet" ? "样本,说明\nA03,已替换文件\n" : "样本,说明\nA03,日期待补\nA07,已完成\n",
      );
    } else if (l === "unreadable-report") writeFileSync(join(dir, "格式错误.pdf"), "invalid test data");
    else if (l === "project-fail") s.warning("示例校验失败");
    else
      s.append(
        "assistant",
        "请复核这处变动。\n\n\x60\x60\x60diff\n@@ demo.ts @@\n-const supported = 2;\n+const supported = 3;\n\x60\x60\x60",
      );
    if (l !== "replace-sheet") s.receive({ t: "event", event: { type: "agent_end" } });
    console.log("fixture-" + l);
    continue;
  }
  if (nativeNew && fixture && ["rescan", "replace-book", "alternate-book"].includes(l)) {
    const dir = join(fixture.home, "Projects", "Sample", "Pocket-Out");
    if (l === "replace-book") {
      // Only the spreadsheet changes. Keep the other file's approval intact.
      const previous = join(root, "replaced");
      artifacts(previous);
      copyFileSync(join(previous, "Book.xlsx"), join(dir, "Book.xlsx"));
    } else if (l === "alternate-book") {
      copyFileSync(join(dir, "Book.xlsx"), join(dir, "Another.xlsx"));
    } else writeFileSync(join(dir, "unrelated-update.txt"), "another file");
    Object.assign(internal.desk!.organizer, { nextScan: 0 });
    console.log("fixture-" + l);
    continue;
  }
  if (nativeNew && fixture && ["revised-files", "revised-copy", "review-request"].includes(l)) {
    const dir = join(fixture.home, "Projects", "Sample", "Pocket-Out");
    if (l === "review-request") {
      const text = fixture.requests.at(-1)?.at(-1) ?? "";
      console.log(JSON.stringify({ text, images: fixture.imageCounts.at(-1) }));
      continue;
    }
    if (l === "revised-files") {
      artifacts(dir, true);
      writeFileSync(
        join(dir, "代码.ts"),
        "// 样本检查\nconst total = 8;\nconst passed = 8;\nconst pending = total - passed;",
      );
    } else
      writeFileSync(join(dir, "Table-final.csv"), "类别,名称,状态,金额,备注\n样例,项目 A,终稿,1280,复核\n");
    console.log("fixture-" + l);
    continue;
  }
  if (nativeNew && fixture && (l === "change-cell" || l === "remove-cell-file")) {
    const csv = join(fixture.home, "Projects", "Sample", "Pocket-Out", "Table.csv");
    if (l === "change-cell") writeFileSync(csv, "类别,名称,状态,金额,备注\n样例,项目 A,更新完毕,1280,复核\n");
    else (await import("node:fs")).unlinkSync(csv);
    console.log("fixture-" + l);
    continue;
  }
  // A finished turn whose reply names files in the session's own folder and elsewhere.
  if (
    nativeNew &&
    fixture &&
    ["named-reply", "named-edit", "named-short", "named-later", "named-output"].includes(l)
  ) {
    if (l === "named-reply") {
      const { hostRoots } = (internal.desk as any).desktop as { hostRoots: Map<string, string> };
      named = { room: internal.desk!.selected, folder: [...hostRoots].at(-1)![1] };
    }
    const { room, folder } = named!,
      s = internal.bridge.sessions.get(room),
      docs = join(folder, "docs");
    if (!s?.live || !s.info?.windowId) throw Error("no test window");
    mkdirSync(docs, { recursive: true });
    if (l === "named-reply" || l === "named-edit")
      writeFileSync(
        join(docs, "周报 v2.md"),
        l === "named-edit"
          ? "# 周报\n\n第二版正文\n"
          : "# 周报\n\n第一版正文，另见 [附表](docs/附表.csv)。\n",
      );
    if (l === "named-later") {
      // Went on in OMP while Pocket was not linked: no task was recorded for it.
      s.append("mac", "再看一眼");
      s.append("assistant", "看过了，没有别的问题。");
    }
    if (l === "named-short" || l === "named-output") {
      s.receive({ t: "event", event: { type: "agent_start" } });
      await pause(160);
      if (l === "named-output") {
        mkdirSync(join(folder, "Pocket-Out"), { recursive: true });
        writeFileSync(join(folder, "Pocket-Out", "成果.txt"), "成果正文");
      }
      s.append("assistant", l === "named-output" ? "成果已放好。" : "这一轮没有文件，只有这句话。");
      s.receive({ t: "event", event: { type: "agent_end" } });
    }
    if (l === "named-reply") {
      writeFileSync(join(docs, "附表.csv"), "样本,结果\nA01,通过\n");
      writeFileSync(join(docs, "page.html"), "<h1>标题</h1><script>document.title='ran'</script>");
      writeFileSync(join(docs, "api-key.txt"), "synthetic");
      writeFileSync(join(fixture.home, "outside.md"), "outside");
      s.receive({ t: "event", event: { type: "agent_start" } });
      await pause(160);
      s.append(
        "assistant",
        [
          `周报写好了：[周报 v2](${folder}/docs/周报 v2.md)，说明见 https://example.com/guide?a=1。`,
          "参考 [发布说明](https://example.com/release/2)，**[重点](https://example.org/x)**。",
          "代码在 `docs/附表.csv:2`，配置 `package.json` 没动。",
          `- [外面的文件](${fixture.home}/outside.md)`,
          "- [已删除](docs/old.md)",
          "- [网页](docs/page.html)",
          "- [密钥](docs/api-key.txt)",
          "- [脚本](javascript:alert(1))",
          "",
          "| 项目 | 文件 |",
          "| --- | --- |",
          "| 附表 | [附表](./docs/附表.csv) |",
          "",
          ...Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 段补充说明，用来让这条回复超过一屏。\n`),
        ].join("\n"),
      );
      s.receive({ t: "event", event: { type: "agent_end" } });
    }
    console.log("fixture-" + l);
    continue;
  }
  // One line in the conversation file, as OMP writes it.
  if (nativeNew && fixture && l.startsWith("journal ")) {
    for (const { file } of savedSessions(fixture.agent).values()) appendFileSync(file, l.slice(8) + "\n");
    console.log("fixture-journal");
    continue;
  }
  // One host frame, for states a scripted turn cannot reach.
  if (nativeNew && fixture && l.startsWith("frame ")) {
    const target = [...internal.bridge.sessions.values()].find((r) => r.live && r.info?.windowId);
    if (!target) throw Error("no native test window");
    target.receive(JSON.parse(l.slice(6)));
    console.log("fixture-frame");
    continue;
  }
  if (nativeNew && fixture && ["run-start", "run-settle", "run-end"].includes(l)) {
    const target = internal.bridge.sessions.get(internal.desk!.selected);
    if (!target?.live || !target.info?.windowId) throw Error("no selected native test window");
    const call = (toolName: string, phase: "start" | "end", isError = false) => {
      target.receive({
        t: "event",
        event: {
          type: phase === "start" ? "tool_execution_start" : "tool_execution_end",
          toolName,
          toolCallId: "hidden-id-" + toolName,
          isError,
          args: { path: "confidential-demo-input" },
          result: { text: "confidential-demo-output" },
        },
      } as any);
    };
    if (l === "run-start") {
      target.receive({ t: "event", event: { type: "agent_start" } });
      call("read", "start");
      call("search", "start");
    } else if (l === "run-settle") {
      call("search", "end", true);
      call("read", "end");
      call("check", "start");
    } else {
      call("check", "end");
      target.append("assistant", "复查完成。");
      target.receive({ t: "event", event: { type: "agent_end" } });
    }
    console.log("fixture-" + l);
    continue;
  }
  if (
    nativeNew &&
    fixture &&
    ["arrival-burst", "arrival-tail", "arrival-tools", "arrival-live", "arrival-clear"].includes(l)
  ) {
    const s = internal.bridge.sessions.get(internal.desk!.selected);
    if (!s?.live || !s.info?.windowId) throw Error("missing native fixture");
    if (l === "arrival-clear") {
      s.clearLines();
      s.append("assistant", "新的记录周期");
    } else if (l === "arrival-tools") {
      s.append("command", "/context");
      s.append("output", "tool summary");
      for (let i = 0; i < 4; i++) s.append("tool", "read  完成  9 ms");
    } else {
      const start = l === "arrival-burst" ? 169 : l === "arrival-live" ? 258 : 253;
      const end = l === "arrival-tail" ? 257 : start + 83;
      for (let i = start; i <= end; i++) {
        if (i % 7 === 1) s.append("tool", "read  完成  9 ms");
        s.append(i % 2 ? "mac" : "assistant", "历史记录第 " + i + " 项 · 合成数据");
      }
    }
    console.log("fixture-" + l);
    continue;
  }
  if (nativeNew && fixture && (l === "background-note" || l === "background-clear")) {
    const room = [...internal.bridge.sessions.values()].find(
      (s) => s.live && s.alias === "阅读验收" && s.info?.windowId,
    );
    if (!room) throw Error("missing background test session");
    if (l === "background-clear") {
      room.clearLines();
      room.append("assistant", "重新开始测试");
    } else {
      room.append("mac", "核对下面的草稿");
      room.append("tool", "read  完成  7 ms");
      room.append("assistant", "已核对，草稿不变。");
    }
    console.log("fixture-" + l);
    continue;
  }
  if (nativeNew && fixture && (l === "older-items" || l === "more-items")) {
    const s = internal.bridge.sessions.get(internal.desk!.selected);
    if (!s?.live || !s.info?.windowId) throw Error("no selected native test window");
    if (l === "older-items") {
      for (let i = 1; i <= 168; i++)
        s.append(i % 2 ? "mac" : "assistant", "历史记录第 " + i + " 项 · 合成数据");
    } else for (let i = 169; i <= 180; i++) s.append("mac", "历史记录第 " + i + " 项 · 合成数据");
    console.log("fixture-" + l);
    continue;
  }
  if (nativeNew && fixture && l === "project-history") {
    // Header-only local journal fixtures make a real saved row move below
    // the first page. Only the original OMP session will ever be resumed.
    const bucket = join(fixture.agent, "sessions", "synthetic-history");
    mkdirSync(bucket, { recursive: true, mode: 0o700 });
    const cwd = join(fixture.home, "Projects", "Sample");
    for (let i = 0; i < 38; i++) {
      const id = crypto.randomUUID();
      writeFileSync(
        join(bucket, "list_" + id + ".jsonl"),
        JSON.stringify({
          id,
          type: "session",
          cwd,
          title: "归档样本 " + String(i + 1).padStart(2, "0"),
        }) + "\n",
        { mode: 0o600, flag: "wx" },
      );
    }
    await internal.desk!.command("", crypto.randomUUID(), "/mac");
    internal.bridge.change();
    console.log("fixture-project-history");
    continue;
  }
  if (nativeNew && fixture && l === "search-pages") {
    // Sessions newer than the ones that are there, so that a search reads them first. And a host
    // that reads a little with every request, as one of an older version does.
    const bucket = join(fixture.agent, "sessions", "synthetic-search");
    mkdirSync(bucket, { recursive: true, mode: 0o700 });
    // A session whose folder is gone is not read.
    const cwd = join(fixture.home, "Projects", "SearchSample");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    for (let i = 0; i < 6; i++) {
      const id = crypto.randomUUID();
      writeFileSync(
        join(bucket, "list_" + id + ".jsonl"),
        JSON.stringify({ id, type: "session", cwd, title: "检索样本 " + (i + 1) }) +
          "\n" +
          JSON.stringify({ type: "message", message: { role: "user", content: "合成内容 ".repeat(800) } }) +
          "\n",
        { mode: 0o600, flag: "wx" },
      );
    }
    const search = new HistorySearch({ bytes: 3000, ms: 3600 }),
      find = search.find.bind(search);
    search.find = async (...given) => {
      searchRequests++;
      const { done, rest, ...older } = await find(...given);
      // A host before 2.13.0 does not say how far it is.
      return (searchAsOlder ? older : { ...older, done, rest }) as Awaited<ReturnType<typeof find>>;
    };
    Object.assign(internal.desk!.organizer, { search });
    await internal.desk!.command("", crypto.randomUUID(), "/mac");
    internal.bridge.change();
    console.log("fixture-search-pages");
    continue;
  }
  if (nativeNew && fixture && l === "search-older") {
    searchAsOlder = true;
    console.log("fixture-search-older");
    continue;
  }
  // How many requests the search before this took.
  if (nativeNew && fixture && l === "search-asked") {
    console.log(searchRequests);
    searchRequests = 0;
    continue;
  }
  if (nativeNew && fixture && l === "project-questions") {
    const target = internal.bridge.sessions.get(internal.desk!.selected);
    if (!target?.live || !target.info?.windowId) throw Error("missing test session");
    target.send(crypto.randomUUID(), "followUp", "分步核对配置");
    console.log("fixture-project-questions");
    continue;
  }
  if (nativeNew && l === "selection") {
    console.log(internal.desk?.selected ? "current" : "none");
    continue;
  }
  if (nativeNew && l === "processes" && fixture) {
    // Count OS processes separately from visible guests. A detached guest
    // disappearing from bridge.snapshot() must never make this test pass.
    const panes = privatePanes(root + "/data/mac.tmux.sock", fixture);
    for (const [id, v] of panes) {
      seenPanes.add(v.pid);
      if (!seenChildren.has(v.pid) && process.argv[3] === "reliability") {
        const original = process.platform === "linux" ? procStamp(v.pid) : undefined;
        if (process.platform === "linux" && (!original || original.state === "Z"))
          throw Error("Expected a running child");
        seenChildren.set(v.pid, { id, start: original?.start });
      }
    }
    let alive = 0;
    for (const pid of seenPanes)
      try {
        process.kill(pid, 0);
        alive++;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
    console.log(JSON.stringify({ panes: panes.size, alive, seen: seenPanes.size }));
    continue;
  }
  if (nativeNew && fixture && l === "release-proof") {
    const panes = privatePanes(root + "/data/mac.tmux.sock", fixture);
    let active = 0,
      gone = 0,
      awaitingReap = 0,
      unlocked = 0;
    for (const [pid, child] of seenChildren) {
      // Require the original PID to be gone or the same child to be
      // defunct with no resident pages. A missing pane alone is insufficient.
      const pane = panes.get(child.id);
      if (pane?.pid === pid) {
        process.kill(pid, 0);
        if (process.platform === "linux") {
          const live = procStamp(pid);
          if (!child.start || live?.start !== child.start || live.state === "Z")
            throw Error("Expected original running child");
        }
        active++;
        continue;
      }
      if (pane) throw Error("Pane was replaced");
      try {
        process.kill(pid, 0);
        const stat = process.platform === "linux" ? procStamp(pid) : undefined;
        // If the parent reaped it between probes, demand ESRCH.
        if (!stat) process.kill(pid, 0);
        if (!child.start || stat?.start !== child.start || stat.state !== "Z")
          throw Error("Original process is still alive");
        const status = readFileSync("/proc/" + pid + "/status", "utf8");
        if (!/^State:\s+Z\b/m.test(status) || /^VmRSS:\s+[1-9]/m.test(status))
          throw Error("Process retained resident pages");
        awaitingReap++;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ESRCH") {
          if (code !== "ENOENT") throw error;
          try {
            process.kill(pid, 0);
            throw Error("Process still present");
          } catch (retry) {
            if ((retry as NodeJS.ErrnoException).code !== "ESRCH") throw retry;
          }
        }
        gone++;
      }
      await checkLease(child.id, fixture);
      unlocked++;
    }
    console.log(JSON.stringify({ panes: panes.size, active, gone, awaitingReap, unlocked }));
    continue;
  }
  if (l.trim() === "stop") await end();
  if (nativeNew && fixture && ["documents", "late", "replace", "flush", "grant"].includes(l)) {
    const target = internal.bridge.sessions.get(internal.desk!.selected);
    const key = target?.info?.macKey?.slice(0, 8) ?? "";
    if (!target?.live || !/^[0-9a-f]{8}$/.test(key)) throw Error("native fixture not active");
    const dir = fixture.home + "/Workspaces/OMP-Pocket/Mac-" + key + "/Pocket-Out";
    if (l === "documents") {
      artifacts(dir);
      writeFileSync(
        dir + "/Image.png",
        await Bun.file(import.meta.dir + "/../web/omp/favicon-192x192.png").bytes(),
      );
    } else if (l === "late" || l === "replace") {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(dir + "/Delivered.txt", l === "late" ? "receipt proof 8461" : "replacement 000");
    } else if (l === "flush") {
      target.receive({ t: "event", event: { type: "agent_start" } } as any);
      await pause(80);
      artifacts(dir);
      writeFileSync(
        dir + "/Image.png",
        await Bun.file(import.meta.dir + "/../web/omp/favicon-192x192.png").bytes(),
      );
      target.append("assistant", "合成文件可在预览里核对。");
      target.receive({ t: "event", event: { type: "agent_end" } } as any);
    }
    console.log("fixture-" + l);
    continue;
  }
  if (daily && l === "outputs" && fixture) {
    const room = internal.bridge.snapshot().find((r) => r.info?.kind === "workspace");
    const short = room?.info?.short;
    if (!short || !/^[0-9a-f]{8}$/.test(short)) throw Error("test workspace unavailable");
    const dir = fixture.home + "/Workspaces/OMP-Pocket/" + short + "/Pocket-Out";
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(dir + "/测试结果.txt", Buffer.alloc(910000, 65));
    writeFileSync(
      dir + "/应用图标.png",
      await Bun.file(import.meta.dir + "/../web/omp/favicon-192x192.png").bytes(),
    );
    console.log("ready-files");
    continue;
  }
  if (nativeNew && l === "reading" && fixture) {
    const room = internal.bridge.sessions.get(internal.desk!.selected);
    if (!room?.live || !room.info?.windowId) throw Error("expected temporary room");
    room.append(
      "assistant",
      [
        "## 导出预览",
        "1. 校验",
        "2. 导出",
        "",
        "| 样本 | 路径 | 记录数 | 第四列 | 第五列 | 第六列 |",
        "|:---|---|---:|---|---|---|",
        "| A01 | `x|y` | 420 | 未修改 | 已确认 | 预览 |",
        "| A02 | x\\|y | 99 | <img src='https://example.invalid/test.png'> | 已确认 | 本地 |",
        "",
        "```txt",
        "| 代码 | 保留 |",
        "|---|---|",
        "| x | y |",
        "```",
        "> 仅用于测试",
      ].join("\n"),
    );
    console.log("ready-reading");
    continue;
  }
  if (nativeNew && l === "table" && fixture) {
    const s = internal.bridge.sessions.get(internal.desk!.selected);
    if (!s?.live || !s.info?.windowId) throw Error("expected a temp native session");
    s.append("phone", "只读检查本机工具的连接。");
    for (const t of ["read", "bash", "bash", "bash", "bash"]) s.append("tool", t + "  完成  46 ms");
    s.append(
      "assistant",
      [
        "**连接检查**",
        "",
        "| 检查项 | 结果 |",
        "|---|---|",
        "| 读取配置 | 已加载 |",
        "| 历史记录 `lookup_record` | 返回 11 条 |",
        "| 语义查询 `query_index` | 已切换为关键词检索 |",
        "",
        "当前只读查询可用，部分相关结果可能遗漏。",
      ].join("\n"),
    );
    console.log("ready-table");
    continue;
  }
  if (shareOnly && fixture && (l === "share-local" || l === "share-stop" || l === "share-view")) {
    try {
      if (l === "share-stop") {
        await fixture.type("/collab stop");
        await until(() => !internal.bridge.snapshot().length, "share stopped");
      } else {
        await fixture.type("/collab " + (l === "share-view" ? "view " : "") + internal.bridge.relay);
        await until(() => internal.bridge.snapshot().length === 1, "share registered", 22000);
      }
      console.log("share-checked");
    } catch {
      console.log("share-failed-" + (internal.desk?.sharing()?.stage ?? "missing"));
    }
    continue;
  }
  if ((nativeNew || shareOnly) && l === "counts" && fixture) {
    console.log(
      JSON.stringify({
        turns: fixture.requests.length,
        workspaces: internal.desk?.archive().length,
        native: internal.bridge.snapshot().filter((s) => s.info?.windowId).length,
      }),
    );
    continue;
  }
  // What happens in Codex. A session is known by its name: "codex-ends 月度汇总". Without a name it is
  // 账本对账. The answer comes when the service has looked at it, so a page has it with its next question.
  const [, step, rest] = (codex && /^codex-(on|off|starts|ends|asks|fails|reads)(?: (.+))?$/.exec(l)) || [];
  if (codex && step) {
    const name = rest ?? "账本对账";
    if (step === "on") codex.on(codexConfig, rest === "send");
    else if (step === "off") rmSync(codexConfig + "/codex.json", { force: true });
    else if (step === "starts") codexStarts(name);
    else if (step === "ends") codexEnds(name, "三份样本都核对完了，结果一致。");
    else if (step === "asks") codexEnds(name, "三份样本都核对完了。\n\n缺日期的两份要剔除吗？");
    else if (step === "fails") codexEnds(name, "", "failed");
    else {
      const { thread, turn } = threads.get(name) ?? codexStarts(name);
      codex.receipt(thread, turn);
    }
    const waits = internal.desk!.waits as unknown as { looked: { codex?: number } };
    waits.looked.codex = undefined;
    await until(() => waits.looked.codex, "a look at Codex");
    console.log("fixture-" + l);
    continue;
  }
  if (paired && l.startsWith("bind ")) {
    dev.confirm(l.slice(5).trim());
    internal.revoke();
    console.log("linked");
    continue;
  }
  if (paired && l.startsWith("add ")) {
    dev.confirm(l.slice(4).trim(), true, "iPad");
    internal.reconcile();
    console.log("added");
    continue;
  }
  if (paired && l === "deny") {
    dev.deny();
    internal.reconcile();
    console.log("denied");
    continue;
  }
  if (paired && l.startsWith("revoke ")) {
    const id = l.slice(7).trim();
    dev.forget(id === "last" ? dev.list().at(-1)!.id : id);
    internal.reconcile();
    console.log("revoked");
    continue;
  }
  if (paired && l.trim() === "forget") {
    dev.forget();
    internal.revoke();
    continue;
  }
  if (l.trim() === "status")
    console.log(
      JSON.stringify({
        verified: !!lab.proof(),
        live: lab.session?.live,
        paired: internal.paired(),
        rows: lab.session?.snapshot().rows.length,
      }),
    );
  if (l.trim() === "revoke") {
    internal.revoke();
    console.log("revoked");
  }
  if (l.trim() === "mac" && lab.fixture) {
    await lab.fixture.type("第二轮，回到 Mac。");
    console.log("desktop");
  }
}
