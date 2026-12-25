// An actual OMP and a temporary Mac profile, no network model or user project.
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { launchFixture, ASK_CHECK, ASK_TEXT, ASK_MANY, until, pause } from "../scripts/fixture.ts";
import { makeBridge, hosts } from "../src/collab.ts";
import { Desk } from "../src/desk.ts";
import { savedSessions } from "../src/mac-catalog.ts";
import { privatePanes } from "../src/mac-windows.ts";
import { stopTmux } from "./tmux.ts";
const b = makeBridge(),
  f = await launchFixture(b.relay, "control", true, "yolo", true);
const data = join(f.home, ".local/share/omp-pocket"),
  work = join(f.home, "Workspaces/OMP-Pocket"),
  mux = join(data, "mac.tmux.sock");
let enabled = true;
const d = new Desk(b, {
  data,
  work,
  mac: f,
  fixture: f,
  discoverMac: true,
  picker: { agent: f.agent, home: f.home },
  model: "pocketlocal/echo-test",
  nativeNew: () => enabled,
});
const root = join(f.home, "Example Project"),
  store = d.projects;
try {
  mkdirSync(root, { mode: 0o755 });
  const before = lstatSync(root).mode;
  await until(() => b.pending() > 0, "native foreground");
  const add = { action: "add", root, name: "样本项目", skills: ["code-review"], thinking: "off" };
  const [project] = store.local(add);
  assert.equal(store.local(add)[0].id, project.id);
  assert.equal(lstatSync(root).mode, before);
  assert.deepEqual((await d.projectHub()).projects, [
    {
      id: project.id,
      name: project.name,
      available: true,
      keys: [],
      materials: { items: 0, versions: 0, updated: 0 },
    },
  ]);
  assert(!JSON.stringify(d.projectCards()).includes(f.home));
  const linked = join(f.home, "project-link");
  symlinkSync(root, linked);
  for (const path of [linked, f.home, "/", join(root, "missing")])
    assert.throws(() => store.local({ ...add, root: path }), /projectPath/);
  assert.throws(() => store.local({ ...add, model: "--no-extensions" }));
  const launch = (id: string, key = crypto.randomUUID()) =>
    d.command("", key, "/new 实验会话", () => true, false, true, id);
  await assert.rejects(launch(root), /format/);
  enabled = false;
  await assert.rejects(launch(project.id), /newMode/);
  await assert.rejects(d.projectHub(), /newMode/);
  assert.throws(() => d.projectHeadings(project.id), /newMode/);
  enabled = true;
  const tx = crypto.randomUUID();
  const req = await launch(project.id, tx);
  assert.equal((await launch(project.id, tx)).select, req.select);
  const r = b.sessions.get(req.select!)!;
  assert(r?.live && r.info?.macKey && r.info.windowId);
  const records = [...savedSessions(f.agent).values()].filter((v) => v.cwd === root);
  assert.equal(records.length, 1);
  const record = records[0];
  assert(!record.file.includes("Workspaces"));
  assert.equal(JSON.parse(readFileSync(record.file, "utf8").split("\n")[0]).cwd, root);
  assert(d.projectCards()[0].keys.includes(r.info.macKey!));
  const hub = await d.projectHub();
  assert(!JSON.stringify(hub).includes(f.home));
  assert.deepEqual(hub.projects[0].keys, [r.info.macKey]);
  assert.equal(privatePanes(mux, f).size, 1);
  const stats = d.usage();
  assert.equal(stats.length, 1);
  assert.equal(stats[0].token, r.info.windowId);
  assert(stats[0].memoryMB && stats[0].memoryMB > 0);
  assert.equal(stats[0].idleMs, 0);
  assert.equal(hosts(f).find((h) => h.sessionId === record.id)?.cwd, root);
  assert.equal(f.requests.length, 0);
  console.log(
    "PASS registry, no path from clients, exact native cwd, preset, one launch per tx and no inference",
  );
  for (const [input, choice, expected] of [
    [ASK_CHECK, "表格", "收到选择：表格"],
    [ASK_TEXT, "复核稿", "收到标题：复核稿"],
  ]) {
    r.send(crypto.randomUUID(), "followUp", input);
    await until(() => !!r.snapshot().question, "waiting");
    const id = r.snapshot().question!.id,
      q = r.readQuestion(id);
    assert(!JSON.stringify(r.snapshot().question).includes(q.title));
    assert(!JSON.stringify(await d.projectHub()).includes(q.title));
    assert.equal(
      d.projectHeadings(project.id).questions.find((item) => item.room === r.id && item.key === id)?.title,
      q.title.trim().replace(/\s+/g, " "),
    );
    const value = q.kind === "select" ? q.choices.findIndex((o) => o.label === choice) : choice;
    assert.throws(() => r.reply(id, q.kind === "select" ? 99 : ""), /answer/);
    assert.equal(r.reply(id, value).status, "submitted");
    assert.throws(() => r.reply(id, value), /answered|resolved/);
    await until(() => !r.busy && r.snapshot().rows.some((row) => row.text.includes(expected)), "round trip");
    assert.throws(() => r.reply(id, value), /resolved/);
    await pause(300);
  }
  console.log("PASS real Collab choice and editor, expiry, duplicate and stale response protection");
  r.send(crypto.randomUUID(), "followUp", ASK_MANY);
  let previous = "";
  for (const [index, item] of ["名称", "日期", "Next →"].entries()) {
    await until(
      () => {
        const q = r.snapshot().question;
        return !!q && !q.sent && q.id !== previous;
      },
      "new question from Mac",
      12000,
    );
    const key = r.snapshot().question!.id,
      q = r.readQuestion(key);
    assert(q.kind === "select" && q.multiple, JSON.stringify(q));
    assert.equal(q.checked.length, index);
    const choice = q.choices.findIndex((v) => v.label.includes(item));
    assert(choice >= 0, JSON.stringify(q));
    r.reply(key, choice);
    previous = key;
  }
  await until(
    () => !r.busy && r.snapshot().rows.some((row) => row.text.includes("两个选项已收到")),
    "confirmed checkbox round trip",
    10000,
  );
  console.log("PASS two confirmed checkbox changes with fresh IDs, then explicit finish");
  mkdirSync(join(root, "Pocket-Out"));
  writeFileSync(join(root, "Pocket-Out", "output.txt"), "local sample");
  const list = d.deliveries.list(r);
  assert(list.some((x) => x.name === "output.txt"));
  await pause(700);
  await d.park(r.info.macKey, r.info.windowId, () => true);
  assert.equal(privatePanes(mux, f).size, 0);
  assert(!existsSync(join(data, "mac-start-" + record.id + ".json")));
  assert.equal(d.selected, "");
  await d.command("", crypto.randomUUID(), "/mac");
  const resumed = await d.preview(record.id.slice(0, 13), () => true);
  assert.equal(resumed.sessionId, record.id);
  assert(d.projectCards()[0].keys.includes(record.id.slice(0, 13)));
  assert.deepEqual((await d.projectHub()).projects[0].keys, [record.id.slice(0, 13)]);
  assert.equal(privatePanes(mux, f).size, 0);
  console.log("PASS project deliverables, release and preview after closing");
  renameSync(root, root + "-old");
  mkdirSync(root, { mode: 0o700 });

  await assert.rejects(launch(project.id), /projectChanged/);
  assert.equal(d.projectCards()[0].available, false);
  const stale = (await d.projectHub()).projects[0];
  assert(!stale.available && !stale.materials && !stale.keys.length);
  assert.throws(() => d.projectHeadings(project.id), /projectChanged/);
  store.local({ action: "remove", name: project.name });
  assert.equal(d.projectCards().length, 0);
  await assert.rejects(launch(project.id), /projectChanged/);
  console.log("PASS moved, replaced and withdrawn project launch targets are no longer eligible");
  const create = (name: string, tx = crypto.randomUUID(), active = true) =>
    d.createProject(name, tx, () => active);
  const parent = join(work, "Projects");
  const linkRoot = join(f.home, "Existing");
  mkdirSync(linkRoot, { mode: 0o700 });
  for (const name of [
    "",
    "...",
    "/tmp",
    "../abc",
    "abc/def",
    "abc\\def",
    ".secret",
    "bad\n",
    "x".repeat(35),
    " 选项",
  ])
    assert.throws(() => create(name), /projectName/);
  enabled = false;
  assert.throws(() => create("未授权"), /newMode/);
  enabled = true;
  assert.throws(() => create("旧控制权", crypto.randomUUID(), false), /stale/);
  assert(!existsSync(parent));
  symlinkSync(linkRoot, parent);
  assert.throws(() => create("链接目录"), /projectPath/);
  assert(!existsSync(join(linkRoot, "链接目录")));
  renameSync(parent, parent + "-link");
  const key = crypto.randomUUID(),
    initial = create("项目试用", key);
  const path = join(parent, "项目试用");
  assert.equal(lstatSync(path).mode & 0o777, 0o700);
  assert.equal(store.lookup(initial.id).root, path);
  assert.deepEqual(initial, create("项目试用", key));
  assert.throws(() => create("另一项", key), /conflict/);
  assert.throws(() => create("项目试用"), /projectExists/);
  mkdirSync(join(parent, "同名"), { mode: 0o700 });
  assert.throws(() => create("同名"), /projectExists/);
  symlinkSync(linkRoot, join(parent, "不要接入"));
  assert.throws(() => create("不要接入"), /projectExists/);
  assert.equal(d.projectCards().length, 1);
  assert.equal(privatePanes(mux, f).size, 0);
  const started = await launch(initial.id);
  const next = b.sessions.get(started.select!)!;
  assert(next?.live && next.info?.windowId && next.info.macKey);
  assert(hosts(f).some((h) => h.cwd === path && h.sessionId.startsWith(next.info!.macKey!)));
  await d.park(next.info.macKey, next.info.windowId, () => true);
  assert.equal(privatePanes(mux, f).size, 0);
  store.local({ action: "remove", name: "项目试用" });
  assert(existsSync(path));
  assert.throws(() => create("项目试用", key), /projectChanged/);
  assert.throws(() => create("项目试用"), /projectExists/);
  console.log(
    "PASS mobile-created project stays under private work, no existing path or symlink, real native cwd, close preserves original",
  );
} finally {
  await d.shutdown();
  b.close();
  stopTmux(mux);
  await f.close();
}
