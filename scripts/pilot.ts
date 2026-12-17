import { selectHost, type Bridge } from "../src/collab.ts";
import type { Session } from "../src/session.ts";
import { launchFixture, pause, until } from "./fixture.ts";

export type Fixture = Awaited<ReturnType<typeof launchFixture>>;

// This entry point intentionally has no "attach existing session", command runner, or arbitrary-file interface.
// Only a child created here, with a fresh configuration root, may receive a trial grant.
export function pilotRoom() {
  let fixture: Fixture | undefined, current: Session | undefined;
  let closing: Promise<void> | null = null,
    closed = false;
  let sessions = 0;
  async function retire() {
    if (closing) return closing;
    const f = fixture;
    fixture = undefined;
    current?.close();
    current = undefined;
    if (f) {
      closing = f.close().finally(() => {
        closing = null;
      });
      await closing;
    }
  }
  const ensureRoom = async (bridge: Bridge) => {
    if (closed) throw new Error("closed");
    if (current?.live && current.expires - Date.now() > 300000 && fixture?.child.exitCode === null) return;
    await retire();
    if (closed || sessions >= 48) throw new Error("trial limit");
    sessions++;
    const f = await launchFixture(bridge.relay, "control", true, "yolo");
    if (closed) {
      await f.close();
      throw new Error("closed");
    }
    fixture = f;
    try {
      await until(
        () => {
          try {
            return bridge.pending() >= 1 && selectHost(f, f.child.pid).access === "control";
          } catch {
            return false;
          }
        },
        "isolated TUI",
        14000,
      );
      await pause(400);
      const h = selectHost(f, f.child.pid);
      if (
        h.pid !== f.child.pid ||
        h.access !== "control" ||
        f.env.HOME !== f.home ||
        f.env.PI_CODING_AGENT_DIR !== f.agent
      )
        throw new Error("owner");
      const room = bridge.grant(f, h, "control", "数据导入复核", true);
      current = room;
      await until(() => room.live, "private grant", 4500);
      await f.type("请汇报当前进度，保留原文件。");
      await until(
        () => room.snapshot().rows.some((r) => r.role === "assistant") && !room.snapshot().working,
        "test model",
        6500,
      );
      if (!room.live || !bridge.sessions.has(room.id) || closed) throw new Error("inactive");
    } catch {
      await retire();
      throw new Error("lab not ready");
    }
  };
  const gc = setInterval(() => {
    if (current?.ended && !closing) void retire();
  }, 10000);
  gc.unref();
  return {
    ensureRoom,
    retire,
    get fixture() {
      return fixture;
    },
    get session() {
      return current;
    },
    proof: () => fixture?.proof() ?? null,
    async close() {
      closed = true;
      clearInterval(gc);
      await retire();
    },
  };
}
