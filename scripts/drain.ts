// Temporary bridge for the first live pilot, not a public proxy. Paths are fixed; the original
// server revalidates both Access and the original encrypted envelope. No key extraction or migration.
import { lstatSync, existsSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:http";
import { HOST } from "../src/access.ts";

export function previousTrial(root: string, host = HOST) {
  let retired = false;
  function ask(isOwner: boolean, path: "/v1" | "/revoke", data: Buffer, assertion?: string) {
    const socketPath = join(root, isOwner ? "owner.sock" : "live.sock");
    const st = lstatSync(socketPath);
    if (!st.isSocket() || st.uid !== process.getuid?.() || st.mode & 0o077) throw Error("socket");
    const headers: Record<string, string> = { host: isOwner ? "pocket.local" : host };
    if (!isOwner) {
      if (!assertion) throw Error("identity");
      Object.assign(headers, {
        "cf-access-jwt-assertion": assertion,
        "content-type": "application/jose",
        origin: "https://" + host,
      });
    }
    return new Promise<{ code: number; body: Buffer }>((ok, fail) => {
      const req = request({ socketPath, path, method: "POST", headers, agent: false }, (response) => {
        let n = 0;
        const parts: Buffer[] = [];
        response.on("data", (b) => {
          n += b.length;
          if (n > 3 * 1024 * 1024) response.destroy();
          else parts.push(b);
        });
        response.on("end", () => ok({ code: response.statusCode || 500, body: Buffer.concat(parts) }));
        response.on("error", () => fail(Error("legacy response")));
        response.on("aborted", () => fail(Error("legacy aborted")));
      });
      req.on("error", () => fail(Error("legacy endpoint")));
      req.setTimeout(12500, () => req.destroy());
      req.end(data);
    });
  }
  return {
    async forward(req: Request) {
      const reject = () => new Response(null, { status: 401, headers: { "cache-control": "no-store" } });
      if (
        retired ||
        !existsSync(join(root, "live.sock")) ||
        req.method !== "POST" ||
        new URL(req.url).pathname !== "/v1"
      )
        return reject();
      try {
        const r = await ask(
          false,
          "/v1",
          Buffer.from(await req.arrayBuffer()),
          req.headers.get("cf-access-jwt-assertion") || "",
        );
        if (retired || r.code !== 200 || !r.body.length) return reject();
        return new Response(new Uint8Array(r.body), {
          headers: {
            "content-type": "application/jose",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        });
      } catch {
        return new Response(null, { status: 503 });
      }
    },
    async retire() {
      if (retired) return;
      if (existsSync(join(root, "owner.sock"))) {
        const r = await ask(true, "/revoke", Buffer.alloc(0));
        if (r.code !== 200) throw Error("could not retire previous device");
      } else if (existsSync(join(root, "live.sock"))) throw Error("old owner unavailable");
      retired = true;
    },
  };
}
