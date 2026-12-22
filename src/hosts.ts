import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { freemem, totalmem, release } from "node:os";
import { createHash } from "node:crypto";
import type { Desk } from "./desk.ts";
import { displayTitle, roomRef } from "./shared.ts";
import { version } from "../package.json";
import type { HostBoard, DashboardItem } from "./work-items.ts";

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

export const platformName = () =>
  process.platform === "darwin" ? "macOS" : /microsoft|wsl/i.test(release()) ? "WSL2" : "Linux";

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
    for (const t of data.completed) {
      const room = live.get(t.ref);
      items.push({
        id: t.id,
        room: room?.room ?? "",
        ref: t.ref,
        title: room?.title ?? displayTitle(marks[t.ref], shelf.get(t.ref) ?? "#" + t.ref.slice(2)),
        project: room?.project,
        state: t.kind,
        at: t.at,
        steps: t.steps,
        files: t.count,
        unread: t.unread,
      });
    }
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
  };
}
