// Which OMP windows wait for the owner, read from the end of their conversation files. A window
// that no device has opened has no link to Pocket, so its file is all there is to go by.
import { lstatSync } from "node:fs";
import { byPerson, settled } from "./brief.ts";
import { HostJobs } from "./host-jobs.ts";
import { journalTail, tailBytes } from "./mac-catalog.ts";
import { digits, gist, lead, outward, resultMax, tells } from "./prose.ts";
import { textOnly } from "./session.ts";
import { spokenTitle } from "./shared.ts";
import { waitingKey, type Candidate, type Offer, type WaitingState } from "./waiting-types.ts";

export type OmpWindow = {
  id: string;
  file: string;
  title?: string;
  folder?: string;
  access: "control" | "view";
  // OMP's own list says that this window waits for input, and OMP has written nothing since. That may
  // be half a minute old.
  asks?: boolean;
};
// `unreadable`: why the list may be missing some. An empty list alone says that nobody is there.
export type OmpWindows = OmpWindow[] & { unreadable?: string };
// What a link knows live. `working`: a run goes on, a message is on its way, or OMP still waits for work
// in the background. `question`: a form or an approval is open, and a text says which one it is.
// `stopped`: the owner ended the last run. `name`: what spokenName() says.
export type Linked = { working: boolean; question?: boolean | string; stopped?: boolean; name?: string };
type Options = {
  windows: () => OmpWindows | Promise<OmpWindows>;
  linked?: (id: string) => Linked | undefined;
  now?: () => number;
};

type Mark = { id: string; at: number };
type Words = { line?: string; ask?: string };
// `quiet`: OMP has ended its reply, and there is nothing in it to offer. `result`: it only says that a
// result will come, and this is what it counts as when OMP is done all the same.
type Wait = Mark & Words & { state: WaitingState; quiet?: boolean; result?: Wait };
// What stands at the end of a conversation file.
type Stand = {
  waits?: Wait;
  // Calls of the ask tool that have no answer yet, and their question. A message of a person is no
  // answer to it, so it still says what a link means by an open form.
  asked: Set<string>;
  open?: Wait;
  // What a reply is told by, and the first final reply since a person wrote: when that one was
  // written (`from`) and how long it is. What OMP adds to it soon after is no news. `owes`: it said
  // that a result will come. That result has a mark of its own and adds to the same reply all the same.
  // `yields`: it said nothing else, or a longer announcement came since. Then the result is the first
  // reply from then on, as in Brief.
  first?: Mark & { from: number; size: number; owes?: boolean; yields?: boolean };
  // The first failure since then. OMP tries again by itself, and that is the same one.
  fault?: Mark;
  // The message before, whoever wrote it, spoke of a password or a code. This one may be it.
  hush: boolean;
  // The last final reply that was offered. It stands again when more work ends without a word.
  said?: Wait;
  // The message whose tools OMP runs, for a form or an approval that is not in the file.
  call?: Mark;
  // When the newest entry was written.
  wrote: number;
  // A message of OMP was in sight. Only that settles what waits and what a form belongs to.
  told?: boolean;
};
const quarter = 15 * 60_000;
const near = (from: Mark | undefined, to: Mark) => !!from && Math.abs(to.at - from.at) <= quarter;

