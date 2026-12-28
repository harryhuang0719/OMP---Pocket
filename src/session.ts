import { Delegates } from "./delegates.ts";
import { RunLog } from "./run-log.ts";
import { NativeUsage } from "./session-usage.ts";
import type { SessionUsage } from "./usage-types.ts";
import { Transcript } from "./transcript.ts";
import { compactText } from "./reply-parts.ts";
import {
  applyQueueEdit,
  validQueueEdit,
  maxHeld,
  type Pause,
  type QueueEdit,
  type QueueView,
  type Held,
} from "./turns.ts";
import {
  COLLAB_PROTO,
  COLLAB_PROMPT_MESSAGE_TYPE,
  type GuestFrame,
  type HostFrame,
  type SessionEntry,
  type SessionState,
} from "@oh-my-pi/pi-wire";
import { answer, question, type Prompt } from "./questions.ts";
import { createHash } from "node:crypto";

import type { ImageContent } from "@oh-my-pi/pi-wire";
export type Mode = "view" | "control";
export type Action = "followUp" | "steer" | "stop";
export type Outbound = Extract<GuestFrame, { t: "prompt" | "abort" | "ui-response" }>;
export type Role = "phone" | "mac" | "assistant" | "command" | "output" | "tool" | "error";
export type RoomInfo = {
  kind: "workspace" | "share" | "lab";
  short: string;
  macKey?: string;
  windowId?: string;
  project?: string;
  model?: string;
  provider?: string;
  effort?: string;
  tokens?: number;
  window?: number;
  turn?: number;
  executing?: string;
  path?: string;
  yolo?: boolean;
  version?: string;
  promptCount?: number;
  toolCount?: number;
  lastMs?: number;
  outputTokens?: number;
};
type Pending = {
  id: string;
  text: string;
  at: number;
  action: Action;
  status: "sending" | "queued" | "unknown";
};
type Receipt = { hash: string; status: Pending["status"] | "observed" | "requested" | "cancelled" };
export class Fault extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export const requireThat: (ok: unknown, status: number, code: string) => asserts ok = (ok, status, code) => {
  if (!ok) throw new Fault(status, code);
};

