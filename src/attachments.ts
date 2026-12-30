import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImageContent } from "@oh-my-pi/pi-wire";
import { Fault, requireThat, type Session, type Action } from "./session.ts";
import { privateFolder } from "./workspace.ts";
import { HOST, type HostOS } from "./platform.ts";
import { stagingFolder } from "./staging.ts";
import { blockSize, bulkSize, batchLimit, countLimit, singleLimit, isPhoto, type Piece } from "./transfer.ts";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Draft = {
  by: string;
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
export const IMAGE_CONVERTERS = [
  "/usr/bin/magick",
  "/usr/local/bin/magick",
  "/usr/bin/convert",
  "/usr/local/bin/convert",
] as const;
export type ImageCoder = "jpeg" | "png" | "gif" | "webp" | "heic" | "avif";
const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"];
const AVIF_BRANDS = ["avif", "avis"];
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
// Pick the decoder from the leading bytes, never from the name, so ImageMagick
// cannot reach SVG, MVG, PostScript or PDF by sniffing.
export function sniffImage(head: Uint8Array): ImageCoder | undefined {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (head.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => head[i] === v))
    return "png";
  if (head.length >= 6 && ["GIF87a", "GIF89a"].includes(ascii(head, 0, 6))) return "gif";
  if (head.length >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "webp";
  if (head.length >= 12 && ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (HEIC_BRANDS.includes(brand)) return "heic";
    if (AVIF_BRANDS.includes(brand)) return "avif";
  }
  return undefined;
}
// Fixed paths only; the user's PATH is never consulted. statSync follows links.
export function findImageConverter(candidates: readonly string[] = IMAGE_CONVERTERS): string | undefined {
  for (const path of candidates)
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch {}
  return undefined;
}
// Equal to the Ubuntu 22.04 policy.xml (the strictest shipped), so these only
// tighten 24.04 and 26.04. No shipped policy sets thread or time.
export const IMAGE_LIMITS: readonly (readonly [string, string])[] = [
  ["memory", "256MiB"],
  ["map", "512MiB"],
  ["disk", "1GiB"],
  ["area", "128MP"],
  ["width", "16KP"],
  ["height", "16KP"],
  ["thread", "2"],
  ["time", "10"],
];
export function sipsArgs(size: number, input: string, out: string): string[] {
  return [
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
  ];
}
export function convertArgs(tool: string, coder: ImageCoder, dir: string, size: number): string[] {
  return [
    tool,
    ...IMAGE_LIMITS.flatMap(([name, value]) => ["-limit", name, value]),
    coder + ":" + dir + "/photo[0]",
    "-auto-orient",
    "-strip",
    "-resize",
    size + "x" + size + ">",
    "-background",
    "white",
    "-alpha",
    "remove",
    "-alpha",
    "off",
    "-quality",
    "80",
    "JPEG:" + dir + "/preview.jpg",
  ];
}
export function convertEnv(dir: string): Record<string, string> {
  return { PATH: "/usr/bin:/bin", MAGICK_TEMPORARY_PATH: dir, TMPDIR: dir, LC_ALL: "C" };
}
export const CONVERT_TIMEOUT_MS = 7500;
export async function convertForModel(
  bytes: Buffer,
  converters: readonly string[] = IMAGE_CONVERTERS,
  timeout: number = CONVERT_TIMEOUT_MS,
): Promise<ImageContent> {
  const coder = sniffImage(bytes);
  if (!coder) throw new Fault(400, "image");
  const tool = findImageConverter(converters);
  if (!tool) throw new Fault(503, "imageTool");
  const d = stagingFolder("image");
  const out = join(d, "preview.jpg");
  try {
    writeFileSync(join(d, "photo"), bytes, { flag: "wx", mode: 0o600 });
    for (const size of [1600, 1080, 768]) {
      let job: Bun.Subprocess;
      try {
        job = Bun.spawn(convertArgs(tool, coder, d, size), {
          cwd: d,
          env: convertEnv(d),
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          timeout,
          killSignal: "SIGKILL",
        });
      } catch (err) {
        // Only the error's code is logged: no path, no message.
        const code = (err as { code?: unknown })?.code;
        console.error(
          "Image converter did not start: " +
            (typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "unknown"),
        );
        throw new Fault(503, "imageTool");
      }
      if ((await job.exited) !== 0) throw new Fault(400, "image");
      const st = lstatSync(out, { throwIfNoEntry: false });
      if (st?.isFile() && st.nlink === 1 && st.size > 0 && st.size < 650 * 1024) {
        const image = readFileSync(out);
        if (image[0] === 255 && image[1] === 216)
          return { type: "image", mimeType: "image/jpeg", data: image.toString("base64") };
      }
      rmSync(out, { force: true });
    }
    throw new Fault(400, "image");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
export async function imageForModel(
  blob: Pick<Draft, "name" | "bytes">,
  os: HostOS = HOST,
  converters: readonly string[] = IMAGE_CONVERTERS,
): Promise<ImageContent> {
  if (os !== "darwin") return convertForModel(blob.bytes, converters);
  // Decode only an explicitly submitted photo. Use a separate private staging
  // directory so neither a project nor a tool can replace the input pathname.
  const d = stagingFolder("image", tmpdir());
  const input = join(d, "photo." + blob.name.split(".").at(-1)),
    out = join(d, "preview.jpg");
  try {
    writeFileSync(input, blob.bytes, { flag: "wx", mode: 0o600 });
    for (const size of [1600, 1080, 768]) {
      const job = Bun.spawn(sipsArgs(size, input, out), {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        timeout: 7500,
      });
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
  // Per session: what is on its way into it.
  private committing = new Map<string, Set<string>>();
  private receipts = new Map<string, { digest: string; promise: Promise<{ status: string }> }>();
  private generation = 0;
  // Some device may always be connected, so this counts for a day.
  private accepted: { at: number; size: number }[] = [];
  private get taken() {
    this.accepted = this.accepted.filter((x) => x.at > Date.now() - 86400000);
    return this.accepted.reduce((n, x) => n + x.size, 0);
  }
  private sending(id: string, room: string) {
    return !!this.committing.get(room)?.has(id);
  }
  constructor(
    private root: { work: string; data: string },
    private readonly os: HostOS = HOST,
    private readonly converters: readonly string[] = IMAGE_CONVERTERS,
  ) {}
  protected(room: string) {
    return this.committing.has(room) || [...this.pieces.values()].some((v) => v.room === room);
  }
  clear() {
    this.generation++;
    this.pieces.clear();
    this.receipts.clear();
    this.accepted = [];
  }
  clean(valid: (room: string) => boolean) {
    for (const [id, item] of this.pieces)
      if (!this.sending(id, item.room) && (!valid(item.room) || item.expires < Date.now()))
        this.pieces.delete(id);
  }
  discard(room: string, ids: string[]) {
    requireThat(typeof room === "string" && Array.isArray(ids) && ids.length <= countLimit, 400, "format");
    for (const id of ids)
      if (this.pieces.get(id)?.room === room && !this.sending(id, room)) this.pieces.delete(id);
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
  // `by`: the device. What another one has waiting takes nothing from its share.
  piece(s: Session, p: Piece, by = "") {
    const binary = p.data instanceof Uint8Array;
    const block = binary ? bulkSize : blockSize;
    writable(s);
    requireThat(s.id === p.room && !this.sending(p.id, p.room), 409, "busy");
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
      if (this.os !== "darwin" && isPhoto(name))
        requireThat(findImageConverter(this.converters), 503, "imageTool");
      const own = [...this.pieces.values()].filter((t) => t.by === by),
        used = own.reduce((n, t) => n + t.size, 0);
      requireThat(
        own.length < countLimit && p.size + used <= batchLimit && this.taken + p.size <= 512 * 1024 * 1024,
        429,
        "uploadLimit",
      );
      item = {
        by,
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
    saved?: { name: string; hash: string; bytes: Buffer }[],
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
    const digest = sha(JSON.stringify([s.id, action, text, ids, saved?.map((x) => x.hash)])),
      previous = this.receipts.get(tx);
    if (previous) {
      requireThat(previous.digest === digest, 409, "conflict");
      return previous.promise;
    }
    requireThat(this.receipts.size < 1024, 429, "budget");
    requireThat(!s.busy && !this.committing.has(s.id), 409, "busy");
    if (saved)
      requireThat(
        saved.length === ids.length &&
          saved.every(
            (f) => f.bytes.length <= singleLimit && f.bytes.length > 0 && sha(f.bytes) === f.hash,
          ) &&
          saved.reduce((n, p) => n + p.bytes.length, 0) <= batchLimit,
        400,
        "uploadLimit",
      );
    const parts = saved
      ? saved.map((f) => ({ ...f, name: safeName(f.name), size: f.bytes.length }))
      : ids.map((id) => {
          const draft = this.pieces.get(id);
          requireThat(
            draft && draft.room === s.id && draft.size === draft.used && draft.expires > Date.now(),
            400,
            "upload",
          );
          return draft;
        });
    if (this.os !== "darwin" && parts.some((f) => isPhoto(f.name)))
      requireThat(findImageConverter(this.converters), 503, "imageTool");
    const generation = this.generation;
    this.committing.set(s.id, new Set(ids));
    const task = async () => {
      const images: ImageContent[] = [];
      for (const file of parts)
        if (isPhoto(file.name)) images.push(await imageForModel(file, this.os, this.converters));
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
        this.accepted.push({ at: Date.now(), size: parts.reduce((n, p) => n + p.size, 0) });
        if (!saved) for (const id of ids) this.pieces.delete(id);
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
