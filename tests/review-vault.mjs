// Exercise real IndexedDB and non-exportable WebCrypto keys in two pages
// of a single browser profile. Every HTTP response is stubbed on loopback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { webkit, chromium } from "playwright";
const js = execFileSync(
  "bun",
  ["--no-env-file", "build", "web/review-vault.ts", "--target=browser", "--minify"],
  {
    cwd: resolve(import.meta.dirname, ".."),
    encoding: "utf8",
    maxBuffer: 6 * 1024 * 1024,
  },
);
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch();
  try {
    const c = await browser.newContext();
    const origin = "http://127.0.0.1:35323";
    await c.route("**/*", (r) => {
      const u = r.request().url();
      if (u === origin + "/vault.js") return r.fulfill({ contentType: "application/javascript", body: js });
      if (u === origin + "/")
        return r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Test</title>" });
      return r.abort();
    });
    const open = async () => {
      const p = await c.newPage();
      await p.goto(origin);
      await p.evaluate(async () => {
        const { ReviewVault } = await import("/vault.js");
        const a = "a".repeat(64),
          b = "b".repeat(64);
        const errors = [];
        const v = new ReviewVault((conflict) => errors.push(conflict));
        const load = async (id = a) => (await v.load(id))?.value?.notes[0]?.text;
        const write = (s, id = a, until) =>
          v.write(
            id,
            {
              notes: [
                {
                  file: { name: "Example.txt", folder: "Pocket-Out", key: "test", size: 1, modified: 98 },
                  place: { index: 0, zoom: 1, left: 0, top: 0 },
                  mark: { where: "正文" },
                  id: crypto.randomUUID(),
                  text: s,
                },
              ],
              rounds: [],
            },
            until,
          );
        const run = async (fn) => {
          const db = await new Promise((ok, fail) => {
            const q = indexedDB.open("omp-pocket-local");
            q.onsuccess = () => ok(q.result);
            q.onerror = () => fail(q.error);
          });
          try {
            await new Promise((ok, fail) => {
              const tx = db.transaction("keys", "readwrite");
              tx.oncomplete = ok;
              tx.onabort = () => fail(tx.error);
              fn(tx.objectStore("keys"), "review-v1:" + a, "review-v1:" + b);
            });
          } finally {
            db.close();
          }
        };
        window.probe = { a, b, v, load, write, errors, run };
      });
      return p;
    };
    const a = await open(),
      b = await open();
    await a.evaluate(() => probe.write("first"));
    assert.equal(await b.evaluate(() => probe.load()), "first");
    await a.evaluate(() => Promise.all(Array.from({ length: 36 }, (_, i) => probe.write("revision " + i))));
    await b.evaluate(() => probe.write("stale"));
    assert(await b.evaluate(() => probe.v.conflicted(probe.a)));
    assert.equal(await a.evaluate(() => probe.load()), "revision 35");
    await b.evaluate(() => probe.load());
    await a.evaluate(() => probe.v.erase(probe.a));
    await b.evaluate(() => probe.write("do not resurrect"));
    assert.equal(await a.evaluate(() => probe.load()), undefined);
    assert.deepEqual(await b.evaluate(() => probe.errors), [true, true]);
    await a.evaluate(async () => {
      await probe.write("private");
      await probe.run((store, from, to) => {
        const q = store.get(from);
        q.onsuccess = () => store.put(q.result, to);
      });
    });
    assert.equal(await a.evaluate(() => probe.load(probe.b)), undefined);
    assert.deepEqual(await a.evaluate(() => probe.errors), [false]);
    await a.evaluate(() =>
      probe.run((store, key) => {
        const q = store.get(key);
        q.onsuccess = () => store.put({ ...q.result, until: q.result.until - 1000 }, key);
      }),
    );
    assert.equal(await a.evaluate(() => probe.load()), undefined);
    assert.deepEqual(await a.evaluate(() => probe.errors), [false, false]);
    await a.evaluate(async () => {
      probe.v.preference(false);
      probe.v.preference(true);
      await probe.write("expired", probe.a, Date.now() - 1000);
    });
    assert.equal(await a.evaluate(() => probe.load()), undefined);
    await a.evaluate(async () => {
      const w = probe.write("disable while writing");
      probe.v.preference(false);
      await w;
      probe.v.preference(true);
    });
    assert.equal(await a.evaluate(() => probe.load()), undefined);
    console.log(
      engine.name(),
      "PASS latest edit, stale tab write/delete conflict, slot and TTL authentication, expiry and disabling during encryption",
    );
  } finally {
    await browser.close();
  }
}
