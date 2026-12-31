import {
  COLLAB_PROMPT_MESSAGE_TYPE,
  type AgentEvent,
  type AssistantMessage,
  type SessionEntry,
} from "@oh-my-pi/pi-wire";
import { clip, control, digits, gist, lead, outward, resultMax, reveals, tells, toolName } from "./prose.ts";
import type { Question } from "./questions.ts";
export { clip, closing, lead, outward } from "./prose.ts";

// What a task is doing, in words OMP already wrote: the todo list, a tool's
// one-line intent, the text between tools, the question and the reply.
// Tool results and file contents are never read here. A command is only compared
// with the request that repeats it.

export type Step = { n: number; of: number; text: string };
export type Reason = "login" | "quota" | "busy" | "network" | "context" | "other";
export type Trouble = { kind: Reason; until?: number; at: number };
export type Now = {
  step?: Step;
  doing?: string;
  said?: { text: string; at: number };
  retry?: { n: number; of: number; kind: Reason };
  approve?: { tool: string; doing?: string };
};
// Fields, not sentences. The device picks the language and the wording.
export type Say = {
  // A question this phone can answer, even when its text has to stay on the Mac.
  open?: boolean;
  name?: string;
  step?: Step;
  line?: string;
  // What OMP added to its result a moment later.
  note?: string;
  ask?: string;
  pick?: string;
  tool?: string;
  // Background work that goes on, and minutes without anything new.
  left?: number;
  still?: number;
  why?: Reason;
  until?: number;
};

export function trouble(raw: unknown, at = Date.now()): Trouble {
  const s = String(raw ?? "").slice(0, 4000);
  const wait = Number(/retry-after-ms=(\d{4,10})\b/.exec(s)?.[1]) || 0,
    limited = /\b429\b|rate.?limit|too many requests/i.test(s);
  // A pause of seconds is a busy service. A pause of hours is a used-up allowance.
  const spent =
    /usage limit|quota|insufficient.{0,12}(?:credit|balance)/i.test(s) || (limited && wait >= 600000);
  const kind: Reason = /context (?:length|window)|too many tokens|maximum context|prompt is too long/i.test(s)
    ? "context"
    : spent
      ? "quota"
      : /\b401\b|unauthori[sz]ed|authenticat|credentials|log.?in|auth token|api key|refresh token|expired/i.test(
            s,
          )
        ? "login"
        : limited || /\b5(?:00|02|03|04|29)\b|overload|unavailable|capacity/i.test(s)
          ? "busy"
          : /network|connect|time.?out|timed out|fetch failed|socket|ENOTFOUND|ECONN/i.test(s)
            ? "network"
            : "other";
  return { kind, at, ...(kind === "quota" && wait ? { until: at + wait } : {}) };
}
// The notice in a session: the reason and the next step of the alert.
export const troubleText: Record<Reason, string> = {
  login: "模型登录失效，请到 Mac 上重新登录。",
  quota: "模型额度用完了，可以到 Mac 上换一个已登录的模型。",
  busy: "模型服务繁忙，多次重试没成功，可以稍后再发一次。",
  network: "Mac 连不上模型，请检查 Mac 的网络。",
  context: "对话太长，模型收不下，请到 Mac 上压缩上下文，或开新会话。",
  other: "OMP 没能完成这一轮，可以用 /session 查看模型和会话状态。",
};
// An isolated workspace has no window on the Mac. There the phone can do it itself.
export const isolatedText: Partial<Record<Reason, string>> = {
  quota: "模型额度用完了，可以用 /model 换一个已登录的模型。",
  context: "对话太长，模型收不下，请用 /compact 压缩上下文，或开新会话。",
};

// The alert says itself that OMP suggests this choice.
const marked = /(?<=\S)\s{0,4}[（(【[](?:推荐|推薦|recommended)[）)】\]]\s{0,4}$/i;
const flat = (s: string) => s.replace(control, " ").replace(/\s+/g, " ").trim();
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|([a-z]+));/gi, (all, dec, hex, name) =>
    name ? (entities[name.toLowerCase()] ?? all) : String.fromCodePoint(Number(dec ?? "0x" + hex) || 32),
  );
