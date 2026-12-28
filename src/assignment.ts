// Wire projections for a single authorized host. No transcript content,
// untrusted tool payloads, per-job file paths or host-side IDs go here.
import type { WorkState } from "./work-items.ts";

export const roles = ["research", "build", "test", "review", "custom"] as const;
export type RoleKey = (typeof roles)[number];
export type AgentPhase = "pending" | "running" | "completed" | "failed" | "aborted" | "unknown";
export type AgentRow = {
  number: number;
  role: string;
  phase: AgentPhase;
  started: number;
  elapsed: number;
  calls: number;
  tokens: number;
  tool?: string;
};
export type AgentReport = { children: AgentRow[]; hidden: number };
export type AgentCounts = { active: number; total: number; failed: number };

export type Target = {
  id: string;
  mark: string;
  label: string;
  short: string;
  project?: string;
  kind: "workspace" | "share";
  reason?: "busy" | "waiting" | "draft";
  asks?: true;
  agents?: AgentReport;
};
export type WorkPart = { room: string; mark: string; role: RoleKey; text: string };
export type Assignment = { id: string; title: string; parts: WorkPart[] };
export type AssignmentMark = { id: string; title: string; index: number; size: number; role: RoleKey };
export type Member = {
  id: string;
  room?: string;
  label: string;
  ref: string;
  role: RoleKey;
  state: WorkState;
  steps: number;
  at: number;
  ticket?: string;
  replyId?: string;
  index: number;
  available: boolean;
};
export type WorkGroup = {
  id: string;
  title: string;
  created: number;
  at: number;
  size: number;
  members: Member[];
};
export type TeamView = { targets: Target[]; groups: WorkGroup[]; unavailable: boolean };
export type TeamReceipt = { id: string; reused: boolean; submitted: number; unsent: number; unknown: number };
export type TeamRequest =
  | { op: "team"; epoch: number }
  | { op: "dispatchTeam"; epoch: number; plan: Assignment };
export function reviewState(group: WorkGroup) {
  const live = group.members.filter((m) =>
    ["sending", "observed", "running", "waiting", "held"].includes(m.state),
  ).length;
  const waiting = group.members.filter((m) => m.state === "waiting").length;
  const absent = group.size - group.members.length;
  const complete = group.members.filter((m) => m.state === "finished").length;
  return { live, waiting, complete, absent, problem: group.size - live - complete };
}