export function textOnly(input: unknown): string {
  const s =
    typeof input === "string"
      ? input
      : Array.isArray(input)
        ? input
            .filter((a) => a?.type === "text" && typeof a.text === "string")
            .map((a) => a.text)
            .join("\n")
        : "";
  return s.trim();
}
const hash = (str: string) => createHash("sha256").update(str).digest("hex");
export const NAME = "Pocket";
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Persist intent before crossing the OMP boundary. A process restart can
// restore a held queue for review, never a command that may have been sent.
export interface Journal {
  queue(old: Held[], next: Held[]): void;
  dispatch(p: { id: string; text: string }, queued: boolean, keepText: boolean): void;
  reply(id: string, observed: boolean): void;
}
export class Session {
  journal?: Journal;
  get workScope() {
    return hash(
      JSON.stringify([
        "pocket-work-v2",
        this.info?.kind,
        this.expectedSession || this.id,
        this.selectedMac?.project,
      ]),
    );
  }
  holds(id: string) {
    return this.queue.items.some((i) => i.id === id);
  }
  adopt(items: Held[], commit: () => void) {
    this.expire();
    requireThat(
      this.live && !this.ended && !this.lab && this.access === "control" && this.releasable,
      409,
      "busy",
    );
    requireThat(
      items.length > 0 && items.length <= maxHeld && new Set(items.map((i) => i.id)).size === items.length,
      400,
      "format",
    );
    requireThat(this.receipts.size + items.length <= 1024, 429, "budget");
    for (const q of items)
      requireThat(
        idPattern.test(q.id) &&
          validQueueEdit({ kind: "replace", id: q.id, text: q.text }) &&
          (!this.receipts.has(q.id) || this.receipts.get(q.id)?.status === "cancelled"),
        409,
        "taskChanged",
      );
    commit();
    for (const q of items) this.receipts.set(q.id, { hash: hash("followUp\0" + q.text), status: "queued" });
    this.queue = { items, paused: "manual", revision: this.queue.revision + 1 };
    this.change();
  }
  readonly id = crypto.randomUUID();
  readonly started = Date.now();
  expires = this.started + 60 * 60 * 1000;
  info?: RoomInfo;
  private actions = 0;
  private result: "failed" | "stopped" | undefined;
  private steps = 0;
  private readonly log = new RunLog();
  private nativeUsage?: NativeUsage;
  sessionUsage(): SessionUsage {
    this.expire();
    requireThat(this.live && !this.ended && this.allowReplies, 410, "closed");
    const totals = this.nativeUsage?.summary(this.selectedMac ? undefined : this.started);
    return {
      ...(totals ?? { source: "unavailable" }),
      context: this.info?.tokens,
      window: this.info?.window,
    };
  }
  private readonly delegates = new Delegates();
  private get canInspectAgents() {
    return this.live && !this.ended && !this.lab && this.info?.kind === "share" && this.access === "control";
  }
  agentReport() {
    return this.canInspectAgents ? this.delegates.view() : undefined;
  }
  private get agentJobs() {
    return this.canInspectAgents ? this.delegates.background : 0;
  }
  get assignmentMark() {
    return hash(
      JSON.stringify([
        "dispatch-v1",
        this.activityMark,
        this.workScope,
        this.info?.short,
        this.alias,
        this.access,
        this.info?.model,
        this.info?.effort,
        this.info?.project,
        this.expires,
      ]),
    );
  }
  checkDispatch(text: string) {
    this.expire();
    requireThat(this.releasable && !this.lab && this.access === "control", 409, "busy");
    requireThat(this.receipts.size < 1024, 429, "budget");
    requireThat(!(Date.now() - this.lastSend.at < 3000 && this.lastSend.hash === hash(text)), 409, "repeat");
  }
  // A detached OMP task can finish its children, then deliver their
  // results to the parent in a separate agent_start about a second later.
  // Keep the turn, queue and result ticket together through that handoff.
  private wake?: ReturnType<typeof setTimeout>;
  private resuming = false;
  private cancelWake() {
    clearTimeout(this.wake);
    this.wake = undefined;
  }
  private waitForParent() {
    if (
      this.wake ||
      this.working ||
      !this.canInspectAgents ||
      this.agentJobs ||
      !this.delegates.awaitingResult ||
      this.result
    )
      return;
    this.wake = setTimeout(() => {
      this.wake = undefined;
      if (!this.live || this.ended) return;
      this.scheduleQueued();
      this.change();
    }, 2500);
    this.wake.unref();
  }
  private newTurn() {
    this.resuming = false;
    this.delegates.begin();
    this.log.begin();
    this.result = undefined;
    this.steps = 0;
    this.turnBegan = Date.now();
  }
  private turnBegan = 0;
  // Native OMP can detach a long bash tool and end the assistant turn before
  // the job completes. Keep only opaque job IDs. Never forward payloads or args.
  private backgroundJobs = new Set<string>();
  private get running() {
    return this.working || this.backgroundJobs.size > 0 || this.agentJobs > 0 || !!this.wake;
  }
  private trackJob(details: unknown) {
    const job = (details as { async?: { state?: unknown; jobId?: unknown } } | null)?.async;
    if (job?.state !== "running" || typeof job.jobId !== "string" || !job.jobId || job.jobId.length > 512)
      return false;
    this.backgroundJobs.add(job.jobId);
    return true;
  }
  private jobResults(details: unknown) {
    if (this.canInspectAgents) this.delegates.jobs(details);
    const jobs = (details as { jobs?: unknown } | null)?.jobs;
    if (!Array.isArray(jobs)) return;
    for (const item of jobs) {
      if (!item || typeof item.jobId !== "string" || !this.backgroundJobs.has(item.jobId)) continue;
      if (
        ![
          "completed",
          "failed",
          "cancelled",
          "canceled",
          "timed_out",
          "timeout",
          "aborted",
          "error",
        ].includes(item.status)
      )
        continue;
      this.backgroundJobs.delete(item.jobId);
      const ok = item.status === "completed",
        stopped = ["cancelled", "canceled", "aborted"].includes(item.status);
      if (!ok) {
        this.result = stopped ? "stopped" : "failed";
        this.interrupted(this.result);
      }
      if (this.selectedMac) this.append("tool", "后台任务  " + (ok ? "完成" : stopped ? "已停止" : "失败"));
      this.actions++;
    }
  }
  get taskState() {
    return {
      id: this.id,
      working: this.running,
      waiting: this.needsInput,
      stopping: this.stopRequested,
      result: this.result,
      steps: this.steps,
      start: this.turnBegan,
      tool: this.info?.executing,
      live: this.live && !this.ended,
    };
  }
  runLog() {
    const { start, steps, result } = this.taskState;
    return { ...this.log.snapshot(), start, steps, result, agents: this.agentReport() };
  }
  // Anchor shared-session summaries when the turn actually finishes.
  // A detached child can yield an interim parent answer and a final one.
  assignmentReply(tx: string) {
    const tail = this.items.tail();
    const index = tail.findIndex((r) => r.role === "phone" && r.receipt === tx);
    if (index < 0) return;
    let last: string | undefined;
    for (const r of tail.slice(index + 1)) {
      if (r.role === "assistant") last = r.id;
      else if (r.role !== "tool") break;
    }
    return last;
  }
  get activityMark() {
    return this.id + "." + this.actions + "." + (this.items.last?.id ?? "");
  }
  private queuedOnHost = 0;
  get needsInput() {
    return this.waiting.size > 0;
  }
  get hasUnsettledInput() {
    return !!(this.pending || this.saved || this.turnGuard || this.queue.items.length || this.queuedOnHost);
  }
  get resourceState(): "waiting" | "queued" | "busy" | undefined {
    if (this.needsInput) return "waiting";
    if (this.queue.items.length || this.queuedOnHost) return "queued";
    if (!this.releasable) return "busy";
  }
  get releasable() {
    return (
      this.live &&
      !this.ended &&
      !this.busy &&
      !this.stream &&
      !this.runningTools.size &&
      !this.saved &&
      this.queuedOnHost === 0
    );
  }
  receiptFor(tx: string) {
    return this.receipts.get(tx)?.status ?? "unknown";
  }
  get busy() {
    return (
      this.running ||
      this.waiting.size > 0 ||
      !!this.pending ||
      !!this.queue.items.length ||
      this.stopRequested ||
      !!this.turnGuard
    );
  }
  private get allowReplies() {
    return this.access === "control" && !this.lab && this.info?.kind !== "lab";
  }
  append(role: Role, body: string, receipt?: string, at = Date.now()) {
    if (this.ended || !body.trim()) return;
    this.items.record(role, body, at, receipt, this.live && this.allowReplies);
    this.change();
  }
  clearLines(onlyTail = false) {
    if (onlyTail) this.items.clearTail();
    else this.items.clear();
    this.stream = "";
    this.saved = null;
    this.notice = "";
    this.change();
  }
  updateInfo(info: Partial<RoomInfo>) {
    this.info = { kind: this.lab ? "lab" : "share", short: this.id.slice(0, 8), ...this.info, ...info };
    this.change();
  }
  initManaged(info: RoomInfo) {
    if (this.welcomed || this.ended) throw new Fault(409, "session");
    this.welcomed = true;
    this.live = true;
    this.info = info;
    this.expires = this.started + 24 * 3600000;
    this.change();
  }
  fromAgent(role: "assistant" | "mac" | "phone", body: string, id: string, stop = "stop") {
    const base = { id, parentId: null, timestamp: new Date().toISOString() };
    if (role === "phone")
      this.receive({
        t: "entry",
        entry: {
          ...base,
          type: "custom_message",
          customType: COLLAB_PROMPT_MESSAGE_TYPE,
          content: body,
          display: true,
          details: { from: NAME },
        },
      });
    else
      this.receive({
        t: "entry",
        entry: {
          ...base,
          type: "message",
          message: {
            role: role === "mac" ? "user" : "assistant",
            content: body,
            stopReason: stop,
            timestamp: Date.now(),
          },
        } as unknown as SessionEntry,
      });
  }
  warning(text: string) {
    if (this.working || this.queue.items.length || this.turnGuard) {
      this.result = text === "本轮已停止。" ? "stopped" : "failed";
      this.interrupted(this.result);
    }
    this.notice = text;
    this.change();
  }
  private welcomed = false;
  get awaitingWelcome() {
    return !this.welcomed && !this.ended;
  }
  private left = 0;
  private working = false;
  private waiting = new Map<number, Prompt | undefined>();
  private pendingQuestion() {
    if (
      this.access !== "control" ||
      this.lab ||
      !this.live ||
      this.ended ||
      this.stopRequested ||
      this.info?.kind !== "share"
    )
      return;
    for (const [req, entry] of this.waiting) {
      if (!entry) return;
      return { req, entry };
    }
  }
  readQuestion(key: string) {
    this.expire();
    const item = this.pendingQuestion();
    requireThat(item && item.entry.public.id === key, 409, "resolved");
    requireThat(!item.entry.sent, 409, "answered");
    return item.entry.public;
  }
  reply(key: string, choice: unknown) {
    this.readQuestion(key);
    const { req, entry } = this.pendingQuestion()!;
    const value = answer(entry, choice);
    requireThat(value !== undefined, 400, "answer");
    // Set before dispatch. A lost receipt must not apply twice. OMP owns
    // the final outcome and withdraws the question with ui-request-end.
    entry.sent = true;
    this.change();
    this.dispatch({ t: "ui-response", reqId: req, value });
    return { status: "submitted" };
  }
  private items = new Transcript();
  private queue: QueueView = { revision: 0, items: [] };
  private turnGuard?: { id: string };
  private startTimer?: ReturnType<typeof setTimeout>;
  private seen = new Set<string>();
  private receipts = new Map<string, Receipt>();
  private pending: Pending | null = null;
  private saved: { id: string; text: string; uncertain: boolean } | null = null;
  private release?: ReturnType<typeof setTimeout>;
  private proofTimer?: ReturnType<typeof setTimeout>;
  private notice = "";
  private stream = "";
  private runningTools = new Map<string, number>();
  private stopRequested = false;
  private lastSend = { at: 0, hash: "" };
  live = false;
  ended = false;
  constructor(
    public alias: string,
    readonly access: Mode,
    private readonly expectedSession: string,
    private readonly dispatch: (msg: Outbound) => void,
    readonly change: () => void,
    private readonly drop: () => void,
    readonly lab = false,
    private readonly selectedMac?: { macKey: string; project: string; windowId?: string },
  ) {}
  beforeClose?: () => void;
  expire() {
    if (Date.now() >= this.expires) this.close();
  }
  close() {
    if (this.ended) return;
    try {
      this.beforeClose?.();
    } catch {
    } finally {
      this.beforeClose = undefined;
    }
    clearTimeout(this.release);
    clearTimeout(this.proofTimer);
    this.resetGuard();
    this.queue = { revision: 0, items: [] };
    this.saved = null;
    this.live = false;
    this.ended = true;
    this.items.clear();
    this.nativeUsage = undefined;
    this.stream = "";
    this.pending = null;
    this.receipts.clear();
    this.seen.clear();
    this.waiting.clear();
    this.runningTools.clear();
    this.backgroundJobs.clear();
    this.cancelWake();
    this.drop();
    this.change();
  }
  private state(s: SessionState) {
    if (this.queuedOnHost !== s.queuedMessageCount) this.actions++;
    this.queuedOnHost = s.queuedMessageCount;
    const m = s.model;
    const safe = (v: unknown) =>
      typeof v === "string" && /^[a-zA-Z0-9_.:@/+~-]{1,108}$/.test(v) ? v : undefined;
    const numeric = (v: unknown) =>
      typeof v === "number" && isFinite(v) && v >= 0 ? Math.round(v) : undefined;
    this.info = {
      ...this.info,
      kind: this.lab ? "lab" : "share",
      short: this.selectedMac?.macKey ?? this.id.slice(0, 8),
      ...this.selectedMac,
      model: safe(m?.id),
      provider: safe(m?.provider),
      effort: safe(s.thinkingLevel),
      tokens: numeric(s.contextUsage?.tokens),
      window: numeric(s.contextUsage?.contextWindow),
      yolo: this.lab ? true : undefined,
    };
    if (!this.working && !this.wake && !this.agentJobs && (s.isStreaming || s.isCompacting || s.isRetrying)) {
      this.turnBegan = Date.now();
      this.result = undefined;
      this.steps = 0;
      this.log.begin();
    }
    if (s.isStreaming) this.resetGuard();
    this.working = s.isStreaming || !!s.isCompacting || !!s.isRetrying || !!s.isAborting;
    if (s.isAborting) {
      this.result = "stopped";
      this.interrupted("stopped");
    }
    if (!this.working) {
      if (this.turnBegan && !this.running) this.log.stop(Date.now());
      this.info.executing = undefined;
      this.stream = "";
      this.runningTools.clear();
      this.stopRequested = false;
    }
  }
  private entry(e: SessionEntry, historical = false) {
    if (!e.id || this.seen.has(e.id)) return;
    this.seen.add(e.id);
    if (!historical && e.type === "custom_message" && e.customType === "async-result") {
      this.jobResults(e.details);
      this.resuming = false;
      if (!this.delegates.awaitingResult) this.cancelWake();
    }
    if (
      !historical &&
      e.type === "message" &&
      e.message.role === "toolResult" &&
      e.message.toolName === "bash"
    )
      this.trackJob(e.message.details);
    if (this.seen.size > 2048) this.seen.delete(this.seen.values().next().value!);
    let text = "",
      role: Role | undefined,
      receipt: string | undefined;
    if (
      e.type === "custom_message" &&
      e.customType === COLLAB_PROMPT_MESSAGE_TYPE &&
      (e.details as any)?.from === NAME &&
      e.display
    ) {
      text = textOnly(e.content);
      role = "phone";
      if (!historical && this.pending && this.pending.text === text) {
        receipt = this.pending.id;
        this.receipts.get(receipt)!.status = "observed";
        this.journal?.reply(receipt, true);
        clearTimeout(this.proofTimer);
        this.pending = null;
        this.notice = "";
      } else if (this.saved?.uncertain && this.saved.text === text) {
        receipt = this.saved.id;
        this.receipts.get(receipt)!.status = "observed";
        this.journal?.reply(receipt, true);
        this.saved = null;
        this.notice = "";
      }
    } else if (e.type === "message") {
      const m = e.message;
      if (m.role === "user" && !m.synthetic) {
        text = textOnly(m.content);
        role = "mac";
      }
      if (m.role === "assistant") {
        if (this.nativeUsage && !("synthetic" in m && m.synthetic)) this.nativeUsage.record(m);
        this.stream = "";
        if (!historical && (m.stopReason === "error" || m.stopReason === "aborted")) {
          this.result = m.stopReason === "aborted" ? "stopped" : "failed";
          this.interrupted(this.result);
          this.notice = m.stopReason === "aborted" ? "本轮已停止。" : "OMP 返回错误，请在 Mac 查看详情。";
        }
        if (m.stopReason === "stop" || m.stopReason === "length") {
          text = textOnly(m.content);
          role = "assistant";
        }
      }
    }
    if (!role || !text) return;
    if (role === "mac" || role === "phone") this.nativeUsage?.prompt();
    if (!historical && this.resuming && (role === "mac" || role === "phone")) this.newTurn();
    const at = historical ? Date.parse(e.timestamp) : Date.now();
    // On native re-attach the last non-synthetic human message is a better
    // estimate than the time the guest socket was opened. A verified upgrade
    // receipt, if present, will supply the exact clock.
    if (
      historical &&
      this.working &&
      role !== "assistant" &&
      Number.isFinite(at) &&
      at > 0 &&
      at <= Date.now()
    )
      this.turnBegan = at;
    const synthetic = e.type === "message" && "synthetic" in e.message && e.message.synthetic;
    this.items.record(
      role,
      text,
      Number.isFinite(at) ? at : Date.now(),
      receipt,
      this.allowReplies && !synthetic,
    );
  }
  receive(f: HostFrame) {
    if (this.ended) return;
    if (f.t === "bye") {
      this.close();
      return;
    }
    if (f.t === "error") {
      if (!this.live || f.resync) return this.close();
      this.interrupted("uncertain");
      this.uncertain();
      this.notice = "OMP 未确认操作，请核对电脑上的记录。";
      this.change();
      return;
    }
    if (f.t === "welcome") {
      if (
        this.welcomed ||
        f.proto !== COLLAB_PROTO ||
        f.header.id !== this.expectedSession ||
        (f.readOnly === true) !== (this.access === "view") ||
        !Number.isSafeInteger(f.entryCount) ||
        f.entryCount < 0
      )
        return this.close();
      this.welcomed = true;
      this.left = f.entryCount;
      this.live = this.left === 0;
      this.state(f.state);
      if (this.allowReplies) this.nativeUsage = new NativeUsage();
      this.change();
      return;
    }
    if (!this.welcomed) return;
    if (f.t === "snapshot-chunk") {
      // Only a deliberately selected desktop entry may surface prior conversation text.
      // Standard shares and the isolated fixture still consume counts only.
      if (this.live && !this.left && !f.entries.length && f.final) return;
      if (this.live || f.entries.length === 0 || f.entries.length > this.left) return this.close();
      if (this.selectedMac) {
        for (const entry of f.entries)
          if (entry.type === "message" || entry.type === "custom_message") this.entry(entry, true);
      }
      this.left -= f.entries.length;
      if (f.final !== (this.left === 0)) return this.close();
      this.live = this.left === 0;
      if (this.live) this.change();
      return;
    }
    if (!this.live) return;
    const hadChildren = this.agentJobs > 0;
    switch (f.t) {
      case "bus": {
        if (!this.canInspectAgents) return;
        const before = this.delegates.tick;
        this.delegates.bus(f.channel, f.data);
        if (this.delegates.tick === before) return;
        break;
      }
      case "state":
        this.state(f.state);
        break;
      case "ui-request":
        this.actions++;
        // Duplicate in-flight IDs are ambiguous. Defer them to the host.
        this.waiting.set(
          f.request.reqId,
          !this.waiting.has(f.request.reqId) && this.access === "control" && !this.lab
            ? question(f.request)
            : undefined,
        );
        break;
      case "ui-request-end":
        this.actions++;
        this.waiting.delete(f.reqId);
        break;
      case "entry":
        this.entry(f.entry);
        break;
      case "event": {
        const e = f.event;
        switch (e.type) {
          case "agent_start":
            this.resuming = (!!this.wake || hadChildren) && !this.pending;
            this.cancelWake();
            if (!this.resuming) this.newTurn();
            this.runningTools.clear();
            if (this.info) this.info.executing = undefined;
            this.resetGuard();
            this.actions++;
            this.working = true;
            this.notice = "";
            break;
          case "agent_end":
            this.resuming = false;
            this.delegates.settle();
            this.log.stop(Date.now());
            if (this.info) this.info.executing = undefined;
            this.actions++;
            this.working = false;
            this.stopRequested = false;
            this.stream = "";
            this.runningTools.clear();
            break;
          case "tool_execution_start":
            if (this.canInspectAgents && e.toolName === "task") this.delegates.open(e.toolCallId);
            this.actions++;
            if (!this.runningTools.has(e.toolCallId)) this.steps++;
            if (!this.runningTools.has(e.toolCallId)) this.runningTools.set(e.toolCallId, Date.now());
            this.log.start(e.toolCallId, e.toolName, this.runningTools.get(e.toolCallId)!);
            if (this.info) this.info.executing = this.log.executing;
            break;
          case "tool_execution_update": {
            if (!this.canInspectAgents || e.toolName !== "task") return;
            const before = this.delegates.tick;
            this.delegates.tool(e.toolCallId, e.partialResult);
            if (this.delegates.tick === before) return;
            break;
          }
          case "tool_execution_end": {
            if (this.canInspectAgents && e.toolName === "task")
              this.delegates.tool(e.toolCallId, e.result, true, e.isError);
            const background =
              (e.toolName === "task" && this.agentJobs > 0) ||
              (e.toolName === "bash" && this.trackJob((e.result as { details?: unknown } | null)?.details));
            const began = this.runningTools.get(e.toolCallId);
            this.runningTools.delete(e.toolCallId);
            this.log.finish(
              e.toolCallId,
              background
                ? "background"
                : e.isError === true
                  ? "failed"
                  : e.isError === false
                    ? "done"
                    : "ended",
              Date.now(),
            );
            if (this.info) this.info.executing = this.log.executing;
            // RPC workspaces already append their own receipts. For selected
            // native hosts only the tool name, outcome and elapsed time travel.
            if (this.selectedMac && began !== undefined) {
              const name = /^[a-zA-Z0-9_.:-]{1,48}$/.test(e.toolName) ? e.toolName : "tool";
              const done = background
                ? "转入后台"
                : e.isError === true
                  ? "失败"
                  : e.isError === false
                    ? "完成"
                    : "结束";
              this.append(
                "tool",
                name + "  " + done + "  " + (Math.max(0, Date.now() - began) || "<1") + " ms",
              );
            }
            break;
          }
          case "message_update":
            if (e.message.role !== "assistant") return;
            this.stream = compactText(textOnly(e.message.content), true);
            break;
          case "message_end":
            if (e.message.role !== "assistant") return;
            this.stream = "";
            break;
          default:
            return;
        }
        break;
      }
      default:
        return;
    }
    if (hadChildren || (f.t === "event" && f.event.type === "agent_end")) this.waitForParent();
    this.scheduleQueued();
    this.change();
  }
  checkReply(row: string, revision: number) {
    this.expire();
    requireThat(this.live && !this.ended && this.allowReplies, 410, "closed");
    requireThat(this.items.generation === revision && this.items.hasReply(row), 409, "historyChanged");
  }
  replyPart(row: string, offset: number, revision: number) {
    this.checkReply(row, revision);
    requireThat(Number.isSafeInteger(offset), 400, "format");
    const part = this.items.replyPart(row, offset);
    requireThat(part, 400, "format");
    return part;
  }
  locate(
    point: import("./reading.ts").LocationRequest["point"],
    seen?: import("./reading.ts").Point,
    mode?: import("./reading.ts").LocationRequest["mode"],
  ) {
    this.expire();
    requireThat(this.live && !this.ended && !this.lab && this.access === "control", 410, "closed");
    const page =
      mode === "count" && !("after" in point)
        ? this.items.changes(this.id, point)
        : "start" in point
          ? undefined
          : this.items.locate(this.id, point, seen, mode === "place");
    requireThat(page, 409, "historyChanged");
    return page;
  }
  earlier(cursor: string) {
    this.expire();
    requireThat(this.live && !this.ended, 410, "closed");
    requireThat(typeof cursor === "string" && idPattern.test(cursor), 400, "format");
    const page = this.items.before(cursor);
    requireThat(page, 409, "historyChanged");
    return page;
  }
  restoreProgress(p?: { start: number; steps: number }) {
    if (
      !p ||
      !this.selectedMac ||
      !this.live ||
      this.ended ||
      !this.pendingQuestion() ||
      !Number.isSafeInteger(p.start) ||
      p.start <= 0 ||
      p.start > Date.now() ||
      !Number.isSafeInteger(p.steps) ||
      p.steps < 0
    )
      return;
    this.turnBegan = p.start;
    this.steps = Math.max(this.steps, p.steps);
    this.change();
  }
  private resetGuard() {
    clearTimeout(this.startTimer);
    this.turnGuard = undefined;
  }
  pauseQueue(reason: Pause) {
    clearTimeout(this.release);
    if (!this.queue.items.length || this.queue.paused) return;
    this.queue = { ...this.queue, paused: reason, revision: this.queue.revision + 1 };
    this.change();
  }
  private interrupted(reason: Pause) {
    this.resetGuard();
    // A single unsent stop retains the existing "restore to composer" flow.
    if (this.queue.items.length === 1 && reason === "stopped" && !this.saved?.uncertain) this.cancelQueued();
    else this.pauseQueue(reason);
  }
  // Manual /cancel withdraws the next message; revoking access drops all
  // held work. Neither operation ever replays something that left the Mac.
  cancelQueued(save = true) {
    clearTimeout(this.release);
    const old = this.queue.items;
    if (!old.length) return;
    const removed = save ? old.slice(0, 1) : old;
    if (save) this.journal?.queue(old, old.slice(1));
    for (const p of removed) this.receipts.get(p.id)!.status = "cancelled";
    if (save && !this.saved?.uncertain) this.saved = { id: old[0].id, text: old[0].text, uncertain: false };
    const items = old.slice(removed.length);
    this.queue = {
      items,
      revision: this.queue.revision + 1,
      ...(items.length ? { paused: "manual" as const } : {}),
    };
    this.lastSend = { at: 0, hash: "" };
    this.change();
  }
  changeQueue(revision: number, edit: QueueEdit) {
    this.expire();
    requireThat(this.live && !this.ended, 410, "closed");
    requireThat(this.access === "control", 403, "view");
    requireThat(this.queue.revision === revision && this.queue.items.length, 409, "queueStale");
    requireThat(validQueueEdit(edit), 400, "format");
    if (edit.kind === "resume")
      requireThat(!this.stopRequested && !this.waiting.size && !this.pending, 409, "busy");
    if (edit.kind === "replace") {
      requireThat(this.receipts.size < 1024, 429, "budget");
      requireThat(!this.pending || this.pending.text !== edit.text.trim(), 409, "repeat");
      requireThat(!(this.saved?.uncertain && this.saved.text === edit.text.trim()), 409, "uncertain");
    }
    const next = applyQueueEdit(this.queue, edit);
    requireThat(next, 409, "queueStale");
    this.journal?.queue(this.queue.items, next.items);
    for (const p of this.queue.items)
      if (!next.items.some((x) => x.id === p.id)) this.receipts.get(p.id)!.status = "cancelled";
    for (const p of next.items)
      if (!this.receipts.has(p.id))
        this.receipts.set(p.id, { hash: hash("followUp\0" + p.text), status: "queued" });
    this.queue = next;
    this.lastSend = { at: 0, hash: "" };
    this.scheduleQueued();
    this.change();
    return { revision: next.revision };
  }
  private canRelease() {
    return (
      this.live &&
      !this.ended &&
      !this.pending &&
      !this.turnGuard &&
      !this.queue.paused &&
      !this.running &&
      !this.stopRequested &&
      !this.waiting.size &&
      !this.runningTools.size &&
      !this.queuedOnHost
    );
  }
  private scheduleQueued() {
    clearTimeout(this.release);
    const p = this.queue.items[0];
    if (!p || !this.canRelease()) return;
    this.release = setTimeout(() => {
      this.expire();
      if (!this.canRelease() || this.queue.items[0] !== p) return;
      try {
        this.journal?.dispatch(p, true, true);
      } catch {
        this.pauseQueue("uncertain");
        this.notice = "队列已暂停。请在任务中心核对本机记录。";
        this.change();
        return;
      }
      this.queue = { revision: this.queue.revision + 1, items: this.queue.items.slice(1) };
      this.pending = { ...p, status: "sending", at: Date.now() };
      this.receipts.get(p.id)!.status = "sending";
      // A prompt echo proves delivery, not completion. The next held item
      // must also wait for the host to start and then finish this turn.
      this.turnGuard = { id: p.id };
      this.startTimer = setTimeout(() => {
        if (this.turnGuard?.id !== p.id || this.ended) return;
        this.resetGuard();
        this.pauseQueue("uncertain");
        this.change();
      }, 21000);
      this.startTimer.unref();
      try {
        this.dispatchPrompt(this.pending);
      } catch {
        this.uncertain();
      }
      this.change();
    }, 220);
    this.release.unref();
  }
  private dispatchPrompt(p: Pending, images?: ImageContent[]) {
    this.dispatch({
      t: "prompt",
      text: p.text,
      ...(images?.length ? { images } : {}),
      ...(p.action === "followUp" ? { followUp: true as const } : {}),
    });
    clearTimeout(this.proofTimer);
    this.proofTimer = setTimeout(() => {
      if (this.pending !== p || p.status !== "sending" || this.ended) return;
      this.uncertain();
      this.notice = "未确认送达。请先核对 Mac，会话不会自动重发。";
      this.change();
    }, 20000);
    this.proofTimer.unref();
  }
  private uncertain() {
    const p = this.pending;
    if (p) {
      this.resetGuard();
      this.pauseQueue("uncertain");
      clearTimeout(this.proofTimer);
      this.receipts.get(p.id)!.status = "unknown";
      this.journal?.reply(p.id, false);
      this.saved = { id: p.id, text: p.text, uncertain: true };
      this.pending = null;
    }
  }
  snapshot() {
    const prompt = this.pendingQuestion()?.entry;
    const jobs = this.backgroundJobs.size + this.agentJobs;
    const agents = this.canInspectAgents ? this.delegates.counts() : undefined;
    return {
      ...(prompt ? { question: { id: prompt.public.id, sent: prompt.sent } } : {}),
      id: this.id,
      alias: this.alias,
      info: this.info ? { ...this.info } : undefined,
      access: this.access,
      expires: this.expires,
      lab: this.lab,
      working: this.running,
      ...(!this.working && jobs ? { background: jobs } : {}),
      ...(agents ? { agents, agentTick: this.delegates.tick } : {}),
      waiting: this.waiting.size > 0,
      ...(this.running && this.turnBegan ? { progress: { start: this.turnBegan, steps: this.steps } } : {}),
      tool: this.runningTools.size > 0,
      stopping: this.stopRequested,
      rows: this.items.tail(),
      ...(this.items.generation ? { historyRevision: this.items.generation } : {}),
      ...(this.items.more ? { earlier: true } : {}),
      ...(this.items.truncated ? { clipped: true } : {}),
      stream: this.stream,
      pending: this.pending
        ? { ...this.pending }
        : this.queue.items[0] && !this.queue.paused
          ? { ...this.queue.items[0] }
          : null,
      ...(this.queue.items.length
        ? { queue: { ...this.queue, items: this.queue.items.map((x) => ({ ...x })) } }
        : {}),
      saved: this.saved ? { ...this.saved } : null,
      notice: this.notice,
    };
  }
  send(id: string, action: Action, raw: string, images?: ImageContent[], metadataOnly = false) {
    this.expire();
    requireThat(this.live && !this.ended, 410, "closed");
    requireThat(this.access === "control", 403, "view");
    requireThat(typeof id === "string" && idPattern.test(id) && typeof raw === "string", 400, "format");
    requireThat(action === "followUp" || action === "steer" || action === "stop", 400, "action");
    const text = raw.trim();
    requireThat(
      action === "stop"
        ? raw === ""
        : text.length > 0 &&
            raw.length <= (images ? 3600 : 2000) &&
            !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw),
      400,
      "text",
    );
    requireThat(action === "stop" || !/^[\/／]/u.test(text), 400, "command");
    const digest = hash(action + "\0" + raw);
    const old = this.receipts.get(id);
    if (old) {
      requireThat(old.hash === digest, 409, "conflict");
      return { status: old.status, duplicate: true };
    }
    requireThat(this.receipts.size < 1024, 429, "budget");
    const now = Date.now();
    if (action === "stop") {
      requireThat(this.working && !this.stopRequested, 409, "idle");
      this.interrupted("stopped");
      this.stopRequested = true;
      this.result = "stopped";
    } else {
      requireThat(!this.waiting.size && !this.stopRequested, 409, "waiting");
      requireThat(!this.pending, 409, "pending");
      requireThat(!this.turnGuard || action === "followUp", 409, "pending");
      if (action === "followUp" && (this.running || this.queue.items.length || this.turnGuard)) {
        requireThat(!images?.length, 409, "busy");
        requireThat(this.queue.items.length < maxHeld, 409, "queueFull");
        requireThat(!this.queue.items.some((x) => x.text === text), 409, "repeat");
      }
      requireThat(!(now - this.lastSend.at < 3000 && this.lastSend.hash === hash(text)), 409, "repeat");
      requireThat(!(this.saved?.uncertain && this.saved.text === text), 409, "uncertain");
      this.lastSend = { at: now, hash: hash(text) };
      if (action === "followUp" && (this.running || this.queue.items.length || this.turnGuard)) {
        const held: Held = { id, text, at: now, action, status: "queued" };
        this.journal?.queue(this.queue.items, [...this.queue.items, held]);
        this.receipts.set(id, { hash: digest, status: "queued" });
        this.queue = { ...this.queue, revision: this.queue.revision + 1, items: [...this.queue.items, held] };
        this.scheduleQueued();
        this.change();
        return { status: "queued" as const, duplicate: false };
      }
      this.journal?.dispatch({ id, text }, false, !images?.length && !metadataOnly);
      this.saved = null;
      this.pending = { id, text, at: now, action, status: "sending" };
      this.notice = "";
    }
    const receipt: Receipt = { hash: digest, status: action === "stop" ? "requested" : this.pending!.status };
    this.receipts.set(id, receipt);
    try {
      if (action === "stop") this.dispatch({ t: "abort" });
      else if (this.pending!.status !== "queued") this.dispatchPrompt(this.pending!, images);
    } catch {
      receipt.status = "unknown";
      this.uncertain();
      if (action === "stop") this.stopRequested = false;
      this.notice = "连接中断，送达情况待核对。";
    }
    this.change();
    return { status: receipt.status, duplicate: false };
  }
}
