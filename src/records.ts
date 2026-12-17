import { openSync, closeSync, fstatSync, readSync, realpathSync, constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { COLLAB_PROMPT_MESSAGE_TYPE } from "@oh-my-pi/pi-wire";
import { NAME, textOnly, requireThat, Fault } from "./session.ts";
import { digest } from "./library.ts";
import { skillEcho } from "./commands.ts";
import type { Match } from "./shared.ts";

export type JournalSource = {
  ref: string;
  id: string;
  file: string;
  cwd: string;
  last: number;
  alias: string;
};
type Part = { role: "user" | "assistant"; text: string; at: number };
// Only user text and finished assistant answers are eligible. Never include
// a tool result, thinking block, synthetic system message or attachment bytes.
export function projectMessage(raw: string): Part | undefined {
  try {
    const e = JSON.parse(raw),
      m = e?.message;
    const phone =
      e?.type === "custom_message" &&
      e.customType === COLLAB_PROMPT_MESSAGE_TYPE &&
      e.details?.from === NAME &&
      e.display === true;
    if (
      !phone &&
      (e?.type !== "message" ||
        !m ||
        m.synthetic ||
        (m.role !== "user" && !(m.role === "assistant" && ["stop", "length"].includes(m.stopReason))))
    )
      return;
    const text = textOnly(phone ? e.content : m.content);
    const at = Date.parse(e.timestamp);
    if (text)
      return {
        role: phone || m.role === "user" ? "user" : "assistant",
        text,
        at: Number.isFinite(at) ? at : 0,
      };
  } catch {}
}
export function answerHash(text: string) {
  return digest(text.slice(0, 5950).trim());
}

const blockSize = 128 * 1024,
  maxLine = 12 * 1024 * 1024;
const stamp = (s: ReturnType<typeof fstatSync>) => [s.dev, s.ino, s.size, s.mtimeMs].join(".");
type Step = { offset: number; stamp: string };
async function scan(
  item: JournalSource,
  current: () => boolean,
  check: (p: Part) => boolean,
  at?: Step,
  byteBudget = Infinity,
) {
  if (!current()) throw new Fault(410, "closed");
  if (realpathSync(item.file) !== item.file) throw new Fault(409, "stale");
  const fd = openSync(item.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd),
      proof = stamp(st);
    requireThat(
      st.isFile() && st.nlink === 1 && st.uid === process.getuid?.() && !(st.mode & 0o022),
      409,
      "stale",
    );
    const prefix = Buffer.alloc(16384);
    const start = prefix
      .subarray(0, readSync(fd, prefix, 0, prefix.length, 0))
      .toString("utf8")
      .split("\n", 2);
    let meta = JSON.parse(start[0]);
    if (meta.type === "title") meta = JSON.parse(start[1]);
    requireThat(
      meta.type === "session" && meta.id === item.id && meta.origin === undefined && meta.cwd === item.cwd,
      409,
      "stale",
    );
    const from = at?.stamp === proof ? at.offset : 0;
    let position = from,
      skip = false,
      hit = false,
      next: Step | undefined,
      limited = false;
    let pending = Buffer.alloc(0);
    for (let n = 0; position < st.size && !hit; n++) {
      if (n % 6 === 0) {
        await Bun.sleep(0);
        requireThat(current(), 410, "closed");
      }
      const bytes = Buffer.allocUnsafe(Math.min(blockSize, st.size - position));
      const amount = readSync(fd, bytes, 0, bytes.length, position);
      requireThat(amount > 0, 409, "stale");
      position += amount;
      const raw = pending.length
        ? Buffer.concat([pending, bytes.subarray(0, amount)])
        : bytes.subarray(0, amount);
      let first = 0;
      for (;;) {
        const nl = raw.indexOf(10, first);
        if (nl < 0 && position < st.size) break;
        const end = nl < 0 ? raw.length : nl;
        const message =
          skip || end - first > maxLine
            ? undefined
            : projectMessage(raw.subarray(first, end).toString("utf8"));
        skip = false;
        first = end + 1;
        if (message && check(message)) {
          hit = true;
          break;
        }
        if (first >= raw.length) break;
      }
      pending = raw.subarray(first);
      if (pending.length > maxLine) {
        pending = Buffer.alloc(0);
        skip = true;
        limited = true;
      }
      if (
        !hit &&
        !skip &&
        position - from >= byteBudget &&
        position < st.size &&
        position - pending.length > from
      ) {
        next = { offset: position - pending.length, stamp: proof };
        break;
      }
    }
    requireThat(
      current() && stamp(fstatSync(fd)) === proof && realpathSync(item.file) === item.file,
      409,
      "stale",
    );
    return { bytes: position - from, next, limited };
  } finally {
    closeSync(fd);
  }
}
export async function readAnswer(item: JournalSource, hash: string, current: () => boolean) {
  let answer = "";
  await scan(item, current, (e) => {
    if (e.role !== "assistant" || answerHash(e.text) !== hash) return false;
    answer = e.text.slice(0, 48000) + (e.text.length > 48000 ? "\n… 在原会话查看其余内容。" : "");
    return true;
  });
  return answer;
}
type Bookmark = {
  token: string;
  remaining: { ref: string; id: string }[];
  stamp?: Step;
  q: string;
  expires: number;
};
export class HistorySearch {
  private bookmark?: Bookmark;
  private busy = false;
  async find(query: string, cursor: string, sources: JournalSource[], current: () => boolean) {
    requireThat(!this.busy, 409, "searchBusy");
    requireThat(
      typeof query === "string" &&
        query.trim().length > 0 &&
        query.length <= 80 &&
        typeof cursor === "string",
      400,
      "args",
    );
    const q = query.trim().toLowerCase();
    const mark = cursor ? this.bookmark : undefined;
    let index = 0;
    requireThat(
      !cursor || (mark && mark.q === digest(q) && mark.expires > Date.now() && mark.token === cursor),
      409,
      "stale",
    );
    if (mark) {
      // Keep the original order across mtime changes. Missing or revoked
      // sessions cannot be resurrected using an old cursor.
      const allowed = new Map(sources.map((s) => [s.ref, s]));
      sources = mark.remaining.flatMap((m) => {
        const s = allowed.get(m.ref);
        return s?.id === m.id ? [s] : [];
      });
    }
    this.busy = true;
    let remaining = 32 * 1024 * 1024,
      off = mark && mark.remaining[0]?.id === sources[0]?.id ? mark.stamp : undefined;
    const matches: Match[] = [];
    const start = Date.now();
    let omitted = 0;
    try {
      for (; index < sources.length; index++) {
        if (remaining <= 0 || matches.length >= 32 || Date.now() - start > 3600) break;
        if (!current()) throw new Fault(410, "closed");
        const src = sources[index];
        let match: Match | undefined;
        try {
          const p = await scan(
            src,
            current,
            (e) => {
              const text = (skillEcho(e.text)?.command || e.text).replace(/\s+/g, " ");
              const i = text.toLowerCase().indexOf(q);
              if (i < 0) return false;
              const begin = Math.max(0, i - 42);
              match = {
                ref: src.ref,
                role: e.role,
                at: e.at,
                preview:
                  (begin ? "…" : "") +
                  text.slice(begin, i + q.length + 66) +
                  (text.length > i + q.length + 66 ? "…" : ""),
              };
              return true;
            },
            off,
            remaining,
          );
          remaining -= p.bytes;
          if (p.limited) omitted++;
          if (match) matches.push(match);
          if (p.next) {
            off = p.next;
            break;
          }
        } catch {
          omitted++;
        }
        off = undefined;
      }
      requireThat(current(), 410, "closed");
      this.bookmark =
        index < sources.length
          ? {
              q: digest(q),
              token: randomUUID(),
              remaining: sources.slice(index).map(({ id, ref }) => ({ id, ref })),
              stamp: off,
              expires: Date.now() + 180000,
            }
          : undefined;
      return { matches, omitted, cursor: this.bookmark?.token ?? "" };
    } finally {
      this.busy = false;
    }
  }
}
