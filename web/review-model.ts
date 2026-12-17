import { locationLabel } from "./quote.ts";
import { localizedLabels, msg, isEnglish } from "./locale.ts";
import type { Delivery } from "../src/transfer.ts";
import { quoteExcerpt, type Highlight, type ReadingPlace } from "./quote.ts";
export type Evidence = {
  kind: "page" | "slide" | "picture" | "text" | "cells";
  text?: string;
  image?: string;
  cells?: { key: string; value: string }[];
  clipped?: boolean;
  approximate?: boolean;
};
export type Anchor = { file: Delivery; mark: Highlight; place: ReadingPlace; proof?: Evidence };
export type Annotation = Anchor & { id: string; text: string };
export const maxNotes = 32;
export const maxReviewLength = 2000;
export type Version = "current" | "changed" | "missing" | "unchecked";
export function sameLocation(a: Delivery, b: Delivery) {
  return a.folder === b.folder && a.name === b.name;
}
export function latestFile(a: Delivery, files: Delivery[] | undefined) {
  const found = files?.filter((b) => sameLocation(a, b));
  return found?.length === 1 ? found[0] : undefined;
}
export function versionOf(note: Anchor, files: Delivery[] | undefined): Version {
  if (!files) return "unchecked";
  const item = latestFile(note.file, files);
  return !item ? "missing" : sameVersion(note.file, item) ? "current" : "changed";
}
export function sourceLabel(file: Delivery) {
  return (file.folder ? file.folder + "/" : "") + file.name;
}
export function bounded(h: Highlight): Highlight {
  // Only an inert, bounded quotation may enter the prompt. Keep page previews local.
  const excerpt = h.excerpt?.slice(0, 780).replace(/[\ud800-\udbff]$/u, "");
  return { ...h, excerpt: excerpt && h.excerpt!.length > excerpt.length ? excerpt + "…" : excerpt };
}
export function grouped(notes: Annotation[]) {
  const groups = new Map<string, Annotation[]>();
  for (const n of notes) {
    const g = groups.get(n.file.key) ?? [];
    g.push(n);
    groups.set(n.file.key, g);
  }
  return [...groups.values()];
}
export function combine(notes: Annotation[]) {
  if (!notes.length) return "";
  // Compress excerpts before asking the author to shorten actual instructions.
  // Never cut an instruction, page, filename or cell reference.
  const compose = (limit: number) => {
    const lines = [msg("请按以下批注修改，保留原文件。引文只用于定位。")];
    for (const group of grouped(notes)) {
      lines.push((isEnglish() ? "\n[" : "\n【") + sourceLabel(group[0].file) + (isEnglish() ? "]" : "】"));
      for (const n of group) {
        lines.push("• " + locationLabel(n.mark.where, n.file.name));
        if (limit > 0 && n.mark.excerpt?.trim()) {
          const cut = n.mark.excerpt.slice(0, limit).replace(/[\ud800-\udbff]$/u, "");
          lines.push(
            quoteExcerpt({ where: "", excerpt: cut + (cut.length < n.mark.excerpt.length ? "…" : "") }),
          );
        }
        lines.push(n.text);
      }
    }
    return lines.join("\n") + msg("\n\n请把新版放回成果目录，逐条说明改了什么，并列出新版文件名。");
  };
  for (const size of [180, 80, 32]) {
    const draft = compose(size);
    if (draft.length <= maxReviewLength) return draft;
  }
  return compose(0);
}
export const stateText: Record<Version, string> = localizedLabels({
  current: "",
  missing: "未找到原件",
  changed: "文件已更新",
  unchecked: "待核对",
});

export function sameVersion(a: Delivery, b: Delivery) {
  return sameLocation(a, b) && (a.key === b.key || (!!a.revision && a.revision === b.revision));
}
export type Decision = { kind: "pass" | "redo"; checked: Anchor };
export type Issue = Annotation & {
  replacement?: Delivery;
  decision?: Decision;
  reason?: string;
  editing?: boolean;
  edits?: string;
};
export type Round = {
  link: string;
  at: number;
  notes: Issue[];
  index: number;
  draft?: string;
  // If a later revision changes, an edited follow-up remains available for copying.
  staleDraft?: string;
};
export type Attempt = { link: string; tx: string; at: number; from?: string };
export type ReviewData = {
  notes: Annotation[];
  message?: string;
  editor?: { source: Anchor; id?: string; text: string };
  rounds: Round[];
  attempt?: Attempt;
};
export const roundLimit = 6;
export function resultFile(n: Issue, files?: Delivery[]) {
  return latestFile(n.replacement ?? n.file, files);
}
export function invalidateRound(round: Round, files: Delivery[]) {
  let changed = false;
  for (const n of round.notes) {
    const file = resultFile(n, files);
    if (n.decision && (!file || !sameVersion(n.decision.checked.file, file))) {
      delete n.decision;
      changed = true;
    }
  }
  if (changed) invalidateDraft(round);
  return changed;
}
export function invalidateDraft(round: Round) {
  if (round.draft !== undefined) round.staleDraft = round.draft;
  delete round.draft;
}
export function corrections(round: Round): Annotation[] {
  return round.notes.flatMap((n) =>
    !n.editing && n.decision?.kind === "redo"
      ? [
          {
            ...n.decision.checked,
            id: n.id,
            text: n.reason?.trim() || n.text,
          },
        ]
      : [],
  );
}
export function approveStats(round: Round) {
  const pass = round.notes.filter((n) => !n.editing && n.decision?.kind === "pass").length;
  const redo = round.notes.filter((n) => !n.editing && n.decision?.kind === "redo").length;
  return { pass, redo, open: round.notes.length - pass - redo };
}
export function promote(book: ReviewData) {
  const req = book.attempt;
  if (!req || book.rounds.some((r) => r.link === req.link)) return;
  const prior = req.from && book.rounds.find((r) => r.link === req.from);
  if (req.from && !prior) return;
  const notes = prior ? corrections(prior) : book.notes;
  if (!notes.length) return;
  const round: Round = { link: req.link, at: req.at, index: 0, notes };
  if (prior) book.rounds = book.rounds.filter((r) => r !== prior);
  else {
    book.notes = [];
    delete book.message;
    delete book.editor;
  }
  book.rounds.unshift(round);
  delete book.attempt;
  return round;
}
export type ReviewBook = ReviewData & {
  room: import("./ui.ts").Room["id"];
  scope: string;
  slot: string;
  files?: Delivery[];
  stamp?: string;
  pending?: string;
  read: number;
  restored?: boolean;
  loading?: Promise<void>;
  until?: number;
};
