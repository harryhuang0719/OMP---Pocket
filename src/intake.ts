import { createHash } from "node:crypto";
import { constants, lstatSync, realpathSync, readFileSync, opendirSync, type BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { HOST, type HostOS } from "./platform.ts";
import { Fault, requireThat } from "./session.ts";
import { intakeFolder, validMaterialName, type Incoming } from "./material-types.ts";
import { singleLimit } from "./transfer.ts";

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
    st.size <= BigInt(singleLimit) &&
    st.blocks > 0n
  );
}
function token(name: string, s: BigIntStats) {
  return createHash("sha256")
    .update(JSON.stringify([name, ...[s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].map(String)]))
    .digest("hex");
}
export class CloudIntake {
  private readonly dir: string;
  private readonly config: string;
  constructor(
    data: string,
    home: string,
    private os: HostOS = HOST,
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
          entries.push({
            path,
            item: { id: token(name, s), name, size: Number(s.size), modified: Number(s.mtimeMs) },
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
  async read(ids: string[], active: () => boolean) {
    const result = new Map<string, { name: string; bytes: Buffer }>();
    if (!ids.length) return result;
    try {
      const { entries } = this.scan();
      for (const id of ids) {
        const entry = entries.find((x) => x.item.id === id);
        requireThat(entry && active(), 409, "intakeChanged");
        const { path, item } = entry;
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const same = (s: BigIntStats) => regular(s) && token(item.name, s) === id;
          this.check();
          requireThat(same(await file.stat({ bigint: true })), 409, "intakeChanged");
          const bytes = Buffer.alloc(item.size);
          let done = 0;
          while (done < bytes.length) {
            requireThat(active(), 409, "stale");
            const r = await file.read(bytes, done, bytes.length - done, done);
            requireThat(r.bytesRead > 0, 409, "intakeChanged");
            done += r.bytesRead;
          }
          this.check();
          requireThat(
            same(await file.stat({ bigint: true })) && same(lstatSync(path, { bigint: true })),
            409,
            "intakeChanged",
          );
          result.set(id, { name: item.name, bytes });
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
