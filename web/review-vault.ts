import { localKey } from "./vault.ts";
import { storage } from "./storage.ts";
import { maxNotes, roundLimit, type ReviewData } from "./review-model.ts";

const life = 24 * 3600 * 1000,
  prefix = "review-v1:",
  limit = 16 * 1024 * 1024;
const utf8 = new TextEncoder();
type Envelope = { revision: string; until: number; iv: Uint8Array; body: ArrayBuffer };
type State = { version?: string; writing?: Promise<void>; next: number };
export function draftPreference() {
  try {
    return localStorage.getItem("pocket-local-drafts") !== "off";
  } catch {
    return true;
  }
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function pinOk(pin: ReviewData["notes"][number]) {
  return (
    !!pin &&
    typeof pin.text === "string" &&
    pin.text.length <= 600 &&
    typeof pin.mark?.where === "string" &&
    Number.isSafeInteger(pin.place?.index) &&
    uuid.test(pin.id) &&
    typeof pin.file?.key === "string" &&
    typeof pin.file?.name === "string" &&
    typeof pin.file.folder === "string"
  );
}
export function sanitizeReview(data: ReviewData): ReviewData {
  const { notes, rounds, attempt, message, editor } = data;
  const badMessage = (x?: string) => x !== undefined && typeof x !== "string";
  if (
    !Array.isArray(notes) ||
    notes.length > maxNotes ||
    !notes.every(pinOk) ||
    !Array.isArray(rounds) ||
    rounds.length > roundLimit ||
    badMessage(message) ||
    rounds.some(
      (r) =>
        !r ||
        !Array.isArray(r.notes) ||
        !r.notes.length ||
        r.notes.length > maxNotes ||
        !r.notes.every(pinOk) ||
        !uuid.test(r.link) ||
        !Number.isSafeInteger(r.at) ||
        !Number.isInteger(r.index) ||
        r.index < 0 ||
        r.index >= r.notes.length ||
        badMessage(r.draft) ||
        badMessage(r.staleDraft),
    ) ||
    (editor &&
      (!editor.source?.file ||
        !editor.source.mark ||
        typeof editor.text !== "string" ||
        editor.text.length > 600 ||
        (editor.id && !notes.some((n) => n.id === editor.id)))) ||
    (attempt &&
      (!uuid.test(attempt.tx) ||
        !uuid.test(attempt.link) ||
        attempt.link === attempt.tx ||
        (attempt.from ? !rounds.some((r) => r.link === attempt.from) : !notes.length)))
  )
    throw Error("invalid review");
  // Restrict hydration to review content. Live control, scope and pending
  // state always come from this authenticated connection.
  return { notes, rounds, attempt, message, editor };
}
const range = () => IDBKeyRange.bound(prefix, prefix + "\uffff");
function aad(slot: string, revision: string, until: number) {
  return utf8.encode(JSON.stringify([slot, revision, until]));
}

// One ciphertext per Mac-issued device/session scope, with no plaintext file
// names, opinions, pages or session ids in the index. Never store a delivery.
export class ReviewVault {
  private active: boolean;
  private conflicts = new Set<string>();
  private key?: Promise<CryptoKey>;
  private states = new Map<string, State>();
  private clearing?: Promise<unknown>;
  constructor(
    private warn: (conflict: boolean) => void,
    private demo = false,
  ) {
    this.active = !demo && draftPreference();
    if (this.active) void this.sweep().catch(() => {});
    else if (!demo) this.preference(false);
  }
  async flush() {
    await Promise.all([...this.states.values()].map((x) => x.writing));
  }
  get enabled() {
    return this.active;
  }
  conflicted(id: string) {
    return this.conflicts.has(id);
  }
  private secret() {
    return (this.key ??= localKey("review-key-v1").catch((e) => {
      this.key = undefined;
      throw e;
    }));
  }
  private slot(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error("scope");
    return prefix + id;
  }
  preference(on: boolean) {
    if (this.demo) return;
    this.active = on;
    this.states.clear();
    this.conflicts.clear();
    if (!on) {
      this.clearing = storage("readwrite", (s) => s.delete(range())).catch(() => this.warn(false));
    }
  }
  private async sweep() {
    await storage("readwrite", (s) => {
      const req = s.openCursor(range());
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        if (!Number.isSafeInteger(c.value?.until) || c.value.until <= Date.now()) c.delete();
        c.continue();
      };
      return req;
    });
  }
  async load(id: string) {
    if (!this.active || !id) return;
    const slot = this.slot(id),
      state: State = { next: 0 };
    const old = this.states.get(id);
    if (old?.writing) await old.writing;
    if (!this.active) return;
    this.states.set(id, state);
    this.conflicts.delete(id);
    try {
      await this.clearing;
      const entry = await storage<Envelope | undefined>("readonly", (s) => s.get(slot));
      if (!entry || this.states.get(id) !== state || state.next) return;
      state.version = entry.revision;
      if (
        !Number.isSafeInteger(entry.until) ||
        entry.until <= Date.now() ||
        entry.until > Date.now() + life + 60000
      ) {
        await this.erase(id);
        return;
      }
      if (
        !(entry.iv instanceof Uint8Array) ||
        entry.iv.byteLength !== 12 ||
        !(entry.body instanceof ArrayBuffer) ||
        entry.body.byteLength > limit + 16
      )
        throw Error("invalid");
      const data = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: new Uint8Array(entry.iv),
          additionalData: aad(slot, entry.revision, entry.until),
        },
        await this.secret(),
        entry.body,
      );
      if (!this.active || this.states.get(id) !== state || state.next) return;
      const value = sanitizeReview(JSON.parse(new TextDecoder().decode(data)));
      return { value, until: entry.until };
    } catch {
      this.warn(false);
    }
  }
  erase(id: string) {
    return this.write(id, undefined);
  }
  write(id: string, value: ReviewData | undefined, until = Date.now() + life) {
    if (!this.active || !id) return Promise.resolve();
    const slot = this.slot(id);
    let state = this.states.get(id);
    if (!state) this.states.set(id, (state = { next: 0 }));
    const held = state;
    const turn = ++held.next;
    let conflict = false;
    const valid = () => this.active && held === this.states.get(id) && held.next === turn;
    const work = async () => {
      if (!valid()) return;
      await this.clearing;
      const revision = crypto.randomUUID();
      let entry: Envelope | undefined;
      if (value) {
        const bytes = utf8.encode(JSON.stringify(sanitizeReview(value)));
        if (bytes.length > limit) throw Error("size");
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const body = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad(slot, revision, until) },
          await this.secret(),
          bytes,
        );
        entry = { iv, body, revision, until };
      }
      if (!valid()) return;
      let done = false;
      await storage("readwrite", (store) => {
        const q = store.get(slot);
        q.onsuccess = () => {
          if (!valid()) return;
          // A stale tab must not overwrite a newer tab's draft or deletion.
          if (held.version !== q.result?.revision && q.result?.until > Date.now()) {
            conflict = true;
            return;
          }
          if (!q.result && held.version) {
            conflict = true;
            return;
          }
          if (entry) store.put(entry, slot);
          else store.delete(slot);
          done = true;
        };
        return q;
      });
      if (done) held.version = entry?.revision;
      if (conflict) {
        this.conflicts.add(id);
        throw Error("newer tab");
      }
    };
    held.writing = (held.writing ?? Promise.resolve()).then(work).catch(() => {
      if (valid()) this.warn(conflict);
    });
    return held.writing;
  }
}
