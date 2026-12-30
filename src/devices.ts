import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { privateFolder } from "./workspace.ts";
import { requireThat } from "./session.ts";
import type { DeviceKind, LoginBy } from "./channel.ts";
type Trust = { point: string; expires: number; label?: string };
type Pending = { point: string; code: string; expires: number; seen: number; kind?: DeviceKind };
const minute = 60000;
export const deviceId = (point: string) => createHash("sha256").update(point).digest("hex").slice(0, 12);
export const deviceLimit = 4;
const labelOK = (v: unknown) => typeof v === "string" && /^[\p{L}\p{N} _.-]{1,32}$/u.test(v);
export class Devices {
  private readonly store: string;
  private allowed: Trust[] = [];
  private pending?: Pending;
  // The refusals of the last ten minutes. After three of them nobody may ask, so a stranger who got
  // through the login cannot wear the owner down.
  private refused: { point: string; at: number }[] = [];
  constructor(
    readonly folder: string,
    private clock: () => number = Date.now,
  ) {
    this.store = join(privateFolder(folder), "device.json");
    if (!existsSync(this.store)) return;
    const s = lstatSync(this.store);
    requireThat(
      s.isFile() && s.nlink === 1 && s.uid === process.getuid?.() && !(s.mode & 0o077),
      500,
      "device",
    );
    const known = JSON.parse(readFileSync(this.store, "utf8"));
    // Existing single-device installations are read in place, without rewriting the key or expiry.
    const entries: Trust[] = known.version === 2 ? known.devices : [known];
    requireThat(
      Array.isArray(entries) &&
        entries.length > 0 &&
        entries.length <= deviceLimit &&
        entries.every(
          (d) =>
            d &&
            typeof d.point === "string" &&
            /^B[\w-]{86}$/.test(d.point) &&
            Number.isSafeInteger(d.expires) &&
            (d.label === undefined || labelOK(d.label)),
        ) &&
        new Set(entries.map((d) => deviceId(d.point))).size === entries.length,
      500,
      "device",
    );
    this.allowed = entries;
  }
  private sweep() {
    this.allowed = this.allowed.filter((d) => d.expires > this.clock());
    if (this.pending && this.pending.expires <= this.clock()) this.pending = undefined;
    this.refused = this.refused.filter((r) => r.at + 10 * minute > this.clock());
  }
  private save(next: Trust[]) {
    if (next.length) {
      const tmp = this.store + "." + randomBytes(8).toString("hex");
      const doc = next.length === 1 ? next[0] : { version: 2, devices: next };
      try {
        writeFileSync(tmp, JSON.stringify(doc), { flag: "wx", mode: 0o600 });
        renameSync(tmp, this.store);
      } finally {
        if (existsSync(tmp)) unlinkSync(tmp);
      }
    } else if (existsSync(this.store)) unlinkSync(this.store);
    this.allowed = next;
  }
  trusted(id: string) {
    this.sweep();
    return this.allowed.some((d) => deviceId(d.point) === id);
  }
  admission(point: string, passive = false, kind?: DeviceKind, by?: LoginBy) {
    this.sweep();
    const prior = this.allowed.find((d) => d.point === point);
    if (prior) return { trusted: true as const, expires: prior.expires, id: deviceId(point) };
    requireThat(!passive, 401, "device");
    const now = this.clock();
    if (this.pending?.point !== point) {
      // An open page asks every few seconds. One that was left makes room for the next.
      const taken = this.pending && this.pending.seen + 15000 > now ? this.pending : undefined,
        no = this.refused.findLast((r) => r.point === point);
      // The page never asks again by itself, no matter when it hears of the refusal.
      if (no && (by !== "ask" || no.at + minute > now))
        return { trusted: false as const, refused: true as const, expires: no.at + 10 * minute };
      if (taken)
        return { trusted: false as const, wait: true as const, paused: false, expires: taken.expires };
      if (this.refused.length >= 3)
        return {
          trusted: false as const,
          wait: true as const,
          paused: true,
          expires: this.refused.at(-3)!.at + 10 * minute,
        };
      this.pending = undefined;
    }
    this.pending ??= {
      point,
      code: randomBytes(4).toString("hex").toUpperCase(),
      expires: now + 10 * minute,
      seen: now,
      ...(kind ? { kind } : {}),
    };
    this.pending.seen = now;
    if (kind) this.pending.kind ??= kind;
    const { code, expires } = this.pending,
      // Whether a paired device can let this one in.
      others = !!this.allowed.length && this.allowed.length < deviceLimit;
    return { trusted: false as const, code, expires, others };
  }
  list() {
    this.sweep();
    return this.allowed.map((d) => ({
      id: deviceId(d.point),
      label: d.label || "原设备",
      expires: d.expires,
    }));
  }
  state() {
    this.sweep();
    return {
      enrolled: !!this.allowed.length,
      expires: this.allowed[0]?.expires ?? 0,
      pending: this.pending?.code ?? null,
      pendingUntil: this.pending?.expires ?? 0,
    };
  }
  // What the paired devices show while another one asks to join.
  asking() {
    this.sweep();
    if (!this.pending || !this.allowed.length) return;
    const { code, kind } = this.pending;
    return { code, ...(kind ? { kind } : {}), full: this.allowed.length >= deviceLimit };
  }
  private asked(code: string) {
    this.sweep();
    requireThat(
      this.pending &&
        /^[0-9A-F]{8}$/.test(code) &&
        timingSafeEqual(Buffer.from(this.pending.code), Buffer.from(code)),
      409,
      "pair",
    );
    return this.pending;
  }
  private named(kind: DeviceKind, beside: Trust[]) {
    const taken = beside.map((d) => d.label);
    for (let n = 1; ; n++) {
      const name = n > 1 ? kind + " " + n : kind;
      if (!taken.includes(name)) return name;
    }
  }
  confirm(code: string, add = false, label?: string) {
    const { point, kind } = this.asked(code);
    requireThat(label === undefined || labelOK(label), 400, "label");
    const keep = add ? this.allowed : [];
    const next = {
      point,
      expires: this.clock() + 30 * 86400000,
      label: label || (kind ? this.named(kind, keep) : add ? "设备 " + deviceId(point).slice(-4) : "主设备"),
    };
    requireThat(
      keep.length < deviceLimit && !keep.some((d) => deviceId(d.point) === deviceId(point)),
      409,
      "deviceLimit",
    );
    this.save([...keep, next]);
    this.pending = undefined;
  }
  // The answer of a paired device. It can add one, never replace any.
  admit(code: string, allow: boolean) {
    this.asked(code);
    requireThat(this.allowed.length, 409, "pair");
    if (allow) this.confirm(code, true);
    else this.deny();
  }
  deny() {
    this.sweep();
    if (this.pending) this.refused.push({ point: this.pending.point, at: this.clock() });
    this.pending = undefined;
  }
  rename(id: string, label: string) {
    this.sweep();
    requireThat(this.trusted(id), 404, "device");
    requireThat(labelOK(label), 400, "label");
    this.save(this.allowed.map((d) => (deviceId(d.point) === id ? { ...d, label } : d)));
  }
  forget(id?: string) {
    this.sweep();
    if (id !== undefined) requireThat(this.trusted(id), 404, "device");
    this.save(id === undefined ? [] : this.allowed.filter((d) => deviceId(d.point) !== id));
    // One device goes, often to make room for the one that is asking.
    if (id === undefined) this.pending = undefined;
  }
}
