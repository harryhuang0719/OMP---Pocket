import { call, enterTrial, Ended, type Keys, newIdentity } from "../src/channel.ts";
import { storage } from "./storage.ts";
import { activeSite, peers, scoped } from "./sites.ts";
import type { HostBoard } from "../src/work-items.ts";
export const daily = !!document.querySelector('meta[name="omp-terminal"]');
const slot = daily ? "pocket-daily-slot" : "pocket-slot",
  deviceSlot = "device-ec-v3",
  resumeSlot = "resume-v2";
export const readIdentity = (site = activeSite) =>
  storage<CryptoKeyPair | undefined>("readonly", (s) => s.get(deviceSlot), site);
export async function enrollIdentity() {
  const previous = await readIdentity();
  if (previous) return previous;
  const candidate = await newIdentity();
  try {
    await storage("readwrite", (s) => s.add(candidate, deviceSlot));
  } catch {
    const shared = await readIdentity();
    if (shared) return shared;
  }
  const confirmed = await readIdentity();
  if (!confirmed) throw Error("device storage unavailable");
  return confirmed;
}
export function sessionSlot(site = activeSite) {
  try {
    const id = sessionStorage.getItem(scoped(slot, site));
    return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}
// The computer tells pages apart by their channel, so two windows never use the same one.
let release = () => {},
  waits: AbortController | undefined;
function holds(k: Keys, only = false) {
  waits?.abort();
  waits = new AbortController();
  const options = only ? { ifAvailable: true } : { signal: waits.signal };
  return new Promise<boolean>((resolve) => {
    if (!navigator.locks || !k.kid) return resolve(false);
    void navigator.locks
      .request("pocket-channel-" + k.kid, options, (lock) => {
        resolve(!!lock);
        if (!lock) return;
        release();
        return new Promise<void>((done) => (release = done));
      })
      .catch(() => resolve(false));
  });
}
export async function save(k: Keys, site = activeSite) {
  if ((k.peer || "") !== site) throw Error("wrong host");
  const id = crypto.randomUUID(),
    prev = sessionSlot(site);
  await storage(
    "readwrite",
    (s) => {
      if (prev) s.delete(prev);
      if (daily && k.device && k.kid)
        s.put({ kid: k.kid, device: k.device, expires: k.expires, slot: id }, resumeSlot);
      return s.put(k, id);
    },
    site,
  );
  sessionStorage.setItem(scoped(slot, site), id);
  if (site === activeSite) void holds(k);
}
export async function restore(site = activeSite): Promise<Keys | null> {
  const id = sessionSlot(site);
  const k = id && (await storage<Keys | undefined>("readonly", (s) => s.get(id), site));
  if (!k || (k.peer || "") !== site) return null;
  if (site === activeSite) void holds(k);
  return k;
}
export async function forget(site = activeSite) {
  const id = sessionSlot(site);
  sessionStorage.removeItem(scoped(slot, site));
  if (id)
    await storage(
      "readwrite",
      (s) => {
        // A superseded tab must not erase a newer tab's trusted resume slot.
        const current = s.get(resumeSlot);
        current.onsuccess = () => {
          if (current.result?.slot === id) s.delete(resumeSlot);
        };
        return s.delete(id);
      },
      site,
    );
}
// The channel this device had last, for as long as it lasts. The computer is not asked: it refuses the
// first request if it does not know the channel any more.
export async function adopt(site = activeSite) {
  const last = await storage<{ slot?: string; kid: string; device: string } | undefined>(
    "readonly",
    (s) => s.get(resumeSlot),
    site,
  );
  const id = last?.slot,
    k = id && (await storage<Keys | undefined>("readonly", (s) => s.get(id), site));
  if (!k || (k.peer || "") !== site || Date.now() >= k.expires) return;
  if (k.kid !== last.kid || k.device !== last.device || !(await holds(k, true))) return;
  sessionStorage.setItem(scoped(slot, site), id);
  return k;
}
export async function passive(site: string) {
  if (site !== "" && !peers.some((x) => x.origin === site)) return;
  const key = await readIdentity(site);
  if (!key) return;
  const last = await storage<{ kid: string; device: string } | undefined>(
    "readonly",
    (s) => s.get(resumeSlot),
    site,
  );
  if (!last?.kid || !last.device) return;
  const next = await enterTrial("", AbortSignal.timeout(7500), key, last.kid, site || undefined);
  if (next.device !== last.device) return;
  await save(next, site);
  return next;
}
// A passive board read never initiates pairing, changes control, or sends
// presence for another computer. Only a full, deliberate switch can do so.
export async function readBoard(site: string): Promise<HostBoard | undefined> {
  if (site === activeSite || (site !== "" && !peers.some((s) => s.origin === site))) throw Error("site");
  const fetchBoard = (k: Keys) => call(k, { op: "board" }, AbortSignal.timeout(6000));
  // Use an existing signed channel even after a cold launch. A background
  // refresh must never renew a ticket, claim control, or displace a live tab.
  const last = await storage<{ slot?: string; kid: string; device: string } | undefined>(
    "readonly",
    (s) => s.get(resumeSlot),
    site,
  );
  const k = last?.slot
    ? await storage<Keys | undefined>("readonly", (s) => s.get(last.slot!), site)
    : await restore(site);
  if (
    !k ||
    (k.peer || "") !== site ||
    Date.now() >= k.expires ||
    (last && (k.kid !== last.kid || k.device !== last.device))
  )
    return;
  try {
    return await fetchBoard(k);
  } catch (e) {
    if (!(e instanceof Ended)) throw e;
  }
}