const inline = /^(?:a|abbr|b|cite|code|em|i|kbd|mark|q|s|small|span|strong|sub|sup|u|var)$/;
type Part = { text?: string; field?: string; option?: boolean };

// OMP mirrors a question to the phone without the text around it. Same rule as
// OMP's own fieldContexts(): what stands between the previous field and this one.
export function explain(
  args: unknown,
  title: string,
  choices: string[],
  // Another call may have asked this. Then only its own words tell.
  shared = false,
): { why?: string; pick?: number } {
  const call = args as { html?: unknown; questions?: { question?: unknown; recommended?: unknown }[] } | null;
  if (typeof call?.html !== "string") {
    const old = Array.isArray(call?.questions)
      ? call.questions.find((q) => q?.question === title)
      : undefined;
    const pick = old?.recommended;
    return Number.isInteger(pick) && choices[pick as number] ? { pick: pick as number } : {};
  }
  const parts: Part[] = [];
  let text = "",
    skip = "",
    option = false,
    on = false;
  // The preselected choices, each with the field it belongs to.
  const picks: { field?: string; index: number }[] = [];
  const index = (s: string) => choices.findIndex((c) => flat(c) === s);
  const flush = () => {
    const s = flat(decode(text));
    text = "";
    if (!s || s === "·") return;
    parts.push({ text: s, option });
    if (on && index(s) >= 0) picks.push({ field: parts.findLast((p) => p.field)?.field, index: index(s) });
    option = on = false;
  };
  for (const m of call.html
    .slice(0, 80000)
    .matchAll(/<!--(?:(?!<!--)[^])*?-->|<(\/?)([a-z][a-z0-9-]{0,40})(?![a-z0-9-])([^<>]*)>|[^<]+|</gi)) {
    const tag = m[2]?.toLowerCase(),
      closes = m[1] === "/";
    if (skip) {
      if (closes && tag === skip) skip = "";
    } else if (!tag) text += m[0].startsWith("<!--") ? "" : m[0];
    else if (!closes && /^(?:script|style|svg|template|title)$/.test(tag)) skip = tag;
    else if (/^t[dh]$/.test(tag)) text += closes ? "" : text.trim() ? " · " : "";
    else if (!inline.test(tag)) {
      flush();
      if (closes) continue;
      const field = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(m[3])?.[1];
      if (
        /^(?:input|select|textarea)$/.test(tag) &&
        field &&
        !/type\s*=\s*["']?(?:hidden|submit|button)/i.test(m[3])
      )
        parts.push({ field });
      option = tag === "option" || (tag === "input" && /type\s*=\s*["']?(?:radio|checkbox)/i.test(m[3]));
      if (option) on = /\s(?:checked|selected)\b/i.test(m[3]);
      if (tag === "li") text = "· ";
    }
  }
  flush();
  const same = (p: Part) =>
    !!p.text && !p.option && (p.text === flat(title) || flat(title).startsWith(p.text + " ("));
  const at = parts.findIndex(same);
  if (at < 0 && (shared || new Set(parts.flatMap((p) => p.field ?? [])).size > 1)) return {};
  const first = parts.findIndex((p, i) => i > at && p.field),
    name = parts[first]?.field;
  const from = parts.findLastIndex((p, i) => i < first && p.field && p.field !== name) + 1;
  const end = parts.findLastIndex((p) => p.field === name);
  const rest = parts.slice(end + 1);
  const why = [
    ...parts.slice(from, first < 0 ? undefined : first),
    ...(first < 0 || rest.some((p) => p.field) ? [] : rest),
  ]
    .filter((p) => p.text && !p.option && !same(p))
    .map((p) => p.text!);
  const pick = picks.findLast((p) => first < 0 || p.field === name)?.index;
  return { ...(why.length ? { why: why.join("\n") } : {}), ...(pick !== undefined ? { pick } : {}) };
}

type Call = { id?: string; tool: string; args: unknown; intent: unknown };
// Does an approval ask for this call? OMP writes "Allow tool: bash", maybe a line on where the tool is from
// and one on why it asks, and then what it wants to run. A helper's request looks the same, and OMP may add
// lines of its own after a command. So a command or code has to be the same to the last letter.
function repeats(title: string, { args }: Call, alone: boolean) {
  const lines = title.split("\n").filter((l, i) => i && !/^(?:Origin|Reason): /.test(l)),
    body = lines.join("\n"),
    { command, code } = (args ?? {}) as { command?: unknown; code?: unknown },
    whole = code ?? command;
  if (!body) return alone;
  if (typeof whole === "string") {
    const said = /^(?:Command: |(?:Language: .*\n)?Code:\n)([^]*)$/.exec(body)?.[1];
    if (said !== undefined) {
      const cut = /^([^]{20,}?)\s?\[…\d+ch elided…\]/.exec(said)?.[1];
      return cut ? whole.startsWith(cut) : whole.trimEnd() === said.trimEnd();
    }
    // The parts of a chain, each with what the owner's rules say about it.
    const parts = lines
      .slice(1)
      .map(
        (l) =>
          /^\s*[✓?] (.*) \((?:allowed: .*|prompt: .*|critical pattern|requires approval)\)$/.exec(l)?.[1],
      );
    return (
      parts.join("\n") ===
      whole
        .split("&&")
        .map((p) => p.trim())
        .join("\n")
    );
  }
  // The file, the pattern, or everything the tool was given.
  const all = JSON.stringify(args ?? {});
  return lines.some((l) => {
    const pair = /^\s*("(?:[^"\\]|\\.)+"): (.+?),?$/.exec(l);
    if (pair) return /[^\d\s[\]{}]{2}/.test(pair[2]) && all.includes(pair[1] + ":" + pair[2]);
    const named = /^[A-Z][\w ]{0,20}: (.{2,})$/.exec(l)?.[1];
    return !!named && all.includes(JSON.stringify(named).slice(1, -1));
  });
}

type Tasks = { op?: unknown; phases?: { tasks?: { content?: unknown; status?: unknown }[] }[] };
function current(details: unknown): Step | undefined {
  const all = (details as Tasks).phases!.flatMap((p) => (Array.isArray(p?.tasks) ? p.tasks : []));
  const list = all.filter((t) => typeof t?.content === "string" && t.status !== "abandoned");
  const open = list.filter((t) => t.status !== "completed");
  const item = open.find((t) => t.status === "in_progress") ?? open[0];
  return item && { n: list.indexOf(item) + 1, of: list.length, text: outward(item.content, 60) };
}

// Someone wrote, called a skill or told OMP to go on: on this computer, on a phone or as another
// guest. That starts a request. OMP counts the same way, but its wire types do not name these marks.
export function byPerson(e: SessionEntry) {
  type Marks = { attribution?: string; userInitiated?: boolean };
  if (e.type === "custom_message")
    return (
      e.customType === COLLAB_PROMPT_MESSAGE_TYPE ||
      (/^(?:skill-prompt|btw-inject)$/.test(e.customType) && (e as Marks).attribution === "user")
    );
  if (e.type !== "message") return false;
  const { attribution, userInitiated } = e.message as Marks;
  return e.message.role === "user" ? !e.message.synthetic && attribution !== "agent" : userInitiated === true;
}

const words = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p) => (p?.type === "text" ? p.text : "")).join("\n")
      : "";

