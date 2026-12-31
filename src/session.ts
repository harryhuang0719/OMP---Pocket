import { Delegates } from "./delegates.ts";
import { HostJobs, type Source } from "./host-jobs.ts";
import type { Processes } from "./memory.ts";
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
import { Brief, byPerson, clip, isolatedText, outward, trouble, troubleText, type Reason } from "./brief.ts";
import { createHash } from "node:crypto";

import type { ImageContent } from "@oh-my-pi/pi-wire";
export type Mode = "view" | "control";
export type Action = "followUp" | "steer" | "stop";
export type Outbound = Extract<GuestFrame, { t: "prompt" | "abort" | "ui-response" }>;
export type Role = "phone" | "mac" | "assistant" | "command" | "output" | "tool" | "error";
type Run = { kind: string; start: number; at: number; reply: boolean };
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
// What is typed on this computer has no device.
export const thisHost = "host";
// A message that OMP did not get, or may not have got. `by`: the device that wrote it.
type Kept = { id: string; text: string; uncertain: boolean; by?: string };

// Persist intent before crossing the OMP boundary. A process restart can
// restore a held queue for review, never a command that may have been sent.
export interface Journal {
  by(id: string): string | undefined;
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
  // How long an unused link to a session on this computer stays. Counted from
  // the last finished task, and never cutting off one that is still going.
  static readonly linkMs = 12 * 3600_000;
  private static readonly longestMs = 7 * 86400_000;
  info?: RoomInfo;
  private actions = 0;
  private result: "failed" | "stopped" | undefined;
  private steps = 0;
  private readonly log = new RunLog();
  private readonly brief = new Brief();
  get outcome() {
    return this.brief.outcome;
  }
  // When a person last wrote here, by whatever means. History does not count.
  wrote = 0;
  // The last run ended with a question to the owner, who has not written since. Alerts,
  // the workbench and everything that closes a window by itself read this one state.
  get asks() {
    return !this.answered && this.brief.asks(this.tasking ? this.turnBegan : undefined);
  }
  // A message on its way is the answer already.
  private get answered() {
    return !!this.pending || this.queuedOnHost > 0 || (this.queue.items.length > 0 && !this.queue.paused);
  }
  get askedAt() {
    return this.brief.askedAt;
  }
  // The owner leaves the question of this time at that, or takes that back. OMP is not told.
  settle(at: number, value = true) {
    if (this.brief.settle(at, value)) this.change();
  }
  // Is this the run in which OMP asked what is still open? Then its result carries the
  // question, whatever OMP has said or done by itself since.
  carries({ kind, start, at }: Omit<Run, "reply">) {
    const { askedAt } = this.brief;
    return kind === "finished" && this.asks && askedAt >= start - 150 && askedAt <= at;
  }
  // One line about the latest finished run, for the home page.
  summary(run: Run, asks = this.carries(run)): { why?: Reason; until?: number; note?: string; asks?: true } {
    const { kind, start, at, reply } = run;
    const { outcome } = this.brief,
      cause = kind === "failed" && this.brief.cause(start, at);
    if (cause) return { why: cause.kind, until: cause.until };
    if (kind !== "finished") return {};
    const { line, ask, note } = this.say(kind, 0);
    // While an earlier result has the question, this one has only what its own run said.
    const from = asks || !this.asks ? 0 : start - 150;
    // OMP may have said more since, in a run of its own that is still going on.
    const said =
      reply && outcome && outcome.at <= at
        ? [outcome.at >= from ? line : "", (outcome.noted ?? 0) <= at ? note : ""]
        : [];
    const text = [asks ? ask : "", ...said]
      .filter((s) => s && /[\p{L}\p{N}]/u.test(s))
      .join(" ")
      .replace(/([。？！]) /g, "$1");
    return { ...(text ? { note: clip(text, 120) } : {}), ...(asks ? { asks } : {}) };
  }
  // Why a run failed and what to do now.
  advice(run: Run): { notice?: string; until?: number } {
    const { why, until } = this.summary(run);
    return why ? { notice: this.reasonText(why), ...(until ? { until } : {}) } : {};
  }
  // Read only while an alert is being written. push.ts decides which device may see it.
  say(kind: string, start: number, extra?: { leftover?: number; still?: number }) {
    const open = this.pendingQuestion()?.entry;
    const words = this.brief.say(kind, start, open && !open.sent ? open.public : undefined, extra);
    return words.ask && kind === "finished" && !this.asks ? { ...words, ask: "" } : words;
  }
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
      this.run ||
      this.loop ||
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
    this.brief.go();
    this.delegates.begin();
    this.log.begin();
    this.result = undefined;
    this.steps = 0;
    this.turnBegan = Date.now();
  }
  private turnBegan = 0;
  // OMP ends every model loop with agent_end and says whether the run is over.
  // "open": a retry, a continuation or outside work resumes it. "over": nothing
  // will. undefined: a loop is active, or an older OMP that does not say.
  private run?: "open" | "over";
  // An error or abort OMP has recorded but may still recover from.
  private verdict?: "failed" | "stopped";
  private retry = 0;
  // Start of the finished run after which OMP went on by itself.
  private after = 0;
  // Whether it did, or the owner wrote on the Mac, shows in the frame after the start.
  private unclear = false;
  // Compaction between two runs is upkeep, not a task of the owner.
  private upkeep = false;
  private get tasking() {
    return this.running && !this.upkeep;
  }
  // Never forward commands, arguments or output.
  private readonly jobs = new HostJobs();
  watchProcesses(read: () => Processes | undefined) {
    this.jobs.processes = read;
  }
  private get running() {
    if (this.working || this.run === "open" || this.loop) return true;
    return this.run !== "over" && (this.jobs.waiting > 0 || this.agentJobs > 0 || !!this.wake);
  }
  // Commands and child agents that go on although the run is over.
  get leftover() {
    if (this.running || !this.live || this.info?.kind !== "share" || this.lab) return 0;
    return this.jobs.left() + this.agentJobs;
  }
  // What goes on in the background, as the agent describes it.
  get backgroundWork() {
    return this.running ? this.jobs.work(true) : this.leftover ? this.jobs.work() : [];
  }
  private get awaited() {
    return this.jobs.expected + this.agentJobs;
  }
  // The three below are for the list of who waits for the owner. The next word is with OMP: it works,
  // it has a message coming, or it still has to report on work that this link did not see begin.
  get underway() {
    return this.tasking || this.answered || !!this.turnGuard || (!this.run && this.awaited > 0);
  }
  // The form or approval that OMP asked for first, by its number.
  get openRequest() {
    return this.waiting.size ? String(Math.min(...this.waiting.keys())) : undefined;
  }
  // A new link gets the conversation first and what is open after that, and OMP does not say when that
  // is all. So a link without a question counts only after a moment.
  get told() {
    return this.live && !this.ended && (this.waiting.size > 0 || this.linked >= 3);
  }
  private linked = 0; // In ticks, as below.
  // Once a second, for what OMP does not say: `/clear` on the Mac drops a
  // waiting run with its jobs, and a quick command just ends. A Stop during the
  // wait takes effect at once, so never keep the phone locked for long.
  private paused = 0;
  private pausedFor = 0;
  private unnamed = false; // OMP waits for something it gave no id.
  // A model loop began and OMP has not sent its end. After a job's report OMP
  // calls itself idle before its stop hooks run, and a hook can go on working.
  private loop = false;
  // The run was given up without its end from OMP, which may still be at work.
  unended = false;
  private shownLeftover = 0;
  tick() {
    if (this.live) this.linked++;
    const endless = this.retry || this.agentJobs || this.unnamed,
      limit = this.stopRequested ? 10_000 : endless ? Infinity : this.jobs.patience,
      same = (this.run === "open" || this.loop) && !this.working && this.awaited === this.pausedFor;
    // Counted in ticks, so the time this computer sleeps is left out. When a job
    // ends, OMP goes on in a moment or never, so the count starts again.
    this.paused = same ? this.paused + 1 : 0;
    this.pausedFor = this.awaited;
    if (this.paused * 1000 > limit) {
      const lost = this.loop && !this.stopRequested; // Its last word stands.
      this.unended = this.loop || this.stopRequested;
      this.run = "over";
      this.loop = false;
      if (lost) this.finishRun();
      else this.judge("stopped");
      this.scheduleQueued(); // No frame may come any more to do it.
    } else if (this.leftover === this.shownLeftover) return;
    this.shownLeftover = this.leftover;
    this.change();
  }
  private jobDetails(details: unknown, source: Source) {
    const { started, settled } = this.jobs.note(details, source),
      live = source.at === undefined;
    const helpers =
      live && settled.length && this.canInspectAgents ? this.delegates.jobs({ jobs: settled }) : undefined;
    for (const { jobId, status } of settled) {
      const known = this.jobs.settle(jobId);
      // A child agent has its own list. OMP's report names it all the same.
      if (status === "failed" && (known || source.delivered || helpers?.has(jobId))) this.brief.broke = true;
      if (!known || !live) continue;
      const ok = status === "completed",
        stopped = status === "cancelled";
      // The agent reads this outcome and has the last word on the task. Only
      // an OMP that ended its turn without saying more leaves it to the job.
      if (!ok && !this.working && !this.run && !this.loop) {
        this.result = stopped ? "stopped" : "failed";
        this.interrupted(this.result);
      }
      if (this.selectedMac) this.append("tool", "后台任务  " + (ok ? "完成" : stopped ? "已停止" : "失败"));
      this.actions++;
    }
    return started;
  }
  // OMP retries an overloaded model, and goes on after an interjection. The
  // outcome of a task is what stands when its run is over.
  private judge(verdict: "failed" | "stopped") {
    this.verdict = verdict;
    if (!this.working && this.run !== "open" && !this.loop) this.finishRun();
  }
  private finishRun() {
    this.log.stop(Date.now());
    // An error that OMP was about to retry when the owner stopped it is no failure.
    const verdict = this.stopRequested ? "stopped" : this.verdict;
    this.brief.end(!verdict);
    this.verdict = undefined;
    this.stopRequested = false;
    this.retry = 0;
    if (this.run === "over") this.jobs.release(verdict === "stopped");
    if (!this.lab && this.info?.kind === "share")
      this.expires = Math.max(this.expires, Date.now() + Session.linkMs);
    if (!verdict) return;
    this.result = verdict;
    this.interrupted(verdict);
    this.notice = verdict === "stopped" ? "本轮已停止。" : this.reasonText(this.brief.failure?.kind);
  }
  private reasonText(kind: Reason = "other") {
    return (this.info?.kind === "workspace" && isolatedText[kind]) || troubleText[kind];
  }
  get taskState() {
    return {
      id: this.id,
      working: this.tasking,
      waiting: this.needsInput,
      stopping: this.stopRequested,
      result: this.result,
      steps: this.steps,
      start: this.turnBegan,
      after: this.after,
      unclear: this.unclear,
      asks: this.asks,
      adds: this.brief.adds,
      leftover: this.leftover,
      backgroundWork: this.backgroundWork,
      tool: this.info?.executing,
      live: this.live && !this.ended,
      mark: this.brief.mark,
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
    return !!(
      this.pending ||
      this.kept.length ||
      this.turnGuard ||
      this.queue.items.length ||
      this.queuedOnHost
    );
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
      !this.kept.length &&
      this.queuedOnHost === 0
    );
  }
  // Closing the window now would cut nothing short, and take no question away.
  get closable() {
    return this.releasable && !this.leftover && !this.unended && !this.asks;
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
    else {
      this.items.clear();
      this.brief.begin(); // A question goes with its conversation.
    }
    this.stream = "";
    this.kept = [];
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
      this.brief.end(false);
      this.interrupted(this.result);
    }
    this.notice = text;
    this.change();
  }
  // Failures that OMP reports beside the messages, not in one.
  private overflow = false;
  failed(cause: unknown) {
    this.brief.fails(cause);
    this.warning(this.reasonText(this.brief.failure?.kind));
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
  private release?: ReturnType<typeof setTimeout>;
  private proofTimer?: ReturnType<typeof setTimeout>;
  private notice = "";
  private stream = "";
  private runningTools = new Map<string, number>();
  private stopRequested = false;
  private lastSend = { at: 0, hash: "" };
  live = false;
  ended = false;
  // The title in OMP, "" for none. The alias of a session on the Mac may be its folder with a number.
  called?: string;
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
  // Whether the OMP behind it still runs, where Pocket knows its process.
  hostRuns?: () => boolean;
  // OMP ended the connection, not Pocket.
  cut = false;
  hungUp() {
    if (this.ended) return;
    this.cut = true;
    this.close();
  }
  expire() {
    const now = Date.now();
    if (now < this.expires) return;
    const inUse =
      this.live &&
      !this.lab &&
      (this.running || this.needsInput || this.hasUnsettledInput || !!this.leftover || this.asks);
    if (inUse && now < this.started + Session.longestMs) this.expires = now + 10 * 60_000;
    else this.close();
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
    this.kept = [];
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
    this.jobs.clear();
    this.cancelWake();
    this.drop();
    this.change();
  }
  private state(s: SessionState) {
    if (this.queuedOnHost !== s.queuedMessageCount) this.actions++;
    this.queuedOnHost = s.queuedMessageCount;
    this.called = typeof s.sessionName === "string" ? s.sessionName : "";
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
    const idle = !this.tasking;
    // A new link knows of no run. Unless OMP was at work already, there was none.
    this.upkeep =
      this.run !== "open" &&
      !this.loop &&
      (!this.working || this.upkeep) &&
      !!s.isCompacting &&
      !s.isStreaming &&
      !s.isRetrying;
    if (idle && !this.upkeep && (s.isStreaming || s.isCompacting || s.isRetrying)) {
      this.turnBegan = Date.now();
      this.result = undefined;
      this.steps = 0;
      this.log.begin();
    }
    if (s.isStreaming) {
      this.resetGuard();
      this.loop = true; // Its end is still to come, also when Pocket has linked in the middle.
    }
    this.working = s.isStreaming || !!s.isCompacting || !!s.isRetrying || !!s.isAborting;
    if (s.isAborting) this.verdict = "stopped";
    if (!this.working) {
      this.info.executing = undefined;
      this.stream = "";
      this.runningTools.clear();
      if (this.run !== "open" && !this.loop) {
        this.stopRequested = false;
        if (this.verdict) this.finishRun();
        else if (this.turnBegan && !this.running) this.log.stop(Date.now());
      }
    }
  }
  private entry(e: SessionEntry, historical = false) {
    if (!e.id || this.seen.has(e.id)) return;
    this.seen.add(e.id);
    // The journal shows what was started before this link was opened.
    const written = historical ? Date.parse(e.timestamp) || 0 : undefined;
    if (e.type === "custom_message" && e.customType === "async-result") {
      this.jobDetails(e.details, { at: written, delivered: true });
      if (!historical) {
        this.resuming = false;
        if (!this.delegates.awaitingResult) this.cancelWake();
      }
    }
    if (e.type === "message" && e.message.role === "assistant") this.jobs.calls(e.message.content);
    if (e.type === "message" && e.message.role === "toolResult")
      this.jobDetails(e.message.details, { at: written, call: e.message.toolCallId });
    if (this.seen.size > 2048) this.seen.delete(this.seen.values().next().value!);
    let text = "",
      role: Role | undefined,
      receipt: string | undefined;
    const at = historical ? Date.parse(e.timestamp) : Date.now();
    this.brief.entry(e, at || Date.now(), historical);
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
      } else {
        const late = this.doubtful(text);
        if (late) {
          receipt = late.id;
          this.receipts.get(receipt)!.status = "observed";
          this.journal?.reply(receipt, true);
          this.kept = this.kept.filter((x) => x !== late);
          this.notice = "";
        }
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
        if (!historical) {
          this.resuming = false;
          if (m.stopReason === "error" || m.stopReason === "aborted")
            this.judge(m.stopReason === "aborted" ? "stopped" : "failed");
          else {
            this.verdict = undefined;
            this.retry = 0;
          }
        }
        if (m.stopReason === "stop" || m.stopReason === "length") {
          text = textOnly(m.content);
          role = "assistant";
        }
      }
    }
    if (!historical && (e.type === "message" || e.type === "custom_message")) this.unclear = false;
    if (byPerson(e)) {
      if (!historical) {
        this.wrote = Date.now();
        this.after = 0;
        if (this.resuming) this.newTurn();
      }
      // On native re-attach the last message from a person is a better
      // estimate than the time the guest socket was opened. A verified upgrade
      // receipt, if present, will supply the exact clock.
      else if (this.working && at > 0 && at <= Date.now()) this.turnBegan = at;
    }
    if (!role || !text) return;
    if (role !== "assistant") this.nativeUsage?.prompt();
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
    if (f.t === "bye") return this.hungUp();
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
      } else
        // A window shared from the Mac shows no history here. Only the opaque job numbers are read.
        for (const e of f.entries) {
          const at = Date.parse(e.timestamp) || 0;
          if (e.type === "custom_message" && e.customType === "async-result")
            this.jobDetails(e.details, { at, delivered: true });
          else if (e.type === "message" && e.message.role === "toolResult")
            this.jobDetails(e.message.details, { at, call: e.message.toolCallId });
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
        this.brief.asked(f.request, this.waiting.get(f.request.reqId)?.public);
        break;
      case "ui-request-end":
        this.actions++;
        this.waiting.delete(f.reqId);
        this.brief.answered(f.reqId);
        break;
      case "entry":
        this.entry(f.entry);
        break;
      case "event": {
        const e = f.event;
        this.brief.event(e);
        switch (e.type) {
          case "agent_start":
            this.resuming = !this.pending && (this.run ? this.run === "open" : !!this.wake || hadChildren);
            this.after = this.run === "over" && !this.pending ? this.turnBegan : 0;
            this.unclear = this.after > 0;
            this.run = undefined;
            this.unnamed = false;
            this.paused = 0;
            this.loop = true;
            this.upkeep = false;
            this.stopRequested = false;
            this.cancelWake();
            if (this.resuming) this.log.resume();
            else this.newTurn();
            this.runningTools.clear();
            if (this.info) this.info.executing = undefined;
            this.resetGuard();
            this.actions++;
            this.working = true;
            this.notice = "";
            break;
          case "agent_end": {
            // Sent on every link, see docs/rpc.md of OMP, but not in its wire types.
            const { isTerminal } = e as { isTerminal?: boolean };
            // No loop was active and work OMP would report on still runs: the
            // owner pressed Esc on the Mac to end the wait.
            if (isTerminal && !this.working && this.awaited) this.verdict = "stopped";
            this.resuming = this.unclear = this.unended = false;
            this.loop = false;
            this.delegates.settle();
            if (this.info) this.info.executing = undefined;
            this.actions++;
            this.working = false;
            this.stream = "";
            this.runningTools.clear();
            this.run = isTerminal === false ? "open" : isTerminal === true ? "over" : undefined;
            this.unnamed = this.run === "open" && !this.awaited;
            if (this.run !== "open") this.finishRun();
            break;
          }
          case "auto_retry_start" as string:
            this.retry = Number((e as { attempt?: unknown }).attempt) || 1;
            break;
          case "auto_retry_end" as string: {
            const { success, finalError } = e as { success?: unknown; finalError?: unknown };
            // Esc on the Mac between two attempts. OMP has no other sign of it.
            if (finalError === "Retry cancelled") this.verdict = "stopped";
            else if (success === false && !this.verdict) {
              // The model sent nothing several times. OMP gives up without an error entry.
              this.brief.fails(finalError);
              this.verdict = "failed";
            }
            break;
          }
          case "tool_execution_start":
            this.unclear = false;
            if (this.canInspectAgents && e.toolName === "task") this.delegates.open(e.toolCallId);
            this.actions++;
            if (!this.runningTools.has(e.toolCallId)) this.steps++;
            if (!this.runningTools.has(e.toolCallId)) this.runningTools.set(e.toolCallId, Date.now());
            this.log.start(
              e.toolCallId,
              e.toolName,
              this.runningTools.get(e.toolCallId)!,
              outward(e.intent, 100),
            );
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
              this.jobDetails((e.result as { details?: unknown } | null)?.details, { call: e.toolCallId });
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
            this.retry = 0; // The model answers again.
            this.unclear = false;
            this.stream = compactText(textOnly(e.message.content), true);
            break;
          case "message_end":
            if (e.message.role !== "assistant") return;
            this.stream = "";
            break;
          case "auto_compaction_start":
            this.overflow = e.reason === "overflow";
            return;
          case "auto_compaction_end":
            // The model refused the conversation and this way to shorten it did
            // not work. OMP tries the next one, or the run ends without an error
            // entry. So the end of the run decides, and an answer clears it.
            if (this.overflow && !e.willRetry && !e.aborted) {
              this.brief.fails("maximum context");
              this.judge("failed");
            }
            return;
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
  gives(row: string, path: string) {
    return this.items.gives(row, path);
  }
  hasRow(row: string) {
    return this.items.has(row);
  }
  recentReply(test: (text: string) => boolean) {
    return this.items.recent(test);
  }
  get lastRow() {
    return this.items.last?.id;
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
  // `tx`: the request to stop. What another device had lined up only waits.
  private interrupted(reason: Pause, tx?: string) {
    this.resetGuard();
    const { items, paused } = this.queue,
      own = tx ? this.journal?.by(tx) === this.journal?.by(items[0]?.id ?? "") : !paused;
    const by = this.journal?.by(items[0]?.id ?? "");
    if (
      items.length === 1 &&
      reason === "stopped" &&
      own &&
      !this.kept.some((x) => x.uncertain && x.by === by)
    )
      this.cancelQueued();
    else this.pauseQueue(reason);
  }
  private kept: Kept[] = [];
  private keep({ id, text }: Pending, uncertain: boolean) {
    const by = this.journal?.by(id);
    this.kept = [
      ...this.kept.filter((x) => x.by !== by || x.uncertain !== uncertain),
      { id, text, uncertain, by },
    ];
  }
  private doubtful(text: string) {
    return this.kept.find((x) => x.uncertain && x.text === text);
  }
  // The devices that sent these have lost their access. Nothing that left the Mac is replayed.
  // `all`: no device is left to look after the queue.
  withdraw(gone: (id: string) => boolean = () => true, all = false) {
    const kept = this.kept.filter((x) => !gone(x.id));
    if (kept.length < this.kept.length) {
      this.kept = kept;
      this.change();
    }
    const items = this.queue.items.filter((p) => !all && !gone(p.id));
    if (items.length === this.queue.items.length) return;
    for (const p of this.queue.items) if (!items.includes(p)) this.receipts.get(p.id)!.status = "cancelled";
    this.queue = {
      ...(items.length ? this.queue : {}),
      items,
      revision: this.queue.revision + 1,
    };
    this.lastSend = { at: 0, hash: "" };
    this.scheduleQueued();
    this.change();
  }
  // The device whose /cancel stopped the queue. When it has nothing left there, the others go on.
  private waitsFor?: string;
  // Manual /cancel withdraws the next message that this device wrote. What the others wrote goes on.
  cancelQueued(own: (id: string) => boolean = () => true) {
    const old = this.queue.items,
      p = old.find((x) => own(x.id));
    if (!p) return false;
    clearTimeout(this.release);
    const items = old.filter((x) => x !== p);
    this.journal?.queue(old, items);
    this.receipts.get(p.id)!.status = "cancelled";
    this.keep(p, false);
    const by = this.journal?.by(p.id),
      more = items.some((x) => own(x.id)),
      before = this.queue.paused,
      mine = !!by && this.waitsFor === by;
    const paused = more ? "manual" : items.length && !mine ? before : undefined;
    if (more ? !before : mine) this.waitsFor = more ? by : undefined;
    this.queue = { items, revision: this.queue.revision + 1, ...(paused ? { paused } : {}) };
    this.lastSend = { at: 0, hash: "" };
    this.scheduleQueued();
    this.change();
    return true;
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
      requireThat(!this.doubtful(edit.text.trim()), 409, "uncertain");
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
    this.waitsFor = undefined;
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
      this.guard(p.id);
      try {
        this.dispatchPrompt(this.pending);
      } catch {
        this.uncertain();
      }
      this.change();
    }, 220);
    this.release.unref();
  }
  private guard(id: string) {
    this.turnGuard = { id };
    this.startTimer = setTimeout(() => {
      if (this.turnGuard?.id !== id || this.ended) return;
      this.resetGuard();
      this.pauseQueue("uncertain");
      this.change();
    }, 21000);
    this.startTimer.unref();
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
      this.keep(p, true);
      this.pending = null;
    }
  }
  // `who`: the device that looks. A text that OMP did not get goes back to its writer only.
  snapshot(who?: string) {
    const own = this.kept.filter((x) => !who || !x.by || x.by === who || x.by === thisHost),
      saved = own.find((x) => x.uncertain) ?? own.at(-1);
    const prompt = this.pendingQuestion()?.entry;
    // A paused run may also wait for something that has no id of its own.
    const jobs = this.awaited || (this.run === "open" && !this.retry ? 1 : 0);
    const leftover = this.leftover,
      backgroundWork = this.backgroundWork;
    const agents = this.canInspectAgents ? this.delegates.counts() : undefined;
    const now = this.brief.view(this.tasking),
      asks = this.asks;
    return {
      ...(prompt ? { question: { id: prompt.public.id, sent: prompt.sent } } : {}),
      id: this.id,
      alias: this.alias,
      info: this.info ? { ...this.info } : undefined,
      access: this.access,
      expires: this.expires,
      lab: this.lab,
      working: this.running,
      ...(!this.working && this.running && jobs ? { background: jobs } : {}),
      ...(this.run === "open" ? { resumes: true } : {}),
      ...(leftover ? { leftover } : {}),
      ...(backgroundWork.length ? { backgroundWork } : {}),
      ...(this.running && this.retry ? { retry: this.retry } : {}),
      ...(agents ? { agents, agentTick: this.delegates.tick } : {}),
      waiting: this.waiting.size > 0,
      ...(asks ? { asks, askedAt: this.brief.askedAt } : {}),
      ...(this.tasking && this.turnBegan ? { progress: { start: this.turnBegan, steps: this.steps } } : {}),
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
      saved: saved ? { id: saved.id, text: saved.text, uncertain: saved.uncertain } : null,
      notice: this.notice,
      ...(now ? { now } : {}),
      ...(this.notice === this.reasonText("quota") && this.brief.failure?.until
        ? { until: this.brief.failure.until }
        : {}),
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
      requireThat((this.working || this.loop || this.run === "open") && !this.stopRequested, 409, "idle");
      this.interrupted("stopped", id);
      this.stopRequested = true;
      this.result = "stopped";
      this.paused = 0;
    } else {
      requireThat(!this.waiting.size && !this.stopRequested, 409, "waiting");
      requireThat(!this.pending || (action === "followUp" && !images?.length), 409, "pending");
      requireThat(!this.turnGuard || action === "followUp", 409, "pending");
      // Another device may have written a moment before.
      const next =
        action === "followUp" && (this.running || this.queue.items.length || this.turnGuard || this.pending);
      if (next) {
        requireThat(!images?.length, 409, "busy");
        requireThat(this.queue.items.length < maxHeld, 409, "queueFull");
        requireThat(![this.pending, ...this.queue.items].some((x) => x?.text === text), 409, "repeat");
      }
      requireThat(!(now - this.lastSend.at < 3000 && this.lastSend.hash === hash(text)), 409, "repeat");
      requireThat(!this.doubtful(text), 409, "uncertain");
      this.lastSend = { at: now, hash: hash(text) };
      if (next) {
        const held: Held = { id, text, at: now, action, status: "queued" };
        this.journal?.queue(this.queue.items, [...this.queue.items, held]);
        this.receipts.set(id, { hash: digest, status: "queued" });
        this.queue = { ...this.queue, revision: this.queue.revision + 1, items: [...this.queue.items, held] };
        // It waits until the turn of the one before it has begun and ended.
        if (this.pending && !this.running && !this.turnGuard) this.guard(this.pending.id);
        this.scheduleQueued();
        this.change();
        return { status: "queued" as const, duplicate: false };
      }
      this.journal?.dispatch({ id, text }, false, !images?.length && !metadataOnly);
      const by = this.journal?.by(id);
      this.kept = this.kept.filter((x) => x.by !== by);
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
