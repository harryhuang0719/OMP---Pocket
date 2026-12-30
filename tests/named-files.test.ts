import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { scratchRoot } from "./scratch.mjs";
import type { Activity } from "../src/activity.ts";
import type { Bridge } from "../src/collab.ts";
import { bindProject, Deliveries } from "../src/deliveries.ts";
import type { SavedTask } from "../src/library.ts";
import { Organizer } from "../src/organizer.ts";
import { PowerGuard } from "../src/power.ts";
import type { JournalSource } from "../src/records.ts";
import { Session } from "../src/session.ts";
import { deliveryLimit } from "../src/transfer.ts";

const noop = () => {};
function session(access: "control" | "view" = "control") {
  const s = new Session("合成会话", access, crypto.randomUUID(), noop, noop, noop);
  s.live = true;
  return s;
}
function reply(s: Session, text: string) {
  s.append("assistant", text);
  return s.snapshot().rows.at(-1)!.id;
}
function project(run: (o: { root: string; home: string; files: Deliveries }) => Promise<void> | void) {
  return async () => {
    const home = realpathSync(mkdtempSync(join(scratchRoot(), "opk-named-")));
    const root = join(home, "项目");
    try {
      mkdirSync(join(root, "docs"), { recursive: true });
      mkdirSync(join(home, "work"));
      await run({ root, home, files: new Deliveries(join(home, "work")) });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
}
const all = () => true;
const links = (paths: string[]) => paths.map((path) => "[打开](<" + path + ">)").join("\n");

test(
  "a file named in a reply opens from the session's own folder, unchanged",
  project(async ({ root, files }) => {
    const text = "# 报告\n正文";
    writeFileSync(join(root, "docs/报告 v2.md"), text);
    const s = session();
    bindProject(s, root);
    const forms = [
      "docs/报告 v2.md",
      "./docs/报告 v2.md",
      join(root, "docs/报告 v2.md"),
      "file://" + encodeURI(join(root, "docs/报告 v2.md")),
      "docs/%E6%8A%A5%E5%91%8A%20v2.md#L3",
      "docs/报告 v2.md:12",
      "docs/../docs/报告 v2.md",
    ];
    const id = reply(s, forms.map((f) => "[打开](" + f + ")").join("\n"));
    for (const path of forms) {
      const item = files.named(s, id, path);
      expect(item).toMatchObject({ name: "报告 v2.md", folder: "docs", size: Buffer.byteLength(text) });
      expect(JSON.stringify(item)).not.toContain(root);
      const got = await files.read(s, item.key, 0, all);
      expect(Buffer.from(got.bytes).toString()).toBe(text);
      expect(got.checksum).toBe(createHash("sha256").update(text).digest("hex"));
    }
    // It is not an output of the session: the list stays what it was.
    expect(files.list(s)).toEqual([]);
    await expect(files.read(s, files.named(s, id, forms[0]).key, 0, all)).resolves.toBeDefined();
  }),
);

test(
  "only words of an assistant reply in this session can name a file",
  project(({ root, files }) => {
    for (const n of ["a.md", "b.md"]) writeFileSync(join(root, "docs", n), "x");
    const s = session(),
      other = session();
    bindProject(s, root);
    bindProject(other, root);
    const id = reply(s, "见 [a](docs/a.md)");
    const foreign = reply(other, "见 [b](docs/b.md)");
    s.append("phone", "docs/b.md", crypto.randomUUID());
    const mine = s.snapshot().rows.at(-1)!.id;
    expect(files.named(s, id, "docs/a.md").name).toBe("a.md");
    for (const [row, path] of [
      [id, "docs/b.md"],
      [mine, "docs/b.md"],
      [foreign, "docs/b.md"],
      ["", "docs/a.md"],
      [crypto.randomUUID(), "docs/a.md"],
    ])
      expect(() => files.named(s, row, path)).toThrow("linkGone");
    const viewer = session("view");
    bindProject(viewer, root);
    expect(() => files.named(viewer, reply(viewer, "docs/a.md"), "docs/a.md")).toThrow("view");
    s.live = false;
    expect(() => files.named(s, id, "docs/a.md")).toThrow("closed");
  }),
);

test(
  "a part of a path that a reply names is not a name",
  project(({ root, files }) => {
    for (const n of ["report.md", "docs/report.md", "docs/my report.md", "b.md", "docs/a (1).md"])
      writeFileSync(join(root, n), n);
    const s = session();
    bindProject(s, root);
    const id = reply(
      s,
      '见 [报告](docs/report.md)、[二](<docs/my report.md>)、[三]( docs/a (1).md "标题")，和 `docs/b.md:3`。',
    );
    for (const path of ["docs/report.md", "docs/my report.md", "docs/a (1).md"])
      expect(files.named(s, id, path).folder).toBe("docs");
    for (const path of ["report.md", "b.md", "b.md:3", "/report.md", "docs/b.md"])
      expect(() => files.named(s, id, path)).toThrow("linkGone");
  }),
);

test(
  "a folder whose name differs in the case of a letter is another folder where the disk says so",
  project(({ home, files }) => {
    const mine = join(home, "Alpha"),
      other = join(home, "alpha");
    mkdirSync(mine);
    if (existsSync(other)) return; // This disk doesn't tell them apart.
    mkdirSync(join(other, "docs"), { recursive: true });
    writeFileSync(join(other, "docs/a.md"), "x");
    symlinkSync(join(other, "docs"), join(mine, "docs"));
    const s = session();
    bindProject(s, mine);
    expect(() => files.named(s, reply(s, "[a](docs/a.md)"), "docs/a.md")).toThrow("linkOutside");
  }),
);

test(
  "a path in the later part of a long reply counts too, also across the cut",
  project(({ root, files }) => {
    writeFileSync(join(root, "docs/late.md"), "x");
    writeFileSync(join(root, "docs/cut.md"), "x");
    const s = session();
    bindProject(s, root);
    const first = reply(s, "长".repeat(60000) + "\n[a](docs/late.md)");
    const row = s.snapshot().rows.at(-1)!;
    expect(row.more).toBeDefined();
    expect(row.text).not.toContain("docs/late.md");
    expect(files.named(s, first, "docs/late.md").name).toBe("late.md");
    const cut = row.more!.offset - 5;
    const second = reply(s, "长".repeat(cut - 4) + "[a](docs/cut.md)" + "长".repeat(60000));
    expect(files.named(s, second, "docs/cut.md").name).toBe("cut.md");
  }),
);

test(
  "nothing outside the folder is reachable, whatever the path looks like",
  project(({ root, home, files }) => {
    writeFileSync(join(home, "outside.md"), "x");
    mkdirSync(join(home, "项目2"));
    writeFileSync(join(home, "项目2/a.md"), "x");
    symlinkSync(join(home, "outside.md"), join(root, "docs/link.md"));
    symlinkSync(home, join(root, "up"));
    linkSync(join(home, "outside.md"), join(root, "docs/hard.md"));
    const s = session();
    bindProject(s, root);
    const outside = [
      "../outside.md",
      "docs/../../outside.md",
      "docs/%2e%2e/%2e%2e/outside.md",
      join(home, "outside.md"),
      join(home, "项目2/a.md"),
      "file://" + join(home, "outside.md"),
      "~/outside-of-pocket.md",
      "/etc/hosts.md",
      "docs/link.md",
      "up/outside.md",
    ];
    const id = reply(s, links(outside.concat("docs/hard.md", "docs/missing.md", "docs/a.exe")));
    for (const path of outside) expect(() => files.named(s, id, path)).toThrow("linkOutside");
    expect(() => files.named(s, id, "docs/hard.md")).toThrow("linkGone");
    expect(() => files.named(s, id, "docs/missing.md")).toThrow("linkGone");
    expect(() => files.named(s, id, "docs/a.exe")).toThrow("linkType");
  }),
);

test(
  "hidden files and files named like keys are refused before the disk is read",
  project(({ root, files }) => {
    mkdirSync(join(root, ".omp"));
    writeFileSync(join(root, ".omp/a.md"), "x");
    writeFileSync(join(root, "docs/client_secret.json"), "x");
    const s = session();
    bindProject(s, root);
    const named = [".omp/a.md", "docs/client_secret.json", "docs/no-such-password.txt", "docs/%2e%6fmp/a.md"];
    const id = reply(s, links(named));
    for (const path of named) expect(() => files.named(s, id, path)).toThrow("linkPrivate");
  }),
);

test(
  "empty, oversized and replaced files are not handed out",
  project(async ({ root, files }) => {
    const target = join(root, "docs/a.md");
    writeFileSync(join(root, "docs/empty.md"), "");
    writeFileSync(join(root, "docs/huge.zip"), Buffer.alloc(deliveryLimit + 1));
    writeFileSync(target, "one");
    const s = session();
    bindProject(s, root);
    const id = reply(s, links(["docs/empty.md", "docs/huge.zip", "docs/a.md"]));
    expect(() => files.named(s, id, "docs/empty.md")).toThrow("linkGone");
    expect(() => files.named(s, id, "docs/huge.zip")).toThrow("linkSize");
    const { key } = files.named(s, id, "docs/a.md");
    await expect(files.read(session(), key, 0, all)).rejects.toThrow("changed");
    writeFileSync(target + ".new", "two");
    renameSync(target + ".new", target);
    await expect(files.read(s, key, 0, all)).rejects.toThrow("changed");
    // A parent folder that became a link is refused as well.
    const again = files.named(s, id, "docs/a.md");
    renameSync(join(root, "docs"), join(root, "docs2"));
    symlinkSync(join(root, "docs2"), join(root, "docs"));
    await expect(files.read(s, again.key, 0, all)).rejects.toThrow("changed");
  }),
);

test(
  "a folder reported through a link, and another letter case, still find the file",
  project(({ root, home, files }) => {
    writeFileSync(join(root, "docs/Read Me.md"), "x");
    const alias = join(home, "alias");
    symlinkSync(root, alias);
    const s = session();
    bindProject(s, alias);
    const id = reply(s, links([join(alias, "docs/Read Me.md"), "docs/read me.md"]));
    expect(files.named(s, id, join(alias, "docs/Read Me.md")).folder).toBe("docs");
    if (process.platform === "darwin") expect(files.named(s, id, "docs/read me.md").name).toBe("Read Me.md");
  }),
);

test(
  "a session in the home folder keeps Library closed, one above it opens nothing",
  project(({ root, home, files }) => {
    mkdirSync(join(root, "Library/Mail"), { recursive: true });
    writeFileSync(join(root, "Library/Mail/a.md"), "x");
    writeFileSync(join(root, "docs/a.md"), "x");
    const inHome = new Deliveries(join(home, "work"), undefined, root);
    const s = session();
    bindProject(s, root);
    const id = reply(s, links(["Library/Mail/a.md", "docs/a.md"]));
    expect(files.named(s, id, "Library/Mail/a.md").name).toBe("a.md");
    expect(inHome.named(s, id, "docs/a.md").name).toBe("a.md");
    expect(() => inHome.named(s, id, "Library/Mail/a.md")).toThrow("linkPrivate");
    const above = session();
    bindProject(above, home);
    const other = reply(above, links(["项目/docs/a.md"]));
    expect(() => inHome.named(above, other, "项目/docs/a.md")).toThrow("linkOutside");
    expect(files.named(above, other, "项目/docs/a.md").folder).toBe("项目/docs");
  }),
);

test(
  "an isolated workspace uses its own folder, and a session without one opens nothing",
  project(({ home, files }) => {
    const dir = join(home, "work/12345678");
    mkdirSync(join(dir, "out"), { recursive: true });
    writeFileSync(join(dir, "out/a.csv"), "a,b");
    const s = session();
    s.updateInfo({ short: "12345678", kind: "workspace" });
    expect(files.named(s, reply(s, "`out/a.csv`"), "out/a.csv")).toMatchObject({
      name: "a.csv",
      folder: "out",
    });
    const loose = session();
    expect(() => files.named(loose, reply(loose, "`out/a.csv`"), "out/a.csv")).toThrow("noProject");
  }),
);

test(
  "many opened files do not push out the outputs, and the oldest name expires",
  project(async ({ root, files }) => {
    mkdirSync(join(root, "Pocket-Out"));
    writeFileSync(join(root, "Pocket-Out/final.csv"), "a,b");
    const names = Array.from({ length: 70 }, (_, i) => "docs/n" + i + ".md");
    for (const n of names) writeFileSync(join(root, dirname(n), basename(n)), n);
    const s = session();
    bindProject(s, root);
    const id = reply(s, links(names));
    const [output] = files.list(s);
    const keys = names.map((n) => files.named(s, id, n).key);
    await expect(files.read(s, output.key, 0, all)).resolves.toBeDefined();
    await expect(files.read(s, keys.at(-1)!, 0, all)).resolves.toBeDefined();
    await expect(files.read(s, keys[0], 0, all)).rejects.toThrow("changed");
  }),
);

test(
  "the saved reply of a closed session names files under the same rules, for that task only",
  project(async ({ root, files }) => {
    writeFileSync(join(root, "docs/a.md"), "正文");
    writeFileSync(join(root, "docs/b.md"), "其他");
    const task = { id: crypto.randomUUID(), room: crypto.randomUUID(), outputs: [] } as unknown as SavedTask;
    const other = { ...task, id: crypto.randomUUID() };
    const source = { ref: "m:12345678-1234", alias: "合成", file: "", cwd: root } as unknown as JournalSource;
    const answer = "见 [a](docs/a.md) 和 [外](../x.md)";
    const item = files.namedPast(task, source, answer, "docs/a.md");
    expect(item).toMatchObject({ name: "a.md", folder: "docs" });
    expect(() => files.namedPast(task, source, answer, "docs/b.md")).toThrow("linkGone");
    expect(() => files.namedPast(task, source, answer, "../x.md")).toThrow("linkOutside");
    expect(() => files.namedPast(task, source, "", "")).toThrow("linkGone");
    expect([files.opens(task.id, item.key), files.opens(other.id, item.key)]).toEqual([true, false]);
    const got = await files.pastFile(task.id, item.key, 0, all);
    expect(Buffer.from(got.bytes).toString()).toBe("正文");
    expect(() => files.pastFile(other.id, item.key, 0, all)).toThrow("recordGone");
  }),
);

test(
  "one device goes on reading a named file while another one opens the same result",
  project(async ({ root, files }) => {
    writeFileSync(join(root, "docs/a.md"), "正文");
    mkdirSync(join(root, "Pocket-Out"));
    writeFileSync(join(root, "Pocket-Out/final.csv"), "a,b");
    const live = session();
    bindProject(live, root);
    const [output] = files.list(live),
      task = { id: crypto.randomUUID(), room: live.id, outputs: [output!.key] } as unknown as SavedTask,
      source = { ref: "m:12345678-1234", alias: "合成", file: "", cwd: root } as unknown as JournalSource,
      opens = () => files.recover(task, source);
    opens();
    const { key } = files.namedPast(task, source, "见 [a](docs/a.md)", "docs/a.md"),
      reading = files.pastFile(task.id, key, 0, all);
    expect(opens()).toHaveLength(1);
    expect(Buffer.from((await reading).bytes).toString()).toBe("正文");
    expect(files.opens(task.id, key)).toBe(true);
    expect(Buffer.from((await files.pastFile(task.id, key, 0, all)).bytes).toString()).toBe("正文");
    await expect(files.pastFile(task.id, output!.key, 0, all)).resolves.toBeDefined();
  }),
);

test(
  "a file made during a turn is its result, also when the folder was looked at before the turn was reported",
  project(({ home, files }) => {
    const data = join(home, "data"),
      out = join(home, "work/12345678/Pocket-Out"),
      id = crypto.randomUUID();
    mkdirSync(data, { mode: 0o700 });
    mkdirSync(out, { recursive: true });
    const s = session();
    s.updateInfo({ short: "12345678", kind: "workspace" });
    const bridge = { change: noop, sessions: new Map([[s.id, s]]) } as unknown as Bridge;
    const organizer = new Organizer({
      data,
      work: join(home, "work"),
      bridge,
      deliveries: files,
      mac: () => undefined,
      shelf: () => [{ id, alias: "合成会话", short: "12345678", last: 1 }],
      test: true,
      profile: async () => ({ skills: [] }),
      power: new PowerGuard(noop as never, false),
    });
    const turn = (kind: Activity["kind"], start: number, at: number): Activity => ({
      room: s.id,
      kind,
      start,
      at,
      steps: 0,
      seq: at,
    });
    const made = (path: string, at: number) => {
      writeFileSync(join(out, path), "a,b,c");
      utimesSync(join(out, path), at / 1000, at / 1000);
    };
    const now = Date.now(),
      results = () => organizer.view(true).completed.map((t) => t.count);
    made("旧的.csv", now - 90000);
    organizer.sample(now - 60000);
    // Who began a turn can show late. The turn is then reported when it ends, start and end at once.
    made("新的.csv", now - 30000);
    reply(s, "做好了，见附件。");
    organizer.sample(now - 29000);
    organizer.observe(turn("started", now - 31000, now - 28000));
    organizer.observe(turn("finished", now - 31000, now - 28000));
    expect(results()).toEqual([1]);
    // What was there before the next turn is not a result of that one.
    reply(s, "没有新文件。");
    organizer.sample(now - 15000);
    organizer.observe(turn("started", now - 10000, now - 10000));
    organizer.observe(turn("finished", now - 10000, now - 5000));
    expect(results()).toEqual([0, 1]);
    // Neither is a file that someone put there between the two turns, with a later date on it.
    made("别人放的.csv", now + 60000);
    organizer.sample(now);
    reply(s, "还是没有。");
    organizer.observe(turn("started", now + 1000, now + 1000));
    organizer.observe(turn("finished", now + 1000, now + 2000));
    expect(results()).toEqual([0, 0, 1]);
  }),
);
