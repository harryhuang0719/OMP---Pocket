import type { Desk } from "./desk.ts";
import type { createService } from "./service.ts";
import { version } from "../package.json";
import { chmodSync } from "node:fs";
import type { Devices } from "./devices.ts";
import { Fault, requireThat } from "./session.ts";
import { randomUUID } from "node:crypto";
import { wakeState } from "./power.ts";
import { isWaitingKey, type WaitingView } from "./waiting-types.ts";

// What the menu bar app may say about itself. One wrong field refuses the whole report.
const keys = (value: unknown) => Array.isArray(value) && value.length <= 32 && value.every(isWaitingKey);
const fields: Record<string, (value: unknown) => boolean> = {
  drawn: keys,
  shown: keys,
  idle: (value) => typeof value === "number" && value >= 0,
  locked: (value) => typeof value === "boolean",
  notify: (value) => value === "allowed" || value === "denied" || value === "unknown",
};
const report = (data: object) =>
  Object.entries(data).every(([name, value]) => Object.hasOwn(fields, name) && fields[name]!(value));
// The minutes of the reminders, and nothing else: a whole number from 5 to 120, or null for never.
const minutes = (data: any) =>
  Object.keys(data).join() === "minutes" &&
  (data.minutes === null || (Number.isInteger(data.minutes) && data.minutes >= 5 && data.minutes <= 120));

