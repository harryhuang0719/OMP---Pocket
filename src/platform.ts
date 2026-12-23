// Host platform facts for the service environment. The darwin values are the
// historical Mac values; every other host gets the Linux values.
import { release } from "node:os";
export type HostOS = "darwin" | "linux" | "other";
export function hostOS(platform: string = process.platform): HostOS {
  return platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : "other";
}
export const HOST: HostOS = hostOS();

// A short display label only. Never expose a kernel string, machine name or distribution.
export type HostLabel = "Mac" | "Linux" | "WSL2";
export function hostLabel(os: HostOS = HOST, kernel = release()): HostLabel {
  if (os === "darwin") return "Mac";
  return os === "linux" && /microsoft|wsl/i.test(kernel) ? "WSL2" : "Linux";
}
export function serviceLang(os: HostOS = HOST): string {
  return os === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
}
export function serviceShell(os: HostOS = HOST): string {
  return os === "darwin" ? "/bin/zsh" : "/bin/bash";
}
export const PROXY_VARS: readonly string[] = Object.freeze([
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
]);
const LINUX_PASS_THROUGH: readonly string[] = Object.freeze([
  ...PROXY_VARS,
  "all_proxy",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);
// Names copied from the starting environment when set and non-empty. On Linux the session
// bus addresses let OMP reach the keyring; credentials and OMP profile settings never pass.
export function passThroughNames(os: HostOS = HOST): readonly string[] {
  return os === "darwin" ? PROXY_VARS : LINUX_PASS_THROUGH;
}
export function systemPath(os: HostOS = HOST): string {
  return os === "darwin"
    ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    : "/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin";
}
// The isolated workspace OMP (src/rpc.ts) gets this environment and nothing else.
export function isolatedEnv(
  home: string,
  source: Record<string, string | undefined> = process.env,
  os: HostOS = HOST,
): Record<string, string> {
  const env: Record<string, string> = {
    HOME: home,
    PATH:
      (os === "darwin" ? home + "/.bun/bin:" : home + "/.local/bin:" + home + "/.bun/bin:") + systemPath(os),
    LANG: serviceLang(os),
    SHELL: serviceShell(os),
    USER: home.split("/").pop()!,
    NO_COLOR: "1",
    OMP_SKIP_SETUP: "1",
    PI_NO_TITLE: "1",
    PI_NO_DESKTOP_NOTIFY: "1",
  };
  for (const name of passThroughNames(os)) if (source[name]) env[name] = source[name]!;
  return env;
}
