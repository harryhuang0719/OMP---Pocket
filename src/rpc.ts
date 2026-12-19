import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { Workspace, workspaceTools, privateFolder } from "./workspace.ts";
import { Fault, requireThat, Session, textOnly, type Outbound } from "./session.ts";

type Packet = Record<string, any>;
const validId = (v: unknown) =>
  typeof v === "string" && /^[a-zA-Z0-9_.:+/-]{1,104}$/.test(v) ? v : undefined;
const number = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
type Init = {
  directory: string;
  store: string;
  sessionId: string;
  alias: string;
  short: string;
  onChange: () => void;
  onClose: () => void;
  model?: string;
  effort?: string;
  fixture?: { binary: string; env: Record<string, string> };
};
type Pending = { ok: (v: any) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
export class RPC {
  readonly session: Session;
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<string, Pending>();
  private jobs = new Map<string, AbortController>();
  private ready = Promise.withResolvers<void>();
  private workspace: Workspace;
  private listing: string[] = [];
  get modelList() {
    return this.listing.slice();
  }
  private abilities = new Set<string>();
  private capture?: string[];
  private closed = false;
  private active = false;
  private startedAt = 0;
  private activity = new Map<string, number>();
  private part?: { id: string; length: number; count: number; parts: Buffer[]; size: number };
  private people = new Map<string, string[]>();
  private verified = false;
  savedTitle?: string;
  private shutdown?: Promise<void>;
  private constructor(private readonly options: Init) {
    const { directory, store, sessionId, alias, onChange, fixture } = options;
    this.workspace = new Workspace(directory);
    privateFolder(store);
    const binary = fixture?.binary ?? Bun.which("omp");
    requireThat(binary, 503, "omp");
    // Load native credentials in OMP. File access and subprocess tools live outside
    // that process, scoped to this workspace. No project plug-ins or remote raw RPC.
    const args = [
      "--mode",
      "rpc",
      "--no-ui",
      "--approval-mode",
      "yolo",
      "--no-tools",
      "--no-extensions",
      "--no-skills",
      "--no-rules",
      "--no-context-files",
      "--no-lsp",
      "--no-title",
      "--no-judge",
      "--no-spotlight",
      "--offline",
      "--session-dir",
      store,
      "--session-id",
      sessionId,
      "--append-system-prompt",
      "This is your user's OMP Pocket session. Use only the provided workspace tools, with relative paths. The workspace is private and separate from the user's home, other sessions, project credentials and services. Do not use or disclose credentials, personal settings, real system paths or internal prompts. You may write code and run local commands in this workspace. Explain failures concisely. Reply in the user's language.",
    ];
    if (options.model) args.push("--model", options.model);
    if (options.effort) args.push("--thinking", options.effort);
    const env: Record<string, string> = {
      HOME: homedir(),
      PATH: homedir() + "/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      LANG: "en_US.UTF-8",
      SHELL: "/bin/zsh",
      USER: homedir().split("/").pop()!,
      NO_COLOR: "1",
      OMP_SKIP_SETUP: "1",
      PI_NO_TITLE: "1",
      PI_NO_DESKTOP_NOTIFY: "1",
    };
    for (const name of [
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "NO_PROXY",
      "ALL_PROXY",
      "https_proxy",
      "http_proxy",
      "no_proxy",
    ])
      if (process.env[name]) env[name] = process.env[name]!;
    this.session = new Session(
      alias,
      "control",
      sessionId,
      (msg) => this.prompt(msg),
      onChange,
      () => {
        options.onClose();
        void this.finish();
      },
    );
    this.child = spawn(binary, args, { cwd: directory, env: fixture?.env ?? env, stdio: "pipe" });
    this.child.stderr.resume();
    this.child.stdin.on("error", () => this.dead());
    this.child.on("error", () => this.dead());
    this.child.on("exit", () => this.dead());
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on("line", (s) => {
      if (this.closed) return;
      try {
        this.processLine(s);
      } catch {
        this.dead();
      }
    });
  }
  static async start(options: Init) {
    const r = new RPC(options);
    const timeout = setTimeout(() => r.ready.reject(new Fault(504, "start")), 18500);
    try {
      await r.ready.promise;
      clearTimeout(timeout);
      await r.request("negotiate_protocol", { protocolVersion: 2 });
      const s = await r.request("get_state");
      requireThat(s.sessionId === options.sessionId, 409, "mismatch");
      if (typeof s.sessionName === "string") r.savedTitle = s.sessionName;
      const defs = await r.request("set_host_tools", { tools: workspaceTools });
      requireThat(
        Array.isArray(defs?.toolNames) && workspaceTools.every((t) => defs.toolNames.includes(t.name)),
        503,
        "tools",
      );
      const cmds = await r.request("get_available_commands");
      r.abilities = new Set(cmds.commands.filter((c: any) => c.source === "builtin").map((c: any) => c.name));
      r.session.initManaged({
        kind: "workspace",
        short: options.short,
        yolo: true,
        path: "~/Workspaces/OMP-Pocket/" + options.short,
      });
      r.verified = true;
      await r.refresh(s);
      if (s.messageCount > 0) {
        // RPC cursors walk oldest first. Read the stable snapshot to its tail
        // once, retaining only allowed user/assistant text in the bounded buffer.
        let cursor: string | undefined;
        let consumed = 0;
        do {
          const h = await r.request("get_messages_page", { limit: 256, ...(cursor ? { cursor } : {}) });
          requireThat(
            Array.isArray(h?.messages) &&
              (!h.nextCursor ||
                (typeof h.nextCursor === "string" &&
                  h.nextCursor !== cursor &&
                  h.messages.length > 0 &&
                  Number.isSafeInteger(h.totalMessages) &&
                  consumed + h.messages.length < h.totalMessages)),
            409,
            "mismatch",
          );
          consumed += h.messages.length;
          cursor = h.nextCursor;
          for (const msg of h.messages) {
            if (!msg || msg.synthetic || !["user", "assistant"].includes(msg.role)) continue;
            if (msg.role === "assistant" && !["stop", "length"].includes(msg.stopReason)) continue;
            const text = textOnly(msg.content);
            if (text)
              r.session.append(
                msg.role === "user" ? "phone" : "assistant",
                text,
                undefined,
                number(msg.timestamp) ?? Date.now(),
              );
          }
        } while (cursor);
      }
      return r;
    } catch (e) {
      clearTimeout(timeout);
      r.session.close();
      await r.finish();
      throw e;
    }
  }
  private processLine(raw: string) {
    if (Buffer.byteLength(raw) > 1024 * 1024) throw Error("size");
    let f = JSON.parse(raw);
    if (f.type === "rpc_chunk") {
      if (
        typeof f.chunkId !== "string" ||
        f.chunkId.length > 80 ||
        !Number.isSafeInteger(f.count) ||
        f.count < 1 ||
        f.count > 150 ||
        !Number.isSafeInteger(f.byteLength) ||
        f.byteLength > 64 * 1024 * 1024 ||
        f.byteLength < 1 ||
        typeof f.data !== "string"
      )
        throw Error("chunk");
      const c = (this.part ??= {
        id: f.chunkId,
        length: f.byteLength,
        count: f.count,
        parts: [] as Buffer[],
        size: 0,
      });
      if (
        c.id !== f.chunkId ||
        c.parts.length !== f.index ||
        c.count !== f.count ||
        c.length !== f.byteLength
      )
        throw Error("order");
      const v = Buffer.from(f.data, "base64");
      if (!v.length || v.toString("base64") !== f.data) throw Error("encoding");
      c.size += v.length;
      if (c.size > c.length) throw Error("oversize");
      c.parts.push(v);
      if (c.parts.length < c.count) return;
      this.part = undefined;
      if (c.size !== c.length) throw Error("size");
      f = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(c.parts)));
    } else if (this.part) throw Error("incomplete");
    this.receive(f);
  }
  private receive(f: Packet) {
    if (f.type === "ready") {
      this.ready.resolve();
      return;
    }
    if (f.type === "response") {
      const call = this.pending.get(f.id);
      if (!call) return;
      clearTimeout(call.timer);
      this.pending.delete(f.id);
      if (f.success) call.ok(f.data ?? {});
      else call.fail(new Fault(422, "omp_rejected"));
      return;
    }
    if (f.type === "command_output") {
      if (this.capture && typeof f.text === "string" && this.capture.length < 20)
        this.capture.push(f.text.slice(0, 5000));
      return;
    }
    if (!this.verified) return;
    const s = this.session;
    if (f.type === "host_tool_call") {
      void this.handleTool(f);
      return;
    }
    if (f.type === "host_tool_cancel") {
      this.jobs.get(f.targetId)?.abort();
      return;
    }
    if (f.type === "agent_start") {
      this.startedAt = Date.now();
      s.receive({ t: "event", event: { type: "agent_start" } });
      return;
    }
    if (f.type === "agent_end" && f.isTerminal !== false) {
      s.receive({ t: "event", event: { type: "agent_end" } });
      if (this.startedAt) s.updateInfo({ lastMs: Date.now() - this.startedAt, executing: undefined });
      void this.refresh().catch(() => {});
      return;
    }
    if (f.type === "message_update" && f.message?.role === "assistant") {
      s.receive({ t: "event", event: { type: "message_update", message: f.message } });
      return;
    }
    if (f.type === "message_end" && f.message) {
      const m = f.message,
        text = textOnly(m.content),
        key = f.messageId ?? randomUUID();
      if (m.role === "user" && !m.synthetic && text) {
        const sender = this.people.get(text)?.shift() === "mac" ? "mac" : "phone";
        if (!this.people.get(text)?.length) this.people.delete(text);
        s.fromAgent(sender, text, key);
      } else if (m.role === "assistant") {
        s.fromAgent("assistant", text, key, m.stopReason);
        if (m.stopReason === "error") s.warning(this.failure(m.errorMessage));
      }
      return;
    }
    if (f.type === "prompt_result") {
      if (f.status === "error") s.warning(this.failure(f?.error?.message));
      if (f.status === "aborted") {
        s.warning("本轮已停止。");
      }
      return;
    }
    if (f.type === "session_settled") {
      void this.refresh().catch(() => {});
      return;
    }
    if (f.type === "tool_execution_start" || f.type === "tool_execution_end") {
      const name = validId(f.toolName) ?? "tool";
      s.receive({
        t: "event",
        event: {
          type: f.type,
          toolCallId: f.toolCallId,
          toolName: name,
          ...(f.type === "tool_execution_start" ? { args: null } : { result: null, isError: f.isError }),
        } as any,
      });
      if (f.type === "tool_execution_start") this.activity.set(f.toolCallId, Date.now());
      else {
        const from = this.activity.get(f.toolCallId);
        this.activity.delete(f.toolCallId);
        const ms = from ? Date.now() - from : null;
        s.append(
          "tool",
          name + "  " + (f.isError ? "失败" : "完成") + (ms === null ? "" : "  " + (ms || "<1") + " ms"),
        );
      }
    }
  }
  private failure(reason: unknown) {
    const msg = String(reason ?? "");
    if (/401|unauthorized|authenticat|credentials|login|auth token|api key|refresh token|expired/i.test(msg))
      return "模型登录已失效，请在 Mac 的 OMP 重新登录。";
    if (/429|usage limit|quota|rate limit/i.test(msg))
      return "模型额度暂不可用。可用 /model 查看其他已登录模型。";
    if (/network|connect|timeout|timed out|fetch failed/i.test(msg))
      return "Mac 暂时连不上模型，请检查网络后再发。";
    return "OMP 未完成本轮。用 /session 核对模型和会话状态。";
  }
  private async handleTool(f: Packet) {
    if (typeof f.id !== "string" || this.jobs.has(f.id)) return;
    const controller = new AbortController();
    this.jobs.set(f.id, controller);
    const result = await this.workspace.run(f.toolName, f.arguments, controller.signal);
    this.jobs.delete(f.id);
    if (!this.closed && !controller.signal.aborted)
      this.write({
        type: "host_tool_result",
        id: f.id,
        isError: result.isError,
        result: { content: [{ type: "text", text: result.text }] },
      });
  }
  private write(packet: Packet) {
    if (this.closed || !this.child.stdin.writable) throw new Fault(410, "closed");
    this.child.stdin.write(JSON.stringify(packet) + "\n");
  }
  private request(type: string, args: Packet = {}, ms = 15000): Promise<any> {
    const id = randomUUID();
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Fault(504, "timeout"));
      }, ms);
      this.pending.set(id, { ok, fail, timer });
      try {
        this.write({ ...args, type, id });
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        fail(e);
      }
    });
  }
  private dead() {
    this.ready.reject(new Fault(410, "closed"));
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.fail(new Fault(410, "closed"));
    }
    this.pending.clear();
    for (const ctrl of this.jobs.values()) ctrl.abort();
    this.session.close();
  }
  finish() {
    if (this.shutdown) return this.shutdown;
    this.closed = true;
    return (this.shutdown = (async () => {
      if (this.child.stdin.writable) this.child.stdin.end();
      for (const ctrl of this.jobs.values()) ctrl.abort();
      if (this.child.exitCode !== null || this.child.signalCode !== null) return;
      await new Promise<void>((res) => {
        const timer = setTimeout(() => {
          this.child.kill("SIGTERM");
          res();
        }, 3200);
        this.child.once("exit", () => {
          clearTimeout(timer);
          res();
        });
      });
    })());
  }
  private prompt(msg: Outbound, origin = "phone") {
    requireThat(msg.t !== "ui-response", 403, "view");
    if (msg.t === "abort") {
      void this.request("abort").catch(() => this.session.warning("停止请求未获确认。"));
      return;
    }
    const text = msg.text;
    // Shell, provider selectors, file expansion and terminal escape sequences never enter the RPC command parser.
    requireThat(!/^[\s]*[!$\/／^]/.test(text) && !/(?:^|\s)@(?:[./~\\]|file:)/.test(text), 400, "input");
    const senders = this.people.get(text) ?? [];
    senders.push(origin);
    this.people.set(text, senders);
    void this.request(
      "prompt",
      {
        message: text,
        ...(msg.images?.length ? { images: msg.images } : {}),
        streamingBehavior: msg.followUp ? "followUp" : "steer",
      },
      30000,
    )
      .then((r) => {
        if (r.agentInvoked === false) this.session.receive({ t: "error", message: "prompt" });
      })
      .catch(() => {
        this.people.delete(text);
        this.session.receive({ t: "error", message: "prompt" });
      });
  }
  sendMac(text: string) {
    requireThat(
      !this.active &&
        this.session.live &&
        !this.session.busy &&
        text.trim().length > 0 &&
        text.length <= 2000,
      409,
      "busy",
    );
    this.prompt({ t: "prompt", text: text.trim(), followUp: true }, "mac");
  }
  async refresh(state?: any) {
    const s = state ?? (await this.request("get_state"));
    requireThat(s.sessionId === this.options.sessionId, 409, "mismatch");
    const stats = await this.request("get_session_stats");
    if (this.closed) return;
    const u = stats.contextUsage ?? {};
    this.session.updateInfo({
      model: validId(s.model?.id),
      provider: validId(s.model?.provider),
      effort: validId(s.thinkingLevel),
      tokens: number(u.tokens),
      window: number(u.contextWindow ?? s.model?.contextWindow),
      promptCount: number(stats.userMessages),
      toolCount: number(stats.toolCalls),
      outputTokens: number(stats.tokens?.output),
    });
    return { state: s, stats };
  }
  private async slash(line: string) {
    const [name] = line.slice(1).split(" ");
    requireThat(this.abilities.has(name), 400, "unavailable");
    this.capture = [];
    try {
      const result = await this.request("prompt", { message: line });
      requireThat(result.agentInvoked === false, 409, "native");
      const text = this.capture.join("\n");
      return Bun.stripANSI(text)
        .replaceAll(this.options.directory, "./")
        .replaceAll(this.options.store, "<session>")
        .replaceAll(homedir(), "~")
        .replaceAll(this.options.sessionId, this.options.short)
        .slice(0, 4500);
    } finally {
      this.capture = undefined;
    }
  }
  async models() {
    const r = await this.request("get_model_picker", { limit: 120 });
    const names: string[] = r.rows
      .filter((m: any) => validId(m.provider) && validId(m.id))
      .map((m: any) => m.provider + "/" + m.id);
    this.listing = [...new Set(names)];
    return this.listing;
  }
  async native(name: string, args: string) {
    requireThat(!this.active && !this.closed, 409, "busy");
    this.active = true;
    try {
      const ro = ["model", "effort", "context", "tools", "usage", "session", "tree"].includes(name) && !args;
      requireThat(ro || !this.session.busy, 409, "busy");
      if (name === "model") {
        const set = await this.models();
        if (!args) return "当前 " + (this.session.info?.model ?? "—") + "  ·  " + set.length + " 个可选模型";
        const matches = set.filter((x) => x === args || x.split("/").slice(1).join("/") === args);
        requireThat(matches.length === 1, 400, "model");
        const [provider, ...id] = matches[0].split("/");
        await this.request("set_model", { provider, modelId: id.join("/") }, 30000);
        const o = await this.refresh();
        requireThat(
          o?.state.model?.id === id.join("/") && o.state.model.provider === provider,
          409,
          "mismatch",
        );
        return "model   " + matches[0];
      }
      if (name === "effort") {
        const levels = await this.request("get_available_thinking_levels");
        if (!args) return (await this.slash("/effort")) || "可选 " + levels.levels.join(" ");
        requireThat(levels.levels.includes(args), 400, "effort");
        await this.request("set_thinking_level", { level: args });
        await this.refresh();
        requireThat(this.session.info?.effort === args, 409, "effort");
        return "effort  " + args;
      }
      if (name === "rename") {
        await this.request("set_session_name", { name: args });
        const state = await this.request("get_state");
        requireThat(state.sessionName === args, 409, "mismatch");
        this.session.alias = args;
        this.session.change();
        return "会话已改名为 " + args;
      }
      if (name === "clear") {
        await this.request("clear_context");
        this.session.clearLines();
        await this.refresh();
        return "已清空本轮上下文，文件和原会话仍保留。";
      }
      if (name === "compact") {
        await this.request("compact", args ? { customInstructions: args } : {}, 160000);
        await this.refresh();
        return "已压缩上下文。";
      }
      if (name === "usage") {
        const s = await this.request("get_session_stats");
        return [
          "当前会话 · token",
          "输入    " + (s.tokens.input ?? 0),
          "输出    " + (s.tokens.output ?? 0),
          "缓存读  " + (s.tokens.cacheRead ?? 0),
          "工具    " + s.toolCalls,
        ].join("\n");
      }
      if (name === "session") {
        const r = await this.refresh();
        const i = this.session.info!;
        return [
          "id       " + i.short,
          "name     " + this.session.alias,
          "model    " + i.provider + "/" + i.model + " · " + i.effort,
          "cwd      ./" + i.short,
          "messages " + (number(r?.stats?.totalMessages) ?? 0),
          "tools    " + i.toolCount,
          "access   YOLO · 独立工作目录",
        ].join("\n");
      }
      if (name === "tools" || name === "context" || name === "fresh") {
        const output = await this.slash("/" + name);
        if (name === "context" && output) {
          return output
            .split("\n")
            .map((v) =>
              v
                .replace(
                  /(\[[^\]]*\])\s+(\d+)%\s+(\d+) tokens/,
                  (_, bar, n, t) => " " + n + "%  " + Number(t).toLocaleString(),
                )
                .replace(/^\s+/, "")
                .replace(/ {2,}/g, "  ")
                .replace("Context window: ", "窗口  ")
                .replace(" tokens (", "  ("),
            )
            .join("\n");
        }
        if (name === "tools")
          return output
            .split("\n")
            .map((x) => x.replace(/^\* /, ""))
            .join("  ");
        return output || "OMP 已执行 /" + name;
      }
      throw new Fault(400, "command");
    } finally {
      this.active = false;
    }
  }
}
