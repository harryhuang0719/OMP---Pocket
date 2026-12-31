import { isEnglish, msg, uiLabel, uiLocale } from "./locale.ts";
import type { Now, Reason, Step } from "../src/brief.ts";
import type { Ticket } from "../src/shared.ts";
import type { Room } from "./ui.ts";
import { hhmm } from "./render.ts";

// One wording for what a task is doing: the bar under the title, the rows on
// the home page and the notice after an error.
const t = (zh: string, en: string) => (isEnglish() ? en : zh);
// An alert says the same words, see notify.js.
const states = {
  question: "等你回复",
  approval: "等你批准",
  waiting: "等你处理",
  review: "等你验收",
  finished: "已完成",
  failed: "失败",
  stopped: "已停止",
  cut: "已中断",
} as const;
export const stateWord = (kind: keyof typeof states) => msg(states[kind]);
// A result by its kind. One that was stopped because OMP was closed has its own word.
export const resultKind = (x: Pick<Ticket, "kind" | "cut">) => (x.cut ? "cut" : x.kind);
type Held = Pick<Room, "waiting" | "question" | "now" | "asks" | "working">;
// What an open session needs from its owner. Nothing while an answer is on its way.
export function waitsFor(r: Held) {
  if (r.waiting && r.question) return r.question.sent ? "" : "question";
  if (r.waiting) return r.now?.approve ? "approval" : "waiting";
  return r.asks && !r.working ? "question" : "";
}
// The last answer ends with a question to the owner, who has not written since.
export const asks = (r: Held) => !r.waiting && waitsFor(r) === "question";
// The same as a word. Empty when nothing holds the session up.
export function waitWord(r: Held) {
  const need = waitsFor(r);
  return need ? stateWord(need) : r.waiting ? msg("等待 Mac 确认") : "";
}
export const stepCount = (s: Step) => t("第 " + s.n + "/" + s.of + " 步", "Step " + s.n + "/" + s.of);
const reasons: Record<Reason, () => string> = {
  login: () => t("模型登录失效", "Sign-in expired"),
  quota: () => t("模型额度用完", "Quota used up"),
  busy: () => t("模型服务繁忙", "Model service busy"),
  network: () => t("连不上模型", "Cannot reach the model"),
  context: () => t("对话太长", "Conversation too long"),
  other: () => t("模型返回错误", "Model error"),
};
const reason = (kind: Reason) => reasons[kind]();
function back(until?: number) {
  if (!until || until <= Date.now()) return "";
  const at = new Date(until),
    today = at.toDateString() === new Date().toDateString();
  const time = at.toLocaleString(uiLocale(), {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return t("约 " + time + " 恢复。", "Back around " + time + ".");
}
// The same with the time when it is over, if that is still to come.
export const whyLine = (kind: Reason, until?: number) =>
  [reason(kind), back(until)].filter(Boolean).join(t("，", ". "));
// What the computer says about it in a whole sentence.
export const noteLine = (notice = "", until?: number) =>
  [uiLabel(notice), back(until)].filter(Boolean).join(t("", " "));
// What became of a session whose OMP was closed. `back`: Pocket takes it up again by itself.
export const closedLine = (at: number, working: boolean, back: boolean) =>
  t(
    `OMP 在 ${hhmm(at)} 关闭${working ? "，这一轮没有做完" : ""}。`,
    `OMP was closed at ${hhmm(at)}${working ? ", in the middle of a turn" : ""}.`,
  ) + (back ? t("", " ") + msg("在 Mac 上重新打开这个会话，这里会自动接回。") : "");
export function activityLine(now?: Now) {
  if (now?.retry)
    return (
      reason(now.retry.kind) +
      t(
        "，正在第 " + now.retry.n + "/" + now.retry.of + " 次重试",
        " · retry " + now.retry.n + "/" + now.retry.of,
      )
    );
  return now?.step?.text || now?.doing || "";
}
export const workLine = (now?: Now) =>
  [now?.step && stepCount(now.step), activityLine(now)].filter(Boolean).join(" · ");
export function approvalLine(tool: string, doing?: string) {
  return (
    t("想运行 ", "Wants to run ") +
    (tool || t("工具", "a tool")) +
    (doing ? t("。OMP 说明：", ". OMP says: ") + doing : "")
  );
}
export function ran(ms: number) {
  const all = Math.max(1, Math.floor(ms / 60000)),
    h = Math.floor(all / 60),
    m = all % 60;
  if (isEnglish()) return h ? h + "h " + m + "m" : m + " min";
  return h ? h + " 小时 " + (m ? m + " 分" : "") : m + " 分钟";
}
// How long something waits for the owner. In days from a whole one on, as the menu on the Mac says it.
export function waited(ms: number) {
  const days = Math.floor(ms / 86400_000);
  if (days < 1) return ran(ms);
  return isEnglish() ? days + (days > 1 ? " days" : " day") : days + " 天";
}
