import type { HubProject } from "../src/project-hub.ts";
import type { MacRecord } from "../src/commands.ts";
import type { DashboardItem } from "../src/work-items.ts";
import { displayTitle, type LibraryView } from "../src/shared.ts";

export type ProjectGroup = {
  source: HubProject;
  live: DashboardItem[];
  saved: MacRecord[];
  results: DashboardItem[];
  attention: DashboardItem[];
  last: number;
};
export const waiting = (i: DashboardItem) =>
  i.state === "question" || i.state === "approval" || i.state === "paused" || !!i.asks;
export const working = (i: DashboardItem) => i.state === "queued" || i.state === "working";
const recent = (a: DashboardItem, b: DashboardItem) => b.at - a.at;
const rank = (i: DashboardItem) => (waiting(i) ? 0 : working(i) ? 1 : 2);
export const normalize = (v: string) => v.trim().normalize("NFC").toLowerCase();
export function projectGroups(
  projects: HubProject[],
  items: DashboardItem[],
  desktop: MacRecord[],
  marks: LibraryView["marks"],
  demo = false,
) {
  const groups: ProjectGroup[] = projects.map((source) => ({
    source,
    live: [],
    saved: [],
    results: [],
    attention: [],
    last: source.available ? (source.materials?.updated ?? 0) : 0,
  }));
  const byRef = new Map<string, ProjectGroup | null>();
  // Ambiguous keys are not authoritative. Never group by alias, project
  // label, a folder's basename, or a matching entry on another computer.
  for (const group of groups) {
    if (!group.source.available) continue;
    const refs = group.source.keys.map((k) => "m:" + k);
    if (demo) refs.push(...((group.source as HubProject & { sampleRefs?: string[] }).sampleRefs ?? []));
    for (const ref of new Set(refs)) byRef.set(ref, byRef.has(ref) ? null : group);
  }
  const online = new Map<string, DashboardItem>();
  const names = new Map<string, string>();
  for (const entry of desktop) names.set("m:" + entry.key, entry.alias);
  for (const item of items) {
    const group = byRef.get(item.ref);
    if (!group || item.state === "saved" || ["failed", "finished", "stopped"].includes(item.state)) continue;
    if (!item.room || online.has(item.ref)) continue;
    online.set(item.ref, item);
    names.set(item.ref, item.title);
    group.live.push(item);
    if (waiting(item)) group.attention.push(item);
    group.last = Math.max(group.last, item.at);
  }
  for (const record of desktop) {
    const ref = "m:" + record.key,
      group = byRef.get(ref);
    if (!group || online.has(ref) || marks[ref]?.archived) continue;
    group.saved.push({ ...record, alias: displayTitle(marks[ref], record.alias) });
    group.last = Math.max(group.last, record.last);
  }
  for (const item of items) {
    if (!["failed", "finished", "stopped"].includes(item.state)) continue;
    const group = byRef.get(item.ref);
    if (!group || (marks[item.ref]?.archived && !online.has(item.ref))) continue;
    const title = displayTitle(marks[item.ref], names.get(item.ref) ?? item.title);
    const receipt = { ...item, title, room: online.get(item.ref)?.room ?? "" };
    group.results.push(receipt);
    if (item.unread || item.asks) group.attention.push(receipt);
    group.last = Math.max(group.last, item.at);
  }
  for (const g of groups) {
    g.live.sort((a, b) => rank(a) - rank(b) || recent(a, b));
    g.saved.sort((a, b) => b.last - a.last);
    g.results.sort(recent);
    g.attention.sort((a, b) => Number(waiting(b)) - Number(waiting(a)) || recent(a, b));
  }
  return groups.sort(
    (a, b) =>
      Number(b.source.available) - Number(a.source.available) ||
      Number(!!b.attention.length) - Number(!!a.attention.length) ||
      b.last - a.last ||
      a.source.name.localeCompare(b.source.name),
  );
}
// A session match must remain reachable even when it is far below the
// three recent rows on Overview. Keep its receipts in the same scope.
export function projectMatches(g: ProjectGroup, query: string): ProjectGroup {
  const term = normalize(query);
  const matches = (x: string) => normalize(x).includes(term);
  if (!term || matches(g.source.name)) return g;
  const hit = (i: DashboardItem) => matches(i.title) || matches(i.ref.slice(2));
  return {
    ...g,
    live: g.live.filter(hit),
    saved: g.saved.filter((i) => matches(i.alias) || matches(i.key)),
    results: g.results.filter(hit),
    attention: g.attention.filter(hit),
  };
}
export function projectSearch(g: ProjectGroup, query: string) {
  const filtered = projectMatches(g, query);
  return g === filtered || !!(filtered.live.length + filtered.saved.length + filtered.results.length);
}
export function readProjectPins(raw: string | null) {
  try {
    const values = JSON.parse(raw || "[]");
    if (!Array.isArray(values)) return [];
    return [
      ...new Set(values.filter((id): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id))),
    ].slice(0, 3);
  } catch {
    return [];
  }
}
