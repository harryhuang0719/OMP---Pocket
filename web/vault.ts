import { scoped } from "./sites.ts";
import { msg } from "./locale.ts";
import { storage } from "./storage.ts";
import { box, unbox } from "../src/channel.ts";
import type { Room } from "./ui.ts";
import { $, toast } from "./render.ts";

const prefix = scoped("pocket-note-v1") + ":";
const lifetime = 24 * 3600000;
type Note = { text: string; cursor?: number; until: number; tx?: string };
const stamp = (s: Room) =>
  s.info?.kind === "workspace"
    ? "work-" + s.info.short
    : s.info?.macKey
      ? "mac-" + s.info.macKey
      : "live-" + s.id;

export async function localKey(id = "draft-key-v1") {
  const prior = await storage<CryptoKey | undefined>("readonly", (s) => s.get(id));
  if (prior) return prior;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  try {
    await storage("readwrite", (s) => s.add(key, id));
    return key;
  } catch {
    const shared = await storage<CryptoKey | undefined>("readonly", (s) => s.get(id));
    if (shared) return shared;
    throw Error("vault");
  }
}

export function recovery(opts: {
  active: () => Room | undefined;
  input: HTMLTextAreaElement;
  put: (text: string, n: number) => void;
  lookup: (room: string, tx: string) => Promise<string>;
  // The offer of a saved draft has come or gone.
  changed?: () => void;
}) {
  let owner = "",
    generation = 0;
  let key: Promise<CryptoKey> | undefined;
  const writing = new Set<Promise<void>>();
  const revisions = new Map<string, number>();
  const checked = new Map<string, string>(); // For which room.
  const loading = new Map<string, Promise<void>>();
  const notes = new Map<string, Note>();
  let expandedReceipt: string | undefined;
  let on = true,
    warned = false;
  const toggle = $("saveDrafts"),
    bar = $("recover"),
    copy = $("recoverText"),
    use = $<HTMLButtonElement>("recoverUse");
  try {
    on = localStorage.getItem("pocket-local-drafts") !== "off";
  } catch {}
  function unavailable() {
    if (!warned) toast(msg("设备暂时无法保存草稿，请在关闭前复制文字。"));
    warned = true;
  }
  const slot = (r: Room, tx = false) => prefix + owner + ":" + stamp(r) + (tx ? ":pending" : ":draft");
  const can = (s: Room | undefined): s is Room => !!owner && on && !!s && !s.lab && s.access === "control";
  function remove(id: string) {
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
    notes.delete(id);
    try {
      localStorage.removeItem(id);
    } catch {}
  }
  function erase() {
    generation++;
    notes.clear();
    checked.clear();
    loading.clear();
    try {
      for (const id of Object.keys(localStorage)) if (id.startsWith(prefix)) localStorage.removeItem(id);
    } catch {}
  }
  function hideRecovery() {
    expandedReceipt = undefined;
    copy.textContent = "";
    bar.classList.remove("expanded");
    bar.hidden = true;
  }
  function paint() {
    offer();
    opts.changed?.();
  }
  function offer() {
    const r = opts.active();
    toggle.setAttribute("aria-checked", String(on));
    if (!can(r)) return hideRecovery();
    const pending = notes.get(slot(r, true)),
      draft = pending ?? notes.get(slot(r));
    if (!draft) return hideRecovery();
    if (draft.until <= Date.now()) {
      remove(slot(r, !!pending));
      return hideRecovery();
    }
    const expanded = !!pending?.tx && expandedReceipt === pending.tx;
    bar.classList.toggle("expanded", expanded);
    copy.textContent =
      (pending ? msg("待核对 · ") : msg("上次草稿 · ")) + (expanded ? draft.text : draft.text.slice(0, 58));
    use.textContent = pending ? msg("核对回执") : msg("恢复");
    use.disabled = !!opts.input.value && !pending;
    bar.hidden = false;
  }
  window.addEventListener("storage", (e) => {
    if (e.key !== "pocket-local-drafts") return;
    const next = e.newValue !== "off";
    if (next === on) return;
    on = next;
    if (!on) erase();
    document.dispatchEvent(new CustomEvent("pocket-draft-preference", { detail: on }));
    paint();
  });
  toggle.onclick = () => {
    on = !on;
    try {
      localStorage.setItem("pocket-local-drafts", on ? "on" : "off");
    } catch {}
    document.dispatchEvent(new CustomEvent("pocket-draft-preference", { detail: on }));
    if (!on) erase();
    else write(opts.active(), opts.input.value);
    paint();
    toast(on ? msg("草稿和批注在本机加密保留 24 小时") : msg("已关闭本机草稿和批注保存"));
  };
  function write(s: Room | undefined, text: string, tx?: string) {
    if (!can(s)) return;
    const id = slot(s, !!tx);
    if (!text.trim()) {
      if (!notes.has(id)) remove(id);
      return;
    }
    const note: Note = { text, tx, until: Date.now() + lifetime, cursor: opts.input.selectionStart };
    const rev = (revisions.get(id) ?? 0) + 1,
      gen = generation;
    revisions.set(id, rev);
    if (!tx) notes.delete(id);
    paint();
    const work = (key ??= localKey())
      .then((k) => box(k, { id, ...note }))
      .then((cipher) => {
        if (gen !== generation || revisions.get(id) !== rev) return;
        localStorage.setItem(id, JSON.stringify([note.until, cipher]));
      })
      .catch(unavailable);
    writing.add(work);
    void work.finally(() => writing.delete(work));
    return work;
  }
  async function load(s: Room, id: string) {
    const gen = generation,
      rev = revisions.get(id);
    try {
      const stored = localStorage.getItem(id);
      if (!stored) return;
      const [until, cipher] = JSON.parse(stored);
      if (until <= Date.now()) {
        remove(id);
        return;
      }
      const note = await unbox(await (key ??= localKey()), cipher);
      if (gen !== generation || rev !== revisions.get(id) || !can(s)) return;
      if (
        note.id !== id ||
        note.until !== until ||
        typeof note.text !== "string" ||
        note.text.length > 32000 ||
        (note.tx !== undefined && typeof note.tx !== "string")
      ) {
        remove(id);
        return;
      }
      if (note.tx && s.rows.some((row) => row.receipt === note.tx)) {
        remove(id);
        return;
      }
      notes.set(id, note);
      paint();
    } catch {
      unavailable();
    }
  }
  function acknowledge(s: Room, tx: string) {
    if (!can(s)) return;
    const id = slot(s, true),
      pending = notes.get(id);
    if (!pending || pending.tx === tx) {
      remove(id);
      paint();
    }
  }
  use.onclick = async () => {
    const r = opts.active();
    if (!can(r)) return;
    const pending = notes.get(slot(r, true));
    if (pending?.tx) {
      const tx = pending.tx;
      use.disabled = true;
      const status = await opts.lookup(r.id, tx).catch(() => "unknown");
      if (opts.active()?.id !== r.id || notes.get(slot(r, true)) !== pending) return;
      use.disabled = false;
      if (["observed", "queued", "sending", "requested"].includes(status)) {
        acknowledge(r, tx);
        toast(status === "observed" ? msg("已进入会话") : msg("Mac 已收到，请等待结果"));
        return;
      }
      if (status === "cancelled") {
        acknowledge(r, tx);
        toast(msg("这条指令已撤下"));
        return;
      }
      toast(msg("未能确认，请先核对记录。不会自动重发。"));
      expandedReceipt = tx;
      paint();
      return;
    }
    const id = slot(r),
      note = notes.get(id);
    if (!note || opts.input.value) return;
    notes.delete(id);
    opts.put(note.text, note.cursor ?? note.text.length);
    paint();
  };
  $("recoverDrop").onclick = () => {
    const r = opts.active();
    if (!can(r)) return;
    remove(slot(r, notes.has(slot(r, true))));
    paint();
  };
  return {
    sync(device: string | undefined, rooms: Room[]) {
      if (!device) return;
      if (device !== owner) {
        owner = device;
        generation++;
        checked.clear();
        loading.clear();
        notes.clear();
        try {
          for (const id of Object.keys(localStorage))
            if (id.startsWith(prefix)) {
              try {
                if (JSON.parse(localStorage.getItem(id)!)[0] <= Date.now()) remove(id);
              } catch {
                remove(id);
              }
            }
        } catch {}
      }
      if (!on) return;
      // A session that comes back is looked up again.
      const here = new Set(rooms.flatMap((s) => [slot(s), slot(s, true)]));
      for (const id of checked.keys()) if (!here.has(id)) checked.delete(id);
      for (const s of rooms)
        if (can(s)) {
          for (const id of [slot(s), slot(s, true)])
            if (checked.get(id) !== s.id) {
              checked.set(id, s.id);
              // What was typed last may still be on its way into the store.
              const rev = revisions.get(id);
              const pending = Promise.allSettled([...writing]).then(() =>
                revisions.get(id) === rev ? load(s, id) : undefined,
              );
              loading.set(id, pending);
              void pending.finally(() => {
                if (loading.get(id) === pending) loading.delete(id);
              });
            }
          const tx = notes.get(slot(s, true))?.tx;
          if (tx && s.rows.some((x) => x.receipt === tx)) acknowledge(s, tx);
        }
    },
    reserved(s: Room) {
      if (!can(s)) return false;
      // Don't replace an encrypted draft while its device key is still loading.
      return [slot(s), slot(s, true)].some(
        (id) => loading.has(id) || (notes.get(id)?.until ?? 0) > Date.now(),
      );
    },
    async safeToLeave() {
      await Promise.all([...writing]);
      return on && !warned;
    },
    uncertain(s: Room, tx: string, text: string) {
      if (!can(s)) return;
      notes.set(slot(s, true), { text, tx, until: Date.now() + lifetime });
      paint();
    },
    clear(s: Room | undefined) {
      if (can(s)) remove(slot(s));
      paint();
    },
    acknowledge,
    write,
    paint,
    erase,
    reset() {
      owner = "";
      generation++;
      checked.clear();
      loading.clear();
      notes.clear();
      hideRecovery();
    },
  };
}