// How it stands with Codex, for this computer alone: the folder is a full path. The numbers are those
// of the list, which leaves out what is too old. While Codex is off, and until the first look after it
// was switched on, there are none: "nobody waits" would be a guess.
function codexState({ waits }: Desk) {
  if (!waits.codex) return {};
  const { waiting: _, ...status } = waits.codex.status();
  const numbers = waits.knowsCodex && {
    // All of them: a list has room for twelve.
    waiting: waits.size("codex"),
    unseen: waits.count("codex"),
  };
  return { codex: { ...status, ...numbers } };
}
export function controlSocket(
  socket: string,
  app: Awaited<ReturnType<typeof createService>>,
  devices: Devices,
  getStats: () => unknown,
  manager?: { status: () => string; start: () => void; stop: () => void },
  waiting?: WaitingView,
) {
  const desk = app.desk;
  if (!desk) throw Error("no desk");
  const instance = randomUUID();
  let lease: { token: string; timer: NodeJS.Timeout } | undefined;
  function cancelStop() {
    if (lease) clearTimeout(lease.timer);
    lease = undefined;
    app.cancelStop();
  }
  let active = 0;
  async function track<T>(work: Promise<T>) {
    active++;
    try {
      return await work;
    } finally {
      active--;
    }
  }
  const server = Bun.serve({
    unix: socket,
    maxRequestBodySize: 20000,
    async fetch(req, srv) {
      if (
        req.headers.get("host") !== "pocket.local" ||
        ["origin", "cf-connecting-ip", "cf-access-jwt-assertion", "x-forwarded-for", "forwarded"].some((x) =>
          req.headers.has(x),
        )
      )
        return new Response(null, { status: 403 });
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/state") {
        const remind = waiting?.remindState?.();
        return Response.json({
          paired: app.paired(),
          ...devices.state(),
          devices: devices.list().map((item) => ({ ...item, connected: app.connected(item.id) })),
          stats: getStats(),
          sharing: desk.sharing(),
          ...(manager ? { connector: manager.status() } : {}),
          version,
          bun: Bun.version,
          ...wakeState(desk.organizer.enabled, desk.organizer.power),
          nativeNew: desk.nativeNew,
          ...codexState(desk),
          ...(remind ? { remind } : {}),
          relay: desk.relay,
          selected: desk.selected,
          live: app.bridge.snapshot().map((r) => ({
            id: r.id,
            short: r.info?.short,
            kind: r.info?.kind,
            model: r.info?.model,
            alias: r.alias,
            access: r.access,
            busy: r.working,
            rows: r.rows.length,
          })),
          archive: desk.archive(),
          proof: desk.proof,
        });
      }
      if (req.method !== "POST") return new Response(null, { status: 404 });
      srv.timeout(req, 190);
      try {
        const data = (await req.json()) as any;
        // The command line and the menu say what is wrong with the minutes, so that answer has a reason.
        const reminding = path === "/remind" && !!waiting?.setMinutes;
        const unfit = () => Response.json({ error: "minutes" }, { status: 400 });
        if (!data || Array.isArray(data) || typeof data !== "object")
          return reminding ? unfit() : new Response(null, { status: 400 });
        if (!manager && path === "/shutdown/cancel") {
          requireThat(lease && data.token === lease.token, 409, "refused");
          cancelStop();
          return Response.json({ ok: true });
        }
        requireThat(!app.stopping(), 409, "busy");
        if (path === "/shutdown/check") {
          requireThat(!active && app.canStop() === true, 409, "busy");
          return Response.json({ instance, managed: !!manager });
        }
        // The checked route cannot accidentally shut down an older host. The
        // normal CLI keeps /shutdown, with the very same atomic admission gate.
        if (path === "/shutdown/checked" || (manager && path === "/shutdown")) {
          requireThat(data.confirm === true, 400, "confirmation");
          if (path === "/shutdown/checked") requireThat(data.instance === instance, 409, "refused");
          requireThat(!active && app.prepareStop() === true, 409, "busy");
          try {
            if (manager) {
              manager.stop();
              return Response.json({ ok: true });
            }
            // An external operator owns shutdown. Thaw if it fails or dies;
            // this lease outlasts its bounded stop and endpoint checks.
            const token = randomUUID();
            lease = { token, timer: setTimeout(cancelStop, 90_000).unref() };
            return Response.json({ token });
          } catch (error) {
            cancelStop();
            throw error;
          }
        }
        // Answered at once and never inside track(): the menu asks all the time, and that must
        // not hold up a stop.
        if (waiting && path === "/waiting") {
          if (!report(data)) return new Response(null, { status: 400 });
          // What is left says something about the owner, and only what was given is passed on.
          const { drawn, shown, ...said } = data;
          waiting.reported?.(said);
          // Before the answer is made, or it would ask for the very same once more.
          if (shown?.length) waiting.confirm?.(shown);
          if (drawn?.length) waiting.look(drawn);
          return Response.json({
            items: waiting.list(),
            count: waiting.count(),
            // The list ends at twelve. The menu says how many more there are.
            total: waiting.size(),
            minutes: waiting.minutes,
            remind: waiting.remind?.() ?? [],
            notes: waiting.notes(),
            // The service of 2.14 knows minutes as well. By this the menu knows one that reminds.
            ...(waiting.remind ? { reminds: true } : {}),
          });
        }
        // Not inside track() either: it is done before anything else gets a turn.
        if (reminding)
          return minutes(data) ? Response.json({ minutes: waiting.setMinutes!(data.minutes) }) : unfit();
        if (path === "/projects") {
          const projects = desk.projects.local(data);
          if (data.action !== "list") app.bridge.change();
          return Response.json({ projects, enabled: desk.nativeNew });
        }
        if (path === "/skills") {
          requireThat(typeof data.filter === "string", 400, "format");
          return Response.json({ text: await track(desk.macSkills(data.filter)) });
        }
        if (manager && path === "/connector") {
          requireThat(data.confirm === true, 400, "confirmation");
          manager.start();
          return Response.json({ ok: true });
        }
        if (path === "/approve" && typeof data.code === "string") {
          requireThat(data.add === undefined || typeof data.add === "boolean", 400, "format");
          devices.confirm(data.code, data.add === true, data.label);
          if (data.add) app.reconcile();
          else app.revoke();
          return Response.json({ ok: true });
        }
        if (path === "/deny") {
          devices.deny();
          app.reconcile();
          return Response.json({ ok: true });
        }
        if (path === "/rename") {
          requireThat(typeof data.id === "string" && typeof data.label === "string", 400, "format");
          devices.rename(data.id, data.label);
          return Response.json({ ok: true });
        }
        if (path === "/forget") {
          requireThat(data.id === undefined || typeof data.id === "string", 400, "format");
          devices.forget(data.id);
          if (data.id) app.reconcile();
          else app.revoke();
          return Response.json({ ok: true });
        }
        const id = typeof data.id === "string" ? data.id : "";
        if (path === "/command" && typeof data.line === "string")
          return Response.json(await track(app.typed(id, data.line)));
        const s = app.bridge.sessions.get(id);
        requireThat(s && s.live, 410, "closed");
        if (path === "/view") return Response.json({ ...s.snapshot(), proof: s.lab ? desk.proof : null });
        if (path === "/input" && typeof data.text === "string") {
          desk.desktopInput(id, data.text);
          return Response.json({ ok: true });
        }
        return new Response(null, { status: 404 });
      } catch (e) {
        return Response.json({ error: e instanceof Fault ? e.code : "refused" }, { status: 409 });
      }
    },
  });
  chmodSync(socket, 0o600);
  return server;
}
