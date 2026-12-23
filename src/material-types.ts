// A material lives in one registered project, independently of a running OMP session.
export type Origin = "file" | "text" | "icloud";
export type Material = {
  id: string;
  series: string;
  name: string;
  version: number;
  size: number;
  added: number;
  used: number;
  historyCount?: number;
  history: { via: Origin; at: number; note: string; name: string }[];
};
export type Incoming = {
  id: string;
  name: string;
  size: number;
  modified: number;
  filed: boolean;
  needsDownload?: true;
};
export type MaterialList = { revision: number; items: Material[]; cloud: boolean };
export type SourceFile = { id: string; via: Origin; as: "auto" | "version" | "separate" };
export type MaterialRequest = { op: "materials"; epoch: number; project: string } & (
  | { kind: "list" }
  | { kind: "incoming" }
  | { kind: "prepareIncoming"; id: string }
  | { kind: "readIncoming"; id: string; offset: number }
  | { kind: "history"; id: string }
  | { kind: "read"; id: string; offset: number }
  | { kind: "piece"; id: string; name: string; size: number; hash: string; offset: number; data: string }
  | { kind: "discard"; ids: string[] }
  | { kind: "save"; tx: string; revision: number; entries: SourceFile[]; note: string }
  | { kind: "remove"; tx: string; revision: number; ids: string[] }
);
export type Selection = { project: string; revision: number; ids: string[] };
export const maxMaterialNote = 240;
export const materialTextLimit = 32000;
export const intakeFolder = "OMP-Pocket-Inbox";
export const acceptedMaterial =
  /\.(?:pdf|png|jpe?g|webp|gif|heic|heif|avif|pptx?|docx?|xlsx?|txt|csv|tsv|md|rtf|pages|numbers|key|zip|json|eml|m4a|mp3|wav)$/i;
export function validMaterialName(name: string) {
  return (
    typeof name === "string" &&
    name.length <= 206 &&
    name.trim() === name &&
    !/^[.~-]|[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/.test(name) &&
    new TextEncoder().encode(name.normalize("NFC")).length <= 206 &&
    acceptedMaterial.test(name)
  );
}
export type MaterialDraft = {
  project: string;
  revision: number;
  epoch: number;
  id: string;
  name: string;
  size: number;
  version: number;
  badge: string;
  source: string;
};
