import {
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  rmdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  constants,
} from "node:fs";
import { join, basename, isAbsolute, resolve, parse } from "node:path";
import { randomUUID } from "node:crypto";
import { Fault, requireThat } from "./session.ts";
import { skillName, validProjectName } from "./commands.ts";
import { HOST, type HostOS } from "./platform.ts";

export type ProjectCard = {
  id: string;
  name: string;
  model: string;
  thinking: string;
  skills: string[];
  available: boolean;
  keys: string[];
};
export type Project = Omit<ProjectCard, "available" | "keys"> & {
  root: string;
  dev: string;
  ino: string;
  materialKey?: string;
};
export const projectId = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{32}$/.test(s);
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9_./:+~-]{0,118}$/;
const degrees = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent", "auto"];
const permitted = (s: unknown): s is string =>
  typeof s === "string" && s === s.trim() && /^[\p{L}\p{N} _·().-]{1,34}$/u.test(s);
function valid(p: Project) {
  return (
    !!p &&
    projectId(p.id) &&
    (p.materialKey === undefined || projectId(p.materialKey)) &&
    permitted(p.name) &&
    typeof p.root === "string" &&
    isAbsolute(p.root) &&
    resolve(p.root) === p.root &&
    !/[\x00-\x1f\x7f]/.test(p.root) &&
    typeof p.dev === "string" &&
    typeof p.ino === "string" &&
    typeof p.model === "string" &&
    (!p.model || modelId.test(p.model)) &&
    degrees.includes(p.thinking) &&
    Array.isArray(p.skills) &&
    p.skills.length <= 8 &&
    p.skills.every((x) => typeof x === "string" && skillName(x))
  );
}
function folder(root: string, home: string) {
  requireThat(
    isAbsolute(root) &&
      root === resolve(root) &&
      realpathSync(root) === root &&
      root !== home &&
      root !== parse(root).root,
    400,
    "projectPath",
  );
  const st = lstatSync(root, { bigint: true });
  requireThat(
    st.isDirectory() && Number(st.uid) === process.getuid?.() && !(Number(st.mode) & 0o022),
    400,
    "projectPath",
  );
  return { dev: String(st.dev), ino: String(st.ino) };
}
// A WSL disk can come back under another device number. On Linux a
// registered folder is the same canonical path and inode; folder() still
// checks the path, owner and mode on every use.
export function sameFolder(
  saved: Pick<Project, "dev" | "ino">,
  seen: Pick<Project, "dev" | "ino">,
  os: HostOS = HOST,
) {
  return os === "linux" ? seen.ino === saved.ino : seen.ino === saved.ino && seen.dev === saved.dev;
}
export function launchArgs(p?: Pick<Project, "model" | "thinking">) {
  return [...(p?.model ? ["--model=" + p.model] : []), ...(p?.thinking ? ["--thinking=" + p.thinking] : [])];
}
// Only the Mac console binds existing folders or removes entries. Mobile
// creation accepts one validated leaf in the private workspace, never a path.
export class Projects {
  readonly path: string;
  constructor(
    root: string,
    private home: string,
    private os: HostOS = HOST,
  ) {
    this.path = join(root, "projects-v1.json");
  }
  load(): Project[] {
    try {
      if (!lstatSync(this.path, { throwIfNoEntry: false })) return [];
      const fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(fd);
        requireThat(
          st.isFile() &&
            st.uid === process.getuid?.() &&
            st.nlink === 1 &&
            !(st.mode & 0o077) &&
            st.size <= 128 * 1024,
          409,
          "projects",
        );
        const data = JSON.parse(readFileSync(fd, "utf8"));
        const entries: Project[] = data?.projects;
        requireThat(
          data?.version === 1 &&
            Array.isArray(entries) &&
            entries.length <= 48 &&
            entries.every(valid) &&
            new Set(entries.map((p) => p.id)).size === entries.length &&
            new Set(entries.map((p) => p.materialKey ?? p.id)).size === entries.length,
          409,
          "projects",
        );
        return entries;
      } finally {
        closeSync(fd);
      }
    } catch {
      throw new Fault(409, "projects");
    }
  }
  private save(projects: Project[]) {
    const data = JSON.stringify({ version: 1, projects }) + "\n";
    requireThat(projects.length <= 48 && Buffer.byteLength(data) <= 128 * 1024, 409, "limit");
    const tmp = this.path + "." + randomUUID() + ".tmp";
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    try {
      renameSync(tmp, this.path);
    } catch {
      unlinkSync(tmp);
      throw new Fault(409, "projects");
    }
  }
  available(p: Project) {
    try {
      return sameFolder(p, folder(p.root, this.home), this.os);
    } catch {
      return false;
    }
  }
  lookup(id: string) {
    requireThat(projectId(id), 400, "format");
    const entry = this.load().find((p) => p.id === id);
    requireThat(entry && this.available(entry), 409, "projectChanged");
    return entry;
  }
  current(p: Project) {
    try {
      const q = this.lookup(p.id);
      return q.root === p.root && q.dev === p.dev && q.ino === p.ino;
    } catch {
      return false;
    }
  }
  createEmpty(work: string, raw: unknown) {
    requireThat(typeof raw === "string" && raw.length <= 68, 400, "projectName");
    const name = raw.normalize("NFC");
    requireThat(validProjectName(name), 400, "projectName");
    const old = this.load();
    requireThat(old.length < 48, 409, "limit");
    requireThat(
      !old.some((p) => p.name.normalize("NFC").toLowerCase() === name.toLowerCase()),
      409,
      "projectExists",
    );
    const container = join(work, "Projects"),
      dir = join(container, name);
    // Recheck parents on every request. A moved workspace or replacement
    // symlink must not redirect the next creation to another folder.
    requireThat(
      !!this.home &&
        work === join(this.home, "Workspaces", "OMP-Pocket") &&
        dir === resolve(container, name) &&
        basename(dir) === name,
      400,
      "projectPath",
    );
    try {
      folder(work, this.home);
      if (!lstatSync(container, { throwIfNoEntry: false })) mkdirSync(container, { mode: 0o700 });
      folder(container, this.home);
      requireThat(!lstatSync(dir, { throwIfNoEntry: false }), 409, "projectExists");
      mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if (e instanceof Fault) throw e;
      throw new Fault(409, (e as NodeJS.ErrnoException).code === "EEXIST" ? "projectExists" : "projectPath");
    }
    const stamp = folder(dir, this.home);
    const entry: Project = {
      id: randomUUID().replaceAll("-", ""),
      root: dir,
      name,
      ...stamp,
      model: "",
      thinking: "",
      skills: [],
    };
    try {
      requireThat(valid(entry) && this.available(entry), 409, "projectPath");
      this.save([entry, ...old]);
    } catch (e) {
      // Only remove our own still-empty directory. Never delete user files.
      try {
        if (this.available(entry)) rmdirSync(dir);
      } catch {}
      throw e instanceof Fault ? e : new Fault(409, "projects");
    }
    return entry;
  }
  local(input: {
    action: string;
    root?: string;
    name?: string;
    model?: string;
    thinking?: string;
    skills?: string[];
    newOnly?: boolean;
  }): Array<Omit<Project, "dev" | "ino"> & { available: boolean }> {
    let all = this.load();
    if (input.action === "add") {
      const root = input.root;
      requireThat(typeof root === "string" && root.length < 2048, 400, "projectPath");
      requireThat(!input.newOnly || !all.some((x) => x.root === root), 409, "projectExists");
      requireThat(input.name === undefined || typeof input.name === "string", 400, "projectSettings");
      requireThat(input.skills === undefined || Array.isArray(input.skills), 400, "projectSettings");
      let stamp;
      try {
        stamp = folder(root, this.home);
      } catch {
        throw new Fault(400, "projectPath");
      }
      const name = input.name || basename(root);
      requireThat(
        !all.some((p) => p.name.toLowerCase() === name.toLowerCase() && p.root !== root),
        409,
        "conflict",
      );
      const record: Project = {
        id: randomUUID().replaceAll("-", ""),
        root,
        name,
        ...stamp,
        model: input.model ?? "",
        thinking: input.thinking ?? "",
        skills: [...new Set(input.skills ?? [])],
      };
      requireThat(valid(record), 400, "projectSettings");
      const prior = all.find((x) => x.root === root);
      if (
        prior &&
        this.available(prior) &&
        prior.name === name &&
        prior.thinking === record.thinking &&
        prior.model === record.model &&
        JSON.stringify(prior.skills) === JSON.stringify(record.skills)
      )
        return this.local({ action: "list" });
      // Rotate the launch id with settings, but retain the shelf for the
      // same verified folder. Removal / recreation starts a separate shelf.
      if (prior && this.available(prior) && sameFolder(prior, record, this.os))
        record.materialKey = prior.materialKey ?? prior.id;
      all = [record, ...all.filter((p) => p.root !== root)];
      this.save(all);
    } else if (input.action === "remove") {
      const match = all.filter((p) => p.id === input.name || p.name === input.name);
      requireThat(match.length === 1, 400, "projectChanged");
      all = all.filter((p) => p !== match[0]);
      this.save(all);
    } else requireThat(input.action === "list", 400, "format");
    return all.map(({ dev, ino, materialKey: _key, ...x }) => ({
      ...x,
      available: this.available({ ...x, dev, ino }),
    }));
  }
  cards(lookup: (root: string) => string[]): ProjectCard[] {
    const all = this.load();
    return all.map((p) => {
      const available = this.available(p);
      return {
        id: p.id,
        name: p.name,
        model: p.model,
        thinking: p.thinking,
        skills: p.skills,
        available,
        keys: available ? lookup(p.root) : [],
      };
    });
  }
}
