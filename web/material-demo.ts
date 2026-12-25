// Samples and any files volunteered in the offline demo stay in this page.
import { sha } from "./uploads.ts";
import { isEnglish } from "./locale.ts";
import { bulkSize } from "../src/transfer.ts";
import type { MaterialRequest, Material, Origin, Selection } from "../src/material-types.ts";

type Example = Material & { bytes: Uint8Array<ArrayBuffer>; digest: string; cloud?: string };
let exampleReady = false;
const collections = new Map<string, { items: Example[]; revision: number }>();
const chunks = new Map<string, Uint8Array<ArrayBuffer>>();
const bytes = (s: string) => new Uint8Array(new TextEncoder().encode(s));
const texts = () =>
  isEnglish()
    ? [
        ["Handover.csv", "Task,Owner,Status\nA03,Sample,Review\nA07,Sample,Waiting\n"],
        ["Client note.txt", "Confirm the revised dates."],
      ]
    : [
        ["进度表.csv", "记录,负责人,状态\nA03,项目组,复核中\nA07,项目组,等待确认\n"],
        ["补充说明.txt", "请确认更新后的交付日期。"],
      ];
function createItem(name: string, body: Uint8Array<ArrayBuffer>, via: Origin, note: string, digest: string) {
  const id = crypto.randomUUID(),
    added = Date.now();
  return {
    name,
    id,
    series: id,
    version: 1,
    added,
    used: 0,
    history: [{ name, via, note, at: added }],
    size: body.length,
    bytes: body,
    digest,
  };
}
export async function materialDemo(q: MaterialRequest) {
  if (!collections.has(q.project)) {
    const items: Example[] = [];
    collections.set(q.project, { revision: 0, items });
    if (q.project === "sample" || q.project === "import") {
      const text = isEnglish() ? "Please cross-check the two missing dates." : "请先核对两项缺失的日期。";
      const name = isEnglish() ? "Meeting note.txt" : "会议摘录.txt";
      const content = bytes(text);
      items.push(
        createItem(
          name,
          content,
          "text",
          isEnglish() ? "Sample note" : "示例备注",
          await sha(content.buffer),
        ),
      );
    }
  }
  const c = collections.get(q.project)!;
  if (q.kind === "list")
    return { cloud: true, revision: c.revision, items: c.items.map(({ bytes, digest, cloud, ...x }) => x) };
  if (q.kind === "incoming")
    return {
      items: texts().map(([name, body], index) => ({
        name,
        id: String(index),
        ...(index === 1 && !exampleReady ? { needsDownload: true as const } : {}),
        size: bytes(body).length,
        modified: Date.now(),
        filed: c.items.some((x) => x.cloud === String(index)),
      })),
    };
  if (q.kind === "prepareIncoming") {
    if (q.id !== "1") throw Error("intakeChanged");
    exampleReady = true;
    return { ready: true, id: q.id };
  }
  if (q.kind === "readIncoming") {
    const sample = texts()[Number(q.id)];
    if (!sample || (q.id === "1" && !exampleReady)) throw Error("intakePending");
    const contents = bytes(sample[1]);
    return {
      key: q.id,
      offset: q.offset,
      checksum: await sha(contents.buffer),
      bytes: contents.slice(q.offset, q.offset + bulkSize),
    };
  }
  if (q.kind === "history") return { history: c.items.find((x) => x.id === q.id)?.history ?? [] };
  if (q.kind === "read") {
    const item = c.items.find((x) => x.id === q.id);
    if (!item) throw Error("materialsChanged");
    return {
      key: item.id,
      offset: q.offset,
      checksum: item.digest,
      bytes: item.bytes.slice(q.offset, q.offset + bulkSize),
    };
  }
  if (q.kind === "piece") {
    let buf = chunks.get(q.id);
    if (!buf) {
      buf = new Uint8Array(q.size);
      chunks.set(q.id, buf);
      names.set(q.id, q.name);
    }
    const piece = Uint8Array.from(atob(q.data), (x) => x.charCodeAt(0));
    buf.set(piece, q.offset);
    return { offset: q.offset + piece.length };
  }
  const clear = (id: string) => {
    chunks.delete(id);
    names.delete(id);
  };
  if (q.kind === "discard") {
    q.ids.forEach(clear);
    return {};
  }
  if (q.revision !== c.revision) throw Error("materialsChanged");
  if (q.kind === "remove") {
    c.items = c.items.filter((x) => !q.ids.includes(x.id));
    c.revision++;
    return { removed: q.ids.length };
  }
  let duplicates = 0;
  for (const f of q.entries) {
    const cloud = f.via === "icloud";
    const name = cloud ? texts()[Number(f.id)][0] : names.get(f.id)!;
    const buf = cloud ? bytes(texts()[Number(f.id)][1]) : chunks.get(f.id)!;
    const digest = await sha(buf.buffer);
    const item: Example = createItem(name, buf, f.via, q.note, digest);
    if (cloud) item.cloud = f.id;
    const previous = c.items.find((x) => x.name === name);
    const same = c.items.find((x) => x.digest === digest);
    if (same) {
      same.history.unshift(...item.history);
      same.added = item.added;
      if (cloud) same.cloud = f.id;
      duplicates++;
    } else {
      if (previous && f.as === "version") {
        item.series = previous.series;
        item.version = 1 + Math.max(...c.items.filter((x) => x.series === item.series).map((x) => x.version));
      }
      c.items.unshift(item);
    }
    clear(f.id);
  }
  c.revision++;
  return { duplicates };
}
const names = new Map<string, string>();
export function useDemoMaterials(selection: Selection) {
  const c = collections.get(selection.project);
  if (!c || c.revision !== selection.revision) throw Error("materialsChanged");
  return selection.ids
    .map((id) => {
      const x = c.items.find((v) => v.id === id);
      if (!x) throw Error("materialsChanged");
      x.used = Date.now();
      return x.name;
    })
    .join(isEnglish() ? ", " : "、");
}
