import { expect, test } from "bun:test";
import { pieces, privatePath, readings, webAddress, type Piece } from "../src/links.ts";

const links = (text: string, files = true) =>
  pieces(text, files).filter((p) => typeof p !== "string" && p.kind !== "bold") as Exclude<Piece, string>[];
const web = (text: string) => links(text).flatMap((p) => (p.kind === "web" ? [p.url.href] : []));
const files = (text: string) => links(text).flatMap((p) => (p.kind === "file" ? [p.path] : []));
const plain = (list: Piece[]): string =>
  list
    .map((p) =>
      typeof p === "string" ? p : p.kind === "bold" ? "**" + p.text + "**" : "text" in p ? p.text : p.label,
    )
    .join("");

test("web addresses become links and lose only the punctuation around them", () => {
  expect(web("见 https://example.com/a?b=1#c。")).toEqual(["https://example.com/a?b=1#c"]);
  expect(web("(https://example.com/a_(b)), then https://example.org.")).toEqual([
    "https://example.com/a_(b)",
    "https://example.org/",
  ]);
  expect(web('[报告](https://example.com/x "标题") 和 <https://example.org/y>')).toEqual([
    "https://example.com/x",
    "https://example.org/y",
  ]);
  expect(web("**[重点](https://example.com/x)**")).toEqual([]);
  const bold = pieces("**[重点](https://example.com/x)**", true)[0];
  expect(bold).toEqual({ kind: "bold", text: "[重点](https://example.com/x)" });
  expect(web("`https://example.com/x`")).toEqual(["https://example.com/x"]);
  expect(web("![图](https://example.com/a.png)")).toEqual(["https://example.com/a.png"]);
});

test("an address that is unsafe or cannot work on a phone stays text", () => {
  for (const bad of [
    "[x](javascript:alert(1))",
    "[x](data:text/html,1)",
    "[x](blob:https://example.com/1)",
    "[x](vbscript:1)",
    "[x](//example.com/a)",
    "[x](https://bank.example@evil.example/)",
    "https://user:" + "pw@example.com/",
    "http://localhost:5173/",
    "http://127.0.0.1:3000/a",
    "http://[::1]:3000/",
    "http://0.0.0.0/",
    "[x](https://example.com/\u202egpj.exe)",
    "[x](https://)",
  ]) {
    expect(web(bad)).toEqual([]);
    expect(plain(pieces(bad, true)).replace(/\*\*/g, "")).toBe(bad);
  }
  expect(webAddress("https://example.com/" + "a".repeat(3000))).toBeUndefined();
});

test("files are recognised from links and from code that contains a folder", () => {
  expect(files("[报告](docs/报告 v2.docx)、[原稿](</Users/alex/p/a (1).md>)")).toEqual([
    "docs/报告 v2.docx",
    "/Users/alex/p/a (1).md",
  ]);
  expect(files("改了 `web/ui.ts:12` 和 `./out/a.csv`")).toEqual(["web/ui.ts:12", "./out/a.csv"]);
  expect(files("![截图](file:///Users/alex/p/%E5%9B%BE.png)")).toEqual([
    "file:///Users/alex/p/%E5%9B%BE.png",
  ]);
  // In real replies none of the bare names could be found, so they are not offered.
  expect(files("`package.json` `README.md` `web/*.ts` `cat docs/a.md` `docs/`")).toEqual([]);
  expect(
    files("[a](docs/a.exe) [b](#part) [c](mailto:x@example.com) [d](.env) [e](keys/id_rsa.txt)"),
  ).toEqual([]);
  expect(files("[a](notes/../../x/.ssh/a.txt)")).toEqual([]);
  expect(links("[a](docs/a.md) `docs/b.md`", false).every((p) => p.kind === "code")).toBeTrue();
  expect(plain(pieces("[a](docs/a.md)", false))).toBe("[a](docs/a.md)");
});

test("text that only resembles a link is returned unchanged", () => {
  for (const text of [
    "\\[ a_1 \\](b)",
    "区间 $[0,1](x)$ 内",
    "数组 a[1](2)",
    "[未闭合](docs/a.md",
    "[ ] 待办 (docs/a.md)",
    "[".repeat(4000),
    "[a](".repeat(2000),
  ]) {
    const start = performance.now();
    expect(plain(pieces(text, true))).toBe(text);
    expect(performance.now() - start).toBeLessThan(400);
  }
});

test("one written path has a small, ordered set of readings", () => {
  expect(readings("docs/a.md")).toEqual(["docs/a.md"]);
  expect(readings("src/a.ts:12")).toEqual(["src/a.ts"]);
  expect(readings("src/a.ts:12:3")).toEqual(["src/a.ts"]);
  expect(readings("src/a.ts:12-20")).toEqual(["src/a.ts"]);
  expect(readings("docs/a.md#L3")).toEqual(["docs/a.md"]);
  expect(readings("docs/a%20b.md")).toEqual(["docs/a%20b.md", "docs/a b.md"]);
  expect(readings("docs/C#.md")).toEqual(["docs/C#.md"]);
  expect(readings("file:///tmp/a.md")).toEqual(["/tmp/a.md"]);
  expect(readings("file://localhost/tmp/a.md")).toEqual(["/tmp/a.md"]);
  for (const bad of [
    "file://server/share/a.md",
    "https://example.com/a.md",
    "a\\b.md",
    "a\u202e.md",
    "a%00.md",
    "",
  ])
    expect(readings(bad)).toEqual([]);
});

test("hidden files and files named like keys are never offered", () => {
  for (const bad of [
    ".env",
    "a/.git/config.json",
    ".omp/notes.md",
    "secrets/a.md",
    "client_secret.json",
    "service-account.json",
    "credentials.csv",
    "apiKey.txt",
    "API-Keys.md",
    "my passwords.xlsx",
    "id_ed25519.txt",
    "token.txt",
    "github_token.json",
    "auth.json",
    "cookies.txt",
    "数据库密码.md",
    "私钥备份.txt",
    // The same names as programs write them.
    "docs/serviceAccountKey.json",
    "docs/clientSecret.json",
    "docs/dbPassword.txt",
    "awsAPIKey.csv",
    "accessTokens.json",
    "mySecrets/a.md",
  ])
    expect([bad, privatePath(bad)]).toEqual([bad, true]);
  for (const good of [
    "./docs/a.md",
    "../docs/a.md",
    "docs/token_usage.csv",
    "src/auth.ts",
    "design-tokens.css",
    "docs/keyboard.md",
    "monkeys.csv",
    "secretary.md",
    // Program text about such things is no key.
    "src/PasswordField.tsx",
    "src/apiKeyForm.ts",
    "docs/TokenUsage.csv",
    "docs/MonkeyBusiness.md",
  ])
    expect([good, privatePath(good)]).toEqual([good, false]);
});

test("a formula stays whole: no address or file inside it becomes a link", () => {
  for (const formula of [
    "$\\href{https://invalid.example}{blocked}$",
    "$$\\url{https://invalid.example} [a](docs/a.md)$$",
    "\\(\\href{https://invalid.example}{x}\\)",
    "\\[ \\text{[a](docs/a.md)} \\]",
  ])
    expect(pieces("见 " + formula + " 。", true)).toEqual(["见 " + formula + " 。"]);
  // Prices and variables next to a link are no formula.
  const kinds = (text: string) => pieces(text, true).flatMap((p) => (typeof p === "string" ? [] : [p.kind]));
  expect(kinds("从 $20 到 $30，见 https://example.com/a")).toEqual(["web"]);
  expect(kinds("$HOME，见 [周报](docs/a.md)，$PATH")).toEqual(["file"]);
});
