// The real page and service on top of alert-lab.ts, for owner-states.mjs and session-back.mjs. An order is one
// line: [number, "lab" or the name of a session, what it does, ...]. The answer has the number.
import { createInterface } from "node:readline";
import { Lab, type Omp } from "./alert-lab.ts";

const direct = fetch;
const lab = new Lab(true),
  omps = new Map<string, Omp>();
await lab.open();
const host = "desk.example.net";
const proxy = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  fetch: async (req) =>
    direct("http://localhost" + new URL(req.url).pathname, {
      unix: lab.socket,
      method: req.method,
      body: req.method === "GET" ? undefined : await req.arrayBuffer(),
      headers: { host, origin: "https://" + host, "content-type": req.headers.get("content-type") ?? "" },
      signal: req.signal,
      decompress: false,
    }).catch(() => new Response(null, { status: 502 })),
});
console.log("READY http://127.0.0.1:" + proxy.port);

async function follow([n, to, what, ...args]: [number, string, string, ...any[]]) {
  try {
    const from: any = to === "lab" ? lab : omps.get(to);
    // A project is named together with the session that works in it.
    const given =
      what === "project"
        ? [args[0], omps.get(args[1])]
        : what === "hangsUp" || what === "again" || what === "twin"
          ? [omps.get(args[0]), ...args.slice(1)]
          : args;
    const found = typeof from[what] === "function" ? await from[what](...given) : from[what];
    if (what === "omp" || what === "again" || what === "twin") omps.set(args[0], found.withWindow());
    console.log(JSON.stringify([n, typeof found === "object" ? null : (found ?? null)]));
  } catch (e) {
    console.log(JSON.stringify([n, null, String(e)]));
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  if (line === "stop") break;
  void follow(JSON.parse(line));
}
proxy.stop(true);
await lab.close();
process.exit(0);