// "检查在后台跑，跑完我再汇报。" is over once the next reply is here. What else the line said stays.
const coming =
  /在后台|后台(?:还在|正在|跑|运行)|[还正]在(?:跑|运行|进行|等|下载|构建|编译)|(?:[跑做查测装]完|(?:完成|结束|出来|有结果)[了后]|(?:之|以)后)(?:我|再|就|会)|再(?:向你|给你|跟你|来)?(?:汇报|报告|告诉|通知|同步)|\b(?:in the background|still running|i(?:'ll| will) (?:report|let you|tell|update|share|post)|(?:when|once|after|as soon as) (?:it|they|that|this)\b.{0,8}\b(?:done|finished|complete|ready|over))\b/i;
export const settled = (line: string) =>
  line
    .split(/(?<=[，,；;。！!]|\.\s)/)
    .filter((part) => !coming.test(part))
    .join("")
    .replace(/[，,；;]\s*$/, "。");

// Live and replayed entries take the same path, so the state is back at once
// after Pocket restarts, a session is picked up again or OMP resumes it.
export class Brief {
  private list?: Step;
  private touched = false;
  private said?: { text: string; at: number };
  private line = "";
  private doing = "";
  // The message before, whoever wrote it, spoke of a password or a code. This one may be it.
  private hush = false;
  private retry?: Now["retry"];
  // What OMP waits for the owner to approve, by request. The first one is on the screen of the Mac.
  private requests = new Map<number, { tool: string; doing?: string }>();
  // Every call of the latest message. One message may ask for two commands.
  private calls: Call[] = [];
  // The errors OMP reported, newest last. One that it gets over does not take the place of
  // the one that ended a run.
  private troubles: Trouble[] = [];
  // One request, one main result: the first finished reply. A short reply soon after
  // it only adds something, whether OMP waited for a command or went on by itself.
  outcome?: { line: string; ask: string; at: number; size: number; note?: string; noted?: number };
  // Where that result stands. "": this request has none yet. "given": by a reply of the
  // run that is going on. "reported": that run is over. "older": and OMP went on since.
  private main: "" | "given" | "reported" | "older" = "";
  // The question a finished run left to the owner. OMP does not take it back.
  private open?: { ask: string; at: number };
  // A background task failed. The next reply reports it, and that is news.
  broke = false;
  get failure() {
    return this.troubles.at(-1);
  }
  fails(cause: unknown, at?: number) {
    this.troubles = [...this.troubles.slice(-31), trouble(cause, at)];
  }
  // Why the run between these times failed.
  cause(start: number, end = Infinity) {
    return this.troubles.findLast((t) => t.at >= start - 150 && t.at <= end);
  }
  // A person wrote something new, maybe about something else. The list belongs to
  // the session, so it counts again once the agent touches it for this request.
  begin(text = "") {
    this.hush = tells(text);
    this.said = this.retry = this.open = undefined;
    this.calls = [];
    this.doing = this.line = this.main = "";
    this.touched = false;
  }
  // A run begins. Without a word from the owner it goes on with the same request.
  go() {
    if (this.main === "reported") this.main = "older";
  }
  // The run is over. After a failure the next reply is a result of its own.
  end(ok: boolean) {
    if (!ok) this.main = "";
    if (this.main === "given") this.main = "reported";
    this.leave();
  }
  private leave() {
    if (this.main && this.outcome?.ask) this.open = { ask: this.outcome.ask, at: this.outcome.at };
  }
  // The last run only added to a result that was reported before.
  get adds() {
    return this.main === "older";
  }
  get askedAt() {
    return this.open?.at ?? 0;
  }
  // The question still stands. While a run goes on, only one from before that run does.
  asks(run = Infinity) {
    const { open } = this;
    return !!open && open.at !== this.settled && open.at <= run && Date.now() - open.at < 24 * 3600_000;
  }
  // The time of the question that the owner left at that.
  private settled = 0;
  settle(at: number, value: boolean) {
    if (this.open?.at !== at || (this.settled === at) === value) return false;
    this.settled = value ? at : 0;
    return true;
  }
  private get step() {
    return this.touched ? this.list : undefined;
  }
  // History does not say where a run ended. There every reply counts as an end.
  entry(e: SessionEntry, at: number, past = false) {
    if (byPerson(e)) return this.begin(words(e.type === "message" ? e.message.content : (e as any).content));
    if (e.type !== "message") return;
    const m = e.message;
    if (m.role === "toolResult" && m.toolName === "todo" && !m.isError) {
      const list = m.details as Tasks | undefined;
      if (Array.isArray(list?.phases) && list.op !== "view") {
        this.list = current(list);
        this.touched = true;
      }
    }
    if (m.role !== "assistant") return;
    const parts = Array.isArray(m.content) ? m.content : [];
    const text = words(m.content);
    if (m.stopReason === "error") this.fails(m.errorMessage, at);
    else this.retry = undefined;
    if (past && (m.stopReason === "error" || m.stopReason === "aborted")) this.main = "";
    if (m.stopReason === "toolUse") this.says(text, at);
    if (m.stopReason === "stop" || m.stopReason === "length") {
      if (text.trim()) this.replies(text, at);
      if (past) this.leave();
      this.said = undefined;
    }
    this.takes(parts);
    for (const { tool, intent } of this.calls) this.does(tool, intent);
  }
  private takes(content: AssistantMessage["content"]) {
    this.calls = content.flatMap((p) =>
      p?.type === "toolCall"
        ? [{ id: p.id, tool: p.name, args: p.arguments, intent: p.arguments?.i ?? p.intent }]
        : [],
    );
  }
  // The conversation file, one JSON text per line. For a window that has no phone link.
  replay(lines: string[]) {
    for (const line of lines)
      try {
        if (!/"(?:user|assistant|reset_boundary|collab-prompt|userInitiated)"/.test(line)) continue;
        const e = JSON.parse(line);
        if (e.type === "reset_boundary") this.begin(); // `/clear` takes the question away.
        this.entry(e, Date.parse(e.timestamp) || 0, true);
      } catch {}
  }
  // Goes from message to message.
  private unless(text: string) {
    const after = this.hush;
    this.hush = tells(text);
    return (shown: string) => (after && digits(shown) ? "" : shown);
  }
  private replies(text: string, at: number) {
    const said = gist(text),
      safe = this.unless(text),
      line = safe(said.line),
      ask = safe(said.ask) || (said.ask && "…"),
      size = text.trim().length,
      main = this.main ? this.outcome : undefined,
      before = settled(main?.line ?? ""),
      announced = !!main?.line && !before && !main.ask; // Then this one is the result.
    if (main && !announced && !ask && !this.broke && size < main.size && at - main.at <= 15 * 60_000) {
      // The device writes "补充：" itself.
      const note = line.replace(/^(?:补充(?:一下|一点|一句|说明|确认)?\s?[：:，,]|also\s?[:,])\s*/i, "");
      this.outcome = { ...main, line: before, noted: at, ...(note && note !== before ? { note } : {}) };
    } else {
      this.outcome = { line, ask, at, size };
      this.main = "given";
    }
    this.broke = false;
    // OMP may only be waiting for a command. Until it goes on, this is its latest word.
    this.line = line || ask || this.line;
  }
  // Keeping the list and asking are not the work itself.
  private does(tool: string, intent: unknown) {
    if (tool !== "todo" && tool !== "ask") this.doing = outward(intent, 100);
  }
  private says(text: string, at: number) {
    // Sent again with every sync, so it stays short. The Mac has the rest.
    const said = clip(text.trim().slice(0, 1200), 600);
    if (!said || said === this.said?.text) return;
    this.said = { text: said, at };
    this.line = this.unless(said)(lead(said));
  }
  event(e: AgentEvent) {
    // The same text follows as an entry. Taking it here keeps it from blinking.
    if (e.type === "message_end" && e.message.role === "assistant" && e.message.stopReason === "toolUse") {
      this.says(words(e.message.content), Date.now());
      this.takes(e.message.content);
    }
    if (e.type === "auto_retry_start")
      this.retry = { n: e.attempt, of: e.maxAttempts, kind: trouble(e.errorMessage).kind };
    if (e.type === "auto_retry_end") this.retry = undefined;
    if (e.type !== "tool_execution_start") return;
    this.retry = undefined;
    this.does(e.toolName, e.intent);
    if (e.args && !this.calls.some((c) => c.id === e.toolCallId))
      this.calls.push({ id: e.toolCallId, tool: e.toolName, args: e.args, intent: e.intent });
  }
  // The request itself carries the raw command. Only the tool's name is taken, and the
  // purpose when it is certain which call it belongs to. A wrong one is worse than none.
  asked(raw: { reqId: number; title?: unknown; approval?: unknown }, form?: Question) {
    if (raw.approval === true) {
      const title = String(raw.title),
        tool = /^Allow tool: ([\w.:-]{1,48})/.exec(title)?.[1] ?? "",
        same = this.calls.filter((c) => c.tool === tool),
        own = same.filter((c) => repeats(title, c, same.length === 1)),
        doing = own.length === 1 ? outward(own[0].intent, 100) : "";
      this.requests.set(raw.reqId, { tool, ...(doing ? { doing } : {}) });
    }
    if (!form) return;
    const asks = this.calls.filter((c) => c.tool === "ask"),
      choices = form.kind === "select" ? form.choices.slice(0, form.markable).map((c) => c.label) : [];
    const { why, pick } =
      asks
        .map((c) => explain(c.args, form.title, choices, asks.length > 1))
        .find((r) => r.why || r.pick !== undefined) ?? {};
    // Shown inside Pocket only, like any reply. An alert never carries it.
    if (why) form.why = clip(why, 1200);
    if (form.kind === "select" && !form.multiple && pick !== undefined) form.pick = pick;
  }
  answered(id: number) {
    this.requests.delete(id);
  }
  get approval() {
    return this.requests.values().next().value;
  }
  private get latest() {
    return this.line || (this.step ? "" : this.doing);
  }
  // Changes exactly when a progress alert would read differently.
  get mark() {
    return [this.step?.n, this.step?.of, this.step?.text, this.latest].join("\n");
  }
  view(running: boolean): Now | undefined {
    const now: Now = {
      ...(running && this.step ? { step: this.step } : {}),
      ...(running && this.doing ? { doing: this.doing } : {}),
      ...(running && this.retry ? { retry: this.retry } : {}),
      ...(this.said ? { said: this.said } : {}),
      ...(this.approval ? { approve: this.approval } : {}),
    };
    return Object.keys(now).length ? now : undefined;
  }
  // Words for an alert about the turn that began at `start`.
  say(
    kind: string,
    start: number,
    form?: Question,
    { leftover, still }: { leftover?: number; still?: number } = {},
  ): Say {
    const at = { ...(this.step ? { step: this.step } : {}) };
    if (kind === "waiting") {
      if (form)
        return {
          open: true,
          ask: form.title,
          ...(form.kind === "select" && form.pick !== undefined
            ? { pick: form.choices[form.pick].label.replace(marked, "") }
            : {}),
        };
      const asked = this.approval;
      return asked ? { tool: asked.tool || "tool", ...(asked.doing ? { line: asked.doing } : {}) } : {};
    }
    if (kind === "progress") return still ? { ...at, still } : { ...at, line: this.latest };
    if (kind === "stopped") return at;
    if (kind === "failed") {
      const cause = this.cause(start);
      return { ...at, ...(cause ? { why: cause.kind, until: cause.until } : {}) };
    }
    const left = leftover ? { left: leftover } : {},
      result = this.outcome,
      open = this.open?.ask;
    // The next request may already be here when the run before it is reported.
    if (!result || (!this.main && (result.noted ?? result.at) < start - 150))
      return { ...left, ...(open ? { ask: open } : {}) };
    const ask = result.ask || open || "";
    return {
      line: ask ? clip(result.line, resultMax) : result.line,
      ask,
      ...(result.note ? { note: result.note } : {}),
      ...left,
    };
  }
}

// Every string of an alert passes here once more, right before it is encrypted.
export function sealed(say: Say): Say {
  const out: Say = {};
  for (const [k, max] of [
    ["name", 24],
    ["line", 90],
    ["note", 90],
    ["ask", 120],
    ["pick", 40],
  ] as const) {
    const v = outward(say[k], max);
    if (v) out[k] = v;
  }
  // Harmless alone, but it may be the code that another field speaks of.
  if (tells(say.name ?? ""))
    for (const k of ["line", "note", "ask", "pick"] as const) if (digits(say[k])) delete out[k];
  if (!out.ask || reveals(say.ask, say.pick)) delete out.pick;
  if (reveals(say.line, say.note)) delete out.note;
  if (reveals(say.step?.text, say.line)) delete out.line;
  if (say.step) out.step = { n: say.step.n, of: say.step.of, text: outward(say.step.text, 40) };
  if (say.open === true) out.open = true;
  if (say.tool) out.tool = toolName(say.tool) || "tool";
  if (say.why && say.why in troubleText) out.why = say.why;
  for (const k of ["left", "still", "until"] as const) if (say[k]) out[k] = say[k];
  return out;
}
