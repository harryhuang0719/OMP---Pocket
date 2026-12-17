// Temporary roots for tests. macOS: /tmp is a symlink, so tests use its real path.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

export function scratchRoot(platform = process.platform) {
  return platform === "darwin" ? "/private/tmp" : realpathSync(tmpdir());
}
