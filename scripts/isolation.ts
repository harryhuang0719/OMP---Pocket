import { realpathSync } from "node:fs";
import { homedir } from "node:os";

// The public pilot runs only on this Mac. OS restrictions supplement the empty profile,
// deterministic responder and single allowed OMP tool. No system policy or user settings are changed.
export function isolate(home: string, binary: string, ports: number[]) {
  if (process.platform !== "darwin") return [binary];
  if (
    !/^\/private\/tmp\/opk-[A-Za-z0-9]+$/.test(home) ||
    !home.startsWith("/private/tmp/") ||
    ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)
  )
    throw new Error("invalid lab paths");
  const program = realpathSync(binary);
  if (!/^\/[a-zA-Z0-9_./ -]+$/.test(program) || !/^\/Users\/[a-zA-Z0-9_.-]+$/.test(homedir()))
    throw new Error("invalid program path");
  const profile = [
    "(version 1)",
    "(allow default)",
    "(deny network-outbound)",
    ...ports.map((port) => '(allow network-outbound (remote tcp "localhost:' + port + '"))'),
    '(allow network-outbound (remote unix-socket (subpath "' + home + '")))',
    '(deny file-read* (subpath "/Users"))',
    '(allow file-read* (literal "' + program + '"))',
    "(deny file-write*)",
    '(allow file-write* (subpath "' + home + '") (subpath "/dev"))',
  ].join("\n");
  return ["/usr/bin/sandbox-exec", "-p", profile, binary];
}