// A person has spoken. Whatever comes now belongs to that.
function begin(s: Stand, hush: boolean) {
  s.hush = hush;
  s.waits = s.first = s.fault = s.said = undefined;
}
// The rule of Brief.unless. A question that has to stay on the Mac is still a question.
function words(line: string, ask: string, hush: boolean): Words {
  const safe = (shown: string) => (hush && digits(shown) ? "" : shown),
    said = safe(line),
    asked = safe(ask) || (ask && "…");
  return { ...(said ? { line: said } : {}), ...(asked ? { ask: asked } : {}) };
}
// The question itself, where the call has it in plain words. OMP asks with a form in HTML.
function asks(args: any): unknown {
  const { html, questions } = args ?? {};
  return typeof html === "string"
    ? /<legend[^>]{0,200}>([^<&]{1,400})<\/legend>/i.exec(html)?.[1]
    : questions?.[0]?.question;
}
// Whether a form speaks of a password or a code anywhere: in its last question, in an option or
// inside a field. What is too long to be looked at may.
const formMax = 80_000;
function confides(args: any): boolean {
  const { html, questions } = args ?? {};
  if (typeof html === "string")
    return (
      html.length > formMax ||
      html
        .replace(/<[^<>]*>/g, (tag) => "\n" + tag.replace(/[<>"'=]+/g, "\n") + "\n")
        .split("\n")
        .some(tells)
    );
  return (Array.isArray(questions) ? questions : [])
    .flatMap((q) => [q?.question, ...(Array.isArray(q?.options) ? q.options : [])])
    .flatMap((o) => (typeof o === "string" ? o : [o?.label, o?.description]))
    .some((shown) => typeof shown === "string" && tells(shown));
}
// What is left of a line without the part that says that a result will come. Marks alone are nothing.
function rest(line: string) {
  const left = settled(line);
  return /[\p{L}\p{N}]/u.test(left) ? left : "";
}
// Whether any line of a reply says that a result will come. A mark may stand inside of that.
const owes = (text: string) =>
  text
    .replace(/[*_~`]/g, "")
    .split("\n")
    .some((line) => settled(line.trim()).length < line.trim().length);
// Whether the whole reply is one short paragraph that says nothing else. A list may name what is done.
const promises = (text: string) =>
  text.length <= 200 &&
  !/\n\s*\n|^[\s>]*(?:[-*+]\s|\d{1,3}(?:[.)]\s|、))/m.test(text) &&
  !text.split("\n").some(rest);
// A final reply. The rule of Brief.replies says whether it only adds to the first one: soon after
// it, shorter, and without a question of its own.
function replied(s: Stand, mark: Mark, text: string, hush: boolean): Wait {
  if (!text) {
    // The reply before it stands again, and that one may be out of sight.
    s.told = !!s.said;
    return s.said ?? { ...mark, state: "finished", quiet: true };
  }
  const { line: said, ask } = gist(text),
    left = rest(said),
    shown = words(left || (ask ? "" : said), ask, hush),
    { first } = s,
    short = !!first && Math.abs(mark.at - first.from) <= quarter && !ask && text.length < first.size,
    // A result that was owed is news, also when the reply that owed it said something else as well.
    { id, at } = short && !first!.owes ? first! : mark,
    reply: Wait =
      // Only a person can answer a question. What OMP adds does not take it back.
      short && s.said?.state === "question"
        ? { ...s.said, id, at, ...(shown.line ? { line: shown.line } : {}) }
        : { id, at, state: ask ? "question" : "finished", ...shown };
  if (!ask && promises(text)) {
    // It takes nothing back and adds nothing. What follows it is the result.
    if (first) s.first = { ...first, owes: true, yields: first.yields || !short };
    return { ...mark, state: "finished", ...shown, result: reply };
  }
  // Whatever only adds leaves the first reply the one that the next is measured by, as in Brief.
  const { from, size, yields } =
    short && !first!.yields ? first! : { from: mark.at, size: text.length, yields: !!said && !left && !ask };
  s.first = { id, at, from, size, yields, owes: left.length < said.length || owes(text) };
  return (s.said = reply);
}
// Whether these details of an entry say that a task in the background failed.
const broke = (details: unknown) =>
  !!details && new HostJobs().note(details).settled.some((job) => job.status === "failed");
function step(s: Stand, e: any) {
  const at = Date.parse(e.timestamp) || e.message?.timestamp || 0;
  s.wrote = at || s.wrote;
  // What a form asked for may still come when a message arrives before the answer.
  if (byPerson(e)) return begin(s, tells(textOnly((e.message ?? e).content)) || (!!s.open && s.hush));
  if (e.type === "reset_boundary") {
    // `/clear` takes everything away.
    s.open = s.call = undefined;
    return begin(s, false);
  }
  // OMP hears of that by itself or from a tool. What it says next is news, and a question that the
  // reply before it asked still stands.
  if (s.first && broke((e.message ?? e).details)) s.first = { ...s.first, owes: true, yields: true };
  if (e.type !== "message") return;
  const m = e.message,
    mark: Mark = { id: e.id ?? String(e.timestamp ?? at), at };
  if (m.role === "toolResult") {
    // An answer in the form is the word of a person too.
    if (s.asked.delete(m.toolCallId) && !s.asked.size) {
      s.open = undefined;
      begin(s, s.hush);
    }
    // One message may call two tools, and OMP asks about the next one when this one is done.
    if (s.call && at) s.call = { ...s.call, at };
  }
  if (m.role === "user") s.hush ||= tells(textOnly(m.content));
  if (m.role !== "assistant") return;
  const text = textOnly(m.content),
    { hush } = s;
  if (text) s.hush = tells(text);
  s.told = true;
  s.waits = s.open = s.call = undefined;
  s.asked.clear();
  if (m.stopReason === "stop" || m.stopReason === "length") {
    s.waits = replied(s, mark, text, hush);
    s.fault = undefined;
  } else if (m.stopReason === "error") {
    if (!near(s.fault, mark)) s.fault = mark;
    s.waits = { ...s.fault!, state: "failed" };
    s.first = undefined; // The next reply is a result of its own.
  } else if (m.stopReason === "aborted") {
    s.first = undefined; // As after a failure.
  } else {
    s.call = mark;
    const calls = m.content.filter((c: any) => c.type === "toolCall" && c.name === "ask");
    for (const c of calls) s.asked.add(c.id);
    if (!calls.length) return;
    const question = asks(calls[0].arguments),
      ask = outward(question, 60) || (question ? "…" : "");
    s.hush ||= calls.some((c: any) => confides(c.arguments));
    s.waits = s.open = {
      ...{ ...mark, state: "question" },
      ...words(lead(text, resultMax), ask, hush || s.hush),
    };
  }
}
// Goes through the lines and says which was the last whole one.
function follow(s: Stand, lines: string[]) {
  let last: string | undefined;
  for (const line of lines)
    try {
      step(s, JSON.parse(line));
      last = line;
    } catch {}
  return last === undefined ? undefined : Bun.hash(last);
}

// "/review 2.14" is a command, not a path.
const path = /^(?:(?:~|\.{1,2})\/|\/(?![\w:-]+\s)|[a-z]:\\)/i;
// Without the quotes, marks and invisible letters around it.
const core = (s: string) => s.replace(/^[^\p{L}\p{N}~./]+|(?<=[\p{L}\p{N}])[^\p{L}\p{N}]+$/gu, "");
const last = (s: string) => core(core(s).split(/[\\/]/).at(-1)!).toLowerCase();
// The title that the owner or OMP gave it. A project that Pocket began is called like its folder,
// and a folder is not for a list.
function called(title = "", folder = "") {
  const name = spokenTitle(title.trim()),
    shown = outward(name, 24);
  return path.test(core(name)) || [name, shown].some((s) => last(s) === last(folder)) ? "" : shown;
}

// The form that is open and that only a link or OMP's list tells of, as it was offered. `call`: the
// message that it belongs to. `name`: what a link called it last. `seen`: it was there before Pocket
// looked, and no call tells which one it is. `until`: how long it may still be the same one while
// nobody can tell.
type Form = { key: string; at: number; call?: string; name?: string; seen: boolean; until: number };
// Of the requests of a link only whole numbers say which came first.
const count = (name = "") => (/^\d+$/.test(name) ? Number(name) : NaN);
// What Pocket keeps of a window. `listed`: when it was last there. `looked`: this is not the first look.
type Known = {
  size: number;
  time: number;
  stand: Stand;
  last?: ReturnType<typeof follow>;
  listed: number;
  looked?: boolean;
  form?: Form;
  // The reply after which a link last said that OMP is idle.
  idle?: string;
};

const farBytes = 4 * 1024 * 1024;

export class OmpWatch {
  private readonly known = new Map<string, Known>();
  private looking?: Promise<Offer>;
  constructor(private readonly o: Options) {}
  // One look at a time. Whoever asks meanwhile gets the same answer.
  read() {
    return (this.looking ??= this.look().finally(() => (this.looking = undefined)));
  }
  private async look(): Promise<Offer> {
    try {
      const windows = await this.o.windows();
      if (windows.unreadable) return { unreadable: windows.unreadable };
      const open = new Map(windows.map((w) => [w.id, w])),
        now = this.o.now?.() ?? Date.now();
      // A connection that drops takes a window off the list for a moment. It is the same window when
      // it comes back, so what is known of it stays a while. The clock may have been set back.
      for (const [id, k] of this.known)
        if (open.has(id)) k.listed = now;
        else if (now - (k.listed = Math.min(k.listed, now)) > quarter) this.known.delete(id);
      return { candidates: [...open.values()].flatMap((w) => this.candidate(w, now) ?? []) };
    } catch {
      return { unreadable: "failed" };
    }
  }
  // The file is read only after it has changed.
  private knows({ id, file }: OmpWindow, now: number): Known | undefined {
    const st = lstatSync(file, { throwIfNoEntry: false });
    // What the catalog asks of a conversation file. It may have been replaced since.
    if (!st?.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || st.mode & 0o022)
      return void this.known.delete(id);
    const { size, mtimeMs: time } = st,
      before = this.known.get(id);
    if (before?.size === size && before.time === time) return before;
    // Of a long file only the end is read. It goes on from the last look when the last line of
    // that one is still in sight. Else something may lie between them, and so may what was asked.
    const read = (most: number) => {
      const lines = journalTail(file, time, most),
        cut = size > most,
        seen = cut && before?.last ? lines.findLastIndex((l) => Bun.hash(l) === before.last) : -1,
        stand: Stand =
          seen < 0
            ? { asked: new Set(), hush: cut, wrote: 0 }
            : { ...before!.stand, asked: new Set(before!.stand.asked) },
        last = follow(stand, lines.slice(seen + 1)) ?? (seen < 0 ? undefined : before!.last);
      return { stand, last, any: lines.length > 0, enough: !cut || seen >= 0 || stand.told };
    };
    try {
      let part = read(tailBytes);
      // One long entry can fill all of it and say nothing about that. Then once more, from further back.
      if (!part.enough) part = read(farBytes);
      // One line that is longer than all of that, and not whole yet.
      if (!part.any) return before;
      const known = { listed: now, ...before, size, time, stand: part.stand, last: part.last };
      this.known.set(id, known);
      return known;
    } catch {
      return before; // OMP is writing. Ask again next time.
    }
  }
  // The form that is not in the file. While it is open it keeps the key it was offered with: a link that
  // comes, goes or counts its requests anew makes no other question of it. Only a request with a higher
  // number is the next one. Without a link nobody can tell the second approval of one message from the
  // first.
  private form(id: string, known: Known, now: number, link?: Linked): Form {
    const { call } = known.stand,
      name = typeof link?.question === "string" ? link.question : undefined,
      last = known.form,
      same = last?.call === call?.id && !(count(name) > count(last?.name)) ? last : undefined;
    return (known.form = {
      ...(same ?? {
        key: waitingKey("omp", id, call?.id ?? String(now), "form", ...(name ? [name] : [])),
        at: call?.at || now,
        // A key that comes from a call finds its marks again after a start of Pocket. This one was made
        // just now, and an old question must not look like a new one.
        seen: !known.looked && !call,
      }),
      call: call?.id,
      name: name ?? same?.name,
      // The list that tells of it also tells when it is gone. A link that is lost tells nothing.
      until: link ? now + quarter : now,
    });
  }
  private candidate(w: OmpWindow, now: number): Candidate | undefined {
    const known = this.knows(w, now);
    if (!known) return;
    const s = known.stand,
      link = this.o.linked?.(w.id),
      // With a link its word counts. Without one the list of OMP does, when nothing waits in the file.
      open = link ? link.question : w.asks && !s.waits,
      form = open && !s.open ? this.form(w.id, known, now, link) : undefined;
    known.looked = true;
    if (link) known.idle = link.working || link.stopped ? undefined : s.waits?.id;
    if (!form && (link || now >= (known.form?.until ?? 0))) known.form = undefined;
    // An open form is part of a run, so OMP may say that it works all the same.
    if (link?.working && !open) return;
    let waits: Wait | undefined = form ? { id: "", at: form.at, state: "question" } : open ? s.open : s.waits,
      seen = form?.seen;
    if (!waits || waits.quiet) return;
    // OMP is still at it, or it is done and the reply only sounds like that. A link knows, and its word
    // holds while the link is gone. Else nobody knows. After a while the reply before it stands again,
    // which the announcement did not take back. Where there is none it is listed, and never counted.
    if (waits.result) {
      if (known.idle === waits.id) waits = waits.result;
      else if (Math.abs(now - s.wrote) < 10 * 60_000) return;
      else if (s.said) waits = s.said;
      else seen = true;
    }
    // OMP may be about to try again, and only a link hears of that. Or the owner stopped it then.
    if (waits.state === "failed" && (link ? link.stopped : Math.abs(now - s.wrote) < 2 * 60_000)) return;
    const { id, at, state, line = "", ask = "" } = waits,
      title = link?.name || w.title;
    return {
      key: form?.key ?? waitingKey("omp", w.id, id),
      source: "omp",
      name: called(title, w.folder),
      state,
      at,
      // Harmless alone, but it may be the code that the title speaks of.
      ...words(line, ask, tells(title ?? "")),
      ...(seen ? { seen } : {}),
      session: w.id,
    };
  }
}
