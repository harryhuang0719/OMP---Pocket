// Phone and Mac must agree on limits before reading a File into memory.
export const deliveryLimit = 48 * 1024 * 1024;
export type Delivery = {
  key: string;
  revision?: string;
  name: string;
  folder: string;
  size: number;
  modified: number;
};
export const bulkSize = 768 * 1024;
export const blockSize = 192 * 1024,
  singleLimit = 16 * 1024 * 1024,
  batchLimit = 24 * 1024 * 1024,
  countLimit = 4;
export type Piece = {
  op: "upload";
  room: string;
  id: string;
  name: string;
  size: number;
  offset: number;
  hash: string;
  data: string | Uint8Array;
};
export type Preview = {
  entry: import("./commands.ts").MacRecord;
  preview: { role: "mac" | "assistant"; text: string }[];
};
export const isPhoto = (name: string) => /\.(png|jpe?g|gif|webp|heic|heif|avif)$/i.test(name);
