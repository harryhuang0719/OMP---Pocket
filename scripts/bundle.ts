import { resolve } from "node:path";
import { clientStyles, mermaidWorker } from "../src/web-assets.ts";
import { browserLicense } from "../src/browser-license.ts";
const root = resolve(import.meta.dir, "..");
const html = await Bun.file(resolve(root, "web/index.html")).text();
const css = await clientStyles();
const js = await Bun.build({
  entrypoints: [resolve(root, "web/demo.ts")],
  target: "browser",
  minify: true,
  format: "iife",
});
if (!js.success) throw new Error("demo build");
// Bun emits the literal separator in a Temml diagnostic as a multiline
// template. Escape it inline so editors can trim line ends without changing it.
const bundled = (await js.outputs[0].text()).replaceAll("\x60: \n\x60", JSON.stringify(": \n"));
const script = (await browserLicense()) + bundled;
const worker = (await mermaidWorker()).replaceAll(/<\/script/gi, "<\\/script");
let embed = html.replace('<link rel="manifest" href="/manifest.webmanifest">', "");
for (const file of ["favicon.svg", "favicon-180x180.png"]) {
  const data = Buffer.from(await Bun.file(resolve(root, "web/omp", file)).arrayBuffer()).toString("base64");
  embed = embed.replaceAll(
    "/omp/" + file,
    "data:image/" + (file.endsWith("svg") ? "svg+xml" : "png") + ";base64," + data,
  );
}
const result = embed
  .replace(
    '<link rel="stylesheet" href="/app.css">',
    () =>
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'\"><style>" +
      css +
      "</style>",
  )
  .replace(
    '<script type="module" src="/app.js"></script>',
    () =>
      '<script id="mermaidWorker" type="text/js-worker">' +
      worker +
      "</script><script>" +
      script.replaceAll("</script", "<\\/script") +
      "</script>",
  );
await Bun.write(resolve(root, "OMP-Pocket.html"), result);
