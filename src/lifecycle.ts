// Versions gate only the new handshake, not existing usage or reading APIs.
export const lifecycleVersion = 31;
// What a page can ask of a computer that has not been updated yet.
export const able = { finish: 29, everyone: 30, waiting: 31 };
export type FinishRequest = {
  op: "finishClose";
  epoch: number;
  room: string;
  token: string;
  start: number;
  enabled: boolean;
};
export type FinishState = { start: number; state: "running" | "settling"; leftover?: number };
export type FinishView = Record<string, FinishState>;
