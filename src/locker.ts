// Host-only storage. The server is the single writer. Leave the last good
// file intact on a failed commit, invalid ownership, or an unexpected edit.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { privateFolder } from "./workspace.ts";

function inspect(path: string, limit: number) {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (!s) return "";
  if (!s.isFile() || s.uid !== process.getuid?.() || s.nlink !== 1 || s.mode & 0o077 || s.size > limit)
    throw Error("Unsafe state file");
  return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(".");
}

function write(path: string, data: Buffer) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class Locker<T> {
  private readonly dest: string;
  private readonly secret: string;
  private version = "";
  private keyStamp = "";
  private ready = false;
  private readonly context: Buffer;
  constructor(
    private dir: string,
    name: "tasks" | "handoffs" | "idle-policy" | "waiting",
    private limit = 4 * 1024 * 1024,
  ) {
    this.dest = join(dir, name + "-v2.sealed");
    this.secret = join(dir, name + "-v2.key");
    this.context = Buffer.from("OMP Pocket / v2 / " + name);
  }

  private key(create: boolean) {
    const stamp = inspect(this.secret, 32);
    if (!stamp && create && !this.keyStamp && !this.version) {
      write(this.secret, randomBytes(32));
      this.keyStamp = inspect(this.secret, 32);
    } else if (!stamp || (this.keyStamp && stamp !== this.keyStamp)) throw Error("Host key changed");
    else this.keyStamp = stamp;
    const k = readFileSync(this.secret);
    if (k.length !== 32) throw Error("Invalid host key");
    return k;
  }

  load(): T | undefined {
    privateFolder(this.dir);
    this.ready = false;
    this.version = inspect(this.dest, this.limit);
    if (!this.version) {
      this.keyStamp = inspect(this.secret, 32);
      this.ready = true;
      return;
    }
    const data = readFileSync(this.dest);
    const k = this.key(false);
    try {
      const c = createDecipheriv("aes-256-gcm", k, data.subarray(0, 12), { authTagLength: 16 });
      c.setAAD(this.context);
      c.setAuthTag(data.subarray(12, 28));
      const value = JSON.parse(Buffer.concat([c.update(data.subarray(28)), c.final()]).toString("utf8"));
      this.ready = true;
      return value;
    } finally {
      k.fill(0);
    }
  }

  commit(value: T) {
    privateFolder(this.dir);
    if (!this.ready || this.version !== inspect(this.dest, this.limit)) throw Error("Changed state");
    const content = Buffer.from(JSON.stringify(value));
    if (content.length + 28 > this.limit) throw Error("State limit");
    const k = this.key(true),
      iv = randomBytes(12);
    const tmp = this.dest + "." + randomBytes(12).toString("hex");
    try {
      const c = createCipheriv("aes-256-gcm", k, iv);
      c.setAAD(this.context);
      const data = Buffer.concat([c.update(content), c.final()]);
      write(tmp, Buffer.concat([iv, c.getAuthTag(), data]));
      renameSync(tmp, this.dest);
      this.version = inspect(this.dest, this.limit);
      try {
        const fd = openSync(this.dir, "r");
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      } catch {
        /* Some filesystems do not support fsync on a directory. */
      }
    } finally {
      k.fill(0);
      content.fill(0);
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }
}
