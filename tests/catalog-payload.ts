// Evaluate only in memory, with synthetic labels and throwaway session keys.
import { catalogPatch, mergeCatalog, type CatalogPage } from "../src/sync.ts";
import { box, importKey, secret, unbox } from "../src/channel.ts";
import assert from "node:assert/strict";
const key = await importKey(secret());
for (const size of [10, 50, 100]) {
  const directory = {
    archive: [],
    desktop: Array.from({ length: size }, (_, i) => ({
      key: i.toString(16).padStart(8, "0") + "-aa10",
      alias: "移动端布局回归测试 " + i,
      project: "Mobile",
      state: i < 4 ? ("live" as const) : ("saved" as const),
      last: 1797200000000 - i * 30000,
    })),
  };
  let cache: CatalogPage | undefined;
  let fullBytes = 0,
    leanBytes = 0;
  for (let i = 0; i < 30; i++) {
    const common = { reply: crypto.randomUUID() };
    const base = {
      rooms: [
        {
          id: crypto.randomUUID(),
          access: "control",
          alias: "编译日志",
          stream: "模拟连续输出。".repeat(i),
          working: true,
          rows: [],
        },
      ],
      revision: i + 1,
      lab: false,
      proof: null,
    };
    const full = await box(key, { ...common, value: { ...base, ...directory, version: 4 } });
    const patch = await box(key, {
      ...common,
      value: { ...base, ...catalogPatch(directory, cache?.catalogId), version: 5 },
    });
    cache = mergeCatalog(cache, (await unbox(key, patch)).value);
    assert.deepEqual(cache.desktop, directory.desktop);
    fullBytes += full.length;
    leanBytes += patch.length;
  }
  assert(leanBytes < fullBytes);
  console.log(
    JSON.stringify({
      records: size,
      responses: 30,
      fullBytes,
      leanBytes,
      averageBytesSavedAfterFirst: Math.round((fullBytes - leanBytes) / 29),
    }),
  );
}
