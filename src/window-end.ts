import type { Session } from "./session.ts";
import type { Say } from "./brief.ts";

// An OMP session that Pocket is attached to, or was. No title, folder or text: this goes to disk.
export type Run = { room: string; start: number; steps: number };
export type Guest = { key: string; pid: number; id: string; access: string; run?: Run };
type Left = { at: number; run?: Run; guest?: Guest; say?: Say };

// OMP hangs up when its window closes, and also when the owner only stops sharing. The first ends
// the task it was at, the second does not. Its process tells them apart: after two Ctrl-C it was
// gone 1.3 seconds later, after a signal at once. One that still runs by then has let Pocket go.
const patience = 8000;
export class WindowEnds {
  private open = new Map<Session, Left>();
  constructor(
    private settled: (left: Left, gone: boolean) => void,
    private clock: () => number = Date.now,
  ) {}
  add(s: Session, left: Left) {
    this.open.set(s, left);
  }
  // Not settled yet.
  guests() {
    return [...this.open.values()].flatMap(({ guest }) => (guest ? [guest] : []));
  }
  // `linked`: whether this OMP session is open here again.
  tick(linked: (id: string) => boolean) {
    for (const [s, left] of this.open) {
      const runs = s.hostRuns?.() ?? true,
        again = !!left.guest && linked(left.guest.id);
      if (runs && !again && this.clock() - left.at < patience) continue;
      this.open.delete(s);
      this.settled(left, !runs);
    }
  }
}
