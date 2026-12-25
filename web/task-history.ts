import type { Milestone, TaskHistory } from "../src/task-history.ts";
import type { Ticket } from "../src/shared.ts";
import { isEnglish, uiLocale } from "./locale.ts";
import { el } from "./render.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
export function milestoneLabel(type: Milestone["kind"]) {
  switch (type) {
    case "submitted":
      return t("设备已提交", "Sent from device");
    case "queued":
      return t("主机已排队", "Queued on host");
    case "received":
      return t("主机已接收", "Received by host");
    case "echo":
      return t("OMP 已确认收到", "Acknowledged by OMP");
    case "started":
      return t("开始执行", "Started");
    case "steering":
      return t("补充到当前任务", "Added to running turn");
    case "waiting":
      return t("等待回答或审批", "Waiting for input");
    case "resumed":
      return t("继续执行", "Resumed");
    case "finished":
      return t("已完成", "Completed");
    case "stopped":
      return t("已停止", "Stopped");
    case "failed":
      return t("未完成", "Failed");
  }
}

export function historyList(history: TaskHistory, ticket?: Ticket) {
  const list = el("ol", "receipt-history");
  list.setAttribute("aria-label", t("任务时间线", "Task timeline"));
  const clock = new Intl.DateTimeFormat(uiLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const date = new Intl.DateTimeFormat(uiLocale(), { month: "short", day: "numeric" });
  let prev = history.events[0]?.at;
  let clipped = !!history.clipped;
  let lastSteps = 0;
  for (const event of history.events) {
    const { at, kind, steps } = event;
    if (clipped && (kind === "waiting" || kind === "resumed")) {
      list.append(
        el(
          "li",
          "history-gap",
          t("仅保留最近 12 次等待与恢复", "Only the last 12 pauses and resumes are shown"),
        ),
      );
      clipped = false;
    }
    const entry = el("li", "trace-line " + kind);
    entry.dataset.milestone = kind;
    const time = el("time", "", clock.format(at));
    time.dateTime = new Date(at).toISOString();
    if (date.format(prev) !== date.format(at)) time.prepend(el("small", "", date.format(at)));
    prev = at;
    const label = el("span", "trace-label", milestoneLabel(kind));
    const details: string[] = [];
    if (steps && steps > lastSteps) {
      details.push(steps + t(" 次工具调用", steps === 1 ? " tool call" : " tool calls"));
      lastSteps = steps;
    }
    if (ticket && kind === ticket.kind) {
      if (ticket.count) details.push(ticket.count + t(" 份成果", ticket.count === 1 ? " file" : " files"));
      if (ticket.unread) details.push(t("待查看", "Unread"));
    }
    if (details.length) label.append(el("small", "", details.join(" · ")));
    entry.append(time, el("i", ""), label);
    list.append(entry);
  }
  return list;
}
