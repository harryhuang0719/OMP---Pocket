import { KnowledgeAccess, knowledge, publicDirectory } from "./knowledge.ts";
import type { Client } from "./collab.ts";
import type { Diagnostics } from "./shared.ts";
import { version } from "../package.json";
// Whether Pocket looks at Codex on this computer, and whether it can. Every device gets this. Why it
// cannot is told on this computer only: by GET /state on the control socket and by the notes for the menu.
export type CodexHealth = { on: boolean; readable?: boolean };
export type Health = Diagnostics & { codex?: CodexHealth };
export async function ompVersion(c: Client) {
  try {
    const p = Bun.spawn([c.binary, "--version"], {
      cwd: c.cwd,
      env: c.env,
      stdout: "pipe",
      stdin: "ignore",
      stderr: "ignore",
      timeout: 4500,
    });
    const [rc, txt] = await Promise.all([p.exited, new Response(p.stdout).text()]);
    return rc === 0 ? (txt.match(/\b\d+\.\d+\.\d+\b/)?.[0] ?? "") : "";
  } catch {
    return "";
  }
}
export function classifyRecall(value: unknown): Pick<Diagnostics, "probe" | "reason"> {
  const x = value as { missing?: unknown; evidence?: any[] };
  if (!x || !Array.isArray(x.missing) || !Array.isArray(x.evidence)) return { probe: "unavailable" };
  const missing = x.missing.map(String).join(" ");
  if (/canary probe|probe stale/i.test(missing))
    return { probe: "keyword", reason: "没有近期有效的向量检查结果" };
  if (/embedding coverage below/i.test(missing))
    return { probe: "keyword", reason: "图谱的向量覆盖率尚未达标" };
  if (/daily text quota exhausted/i.test(missing))
    return { probe: "keyword", reason: "今日的语义查询额度已用完" };
  if (/space drift latched/i.test(missing))
    return { probe: "keyword", reason: "向量空间发生变化，需要维护方复核" };
  if (/degraded to lexical|vector .*failed|lexical_degraded/i.test(missing))
    return { probe: "keyword", reason: "向量服务暂不可用" };
  if (x.evidence.some((e) => typeof e?.score_vec === "number" && Number.isFinite(e.score_vec)))
    return { probe: "ready" };
  return { probe: "unknown", reason: "已连接，此次未验证向量命中" };
}
// An explicit, fixed read via the installed, known stdio shim only. Never
// accept executable paths, arbitrary server definitions or queries from the UI.
async function probe(
  config: NonNullable<ReturnType<KnowledgeAccess["probeClient"]>>,
): Promise<Pick<Diagnostics, "probe" | "reason">> {
  try {
    const { exe, root, home } = config;
    const req =
      [
        {
          method: "initialize",
          id: 1,
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "omp-pocket", version },
          },
        },
        { method: "notifications/initialized", params: {} },
        {
          method: "tools/call",
          id: 2,
          params: { name: "query_index", arguments: { text: "OMP Pocket connectivity check", k: 2 } },
        },
      ]
        .map((q) => JSON.stringify({ jsonrpc: "2.0", ...q }))
        .join("\n") + "\n";
    const child = Bun.spawn([exe, "serve"], {
      cwd: root,
      env: { HOME: home },
      stdin: new Blob([req]),
      stdout: "pipe",
      stderr: "ignore",
      timeout: 20000,
    });
    const [status, body] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    if (status || body.length > 500000) return { probe: "unavailable" };
    const result = body
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s))
      .find((v) => v.id === 2)?.result;
    if (!result || result.isError) return { probe: "unavailable" };
    return classifyRecall(JSON.parse(result.content[0].text));
  } catch {
    return { probe: "unavailable" };
  }
}
export class Check {
  private last?: { at: number; stamp: string; data: ReturnType<typeof probe> };
  constructor(private access = new KnowledgeAccess()) {}
  async run(
    c: Client,
    remote: boolean,
    summary: () => Promise<{
      servers: [string, number][];
      commands: string[];
      skills: string[];
      sessionOnly?: true;
    }>,
    base: Pick<Health, "mode" | "awake" | "keepAwake" | "error" | "codex">,
  ) {
    const [omp, raw] = await Promise.all([ompVersion(c), summary().catch(() => undefined)]);
    // Recheck the independent service before returning even cached status.
    const info = raw && (await this.access.directory(raw, true));
    const config = info?.servers.some(([key]) => key === knowledge.skill)
      ? this.access.probeClient()
      : undefined;
    if (!config) this.last = undefined;
    if (
      remote &&
      config &&
      (!this.last || this.last.stamp !== config.stamp || Date.now() - this.last.at > 60000)
    )
      this.last = { at: Date.now(), stamp: config.stamp, data: probe(config) };
    const diagnosis = remote && config && this.last ? await this.last.data : undefined;
    const visible = config && this.access.probeClient()?.stamp === config.stamp;
    const shown = info && !visible ? publicDirectory(info) : info;
    const result: Health = {
      version,
      omp,
      commands: shown?.commands ?? [],
      services: shown?.servers ?? [],
      skills: shown?.skills.length,
      ...(shown?.sessionOnly ? { sessionOnly: true as const } : {}),
      ...base,
      ...(visible ? { searchTitle: knowledge.title, ...diagnosis } : {}),
      ...(this.access.outdated ? { searchOutdated: true as const } : {}),
    };
    return result;
  }
}
