// Use the test machine's kernel, not a user agent or a distribution name.
import { release } from "node:os";
export const hostLabel =
  process.platform === "darwin" ? "Mac" : /microsoft|wsl/i.test(release()) ? "WSL2" : "Linux";
