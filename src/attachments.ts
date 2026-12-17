import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImageContent } from "@oh-my-pi/pi-wire";
import { Fault, requireThat, type Session, type Action } from "./session.ts";
import { privateFolder } from "./workspace.ts";
import { blockSize, bulkSize, batchLimit, countLimit, singleLimit, isPhoto, type Piece } from "./transfer.ts";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Draft = {
  room: string;
  name: string;
  hash: string;
  size: number;
  used: number;
  block: number;
  expires: number;
  bytes: Buffer;
};
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
function safeName(n: string) {
  requireThat(
    typeof n === "string" &&
      n.length > 0 &&
      n.length <= 255 &&
      !/[\x00-\x1f\x7f/\\]/.test(n) &&
      !n.startsWith("."),
    400,
    "filename",
  );
  const name = n
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N} ._()-]/gu, "_")
    .trim();
  requireThat(!!name && !name.startsWith(".") && Buffer.byteLength(name) <= 206, 400, "filename");
  return name;
}
function writable(s: Session) {
  requireThat(s.live && !s.ended, 410, "closed");
  requireThat(
    s.access === "control" && !!s.info && !s.lab && ["share", "workspace"].includes(s.info.kind),
    403,
    "view",
  );
}
async function imageForModel(blob: Draft): Promise<ImageContent> {
  // Decode only an explicitly submitted photo. Use a separate private staging
  // directory so neither a project nor a tool can replace the input pathname.
  const d = mkdtempSync(join(tmpdir(), "pocket-image-"));
  const input = join(d, "photo." + blob.name.split(".").at(-1)),
    out = join(d, "preview.jpg");
  try {
    writeFileSync(input, blob.bytes, { flag: "wx", mode: 0o600 });
    for (const size of [1600, 1080, 768]) {
      const job = Bun.spawn(
        [
          "/usr/bin/sips",
          "--resampleHeightWidthMax",
          String(size),
          "--setProperty",
          "format",
          "jpeg",
          "--setProperty",
          "formatOptions",
          "80",
          input,
          "--out",
          out,
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 7500 },
      );
      if ((await job.exited) !== 0) throw new Fault(400, "image");
      const st = lstatSync(out);
      if (st.isFile() && st.nlink === 1 && st.size > 0 && st.size < 650 * 1024) {
        const image = readFileSync(out);
        if (image[0] === 255 && image[1] === 216)
          return { type: "image", mimeType: "image/jpeg", data: image.toString("base64") };
      }
      unlinkSync(out);
    }
    throw new Fault(400, "image");
  } finally {
    for (const name of [input, out])
      try {
        unlinkSync(name);
      } catch {}
    try {
      rmdirSync(d);
    } catch {}
  }
}
export class Attachments {
  private pieces = new Map<string, Draft>();
  private committing = new Set<string>();
  private receipts = new Map<string, { digest: string; promise: Promise<{ status: string }> }>();
  private generation = 0;
  private accepted = 0;
  constructor(private root: { work: string; data: string }) {}
  protected(room: string) {
    return this.committing.has(room) || [...this.pieces.values()].some((v) => v.room === room);
  }
  clear() {
    this.generation++;
    this.pieces.clear();
    this.receipts.clear();
    this.accepted = 0;
  }
  clean(valid: (room: string) => boolean) {
    for (const [id, item] of this.pieces)
      if (!this.committing.has(item.room) && (!valid(item.room) || item.expires < Date.now()))
        this.pieces.delete(id);
  }
  discard(room: string, ids: string[]) {
    requireThat(typeof room === "string" && Array.isArray(ids) && ids.length <= countLimit, 400, "format");
    if (!this.committing.has(room))
      for (const id of ids) if (this.pieces.get(id)?.room === room) this.pieces.delete(id);
    return { status: "discarded" };
  }
  resume(s: Session, ids: string[]) {
    writable(s);
    requireThat(
      Array.isArray(ids) &&
        ids.length <= countLimit &&
        ids.every((i) => typeof i === "string" && uuid.test(i)),
      400,
      "format",
    );
    return {
      offsets: ids.map((id) => {
        const part = this.pieces.get(id);
        return part?.room === s.id ? part.used : 0;
      }),
    };
  }
  piece(s: Session, p: Piece) {
    const binary = p.data instanceof Uint8Array;
    const block = binary ? bulkSize : blockSize;
    writable(s);
    requireThat(s.id === p.room && !this.committing.has(p.room), 409, "busy");
    requireThat(
      typeof p.id === "string" &&
        uuid.test(p.id) &&
        typeof p.hash === "string" &&
        /^[a-f0-9]{64}$/.test(p.hash) &&
        Number.isSafeInteger(p.size) &&
        p.size > 0 &&
        p.size <= singleLimit &&
        Number.isSafeInteger(p.offset) &&
        p.offset >= 0 &&
        p.offset < p.size &&
        p.offset % block === 0 &&
        (binary || (typeof p.data === "string" && p.data.length <= 4 * Math.ceil(blockSize / 3))),
      400,
      "upload",
    );
    const name = safeName(p.name);
    const raw = typeof p.data === "string" ? Buffer.from(p.data, "base64") : Buffer.from(p.data);
    requireThat(
      raw.length === Math.min(block, p.size - p.offset) && (binary || raw.toString("base64") === p.data),
      400,
      "upload",
    );
    let item = this.pieces.get(p.id);
    if (!item) {
      requireThat(p.offset === 0, 400, "upload");
      const used = [...this.pieces.values()].reduce((n, t) => n + t.size, 0);
      requireThat(
        this.pieces.size < countLimit &&
          p.size + used <= batchLimit &&
          this.accepted + p.size <= 512 * 1024 * 1024,
        429,
        "uploadLimit",
      );
      item = {
        room: p.room,
        name,
        hash: p.hash,
        size: p.size,
        used: 0,
        block,
        bytes: Buffer.alloc(p.size),
        expires: 0,
      };
      this.pieces.set(p.id, item);
    }
    requireThat(
      item.block === block &&
        item.room === p.room &&
        item.size === p.size &&
        item.hash === p.hash &&
        item.name === name,
      409,
      "conflict",
    );
    if (item.used === p.offset) {
      raw.copy(item.bytes, p.offset);
      item.used += raw.length;
    } else
      requireThat(
        p.offset < item.used && item.bytes.subarray(p.offset, p.offset + raw.length).equals(raw),
        409,
        "upload",
      );
    item.expires = Date.now() + 10 * 60_000;
    if (item.used === item.size && sha(item.bytes) !== item.hash) {
      this.pieces.delete(p.id);
      throw new Fault(400, "checksum");
    }
    return { status: "received", offset: item.used };
  }
  async submit(
    s: Session,
    tx: string,
    action: Action,
    text: string,
    ids: string[],
    active: () => boolean,
    dispatch: (body: string, images: ImageContent[]) => { status: string },
  ) {
    writable(s);
    requireThat(
      active() &&
        typeof tx === "string" &&
        uuid.test(tx) &&
        typeof text === "string" &&
        text.length <= 2000 &&
        !/^\s*[/／!$^]/.test(text) &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) &&
        action === "followUp" &&
        Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= countLimit &&
        new Set(ids).size === ids.length &&
        ids.every((x) => typeof x === "string" && uuid.test(x)),
      400,
      "upload",
    );
    const digest = sha(JSON.stringify([s.id, action, text, ids])),
      previous = this.receipts.get(tx);
    if (previous) {
      requireThat(previous.digest === digest, 409, "conflict");
      return previous.promise;
    }
    requireThat(this.receipts.size < 1024, 429, "budget");
    requireThat(!s.busy && !this.committing.has(s.id), 409, "busy");
    const parts = ids.map((id) => {
      const draft = this.pieces.get(id);
      requireThat(
        draft && draft.room === s.id && draft.size === draft.used && draft.expires > Date.now(),
        400,
        "upload",
      );
      return draft;
    });
    const generation = this.generation;
    this.committing.add(s.id);
    const task = async () => {
      const images: ImageContent[] = [];
      for (const file of parts) if (isPhoto(file.name)) images.push(await imageForModel(file));
      writable(s);
      requireThat(active() && this.generation === generation, 410, "closed");
      requireThat(!s.busy, 409, "busy");
      const workspace = s.info!.kind === "workspace";
      if (workspace) requireThat(/^[0-9a-f]{8}$/.test(s.info!.short), 409, "session");
      const home = workspace
        ? privateFolder(join(this.root.work, s.info!.short))
        : privateFolder(this.root.data);
      const folder = privateFolder(join(home, "attachments"));
      const id = randomUUID();
      const final = join(folder, id);
      mkdirSync(final, { mode: 0o700 });
      const made: string[] = [];
      let handedOff = false;
      try {
        const paths = parts.map((f, n) => {
          const name = n + 1 + "-" + f.name;
          const full = join(final, name);
          writeFileSync(full, f.bytes, { flag: "wx", mode: 0o600 });
          made.push(full);
          return (workspace ? "" : "~/.local/share/omp-pocket/") + "attachments/" + id + "/" + name;
        });
        const body = [text.trim() || "请查看附件。", "", ...paths.map((p) => "附件  " + p)].join("\n");
        const result = dispatch(body, images);
        handedOff = true;
        this.accepted += parts.reduce((n, p) => n + p.size, 0);
        for (const id of ids) this.pieces.delete(id);
        return result;
      } finally {
        if (!handedOff) {
          for (const path of made)
            try {
              unlinkSync(path);
            } catch {}
          try {
            rmdirSync(final);
          } catch {}
        }
      }
    };
    const promise = task().finally(() => this.committing.delete(s.id));
    this.receipts.set(tx, { digest, promise });
    return promise;
  }
}
