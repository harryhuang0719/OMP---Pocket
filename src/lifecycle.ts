// Versions gate only the new handshake, not existing usage or reading APIs.
export const lifecycleVersion = 28;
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
