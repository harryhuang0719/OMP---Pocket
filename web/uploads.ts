import { msg } from "./locale.ts";
import { canDecode } from "./pixels.ts";
import { $, el, glyph, toast } from "./render.ts";
import { singleLimit, batchLimit, countLimit, blockSize, bulkSize, isPhoto } from "../src/transfer.ts";
import type { Room, Send } from "./ui.ts";
import type { CmdReply } from "../src/commands.ts";
import type { MaterialDraft } from "../src/material-types.ts";
type Attachment = File | MaterialDraft;
type Task = { retrying?: boolean; stopped: boolean; final: boolean; progress: number };
const size = (n: number) =>
  n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + " MB" : Math.ceil(n / 1024) + " KB";
export const base64 = (block: Uint8Array) => {
  let str = "";
  for (let i = 0; i < block.length; i += 8192) str += String.fromCharCode(...block.subarray(i, i + 8192));
  return btoa(str);
};
export const sha = async (b: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
export function attachments(o: {
  current: () => Room | undefined;
  enabled: () => boolean;
  change: () => void;
  resume?: (room: string, ids: string[]) => Promise<{ offsets: number[] }> | undefined;
  send: (q: Send) => Promise<CmdReply | void>;
}) {
  const draft = new Map<string, Attachment[]>(),
    jobs = new Map<string, Task>();
  const picker = $<HTMLInputElement>("filePicker"),
    button = $<HTMLButtonElement>("pickAttachment"),
    bar = $("fileDraft"),
    items = $("fileChips"),
    progress = $("uploadStatus"),
    abort = $<HTMLButtonElement>("abortUpload");
  const paused = new Map<
    string,
    { files: Attachment[]; ids: string[]; tx: string; uncertain?: boolean; text?: string }
  >();
  const thumbs = new Set<string>();
  async function thumbnail(chip: HTMLButtonElement, f: File, batch: Attachment[]) {
    try {
      if (
        !isPhoto(f.name) ||
        !/\.(?:jpg|jpeg|png|webp|avif|heic|heif)$/i.test(f.name) ||
        !(await canDecode(f)) ||
        last !== batch ||
        !items.contains(chip)
      )
        return;
      const thumb = el("img", "chip-photo");
      thumb.alt = "";
      thumb.decoding = "async";
      const url = URL.createObjectURL(f);
      thumbs.add(url);
      thumb.onload = () => {
        if (last === batch && items.contains(chip)) chip.firstElementChild?.replaceWith(thumb);
      };
      thumb.onerror = () => {
        if (thumbs.delete(url)) URL.revokeObjectURL(url);
      };
      thumb.src = url;
    } catch {
      /* The file icon is also the fallback for unsupported image types. */
    }
  }
  let last: Attachment[] | undefined,
    recipient = "";
  const allowed = (s: Room | undefined) => !!s && !s.lab && s.access === "control" && o.enabled();
  function stageLocal(files: File[], id: string) {
    const s = o.current();
    if (!s || id !== s.id || !allowed(s)) return msg("会话已变，请在目标会话重新选择附件。");
    if (jobs.has(id)) return msg("正在上传，请稍后。");
    if (!files.length) return;
    if (draft.get(id)?.some((f) => !("arrayBuffer" in f))) return msg("请先发送或移除已选项目材料。");
    const all = [...(draft.get(id) ?? []), ...files];
    if (all.length > countLimit) return msg("每次最多选择 4 个文件");
    if (all.some((f) => !f.size || f.size > singleLimit)) return msg("请选择非空文件，单个最多 16 MB");
    if (all.reduce((n, f) => n + f.size, 0) > batchLimit) return msg("单次附件合计最多 24 MB");
    if (
      all.some(
        (f) =>
          !f.name ||
          f.name.startsWith(".") ||
          /[\/\\\x00-\x1f\x7f]/.test(f.name) ||
          new TextEncoder().encode(f.name).length > 206,
      )
    )
      return msg("请换用简短、非隐藏的文件名。");
    discard(id);
    draft.set(id, all);
    o.change();
  }
  function add(files: File[], id: string) {
    const error = stageLocal(files, id);
    if (error) toast(error);
  }
  button.onclick = () => {
    const s = o.current();
    if (!s || !allowed(s)) return;
    recipient = s.id;
    picker.value = "";
    picker.click();
  };
  picker.onchange = () => {
    const files = Array.from(picker.files ?? []);
    picker.value = "";
    add(files, recipient);
  };
  $("input").addEventListener("paste", (e) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    add(files, o.current()?.id || "");
  });
  $("workspace").addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
  $("workspace").addEventListener("drop", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    add(Array.from(e.dataTransfer.files), o.current()?.id || "");
  });
  function show() {
    const s = o.current(),
      id = s?.id ?? "",
      files = draft.get(id),
      job = jobs.get(id);
    button.hidden = !allowed(s);
    button.disabled = !!job;
    bar.hidden = !files?.length;
    if (last !== files) {
      for (const url of thumbs) URL.revokeObjectURL(url);
      thumbs.clear();
      last = files;
      items.replaceChildren();
      files?.forEach((f, i) => {
        const saved = !("arrayBuffer" in f);
        const label = saved ? [f.name, f.badge, f.source].join(" · ") : f.name;
        const chip = el("button", "file-chip");
        chip.type = "button";
        chip.title = label;
        chip.setAttribute("aria-label", msg("移除 ") + label);
        chip.append(
          glyph(isPhoto(f.name) ? "photo" : "documents"),
          el("span", "", f.name),
          el("small", saved ? "mat-chip-version" : "", saved ? f.badge + " · " + size(f.size) : size(f.size)),
          glyph("x"),
        );
        chip.onclick = () => {
          if (jobs.has(id) || o.current()?.id !== id) return;
          discard(id);
          const updated = files.filter((_, idx) => idx !== i);
          if (updated.length) draft.set(id, updated);
          else draft.delete(id);
          o.change();
        };
        items.append(chip);
        if (!saved) void thumbnail(chip, f, files);
      });
      items.scrollLeft = 0;
    }
    for (const child of items.querySelectorAll("button")) child.disabled = !!job;
    progress.hidden = !job;
    abort.hidden = !job || !!job.final;
    if (job)
      progress.textContent = job.stopped
        ? msg("正在取消")
        : job.final
          ? msg("发送中")
          : (job.retrying ? msg("续传中 ") : "") + job.progress + "%";
  }
  abort.onclick = () => {
    const job = jobs.get(o.current()?.id || "");
    if (job && !job.final) {
      job.stopped = true;
      show();
    }
  };
  function discard(id: string) {
    const prev = paused.get(id);
    paused.delete(id);
    if (prev && !prev.uncertain && prev.files[0] instanceof File)
      void o.send({ op: "discard", room: id, ids: prev.ids }).catch(() => {});
  }
  function drop(id: string) {
    const job = jobs.get(id);
    if (job) job.stopped = true;
    discard(id);
    draft.delete(id);
  }
  async function post(id: string, text: string, tx: string, original = text) {
    const files = draft.get(id);
    if (!files?.length || jobs.has(id)) throw Error("upload");
    let prior = paused.get(id);
    if (prior?.uncertain) throw Error("checkFile");
    if (!prior || prior.files !== files) {
      prior = { files, ids: files.map(() => crypto.randomUUID()), tx };
      paused.set(id, prior);
    }
    const job: Task = { stopped: false, final: false, progress: 0 };
    jobs.set(id, job);
    show();
    const { ids } = prior;
    const check = () => {
      if (job.stopped || draft.get(id) !== files) throw Error("cancelUpload");
    };
    const total = files.reduce((n, f) => n + f.size, 0);
    let sent = 0;
    try {
      const first = files[0];
      if (!("arrayBuffer" in first)) {
        if (
          !files.every(
            (f) =>
              !("arrayBuffer" in f) &&
              f.project === first.project &&
              f.epoch === first.epoch &&
              f.revision === first.revision,
          )
        )
          throw Error("materialsChanged");
        job.final = true;
        prior.text = original;
        show();
        const res = await o.send({
          op: "send",
          room: id,
          tx: prior.tx,
          action: "followUp",
          text,
          epoch: first.epoch,
          materials: {
            project: first.project,
            revision: first.revision,
            ids: (files as MaterialDraft[]).map((x) => x.id),
          },
        });
        if (!res || res.status === "unknown") throw Error("uncertain");
        draft.delete(id);
        paused.delete(id);
        return res;
      }
      const resuming = o.resume?.(id, ids);
      const offsets = resuming ? (await resuming).offsets : files.map(() => 0);
      const step = resuming ? bulkSize : blockSize;
      for (const [n, f] of files.entries()) {
        check();
        let pos = offsets[n];
        if (!Number.isSafeInteger(pos) || pos < 0 || pos > f.size || (pos !== f.size && pos % step !== 0))
          throw Error("upload");
        sent += pos;
        if (pos === f.size) continue;
        if (!("arrayBuffer" in f)) throw Error("upload");
        const data = await f.arrayBuffer(),
          hash = await sha(data),
          key = ids[n];
        for (; pos < f.size; pos += step) {
          check();
          const bytes = new Uint8Array(data, pos, Math.min(step, f.size - pos)),
            start = performance.now();
          for (let attempt = 0; ; attempt++) {
            check();
            try {
              const res = await o.send({
                op: "upload",
                room: id,
                id: key,
                name: f.name,
                size: f.size,
                offset: pos,
                hash,
                data: resuming ? bytes : base64(bytes),
              });
              if (res?.offset !== pos + bytes.length) throw Error("upload");
              break;
            } catch (e) {
              if (!resuming || !(e instanceof Error) || e.message !== "uncertain" || attempt >= 4) throw e;
              // The same file id, offset, hash and exact bytes are safe to replay. Never replay the final prompt.
              job.retrying = true;
              show();
              await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
            }
          }
          job.retrying = false;
          sent += bytes.length;
          job.progress = Math.floor((sent / total) * 100);
          show();
          const delay = 35 - (performance.now() - start);
          if (delay > 0 && sent < total) await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      check();
      job.final = true;
      prior.text = original;
      show();
      const res = await o.send({ op: "send", action: "followUp", room: id, text, tx: prior.tx, files: ids });
      if (!res || res.status === "unknown") throw Error("uncertain");
      draft.delete(id);
      paused.delete(id);
      return res;
    } catch (e) {
      if (e instanceof Error && e.message === "uncertain" && !job.stopped) {
        if (job.final) prior.uncertain = true;
        throw Error(job.final ? "checkFile" : "resumeUpload");
      }
      discard(id);
      throw e;
    } finally {
      jobs.delete(id);
      show();
    }
  }
  return {
    show,
    post,
    drop,
    stageDiagram(id: string, file: File) {
      // A question must not cancel or restart a previous transfer.
      if (paused.has(id)) return msg("请先处理上次未完成的附件发送。");
      return stageLocal([file], id);
    },
    stage(id: string, items: MaterialDraft[]) {
      if (!items.length || draft.has(id) || jobs.has(id)) throw Error("fileDraft");
      draft.set(id, items);
      o.change();
    },
    clearSaved() {
      for (const [id, batch] of draft) if (batch.some((f) => !("arrayBuffer" in f))) drop(id);
    },
    delivered(r: Room) {
      const t = paused.get(r.id);
      if (!t?.uncertain || !r.rows.some((x) => x.receipt === t.tx)) return;
      paused.delete(r.id);
      draft.delete(r.id);
      return t.text;
    },
    has: (id: string) => !!draft.get(id)?.length,
    any: () => !!draft.size,
    busy: (id: string) => jobs.has(id),
    reset() {
      for (const id of draft.keys()) drop(id);
      recipient = "";
      picker.value = "";
      show();
    },
  };
}
