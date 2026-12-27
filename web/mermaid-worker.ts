import mermaid from "mermaid";
import { diagramLimit } from "../src/diagrams.ts";

// No DOM, host access, interaction bindings or third-party rendering service.
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  theme: "auto",
  flowchart: { minNodeWidth: 48, nodeSpacing: 30, rankSpacing: 36 },
  fontFamily: 'system-ui, "PingFang SC", sans-serif',
  limits: {
    maxSourceLength: diagramLimit,
    maxNodes: 300,
    maxEdges: 500,
    maxDepth: 24,
    maxOutputLength: 800000,
    maxLayoutWork: 500000,
  },
});
self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    const { svg } = await mermaid.render("pocket", data);
    self.postMessage(svg);
  } catch {
    // The caller keeps the original source; never log a private parse error.
    self.postMessage(null);
  }
};
