// The whole way of an alert: OMP's frames go in at one end, what the owner sees
// on a locked phone comes out at the other. Only OMP, the push service, the phone
// and the clock are made up. Nothing leaves this computer.
import { setSystemTime } from "bun:test";
import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { COLLAB_PROTO, type HostFrame } from "@oh-my-pi/pi-wire";
import { AwaitingDevice, call, enterTrial, newIdentity, sleeping, type Keys } from "../src/channel.ts";
import type { Host } from "../src/collab.ts";
import { controlSocket } from "../src/console.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import type { WindowEntry } from "../src/mac-windows.ts";
import { createService } from "../src/service.ts";
import type { OmpWindow } from "../src/waiting-omp.ts";
import { Session, type Outbound } from "../src/session.ts";
import type { MenuReport, WaitingItem } from "../src/waiting-types.ts";
import { makeCodexHome, type CodexHome } from "./codex-home.ts";
import { scratchRoot } from "./scratch.mjs";

export const second = 1000,
  minute = 60 * second,
  hour = 60 * minute;
// The time in which an alert arrives. The end of a task is reported a moment later.
export const soon = 3 * second;
const site = "desk.example.net",
  // Another computer of the owner. Its page shows this one too, see visitor().
  office = "https://office.example.net";
const script = readFileSync(join(import.meta.dir, "../web/notify.js"), "utf8");
const turn = () => new Promise<void>((done) => setImmediate(done));

// Words for the stories. All of them are invented.
export const steps = ["读取三份样本", "整理异常清单", "核对日期", "写汇总表", "检查结果"];
export const reading = "三份样本已经读完，正在整理异常清单。";
export const result = "三份样本都核对完了，共剔除两份，汇总表已经更新。";
export const ask = "缺日期的两份要剔除吗？";
// Rows for a test, one a line, cells between double bars. The sign ⏎ is a line break.
export const table = (text: string) =>
  text.split("\n").flatMap((row) => {
    const cells = row.split("||").map((c) => c.trim().replaceAll("⏎", "\n"));
    return cells.length > 1 ? [cells] : [];
  });

// What a computer needs so that its Pocket may look at Codex. The folder of Codex is made up as well.
export const withCodex = (home: string) => ({ codex: { config: join(home, "config") } });

