import type { Session } from "./session.ts";
import { HOST, type HostOS } from "./platform.ts";
type Lease = { stop: () => void };
type Job = Pick<Session, "id" | "access" | "lab" | "taskState">;
export const awakeAfterMs = 60_000;
function launch(finished: () => void): Lease {
  const child = Bun.spawn(["/usr/bin/caffeinate", "-i", "-w", String(process.pid)], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: { PATH: "/usr/bin:/bin" },
  });
  void child.exited.then(finished, finished);
  return {
    stop: () => {
      if (child.exitCode === null) child.kill("SIGTERM");
    },
  };
}
// caffeinate is a macOS program. Elsewhere keep-awake is off and never retried.
export function powerSupported(os: HostOS = HOST) {
  return os === "darwin";
}
// /state names keep-awake only where it exists.
export function wakeState(enabled: boolean, power: Pick<PowerGuard, "supported" | "active">) {
  return power.supported ? { keepAwake: enabled, awake: power.active } : {};
}
// One assertion per Pocket process. No changes to pmset, screen sleep or lid behavior.
export class PowerGuard {
  private since = new Map<string, number>();
  private lease?: Lease;
  private retry = 0;
  private stopped = false;
  constructor(
    private start: (done: () => void) => Lease = launch,
    readonly supported: boolean = powerSupported(),
  ) {}
  get active() {
    return !!this.lease;
  }
  get failed() {
    return this.retry > 0;
  }
  sample(jobs: Job[], on: boolean, now: number) {
    if (this.stopped || !this.supported) return;
    const running = new Set<string>(
      jobs
        .filter((j) => {
          const s = j.taskState;
          return !j.lab && j.access === "control" && s.live && s.working && !s.waiting && !s.stopping;
        })
        .map((j) => j.id),
    );
    for (const key of this.since.keys()) if (!running.has(key)) this.since.delete(key);
    for (const key of running) if (!this.since.has(key)) this.since.set(key, now);
    const needed =
      on && [...this.since.values()].some((t) => now - t >= awakeAfterMs && now - t < 4 * 3600_000);
    if (!needed) {
      const old = this.lease;
      this.lease = undefined;
      this.retry = 0;
      old?.stop();
      return;
    }
    if (this.lease || now < this.retry) return;
    try {
      const item = this.start(() => {
        if (this.lease === item) {
          this.lease = undefined;
          this.retry = Date.now() + 30_000;
        }
      });
      this.lease = item;
      this.retry = 0;
    } catch {
      this.retry = now + 30_000;
    }
  }
  close() {
    this.stopped = true;
    this.since.clear();
    const item = this.lease;
    this.lease = undefined;
    item?.stop();
  }
}
