// Test cleanup for private tmux servers. Never throws, so a cleanup failure cannot replace the test result.
import { existsSync } from "node:fs";

export function stopTmux(socket: string, which: (command: string) => string | null = Bun.which): boolean {
  try {
    const tmux = which("tmux");
    if (!tmux || !existsSync(socket)) return false;
    return Bun.spawnSync([tmux, "-S", socket, "kill-server"], { stdout: "ignore", stderr: "ignore" }).success;
  } catch (error) {
    console.error("tmux cleanup failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