export class Lab {
  app!: Awaited<ReturnType<typeof createService>>;
  private clock = new Date(2027, 0, 4, 9, 0).getTime();
  // `live`: for a real page, see owner-states.ts. Then the time is the one of this computer.
  // `more`: what else the computer of this lab has, by its home folder.
  constructor(
    private readonly live = false,
    private readonly more: (home: string) => Partial<ConstructorParameters<typeof Desk>[1]> = () => ({}),
  ) {}
  get now() {
    return this.live ? Date.now() : this.clock;
  }
  private readonly root = mkdtempSync(join(scratchRoot(), "opk-alerts-"));
  get home() {
    return this.root;
  }
  readonly devices = new Devices(this.root);
  private readonly phones: Phone[] = [];
  private omps: Omp[] = [];
  // By how much the clock that the service is given goes before the one of this computer.
  ahead = 0;
  private beats: { every: number; due: number; run: () => void }[] = [];
  // Codex on this computer, when it may be looked at. See codexOn().
  codex!: CodexHome;
  private config = "";
  private readonly turns = new Map<string, string>();
  // Sessions whose OMP is gone, as scripts/open-sessions.ts keeps them.
  private awaited: ReturnType<Desk["awaited"]> = [];
  socket = "";
  // The menu bar app of this computer, when it has one. And the socket on which that asks.
  private bar?: Menu;
  private door?: { path: string; server: ReturnType<typeof controlSocket> };
  private readonly before = { fetch: globalThis.fetch, setInterval: globalThis.setInterval };
  // Apart from the constructor, so that a start that fails can still be closed.
  async open() {
    if (!this.live) setSystemTime(this.now);
    mkdirSync(join(this.root, "agent"), { mode: 0o700 });
    // A window closes only when nobody else holds its session. OMP is asked for that. A saved
    // session is read only where OMP shares its sessions with the right to write.
    const free = `#!/bin/sh
case "$1 $2" in
"session lease") echo '{"held":[],"unknown":[]}' ;;
"config get") echo '{"value":"control"}' ;;
esac
`;
    writeFileSync(join(this.root, "omp"), free, { mode: 0o700 });
    this.config = this.more(this.root).codex?.config ?? "";
    if (this.config) {
      mkdirSync(this.config, { recursive: true, mode: 0o700 });
      this.codex = makeCodexHome(this.root, { live: true, now: this.now });
    }
    globalThis.fetch = this.fetch as typeof fetch;
    await this.start();
  }
  private fetch = async (url: string, init: BunFetchRequestInit) => {
    if (init.unix) return this.before.fetch(url, init); // A test that knows the way itself.
    const phone = this.phones.find((p) => p.endpoint === url);
    if (phone) return phone.push(init);
    const here = "https://" + site,
      across = url.startsWith(here + "/peer/");
    if (!url.startsWith("/") && !across) throw Error("The lab has no way to " + url);
    return this.before.fetch("http://localhost" + (across ? url.slice(here.length) : url), {
      unix: this.socket,
      method: "POST",
      body: String(init.body),
      headers: across
        ? { host: site, origin: office, "content-type": "text/plain" }
        : { host: site, origin: here, "content-type": "application/jose" },
    });
  };
  private async start() {
    const { root, devices } = this,
      env = { HOME: root, PATH: "/usr/bin:/bin" },
      binary = join(root, "omp"),
      socket = (this.socket = join(root, randomBytes(4).toString("hex")));
    const open = (bridge: ConstructorParameters<typeof Desk>[0]) =>
      new Desk(bridge, {
        work: join(root, "work"),
        data: join(root, "data"),
        mac: { binary, cwd: root, env },
        picker: { home: root, agent: join(root, "agent") },
        discoverMac: true,
        nativeNew: () => true,
        fixture: { binary, env },
        // Whichever system the test runs on, this computer is a Mac.
        menu: true,
        ...this.more(root),
      });
    const allow = async () => true,
      ensureRoom = async () => {},
      terminal = { devices, port: 0, open };
    // The seconds of the service are the seconds of the lab.
    this.beats = [];
    if (!this.live)
      globalThis.setInterval = ((run: () => void, every: number) => {
        this.beats.push({ run, every, due: this.now + every });
        return this.before.setInterval(() => {}, 2 ** 30);
      }) as unknown as typeof setInterval;
    const trial = { socket, host: site, allow, ensureRoom, terminal };
    this.app = await createService({ now: () => this.now + this.ahead, trial }).finally(
      () => (globalThis.setInterval = this.before.setInterval),
    );
    this.app.desk!.awaited = () => this.awaited;
    this.app.desk!.onGone = ({ key, id }, at) => void this.awaited.push({ ref: "m:" + key, at, session: id });
    // The windows of OMP, without the tmux and the processes of this computer.
    Object.assign(this.desktop, {
      active: () => this.omps.filter((o) => !o.session.ended).map((o) => o.host),
      windows: () => this.omps.filter((o) => o.open && !o.session.ended).map((o) => o.window),
      shared: async () => this.omps.flatMap((o) => (o.file && !o.gone ? [o.listed] : [])),
    });
  }
  private get desktop() {
    return (this.app.desk as any).desktop;
  }
  // Until every push has arrived and no window is on its way out.
  async settle() {
    do await turn();
    while (this.phones.some((p) => p.busy));
    while (this.desktop.changingWindows) await Bun.sleep(10);
  }
  async pass(ms: number) {
    if (this.live) return Bun.sleep(ms);
    for (const end = this.now + ms; this.now < end; await this.settle()) {
      setSystemTime((this.clock = Math.min(end, this.now + second)));
      for (const b of this.beats)
        if (b.due <= this.now) {
          b.due = this.now + b.every;
          b.run();
        }
      await this.bar?.second();
    }
    await this.app.desk!.macList(); // As every page that is open asks for it.
  }
  // The Mac sleeps. Its clock goes on, everything else stands still.
  sleep(ms: number) {
    setSystemTime((this.clock += ms));
  }
  // Someone sets the clock of the Mac. The timers go by another one.
  sets(ms: number) {
    this.sleep(ms);
    for (const b of this.beats) b.due += ms;
  }
  async restart() {
    this.shuts();
    this.app.close();
    this.omps = [];
    await this.start();
  }
  // What a program on this computer asks of Pocket: the menu bar app, or `./omp-pocket`.
  async local(route: string, body?: object) {
    if (!this.door) {
      const path = join(this.root, randomBytes(4).toString("hex")),
        { waits } = this.app.desk!;
      this.door = { path, server: controlSocket(path, this.app, this.devices, () => ({}), undefined, waits) };
    }
    const res = await this.before.fetch("http://localhost" + route, {
      unix: this.door.path,
      headers: { host: "pocket.local" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw Error(route + " " + res.status);
    return (await res.json()) as any;
  }
  private shuts() {
    this.door?.server.stop(true);
    this.door = undefined;
  }
  // The menu bar app starts, and the owner is at work on this Mac. `old`: the app of 2.14, which tells
  // nothing of him.
  async menu(old = false) {
    this.bar = new Menu(this, old);
    await this.bar.asks();
    return this.bar;
  }
  // A page has asked for access and shows this code. The owner types it in on the Mac.
  pair(code: string) {
    this.devices.confirm(code, true, "Phone");
  }
  // The owner takes this phone off the list on the Mac, or every phone.
  removes(phone?: Phone, told = true) {
    this.devices.forget(phone?.keys.device);
    if (told) this.app.reconcile();
  }
  // The owner takes the device that came last off the list on the Mac.
  removesLast() {
    this.devices.forget(this.devices.list().at(-1)!.id);
    this.app.reconcile();
  }
  // A folder that the owner added as a project. The session works in it.
  project(name: string, omp: Omp) {
    const root = join(this.root, "work", name);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.app.desk!.projects.local({ action: "add", root, name });
    this.desktop.hostRoots.set(omp.id, root);
    this.app.bridge.change();
  }
  // `words`: what the owner answered to "may alerts name the task". Left out: never asked.
  async phone(words?: boolean, language = "zh-CN") {
    const phone = new Phone(this, language),
      key = await newIdentity();
    const { code } = await enterTrial("", undefined, key).catch((e: AwaitingDevice) => e as any);
    this.devices.confirm(code, true, "Phone " + (this.phones.length + 1));
    phone.keys = await enterTrial("", undefined, (phone.key = key));
    this.phones.push(phone);
    await phone.call({ op: "push", mode: "all", subscription: phone.subscription });
    if (words !== undefined) await phone.call({ op: "pushDetail", detail: words });
    await phone.lock();
    return phone;
  }
  // The same phone on the page of another computer that this one lets in. No alerts come that way.
  async visitor() {
    writeFileSync(
      join(this.root, "hosts-v2.json"),
      JSON.stringify({ version: 2, name: "", peers: [], allowed: [office] }),
      { mode: 0o600 },
    );
    const phone = new Phone(this, "zh-CN"),
      enter = () => enterTrial("", undefined, phone.key, undefined, "https://" + site);
    phone.key = await newIdentity();
    this.devices.confirm((await enter().catch((e: AwaitingDevice) => e as any)).code, true, "Office");
    phone.keys = await enter();
    return phone;
  }
  // `called`: the title in OMP. Without one Pocket makes up a name from the folder.
  // `history`: what was said before Pocket linked to the session, and whether OMP is at work.
  omp(name = "样本核对", called = name, history: History = [], busy = false) {
    return this.links(new Omp(this, name, called), history, busy);
  }
  // A session that OMP shares for reading only.
  watched(name = "月度汇总") {
    return this.links(new Omp(this, name, name, undefined, true, "view"), [], true);
  }
  // Which sessions Pocket would take back.
  get gone() {
    return this.awaited.map((a) => a.ref);
  }
  // The same conversation, linked once more with what was said in the meantime.
  again(omp: Omp, history: History, busy = false) {
    omp.session.close();
    this.awaited = this.awaited.filter((a) => a.ref !== "m:" + omp.key);
    return this.links(new Omp(this, omp.called, omp.called, omp.id), history, busy);
  }
  // Another conversation. The part of its id that Pocket shows is the same: both began in one millisecond.
  twin(omp: Omp) {
    const id = omp.id.slice(0, 13) + crypto.randomUUID().slice(13);
    return this.links(new Omp(this, omp.called, omp.called, id));
  }
  // OMP lists this window from now on and writes its conversation down. `linked`: Pocket has opened it
  // for a device. `file`: a conversation that goes on.
  async records(omp: Omp, linked = true, file = "") {
    const folder = join(this.root, "agent/sessions/demo"),
      { id } = omp;
    omp.file = file || join(folder, "2027_" + id + ".jsonl");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!file)
      writeFileSync(omp.file, JSON.stringify({ type: "session", id, cwd: this.root }) + "\n", {
        mode: 0o600,
      });
    // Any number does. Nobody asks for the process of this window.
    if (linked) this.desktop.pids.set(id, 4711);
    return omp;
  }
  // Pocket links to that window once more, and OMP sends what it has written down.
  async relinks(omp: Omp, linked = true) {
    const lines = readFileSync(omp.file, "utf8").trim().split("\n").slice(1),
      again = await this.again(
        omp,
        lines.map((line) => JSON.parse(line) as object),
      );
    return this.records(again, linked, omp.file);
  }
  // A window that no device has opened.
  async alone(name = "样本核对", called = name) {
    const omp = new Omp(this, name, called);
    this.omps.push(omp);
    omp.session.receive({ ...welcome(omp.id, called), state: state(false, called).state } as any);
    return this.records(omp, false);
  }
  // What the owner does in the terminal, `./omp-pocket codex on` and `off`. The file tells when that was.
  codexOn(send = false, codex = this.codex) {
    codex.on(this.config, send);
    const at = new Date(this.now);
    utimesSync(join(this.config, "codex.json"), at, at);
  }
  codexOff() {
    rmSync(join(this.config, "codex.json"), { force: true });
  }
  // The owner writes to Codex and it begins, in a new session or in one that is there. The id of the
  // session comes back.
  codexStarts(
    name: string | null = "账本对账",
    thread = this.codex.thread({ name, updated: this.now }),
    asked?: string,
  ) {
    this.touches(thread);
    this.turns.set(thread, this.codex.turn(thread, { at: this.now, asked }));
    return thread;
  }
  // Its reply. Pocket believes it after twenty seconds, for Codex may go on by itself.
  codexEnds(thread: string, words = result, status = "completed") {
    this.touches(thread);
    this.codex.reply(thread, this.turns.get(thread)!, words, { at: this.now, status });
  }
  // The owner looks at that reply in the terminal.
  codexReads(thread: string) {
    this.codex.receipt(thread, this.turns.get(thread)!);
  }
  private touches(thread: string) {
    this.codex.run("state_5.sqlite", "update threads set updated_at_ms = ? where id = ?", this.now, thread);
  }
  // A command that the owner types on the Mac.
  types(omp: Omp, line: string) {
    return this.app.typed(omp.room, line);
  }
  // The exercise that needs no OMP. It is at work.
  lesson() {
    const { sessions, change } = this.app.bridge,
      id = crypto.randomUUID(),
      s = new Session(
        "练习",
        "control",
        id,
        () => {},
        change,
        () => sessions.delete(s.id),
        true,
      );
    sessions.set(s.id, s);
    s.receive({ ...welcome(id, "练习", false), state: state(true, "练习").state } as unknown as HostFrame);
    return s;
  }
  // A link that the owner passed on by hand. Pocket does not know the conversation behind it.
  link(name = "样本核对") {
    return this.links(new Omp(this, name, name, undefined, false));
  }
  private async links(omp: Omp, history: History = [], busy = false) {
    const { called } = omp;
    this.omps.push(omp);
    this.app.bridge.sessions.set(omp.room, omp.session);
    this.desktop.connected.set(omp.id, omp.session);
    const said = ([role, words, at = this.now]: Said) => ({
      ...message({ role, content: text(words), ...(role === "assistant" ? { stopReason: "stop" } : {}) })
        .entry,
      timestamp: new Date(at).toISOString(),
    });
    const entries = history.map((h) => (Array.isArray(h) ? said(h as Said) : h));
    await omp.send(
      {
        ...welcome(omp.id, called, omp.access === "view"),
        state: state(busy, called).state,
        entryCount: entries.length,
      },
      ...(entries.length ? [{ t: "snapshot-chunk", entries, final: true }] : []),
    );
    return omp;
  }
  async several(names: string[]) {
    const all: Omp[] = [];
    for (const name of names) all.push(await this.omp(name));
    return all;
  }
  // A task with a to-do list, at its second step.
  async working() {
    const omp = await this.omp();
    await omp.owner("核对三月的样本");
    await omp.lists(steps, 2);
    await omp.works(reading);
    return omp;
  }
  // A finished task. A command that OMP started for it still runs.
  async finished(words = result) {
    const omp = await this.omp();
    await omp.owner();
    await omp.leaves("job-1");
    await omp.ends(words);
    return omp;
  }
  // The results that Pocket keeps, newest first.
  get tickets() {
    return this.app.desk!.library(true).completed;
  }
  get ticket() {
    return this.tickets[0]?.id;
  }
  // The owner has looked at every result.
  async reviewed() {
    for (const { id } of this.tickets)
      await this.app.desk!.organizer.edit({ kind: "reviewTask", id, read: true }, () => true);
    this.app.bridge.change();
  }
  // The owner closes a session on the Mac. Its conversation is one of the saved ones then.
  async closes(omp: Omp) {
    this.saves(omp);
    omp.session.close();
    this.desktop.invalidate();
    await this.app.desk!.macList();
  }
  private saves(omp: Omp) {
    const folder = join(this.root, "agent/sessions/demo"),
      row = (more: object) => JSON.stringify(more) + "\n";
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(folder, "2027_" + omp.id + ".jsonl"),
      row({ type: "title", title: omp.called }) +
        row({ type: "session", id: omp.id, cwd: this.root, timestamp: new Date().toISOString() }),
      { mode: 0o600 },
    );
  }
  // OMP hangs up. Its process ends `after` that, or goes on when the owner only stops sharing.
  async hangsUp(omp: Omp, after = Infinity) {
    this.saves(omp);
    omp.withWindow();
    this.desktop.pids.set(omp.id, omp.child!.pid);
    if (!after) await omp.exits();
    omp.session.hungUp();
    if (!after || after === Infinity) return;
    await this.pass(after);
    await omp.exits();
  }
  async close() {
    for (const o of this.omps) o.child?.kill();
    await Promise.all(this.omps.map((o) => o.child?.exited));
    this.shuts();
    this.app?.close();
    this.codex?.close();
    Object.assign(globalThis, this.before);
    setSystemTime();
    rmSync(this.root, { recursive: true, force: true });
  }
}

// Without a time it was said just before the link. Or an entry as OMP wrote it down.
type Said = [role: string, words: string, at?: number];
type History = (Said | object)[];
type Shown = { text: string; tag: string; close(): void };
// The menu bar app, and the owner in front of it. It asks every 20 seconds, and at once when the screen is
// locked or unlocked and when he touches the Mac again after half a minute.
export class Menu {
  private touched: number;
  private due = 0;
  private busy = true;
  private locked = false;
  private gone = false;
  constructor(
    private readonly lab: Lab,
    private readonly old: boolean,
  ) {
    this.touched = lab.now;
  }
  // Called after every second of the service.
  async second() {
    if (this.busy) this.touched = this.lab.now;
    if (!this.gone && this.lab.now >= this.due) await this.asks();
  }
  // `more`: the rows it has shown.
  async asks(more: { drawn?: string[]; shown?: string[] } = {}): Promise<{ items: WaitingItem[] }> {
    const idle = (this.lab.now - this.touched) / second,
      report: MenuReport = this.old ? {} : { idle, locked: this.locked, notify: "allowed" };
    this.due = this.lab.now + 20 * second;
    return this.lab.local("/waiting", { ...report, ...more });
  }
  // The owner opens the menu and sees what it lists.
  async opens() {
    await this.touches();
    const { items } = await this.asks();
    return this.asks({ drawn: items.map((row) => row.key) });
  }
  // He works at the Mac until he does something else.
  async touches() {
    const back = this.lab.now - this.touched >= 30 * second;
    this.touched = this.lab.now;
    this.busy = true;
    if (back) await this.asks();
  }
  // He only looks, or has gone without locking the screen. The Mac cannot tell.
  rests() {
    this.touched = this.lab.now;
    this.busy = false;
  }
  async locks() {
    this.rests();
    this.locked = true;
    await this.asks();
  }
  async unlocks() {
    this.locked = false;
    this.touched = this.lab.now;
    this.busy = true;
    await this.asks();
  }
  // The app ends, or does not get through to Pocket any more.
  quits() {
    this.gone = true;
  }
}
// A phone with Pocket on its home screen, locked and in a pocket.
export class Phone {
  private readonly pair = createECDH("prime256v1");
  private readonly auth = randomBytes(16);
  readonly endpoint = "https://web.push.apple.com/" + randomBytes(8).toString("hex");
  keys!: Keys;
  key!: Awaited<ReturnType<typeof newIdentity>>;
  // What the push service answers next. After that it accepts everything.
  answers: (number | "no answer")[] = [];
  busy = 0;
  // Every message that reached this phone, decrypted.
  readonly letters: string[] = [];
  // All that Pocket handed to the push service for it, also what that refused, with what it says to that.
  readonly sent: { at: number; ttl: string; urgency: string; topic: string; text: string }[] = [];
  private online = true;
  private waiting?: { body: Buffer; until: number };
  private shown: Shown[] = [];
  private arrived: string[] = [];
  private opened = "";
  private readonly handlers: Record<string, (event: object) => void> = {};
  constructor(
    private readonly lab: Lab,
    language: string,
  ) {
    this.pair.generateKeys();
    const scope: Record<string, unknown> = {
      URL,
      Date,
      setTimeout,
      clearTimeout,
      navigator: { language },
      location: { origin: "https://" + site },
      addEventListener: (name: string, run: (event: object) => void) => (this.handlers[name] = run),
      registration: {
        // iOS finds notifications by their tag and never replaces one.
        getNotifications: async ({ tag }: { tag: string }) => this.shown.filter((n) => n.tag === tag),
        showNotification: async (title: string, { body, silent, ...rest }: any) => {
          const text = [title, ...body.split("\n")].join(" / "),
            close = () => (this.shown = this.shown.filter((n) => n.close !== close));
          this.shown.push({ ...rest, text, close });
          this.arrived.push((silent ? "silent: " : "rings: ") + text);
        },
      },
      clients: { matchAll: async () => [], openWindow: async (url: string) => (this.opened = url) },
    };
    runInNewContext(script, Object.assign(scope, { self: scope }));
  }
  private async run(name: string, event: object) {
    let work: Promise<unknown> | undefined;
    this.handlers[name]!({ ...event, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  }
  get subscription() {
    const keys = { p256dh: this.pair.getPublicKey("base64url"), auth: this.auth.toString("base64url") };
    return { endpoint: this.endpoint, keys };
  }
  // The push service. For a phone that is off it keeps the newest message, until its time is up.
  async push(init: RequestInit) {
    this.busy++;
    try {
      const answer = this.answers.shift() ?? 201,
        headers = new Headers(init.headers),
        [ttl, urgency, topic] = ["ttl", "urgency", "topic"].map((name) => headers.get(name) ?? ""),
        body = Buffer.from(init.body as Uint8Array);
      this.sent.push({ at: this.lab.now, ttl, urgency, topic, text: unseal(body, this.pair, this.auth) });
      if (answer === "no answer") throw new TypeError("fetch failed");
      if (answer !== 201) return new Response(null, { status: answer });
      this.waiting = { body, until: this.lab.now + Number(ttl) * second };
      await this.receive();
      return new Response(null, { status: 201 });
    } finally {
      this.busy--;
    }
  }
  private async receive() {
    const message = this.waiting;
    if (!this.online || !message) return;
    this.waiting = undefined;
    if (message.until < this.lab.now) return;
    const text = unseal(message.body, this.pair, this.auth);
    this.letters.push(text);
    await this.run("push", { data: { json: () => JSON.parse(text), text: () => text } });
  }
  off() {
    this.online = false;
  }
  on() {
    this.online = true;
    return this.receive();
  }
  // What came since the last look, as "rings: title / line / line".
  news() {
    return this.arrived.splice(0);
  }
  // What the lock screen shows, newest last.
  get screen() {
    return this.shown.map((n) => n.text);
  }
  // The address that a tap on the newest alert opens.
  async tap() {
    this.opened = "";
    await this.run("notificationclick", { notification: this.shown.at(-1) });
    return this.opened;
  }
  swipe() {
    this.shown = [];
  }
  call(message: object): Promise<any> {
    return call(this.keys, message);
  }
  // The page takes a new channel before the old one ends after a day.
  async renews() {
    this.keys = await enterTrial("", undefined, this.key, this.keys.kid);
  }
  lock() {
    return sleeping(this.keys, []);
  }
  // An order to the Mac. It names the page that gives it.
  async op(op: string, more: object) {
    const { client } = await this.look();
    await this.lock();
    return this.call({ op, epoch: client.epoch, ...more });
  }
  // Whether something else of Pocket lies over the session, as the page says it. Undefined: a page from
  // before this version, which does not say it.
  over?: boolean = false;
  look(since = 0, focus = "", visible = true) {
    this.lab.app.bridge.change(); // A page is answered as soon as something is new.
    const page = { marks: [], catalogId: "0".repeat(32), focus, hold: [], visible, cursor: 0 },
      { over } = this;
    return this.call({ op: "sync", since, ...page, ...(over === undefined ? {} : { over }) });
  }
  // The owner has this session in front, or with "" none that is chosen. After that the page is still
  // there and says nothing more, as when iOS stops it. Not `visible`: behind another program.
  async opens(room: string, ms: number, visible = true) {
    for (const end = this.lab.now + ms; ; await this.lab.pass(second)) {
      this.at = (await this.look(this.at, room, visible)).revision;
      if (this.lab.now >= end) return;
    }
  }
  private at = 0;
  // The owner opens Pocket, no matter which page, and locks the phone again. A page
  // that has got the news asks for the next at once, and says so when it goes away.
  async reads(ms = 4 * second) {
    const { revision } = await this.look();
    await this.look(revision);
    await this.lab.pass(ms);
    await this.lock();
  }
}

// What the phone does with an aes128gcm body (RFC 8188 and RFC 8291).
function unseal(body: Buffer, pair: ReturnType<typeof createECDH>, auth: Buffer) {
  const mac = (key: Buffer, ...parts: (string | Buffer)[]) =>
    parts.reduce((h, p) => h.update(p), createHmac("sha256", key)).digest();
  const one = Buffer.from([1]),
    from = body.subarray(21, 21 + body[20]!),
    data = body.subarray(21 + body[20]!);
  const ikm = mac(mac(auth, pair.computeSecret(from)), "WebPush: info\0", pair.getPublicKey(), from, one);
  const prk = mac(body.subarray(0, 16), ikm);
  const open = createDecipheriv(
    "aes-128-gcm",
    mac(prk, "Content-Encoding: aes128gcm\0", one).subarray(0, 16),
    mac(prk, "Content-Encoding: nonce\0", one).subarray(0, 12),
  );
  open.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([open.update(data.subarray(0, -16)), open.final()]).toString();
  return plain.slice(0, plain.lastIndexOf("\u0002"));
}

const base = () => ({ id: crypto.randomUUID(), parentId: null, timestamp: new Date().toISOString() });
const message = (message: object) => ({ t: "entry", entry: { ...base(), type: "message", message } });
const custom = (customType: string, details: object, content = "(notice)") => ({
  t: "entry",
  entry: { ...base(), type: "custom_message", customType, content, details, display: true },
});
const event = (type: string, more: object = {}) => ({ t: "event", event: { type, ...more } });
const end = (isTerminal = true) =>
  event("agent_end", { isTerminal, yielded: true, ...(isTerminal ? {} : { awaitingAsyncWork: true }) });
const state = (isStreaming: boolean, sessionName: string) => ({
  t: "state",
  state: {
    cwd: "",
    participants: [],
    queuedMessageCount: 0,
    isStreaming,
    ...(sessionName ? { sessionName } : {}),
  },
});
const welcome = (id: string, called: string, readOnly = false) => ({
  ...state(false, called),
  t: "welcome",
  proto: COLLAB_PROTO,
  header: { type: "session", id, cwd: "", timestamp: "", title: "" },
  entryCount: 0,
  agents: [],
  readOnly,
});
const text = (text: string) => [{ type: "text", text }];

// One OMP session on the Mac. It sends the frames of OMP 19.8.15 in their order,
// see omp-frames.txt and omp-19.8.15-frames.txt.
export class Omp {
  readonly key: string;
  readonly token = randomBytes(16).toString("hex");
  readonly session: Session;
  // Stands for the process of OMP where a test wants to see its window close.
  child?: Bun.Subprocess;
  // The conversation as OMP writes it down, see Lab.records(). `gone`: this window is closed.
  file = "";
  gone = false;
  // OMP's own list says that it waits for input, whatever the link knows.
  needs?: boolean;
  // Commands that OMP left alone, with their process numbers. Taken out here they are over.
  private readonly left = new Map<string, number>();
  private streaming = false;
  private calls = 0;
  // What Pocket has sent, and whether OMP takes its time over it.
  readonly got: string[] = [];
  slow = false;
  get gotten() {
    return this.got.join(" | ");
  }
  constructor(
    private readonly lab: Lab,
    name: string,
    public called: string,
    readonly id: string = crypto.randomUUID(),
    known = true,
    readonly access: "control" | "view" = "control",
  ) {
    this.key = id.slice(0, 13);
    const { bridge } = lab.app,
      own = known ? { macKey: this.key, project: "demo", windowId: this.token } : undefined;
    const drop = () => bridge.sessions.delete(this.room);
    const hears = (m: Outbound) => {
      if (m.t !== "prompt") return;
      this.got.push(m.text);
      if (!this.slow) void this.owner(m.text, true);
    };
    this.session = new Session(name, access, this.id, hears, bridge.change, drop, false, own);
    this.session.hostRuns = () => !this.child || this.open;
    this.session.watchProcesses(() => {
      const children = new Set(this.left.values());
      return { since: 1, children, commands: 0, alive: (pid) => children.has(pid) };
    });
  }
  get room() {
    return this.session.id;
  }
  withWindow() {
    this.child = Bun.spawn(["/bin/sleep", "300"], { stdio: ["ignore", "ignore", "ignore"] });
    return this;
  }
  async exits() {
    this.child?.kill();
    await this.child?.exited;
  }
  get open() {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }
  get host() {
    const asks = this.session.needsInput;
    return {
      pid: this.child?.pid,
      instanceId: this.id,
      sessionId: this.id,
      generation: 1,
      access: this.access,
      relayConnected: true,
      busy: this.streaming,
      inputRequired: asks,
      inputKind: asks ? "select" : null,
      participants: 2,
    } as Host;
  }
  // As MacCatalog.shared() has it.
  get listed(): OmpWindow {
    const { id, file, called: title, access, needs: asks = this.session.needsInput } = this;
    return { id, file, title, folder: "demo", access, asks };
  }
  get window(): WindowEntry {
    const { session: room, key, token, host } = this,
      leftover = room.leftover || undefined,
      activity = "1.%1.1." + room.activityMark;
    return { key, host, room, token, activity, fileStamp: 1, attached: false, leftover };
  }
  // Every frame arrives on its own.
  async send(...frames: object[]) {
    for (const frame of frames) {
      const { t, entry } = frame as { t?: string; entry?: object };
      if (this.file && t === "entry") appendFileSync(this.file, JSON.stringify(entry) + "\n");
      this.session.receive(JSON.parse(JSON.stringify(frame)) as HostFrame);
      await this.lab.settle();
    }
  }
  private async begins(...first: object[]) {
    this.streaming = true;
    await this.send(event("agent_start"), ...first, state(true, this.called));
  }
  private async rests(...last: object[]) {
    await this.send(...last);
    this.streaming = false;
    await this.send(state(false, this.called));
  }
  private async stops(...last: object[]) {
    await this.rests(...last);
    await this.lab.pass(soon);
  }
  // The owner writes, on the Mac or in Pocket. OMP begins a moment before it passes the words on.
  owner(words = "请接着做", inPocket = false) {
    return this.begins(
      inPocket
        ? custom("collab-prompt", { from: "Pocket" }, words)
        : message({ role: "user", content: text(words) }),
    );
  }
  // OMP takes messages from now on, and begins with none of them by itself.
  stalls() {
    this.slow = true;
  }
  // OMP has taken the last message. It has not begun with it.
  repeats() {
    return this.send(custom("collab-prompt", { from: "Pocket" }, this.got.at(-1)!));
  }
  // The same while OMP is at work. A picture needs no words.
  steers(words = "") {
    return this.send(message({ role: "user", content: words ? text(words) : [{ type: "image" }] }));
  }
  // Another agent writes to this one. For OMP that is a message like any other.
  hears(words: string) {
    return this.send(message({ role: "user", content: text(words), attribution: "agent" }));
  }
  // OMP goes on by itself, because a command has ended.
  reports(jobId: string, status = "completed") {
    const job = { jobId, type: "bash", status, ...(this.left.delete(jobId) ? { holdsRun: false } : {}) };
    return this.begins(custom("async-result", { jobs: [job] }));
  }
  private call(toolName: string, intent: string, args: object, says = "") {
    const toolCallId = "call-" + ++this.calls,
      call = { type: "toolCall", id: toolCallId, name: toolName, arguments: { i: intent, ...args }, intent },
      content = [...(says ? text(says) : []), call];
    const said = message({ role: "assistant", stopReason: "toolUse", content });
    return { said, start: event("tool_execution_start", { toolCallId, toolName, args, intent }), toolCallId };
  }
  // A sentence, then a tool with the purpose OMP gives for it.
  async works(says = "", intent = "核对文件", details: object = {}, toolName = "bash") {
    const { said, start, toolCallId } = this.call(toolName, intent, { command: "true" }, says),
      result = { content: [], details },
      tool = { toolName, toolCallId, isError: false };
    await this.send(said, start, event("tool_execution_end", { ...tool, result }));
    await this.send(message({ role: "toolResult", ...tool, ...result }));
  }
  // The part of its answer that is there so far.
  writes(words: string) {
    return this.send(event("message_update", { message: { role: "assistant", content: text(words) } }));
  }
  // The to-do list, with OMP at item number `at`.
  lists(items: string[], at: number) {
    const status = (n: number) => (n < at ? "completed" : n === at ? "in_progress" : "pending");
    const tasks = items.map((content, i) => ({ content, status: status(i + 1) }));
    return this.works("", "更新清单", { op: "init", phases: [{ name: "核对", tasks }] }, "todo");
  }
  // A command that OMP will wait for.
  starts(jobId: string) {
    return this.works("", "跑检查", {
      async: { state: "running", type: "bash", jobId },
      timeoutSeconds: 300,
    });
  }
  // A command that OMP leaves alone, started with `&`.
  leaves(jobId: string, intent = "启动服务") {
    const pid = 4000 + this.left.size;
    this.left.set(jobId, pid);
    const backgroundJobs = [{ id: jobId, observeOnly: true, pid }];
    return this.works("", intent, { backgroundJobs, timeoutSeconds: 300 });
  }
  // That command ends, and OMP does not hear of it.
  over() {
    this.left.clear();
    this.lab.app.bridge.change();
  }
  // The last word. OMP may still wait for a command, or run its own hooks before the end.
  ends(words: string, then: "done" | "waits" | "hook" = "done") {
    const said = message({ role: "assistant", stopReason: "stop", content: text(words) });
    return this.stops(said, ...(then === "hook" ? [] : [end(then === "done")]));
  }
  // The same, and not a moment later.
  says(words: string) {
    return this.rests(message({ role: "assistant", stopReason: "stop", content: text(words) }), end());
  }
  hookDone() {
    return this.send(end());
  }
  // OMP shortens the conversation. That takes a while and is no task.
  async compacts(ms = 8 * second) {
    const { state: now, ...frame } = state(false, this.called);
    await this.send({ ...frame, state: { ...now, isCompacting: true } });
    await this.lab.pass(ms);
    await this.send(state(false, this.called));
    await this.lab.pass(soon);
  }
  fails(errorMessage: string, stopReason = "error") {
    return this.stops(message({ role: "assistant", stopReason, content: [], errorMessage }), end());
  }
  async answers(words: string, inPocket = false) {
    await this.owner(undefined, inPocket);
    await this.ends(words);
  }
  // A command that was left alone has ended. OMP says something about it without being asked.
  async adds(words: string, status?: string) {
    await this.reports("job-1", status);
    await this.ends(words);
  }
  // The model did not answer. OMP waits a while and tries again.
  async retries(errorMessage: string, delayMs = 20 * second) {
    await this.send(
      message({ role: "assistant", stopReason: "error", content: [], errorMessage }),
      event("auto_retry_start", { attempt: 1, maxAttempts: 2, delayMs, errorMessage }),
    );
    await this.lab.pass(delayMs);
    await this.send(event("agent_end", { isTerminal: false, yielded: false }), event("agent_start"));
  }
  // The question tool, with the option that OMP suggests.
  async asks(title: string, options: string[], pick = -1) {
    const radio = (label: string, i: number) =>
      `<label><input type="radio" name="f" value="${i}"${i === pick ? " checked" : ""}>${label}</label>`;
    const html = `<form><fieldset><legend>${title}</legend>${options.map(radio).join("\n")}</fieldset></form>`;
    const { said, start } = this.call("ask", "问一下", { html }),
      all = [...options, "Other (type your own)"];
    const form = { title, options: all, initialIndex: Math.max(0, pick), selectionMarker: "radio" };
    await this.waits(form, [said], [start]);
  }
  // A command that OMP may only run with the owner's consent. Several can stand in one message.
  // OMP starts them all before it asks for the first one.
  async approval(toolName: string, intent: string, command: string, ...more: [string, string][]) {
    const all = [[intent, command], ...more].map(([i, command]) => this.call(toolName, i, { command })),
      content = all.flatMap(({ said }) => (said.entry as any).message.content),
      title = `Allow tool: ${toolName}\nCommand: ${command}`;
    await this.send(message({ role: "assistant", stopReason: "toolUse", content }));
    if (more.length) await this.send(...all.map(({ start }) => start));
    await this.waits({ approval: true, title, options: ["Approve", "Deny"] });
  }
  async waits(form: object, before: object[] = [], after: object[] = []) {
    const request = { kind: "select", ...form, reqId: ++this.calls };
    await this.send(...before, { t: "ui-request", request }, ...after);
    await this.lab.pass(soon);
  }
}
