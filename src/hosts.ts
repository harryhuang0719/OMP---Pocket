import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { freemem, totalmem } from "node:os";
import { hostLabel } from "./platform.ts";
import { createHash } from "node:crypto";
import type { Desk } from "./desk.ts";
import { displayTitle, roomRef } from "./shared.ts";
import { version } from "../package.json";
import type { HostBoard, DashboardItem } from "./work-items.ts";
import { lead } from "./brief.ts";

import type { HostSettings } from "./work-items.ts";
import { validOrigin } from "./work-items.ts";
const label = (s: unknown) =>
  typeof s === "string" && s === s.trim() && /^[\p{L}\p{N} ._·()-]{1,32}$/u.test(s);
const empty = (): HostSettings => ({ name: "", peers: [], allowed: [] });
// Trust is edited in the host CLI only. File removal takes effect before
// another peer request can be accepted. No wildcard origins or proxying.
export function hosts(root: string): HostSettings {
  const file = join(root, "hosts-v2.json");
  try {
    const s = lstatSync(file);
    if (
      !s.isFile() ||
      s.uid !== process.getuid?.() ||
      s.nlink !== 1 ||
      s.mode & 0o077 ||
      s.size > 16384 ||
      realpathSync(file) !== file
    )
      return empty();
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    if (
      cfg.version !== 2 ||
      !(cfg.name === "" || label(cfg.name)) ||
      !Array.isArray(cfg.peers) ||
      !Array.isArray(cfg.allowed) ||
      cfg.peers.length > 8 ||
      cfg.allowed.length > 8 ||
      !cfg.allowed.every(validOrigin) ||
      !cfg.peers.every((i: any) => i && validOrigin(i.origin) && label(i.name)) ||
      new Set(cfg.peers.map((p: any) => p.origin)).size !== cfg.peers.length
    )
      return empty();
    return {
      name: cfg.name,
      peers: cfg.peers.map(({ origin, name }: { origin: string; name: string }) => ({ origin, name })),
      allowed: cfg.allowed,
    };
  } catch {
    return empty();
  }
}

export function peerHeaders(r: Response, origin: string) {
  r.headers.set("Access-Control-Allow-Origin", origin);
  r.headers.set("Access-Control-Allow-Credentials", "true");
  r.headers.set("Vary", "Origin");
  return r;
}

export const platformName = () => (process.platform === "darwin" ? "macOS" : hostLabel());

export function board(
  desk: Desk,
  host: string,
  config: HostSettings,
  control: boolean,
  recoverable: number,
  alerts: number,
  issue: boolean,
): HostBoard {
  const rooms = [...desk.bridge.sessions.values()].filter((s) => s.live && !s.ended && !s.lab);
  const items: DashboardItem[] = [];
  if (control) {
    const data = desk.organizer.view(true);
    const marks = data.marks;
    for (const s of rooms) {
      const snap = s.snapshot();
      const ref = roomRef(s),
        hold = snap.queue,
        progress = snap.progress;
      const state =
        snap.question && !snap.question.sent
          ? "question"
          : snap.waiting
            ? "approval"
            : hold?.paused
              ? "paused"
              : snap.working
                ? "working"
                : hold?.items.length
                  ? "queued"
                  : "ready";
      items.push({
        id: s.id,
        room: s.id,
        ref,
        title: displayTitle(marks[ref], s.alias),
        project: s.info?.project,
        state,
        at: progress?.start ?? snap.rows.at(-1)?.at ?? s.started,
        steps: progress?.steps ?? 0,
        files: data.outputs?.[s.id]?.total ?? 0,
        queue: hold?.items.length,
        waitingKey: snap.question?.id,
        ...(snap.now?.step ? { step: snap.now.step } : {}),
        ...(state === "approval" && snap.now?.approve
          ? { tool: snap.now.approve.tool, note: snap.now.approve.doing }
          : snap.working && snap.now
            ? { note: snap.now.said ? lead(snap.now.said.text, 60) : snap.now.doing }
            : {}),
        ...(snap.agents ? { agents: snap.agents } : {}),
      });
    }
    const live = new Map(items.filter((x) => x.ref).map((x) => [x.ref, x]));
    const archive = desk.archive();
    const shelf = new Map(archive.map((r) => ["w:" + r.short, r.alias]));
    for (const a of archive.filter((a) => !a.active && !marks["w:" + a.short]?.archived).slice(0, 24)) {
      const ref = "w:" + a.short;
      items.push({
        id: "saved-" + a.short,
        room: "",
        ref,
        title: displayTitle(marks[ref], a.alias),
        state: "saved",
        at: a.last,
        steps: 0,
        files: 0,
      });
    }
    // Which result has the open question of its session, newest first. After a new link a later
    // run may seem to have begun before the question, so the oldest one counts.
    const asking = new Map<string, string>(),
      told = new Set<string>();
    for (const t of data.completed)
      if (desk.bridge.sessions.get(live.get(t.ref)?.room ?? "")?.carries(t)) asking.set(t.ref, t.id);
    for (const t of data.completed) {
      const room = live.get(t.ref),
        s = room && desk.bridge.sessions.get(room.room);
      // Only the latest result of an open session has words, and the one with its open
      // question. None are stored.
      const asks = asking.get(t.ref) === t.id;
      const words = asks || !told.has(t.ref) ? s?.summary(t, asks) : undefined;
      told.add(t.ref);
      items.push({
        id: t.id,
        room: room?.room ?? "",
        ref: t.ref,
        title:
          room?.title ??
          displayTitle(marks[t.ref], shelf.get(t.ref) ?? desk.savedName(t.ref) ?? "#" + t.ref.slice(2)),
        project: room?.project,
        state: t.kind,
        ...(t.cut ? { cut: t.cut } : {}),
        at: t.at,
        steps: t.steps,
        files: t.count,
        unread: t.unread,
        ...words,
      });
    }
    // The result carries the question. Without one it is the session itself.
    for (const i of items)
      if (i.state === "ready" && !asking.has(i.ref) && desk.bridge.sessions.get(i.room)?.asks) i.asks = true;
    issue ||= !!data.storageIssue;
  }
  return {
    host: {
      id: createHash("sha256").update(host).digest("hex").slice(0, 16),
      name: config.name || platformName(),
      platform: platformName(),
      version,
      free: Math.round(freemem() / 1048576),
      total: Math.round(totalmem() / 1048576),
      sessions: rooms.length,
      background: rooms.filter((r) => !!r.info?.windowId).length,
      control,
      native: desk.nativeNew,
      discovery: desk.discoveryAllowed,
    },
    items,
    recoverable: control ? recoverable : 0,
    alerts: control ? alerts : 0,
    issue: control && issue,
    ...(control ? desk.waits.forDevices() : {}),
  };
}
