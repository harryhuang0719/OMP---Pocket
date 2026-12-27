import { diagramLimit, hasDiagramStart } from "./diagrams.ts";

export type ReplyRequest = {
  op: "replyPart";
  room: string;
  epoch: number;
  scope: string;
  revision: number;
  row: string;
  offset: number;
};
export type ReplyPart = { offset: number; total: number; text: string };
export const replyPartSize = 32768;
export const replyLimit = 262144;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validReplyRequest(input: unknown): input is ReplyRequest {
  const q = input as ReplyRequest;
  return (
    !!q &&
    typeof q === "object" &&
    !Array.isArray(q) &&
    Object.keys(q).length === 7 &&
    q.op === "replyPart" &&
    typeof q.room === "string" &&
    uuid.test(q.room) &&
    typeof q.row === "string" &&
    uuid.test(q.row) &&
    typeof q.scope === "string" &&
    /^[a-f0-9]{64}$/.test(q.scope) &&
    Number.isSafeInteger(q.epoch) &&
    q.epoch >= 0 &&
    Number.isSafeInteger(q.revision) &&
    q.revision >= 0 &&
    Number.isSafeInteger(q.offset) &&
    q.offset >= 0 &&
    q.offset < replyLimit
  );
}

// Keep the compatibility note in the projected text, never in the cursor.
// Both live streams and completed replies use the same diagram allowance.
function prefix(text: string, assistant: boolean) {
  if (text.length <= 6000) return text.length;
  const limit = assistant && hasDiagramStart(text.slice(0, diagramLimit)) ? diagramLimit : 6000;
  if (text.length <= limit) return text.length;
  return text.codePointAt(limit - 1)! > 0xffff ? limit - 1 : limit;
}
function clip(text: string, end: number) {
  return end === text.length ? text : text.slice(0, end) + "\n… 完整内容请在 Mac 查看";
}
export function compactText(text: string, assistant: boolean) {
  return clip(text, prefix(text, assistant));
}
export function projectReply(text: string): { text: string; more?: { offset: number; total: number } } {
  const offset = prefix(text, true);
  if (offset === text.length) return { text };
  const projected = clip(text, offset);
  return text.length <= replyLimit
    ? { text: projected, more: { offset, total: text.length } }
    : { text: projected };
}
