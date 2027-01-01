// The phone's side of an alert: it opens the encrypted body and web/notify.js shows it.
import { expect } from "bun:test";
import { createDecipheriv, createHmac, type createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

// What the phone does with an aes128gcm body (RFC 8188 and RFC 8291).
export function unseal(body: Buffer, pair: ReturnType<typeof createECDH>, auth: Buffer) {
  const mac = (key: Buffer, ...parts: (string | Buffer)[]) =>
    parts.reduce((h, p) => h.update(p), createHmac("sha256", key)).digest();
  const one = Buffer.from([1]),
    salt = body.subarray(0, 16),
    from = body.subarray(21, 21 + body[20]),
    data = body.subarray(21 + body[20]);
  const ikm = mac(mac(auth, pair.computeSecret(from)), "WebPush: info\0", pair.getPublicKey(), from, one);
  const prk = mac(salt, ikm);
  const open = createDecipheriv(
    "aes-128-gcm",
    mac(prk, "Content-Encoding: aes128gcm\0", one).subarray(0, 16),
    mac(prk, "Content-Encoding: nonce\0", one).subarray(0, 12),
  );
  open.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([open.update(data.subarray(0, -16)), open.final()]).toString();
  return plain.slice(0, plain.lastIndexOf("\u0002"));
}

// web/notify.js on a phone. Like iOS: a tag finds notifications but never replaces one.
export type Card = {
  title: string;
  body: string;
  tag: string;
  silent?: boolean;
  renotify: boolean;
  timestamp: number;
  data: { room: string; at: number; main?: number };
  close(): void;
};
// `script`: the worker of another version.
export function worker(script = readFileSync(join(import.meta.dir, "../web/notify.js"), "utf8")) {
  const handlers: Record<string, (e: any) => void> = {};
  const w = {
    handlers,
    pref: { language: "zh-CN", selected: "system" },
    events: [] as Card[],
    shown: [] as Card[],
    destinations: [] as string[],
    posts: [] as unknown[],
    // A page of Pocket is open.
    active: false,
    async invoke(name: string, fields: object) {
      let result: Promise<unknown> | undefined;
      handlers[name]({ ...fields, waitUntil: (p: Promise<unknown>) => (result = p) });
      await result;
    },
    async push(data: object) {
      await w.invoke("push", { data: { json: () => data } });
      return w.events.at(-1)!;
    },
    tap: (data: object) => w.invoke("notificationclick", { notification: { close() {}, data } }),
  };
  const win = {
    url: "https://pocket.example.org/",
    async focus() {
      w.active = true;
    },
    postMessage(data: unknown) {
      w.posts.push(data);
    },
  };
  runInNewContext(script, {
    URL,
    Date,
    setTimeout,
    clearTimeout,
    self: {
      navigator: w.pref,
      indexedDB: {
        open(name: string) {
          expect(name).toBe("omp-pocket-local");
          const open: any = {
            result: {
              close() {},
              transaction(store: string, mode: string) {
                expect([store, mode]).toEqual(["keys", "readonly"]);
                return {
                  objectStore: () => ({
                    get: (key: string) => {
                      expect(key).toBe("pocket-language-v1");
                      const request: any = { result: w.pref.selected };
                      queueMicrotask(() => request.onsuccess());
                      return request;
                    },
                  }),
                };
              },
            },
          };
          queueMicrotask(() => open.onsuccess());
          return open;
        },
      },
      addEventListener(name: string, fn: (e: any) => void) {
        handlers[name] = fn;
      },
      location: { origin: "https://pocket.example.org" },
      registration: {
        async showNotification(title: string, body: any) {
          const entry: Card = { title, ...body, close: () => (w.shown = w.shown.filter((n) => n !== entry)) };
          w.events.push(entry);
          w.shown.push(entry);
        },
        getNotifications: async ({ tag }: { tag: string }) => w.shown.filter((n) => n.tag === tag),
      },
      clients: {
        async matchAll() {
          return w.active ? [win] : [];
        },
        async openWindow(url: string) {
          w.destinations.push(url);
        },
      },
    },
  });
  return w;
}
