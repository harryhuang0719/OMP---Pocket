// A held message has not crossed the OMP boundary. Once dispatched it can
// no longer be edited or moved. A revision binds controls to the exact list.
export const maxHeld = 10;
export type Held = { id: string; text: string; at: number; action: "followUp"; status: "queued" };
export type Pause = "manual" | "stopped" | "failed" | "uncertain" | "takeover";
export type QueueView = { revision: number; paused?: Pause; items: Held[] };
export type QueueEdit =
  | { kind: "pause" | "resume" | "clear" }
  | { kind: "up" | "down" | "remove"; id: string }
  | { kind: "replace"; id: string; text: string };

export function validQueueEdit(input: unknown): input is QueueEdit {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const d = input as Record<string, unknown>,
    keys = Object.keys(d).sort().join(",");
  if (typeof d.kind !== "string") return false;
  if (["pause", "resume", "clear"].includes(d.kind)) return keys === "kind";
  if (typeof d.id !== "string" || !/^[a-f0-9-]{36}$/i.test(d.id)) return false;
  if (["up", "down", "remove"].includes(d.kind)) return keys === "id,kind";
  return (
    d.kind === "replace" &&
    keys === "id,kind,text" &&
    typeof d.text === "string" &&
    d.text.trim().length > 0 &&
    d.text.length <= 2000 &&
    !/^\s*[/／]/u.test(d.text) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(d.text)
  );
}

// Edits never start work. The server separately checks authority, the active
// room, text policy, foreground tool state and receipts before continuing.
export function applyQueueEdit(view: QueueView, edit: QueueEdit): QueueView | undefined {
  if (!view.items.length || !validQueueEdit(edit)) return;
  const items = view.items.slice();
  let paused = view.paused;
  if ("id" in edit) {
    const i = items.findIndex((x) => x.id === edit.id);
    if (i < 0) return;
    if (edit.kind === "replace") {
      const text = edit.text.trim();
      if (items.some((r, j) => i !== j && r.text === text)) return;
      items[i] = { ...items[i], text, id: crypto.randomUUID() };
    } else if (edit.kind === "remove") items.splice(i, 1);
    else {
      const j = i + (edit.kind === "up" ? -1 : 1);
      if (j < 0 || j >= items.length) return;
      [items[i], items[j]] = [items[j], items[i]];
    }
  } else if (edit.kind === "pause") {
    if (paused) return;
    paused = "manual";
  } else if (edit.kind === "resume") {
    if (!paused) return;
    paused = undefined;
  } else items.length = 0;
  return { items, revision: view.revision + 1, ...(paused && items.length ? { paused } : {}) };
}
