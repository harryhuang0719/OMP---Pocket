// Mac only. This module is never imported by the browser. OMP advertises
// registered tools even when its service token is missing or revoked.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "./collab.ts";
import type { SkillDirectory } from "./commands.ts";
import type { LibraryView } from "./shared.ts";

export const knowledge = { skill: "private-search", alias: "lookup", title: "Private search" };
export const protectedName = (value: string) =>
  value
    .toLowerCase()
    .split("/")
    .some((key) => key.replace(/[._]/g, "-") === knowledge.skill);
export const protectedAlias = (value: string) =>
  value.toLowerCase() === knowledge.alias || protectedName(value);
export const protectedInput = (text: unknown) =>
  typeof text === "string" &&
  (/\bmcp-private[._-]search\b/i.test(text) ||
    /\bmcp__private_search_[A-Za-z0-9_]+\b/i.test(text) ||
    /(?:^|[\s(])skill:\/\/(?:[\w-]+\/)*private[._-]search(?=$|[^\w-])/i.test(text) ||
    /^\s*[/／](?:(?:queue|steer)\s+[/／])?(?:lookup|private[._-]search|skill(?:\s+|:)(?:[\w-]+\/)*private[._-]search)(?:\s|$)/i.test(
      text,
    ));

// The public host does not ship an index provider. Only a trusted host
// integration may supply this callback, never an HTTP request or a project.
// The callback must independently verify access with the service.
// "outdated": the provider on this computer is a version that the callback cannot check. That is
// no permission. /health says so, in place of an entry that is silently gone.
export type SearchPolicy = (executable: string, home: string) => Promise<boolean | "outdated">;

function trustedFile(path: string, privateOnly: boolean) {
  const s = lstatSync(path);
  if (
    !s.isFile() ||
    realpathSync(path) !== path ||
    s.uid !== process.getuid?.() ||
    s.nlink !== 1 ||
    s.mode & (privateOnly ? 0o077 : 0o022)
  )
    throw Error("private file required");
  return s;
}

function registered(c: Client, root: string) {
  try {
    const home = c.env.HOME;
    if (!home || root !== join(home, ".config/omp-pocket")) return;
    const directory = lstatSync(root);
    if (
      !directory.isDirectory() ||
      realpathSync(root) !== root ||
      directory.uid !== process.getuid?.() ||
      directory.mode & 0o077
    )
      return;
    const marker = trustedFile(join(root, "private-search.enabled"), true);
    if (marker.size !== 0) return;
    const path = join(c.env.PI_CODING_AGENT_DIR || join(home, ".omp/agent"), "mcp.json");
    const config = trustedFile(path, false);
    if (config.size > 1024 * 1024) return;
    const doc = JSON.parse(readFileSync(path, "utf8"));
    const s = doc.mcpServers?.[knowledge.skill];
    const exe = join(root, "search-adapter");
    const adapter = trustedFile(exe, true);
    if (!(adapter.mode & 0o100)) return;
    if (
      !s ||
      s.command !== exe ||
      JSON.stringify(s.args) !== '["serve"]' ||
      s.disabled ||
      doc.disabledServers?.includes(knowledge.skill) ||
      Object.keys(s.env ?? {}).length
    )
      return;
    const token = trustedFile(join(root, "search.token"), true);
    if (!token.size || token.size > 8192) return;
    return {
      exe,
      stamp: [marker, config, token, adapter].map((f) => [f.ino, f.ctimeMs, f.mtimeMs].join(":")).join("/"),
    };
  } catch {
    return;
  }
}

type Verdict = { granted: boolean; outdated: boolean };
export class KnowledgeAccess {
  private checked?: { stamp: string; allowed: boolean; expires: number; outdated: boolean };
  private flight?: { stamp: string; work: Promise<Verdict> };
  // The answer that the lists show is another one now.
  onChange?: () => void;
  constructor(
    private client?: Client,
    private root = "",
    private readonly policy?: SearchPolicy,
    // A policy that has not answered by then has said no. Nobody waits for it longer.
    private readonly patience = 6500,
  ) {}

  private local() {
    const registration = this.policy && this.client && registered(this.client, this.root);
    if (!registration || registration.stamp !== this.checked?.stamp) this.checked = undefined;
    return registration;
  }

  reset() {
    this.checked = undefined;
    this.flight = undefined;
  }

  get installed() {
    return !!this.local();
  }

  // A permission to send: the service said yes within the last minute.
  get current() {
    return !!(this.local() && this.checked?.allowed && Date.now() < this.checked.expires);
  }
  // What the lists show: the last answer for this registration, while renew() asks again.
  get shown() {
    return !!(this.local() && this.checked?.allowed);
  }
  // The provider on this computer is not one that the integration can check. Nothing is shown then.
  get outdated() {
    return !!(this.local() && this.checked?.outdated);
  }
  // Asks again when the answer got old, and never waits for it.
  renew() {
    const reg = this.local();
    if (!reg || !this.client || this.flight?.stamp === reg.stamp) return;
    if (this.checked && Date.now() < this.checked.expires) return;
    void this.allowed().catch(() => {});
  }

  async allowed(fresh = false) {
    const reg = this.local();
    if (!reg || !this.client) return false;
    if (this.flight?.stamp === reg.stamp) return (await this.flight.work).granted && this.current;
    if (!fresh && this.checked && Date.now() < this.checked.expires) return this.checked.allowed;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const work: Promise<Verdict> = Promise.race([
      Promise.resolve().then(() => this.policy!(reg.exe, this.client!.env.HOME!)),
      new Promise<false>((no) => (limit = setTimeout(() => no(false), this.patience))),
    ])
      .then((answer) => ({ granted: answer === true, outdated: answer === "outdated" }))
      .catch(() => ({ granted: false, outdated: false }))
      .finally(() => clearTimeout(limit));
    this.flight = { stamp: reg.stamp, work };
    try {
      const { granted, outdated } = await work;
      if (this.flight?.work !== work || this.local()?.stamp !== reg.stamp) return false;
      const before = !!this.checked?.allowed;
      this.checked = { stamp: reg.stamp, allowed: granted, expires: Date.now() + 60_000, outdated };
      if (before !== granted) this.onChange?.();
      return granted;
    } finally {
      if (this.flight?.work === work) this.flight = undefined;
    }
  }

  async directory(info: SkillDirectory, fresh = false): Promise<SkillDirectory> {
    if (info.servers.some(([key]) => key === knowledge.skill) && (await this.allowed(fresh)) && this.current)
      return info;
    return publicDirectory(info);
  }

  library(view: LibraryView, controller: boolean): LibraryView {
    if (controller && this.shown) return { ...view, search: knowledge };
    const safe = { ...view };
    delete safe.search;
    return {
      ...safe,
      favorites: view.favorites.filter((key) => !protectedName(key)),
      shortcuts: view.shortcuts.filter(
        (s) => !protectedName(s.skill) && !protectedAlias(s.alias) && !protectedInput(s.instruction),
      ),
    };
  }

  probeClient() {
    const config = this.local();
    if (!config || !this.current) return;
    return { exe: config.exe, root: this.root, home: this.client!.env.HOME, stamp: config.stamp };
  }
}

export function publicDirectory(info: SkillDirectory): SkillDirectory {
  return {
    ...info,
    commands: info.commands.filter((key) => !protectedName(key)),
    servers: info.servers.filter(([key]) => !protectedName(key)),
    skills: info.skills.filter((key) => !protectedName(key)),
    ...(info.projectSkills ? { projectSkills: info.projectSkills.filter((key) => !protectedName(key)) } : {}),
  };
}
