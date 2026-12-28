import { resolve } from "node:path";

// Keep the same cascade and the same single request for the live terminal,
// offline demo and simulator. CSS never depends on a remote import.
const layers = [
  "app",
  "terminal-glass",
  "session-tools",
  "inbox-review",
  "reading",
  "artifacts",
  "immersive",
  "diagram-export",
  "diagram-markup",
  "long-replies",
  "usage",
  "voice",
  "collections",
  "station",
  "hub",
  "work-path",
  "reliability",
];
export async function clientStyles() {
  const all = await Promise.all(
    layers.map((name) => Bun.file(resolve(import.meta.dir, "../web", name + ".css")).text()),
  );
  return all.join("\n");
}

// The live host, simulator and offline demo use the exact same isolated renderer.
export async function mermaidWorker() {
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../web/mermaid-worker.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!bundle.success || bundle.outputs.length !== 1) throw Error("Mermaid worker build");
  const notices = await Promise.all(
    ["LICENSE", "THIRD_PARTY_NOTICES"].map((file) =>
      Bun.file(resolve(import.meta.dir, "../node_modules/mermaid", file)).text(),
    ),
  );
  return (
    "/*! Mermaid\n" + notices.join("\n").replaceAll("*/", "* /") + "*/\n" + (await bundle.outputs[0].text())
  );
}

// Only static, build-time resources are eligible. No compression of signed
// responses, the host-injected peer list, downloads, or any session data.
export function precompress(files: Map<string, [string | Uint8Array<ArrayBuffer>, string]>) {
  const packed = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const path of ["/", "/app.js", "/app.css", "/mermaid.js", "/pdf.min.mjs", "/pdf.worker.min.mjs"]) {
    const body = files.get(path)?.[0];
    if (typeof body !== "string") continue;
    const input = new TextEncoder().encode(body);
    const bytes = Bun.gzipSync(input, { level: 5 });
    if (bytes.length < input.length) packed.set(path, new Uint8Array(bytes));
  }
  return packed;
}
export function acceptsGzip(header: string | null) {
  if (!header) return false;
  const encodings = header
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^gzip(?:\s*;|$)/i.test(x));
  return (
    encodings.length === 1 &&
    /^gzip(?:\s*;\s*q\s*=\s*(?:1(?:\.0{0,3})?|0\.(?=\d{0,2}[1-9])\d{1,3}))?$/i.test(encodings[0])
  );
}
