import { randomUUID } from "node:crypto";
import { Locker } from "./locker.ts";
import { requireThat, type Session } from "./session.ts";
import type { DeviceChoice, DraftOffer } from "./work-items.ts";

type Envelope = {
  id: string;
  sender: string;
  target: string;
  scope: string;
  expires: number;
  draft: boolean;
  review: boolean;
  size: number;
  data: string;
};
type Upload = Omit<Envelope, "data"> & { data: string; epoch: number; room: string; start: number };
const total = 24 * 1024 * 1024,
  chunk = 196608;
const word = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9_-]+$/.test(s);
const keys = (value: object, extra: string[]) =>
  Object.keys(value).sort().join(" ") === ["op", "epoch", "room", "kind", ...extra].sort().join(" ");
const peer = (id: string) => id.split(".")[0];

// A short, explicit, host-mediated handoff. The receiving device still needs
// the same authorized session, including after a restart.
export class Exchange {
  private locker: Locker<Envelope[]>;
  private offers: Envelope[] = [];
  private upload?: Upload;
  private broken = false;
  constructor(
    dir: string,
    private devices: () => DeviceChoice[],
    private stamp: (id: string) => string,
    private now = Date.now,
  ) {
    this.locker = new Locker(dir, "handoffs", total + 65536);
    try {
      const value = this.locker.load() ?? [];
      if (!Array.isArray(value) || value.length > 8) throw Error();
      this.offers = value;
      this.sweep();
    } catch {
      this.broken = true;
      this.offers = [];
    }
  }
  private valid(x: Envelope) {
    return (
      x.expires > this.now() &&
      this.stamp(peer(x.sender)) === x.sender &&
      this.stamp(peer(x.target)) === x.target
    );
  }
  private replace(next: Envelope[]) {
    requireThat(!this.broken, 503, "taskStorage");
    try {
      this.locker.commit(next);
      this.offers = next;
    } catch {
      this.broken = true;
      this.offers = [];
      requireThat(false, 503, "taskStorage");
    }
  }
  sweep() {
    if (this.upload && (this.upload.start + 180000 < this.now() || !this.valid(this.upload)))
      this.upload = undefined;
    const next = this.offers.filter((x) => this.valid(x));
    if (next.length !== this.offers.length)
      try {
        this.replace(next);
      } catch {
        this.offers = [];
      }
  }
  get uploadingRoom() {
    return this.upload?.room;
  }
  interrupt() {
    this.upload = undefined;
  }
  pending(device: string, sessions: Iterable<Session>) {
    return this.destinations(device, sessions).length;
  }
  destinations(device: string, sessions: Iterable<Session>) {
    this.sweep();
    const rooms = new Map(
      [...sessions].filter((s) => s.live && !s.lab && s.access === "control").map((s) => [s.workScope, s.id]),
    );
    return this.offers
      .filter((x) => x.target === device && rooms.has(x.scope))
      .map((x) => rooms.get(x.scope)!);
  }
  // Caller checks the authenticated device and the epoch on every chunk.
  request(m: any, device: string, room: Session) {
    requireThat(!!device && room.live && !room.ended && !room.lab && room.access === "control", 403, "view");
    requireThat(!this.broken, 503, "taskStorage");
    this.sweep();
    const scope = room.workScope;
    const peers = this.devices().filter((x) => x.id !== peer(device));
    const label = (stamp: string) => peers.find((p) => p.id === peer(stamp))?.label || "";
    const forMe = (e: Envelope) => e.scope === scope && e.target === device;
    if (m.kind === "list" && keys(m, [])) {
      const describe = (x: Envelope, name: string): DraftOffer => ({
        id: x.id,
        sender: name,
        expires: x.expires,
        draft: x.draft,
        review: x.review,
        size: x.size,
      });
      return {
        peers: peers.map(({ id, label }) => ({ id, label })),
        incoming: this.offers.filter(forMe).map((x) => describe(x, label(x.sender))),
        sent: this.offers
          .filter((e) => e.scope === scope && e.sender === device)
          .map((x) => describe(x, label(x.target))),
      };
    }
    if (m.kind === "start" && keys(m, ["target", "draft", "review", "size"])) {
      requireThat(
        peers.some((p) => p.id === m.target) &&
          typeof m.draft === "boolean" &&
          typeof m.review === "boolean" &&
          (m.draft || m.review) &&
          Number.isSafeInteger(m.size) &&
          m.size > 0,
        400,
        "format",
      );
      const target = this.stamp(m.target);
      requireThat(!this.upload || this.upload.sender === device, 409, "busy");
      requireThat(
        !!target && !this.offers.some((q) => q.target === target && q.scope === scope),
        409,
        "transferPending",
      );
      requireThat(
        this.offers.length < 8 && this.offers.reduce((n, q) => n + q.size, m.size) <= total,
        409,
        "transferFull",
      );
      this.upload = {
        sender: device,
        target,
        scope,
        id: randomUUID(),
        epoch: m.epoch,
        room: room.id,
        start: this.now(),
        draft: m.draft,
        review: m.review,
        data: "",
        size: m.size,
        expires: this.now() + 15 * 60000,
      };
      return { id: this.upload.id, chunk };
    }
    if (m.kind === "piece" && keys(m, ["id", "data", "offset"])) {
      const x = this.upload;
      requireThat(
        x &&
          x.sender === device &&
          x.scope === scope &&
          x.room === room.id &&
          x.epoch === m.epoch &&
          x.id === m.id,
        409,
        "taskChanged",
      );
      requireThat(
        typeof m.data === "string" &&
          m.data.length <= chunk &&
          word(m.data) &&
          m.offset === x.data.length &&
          m.data.length + m.offset <= x.size,
        400,
        "format",
      );
      x.data += m.data;
      if (x.data.length === x.size) {
        this.upload = undefined;
        const { start: _, epoch: __, room: ___, ...parcel } = x;
        this.replace([...this.offers, parcel]);
      }
      return { offset: x.data.length, complete: x.data.length === x.size };
    }
    const entry = this.offers.find((x) => x.id === m.id && x.scope === scope);
    requireThat(entry, 409, "taskChanged");
    if (m.kind === "read" && keys(m, ["id", "offset"])) {
      requireThat(
        forMe(entry) && Number.isSafeInteger(m.offset) && m.offset >= 0 && m.offset < entry.size,
        403,
        "view",
      );
      return { data: entry.data.slice(m.offset, m.offset + chunk), size: entry.size };
    }
    requireThat(
      m.kind === "remove" && keys(m, ["id"]) && (entry.sender === device || forMe(entry)),
      403,
      "view",
    );
    this.replace(this.offers.filter((x) => x !== entry));
    return { ok: true };
  }
}
