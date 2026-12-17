import type { SearchPolicy } from "../src/knowledge.ts";

// The integration is injected by the synthetic test host, not the CLI.
export const fixturePolicy: SearchPolicy = async (exe, home) => {
  if (!/^\/(?:private\/)?tmp\/opk-[a-zA-Z0-9]+\/user$/.test(home)) return false;
  const p = Bun.spawn([exe, "check"], {
    cwd: home,
    env: { HOME: home },
    stdin: "ignore",
    stderr: "ignore",
    stdout: "pipe",
    timeout: 5000,
  });
  const [rc, body] = await Promise.all([p.exited, new Response(p.stdout).text()]);
  return rc === 0 && body.trim() === "allowed";
};
