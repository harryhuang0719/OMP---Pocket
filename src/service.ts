import { createHash } from "node:crypto";
import { validMinutes, type Scan } from "./resources.ts";
import { clientStyles, precompress, acceptsGzip, mermaidWorker } from "./web-assets.ts";
import { version as hostVersion } from "../package.json";
import { lifecycleVersion } from "./lifecycle.ts";
import { FinishClose } from "./finish-close.ts";
import type { UsageProvider } from "./usage-provider.ts";
import type { SpeechEngine } from "./speech-engine.ts";
import { validVoiceRequest, VoiceInput } from "./voice.ts";
import { validLocation } from "./reading.ts";
import { validReplyRequest } from "./reply-parts.ts";
import { validQueueEdit } from "./turns.ts";
import { browserLicense } from "./browser-license.ts";
import { decodeProtectedHeader } from "jose";
import { board, hosts, peerHeaders } from "./hosts.ts";
import { validOrigin } from "./work-items.ts";
import { Exchange } from "./exchange.ts";
import { dispatchTeam, teamView } from "./team.ts";
import { Tasks } from "./tasks.ts";
import { ActivityLog } from "./activity.ts";
import { PushRegistry, type Tie } from "./push.ts";
import type { Desk } from "./desk.ts";
import type { Devices } from "./devices.ts";
import { portion, updates, validMarks, validCatalogId, catalogPatch } from "./sync.ts";
import { HOST } from "./access.ts";
import { hostLabel } from "./platform.ts";
import { issueChallenge } from "./enroll.ts";
import { chmodSync, readdirSync } from "node:fs";
import { makeBridge, type Bridge } from "./collab.ts";
import type { Say } from "./brief.ts";
import { Fault, requireThat, thisHost, type Session } from "./session.ts";
import { isWaitingKey, sessionCode } from "./waiting-types.ts";
import { WindowEnds, type Guest, type Run } from "./window-end.ts";
import { box, unbox, importKey, secret } from "./channel.ts";
import { resolve } from "node:path";

// A page sends these only when somebody has written, chosen or pressed something.
const byHand = ["send", "command", "answer", "queueChange", "dispatchTeam", "project", "projectCreate"];
const web = resolve(import.meta.dir, "../web");
const ttl = 60 * 60_000;
type Device = {
  peer?: string;
  id?: string;
  kid?: string;
  focus?: string;
  held?: string[];
  last?: number;
  visible?: boolean;
  presenceStamp?: number;
  // The last revision this page was sent, and the last one it confirmed.
  given?: number;
  known?: number;
  // Since when it has been in front, and since when with this session.
  front?: number;
  shows?: { room: string; at: number };
  // Whether something else of Pocket lies over that session. Undefined: nobody knows.
  over?: boolean;
  awayAt?: number;
  resourcePlan?: { epoch: number; expires: number; scan: Scan };
  resourceReads?: number[];
  preview?: { key: string; id: string; token: string; expires: number };
  fromPhone: CryptoKey;
  fromMac: CryptoKey;
  expires: number;
  seen: Map<string, number>;
};
const headers: Record<string, string> = {
  "cache-control": "no-store, private",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' blob: data:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  "permissions-policy": "camera=(), geolocation=(), microphone=()",
};
const response = (body: string | Uint8Array<ArrayBuffer>, status = 200, mime = "application/jose") =>
  new Response(body, { status, headers: { ...headers, "content-type": mime } });
const blank = (status: number) => response("", status, "text/plain");
function allowLocalRecording(res: Response) {
  res.headers.set("permissions-policy", "camera=(), geolocation=(), microphone=(self)");
  res.headers.set(
    "content-security-policy",
    res.headers.get("content-security-policy") + "; media-src blob:",
  );
  return res;
}
const exact = (obj: any, keys: string[]) =>
  obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).sort().join(",") === keys.slice().sort().join(",");
