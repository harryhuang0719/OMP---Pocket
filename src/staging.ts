import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A photo being converted, the speech worker and the OMP check (scripts/omp-check.ts) each get a
// private folder in the system's temporary folder. The job that made one removes it after seconds.
// A service that is stopped or killed in between cannot, and the photo would stay there for days.
const name = /^(?:pocket-(?:image|voice)-|opk-check)[A-Za-z0-9]{6}$/;
// What such a folder holds. The worker writes nothing. With other files in it, it is not ours.
const content = /^(?:photo(?:\.|$)|preview\.jpg$|omp-check$)/;
const abandoned = 10 * 60_000; // A photo takes at most 23 s, a voice note 90 s, a check 5 min.

export function stagingFolder(kind: "image" | "voice", root = "/tmp") {
  return mkdtempSync(join(root, "pocket-" + kind + "-"));
}

export function clearStaging(roots: readonly string[] = ["/tmp", tmpdir()]) {
  for (const root of roots) {
    let entries: string[] = [];
    try {
      entries = readdirSync(root);
    } catch {}
    for (const path of entries.filter((entry) => name.test(entry)).map((entry) => join(root, entry)))
      try {
        const st = lstatSync(path);
        if (
          st.isDirectory() &&
          st.uid === process.getuid!() &&
          !(st.mode & 0o077) &&
          Date.now() - st.mtimeMs > abandoned
        ) {
          const inside = readdirSync(path);
          if (!inside.length || inside.some((entry) => content.test(entry)))
            rmSync(path, { recursive: true });
        }
      } catch {
        // Already gone, or not removable. The next round tries again.
      }
  }
}
