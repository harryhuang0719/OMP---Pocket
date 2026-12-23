import { createHash } from "node:crypto";
import { constants, lstatSync, realpathSync, readFileSync, opendirSync, type BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { HOST, type HostOS } from "./platform.ts";
import { Fault, requireThat } from "./session.ts";
import { intakeFolder, validMaterialName, type Incoming } from "./material-types.ts";
import { singleLimit, bulkSize } from "./transfer.ts";
import { requestLocal, type Download } from "./icloud-download.ts";

// Only a local operator can bind this one folder, by identity. Never accept
// a client-provided path. A failed or partial import never removes a source.
type Pending = Omit<Incoming, "filed">;
function regular(st: BigIntStats) {
  return (
    st.isFile() &&
    st.nlink === 1n &&
    st.uid === BigInt(process.getuid!()) &&
    !(st.mode & 0o022n) &&
    st.size > 0n &&
    st.size <= BigInt(singleLimit)
  );
}
function token(name: string, s: BigIntStats) {
  return createHash("sha256")
    .update(JSON.stringify([name, ...[s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].map(String)]))
    .digest("hex");
}
export class CloudIntake {
  // Zero blocks can mean a placeholder or a compressed resident file.
  // Obtain a short-lived, explicit Foundation readiness check in that case.
  private readonly localProof = new Map<string, number>();
  private fetching = false;
  private readonly dir: string;
  private readonly config: string;
  constructor(
    data: string,
    home: string,
    private os: HostOS = HOST,
    private fetchLocal: Download = requestLocal,
  ) {
    this.config = join(data, "intake-v1.json");
    this.dir = home
      ? join(home, "Library/Mobile Documents/iCloud~is~workflow~my~workflows/Documents", intakeFolder)
      : "";
  }
  get enabled() {
    if (this.os !== "darwin" || !this.dir) return false;
    try {
      const st = lstatSync(this.config);
      return (
        st.isFile() && st.nlink === 1 && st.uid === process.getuid?.() && !(st.mode & 0o077) && st.size < 256
      );
    } catch {
      return false;
    }
  }
  private check() {
    requireThat(this.enabled, 409, "intakeOff");
    const flag = JSON.parse(readFileSync(this.config, "utf8"));
    const d = lstatSync(this.dir, { bigint: true });
    requireThat(
      d.isDirectory() &&
        realpathSync(this.dir) === this.dir &&
        d.uid === BigInt(process.getuid!()) &&
        !(d.mode & 0o022n) &&
        flag.version === 1 &&
        flag.dev === String(d.dev) &&
        flag.ino === String(d.ino),
      409,
      "intakeChanged",
    );
  }
  private needsDownload(id: string, s: BigIntStats) {
    return s.blocks === 0n && (this.localProof.get(id) ?? 0) <= Date.now();
  }
  private scan() {
    this.check();
    const entries: { path: string; item: Pending }[] = [];
    let skipped = 0;
    const dir = opendirSync(this.dir);
    try {
      for (let i = 0; i <= 1024; i++) {
        const f = dir.readSync();
        if (!f) break;
        requireThat(i < 1024, 409, "intakeLimit");
        if (f.name === ".DS_Store") continue;
        const name = f.name.normalize("NFC");
        if (!validMaterialName(name) || !f.isFile()) {
          skipped++;
          continue;
        }
        const path = join(this.dir, f.name);
        try {
          const s = lstatSync(path, { bigint: true });
          if (!regular(s)) {
            skipped++;
            continue;
          }
          const id = token(name, s);
          entries.push({
            path,
            item: {
              id,
              name,
              size: Number(s.size),
              modified: Number(s.mtimeMs),
              ...(this.needsDownload(id, s) ? { needsDownload: true as const } : {}),
            },
          });
        } catch {
          skipped++;
        }
      }
    } finally {
      dir.closeSync();
    }
    this.check();
    return { entries, skipped };
  }
  list() {
    try {
      const { entries, skipped } = this.scan();
      const items = entries.map((x) => x.item).sort((a, b) => b.modified - a.modified);
      return { items, skipped };
    } catch (e) {
      throw e instanceof Fault ? e : new Fault(409, "intakeChanged");
    }
  }
  async prepare(id: string, active: () => boolean) {
    requireThat(!this.fetching, 409, "busy");
    this.fetching = true;
    try {
      const found = this.scan().entries.find((x) => x.item.id === id);
      requireThat(found && active(), 409, "intakeChanged");
      const { item, path } = found;
      const before = lstatSync(path, { bigint: true });
      requireThat(
        regular(before) && token(item.name, before) === id && realpathSync(path) === path,
        409,
        "intakeChanged",
      );
      if (!item.needsDownload) return { ready: true, id };
      const state = await this.fetchLocal(path, before);
      for (let n = 0; n < 15; n++) {
        if (n) await Bun.sleep(240);
        requireThat(active(), 409, "stale");
        this.check();
        const after = lstatSync(path, { bigint: true });
        // A download can update ctime, not the requested file's identity.
        // Never follow a replacement or silently open a different revision.
        requireThat(
          regular(after) &&
            after.dev === before.dev &&
            after.ino === before.ino &&
            after.size === before.size &&
            after.mtimeNs === before.mtimeNs &&
            after.birthtimeNs === before.birthtimeNs &&
            realpathSync(path) === path,
          409,
          "intakeChanged",
        );
        const next = token(item.name, after);
        if (after.blocks > 0n || state === "local") {
          if (after.blocks === 0n) {
            for (const [k, v] of this.localProof) if (v <= Date.now()) this.localProof.delete(k);
            this.localProof.set(next, Date.now() + 120000);
          }
          return { ready: true, id: next };
        }
      }
      return { ready: false };
    } catch (e) {
      throw e instanceof Fault ? e : new Fault(409, "intakeChanged");
    } finally {
      this.fetching = false;
    }
  }
  async preview(id: string, offset: number, active: () => boolean) {
    requireThat(
      Number.isSafeInteger(offset) && offset >= 0 && offset % bulkSize === 0 && offset < singleLimit,
      400,
      "format",
    );
    const result = await this.read([id], active, offset);
    const entry = result.get(id)!;
    return { key: id, offset, bytes: entry.bytes, checksum: entry.checksum };
  }
  async read(ids: string[], active: () => boolean, offset?: number) {
    const result = new Map<string, { name: string; bytes: Buffer; checksum?: string }>();
    if (!ids.length) return result;
    try {
      const { entries } = this.scan();
      for (const id of ids) {
        const entry = entries.find((x) => x.item.id === id);
        requireThat(entry && active(), 409, "intakeChanged");
        const { path, item } = entry;
        requireThat(!item.needsDownload, 409, "intakePending");
        if (offset !== undefined) requireThat(offset < item.size, 400, "format");
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const same = (s: BigIntStats) =>
            regular(s) && !this.needsDownload(id, s) && token(item.name, s) === id;
          this.check();
          requireThat(same(await file.stat({ bigint: true })), 409, "intakeChanged");
          const start = offset ?? 0,
            length = offset === undefined ? item.size : Math.min(bulkSize, item.size - start);
          const readAt = async (bytes: Buffer, position: number) => {
            let done = 0;
            while (done < bytes.length) {
              requireThat(active(), 409, "stale");
              const r = await file.read(
                bytes,
                done,
                Math.min(bulkSize, bytes.length - done),
                position + done,
              );
              requireThat(r.bytesRead > 0, 409, "intakeChanged");
              done += r.bytesRead;
            }
          };
          const bytes = Buffer.alloc(length);
          await readAt(bytes, start);
          let checksum: string | undefined;
          if (offset !== undefined && start + length === item.size) {
            const hasher = createHash("sha256");
            const temp = Buffer.alloc(Math.min(start, bulkSize));
            for (let pos = 0; pos < start; pos += bulkSize) {
              await readAt(temp, pos);
              hasher.update(temp);
            }
            checksum = hasher.update(bytes).digest("hex");
          }
          requireThat(active(), 409, "stale");
          this.check();
          requireThat(
            same(await file.stat({ bigint: true })) && same(lstatSync(path, { bigint: true })),
            409,
            "intakeChanged",
          );
          result.set(id, { name: item.name, bytes, checksum });
        } finally {
          await file.close();
        }
      }
      this.check();
      for (const id of ids) {
        const { path, item } = entries.find((x) => x.item.id === id)!;
        requireThat(token(item.name, lstatSync(path, { bigint: true })) === id, 409, "intakeChanged");
      }
      return result;
    } catch (e) {
      throw e instanceof Fault ? e : new Fault(409, "intakeChanged");
    }
  }
}
