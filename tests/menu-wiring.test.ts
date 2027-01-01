import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// No test compiles macos/Pocket.swift: that would be the app itself. So at least its words are looked at, in
// the places where a mistake would start a service that the owner has stopped, or leave a reminder behind.
const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const app = read("macos/Pocket.swift").split("\n");
const swift = readdirSync(join(root, "macos"))
  .filter((file) => file.endsWith(".swift"))
  .sort();

// The one line that has these words, and the block that it opens: up to the brace below its own first letter.
const at = (words: string) => {
  const found = app.flatMap((line, n) => (line.includes(words) ? [n] : []));
  expect([words, found.length]).toEqual([words, 1]);
  return found[0]!;
};
const line = (words: string) => app[at(words)]!;
const block = (words: string) => {
  const from = at(words),
    end = app.indexOf(/^ */.exec(app[from]!)![0] + "}", from);
  expect(end, words).toBeGreaterThan(from);
  return app.slice(from, end).join("\n");
};

test("only a start and an opening by the owner start the service, and a notification does not", () => {
  // Every start and stop that the app knows: the gate, the menu, and the stop of the menu.
  const calls = [...app.join("\n").matchAll(/runService\((.*?)\)/g)].map((m) => m[1]);
  expect(calls).toEqual(['"login"', '"start"', '"menu-stop"', "_ command: String"]);
  expect(block("parts.login.start = {")).toContain(
    'if let self, !self.busy, self.stage != "已停止" { self.runService("login") }',
  );
  expect(line("func launchService()")).toContain('runService("start")');
  expect(line("parts.login.began(.launch")).toContain(
    "byNotification: notification.userInfo?[NSApplication.launchUserNotificationUserInfoKey] != nil)",
  );
  expect(block("func applicationShouldHandleReopen")).toContain("parts.login.began(.reopen)");
  // Later, and the answer that started the app is lost.
  expect(line("func applicationWillFinishLaunching")).toContain("parts.prepare()");
});
test("the app takes its reminders away when it ends and when it has stopped the service", () => {
  expect(line("func applicationWillTerminate")).toContain("parts.reminders.clear()");
  expect(block("private func runService")).toContain(
    "if stopping && result == 0 { self.parts.reminders.clear() }",
  );
});
test("no dialog of the app is opened from the main queue", () => {
  // Nothing else of that queue runs until the dialog is closed, and the system may ask the app there whether
  // to display a reminder.
  for (const file of swift)
    expect([file, read("macos/" + file).includes("DispatchQueue.main")]).toEqual([file, false]);
  // By later(): given to soon() a dialog holds back what was given to soon() in the same moment.
  expect(block("private func runService")).toContain("later { [weak self] in");
  expect(read("macos/Projects.swift")).toMatch(
    /client\.request\(action\) \}\n( *\/\/.*\n)* *later \{ \[weak self\] in/,
  );
});
test("three questions fit into the time after which the service counts the app as gone", () => {
  const pace = /let questionPace: TimeInterval = (\d+)\n/.exec(read("macos/Waiting.swift"))![1];
  const gone = /\basking = ([\d_]+)/.exec(read("src/desk.ts"))![1]!.replaceAll("_", "");
  // The timer may come a tenth late.
  expect(3 * Number(pace) * 1100).toBeLessThanOrEqual(Number(gone));
});
test("the app and its test are built from every Swift file there is", () => {
  const named = (path: string, file: RegExp) => [...read(path).matchAll(file)].map((m) => m[1]).sort();
  expect(named("macos/build.sh", /macos\/(\w+\.swift)/g)).toEqual(swift);
  expect(named("tests/setup.py", /"(\w+\.swift)"/g)).toEqual(swift.filter((file) => file !== "Pocket.swift"));
});

test("the two files that see the names of devices and programs write nothing down", () => {
  // macos/Owner.swift compares these names and macos/System.swift hands them over. SECURITY.md says that they
  // never leave the app, so neither file logs, prints or stores anything.
  for (const file of ["macos/Owner.swift", "macos/System.swift"])
    expect([file, /NSLog|os_log|Logger\(|print\(|UserDefaults/.exec(read(file))?.[0]]).toEqual([
      file,
      undefined,
    ]);
});