// Asked for only when something needs them.
const lazy = ["/mermaid.js", "/pdf.min.mjs", "/pdf.worker.min.mjs"];
async function assets(trial: boolean, terminal = false) {
  const build = await Bun.build({ entrypoints: [resolve(web, "app.ts")], target: "browser", minify: true });
  if (!build.success) throw new Error("浏览器端构建失败");
  let html = await Bun.file(resolve(web, "index.html")).text();
  if (terminal)
    html = html.replace(
      "<head>",
      '<head><meta name="omp-terminal" content="live"><meta name="pocket-platform" content="' +
        hostLabel() +
        '">',
    );
  else if (trial) html = html.replace("<head>", '<head><meta name="omp-trial" content="isolated">');
  const css = await clientStyles();
  const license = await browserLicense();
  const mapped = new Map<string, [string | Uint8Array<ArrayBuffer>, string]>([
    ["/", [html, "text/html"]],
    ["/app.css", [css, "text/css"]],
    ["/app.js", [license + (await build.outputs[0].text()), "text/javascript"]],
    ["/mermaid.js", [await mermaidWorker(), "text/javascript"]],
    [
      "/manifest.webmanifest",
      [
        JSON.stringify({
          name: "OMP Pocket",
          short_name: "OMP Pocket",
          id: "/",
          start_url: "/",
          display: "standalone",
          // Let the matching document theme-color take over in either appearance.
          orientation: "any",
          icons: [192, 512].map((n) => ({
            src: "/omp/favicon-" + n + "x" + n + ".png",
            sizes: n + "x" + n,
            type: "image/png",
          })),
        }),
        "application/manifest+json",
      ],
    ],
  ]);
  for (const file of [
    "favicon.svg",
    "favicon-180x180.png",
    "favicon-192x192.png",
    "favicon-512x512.png",
    "LICENSE",
  ]) {
    const type = file.endsWith("svg") ? "image/svg+xml" : file.endsWith("png") ? "image/png" : "text/plain";
    mapped.set("/omp/" + file, [
      new Uint8Array(await Bun.file(resolve(web, "omp", file)).arrayBuffer()),
      type,
    ]);
  }
  if (terminal) {
    // Static PDF resources are served behind the same verified origin. No
    // remote font, code, document viewer or arbitrary disk route is needed.
    mapped.set("/pdf/LICENSE", [
      await Bun.file(resolve(import.meta.dir, "../node_modules/pdfjs-dist/LICENSE")).text(),
      "text/plain",
    ]);
    for (const group of ["cmaps", "standard_fonts"]) {
      const base = resolve(import.meta.dir, "../node_modules/pdfjs-dist", group);
      const names = readdirSync(base).filter(
        (n) => /^[a-z0-9_-]+\.(bcmap|ttf|pfb)$/i.test(n) || n.startsWith("LICENSE"),
      );
      for (const n of names)
        mapped.set("/pdf/" + group + "/" + n, [
          new Uint8Array(await Bun.file(resolve(base, n)).arrayBuffer()),
          "application/octet-stream",
        ]);
    }
    for (const name of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
      const file = resolve(import.meta.dir, "../node_modules/pdfjs-dist/legacy/build", name);
      mapped.set("/" + name, [await Bun.file(file).text(), "text/javascript"]);
    }
  }
  if (terminal)
    mapped.set("/notify.js", [await Bun.file(resolve(web, "notify.js")).text(), "text/javascript"]);
  // The program is the same until the next update, so a phone may keep it. Its path carries what is in
  // it, as the page itself is always asked for. Sessions are never kept this way.
  const stamps = new Map<string, string>();
  for (const path of ["/app.css", "/app.js", ...lazy]) {
    const file = mapped.get(path);
    if (file) stamps.set(path, createHash("sha256").update(file[0]).digest("hex").slice(0, 16));
  }
  const stamped = (path: string) => "/v/" + stamps.get(path) + path;
  mapped.set("/", [
    html
      .replace('href="/app.css"', `href="${stamped("/app.css")}"`)
      .replace('src="/app.js"', `src="${stamped("/app.js")}"`)
      .replace(
        "<head>",
        `<head><meta name="pocket-files" content="${lazy
          .filter((path) => stamps.has(path))
          .map(stamped)
          .join(" ")}">`,
      ),
    "text/html",
  ]);
  mapped.set("/apple-touch-icon.png", mapped.get("/omp/favicon-180x180.png")!);
  mapped.set("/favicon.ico", mapped.get("/omp/favicon.svg")!);
  return { mapped, stamps, packed: precompress(mapped) };
}
export interface Trial {
  socket: string;
  host?: string;
  terminal?: {
    devices: Devices;
    port: number;
    open: (b: Bridge) => Desk;
    accounts?: Pick<UsageProvider, "read" | "clear">;
    speech?: SpeechEngine;
  };
  previous?: { forward: (req: Request) => Promise<Response>; retire: () => Promise<void> };
  allow: (headers: Headers) => Promise<boolean>;
  ensureRoom: (b: Bridge) => Promise<void>;
  proof?: () => string | null;
  audit?: (kind: "authorized" | "challenge" | "paired" | "left" | "command" | "denied") => void;
}
export async function createService(options: { lab?: boolean; now?: () => number; trial?: Trial } = {}) {
  const trial = options.trial;
  const accessHost = trial?.host ?? HOST;
  if (trial && !options.lab && !trial.terminal) throw new Error("isolated test only");
  const terminal = trial?.terminal;
  if (terminal && (trial.previous || !terminal.devices)) throw Error("invalid endpoint");
  let files = await assets(!!trial, !!terminal);
  const now = options.now ?? Date.now;
  let revision = 1;
  const watchers = new Set<() => void>();
  function foreground(id: string) {
    const t = phones.get(id);
    return !!t?.visible && (t.last ?? 0) > now() - 16500;
  }
  // iOS can suspend a page without a word, so an open page proves nothing by
  // itself. What it confirmed has been on the screen, up to the moment it leaves.
  function look(d: Device, visible: boolean, since = 0) {
    const open = !!d.id && foreground(d.id);
    if (visible) {
      if (!open) d.front = now();
      d.known = since <= (d.given ?? 0) ? since : 0;
    }
    if (d.id && (visible || open)) push?.seen(d.id, d.known ?? 0, d.front);
    d.visible = visible;
  }
  // When a session last moved on, by the number that a page confirms.
  const moved = new WeakMap<Session, { mark: string; revision: number }>();
  // A session that was open in front of the owner for a moment has been seen, up to what the page has
  // confirmed. The page also names the one that was chosen last while something else lies over it: that
  // keeps its window open, and shows nothing of it. A page of another computer does not count.
  function watched(d: Device) {
    const front = d.id && !d.peer && d.over === false && foreground(d.id),
      s = front ? bridge.sessions.get(d.focus ?? "") : undefined;
    if (!s?.live) return;
    if (d.shows?.room !== s.id) d.shows = { room: s.id, at: now() };
    if (now() - Math.max(d.shows.at, d.front ?? 0) < 3000) return;
    if ((d.known ?? 0) >= (moved.get(s)?.revision ?? Infinity)) desk?.shown(s);
  }
  // Bound to the current enrollment, not just the short device identifier.
  const stamp = (id: string) => {
    const device = terminal?.devices.list().find((d) => d.id === id);
    return device ? id + "." + device.expires : "";
  };
  const trusted = (x: string) => !!x && stamp(x.split(".")[0]) === x;
  const exchange = terminal
    ? new Exchange(terminal.devices.folder, () => terminal.devices.list(), stamp, now)
    : undefined;
  const tasks = terminal ? new Tasks(terminal.devices.folder, trusted, now) : undefined;
  const activity = new ActivityLog((event) => {
    notifyChange();
    const s = bridge.sessions.get(event.room);
    let items: ReturnType<Desk["deliveries"]["observe"]> | undefined;
    if (desk && s && event.kind === "finished" && desk.reviews.watching(s)) {
      try {
        items = desk.deliveries.observe(s);
      } catch {
        /* no output claim without access */
      }
    }
    const review = s ? desk?.reviews.observe(s, event, items) : undefined;
    const taskId = desk?.organizer.observe(event);
    tasks?.event(event, taskId, s);
    push?.notify(
      taskId ? { ...event, target: taskId } : event,
      foreground,
      review,
      () =>
        s && desk ? { ...s.say(event.kind, event.start, event), name: desk.organizer.spokenName(s) } : {},
      revision,
      // A new link cannot tell who began its first run. Until a person writes here, that says nothing of
      // what rests: OMP may have gone on by itself.
      event.kind === "started" && !event.own && s && !s.wrote && event.start >= s.started
        ? undefined
        : tie(code(s)),
    );
    finish?.observe(event, taskId);
  }, now);
  // What stands for this session in an alert, when it can have a row in the menu of this computer.
  function code(s?: Session) {
    const id = s && desk?.guest(s)?.id;
    return id ? sessionCode("omp", id) : undefined;
  }
  // Its result may wait as long as the list can tell whether the owner has seen it.
  const tie = (who?: string): Tie | undefined => (who ? { who, rest: !!desk?.waits.watches() } : undefined);
  const here = () => desk?.waits.owner === "here";
  // Windows that let Pocket go while the owner was here.
  const closing = new WeakSet<Guest>();
  const ends = new WindowEnds(({ at, run, guest, say }, gone) => {
    if (!gone) return;
    desk?.relist();
    if (run) interrupted(run, at, guest, say);
    // He has closed it himself, so he needs nobody to tell him of its result. One that Pocket closes is not
    // among these.
    if (guest && (closing.has(guest) || here())) push?.forget(sessionCode("omp", guest.id));
    if (guest) desk?.onGone?.(guest, at);
  }, now);
  // For the page of this device, which remembers its last session by such an id.
  const awaited = (device: string) =>
    desk!
      .awaited()
      .map(({ ref, at, session }) => ({ ref, at, id: desk!.organizer.savedScope(session, device) }));
  function interrupted(run: Run, at: number, guest?: Guest, say: Say = {}) {
    // Pocket may have ended before it had written down that this turn was over, or that it was told.
    if (desk?.organizer.ended({ room: run.room, start: run.start || at })) return;
    const event = activity.interrupted(run, at),
      taskId = guest && desk?.organizer.interrupted(event, guest.key, guest.id);
    tasks?.event(event, taskId);
    notifyChange();
    const who = guest && sessionCode("omp", guest.id);
    push?.notify({ ...event, target: taskId }, foreground, undefined, () => say, revision, tie(who));
  }
  // What a session was at is known only until it closes.
  function leaving(s: Session) {
    const state = s.taskState;
    activity.flush(state);
    if (!s.cut || !s.live || s.lab) return;
    desk?.relist();
    const { id: room, start, steps } = state,
      busy = s.access === "control" && (state.working || state.waiting),
      run = busy ? { room, start, steps } : undefined,
      name = desk?.organizer.spokenName(s) ?? "",
      guest = desk?.guest(s);
    // He may have locked the screen by the time its process has ended.
    if (guest && here()) closing.add(guest);
    ends.add(s, { at: now(), run, guest, say: { ...s.say("stopped", start), name } });
  }
  // When a person last wrote in a session, as far as the registry was told.
  const written = new WeakMap<Session, number>();
  let scheduled = false;
  function sample() {
    if (!terminal) return;
    const sessions = [...bridge.sessions.values()];
    for (const s of sessions) {
      if (!s.beforeClose) s.beforeClose = () => leaving(s);
      const mark = s.activityMark;
      if (moved.get(s)?.mark !== mark) moved.set(s, { mark, revision });
      // Whoever writes has read what was there, also under the number of an earlier link.
      if (s.wrote === (written.get(s) ?? 0)) continue;
      written.set(s, s.wrote);
      const who = code(s);
      if (who) push?.forget(who);
    }
    activity.sample(sessions.map((s) => s.taskState));
    desk?.organizer.sample(now());
    desk?.onChange?.();
  }
  function changed() {
    if (terminal && !scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        sample();
      });
    }
    notifyChange();
  }
  function notifyChange() {
    revision++;
    for (const wake of [...watchers]) wake();
  }
  const bridge = makeBridge(changed, terminal?.port ?? 0);
  const desk = terminal?.open(bridge);
  if (desk) desk.settling = () => ends.guests();
  const voice = terminal?.speech && new VoiceInput(terminal.speech, now);
  if (desk) desk.transferActive = (id) => voice?.room === id || exchange?.uploadingRoom === id;
  const finish =
    desk &&
    new FinishClose({
      now,
      changed: notifyChange,
      authorized: trusted,
      current: (room) => bridge.sessions.get(room.id) === room,
      protected: (room) => stopping || desk.protectedRoom(room.id),
      retained: (room, ticket, start) => !tasks?.unavailable && desk.organizer.retained(room, ticket, start),
      release: (room, token, valid) => desk.park(room.info!.macKey!, token, valid, true),
    });
  function releasePrivate() {
    voice?.forget();
    terminal?.accounts?.clear();
  }
  let invite: { key: CryptoKey; expires: number } | null = null;
  let device: Device | null = null;
  const phones = new Map<string, Device>();
  const claims = new Map<
    string,
    { key: Awaited<ReturnType<typeof issueChallenge>>; resume?: string; peer?: string }
  >();
  const push = terminal
    ? new PushRegistry(
        terminal.devices,
        accessHost,
        options.lab ? async () => new Response(null, { status: 503 }) : undefined,
        now,
      )
    : undefined;
  if (push && desk) push.asks = () => desk.asking;
  if (push) {
    push.missed = (room, at) => activity.missed(room, at);
    push.stands = (room) => bridge.sessions.get(room)?.asks;
  }
  if (push && desk) {
    const { waits } = desk,
      // The registry has the clock of this service, and the list that of the computer. They are one unless a
      // test says otherwise.
      ahead = () => now() - Date.now();
    push.mac = waits.mac;
    push.rests = (who, at, target) => waits.fate(who, at - ahead(), target);
    push.here = here;
    push.lastHere = () => {
      const at = waits.lastHere();
      return at && at + ahead();
    };
    // Called once the reply is in the list, so this revision has it. Trouble with it is no trouble of the list,
    // which goes on without a word. So the log gets one, and nothing of the reply or of the error.
    desk.onFresh = ({ code: who, key, state, at, name, line, ask }) => {
      try {
        push.about({ who, key, state, at: at + ahead() }, foreground, () => ({ name, line, ask }), revision);
      } catch {
        console.warn("Pocket: the phones could not be told of a reply of Codex");
      }
    };
  }
  if (desk)
    desk.organizer.onScan = (s, items) => {
      const review = desk.reviews.scan(s, items);
      if (!review) return;
      notifyChange();
      push?.ready(
        s.id,
        review,
        foreground,
        () => ({
          name: desk.organizer.spokenName(s),
          line: s.outcome?.line,
        }),
        revision,
        code(s),
      );
    };
  // Every paired device may act. This number changes when all of them have lost their access.
  let controlVersion = 0,
    acting = "",
    writes = 0;
  let lastClaim = "";
  let entering = false;
  let stopping = false;
  const canStop = () =>
    !!desk &&
    !!terminal &&
    !stopping &&
    !entering &&
    !writes &&
    !finish?.busy &&
    !voice?.busy &&
    !exchange?.uploadingRoom &&
    !terminal.devices.state().pending &&
    ![...phones.values()].some((phone) => phone.held?.some((id) => bridge.sessions.get(id)?.live)) &&
    desk.canStop;
  let epoch = 0;
  let attempts = 0,
    window = now(),
    lastSweep = 0;
  const revoke = () => {
    releasePrivate();
    finish?.clear();
    tasks?.prune(true);
    exchange?.interrupt();
    exchange?.sweep();
    withdraw(true);
    desk?.clearDevice();
    epoch++;
    claims.clear();
    phones.clear();
    push?.prune();
    controlVersion++;
    invite = null;
    device = null;
    changed();
  };
  const current = (d: Device) => (d.id ? phones.get(d.id) === d : device === d) && now() < d.expires;
  function presence() {
    const held = new Set<string>(),
      watching = new Set<string>();
    for (const t of phones.values()) {
      for (const id of t.held ?? []) held.add(id);
      if (t.focus && now() - (t.last ?? 0) < 90000) watching.add(t.focus);
    }
    // A visible window prevents automatic parking. Only actual work, drafts and transfers veto an explicit close.
    desk?.presence([...watching], [...held]);
  }
  // What another device has not sent yet would be lost with the session.
  function unheld(room: string, self?: unknown) {
    const kept = [...phones.values()].some((t) => t !== self && t.held?.includes(room));
    requireThat(!kept, 409, "keptThere");
  }
  // What a device had in a queue goes with it when it is no longer paired. The exercise has no records.
  function withdraw(all = false) {
    for (const s of bridge.sessions.values()) s.withdraw((id) => !!s.journal && !tasks?.sender(id), all);
  }
  function drop(id: string) {
    const kid = phones.get(id)?.kid;
    if (!phones.delete(id)) return;
    if (kid) voice?.away(kid, Infinity);
    if (!phones.size) {
      releasePrivate();
      exchange?.interrupt();
      controlVersion++;
      withdraw(true);
      desk?.clearDevice();
    } else if (!terminal?.devices.trusted(id)) withdraw();
    presence();
    changed();
  }
  const sweep = () => {
    if (invite && invite.expires <= now()) invite = null;
    if (device && device.expires <= now()) revoke();
    for (const [id, c] of claims) if (c.key.expires <= now()) claims.delete(id);
    for (const [id, t] of phones)
      if (
        t.expires <= now() ||
        !terminal?.devices.trusted(id) ||
        (t.peer && !hosts(terminal.devices.folder).allowed.includes(t.peer))
      )
        drop(id);
    if (now() - lastSweep > 10000) {
      for (const t of [device, ...phones.values()])
        if (t) for (const [id, at] of t.seen) if (at < now() - 65000) t.seen.delete(id);
      lastSweep = now();
      push?.prune();
      withdraw(); // A device can lose its access while it is not connected.
      if (phones.size) presence();
    }
  };
  // The paired devices show at once who asks to join, and stop when nobody answered for ten minutes.
  let question: string | null = null;
  const announce = () => {
    const open = terminal?.devices.state().pending ?? null;
    if (open !== question) changed();
    question = open;
  };
  const timer = setInterval(() => {
    // First of all: what follows asks where the owner is, a stop that is on its way or not.
    desk?.waits.beat();
    sweep();
    announce();
    voice?.sweep((id, kid) => {
      const room = bridge.sessions.get(id);
      return (
        [...phones.values()].some((phone) => phone.kid === kid) &&
        !!room?.live &&
        room.access === "control" &&
        !room.lab
      );
    });
    sample();
    ends.tick((id) => !!desk?.links(id));
    push?.tick(foreground);
    tasks?.prune();
    exchange?.sweep();
    if (!stopping) {
      finish?.tick();
      desk?.background();
      for (const phone of phones.values()) watched(phone);
      desk?.waits.tick([...phones.values()].some((t) => now() - (t.last ?? 0) < 90000));
    }
  }, 1000);
  timer.unref();
  const wait = (sig: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = () => {
        watchers.delete(done);
        clearTimeout(handle);
        sig.removeEventListener("abort", done);
        resolve();
      };
      const handle = setTimeout(done, 8500);
      watchers.add(done);
      sig.addEventListener("abort", done, { once: true });
      if (sig.aborted) done();
    });
  async function read(req: Request, key: CryptoKey, body?: string) {
    const encoded = body ?? (await req.text());
    const data = await unbox(key, encoded);
    if (
      encoded.length > 24000 &&
      (!terminal ||
        (data?.message?.op !== "upload" &&
          !(
            data?.message?.op === "voice" &&
            data.message.kind === "part" &&
            data.message.data instanceof Uint8Array
          ) &&
          !(data?.message?.op === "materials" && data.message.kind === "piece") &&
          !(data?.message?.op === "exchange" && data.message.kind === "piece")))
    )
      throw Error("too large");
    if (
      !exact(data, ["id", "at", "message"]) ||
      !Number.isSafeInteger(data.at) ||
      Math.abs(now() - data.at) > 60000 ||
      !/^[0-9a-f-]{36}$/.test(data.id) ||
      typeof data.id !== "string"
    )
      throw new Error("packet");
    return data;
  }
  async function pairDevice(req: Request) {
    const grant = invite;
    if (!grant) return blank(401);
    const { id, message: m } = await read(req, grant.key);
    if (!exact(m, ["op", "fromPhone", "fromMac"]) || m.op !== "pair" || m.fromPhone === m.fromMac)
      return blank(401);
    const fromPhone = await importKey(m.fromPhone, ["decrypt"]),
      fromMac = await importKey(m.fromMac, ["encrypt"]);
    if (grant !== invite || grant.expires <= now()) return blank(401);
    invite = null;
    const d = { fromPhone, fromMac, expires: now() + ttl, seen: new Map<string, number>() };
    device = d;
    const reply = await box(grant.key, { reply: id, value: { expires: d.expires } });
    return current(d) ? response(reply) : blank(401);
  }
  async function startTrial(req: Request, peer?: string) {
    if (!trial || (!terminal && entering)) return blank(409);
    const body = await req.text();
    const resume = terminal && /^resume:[0-9a-f-]{36}$/.test(body) ? body.slice(7) : undefined;
    if (!resume && body !== "begin") return blank(409);
    const generation = epoch;
    const claim = await issueChallenge(now() + 90000, !!terminal, accessHost);
    if (stopping) return blank(503);
    if (epoch !== generation) return blank(401);
    if (claims.size >= 12) claims.delete(claims.keys().next().value!);
    lastClaim = claim.nonce;
    claims.set(lastClaim, { key: claim, resume, peer });
    trial.audit?.("challenge");
    return response(
      JSON.stringify({
        nonce: claim.nonce,
        jwk: claim.jwk,
        host: accessHost,
        mux: !!terminal,
        names: !!terminal,
      }),
      200,
      "application/json",
    );
  }
  async function joinTrial(req: Request, peer?: string) {
    if (!trial || (!terminal && entering)) return blank(401);
    const payload = await req.text();
    const cid = decodeProtectedHeader(payload).kid ?? lastClaim;
    const grant = claims.get(cid);
    if (!grant || grant.peer !== peer || grant.key.expires < now()) return blank(401);
    const { id, fromPhone, fromMac, point, kind, by } = await grant.key.consume(payload);
    if (stopping) return blank(503);
    if (grant !== claims.get(cid) || grant.key.expires < now() || (!terminal && entering)) return blank(401);
    claims.delete(cid);
    if (!terminal) entering = true;
    try {
      if (terminal && desk) {
        const auth = terminal.devices.admission(point, !!grant.resume, kind, by);
        if (!auth.trusted) {
          const { expires } = auth,
            value = auth.refused
              ? { refused: true, expires }
              : auth.wait
                ? { wait: true, expires, paused: auth.paused }
                : { pending: auth.code, expires, others: auth.others };
          announce();
          return response(await box(fromMac, { reply: id, value }));
        }
        const prior = phones.get(auth.id);
        // A sleeping, superseded tab cannot steal a newer signed channel.
        if (grant.resume && prior && prior.kid !== grant.resume) return blank(401);
        // Neither can one that looks by itself. What the owner has not sent yet would be lost.
        if (prior && (by === "page" || by === "ask"))
          return response(
            await box(fromMac, { reply: id, value: { elsewhere: true, expires: auth.expires } }),
          );
        const ticket: Device = {
          peer,
          id: auth.id,
          kid: id,
          fromPhone,
          fromMac,
          seen: new Map<string, number>(),
          expires: Math.min(auth.expires, now() + 24 * ttl),
          last: now(),
          visible: true,
          front: foreground(auth.id) ? prior?.front : now(),
          held: prior?.held,
          focus: prior?.focus,
          awayAt: prior?.awayAt,
        };
        if (!phones.size) controlVersion++;
        if (prior?.kid) voice?.away(prior.kid, Infinity);
        phones.set(auth.id, ticket);
        changed();
        const reply = await box(fromMac, {
          reply: id,
          value: { terminal: true, expires: ticket.expires, kid: id, device: auth.id },
        });
        if (!current(ticket)) return blank(401);
        trial.audit?.("paired");
        return response(reply);
      }
      revoke();
      const version = epoch;
      await trial.ensureRoom(bridge);
      const rooms = bridge.snapshot();
      if (version !== epoch || rooms.length !== 1 || !rooms[0].lab) return blank(503);
      await trial.previous?.retire();
      if (version !== epoch) return blank(401);
      const d = {
        fromPhone,
        fromMac,
        seen: new Map<string, number>(),
        expires: Math.min(rooms[0].expires, now() + ttl),
      };
      device = d;
      const reply = await box(fromMac, { reply: id, value: { expires: d.expires } });
      if (!current(d)) return blank(401);
      trial.audit?.("paired");
      return response(reply);
    } finally {
      entering = false;
    }
  }
  async function api(req: Request, peer?: string) {
    const encoded = terminal ? await req.text() : undefined;
    const key = encoded ? decodeProtectedHeader(encoded).kid : undefined;
    const d = terminal ? (key ? [...phones.values()].find((t) => t.kid === key) : undefined) : device;
    if (d && d.peer !== peer) return blank(401);
    if (!d) return trial?.previous ? await trial.previous.forward(req) : blank(401);
    const { id, message: m, at } = await read(req, d.fromPhone, encoded);
    if (stopping) return blank(503);
    if (!current(d) || d.seen.has(id) || d.seen.size >= 5500) return blank(401);
    d.seen.set(id, at);
    let value: unknown,
      error: string | undefined,
      bye = false;
    let endSubmission: (() => void) | undefined;
    const mutates =
      !!d.id &&
      [
        "send",
        "command",
        "park",
        "finishClose",
        "upload",
        "discard",
        "resumeUpload",
        "files",
        "named",
        "download",
        "preview",
        "windows",
        "resources",
        "releaseIdle",
        "idlePolicy",
        "inbox",
        "earlier",
        "locate",
        "runLog",
        "queueChange",
        "recover",
        "exchange",
        "work",
        "team",
        "dispatchTeam",
        "projects",
        "projectHub",
        "projectHeadings",
        "projectCreate",
        "materials",
        "intakeCount",
        "shareCheck",
        "project",
        "organize",
        "question",
        "answer",
        "search",
        "result",
        "health",
        "waitingSeen",
      ].includes(m?.op);
    if (mutates) {
      writes++;
      acting = stamp(d.id!);
    }
    try {
      const controllerRead = m?.op === "replyPart" || m?.op === "usage" || m?.op === "voice";
      if (mutates || controllerRead) requireThat(d.id, 409, "observer");
      if (peer && ["push", "pushTest", "pushDetail", "admit", "waitingSeen"].includes(m?.op))
        throw new Fault(403, "view");
      // Before the order is carried out: that can take a while. The page of another computer does not say
      // where its owner sits.
      if (d.id && !peer && byHand.includes(m?.op)) desk?.waits.acted();
      if (desk && (m?.op === "send" || m?.op === "queueChange" || m?.op === "command")) {
        await desk.verifyText(m.op === "command" ? m.line : m.op === "queueChange" ? m.edit?.text : m.text);
        if (!current(d) || req.signal.aborted) return blank(401);
      }
      const room = typeof m?.room === "string" ? bridge.sessions.get(m.room) : undefined;
      if (m?.op === "finishClose" && desk && finish && d.id && terminal) {
        requireThat(
          exact(m, ["op", "epoch", "room", "token", "start", "enabled"]) &&
            typeof m.room === "string" &&
            m.room.length === 36 &&
            typeof m.token === "string" &&
            /^[0-9a-f]{32}$/.test(m.token) &&
            Number.isSafeInteger(m.start) &&
            m.start > 0 &&
            typeof m.enabled === "boolean" &&
            Number.isSafeInteger(m.epoch),
          400,
          "format",
        );
        requireThat(
          m.epoch === controlVersion && current(d) && !req.signal.aborted && terminal.devices.trusted(d.id),
          409,
          "stale",
        );
        requireThat(room?.live && !room.ended && desk.discoveryAllowed, 409, "notManaged");
        requireThat(
          !m.enabled || (!desk.uploading() && !tasks?.unavailable && !desk.transferActive?.(room.id)),
          409,
          "busy",
        );
        finish.request(m, room, stamp(d.id));
        const payload = await box(d.fromMac, { reply: id, value: { enabled: m.enabled } });
        return current(d) && m.epoch === controlVersion ? response(payload) : blank(401);
      }
      // A read opens no task journal. Revalidate after asynchronous sealing
      // before releasing bytes.
      if (controllerRead && desk && terminal && d.id) {
        if (m.op === "replyPart") requireThat(validReplyRequest(m), 400, "format");
        else if (m.op === "voice") requireThat(validVoiceRequest(m), 400, "format");
        else
          requireThat(
            exact(m, ["op", "kind", "room", "scope", "epoch", "refresh"]) &&
              (m.kind === "accounts" || m.kind === "session") &&
              typeof m.refresh === "boolean" &&
              typeof m.room === "string" &&
              m.room.length === 36 &&
              typeof m.scope === "string" &&
              /^[0-9a-f]{64}$/.test(m.scope) &&
              Number.isSafeInteger(m.epoch),
            400,
            "format",
          );
        const device = d.id;
        const authorized = () => {
          requireThat(
            current(d) &&
              terminal.devices.trusted(device) &&
              m.epoch === controlVersion &&
              !req.signal.aborted,
            409,
            "stale",
          );
          requireThat(room && room.id === m.room && bridge.sessions.get(m.room) === room, 410, "closed");
          room.expire();
          requireThat(room.live && !room.ended && room.access === "control" && !room.lab, 410, "closed");
          requireThat(desk.organizer.reviewScope(room, device) === m.scope, 409, "stale");
          return room;
        };
        const target = authorized();
        if (m.op === "voice") {
          requireThat(voice && d.kid, 503, "voiceUnavailable");
          try {
            requireThat(m.kind === "cancel" || d.awayAt === undefined || at > d.awayAt, 409, "voiceChanged");
            value = await voice.accept(m, d.kid, req.signal, at);
          } finally {
            if (m.kind === "part") m.data.fill(0);
          }
        } else if (m.op === "usage") {
          if (m.kind === "accounts")
            value = (await terminal.accounts?.read(m.refresh)) ?? {
              state: "unavailable",
              checkedAt: now(),
              accounts: [],
            };
          else value = await desk.sessionUsage(target);
        } else value = target.replyPart(m.row, m.offset, m.revision);
        // Neither account reports nor transcripts belong in sync or command
        // history, including when this device is removed mid-request.
        const payload = await box(d.fromMac, { reply: id, value });
        const valid = authorized();
        if (m.op === "replyPart") valid.checkReply(m.row, m.revision);
        return response(payload);
      }
      if (tasks && d.id && room?.live && !room.lab && room.access === "control" && !room.journal)
        room.journal = tasks.bind(room, () => acting);
      if (
        tasks &&
        d.id &&
        room?.journal &&
        (m?.op === "send" || m?.op === "command") &&
        typeof m.tx === "string" &&
        m.tx.length === 36
      )
        endSubmission = tasks.submission(stamp(d.id), room.id, m.tx, at);
      if (m?.op === "board" && tasks && desk && d.id && terminal && exact(m, ["op"])) {
        const config = hosts(terminal.devices.folder),
          pickupRooms = exchange?.destinations(stamp(d.id), bridge.sessions.values()) ?? [];
        value = {
          ...board(
            desk,
            accessHost,
            config,
            true,
            tasks.recoverable(stamp(d.id), bridge.sessions.values()),
            pickupRooms.length,
            tasks.unavailable,
          ),
          pickupRooms,
        };
      } else if (m?.op === "exchange" && exchange && desk && d.id) {
        requireThat(room?.live && m.epoch === controlVersion && current(d), 409, "stale");
        value = exchange.request(m, stamp(d.id), room);
        if (m.kind === "remove" || (m.kind === "piece" && (value as { complete: boolean }).complete))
          notifyChange();
      } else if (m?.op === "team" && tasks && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch"]) && m.epoch === controlVersion && current(d) && !req.signal.aborted,
          409,
          "stale",
        );
        value = teamView(desk, tasks, stamp(d.id));
      } else if (m?.op === "dispatchTeam" && tasks && desk && d.id) {
        requireThat(exact(m, ["op", "epoch", "plan"]), 400, "format");
        value = dispatchTeam(
          desk,
          tasks,
          stamp(d.id),
          m.plan,
          () => current(d) && m.epoch === controlVersion && !req.signal.aborted,
          () => acting,
        );
        trial?.audit?.("command");
        notifyChange();
      } else if (m?.op === "work" && tasks && desk && d.id) {
        requireThat(exact(m, ["op", "epoch"]) && m.epoch === controlVersion, 409, "stale");
        value = tasks.list(stamp(d.id), bridge.sessions.values());
      } else if (m?.op === "recover" && tasks && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch", "kind", "revision", "id", "room"]) &&
            m.epoch === controlVersion &&
            (m.kind === "discard" || m.kind === "restore") &&
            typeof m.id === "string" &&
            typeof m.revision === "string" &&
            typeof m.room === "string",
          409,
          "stale",
        );
        if (m.kind === "discard") tasks.discard(stamp(d.id), m.revision, m.id, bridge.sessions.values());
        else {
          requireThat(room?.live && !room.ended && room.access === "control", 410, "closed");
          tasks.restore(stamp(d.id), m.revision, m.id, room);
        }
        value = { ok: true };
        changed();
      } else if (m?.op === "sync") {
        const light = m.light;
        if (light !== undefined) {
          requireThat(typeof light === "string" && light.length <= 64 && m.marks, 400, "format");
          delete m.light;
        }
        const { over } = m;
        requireThat(over === undefined || typeof over === "boolean", 400, "format");
        delete m.over;
        const presenceKeys = ["op", "since", "marks", "catalogId", "focus", "hold"];
        const life =
          exact(m, [...presenceKeys, "visible", "cursor"]) &&
          typeof m.visible === "boolean" &&
          Number.isSafeInteger(m.cursor);
        const keep =
          desk &&
          (exact(m, presenceKeys) || life) &&
          typeof m.focus === "string" &&
          m.focus.length <= 48 &&
          Array.isArray(m.hold) &&
          m.hold.length <= 12 &&
          m.hold.every((v: unknown) => typeof v === "string" && v.length <= 48);
        const matched =
          desk && (keep || exact(m, ["op", "since", "marks", "catalogId"])) && validCatalogId(m.catalogId);
        const delta = (matched || exact(m, ["op", "since", "marks"])) && validMarks(m.marks);
        requireThat((delta || exact(m, ["op", "since"])) && Number.isSafeInteger(m.since), 400, "format");
        if (at >= (d.presenceStamp ?? 0)) {
          // Without the chosen session it says nothing. After anything else in front the look at a
          // session begins anew.
          d.over = keep ? over : undefined;
          if (d.over !== false || m.focus !== d.focus) d.shows = undefined;
        }
        if (keep && at >= (d.presenceStamp ?? 0)) {
          d.presenceStamp = at;
          d.focus = m.focus;
          d.held = m.hold;
          look(d, life ? m.visible : !!m.focus, life ? m.since : 0);
          if (life && !m.visible && d.kid) {
            d.awayAt = at;
            voice?.away(d.kid, at);
          }
          d.last = now();
          presence();
        }
        if (m.since === revision && light === undefined) {
          requireThat(watchers.size < 4 + 2 * phones.size, 429, "budget");
          await wait(req.signal);
          // Combine token bursts. Never resubmit commands on a poll.
          await Bun.sleep(65);
        }
        if (!current(d)) return blank(401);
        if (desk && d.id) desk.renewLibrary();
        const desktop = desk ? await desk.macList() : undefined;
        if (!current(d)) return blank(401);
        const rooms = bridge.snapshot(d.id ? stamp(d.id) : undefined);
        if (d.id) d.last = now();
        if (trial && !desk && (rooms.length !== 1 || !rooms[0].lab)) {
          revoke();
          return blank(401);
        }
        d.given = revision;
        value = {
          revision,
          rooms: !delta
            ? rooms
            : light === undefined
              ? updates(rooms, m.marks)
              : portion(
                  updates(rooms, m.marks),
                  (light && d.id && desk?.organizer.roomOf(light, d.id)) || desk?.selected || "",
                ),
          lab: !!options.lab,
          proof: desk ? desk.proof : (trial?.proof?.() ?? null),
          ...(desk
            ? {
                ...catalogPatch(
                  {
                    archive: desk.archive(),
                    desktop,
                    ...(d.id ? { library: desk.library(true, d.id) } : {}),
                  },
                  matched ? m.catalogId : undefined,
                ),
                relay: desk.relay,
                selected: desk.selected,
                version: lifecycleVersion,
                named: true,
                ...(d.id ? { finishClose: finish?.view() } : {}),
                ...(voice && d.id ? { voice: true } : {}),
                hostVersion,
                platform: hostLabel(),
                ...(d.id ? { sharing: desk.sharing(), awaited: awaited(d.id) } : {}),
                serverTime: now(),
                nativeNew: desk.nativeNew,
                ...(d.id && terminal
                  ? {
                      client: {
                        id: d.id,
                        control: true,
                        epoch: controlVersion,
                        connected: phones.size,
                        push: push?.config(d.id),
                        // The page of another computer does not let anyone in here.
                        ...(d.peer ? {} : { asking: terminal.devices.asking() }),
                      },
                      activityCursor: activity.latest,
                      ...(!life || m.cursor !== activity.latest ? { activity: activity.list() } : {}),
                    }
                  : {}),
              }
            : {}),
        };
      } else if (m?.op === "away" && desk && d.id) {
        const held =
          exact(m, ["op", "hold"]) &&
          Array.isArray(m.hold) &&
          m.hold.length <= 12 &&
          m.hold.every((v: unknown) => typeof v === "string" && v.length <= 48);
        requireThat(held || exact(m, ["op"]), 400, "format");
        if (at >= (d.presenceStamp ?? 0)) {
          look(d, false);
          d.focus = "";
          if (held) d.held = m.hold;
          d.awayAt = d.presenceStamp = at;
          if (d.kid) voice?.away(d.kid, at);
          presence();
        }
        value = { ok: true };
      } else if (m?.op === "take" && desk && d.id) {
        // A page from before asked for control with this. Every device has it now.
        requireThat(exact(m, ["op", "epoch"]) && m.epoch === controlVersion, 409, "stale");
        value = { status: "control" };
      } else if (m?.op === "admit" && d.id && terminal) {
        requireThat(
          exact(m, ["op", "code", "allow"]) && typeof m.code === "string" && typeof m.allow === "boolean",
          400,
          "format",
        );
        terminal.devices.admit(m.code, m.allow);
        changed();
        value = { ok: true };
      } else if (m?.op === "push" && d.id && push) {
        requireThat(exact(m, ["op", "mode", "subscription"]), 400, "format");
        value = push.configure(d.id, m.mode, m.subscription);
        changed();
      } else if (m?.op === "pushDetail" && d.id && push && exact(m, ["op", "detail"])) {
        value = push.reveal(d.id, m.detail);
        changed();
      } else if (m?.op === "pushTest" && d.id && push && exact(m, ["op"])) {
        value = await push.test(d.id);
      } else if (m?.op === "receipt" && desk && exact(m, ["op", "room", "tx"])) {
        requireThat(
          typeof m.tx === "string" && /^[0-9a-f-]{36}$/.test(m.tx) && typeof m.room === "string",
          400,
          "format",
        );
        const receipt = bridge.sessions.get(m.room)?.receiptFor(m.tx) ?? "unknown";
        value = {
          status: receipt === "unknown" && tasks && d.id ? tasks.receipt(stamp(d.id), m.room, m.tx) : receipt,
        };
      } else if (m?.op === "resumeUpload" && desk && exact(m, ["op", "room", "ids"])) {
        value = desk.resumeUpload(m.room, m.ids);
      } else if (m?.op === "inbox" && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch"]) && current(d) && m.epoch === controlVersion && !req.signal.aborted,
          409,
          "stale",
        );
        const hints = desk.organizer.inbox();
        try {
          hints.projects = desk
            .projectCards()
            .filter((p) => p.available)
            .map(({ id, name, keys }) => ({ id, name, keys }));
        } catch {
          /* Other tasks remain available with a damaged registry. */
        }
        value = hints;
      } else if (m?.op === "runLog" && desk && d.id) {
        requireThat(exact(m, ["op", "room", "epoch"]) && typeof m.room === "string", 400, "format");
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        const session = bridge.sessions.get(m.room);
        requireThat(session?.live, 410, "closed");
        const log = desk.organizer.runView(session);
        value = { ...log, history: tasks?.history(stamp(d.id), session, log.start) };
      } else if (m?.op === "locate" && desk && d.id) {
        requireThat(validLocation(m), 400, "format");
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        const session = bridge.sessions.get(m.room);
        requireThat(
          session?.live && !session.ended && !session.lab && session.access === "control",
          410,
          "closed",
        );
        requireThat(desk.organizer.reviewScope(session, d.id) === m.scope, 409, "stale");
        value = session.locate(m.point, m.seen, m.mode);
      } else if (m?.op === "earlier" && desk && d.id) {
        requireThat(
          exact(m, ["op", "room", "before", "epoch"]) &&
            typeof m.room === "string" &&
            typeof m.before === "string",
          400,
          "format",
        );
        requireThat(current(d) && m.epoch === controlVersion, 409, "stale");
        const room = bridge.sessions.get(m.room);
        requireThat(room?.live, 410, "closed");
        value = room.earlier(m.before);
      } else if (m?.op === "queueChange" && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch", "room", "revision", "edit"]) &&
            typeof m.room === "string" &&
            Number.isSafeInteger(m.revision) &&
            validQueueEdit(m.edit),
          400,
          "format",
        );
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        acting = stamp(d.id);
        value = desk.editQueue(m.room, m.revision, m.edit);
      } else if (
        (m?.op === "resources" || m?.op === "releaseIdle" || m?.op === "idlePolicy") &&
        desk &&
        d.id &&
        terminal
      ) {
        const allowed = () => current(d) && m.epoch === controlVersion && !req.signal.aborted;
        requireThat(allowed(), 409, "stale");
        const setting = m.op === "idlePolicy",
          read = m.op === "resources";
        const keys = setting
          ? ["op", "epoch", "minutes", "check"]
          : read
            ? ["op", "epoch", "keep"]
            : ["op", "epoch", "keep", "check"];
        requireThat(
          exact(m, keys) &&
            (setting
              ? validMinutes(m.minutes)
              : Array.isArray(m.keep) &&
                m.keep.length <= 128 &&
                m.keep.every((v: unknown) => typeof v === "string" && v.length <= 48)),
          400,
          "format",
        );
        if (read) {
          const accessed = (d.resourceReads ?? []).filter((t) => t > now() - 3000);
          requireThat(accessed.length < 4, 429, "rate");
          d.resourceReads = [...accessed, now()];
          d.resourcePlan = undefined;
          const scan = desk.resources(
            new Set<string>(m.keep),
            voice?.resources() ?? { state: "unavailable" },
          );
          for (const r of scan.page.rows) if (r.room) r.finishClose = finish?.state(r.room);
          d.resourcePlan = { epoch: controlVersion, expires: now() + 60000, scan };
          value = scan.page;
        } else {
          const plan = d.resourcePlan;
          requireThat(
            plan &&
              plan.epoch === controlVersion &&
              plan.expires > now() &&
              plan.scan.page.check === m.check &&
              plan.scan.page.minutes,
            409,
            "stale",
          );
          // Consume before the first asynchronous close. A lost response or
          // double tap cannot re-run a batch, even on the same channel.
          d.resourcePlan = undefined;
          if (setting) value = desk.setIdleMinutes(m.minutes);
          else {
            requireThat(plan.scan.targets.length > 0, 409, "stale");
            value = await desk.releaseIdle(
              plan.scan.targets,
              new Set<string>(m.keep),
              () => allowed() && plan.expires > now(),
            );
          }
        }
        requireThat(allowed(), 409, "stale");
      } else if (m?.op === "windows" && desk && d.id) {
        requireThat(exact(m, ["op", "epoch"]) && m.epoch === controlVersion, 409, "stale");
        value = { windows: desk.usage() };
      } else if (m?.op === "intakeCount" && desk && d.id && terminal) {
        requireThat(
          exact(m, ["op", "epoch"]) && current(d) && m.epoch === controlVersion && !req.signal.aborted,
          409,
          "stale",
        );
        value = desk.intakeSummary();
      } else if (m?.op === "shareCheck" && desk && d.id && terminal) {
        requireThat(
          exact(m, ["op", "epoch"]) && m.epoch === controlVersion && !req.signal.aborted,
          409,
          "stale",
        );
        value = desk.retryShare();
      } else if (m?.op === "materials" && desk && d.id && terminal) {
        const active = () => current(d) && m.epoch === controlVersion && !req.signal.aborted;
        requireThat(active(), 409, "stale");
        value = await desk.materialsRequest(m, stamp(d.id), active);
        requireThat(active(), 409, "stale");
      } else if (m?.op === "projectHeadings" && desk && d.id && terminal) {
        requireThat(exact(m, ["op", "epoch", "project"]) && typeof m.project === "string", 400, "format");
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        value = desk.projectHeadings(m.project);
      } else if (m?.op === "projectHub" && desk && d.id && terminal) {
        requireThat(exact(m, ["op", "epoch"]), 400, "format");
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        value = await desk.projectHub();
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
      } else if (m?.op === "projects" && desk && d.id) {
        requireThat(exact(m, ["op", "epoch"]) && m.epoch === controlVersion, 409, "stale");
        requireThat(desk.nativeNew, 409, "newMode");
        value = { projects: desk.projectCards() };
      } else if (m?.op === "projectCreate" && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch", "tx", "name"]) && typeof m.name === "string" && typeof m.tx === "string",
          400,
          "format",
        );
        value = desk.createProject(
          m.name,
          m.tx,
          () => current(d) && m.epoch === controlVersion && !req.signal.aborted,
        );
      } else if (m?.op === "project" && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch", "tx", "id", "title"]) &&
            typeof m.title === "string" &&
            m.title.length <= 34 &&
            typeof m.id === "string",
          400,
          "format",
        );
        const active = () => current(d) && m.epoch === controlVersion && !req.signal.aborted;
        requireThat(active(), 409, "stale");
        value = await desk.command("", m.tx, "/new " + m.title, active, false, true, m.id);
        trial?.audit?.("command");
      } else if ((m?.op === "question" || m?.op === "answer") && desk && d.id) {
        requireThat(
          exact(m, ["op", "epoch", "room", "key", ...(m.op === "answer" ? ["choice"] : [])]) &&
            typeof m.room === "string" &&
            typeof m.key === "string",
          400,
          "format",
        );
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        const s = bridge.sessions.get(m.room);
        requireThat(s?.live && s.access === "control" && s.info?.kind === "share" && !s.lab, 403, "view");
        value = m.op === "question" ? s.readQuestion(m.key) : s.reply(m.key, m.choice);
      } else if (m?.op === "organize" && desk && d.id && exact(m, ["op", "change", "epoch"])) {
        requireThat(m.epoch === controlVersion, 409, "stale");
        await desk.organizer.edit(
          m.change,
          () => current(d) && m.epoch === controlVersion && !req.signal.aborted,
        );
        if (!peer) desk.reviewed(m.change);
        value = { status: "ok", library: desk.library(true, d.id) };
      } else if (m?.op === "search" && desk && d.id && exact(m, ["op", "query", "cursor"])) {
        value = await desk.organizer.find(m.query, m.cursor, () => current(d) && !req.signal.aborted, d.id);
      } else if (m?.op === "result" && desk && d.id && exact(m, ["op", "id"])) {
        value = await desk.organizer.result(m.id, () => current(d) && !req.signal.aborted);
        if (!peer) desk.opened(m.id);
      } else if (m?.op === "waitingSeen" && desk && d.id) {
        const { seen = true, ...rest } = m;
        requireThat(
          exact(rest, ["op", "epoch", "keys"]) &&
            Array.isArray(m.keys) &&
            m.keys.length > 0 &&
            m.keys.length <= 32 &&
            m.keys.every(isWaitingKey) &&
            typeof seen === "boolean",
          400,
          "format",
        );
        requireThat(current(d) && m.epoch === controlVersion && !req.signal.aborted, 409, "stale");
        value = { waiting: desk.waits.seenRows(m.keys, seen) };
      } else if (m?.op === "ping" && desk && d.id && exact(m, ["op"])) {
        value = { status: "ok" };
      } else if (
        m?.op === "health" &&
        desk &&
        d.id &&
        exact(m, ["op", "probe"]) &&
        typeof m.probe === "boolean"
      ) {
        const expected = controlVersion;
        value = await desk.diagnostics(m.probe);
        requireThat(current(d) && controlVersion === expected && !req.signal.aborted, 409, "stale");
      } else if (m?.op === "files" && desk && exact(m, ["op", "room"])) {
        const r = bridge.sessions.get(m.room);
        requireThat(r, 410, "closed");
        value = desk.organizer.outputFiles(r);
      } else if (m?.op === "named" && desk && exact(m, ["op", "room", "row", "path"])) {
        // A file named in a reply: `row` in an open session, "" for the saved reply of a task.
        requireThat(
          !!d.id && [m.room, m.row, m.path].every((v) => typeof v === "string" && v.length <= 1200),
          400,
          "format",
        );
        const r = bridge.sessions.get(m.room);
        const valid = () => current(d) && !req.signal.aborted;
        value = r
          ? desk.deliveries.named(r, m.row, m.path)
          : await desk.organizer.named(m.room, m.path, valid);
        requireThat(valid(), 409, "observer");
      } else if (m?.op === "download" && desk && exact(m, ["op", "room", "key", "offset"])) {
        const r = bridge.sessions.get(m.room);
        const valid = () => current(d) && !req.signal.aborted;
        requireThat(!!d.id && typeof m.room === "string" && typeof m.key === "string", 400, "format");
        value = r
          ? await desk.deliveries.read(r, m.key, m.offset, valid)
          : await desk.organizer.read(m.room, m.key, m.offset, valid);
      } else if (m?.op === "preview" && desk) {
        requireThat(exact(m, ["op", "key"]) && typeof m.key === "string", 400, "format");
        const valid = () => !!d.id && current(d) && !req.signal.aborted;
        requireThat(valid(), 403, "observer");
        const view = await desk.preview(m.key, valid);
        requireThat(valid(), 403, "observer");
        const token = crypto.randomUUID();
        d.preview = { id: view.sessionId, token, key: view.entry.key, expires: now() + 5 * 60_000 };
        value = { entry: view.entry, preview: view.preview, token };
      } else if (m?.op === "park" && desk) {
        // Set only after the owner was told that background work will end.
        const { endWork, ...close } = m;
        requireThat(endWork === undefined || endWork === true, 400, "format");
        const scoped = exact(close, ["op", "key", "token", "room"]);
        requireThat(
          (scoped || exact(close, ["op", "key", "token"])) &&
            typeof m.key === "string" &&
            typeof m.token === "string",
          400,
          "format",
        );
        if (scoped) {
          // Confirming a close also releases this device's previous preview /
          // draft hold. Leave every other device and any newer sync untouched.
          const guest = bridge.sessions.get(m.room);
          requireThat(
            guest?.live && guest.info?.macKey === m.key && guest.info?.windowId === m.token,
            409,
            "stale",
          );
          unheld(m.room, d);
          if (at >= (d.presenceStamp ?? 0)) {
            d.presenceStamp = at;
            d.held = d.held?.filter((id) => id !== m.room);
            presence();
          }
        }
        const valid = () => current(d) && !req.signal.aborted;
        value = await desk.park(m.key, m.token, valid, false, endWork === true);
      } else if (m?.op === "upload" && desk) {
        requireThat(exact(m, ["op", "room", "id", "name", "size", "hash", "offset", "data"]), 400, "format");
        value = desk.piece(m, d.id);
      } else if (m?.op === "discard" && desk) {
        requireThat(exact(m, ["op", "room", "ids"]), 400, "format");
        value = desk.discard(m.room, m.ids);
      } else if (
        m?.op === "send" &&
        desk &&
        d.id &&
        (exact(m, ["op", "room", "tx", "action", "text", "review", "epoch"]) ||
          (exact(m, ["op", "room", "tx", "action", "text", "review", "epoch", "reviewLink"]) &&
            typeof m.reviewLink === "string"))
      ) {
        // No queue or implicit handoff. Resolve only server-issued file keys
        // and revalidate the controller immediately before dispatch.
        requireThat(m.epoch === controlVersion && current(d) && !req.signal.aborted, 409, "stale");
        requireThat(
          m.action === "followUp" &&
            typeof m.room === "string" &&
            typeof m.text === "string" &&
            typeof m.tx === "string",
          400,
          "format",
        );
        value = desk.review(
          m.room,
          m.tx,
          m.text,
          m.review,
          m.reviewLink === undefined ? undefined : { device: d.id, link: m.reviewLink },
        );
        trial?.audit?.("command");
      } else if (
        m?.op === "send" &&
        desk &&
        d.id &&
        terminal &&
        exact(m, ["op", "room", "tx", "action", "text", "materials", "epoch"])
      ) {
        requireThat(
          m.action === "followUp" &&
            typeof m.room === "string" &&
            typeof m.text === "string" &&
            typeof m.tx === "string",
          400,
          "format",
        );
        value = await desk.attachSaved(
          m.room,
          m.tx,
          m.text,
          m.materials,
          () => current(d) && m.epoch === controlVersion && !req.signal.aborted,
        );
        trial?.audit?.("command");
      } else if (m?.op === "send" && desk && exact(m, ["op", "room", "tx", "action", "text", "files"])) {
        value = await desk.attach(
          m.room,
          m.tx,
          m.action,
          m.text,
          m.files,
          () => current(d) && !req.signal.aborted,
        );
        trial?.audit?.("command");
      } else if (m?.op === "command" && desk) {
        const confirmed = exact(m, ["op", "tx", "line", "room", "confirm"]);
        const native =
          exact(m, ["op", "tx", "line", "room", "native"]) &&
          m.native === true &&
          typeof m.line === "string" &&
          /^[/／]new(?:\s|$)/i.test(m.line.trim());
        requireThat(confirmed || native || exact(m, ["op", "tx", "line", "room"]), 400, "format");
        let permission: false | string = false;
        if (desk.ends(m.line)) unheld(m.room, d);
        if (confirmed) {
          const ticket = d.preview;
          requireThat(
            ticket && ticket.token === m.confirm && ticket.expires > now() && m.line === "/mac " + ticket.key,
            409,
            "previewRequired",
          );
          d.preview = undefined;
          permission = ticket.id;
        }
        value = await desk.command(m.room, m.tx, m.line, () => current(d), permission, native);
        trial?.audit?.("command");
      } else if (m?.op === "send") {
        requireThat(
          exact(m, ["op", "room", "tx", "action", "text"]) && typeof m.room === "string",
          400,
          "format",
        );
        const s = bridge.sessions.get(m.room);
        requireThat(s && (!trial || desk || s.lab), 410, "closed");
        value = desk ? desk.post(m.room, m.tx, m.action, m.text) : s.send(m.tx, m.action, m.text);
        trial?.audit?.("command");
      } else if (m?.op === "leave" && exact(m, ["op"])) {
        bye = true;
        value = { ok: true };
      } else throw new Fault(400, "action");
    } catch (e) {
      error = e instanceof Fault ? e.code : "rejected";
    } finally {
      endSubmission?.();
      if (mutates) writes--;
    }
    if (!current(d)) return blank(401);
    if (bye) {
      if (d.id) drop(d.id);
      else revoke();
      trial?.audit?.("left");
    }
    const payload = await box(d.fromMac, { reply: id, value, error });
    return bye || current(d) ? response(payload) : blank(401);
  }
  const server = Bun.serve({
    ...(trial ? { unix: trial.socket } : { hostname: "127.0.0.1", port: 0, idleTimeout: 35 }),
    maxRequestBodySize: terminal ? 1100 * 1024 : 24000,
    async fetch(req, srv) {
      const host = trial ? accessHost : "127.0.0.1:" + srv.port;
      const url = new URL(req.url);
      if (url.search || req.headers.get("host") !== host) return blank(403);
      if (trial) {
        if (!(await trial.allow(req.headers))) {
          trial.audit?.("denied");
          return blank(403);
        }
        if (url.pathname === "/") trial.audit?.("authorized");
      } else if (
        url.host !== host ||
        req.headers.has("forwarded") ||
        req.headers.has("x-forwarded-for") ||
        req.headers.has("cf-connecting-ip")
      )
        return blank(403);
      const [, stamp, name = ""] = url.pathname.match(/^\/v\/([0-9a-f]{16})(\/[a-z.]+)$/) ?? [],
        // A page from before an update asks by the old name. It gets what is there now.
        path = files.stamps.has(name) ? name : url.pathname;
      const f = files.mapped.get(path);
      if (req.method === "GET" && f) {
        const terminalPage = url.pathname === "/" && !!terminal;
        if (terminalPage && typeof f[0] === "string") {
          const { peers } = hosts(terminal.devices.folder);
          if (peers.length) {
            const output = response(
              f[0].replace(
                "<head>",
                '<head><meta name="pocket-sites" content="' +
                  encodeURIComponent(JSON.stringify(peers)) +
                  '">',
              ),
              200,
              "text/html; charset=utf-8",
            );
            output.headers.set(
              "content-security-policy",
              headers["content-security-policy"].replace(
                "connect-src 'self'",
                "connect-src 'self' " + peers.map((x) => x.origin).join(" "),
              ),
            );
            // A paired remote host may provide transcription even when this host does not.
            return allowLocalRecording(output);
          }
        }
        const compressed = files.packed.get(path);
        const useGzip = compressed && acceptsGzip(req.headers.get("accept-encoding"));
        const result = response(
          useGzip ? compressed : f[0],
          200,
          f[1] + (f[1].startsWith("image/") ? "" : "; charset=utf-8"),
        );
        if (stamp && stamp === files.stamps.get(path))
          result.headers.set("cache-control", "private, max-age=31536000, immutable");
        if (path === "/mermaid.js")
          result.headers.set("content-security-policy", "default-src 'none'; connect-src 'none'");
        if (compressed) result.headers.set("vary", "Accept-Encoding");
        if (useGzip) result.headers.set("content-encoding", "gzip");
        return terminalPage && voice ? allowLocalRecording(result) : result;
      }
      // A separate opt-in surface for paired consoles. The ordinary endpoints,
      // Access policy, origin checks and device signatures remain mandatory.
      const across = !!terminal && url.pathname.startsWith("/peer/");
      const route = across ? url.pathname.slice(5) : url.pathname;
      const origin = req.headers.get("origin");
      let peer: string | undefined;
      if (across) {
        if (
          !validOrigin(origin) ||
          !hosts(terminal!.devices.folder).allowed.includes(origin) ||
          req.headers.get("content-type") !== "text/plain" ||
          !["cors", null].includes(req.headers.get("sec-fetch-mode"))
        )
          return blank(403);
        peer = origin;
      }
      const answer = (result: Response) => (peer ? peerHeaders(result, peer) : result);
      if (req.method !== "POST" || !(trial ? ["/trial", "/enter", "/v1"] : ["/pair", "/v1"]).includes(route))
        return blank(404);
      if (
        !across &&
        (req.headers.get("origin") !== (trial ? "https://" : "http://") + host ||
          req.headers.get("content-type") !== "application/jose" ||
          !["same-origin", null].includes(req.headers.get("sec-fetch-site")))
      )
        return blank(403);
      if (route !== "/v1" && Number(req.headers.get("content-length")) > 24000) return blank(413);
      if (now() - window >= 1000) {
        attempts = 0;
        window = now();
      }
      if (++attempts > 48 * Math.max(1, phones.size)) return blank(429);
      if (stopping) return answer(blank(503));
      sweep();
      try {
        if (route === "/trial") return answer(await startTrial(req, peer));
        if (route === "/enter") {
          srv.timeout(req, 35);
          return answer(await joinTrial(req, peer));
        }
        if (desk && route === "/v1") srv.timeout(req, 195);
        return route === "/pair" ? await pairDevice(req) : answer(await api(req, peer));
      } catch {
        return answer(blank(401));
      }
    },
    error() {
      return blank(400);
    },
  });
  if (trial) chmodSync(trial.socket, 0o600);
  const origin = trial ? "https://" + accessHost : "http://127.0.0.1:" + server.port;
  return {
    origin,
    bridge,
    desk,
    canStop,
    stopping: () => stopping,
    prepareStop() {
      if (!canStop()) return false;
      stopping = true;
      return true;
    },
    cancelStop() {
      stopping = false;
    },
    async drain() {
      stopping = true;
      revoke();
      await voice?.drain();
    },
    async refreshUI() {
      const next = await assets(!!trial, !!terminal);
      files = next;
    },
    async issue() {
      if (trial) throw new Error("local-only");
      revoke();
      const n = epoch,
        token = secret(),
        key = await importKey(token);
      if (n !== epoch) throw new Fault(409, "revoked");
      invite = { key, expires: now() + 120000 };
      return origin + "/#" + token;
    },
    // A task that was cut short while Pocket itself was away.
    async interrupted(guest: Guest, at: number) {
      if (!guest.run || guest.access !== "control") return;
      desk?.relist();
      await desk?.macList(); // Without it no saved session has a name or a place in the results.
      interrupted(guest.run, at, guest, { name: desk?.organizer.savedName("m:" + guest.key) });
    },
    revoke,
    reconcile() {
      sweep();
      tasks?.prune(true);
      withdraw();
      exchange?.sweep();
      push?.prune();
      changed();
    },
    connected: (id: string) => phones.has(id),
    // A command from the terminal of this computer.
    async typed(room: string, line: string) {
      requireThat(desk, 409, "action");
      if (desk.ends(line)) unheld(room);
      const tx = crypto.randomUUID(),
        done = tasks?.submission(thisHost, room, tx, now());
      try {
        return await desk.command(room, tx, line);
      } finally {
        done?.();
      }
    },
    paired: () => {
      sweep();
      return device !== null || !!phones.size;
    },
    close() {
      clearInterval(timer);
      revoke();
      push?.close();
      desk?.waits.stop();
      desk?.organizer.close();
      bridge.close();
      server.stop(true);
    },
  };
}
