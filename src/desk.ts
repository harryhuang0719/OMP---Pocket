import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync, renameSync, lstatSync, unlinkSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { RPC } from "./rpc.ts";
import { type Bridge, type Client, type Host } from "./collab.ts";
import { Session, Fault, requireThat, thisHost } from "./session.ts";
import type { Guest } from "./window-end.ts";
import { privateFolder, Workspace } from "./workspace.ts";
import { parseLine, testSlow, testWrite, type CmdReply, type Archive } from "./commands.ts";
import { prepareJournal, publishJournal, checkLease, type MacPicker } from "./native-picker.ts";
import { Attachments } from "./attachments.ts";
import type { Piece } from "./transfer.ts";
import type { ImageContent } from "@oh-my-pi/pi-wire";
import { Projects } from "./projects.ts";
import { Materials } from "./materials.ts";
import type { MaterialRequest, Selection } from "./material-types.ts";
import { scanResources, type Candidate as ParkTarget } from "./resources.ts";
import type { HubIndex, MaterialTotals } from "./project-hub.ts";
import { MacCatalog } from "./mac-catalog.ts";
import { ProfileSummary, summarize } from "./skills.ts";
import { attachShared } from "./desktop.ts";
import { hostLabel } from "./platform.ts";

type Item = { id: string; short: string; alias: string; last: number; journal?: true };
type Special = {
  start: (bridge: Bridge) => Promise<Session>;
  proof: () => string | null;
  end: () => Promise<void>;
  reset?: () => Promise<void>;
  pid: () => number | undefined;
};
type Options = {
  data: string;
  work: string;
  mac?: Client;
  operatorRoot?: string;
  searchPolicy?: import("./knowledge.ts").SearchPolicy;
  discoverMac?: boolean;
  nativeNew?: () => boolean;
  picker?: MacPicker;
  lab?: Special;
  fixture?: { binary: string; env: Record<string, string> };
  model?: string;
  effort?: string;
  onVerified?: (key: string) => void;
};
const uuidRx = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const cleanName = (name: string) => /^[\p{L}\p{N} _·().-]{1,34}$/u.test(name) && name === name.trim();
import { Deliveries } from "./deliveries.ts";
import { Organizer } from "./organizer.ts";
import { roomRef } from "./shared.ts";
import { Check } from "./health.ts";
import type { SessionUsage } from "./usage-types.ts";
import { KnowledgeAccess, protectedName, protectedInput } from "./knowledge.ts";
import { ReviewWatch } from "./review-watch.ts";
export class Desk {
  readonly reviews = new ReviewWatch();
  readonly deliveries: Deliveries;
  readonly organizer: Organizer;
  private readonly access: KnowledgeAccess;
  private check: Check;
  async diagnostics(probe: boolean) {
    requireThat(this.opts.mac && !this.stopping, 503, "profileUnavailable");
    const allow = this.canInspect();
    const power = this.organizer.power;
    const diagnosis = await this.check.run(
      this.opts.mac,
      probe && allow,
      () => (allow ? this.profile() : Promise.reject()),
      {
        mode: this.nativeNew,
        awake: power.active,
        keepAwake: this.organizer.enabled,
        error: power.failed ? "power" : undefined,
      },
    );
    return {
      ...diagnosis,
      linked: [...this.bridge.sessions.values()].filter((s) => s.live && !s.ended && !s.lab).length,
      pending: this.bridge.pending(),
      uptime: Math.floor(process.uptime()),
    };
  }
  private readonly skillSummary = new ProfileSummary();
  private shelf: Item[] = [];
  private workers = new Map<string, RPC>();
  private cache = new Map<string, { hash: string; work: Promise<CmdReply> }>();
  private starting = false;
  private stopping = false;
  private inCommand = new Set<string>();
  transferActive?: (room: string) => boolean;
  private index: string;
  private desktop?: MacCatalog;
  readonly projects: Projects;
  private uploads: Attachments;
  private materials: Materials;
  private observer?: ReturnType<typeof attachShared>;
  private lab?: Session;
  private lastSelected = "";
  constructor(
    readonly bridge: Bridge,
    private opts: Options,
  ) {
    this.access = new KnowledgeAccess(opts.mac, opts.operatorRoot, opts.searchPolicy);
    this.check = new Check(this.access);
    this.projects = new Projects(opts.data, opts.picker?.home ?? "");
    this.deliveries = new Deliveries(opts.work);
    this.organizer = new Organizer({
      work: opts.work,
      data: opts.data,
      deliveries: this.deliveries,
      bridge,
      mac: () => this.desktop,
      shelf: () => this.shelf,
      test: !!opts.fixture,
      profile: () => this.inspectSkills(""),
    });
    this.uploads = new Attachments(opts);
    this.materials = new Materials(opts.data, this.projects, opts.picker?.home ?? "");
    privateFolder(opts.work);
    privateFolder(opts.data);
    this.index = join(opts.data, "sessions.json");
    if (existsSync(this.index)) {
      const list = JSON.parse(readFileSync(this.index, "utf8"));
      requireThat(
        Array.isArray(list) &&
          list.every(
            (i) =>
              uuidRx.test(i.id) &&
              i.short === i.id.slice(0, 8) &&
              cleanName(i.alias) &&
              typeof i.last === "number",
          ),
        500,
        "invalid catalog",
      );
      this.shelf = list;
      if (opts.picker)
        for (const item of this.shelf) {
          try {
            const j = prepareJournal(join(opts.data, item.short), join(opts.work, item.short), item, false);
            if (j) {
              publishJournal(opts.picker, j);
              item.journal = true;
            }
          } catch {
            console.warn("Skipped an unavailable Pocket picker entry.");
          }
        }
    }
    if (opts.discoverMac && opts.mac && opts.picker) {
      this.desktop = new MacCatalog(bridge, {
        client: opts.mac,
        data: opts.data,
        agent: opts.picker.agent,
        ignore: () => opts.lab?.pid(),
        protect: (id) => this.inCommand.has(id) || this.uploads.protected(id) || !!this.transferActive?.(id),
        ...(opts.fixture
          ? {
              testArgs: [
                "--no-rules",
                "--no-skills",
                "--no-tools",
                "--tools",
                "write,ask",
                "--no-extensions",
                "--no-context-files",
                "--no-lsp",
                "--no-judge",
                "--no-spotlight",
                "--model",
                opts.model || "pocketlocal/echo-test",
              ],
            }
          : {}),
      });
    } else if (opts.mac) this.observer = attachShared(bridge, opts.mac, (pid) => pid === opts.lab?.pid());
  }
  background() {
    this.uploads.clean((id) => !!this.bridge.sessions.get(id)?.live);
    this.materials.sweep();
    this.desktop?.background();
  }
  piece(p: Piece, by?: string) {
    const s = this.bridge.sessions.get(p.room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    return this.uploads.piece(s, p, by);
  }
  uploading() {
    return this.materials.busy || [...this.bridge.sessions.keys()].some((id) => this.uploads.protected(id));
  }
  resumeUpload(room: string, ids: string[]) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    return this.uploads.resume(s, ids);
  }
  discard(room: string, ids: string[]) {
    return this.uploads.discard(room, ids);
  }
  attach(room: string, tx: string, action: "followUp", text: string, ids: string[], active: () => boolean) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    return this.uploads.submit(
      s,
      tx,
      action,
      text,
      ids,
      () => active() && !this.stopping && this.bridge.sessions.get(room) === s,
      (body, images) => this.post(room, tx, action, body, images, true),
    );
  }
  intakeSummary() {
    requireThat(this.nativeNew && !this.stopping, 409, "newMode");
    return this.materials.intakeSummary();
  }
  materialsRequest(m: MaterialRequest, device: string, active: () => boolean) {
    requireThat(this.nativeNew && !this.stopping, 409, "newMode");
    return this.materials.request(m, device, () => active() && this.nativeNew && !this.stopping);
  }
  async attachSaved(room: string, tx: string, text: string, selection: Selection, active: () => boolean) {
    const s = this.bridge.sessions.get(room);
    requireThat(
      s?.live &&
        !this.stopping &&
        this.nativeNew &&
        s.access === "control" &&
        s.info?.kind === "share" &&
        active(),
      409,
      "stale",
    );
    const saved = this.materials.select(selection);
    const valid = () =>
      active() &&
      !this.stopping &&
      this.nativeNew &&
      this.bridge.sessions.get(room) === s &&
      !!this.desktop?.matchesRoot(room, saved.project.root) &&
      saved.valid();
    requireThat(valid(), 409, "projectChanged");
    const result = await this.uploads.submit(
      s,
      tx,
      "followUp",
      text,
      selection.ids,
      valid,
      (body, images) => this.post(room, tx, "followUp", body, images, true),
      saved.parts,
    );
    // A failed bookkeeping write cannot turn an accepted send into a retry.
    if (result.status !== "unknown")
      try {
        saved.mark();
      } catch {}
    return result;
  }
  presence(room: string | string[], held: string[]) {
    this.desktop?.presence(room, held);
    if (typeof room === "string" && this.bridge.sessions.get(room)?.live) this.lastSelected = room;
  }
  preview(key: string, current: () => boolean) {
    requireThat(this.desktop, 409, "host");
    return this.desktop.preview(key, current);
  }
  park(key: string, token: string, current: () => boolean, automatic = false, endWork = false) {
    requireThat(this.desktop && !this.stopping, 409, "host");
    const live = () => !this.stopping && current();
    return this.desktop.park(key, token, live, automatic, undefined, endWork);
  }
  savedName(ref: string) {
    return ref.startsWith("m:") ? this.desktop?.nameOf(ref.slice(2)) : undefined;
  }
  // Undefined when this computer has no list of OMP windows.
  get asking() {
    return this.desktop?.asking;
  }
  protectedRoom(room: string) {
    return !this.desktop || this.stopping || this.desktop.protectedRoom(room);
  }
  async restoreGuest(
    key: string,
    expected: { pid: number; id: string; access: string },
    keepSelection = false,
  ) {
    requireThat(this.desktop, 409, "host");
    const room = await this.desktop.restoreGuest(key, expected);
    if (!keepSelection || !this.selected) this.lastSelected = room.id;
    return room;
  }
  // Also those whose OMP has just hung up, until it is clear what became of it.
  settling: () => Guest[] = () => [];
  attached() {
    const shown = this.bridge.sessions.get(this.selected)?.info?.macKey,
      open = this.desktop?.attached() ?? [];
    return [...open, ...this.settling().filter((g) => !open.some((o) => o.id === g.id))].sort(
      (a, b) => Number(b.key === shown) - Number(a.key === shown),
    );
  }
  links(id: string) {
    return !!this.desktop?.attached().some((g) => g.id === id);
  }
  guest(s: Session) {
    return this.desktop?.guest(s);
  }
  // Set by whoever looks for a session after its OMP has ended.
  onGone?: (guest: Guest, at: number) => void;
  onChange?: () => void;
  waiting() {
    return !!this.desktop && this.bridge.pending() > 0;
  }
  watch(listener: () => void) {
    return this.bridge.watchHosts(listener);
  }
  async offered() {
    return (await this.desktop?.offered()) ?? [];
  }
  // Which sessions Pocket takes back as soon as OMP opens them again. Set by whoever looks for them.
  awaited: () => { ref: string; at: number; session: string }[] = () => [];
  // The session on the phone stays, unless there is none.
  async rejoin(host: Host) {
    requireThat(this.desktop && !this.stopping, 409, "host");
    const room = await this.desktop.rejoin(host);
    if (!this.selected) this.lastSelected = room.id;
  }
  sharing() {
    return this.observer?.status();
  }
  retryShare() {
    requireThat(this.observer && !this.stopping, 409, "host");
    this.observer.refresh();
    return this.observer.status();
  }
  // The list is up to seven seconds old. A session that has just been closed is not in it yet, and
  // neither is what it finished.
  relist() {
    this.desktop?.invalidate();
  }
  async macList() {
    if (!this.desktop) return;
    try {
      return await this.desktop.list();
    } catch {
      return [];
    }
  }
  private profile() {
    requireThat(this.opts.mac && !this.stopping, 503, "profileUnavailable");
    return this.skillSummary.get({ ...this.opts.mac, cwd: this.opts.work });
  }
  forgetAuthorization() {
    this.access.reset();
    this.check = new Check(this.access);
  }
  private canInspect() {
    return (
      !!this.desktop ||
      [...this.bridge.sessions.values()].some(
        (s) => s.live && s.info?.kind === "share" && s.access === "control" && !s.lab,
      )
    );
  }
  async prepareLibrary() {
    if (this.canInspect() && this.access.installed) await this.access.allowed();
  }
  library(controller: boolean, device?: string) {
    const view = this.access.library(this.organizer.view(controller), controller && this.canInspect());
    if (controller && device) {
      const refs: NonNullable<typeof view.reviewScopes> = {};
      for (const s of this.bridge.sessions.values()) {
        if (!s.live || s.ended || s.lab || s.access !== "control") continue;
        refs[s.id] = { id: this.organizer.reviewScope(s, device), ready: this.reviews.ready(s, device) };
      }
      view.reviewScopes = refs;
    }
    return view;
  }
  async verifyText(text: unknown) {
    if (protectedInput(text)) requireThat(await this.access.allowed(true), 403, "unknownSkill");
  }
  private async inspectSkills(filter: string) {
    requireThat(this.opts.mac && !this.stopping, 503, "profileUnavailable");
    requireThat(typeof filter === "string" && filter.length <= 80 && !/[\r\n]/.test(filter), 400, "args");
    // Discover the default user profile outside the service configuration folder.
    return this.access.directory(await this.profile(), true);
  }
  async macSkills(filter: string) {
    return summarize(await this.inspectSkills(filter), filter);
  }
  resources(keep: ReadonlySet<string>, speech?: Parameters<typeof scanResources>[5]) {
    requireThat(!this.stopping, 410, "closed");
    return scanResources(
      this.bridge.sessions.values(),
      this.desktop?.samples() ?? [],
      this.desktop?.minutes,
      keep,
      Date.now(),
      speech,
    );
  }
  releaseIdle(targets: ParkTarget[], keep: ReadonlySet<string>, current: () => boolean) {
    requireThat(this.desktop && !this.stopping && current(), 409, "stale");
    return this.desktop.release(targets, keep, () => !this.stopping && current());
  }
  setIdleMinutes(value: unknown) {
    requireThat(this.desktop && !this.stopping, 409, "host");
    this.desktop.setMinutes(value);
    return { minutes: this.desktop.minutes };
  }
  usage() {
    return this.desktop?.usage() ?? [];
  }
  async sessionUsage(s: Session): Promise<SessionUsage> {
    requireThat(!this.stopping && this.bridge.sessions.get(s.id) === s, 410, "closed");
    const current = s.sessionUsage();
    if (s.info?.kind !== "workspace") return current;
    const rpc = this.workers.get(s.info.short);
    if (!rpc || rpc.session !== s) return current;
    const stats = await rpc.sessionUsage();
    requireThat(
      !this.stopping &&
        s.live &&
        this.bridge.sessions.get(s.id) === s &&
        this.workers.get(s.info.short) === rpc,
      410,
      "closed",
    );
    return { ...stats, window: stats.window ?? current.window };
  }
  private createdProjects = new Map<string, { name: string; id: string }>();
  createProject(name: string, tx: string, active: () => boolean) {
    requireThat(this.nativeNew && !!this.opts.picker && !this.stopping, 409, "newMode");
    requireThat(active(), 409, "stale");
    requireThat(typeof tx === "string" && uuidRx.test(tx) && typeof name === "string", 400, "format");
    const previous = this.createdProjects.get(tx);
    if (previous) {
      requireThat(previous.name === name, 409, "conflict");
      this.projects.lookup(previous.id);
      return { id: previous.id };
    }
    const p = this.projects.createEmpty(this.opts.work, name);
    this.createdProjects.set(tx, { name, id: p.id });
    if (this.createdProjects.size > 96)
      this.createdProjects.delete(this.createdProjects.keys().next().value!);
    this.bridge.change();
    return { id: p.id };
  }
  projectHeadings(id: string) {
    requireThat(this.desktop && this.nativeNew && !this.stopping, 409, "newMode");
    const project = this.projects.lookup(id);
    const desktop = this.desktop;
    // Only headings for this registered root. Do not load other project
    // folders, archived documents, or any question answers.
    const keys = new Set(desktop.projectKeys(new Set([project.root])).get(project.root));
    const hints = this.organizer.inbox(
      (s) => !!s.info?.macKey && keys.has(s.info.macKey) && desktop.matchesRoot(s.id, project.root),
    );
    requireThat(this.projects.current(project), 409, "projectChanged");
    return hints;
  }
  async projectHub(): Promise<HubIndex> {
    requireThat(this.desktop && this.nativeNew && !this.stopping, 409, "newMode");
    // Share any in-flight rescan with sync after a close or a launch.
    await this.desktop.list();
    requireThat(this.nativeNew && !this.stopping, 409, "newMode");
    const projects = this.projects.load();
    const available = projects.filter((p) => this.projects.available(p));
    const membership = this.desktop.projectKeys(new Set(available.map((p) => p.root)));
    let totals: Map<string, MaterialTotals> | undefined;
    try {
      totals = this.materials.totals(available);
    } catch {
      /* Keep the session index usable if the shelf is unavailable. */
    }
    const valid = new Set(available.map((p) => p.id));
    return {
      projects: projects.map(({ id, name, root }) => ({
        id,
        name,
        available: valid.has(id),
        keys: valid.has(id) ? (membership.get(root) ?? []) : [],
        materials: valid.has(id) ? totals?.get(id) : undefined,
      })),
    };
  }
  projectCards() {
    if (!this.nativeNew || !this.desktop) return [];
    const cards = this.projects.cards((root) => this.desktop!.keysFor(root));
    return this.access.current
      ? cards
      : cards.map((p) => ({ ...p, skills: p.skills.filter((name) => !protectedName(name)) }));
  }
  get nativeNew() {
    return !!this.desktop && this.opts.nativeNew?.() === true;
  }
  get relay() {
    return this.bridge.relay;
  }
  get proof() {
    return this.lab?.live ? (this.opts.lab?.proof() ?? null) : null;
  }
  get discoveryAllowed() {
    return !!this.desktop;
  }
  get selected() {
    // Managed windows can exit independently of the last phone command.
    // Never advertise a closed guest as the current session on reconnect.
    return this.bridge.sessions.get(this.lastSelected)?.live ? this.lastSelected : "";
  }
  archive(): Archive[] {
    return [...this.shelf]
      .sort((a, b) => b.last - a.last)
      .map(({ short, alias, last }) => ({ short, alias, last, active: this.workers.has(short) }));
  }
  private persist() {
    const tmp = this.index + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(this.shelf), { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.index);
    } finally {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }
  private validShort(id: string) {
    return /^[a-f0-9]{8}$/.test(id);
  }
  private existing(id: string) {
    if (!id) return;
    return [...this.bridge.sessions.values()].find((x) => x.live && (x.id === id || x.info?.short === id));
  }
  private async launch(restore: string, alias: string, active: () => boolean): Promise<Session> {
    requireThat(!this.starting && !this.stopping, 409, "starting");
    requireThat(this.workers.size < 6, 409, "max");
    const id = randomUUID();
    const item: Item | undefined = restore
      ? this.shelf.find((x) => x.short === restore)
      : { id, short: id.slice(0, 8), last: Date.now(), alias: alias || "Pocket " + id.slice(0, 4) };
    requireThat(item && this.validShort(item.short) && cleanName(item.alias), 400, "name");
    const key = item.short,
      existing = this.workers.get(key);
    if (existing) return existing.session;
    const directory = join(this.opts.work, key),
      store = join(this.opts.data, key);
    if (!restore) requireThat(!existsSync(directory) && !existsSync(store), 409, "conflict");
    else requireThat(existsSync(directory) && existsSync(store), 410, "missing");
    this.starting = true;
    let r: RPC | undefined;
    try {
      if (restore && this.opts.picker) await checkLease(item.id, this.opts.fixture);
      const journal = this.opts.picker
        ? prepareJournal(store, directory, item, !restore || !item.journal)
        : undefined;
      if (this.opts.picker) requireThat(journal, 410, "missing");
      r = await RPC.start({
        directory,
        store,
        sessionId: item.id,
        alias: item.alias,
        short: key,
        fixture: this.opts.fixture,
        model: this.opts.model,
        effort: this.opts.effort,
        onChange: this.bridge.change,
        onClose: () => {
          if (r && this.workers.get(key) === r) {
            this.workers.delete(key);
            this.bridge.sessions.delete(r.session.id);
            this.bridge.change();
          }
        },
      });
      requireThat(!this.stopping && active() && r.session.live, 410, "closed");
      if (!restore) await r.native("rename", item.alias);
      if (restore && r.savedTitle && cleanName(r.savedTitle)) {
        item.alias = r.savedTitle;
        r.session.alias = item.alias;
      }
      if (this.opts.picker && journal) {
        publishJournal(this.opts.picker, journal);
        item.journal = true;
      }
      if (!restore) this.shelf.push(item);
      item.last = Date.now();
      this.persist();
      requireThat(!this.stopping && active() && r.session.live, 410, "closed");
      this.workers.set(key, r);
      this.bridge.sessions.set(r.session.id, r.session);
      this.bridge.change();
      return r.session;
    } catch (e) {
      if (r) {
        r.session.close();
        await r.finish();
      }
      throw e;
    } finally {
      this.starting = false;
    }
  }
  private focus(s: Session) {
    this.lastSelected = s.id;
    const item = this.shelf.find((i) => i.short === s.info?.short);
    if (item) {
      item.last = Date.now();
      this.persist();
    }
    return { select: s.id, status: "ok", kind: s.info?.kind };
  }
  editQueue(room: string, revision: number, edit: import("./turns.ts").QueueEdit) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !this.stopping, 410, "closed");
    requireThat(!this.inCommand.has(room), 409, "busy");
    if (edit.kind === "replace" && protectedInput(edit.text))
      requireThat(this.access.current, 403, "unknownSkill");
    if (edit.kind === "replace" && s.info?.kind === "workspace") this.validateInput(edit.text);
    return s.changeQueue(revision, edit);
  }
  private validateInput(text: string) {
    requireThat(typeof text === "string", 400, "format");
    requireThat(!/^[\s]*[!$\/／^]/u.test(text) && !/(?:^|\s)@(?:[./~\\]|file:)/.test(text), 400, "input");
  }
  review(
    room: string,
    tx: string,
    text: string,
    review: unknown,
    watcher?: { device: string; link: string },
  ) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live && !s.ended, 410, "closed");
    requireThat(s.access === "control" && !s.lab, 403, "view");
    requireThat(
      Array.isArray(review) &&
        review.length >= 1 &&
        review.length <= 32 &&
        new Set(review).size === review.length &&
        review.every((k) => typeof k === "string" && /^[a-f0-9]{64}$/.test(k)),
      400,
      "format",
    );
    requireThat(!/^\s*[/／!$^]/.test(text), 400, "command");
    if (watcher) requireThat(uuidRx.test(watcher.link) && watcher.link !== tx, 400, "format");
    let sources: ReturnType<Deliveries["observe"]> | undefined;
    if (s.receiptFor(tx) === "unknown") {
      requireThat(s.releasable, 409, "busy");
      // A working directory never comes from a phone. A stat-based identity
      // binds each original to this room and detects replacement or removal.
      sources = this.deliveries.observe(s);
      const live = new Set(sources.map((f) => f.key));
      requireThat(
        review.every((k) => live.has(k)),
        409,
        "reviewChanged",
      );
    }
    const response = this.post(room, tx, "followUp", text, undefined, true);
    if (sources && watcher && !response.duplicate) this.reviews.track(s, tx, watcher, review, sources);
    return response;
  }
  assignable(s: Session) {
    return (
      !this.stopping &&
      this.bridge.sessions.get(s.id) === s &&
      s.releasable &&
      !this.inCommand.has(s.id) &&
      !this.uploads.protected(s.id) &&
      s.access === "control" &&
      !!s.info &&
      !s.lab
    );
  }
  validateAssignment(s: Session, text: string) {
    requireThat(this.assignable(s), 409, "busy");
    this.validateInput(text);
    // Private tools are authorized per prompt. Always route those through
    // the ordinary, individually reviewed terminal rather than a batch.
    requireThat(!protectedInput(text), 403, "singleOnly");
    s.checkDispatch(text);
  }
  dispatchAssignment(s: Session, id: string, text: string) {
    const previous = this.lastSelected;
    try {
      return this.post(s.id, id, "followUp", text);
    } finally {
      this.lastSelected = previous;
    }
  }
  post(
    room: string,
    tx: string,
    action: "followUp" | "steer" | "stop",
    text: string,
    images?: ImageContent[],
    metadataOnly = false,
  ) {
    const s = this.bridge.sessions.get(room);
    requireThat(s?.live, 410, "closed");
    requireThat(action === "stop" || !this.inCommand.has(room), 409, "busy");
    if (action !== "stop" && protectedInput(text))
      requireThat(this.access.current && s.info?.kind === "share" && !s.lab, 403, "unknownSkill");
    if (s.info?.kind === "workspace" && action !== "stop") this.validateInput(text);
    this.lastSelected = s.id;
    const sent = s.send(tx, action, text, images, metadataOnly);
    const item = this.shelf.find((i) => i.short === s.info?.short);
    if (item && !sent.duplicate) {
      item.last = Date.now();
      this.persist();
    }
    return sent;
  }
  command(
    room: string,
    tx: string,
    line: string,
    active: () => boolean = () => true,
    confirmed?: false | string,
    requestedNative?: boolean,
    projectId?: string,
  ): Promise<CmdReply> {
    requireThat(
      typeof tx === "string" &&
        uuidRx.test(tx) &&
        typeof line === "string" &&
        line.length <= 2000 &&
        typeof room === "string" &&
        room.length <= 48,
      400,
      "format",
    );
    const hash = createHash("sha256")
      .update(JSON.stringify([room, line, requestedNative, projectId]))
      .digest("hex");
    const old = this.cache.get(tx);
    if (old) {
      requireThat(old.hash === hash, 409, "conflict");
      // A cached directory or usage read cannot stand in for a fresh permission check.
      if (
        /^[/／]usage(?:\s|$)/i.test(line.trim()) ||
        (this.bridge.sessions.get(room)?.info?.kind === "share" &&
          /^[/／](?:skills|tools)(?:\s|$)/i.test(line.trim()))
      )
        return this.execute(room, tx, line, active, confirmed, requestedNative, projectId);
      return old.work;
    }
    requireThat(this.cache.size < 4096, 429, "budget");
    const work = this.execute(room, tx, line, active, confirmed, requestedNative, projectId);
    this.cache.set(tx, { hash, work });
    return work;
  }
  clearDevice() {
    // Only cached request outcomes belong to a device. Never abort a running task when the phone sleeps.
    this.forgetAuthorization();
    this.cache.clear();
    this.createdProjects.clear();
    this.uploads.clear();
    this.materials.clear();
    this.desktop?.resetPresence();
  }
  desktopInput(room: string, text: string) {
    const s = this.existing(room);
    requireThat(s && s.info?.kind === "workspace", 403, "host");
    const rpc = this.workers.get(s.info.short);
    requireThat(rpc && !this.inCommand.has(s.id), 409, "busy");
    requireThat(!/[\x00-\x08\x0b-\x1f\x7f]/.test(text), 400, "input");
    rpc.sendMac(text);
  }
  // Would this command take the session away?
  ends(line: unknown) {
    return typeof line === "string" && ["close", "handoff"].includes(parseLine(line)?.name ?? "");
  }
  private async execute(
    room: string,
    tx: string,
    line: string,
    active: () => boolean,
    confirmed?: false | string,
    requestedNative?: boolean,
    projectId?: string,
  ): Promise<CmdReply> {
    requireThat(active() && !this.stopping, 410, "closed");
    const cmd = parseLine(line);
    requireThat(
      cmd?.spec && cmd.spec.group !== "screen" && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(line),
      400,
      "command",
    );
    const { name, args } = cmd;
    if (projectId !== undefined)
      requireThat(name === "new" && requestedNative === true && this.nativeNew, 409, "newMode");
    if (name === "mac") {
      requireThat(this.desktop, 409, "host");
      if (!args) {
        await this.desktop.list(true);
        this.bridge.change();
        return { status: "index" };
      }
      return this.focus(await this.desktop.connect(args.toLowerCase(), active, confirmed));
    }
    if (name === "new" || name === "isolated") {
      requireThat(!args || cleanName(args), 400, "name");
      const native = name === "new" && this.nativeNew;
      // Older clients describe /new as isolated. Never silently give one
      // native tools after the Mac owner changes the creation preference.
      requireThat(requestedNative === undefined || requestedNative === native, 409, "newMode");
      if (!native) return this.focus(await this.launch("", args, active));
      requireThat(!this.starting && this.desktop && this.opts.picker, 409, "starting");
      this.starting = true;
      try {
        const p = projectId !== undefined ? this.projects.lookup(projectId) : undefined;
        const allowed = () => active() && this.nativeNew && (!p || this.projects.current(p));
        const s = await this.desktop.create(this.opts.picker, this.opts.work, args, allowed, p);
        return this.focus(s);
      } finally {
        this.starting = false;
      }
    }
    if (name === "lab") {
      requireThat(!args && this.opts.lab && !this.starting, 409, "starting");
      this.starting = true;
      try {
        const s = this.lab?.live ? this.lab : await this.opts.lab.start(this.bridge);
        if (!active() || this.stopping) {
          s.close();
          throw new Fault(410, "closed");
        }
        this.lab = s;
        return this.focus(s);
      } finally {
        this.starting = false;
      }
    }
    if (name === "resume") {
      const live = this.existing(args);
      if (live) return this.focus(live);
      if (this.desktop && !this.shelf.some((i) => i.short === args)) {
        return this.focus(await this.desktop.connect(args.toLowerCase(), active, confirmed));
      }
      requireThat(this.validShort(args) && this.shelf.some((x) => x.short === args), 400, "session");
      return this.focus(await this.launch(args, "", active));
    }
    const s = this.bridge.sessions.get(room);
    requireThat(s && s.live, 410, "closed");
    const info = s.info!;
    this.lastSelected = room;
    // The terminal client can also issue /usage. Keep this read private to
    // the caller: never append account or session totals to shared history.
    if (name === "usage") {
      requireThat(!args || args.toLowerCase() === "show", 400, "args");
      requireThat(s.access === "control" && !s.lab, 403, "view");
      const stats = await this.sessionUsage(s);
      requireThat(active() && s.live && this.bridge.sessions.get(room) === s, 410, "closed");
      if (stats.source === "unavailable") return { status: "ok", text: "会话未报告用量。" };
      return {
        status: "ok",
        text: [
          stats.source === "workspace"
            ? "工作区统计 · token"
            : stats.source === "attached"
              ? "接入后统计 · token"
              : "可见记录统计 · token",
          "输入    " + (stats.input ?? "—"),
          "输出    " + (stats.output ?? "—"),
          "缓存读  " + (stats.cacheRead ?? "—"),
          "缓存写  " + (stats.cacheWrite ?? "—"),
          "工具    " + (stats.tools ?? "—"),
        ].join("\n"),
      };
    }
    if (
      name === "skills" ||
      (name === "tools" && info.kind === "share" && !args && s.access === "control" && this.opts.mac)
    ) {
      if (info.kind !== "share" || s.lab || !this.opts.mac)
        return {
          status: "ok",
          text: this.desktop
            ? "此会话未加载 " + hostLabel() + " 技能和 MCP。请用 /mac 接入原生 OMP 后再试。"
            : "此会话未加载主机工具。请用 /attach 查看主动分享方式。",
        };
      requireThat(s.access === "control", 403, "view");
      const directory = await this.inspectSkills(args);
      const text = summarize(directory, args, name === "tools");
      requireThat(
        active() && s.live && s.access === "control" && this.bridge.sessions.get(room) === s,
        410,
        "closed",
      );
      // Preserve text for older clients. The structured response belongs only
      // to an unfiltered, explicit read from a writable Mac session.
      if (name !== "skills" || args) return { status: "ok", text };
      if (this.nativeNew && info.macKey) {
        try {
          const project = this.projects.load().find((p) => this.desktop?.matchesRoot(s.id, p.root));
          if (project && this.projects.available(project)) {
            const projectSkills = project.skills.filter((n) => directory.skills.includes(n));
            if (projectSkills.length)
              return { status: "ok", text, directory: { ...directory, projectSkills } };
          }
        } catch {
          /* A missing or invalid optional registry must not break /skills. */
        }
      }
      return { status: "ok", text, directory };
    }
    if (name === "stop" || name === "queue" || name === "steer" || name === "proof" || name === "slow") {
      if (name === "proof" || name === "slow") requireThat(s.lab, 400, "lab");
      const msg = name === "proof" ? testWrite : name === "slow" ? testSlow : args;
      return this.post(room, tx, name === "stop" ? "stop" : name === "steer" ? "steer" : "followUp", msg);
    }
    if (name === "cancel") {
      const by = s.journal?.by(tx),
        own = (id: string) => !by || by === thisHost || s.journal?.by(id) === by;
      requireThat(s.access === "control" && !args && s.cancelQueued(own), 409, "nothing");
      return { status: "cancelled" };
    }
    requireThat(!this.inCommand.has(room), 409, "busy");
    if (name === "close" || name === "handoff") {
      requireThat(!args, 400, "args");
      requireThat(!s.busy && !this.uploads.protected(s.id), 409, "busy");
      const r = this.workers.get(info.short);
      if (name === "handoff") {
        const item = this.shelf.find((a) => a.short === info.short);
        requireThat(
          this.opts.picker && item && r && s.access === "control" && info.kind === "workspace",
          409,
          "host",
        );
        const j = prepareJournal(
          join(this.opts.data, item.short),
          join(this.opts.work, item.short),
          item,
          false,
        );
        requireThat(j, 409, "missing");
        publishJournal(this.opts.picker, j);
        s.close();
        await r.finish();
        await checkLease(item.id, this.opts.fixture);
        this.lastSelected = "";
        return { status: "handoff", select: "", text: "/resume " + item.short };
      }
      s.close();
      if (info.macKey) this.desktop?.invalidate();
      if (r) await r.finish();
      if (s.lab) await (this.opts.lab?.reset ?? this.opts.lab?.end)?.();
      this.lastSelected = "";
      return { status: "closed", select: "" };
    }
    requireThat(
      [
        "session",
        "model",
        "context",
        "tools",
        "effort",
        "rename",
        "compact",
        "fresh",
        "clear",
        "ls",
        "read",
      ].includes(name),
      400,
      "command",
    );
    if (args && !["rename", "compact", "model", "effort", "ls", "read"].includes(name))
      requireThat(name === "session" && args === "info", 400, "args");
    if (name === "rename") {
      requireThat(s.access === "control" && cleanName(args), 400, "name");
      requireThat(![...this.bridge.sessions.values()].some((v) => v !== s && v.alias === args), 409, "alias");
    }
    this.inCommand.add(room);
    try {
      let output = "";
      const rpc = this.workers.get(info.short);
      if (info.kind === "workspace" && rpc) {
        if (name === "ls" || name === "read") {
          requireThat(name === "ls" || !!args, 400, "args");
          const worker = new Workspace(join(this.opts.work, info.short));
          const result = await worker.run(name, { path: args || "." });
          if (result.isError) throw new Fault(400, "path");
          output = result.text || "(empty)";
        } else {
          output = await rpc.native(name, name === "session" ? "" : args);
          if (name === "rename") {
            const item = this.shelf.find((i) => i.short === info.short);
            if (item) {
              item.alias = args;
              this.persist();
            }
          }
        }
      } else {
        const v = s.snapshot();
        switch (name) {
          case "rename":
            // A managed window can now close before the phone returns. Keep its
            // explicit Pocket name on the same identity as the saved results.
            if (info.kind === "share" && info.windowId && info.macKey)
              await this.organizer.edit({ kind: "title", ref: roomRef(s), title: args }, active);
            s.alias = args;
            output = "已更新本机别名 · " + args;
            break;
          case "session":
            output = [
              s.alias + " · " + info.short,
              (info.kind === "lab"
                ? "隔离测试"
                : hostLabel() + (s.access === "view" ? " 只读分享" : " 主动分享")) +
                " · " +
                (v.working ? "运行中" : "空闲"),
              "model  " + (info.model || "未知"),
              "effort " + (info.effort || "—"),
            ].join("\n");
            break;
          case "model":
          case "effort":
            requireThat(!args, 403, "host");
            output = (name === "model" ? info.model : info.effort) || "主机未报告";
            break;
          case "context":
            output =
              "context  " +
              (info.tokens ?? "—") +
              " / " +
              (info.window ?? "—") +
              " tokens\n可见记录 " +
              v.rows.length;
            break;
          case "tools":
            output = s.lab
              ? "* write · 临时文件"
              : "工具由原 " +
                hostLabel() +
                " 会话管理。" +
                (info.executing ? " 正在运行 " + info.executing : "");
            break;
          default:
            throw new Fault(403, "host");
        }
      }
      requireThat(active() && s.live && this.bridge.sessions.get(s.id) === s, 410, "closed");
      s.append("command", line, tx);
      s.append("output", output);
      return { status: "ok", ...(name === "model" && !args && rpc ? { options: rpc.modelList } : {}) };
    } finally {
      this.inCommand.delete(room);
    }
  }
  get canStop() {
    return (
      !this.starting &&
      !this.stopping &&
      !this.inCommand.size &&
      !this.desktop?.changingWindows &&
      !this.uploading() &&
      [...this.bridge.sessions.values()].every((s) => s.ended || s.releasable)
    );
  }
  async shutdown() {
    this.stopping = true;
    this.organizer.close();
    this.uploads.clear();
    this.materials.clear();
    this.observer?.stop();
    this.desktop?.shutdown();
    const all = [...this.workers.values()];
    this.bridge.revoke();
    await Promise.all([...all.map((r) => r.finish()), this.opts.lab?.end()]);
  }
}
