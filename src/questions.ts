import type { CollabUiRequest } from "@oh-my-pi/pi-wire";
import { HOST, type HostOS } from "./platform.ts";

export type Question = {
  id: string;
  title: string;
  // Text OMP shows around the question.
  why?: string;
} & (
  | { kind: "editor" }
  | {
      kind: "select";
      choices: { label: string; detail?: string }[];
      multiple: boolean;
      checked: number[];
      markable: number;
      // The option OMP preselected. A hint for the reader, never an answer.
      pick?: number;
    }
);

// Host data is never a command, HTML or an authorization decision. Preserve the
// original option value only in this process and send back an index from the UI.
export type Prompt = { public: Question; values?: string[]; sent: boolean };
export const sensitive =
  /(?:password|passphrase|secret|(?:access|bearer|refresh)[- _]?token|private[- _]?key|api[- _]?key|one[- ]time (?:password|code)|\bOTP\b|验证码|密码|口令|密钥|授权码|登录链接|访问令牌|\/Users\/[^/ ]+\/|-----BEGIN |(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{18,})/i;
// A Linux home is a local path, as /Users/<name>/ is on a Mac.
export const linuxHome = /\/home\/[^/ ]+\/|\/root\//i;
const plain = (v: unknown, n: number, os: HostOS = HOST): v is string =>
  typeof v === "string" &&
  !!v.trim() &&
  v.length <= n &&
  !/[\x00-\x08\x0b-\x1f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v) &&
  !sensitive.test(v) &&
  (os === "darwin" || !linuxHome.test(v));

export function question(raw: CollabUiRequest, os: HostOS = HOST): Prompt | undefined {
  if (!raw || !Number.isSafeInteger(raw.reqId) || raw.reqId < 0 || !plain(raw.title, 1600, os)) return;
  const r = raw as CollabUiRequest & { approval?: unknown };
  if (r.approval !== undefined && r.approval !== false) return;
  const id = crypto.randomUUID();
  if (raw.kind === "editor") {
    // Editor prefill can contain an entire local file. Never mirror or
    // overwrite such editors with an empty phone form.
    if (raw.prefill !== undefined && raw.prefill !== "") return;
    return { public: { id, title: raw.title, kind: "editor" }, sent: false };
  }
  if (
    raw.kind !== "select" ||
    (raw.helpText !== undefined && raw.helpText !== "" && !plain(raw.helpText, 800, os)) ||
    !Array.isArray(raw.options) ||
    raw.options.length < 1 ||
    raw.options.length > 64
  )
    return;
  if (raw.selectionMarker !== undefined && !["radio", "checkbox"].includes(raw.selectionMarker)) return;
  const markable = raw.markableCount ?? raw.options.length;
  if (!Number.isInteger(markable) || markable < 0 || markable > raw.options.length) return;
  const checked = raw.checkedIndices ?? [];
  if (
    !Array.isArray(checked) ||
    checked.length > markable ||
    !checked.every((i) => Number.isInteger(i) && i >= 0 && i < markable)
  )
    return;
  const values: string[] = [],
    choices: { label: string; detail?: string }[] = [];
  let total = 0;
  for (const item of raw.options) {
    const label = typeof item === "string" ? item : item?.label;
    const description = typeof item === "object" ? item?.description : undefined;
    if (
      !plain(label, 512, os) ||
      values.some((v) => v.trim() === label.trim()) ||
      (description !== undefined && description !== "" && !plain(description, 760, os))
    )
      return;
    total += label.length + (description?.length ?? 0);
    if (total > 12500) return;
    values.push(label);
    choices.push({ label, ...(description ? { detail: description } : {}) });
  }
  return {
    public: {
      id,
      title: raw.title,
      kind: "select",
      choices,
      markable,
      multiple: raw.selectionMarker === "checkbox",
      checked: [...new Set(checked)],
    },
    values,
    sent: false,
  };
}

export function answer(p: Prompt, value: unknown, os: HostOS = HOST): string | undefined {
  if (p.public.kind === "select")
    return typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value < p.public.choices.length
      ? p.values?.[value]
      : undefined;
  if (!plain(value, 2000, os)) return;
  return value;
}
