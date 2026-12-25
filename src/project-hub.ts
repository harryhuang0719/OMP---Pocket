// This view is requested only by the controller of the current host.
// A folder's display name is never used to establish membership.
export type MaterialTotals = { items: number; versions: number; updated: number };
export type HubProject = {
  id: string;
  name: string;
  available: boolean;
  keys: string[];
  materials?: MaterialTotals;
};
export type HubIndex = { projects: HubProject[] };
export type HubRequest =
  | { op: "projectHub"; epoch: number }
  | { op: "projectHeadings"; epoch: number; project: string };
export const hubVersion = 26;
