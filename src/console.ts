import type { createService } from "./service.ts";
import { version } from "../package.json";
import { chmodSync } from "node:fs";
import type { Devices } from "./devices.ts";
import { Fault, requireThat } from "./session.ts";
import { randomUUID } from "node:crypto";
import { wakeState } from "./power.ts";
export function controlSocket(
  socket: string,
  app: Awaited<ReturnType<typeof createService>>,
  devices: Devices,
  getStats: () => unknown,
  manager?: { status: () => string; start: () => void; stop: () => void },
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
        if (!data || Array.isArray(data) || typeof data !== "object")
          return new Response(null, { status: 400 });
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
