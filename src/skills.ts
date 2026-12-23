import { type Client } from "./collab.ts";
import { hostLabel } from "./platform.ts";
import { knowledge } from "./knowledge.ts";
import { Fault } from "./session.ts";
import { skillName, type SkillDirectory as Summary } from "./commands.ts";

// OMP provides no per-room command registry over Collab. Read the Mac's
// default discovery output on demand, never send the prompt or tool schemas.
export function parseSkills(text: string, tools = ""): Pick<Summary, "skills" | "servers" | "sessionOnly"> {
  const block = text.match(/(?:^|\n)<skills>\r?\n([\s\S]*?)\r?\n<\/skills>/)?.[1] ?? "";
  const names = new Set<string>();
  for (const line of block.split("\n")) {
    const name = /^- ([^:\s]+):\s/.exec(line)?.[1];
    if (name && skillName(name)) names.add(name);
  }
  const servers = new Map<string, Set<string>>();
  const section = text.split("## MCP Tool Commands").at(-1)?.split(/\n## /, 1)[0] ?? "";
  if (text.includes("## MCP Tool Commands"))
    for (const line of section.split("\n")) {
      // 19.7 prints the command first. The tool suffix is the only unambiguous
      // boundary when both the server and the tool contain underscores.
      const legacy = /^- "([\w.-]+)" → \x60mcp__([a-zA-Z0-9_]+)\x60 /.exec(line);
      const current = /^- \x60mcp__([a-zA-Z0-9_]+)\x60 \(MCP tool "([\w.-]+)"\)(?:\s|$)/.exec(line);
      const tool = legacy?.[1] ?? current?.[2];
      const command = legacy?.[2] ?? current?.[1];
      if (!tool || !command) continue;
      const suffix = "_" + tool.replace(/[.-]/g, "_");
      if (!command.endsWith(suffix)) continue;
      const server = command.slice(0, -suffix.length);
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(server)) continue;
      const set = servers.get(server) ?? new Set<string>();
      set.add(tool);
      servers.set(server, set);
    }
  // The prose summary can truncate the final server. OMP 19.6 also prints a
  // complete session tool name line. Only use it if it actually exists.
  const registered = /^Session tool names:[ \t]*([^\r\n]+)$/m.exec(tools)?.[1].trim().replace(/\.$/, "");
  if (registered) {
    // An installation with many tools can omit an entire server from the prose.
    // Still recognize its registered namespace so the access filter applies.
    const ids = [...new Set([...servers.keys(), knowledge.skill.replaceAll("-", "_")])].sort(
      (a, b) => b.length - a.length,
    );
    servers.clear();
    for (const entry of registered.split(/,\s*/)) {
      const name = /^mcp__([a-zA-Z0-9_]{3,180})$/.exec(entry)?.[1];
      if (!name) continue;
      const server = ids.find((id) => name.startsWith(id + "_")) ?? name.split("_")[0];
      if (!server || server.length > 48) continue;
      const group = servers.get(server) ?? new Set<string>();
      group.add(name);
      servers.set(server, group);
    }
  }
  const counts = new Map(
    Array.from(servers, ([id, tools]) => [id.replaceAll("_", "-"), tools.size] as const),
  );
  // OMP 19.8 batches large servers into a single shell command. They aren't
  // present in "Session tool names". Accept only OMP's matching name/count
  // pairs in this section; descriptions, examples and skill text stay local.
  const heading = "## More commands (help on demand)";
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(heading);
  if (start !== -1) {
    for (const line of lines.slice(start + 1)) {
      if (/^#{1,6}\s/.test(line)) break;
      const ns =
        /^- \x60mcp-([a-z][a-z0-9_]{0,47})\x60 — MCP server ([\w.-]{1,48}): ([1-9]\d{0,4}) tools as subcommands$/.exec(
          line,
        );
      if (!ns || ns[1] !== ns[2].toLowerCase().replace(/[._-]+/g, "_")) continue;
      const id = ns[1].replaceAll("_", "-");
      if (!counts.has(id)) counts.set(id, Number(ns[3]));
    }
  }
  if (!names.size && !counts.size && !text.includes("<skills>")) {
    // OMP can register bare bash builtins with no skill block or MCP
    // namespace. Cross-check the session roster against a command line in
    // the rendered profile. No tool names, descriptions or inferred server
    // identities leave this function for the bare-only case.
    const plain = new Set(
      registered
        ?.split(/,[ \t]*/)
        .filter((name) => /^[a-zA-Z_][\w.-]{0,179}$/.test(name) && !/^mcp(?:__|-)/i.test(name)),
    );
    const confirmed =
      plain.size > 0 &&
      lines.some((line) => {
        const entry = /^[ \t]*[-*][ \t]+\x60([a-zA-Z_][\w.-]{0,179})\x60(?:[ \t]|$)/.exec(line);
        return !!entry && plain.has(entry[1]);
      });
    if (!confirmed) throw new Fault(503, "profileUnavailable");
    return { skills: [], servers: [], sessionOnly: true };
  }
  return { skills: [...names].sort(), servers: Array.from(counts) };
}

async function inspectProfile(client: Client, ...args: string[]) {
  const proc = Bun.spawn([client.binary, "render-system", "--no-project", ...args], {
    cwd: client.cwd,
    env: client.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 12000,
  });
  const [code, body] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  if (code !== 0 || body.length > 4 * 1024 * 1024) throw new Fault(503, "profileUnavailable");
  return body;
}
export async function profile(client: Client): Promise<Summary> {
  const body = await inspectProfile(client);
  const tools = await inspectProfile(client, "--tool-prompts").catch(() => "");
  const commands = ["git", "bun", "uv", "gh", "rg", "python3"].filter((name) =>
    Bun.which(name, { PATH: client.env.PATH }),
  );
  return { ...parseSkills(body, tools), commands };
}
export function summarize(summary: Summary, filter: string, brief = false) {
  const needle = filter.toLowerCase().replace(/[\s_]/g, "-");
  const matches = (s: string) => s.toLowerCase().includes(needle);
  const names = summary.skills.filter(matches);
  const cli = summary.commands.filter(matches);
  const mcp = summary.servers.filter(([s]) => matches(s)).map(([s, n]) => s + " ×" + n);
  const parts = [
    hostLabel() + " · OMP 默认配置",
    "技能 " + names.length + (brief ? " · /skills 查看" : names.length ? "  " + names.join("  ") : ""),
    ...(summary.sessionOnly ? ["OMP 只列出了会话命令，未标明技能或 MCP 服务。"] : []),
    ...(mcp.length ? ["MCP  " + mcp.join("  ")] : []),
    ...(cli.length ? ["CLI  " + cli.join("  ")] : []),
    ...(!summary.sessionOnly && !names.length && !mcp.length && !cli.length
      ? ["未发现匹配。试试 /skills 查看全部技能。"]
      : []),
    ...(!brief && names.length ? ["用法  /skill " + (filter ? names[0] : names[0]) + " 任务"] : []),
    "按当前会话权限执行，项目设置和服务登录可能不同。",
  ];
  return parts.join("\n");
}
export class ProfileSummary {
  private flight?: Promise<Summary>;
  private until = 0;
  get(client: Client) {
    if (!this.flight || Date.now() > this.until) {
      this.until = Date.now() + 60000;
      this.flight = profile(client).catch(() => {
        this.flight = undefined;
        throw new Fault(503, "profileUnavailable");
      });
    }
    return this.flight;
  }
}
