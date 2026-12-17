import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { privateFolder } from "./workspace.ts";
import { requireThat } from "./session.ts";
type Trust = { point: string; expires: number; label?: string };
type Pending = { point: string; code: string; expires: number };
export const deviceId = (point: string) => createHash("sha256").update(point).digest("hex").slice(0, 12);
export const deviceLimit = 4;
const labelOK = (v: unknown) => typeof v === "string" && /^[\p{L}\p{N} _.-]{1,32}$/u.test(v);
export class Devices {
  private readonly store: string;
  private allowed: Trust[] = [];
  private pending?: Pending;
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
  admission(point: string, passive = false) {
    this.sweep();
    const prior = this.allowed.find((d) => d.point === point);
    if (prior) return { trusted: true as const, expires: prior.expires, id: deviceId(point) };
    requireThat(!passive, 401, "device");
    if (this.pending && this.pending.point !== point) throw Error("pending");
    this.pending ??= {
      point,
      code: randomBytes(4).toString("hex").toUpperCase(),
      expires: this.clock() + 600000,
    };
    return { trusted: false as const, code: this.pending.code, expires: this.pending.expires };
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
  confirm(code: string, add = false, label?: string) {
    this.sweep();
    requireThat(
      this.pending &&
        /^[0-9A-F]{8}$/.test(code) &&
        timingSafeEqual(Buffer.from(this.pending.code), Buffer.from(code)),
      409,
      "pair",
    );
    requireThat(label === undefined || labelOK(label), 400, "label");
    const point = this.pending.point;
    const next = {
      point,
      expires: this.clock() + 30 * 86400000,
      label: label || (add ? "设备 " + deviceId(point).slice(-4) : "主设备"),
    };
    const keep = add ? this.allowed : [];
    requireThat(
      keep.length < deviceLimit && !keep.some((d) => deviceId(d.point) === deviceId(point)),
      409,
      "deviceLimit",
    );
    this.save([...keep, next]);
    this.pending = undefined;
  }
  deny() {
    this.pending = undefined;
  }
  forget(id?: string) {
    this.sweep();
    if (id !== undefined) requireThat(this.trusted(id), 404, "device");
    this.save(id === undefined ? [] : this.allowed.filter((d) => deviceId(d.point) !== id));
    this.pending = undefined;
  }
}
