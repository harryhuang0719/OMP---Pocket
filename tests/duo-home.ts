// Give a simulator the Home Screen metadata stripped from the one-file demo.
// No local OMP, pairing, filesystem API, external connection, or stored telemetry.
import { resolve } from "node:path";
import { clientStyles, mermaidWorker } from "../src/web-assets.ts";
import { browserLicense } from "../src/browser-license.ts";
const web = resolve(import.meta.dir, "../web");
const code = await Bun.build({ entrypoints: [resolve(web, "demo.ts")], target: "browser", minify: true });
if (!code.success) throw new Error("无法构建演示页面");
const name = "Pocket Lab";
const index = (await Bun.file(resolve(web, "index.html")).text())
  .replace('content="OMP Pocket"', 'content="' + name + '"')
  .replace("<title>OMP Pocket</title>", "<title>" + name + "</title>");
const files = new Map<string, [string, string | Blob]>([
  ["/", ["text/html; charset=utf-8", index]],
  ["/app.js", ["text/javascript", (await browserLicense()) + (await code.outputs[0].text())]],
  ["/app.css", ["text/css", await clientStyles()]],
  ["/mermaid.js", ["text/javascript", await mermaidWorker()]],
  [
    "/manifest.webmanifest",
    [
      "application/manifest+json",
      JSON.stringify({
        name,
        short_name: name,
        id: "/",
        start_url: "/",
        display: "standalone",
        orientation: "any",
        icons: [192, 512].map((n) => ({
          src: "/omp/favicon-" + n + "x" + n + ".png",
          sizes: n + "x" + n,
          type: "image/png",
        })),
      }),
    ],
  ],
]);
for (const file of ["favicon.svg", "favicon-180x180.png", "favicon-192x192.png", "favicon-512x512.png"]) {
  files.set("/omp/" + file, [
    file.endsWith("svg") ? "image/svg+xml" : "image/png",
    Bun.file(resolve(web, "omp", file)),
  ]);
}
files.set("/apple-touch-icon.png", files.get("/omp/favicon-180x180.png")!);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, server) {
    const path = new URL(req.url).pathname;
    const file = files.get(path);
    if (
      !file ||
      req.headers.get("host") !== "127.0.0.1:" + server.port ||
      !["GET", "HEAD"].includes(req.method)
    )
      return new Response(null, { status: 404 });
    return new Response(file[1], {
      headers: {
        "content-type": file[0],
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; manifest-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      },
    });
  },
});
console.log("Pocket Lab · 仅限这台 Mac 上的模拟器 · 合成会话\n" + server.url.href);
for (const event of ["SIGINT", "SIGTERM"] as const) process.once(event, () => server.stop(true));
