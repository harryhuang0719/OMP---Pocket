// OMP 19.6 recognizes symlinks to individual saved sessions in managed buckets.
// Keep a single file and ID, so OMP's normal per-session ownership rules still apply.
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  constants,
} from "node:fs";
import { join, relative, isAbsolute, basename } from "node:path";
import { Fault, requireThat } from "./session.ts";
import { privateFolder } from "./workspace.ts";
import { hostLabel } from "./platform.ts";
export type MacPicker = { home: string; agent: string };
type Item = { short: string; id: string; alias: string; last: number };
export type Journal = { path: string; directory: string; item: Item };
function safeDirectory(path: string, create = false) {
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 });
  const st = lstatSync(path);
  requireThat(
    st.isDirectory() &&
      st.uid === process.getuid?.() &&
      (st.mode & 0o022) === 0 &&
      realpathSync(path) === path,
    409,
    "picker",
  );
}
function sessionFile(dir: string, id: string) {
  const files = readdirSync(dir).filter((f) => f.endsWith("_" + id + ".jsonl"));
  requireThat(files.length <= 1, 409, "picker");
  return files.length ? join(dir, files[0]) : undefined;
}
function validate(j: Journal) {
  const st = lstatSync(j.path);
  requireThat(
    st.isFile() &&
      st.uid === process.getuid?.() &&
      !(st.mode & 0o022) &&
      st.nlink === 1 &&
      realpathSync(j.path) === j.path,
    409,
    "picker",
  );
  const fd = openSync(j.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buf = Buffer.alloc(16384);
    const prefix = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    const rows = prefix.split("\n", 2);
    let head = JSON.parse(rows[0]);
    if (head.type === "title") head = JSON.parse(rows[1]);
    requireThat(
      head.type === "session" &&
        head.id === j.item.id &&
        head.cwd === j.directory &&
        head.origin === undefined,
      409,
      "picker",
    );
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault(409, "picker");
  } finally {
    closeSync(fd);
  }
}
// RPC deliberately waits for the first assistant message before persisting a new
// session. A title-bearing v3 header is an ordinary, resumable zero-turn journal.
// Write it before starting OMP, never modify a journal once OMP has opened it.
export function prepareJournal(store: string, directory: string, item: Item, create: boolean) {
  requireThat(
    /^[0-9a-f]{8}$/.test(item.short) &&
      item.id.slice(0, 8) === item.short &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item.id),
    409,
    "picker",
  );
  if (!create && (!existsSync(store) || !existsSync(directory))) return;
  privateFolder(directory);
  privateFolder(store);
  let path = sessionFile(store, item.id);
  if (!path) {
    if (!create) return;
    requireThat(!readdirSync(store).some((f) => f.endsWith(".jsonl") || f.endsWith(".bak")), 409, "picker");
    const timestamp = new Date(item.last).toISOString();
    path = join(store, timestamp.replace(/[.:]/g, "-") + "_" + item.id + ".jsonl");
    const header = {
      type: "session",
      version: 3,
      id: item.id,
      timestamp,
      cwd: directory,
      title: item.alias,
      titleSource: "user",
    };
    writeFileSync(path, JSON.stringify(header) + "\n", { flag: "wx", mode: 0o600 });
  }
  const journal = { path, directory, item };
  validate(journal);
  return journal;
}
// Project journals live under OMP's own home-relative or absolute bucket.
// Never create, chmod or write configuration inside an existing project.
export function createProjectJournal(picker: MacPicker, cwd: string, title: string) {
  safeDirectory(cwd);
  safeDirectory(picker.agent);
  const sessions = join(picker.agent, "sessions");
  safeDirectory(sessions, true);
  const rel = relative(picker.home, cwd);
  const home = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  const bucket = home
    ? "-" + rel.replace(/[/\\:]/g, "-")
    : "--" + cwd.slice(1).replace(/[/\\:]/g, "-") + "--";
  requireThat(Buffer.byteLength(bucket) <= 255 && !bucket.startsWith("."), 400, "projectPath");
  const store = join(sessions, bucket);
  safeDirectory(store, true);
  const id = crypto.randomUUID(),
    short = id.slice(0, 8),
    last = Date.now(),
    timestamp = new Date(last).toISOString();
  const alias = title || hostLabel() + " " + short.slice(0, 6);
  const path = join(store, timestamp.replace(/[.:]/g, "-") + "_" + id + ".jsonl");
  writeFileSync(
    path,
    JSON.stringify({ type: "session", version: 3, id, timestamp, cwd, title: alias, titleSource: "user" }) +
      "\n",
    { flag: "wx", mode: 0o600 },
  );
  const journal = { path, directory: cwd, item: { id, short, alias, last } };
  validate(journal);
  return journal;
}
// A native session is a normal OMP journal in its own session bucket.
// The phone supplies only the display title. Both the ID and cwd are minted here.
export function createMacJournal(picker: MacPicker, work: string, name: string) {
  requireThat(work === join(picker.home, "Workspaces/OMP-Pocket"), 409, "picker");
  privateFolder(work);
  safeDirectory(picker.agent);
  const sessions = join(picker.agent, "sessions");
  safeDirectory(sessions, true);
  const id = crypto.randomUUID(),
    short = id.slice(0, 8);
  const directory = join(work, "Mac-" + short);
  const store = join(sessions, "-Workspaces-OMP-Pocket-Mac-" + short);
  requireThat(
    !lstatSync(directory, { throwIfNoEntry: false }) && !lstatSync(store, { throwIfNoEntry: false }),
    409,
    "conflict",
  );
  mkdirSync(directory, { mode: 0o700 });
  mkdirSync(store, { mode: 0o700 });
  const journal = prepareJournal(
    store,
    directory,
    { id, short, alias: name || hostLabel() + " " + short.slice(0, 6), last: Date.now() },
    true,
  );
  requireThat(journal, 409, "picker");
  publishJournal(picker, journal);
  return journal;
}
export function publishJournal(picker: MacPicker, j: Journal) {
  validate(j);
  const name = relative(picker.home, j.directory);
  const native = name === "Workspaces/OMP-Pocket/Mac-" + j.item.short;
  requireThat(
    (name === "Workspaces/OMP-Pocket/" + j.item.short || native) && !isAbsolute(name),
    409,
    "picker",
  );
  const sessions = join(picker.agent, "sessions");
  safeDirectory(picker.agent);
  safeDirectory(sessions, true);
  // Include the existing ~/tmp launch directory on this Mac and the workspace.
  // OMP's all-projects picker deduplicates aliases by their resolved path.
  const bucket = "-" + name.replaceAll("/", "-");
  if (native) requireThat(j.path === join(sessions, bucket, basename(j.path)), 409, "picker");
  const buckets = native ? ["-"] : ["-", bucket];
  if (existsSync(join(picker.home, "tmp")) && existsSync(join(sessions, "-tmp"))) buckets.push("-tmp");
  const targets = buckets.map((bucket) => {
    const dir = join(sessions, bucket);
    safeDirectory(dir, true);
    const link = join(dir, basename(j.path));
    const entry = lstatSync(link, { throwIfNoEntry: false });
    // An existing unrelated path is never replaced, even on a retry.
    if (entry)
      requireThat(
        entry.isSymbolicLink() &&
          entry.uid === process.getuid?.() &&
          existsSync(link) &&
          realpathSync(link) === j.path,
        409,
        "picker",
      );
    return { link, exists: !!entry };
  });
  const added: string[] = [];
  try {
    for (const { link, exists } of targets) {
      if (exists) continue;
      symlinkSync(j.path, link, "file");
      added.push(link);
      requireThat(realpathSync(link) === j.path, 409, "picker");
    }
  } catch {
    for (const link of added)
      try {
        if (lstatSync(link).isSymbolicLink() && realpathSync(link) === j.path) unlinkSync(link);
      } catch {}
    throw new Fault(409, "picker");
  }
}
export async function checkLease(
  id: string,
  client?: { binary: string; env: Record<string, string | undefined> },
) {
  const exe = client?.binary ?? Bun.which("omp");
  requireThat(exe, 503, "omp");
  const proc = Bun.spawn([exe, "session", "lease", "--json", "--", id], {
    env: client?.env,
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
    timeout: 6000,
  });
  const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  requireThat(code === 0, 409, "lease");
  let state;
  try {
    state = JSON.parse(out);
  } catch {
    throw new Fault(409, "lease");
  }
  requireThat(
    Array.isArray(state?.held) && Array.isArray(state?.unknown) && !state.unknown.length,
    409,
    "lease",
  );
  requireThat(!state.held.length, 409, "desktop");
}
