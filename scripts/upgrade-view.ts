import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { parseLine } from "../src/commands.ts";
import type { Desk } from "../src/desk.ts";
import { WORKSPACE_NOTICE } from "../src/workspace.ts";

// Optional, single-use upgrade receipt from the Mac operator. Normal launch,
// including login after reboot, never creates or opens a session. OMP owns the
// dialogue and any pending question. The receipt never stores a question,
// answer, user message or assistant text.
export async function restoreIdleView(root: string, desk: Desk) {
  const file = join(root, "upgrade-view.once");
  if (!existsSync(file)) return;
  const meta = lstatSync(file);
  if (
    !meta.isFile() ||
    meta.uid !== process.getuid?.() ||
    meta.nlink !== 1 ||
    meta.mode & 0o077 ||
    meta.size > 32768
  )
    throw Error("private upgrade receipt required");
  const encoded = readFileSync(file, "utf8");
  unlinkSync(file);
  if (Math.abs(Date.now() - meta.mtimeMs) > 90000) return;
  const plan = JSON.parse(encoded);
  if (!Array.isArray(plan) || plan.length > 12) throw Error("invalid receipt");
  for (const item of plan) {
    const key = item.short;
    let s;
    if (item.liveHost) {
      try {
        s = await desk.restoreGuest(key, item.liveHost);
      } catch {
        console.warn("A former native guest was unavailable; no history was opened.");
        continue;
      }
      // Native messages always come from the exact reattached OMP host.
      // Restore only local line metadata and receipts when every hash matches.
      if (!s.live || s.info?.kind !== "share" || s.info.macKey !== key || !item.contentHashes) continue;
      if (item.keepQuestion === true) {
        // A native OMP can replay an open ask just after its welcome snapshot.
        // Reattach only to the live host above. Never create a replacement
        // session, reconstruct a prompt or send anything on the user's behalf.
        for (let i = 0; i < 30 && s.live && !s.needsInput; i++) await Bun.sleep(40);
        const snap = s.snapshot();
        if (
          !s.live ||
          !snap.question ||
          snap.question.sent ||
          !snap.waiting ||
          snap.stream ||
          snap.pending ||
          snap.saved ||
          snap.stopping ||
          snap.background ||
          snap.notice
        )
          continue;
      } else if (s.busy) continue;
    } else {
      if (
        typeof key !== "string" ||
        !/^([a-f0-9]){8}$/.test(key) ||
        !desk.archive().some((a) => a.short === key && !a.active)
      )
        throw Error("unknown workspace");
      const cmd = await desk.command("", crypto.randomUUID(), "/resume " + key);
      s = cmd.select ? desk.bridge.sessions.get(cmd.select) : undefined;
      if (!s || !s.live || s.info?.short !== key || s.info.kind !== "workspace" || s.busy)
        throw Error("workspace unavailable");
    }
    // A resumed isolated workspace outside macOS ends with Pocket's own notice.
    // It is not part of the conversation the receipt describes.
    const shown = s.snapshot().rows;
    const rows = shown.filter((r) => !(r.role === "tool" && r.text === WORKSPACE_NOTICE));
    const hash = Array.isArray(item.contentHashes) ? item.contentHashes : [];
    if (
      rows.length !== hash.length ||
      !rows.every((r, i) => new Bun.CryptoHasher("sha256").update(r.text).digest("hex") === hash[i])
    )
      continue;
    if (
      !Array.isArray(item.meta) ||
      item.meta.length !== rows.length ||
      !item.meta.every(
        (m: any) =>
          ["phone", "assistant", "mac"].includes(m.role) &&
          Number.isSafeInteger(m.at) &&
          (m.receipt === undefined || (typeof m.receipt === "string" && /^[a-f0-9-]{36}$/.test(m.receipt))),
      )
    )
      continue;
    if (
      !Array.isArray(item.prefix) ||
      item.prefix.length % 2 ||
      !item.prefix.every(
        (r: any, i: number) =>
          Number.isSafeInteger(r.at) &&
          typeof r.text === "string" &&
          r.text.length <= 6000 &&
          (i % 2 === 0
            ? r.role === "command" && ["/context", "/tools", "/usage", "/session"].includes(r.text)
            : r.role === "output"),
      )
    )
      continue;
    // Commands are display-only, never dispatched. Interleaved tool and
    // command receipts are separate from the original OMP conversation.
    const extras = item.insertions ?? [];
    if (!Array.isArray(extras) || extras.length + rows.length + item.prefix.length > 60) continue;
    const out = rows.map((r, i) => ({
      ...r,
      role: item.meta[i].role,
      at: item.meta[i].at,
      receipt: item.meta[i].receipt,
    }));
    let previous = -1,
      valid = true;
    for (const line of extras) {
      if (
        !Number.isSafeInteger(line.position) ||
        line.position <= previous ||
        line.position > out.length ||
        !Number.isSafeInteger(line.at) ||
        typeof line.text !== "string" ||
        line.text.length > 6000 ||
        !["command", "output", "tool", "error"].includes(line.role) ||
        (line.role === "command" && !parseLine(line.text)?.spec)
      ) {
        valid = false;
        break;
      }
      out.splice(line.position, 0, line);
      previous = line.position;
    }
    if (!valid) continue;
    if (item.liveHost && item.keepQuestion === true) s.restoreProgress(item.progress);
    s.clearLines(true);
    for (const q of [...item.prefix, ...out])
      s.append(q.role, q.text, q.role === "phone" ? q.receipt : undefined, q.at);
    if (rows.length !== shown.length) s.append("tool", WORKSPACE_NOTICE);
  }
}
