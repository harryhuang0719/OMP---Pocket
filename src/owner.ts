import type { pilotRoom } from "../scripts/pilot.ts";
import { chmodSync } from "node:fs";
type Lab = ReturnType<typeof pilotRoom>;
type State = {
  isolated: true;
  expires: number;
  paired: boolean;
  live: boolean;
  count: number;
  proof: string | null;
  lastAccess: number;
  counts: Record<string, number>;
};
export function ownerSocket(control: string, lab: Lab, status: () => State, revoke: () => void) {
  let typing = false;
  const server = Bun.serve({
    unix: control,
    maxRequestBodySize: 64,
    async fetch(req) {
      if (
        req.headers.get("host") !== "pocket.local" ||
        req.headers.has("origin") ||
        req.headers.has("cf-connecting-ip") ||
        req.headers.has("x-forwarded-for") ||
        req.headers.has("cf-access-jwt-assertion")
      )
        return new Response(null, { status: 403 });
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/state") return Response.json(status());
      if (req.method === "GET" && path === "/screen") {
        const view = lab.session?.snapshot();
        return Response.json({
          ...status(),
          rows: view?.rows.slice(-30) ?? [],
          working: view?.working ?? false,
        });
      }
      if (req.method === "POST" && path === "/revoke") {
        revoke();
        return Response.json({ ok: true });
      }
      if (req.method === "POST" && ["/mac", "/mac-code", "/mac-ask"].includes(path)) {
        const f = lab.fixture,
          r = lab.session;
        if (!f || !r?.live || typing || r.snapshot().working || r.snapshot().waiting || r.snapshot().pending)
          return Response.json({ ok: false }, { status: 409 });
        typing = true;
        try {
          // Never pass arbitrary input from the socket or mobile UI into a terminal.
          const line =
            path === "/mac-code"
              ? "记住代号 PC-" + crypto.randomUUID().slice(0, 5).toUpperCase()
              : path === "/mac-ask"
                ? "代号是什么"
                : "第二轮，继续在电脑上确认。";
          await f.type(line);
          return Response.json({ ok: true });
        } finally {
          typing = false;
        }
      }
      return new Response(null, { status: 404 });
    },
  });
  chmodSync(control, 0o600);
  return server;
}
