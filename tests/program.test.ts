import { afterEach, expect, test } from "bun:test";
import { otherVersion, programFile } from "../web/program.ts";

const before = globalThis.document;
afterEach(() => void (globalThis.document = before));

test("a part that is loaded later comes under its hashed name, until the computer has another version", () => {
  const content = "/v/0123456789abcdef/mermaid.js /v/fedcba9876543210/pdf.min.mjs";
  globalThis.document = { querySelector: () => ({ content }) } as unknown as Document;
  expect(programFile("mermaid.js")).toBe("/v/0123456789abcdef/mermaid.js");
  expect(programFile("pdf.worker.min.mjs")).toBe("/pdf.worker.min.mjs");
  // Any version of Pocket knows the plain names. One before 2.11.0 knows no others.
  otherVersion();
  expect(programFile("mermaid.js")).toBe("/mermaid.js");
});
