import { generateVAPIDKeys, generateRequestDetails, type PushSubscription } from "web-push";
import { randomUUID } from "node:crypto";
import { readFileSync, existsSync, lstatSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { requireThat } from "./session.ts";
import type { Activity } from "./activity.ts";
import type { Devices } from "./devices.ts";

type ReviewNotice = { device: string; link: string };
type Mode = "all" | "important";
type Listener = { sub: PushSubscription; mode: Mode; failed?: boolean };
type Transport = (endpoint: string, init: RequestInit) => Promise<Response>;

// A browser subscription is data, never a request to an arbitrary URL.
export function subscription(value: unknown): PushSubscription {
  const v = value as PushSubscription;
  requireThat(
    v &&
      typeof v.endpoint === "string" &&
      v.endpoint.length < 3000 &&
      /^https:\/\/(?:web\.push\.apple\.com\/|fcm\.googleapis\.com\/(?:fcm\/send\/|wp\/)|updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/)[A-Za-z0-9_./:=+%-]+$/.test(
        v.endpoint,
      ),
    400,
    "pushService",
  );
  const { auth, p256dh } = v.keys ?? {};
  requireThat(
    typeof auth === "string" &&
      typeof p256dh === "string" &&
      /^[\w-]{22}$/.test(auth) &&
      /^B[\w-]{86}$/.test(p256dh),
    400,
    "pushService",
  );
  return { endpoint: v.endpoint, keys: { auth, p256dh } };
}

export class PushRegistry {
  private listeners = new Map<string, Listener>();
  private key: ReturnType<typeof generateVAPIDKeys>;
  private file: string;
  private lastTest = new Map<string, number>();
  private requests = new Map<string, AbortController>();
  constructor(
    private devices: Devices,
    private host: string,
    private transport: Transport = fetch,
  ) {
    this.file = join(devices.folder, "notifications.secret");
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      requireThat(
        stat.isFile() &&
          stat.nlink === 1 &&
          stat.size <= 32000 &&
          stat.uid === process.getuid?.() &&
          !(stat.mode & 0o077),
        500,
        "pushFile",
      );
      const state = JSON.parse(readFileSync(this.file, "utf8"));
      this.key = state.key;
      if (state.host === host)
        for (const item of state.list) {
          if (devices.trusted(item.id) && ["all", "important"].includes(item.mode))
            this.listeners.set(item.id, { sub: subscription(item.sub), mode: item.mode });
        }
    } else this.key = generateVAPIDKeys();
  }
  private save() {
    const tmp = this.file + "." + randomUUID();
    const list = [...this.listeners].map(([id, { sub, mode }]) => ({ id, sub, mode }));
    try {
      writeFileSync(tmp, JSON.stringify({ key: this.key, host: this.host, list }), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(tmp, this.file);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }
  config(id: string) {
    const link = this.listeners.get(id);
    return { key: this.key.publicKey, mode: link?.mode ?? "off", failed: link?.failed ?? false };
  }
  configure(id: string, mode: string, sub: unknown) {
    requireThat(this.devices.trusted(id) && ["all", "important", "off"].includes(mode), 403, "pushService");
    const old = this.listeners.get(id);
    if (mode === "off") this.listeners.delete(id);
    else {
      const clean = subscription(sub);
      for (const [device, listener] of this.listeners)
        requireThat(device === id || listener.sub.endpoint !== clean.endpoint, 409, "pushService");
      this.listeners.set(id, { mode: mode as Mode, sub: clean });
    }
    for (const [k, c] of this.requests) if (k.startsWith(id + ":")) c.abort();
    try {
      this.save();
    } catch (e) {
      if (old) this.listeners.set(id, old);
      else this.listeners.delete(id);
      throw e;
    }
    return this.config(id);
  }
  prune() {
    let dirty = false;
    for (const [id] of this.listeners) {
      if (!this.devices.trusted(id)) {
        this.listeners.delete(id);
        for (const [k, c] of this.requests) if (k.startsWith(id + ":")) c.abort();
        this.lastTest.delete(id);
        dirty = true;
      }
    }
    if (dirty)
      try {
        this.save();
      } catch {}
  }
  notify(event: Activity & { target?: string }, foreground: (id: string) => boolean, review?: ReviewNotice) {
    if (event.kind === "started" || event.kind === "resumed") return;
    for (const [id, listener] of this.listeners) {
      if (
        !this.devices.trusted(id) ||
        foreground(id) ||
        (event.kind === "progress" && listener.mode !== "all")
      )
        continue;
      void this.deliver(id, listener, event, review?.device === id ? review.link : undefined).catch(() => {});
    }
  }
  ready(room: string, review: ReviewNotice, foreground: (id: string) => boolean) {
    const listener = this.listeners.get(review.device);
    if (!listener || foreground(review.device) || !this.devices.trusted(review.device)) return;
    const now = Date.now();
    void this.deliver(
      review.device,
      listener,
      { kind: "finished", room, start: now, at: now, steps: 0, seq: 0 },
      review.link,
    ).catch(() => {});
  }
  async test(id: string) {
    const listener = this.listeners.get(id);
    requireThat(listener && this.devices.trusted(id), 409, "pushService");
    requireThat(Date.now() - (this.lastTest.get(id) ?? 0) > 10000, 429, "pushWait");
    this.lastTest.set(id, Date.now());
    requireThat(await this.deliver(id, listener), 502, "pushFailed");
    return { ok: true };
  }
  private async deliver(
    id: string,
    listener: Listener,
    event?: Activity & { target?: string },
    review?: string,
  ) {
    const c = new AbortController(),
      target = id + ":" + (event?.room ?? "");
    this.requests.get(target)?.abort();
    this.requests.set(target, c);
    const timer = setTimeout(() => c.abort(), 9500);
    try {
      const payload = JSON.stringify({
        kind: review ? "review" : (event?.kind ?? "test"),
        room: event?.room ?? "",
        ...(review ? { target: review } : event?.target ? { target: event.target } : {}),
        at: Date.now(),
        minutes: event ? Math.floor((event.at - event.start) / 60000) : 0,
      });
      const req = generateRequestDetails(listener.sub, payload, {
        TTL: event?.kind === "progress" ? 100 : 600,
        urgency: event?.kind === "waiting" ? "high" : "normal",
        topic: event?.room.replaceAll("-", "").slice(0, 32) ?? "test",
        vapidDetails: { subject: "https://" + this.host + "/", ...this.key },
      });
      const response = await this.transport(listener.sub.endpoint, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        body: new Uint8Array(req.body),
        headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
        signal: c.signal,
      });
      void response.body?.cancel().catch(() => {});
      if (this.listeners.get(id) !== listener || c.signal.aborted) return false;
      if ([404, 410].includes(response.status)) {
        this.listeners.delete(id);
        this.save();
        return false;
      }
      listener.failed = !response.ok;
      return response.ok;
    } catch {
      if (!c.signal.aborted) listener.failed = true;
      return false;
    } finally {
      clearTimeout(timer);
      if (this.requests.get(target) === c) this.requests.delete(target);
    }
  }
  close() {
    for (const request of this.requests.values()) request.abort();
    this.requests.clear();
  }
}
