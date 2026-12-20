import type { Row, Earlier } from "./transcript.ts";

// Page requests carry a location in the already-visible transcript, never a
// path, a bookmark note or the message itself.
export type Point = { room: string; id: string; role: Row["role"]; at: number; stamp: string };
// A session that was empty has no last row to sign. Its generation
// distinguishes it from a later cleared transcript with the same room ID.
export type CountPoint = Point | { start: number };
export type LocationRequest = {
  op: "locate";
  room: string;
  epoch: number;
  scope: string;
  point: CountPoint | { after: string };
  seen?: Point;
  mode?: "count" | "place";
};
export type Changes = {
  through: string;
  initial?: Point;
  unread?: { first: string; count: number };
};
export type WindowPage = Earlier &
  Changes & {
    newer: boolean;
    anchor: string;
  };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const conversation = (row: Row) =>
  row.role === "phone" || row.role === "assistant" || row.role === "mac";
export function validPoint(value: unknown): value is Point {
  const p = value as Point;
  return (
    !!p &&
    typeof p === "object" &&
    !Array.isArray(p) &&
    Object.keys(p).length === 5 &&
    typeof p.room === "string" &&
    uuid.test(p.room) &&
    typeof p.id === "string" &&
    uuid.test(p.id) &&
    typeof p.stamp === "string" &&
    /^[a-f0-9]{64}$/.test(p.stamp) &&
    Number.isSafeInteger(p.at) &&
    p.at >= 0 &&
    ["phone", "mac", "assistant", "command", "output", "tool", "error"].includes(p.role)
  );
}
export function validLocation(input: unknown): input is LocationRequest {
  const p = input as LocationRequest;
  if (
    !p ||
    typeof p !== "object" ||
    p.op !== "locate" ||
    typeof p.room !== "string" ||
    !uuid.test(p.room) ||
    typeof p.scope !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.scope) ||
    !Number.isSafeInteger(p.epoch) ||
    Object.keys(p).some((k) => !["op", "room", "scope", "epoch", "point", "seen", "mode"].includes(k))
  )
    return false;
  if (p.seen !== undefined && !validPoint(p.seen)) return false;
  if (p.mode !== undefined) {
    if (
      p.mode === "count" &&
      !p.seen &&
      p.point &&
      typeof p.point === "object" &&
      !Array.isArray(p.point) &&
      "start" in p.point
    )
      return Object.keys(p.point).length === 1 && Number.isSafeInteger(p.point.start) && p.point.start >= 0;
    if (!validPoint(p.point)) return false;
    if (p.mode === "count") return !p.seen;
    return p.mode === "place" && !!p.seen;
  }
  return (
    validPoint(p.point) ||
    (!p.seen &&
      !!p.point &&
      typeof p.point === "object" &&
      Object.keys(p.point).length === 1 &&
      "after" in p.point &&
      typeof p.point.after === "string" &&
      uuid.test(p.point.after))
  );
}
export const pointText = (r: Row) => JSON.stringify([r.role, r.text]);
