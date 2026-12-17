import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { english } from "../web/english.ts";
import { resolveLanguage, preference } from "../web/locale.ts";
import { definitions } from "../src/commands.ts";

test("interface language is independent of model, script, region and pairing", () => {
  for (const tag of ["zh", "zh-SG", "zh-Hant-TW", "cmn-Hans", "yue-HK", "zh_CN"])
    expect(resolveLanguage("system", tag)).toBe("zh");
  for (const tag of ["en-GB", "en", "en-US", "fr-CA", "ja", "zhx"])
    expect(resolveLanguage("system", tag)).toBe("en");
  for (const raw of [null, undefined, "", {}, 42, "auto", "EN", "__proto__"])
    expect(preference(raw)).toBe("system");
  expect(resolveLanguage(preference("en"), "zh-CN")).toBe("en");
  expect(resolveLanguage(preference("zh"), "en-US")).toBe("zh");
});

test("each static Chinese control, accessible name and command has English copy", () => {
  const html = readFileSync(resolve(import.meta.dir, "../web/index.html"), "utf8");
  const source = [
    ...html.matchAll(/>([^<>]+)</g),
    ...html.matchAll(/(?:title|aria-label|aria-description|placeholder|alt|content)="([^"]+)"/g),
  ].map((m) => m[1].trim());
  const labels = [...source, ...definitions.flatMap((c) => [c.desc, c.hint])].filter(
    (v) => /\p{Script=Han}/u.test(v) && v !== "中文",
  );
  expect(labels.length).toBeGreaterThan(300);
  const missing = labels.filter(
    (v) => !Object.hasOwn(english, v) || !english[v as keyof typeof english].trim(),
  );
  expect([...new Set(missing)]).toEqual([]);
  const untranslated = Object.keys(english).filter((k) =>
    /\p{Script=Han}/u.test(english[k as keyof typeof english]),
  );
  expect(untranslated).toEqual([]);
});
