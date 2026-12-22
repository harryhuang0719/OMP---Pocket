import { validOrigin } from "../src/work-items.ts";
export type Site = { origin: string; name: string };
export type Landing = {
  type: "home" | "session" | "task" | "new" | "files" | "work" | "switch" | "handoff" | "saved";
  id?: string;
};
const activeKey = "pocket-active-v2",
  landingKey = "pocket-landing-v2";
function configured(): Site[] {
  try {
    const raw = document.querySelector<HTMLMetaElement>('meta[name="pocket-sites"]')?.content;
    if (!raw || location.protocol !== "https:") return [];
    const list: Site[] = JSON.parse(decodeURIComponent(raw));
    return list
      .filter((x) => validOrigin(x.origin) && x.origin !== location.origin && typeof x.name === "string")
      .slice(0, 8);
  } catch {
    return [];
  }
}
export const peers = configured();
export const activeSite = (() => {
  try {
    // A notification from this installation always belongs to the primary site.
    if (location.hash.startsWith("#task=")) sessionStorage.removeItem(activeKey);
    const saved = sessionStorage.getItem(activeKey);
    return peers.find((p) => p.origin === saved)?.origin || "";
  } catch {
    return "";
  }
})();
export const scoped = (s: string, site = activeSite) => (site ? s + "@" + site : s);
export const siteName = (origin: string) => peers.find((p) => p.origin === origin)?.name || "";
export function jumpSite(origin: string, action: Landing) {
  if (origin !== "" && !peers.some((p) => p.origin === origin)) throw Error("site");
  sessionStorage.setItem(landingKey, JSON.stringify({ ...action, origin }));
  sessionStorage.setItem(activeKey, origin);
  // A clean document tears down all old streams and the active room selection.
  // Only an opaque navigation target, never a message, survives the transition.
  location.replace(location.pathname);
}
export function landing(): Landing | undefined {
  try {
    const raw = sessionStorage.getItem(landingKey);
    if (raw) {
      sessionStorage.removeItem(landingKey);
      const value = JSON.parse(raw);
      if (
        value.origin === activeSite &&
        ["home", "session", "task", "new", "files", "work", "switch", "handoff", "saved"].includes(
          value.type,
        ) &&
        (value.id === undefined || (typeof value.id === "string" && value.id.length < 128))
      )
        return value;
    }
  } catch {}
}
