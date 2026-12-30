import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  lutimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { controlSocket } from "../src/console.ts";
import { createService } from "../src/service.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
import { clearStaging, stagingFolder } from "../src/staging.ts";
import { scratchRoot } from "./scratch.mjs";

test("owner stop rechecks approvals, rejects stale confirmations and thaws failed stops", async () => {
  const home = mkdtempSync(join(scratchRoot(), "opk-stop-"));
  const root = join(home, ".config/omp-pocket");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const devices = new Devices(root);
  const app = await createService({
    trial: {
      socket: join(root, "pocket.sock"),
      allow: async () => false,
      ensureRoom: async () => {
        throw Error("unexpected room");
      },
      terminal: {
        devices,
        port: 0,
        open: (bridge) => new Desk(bridge, { work: join(home, "work"), data: join(home, "data") }),
      },
    },
  });
  const owner = join(root, "control.sock");
  const other = join(root, "operator.sock");
  let calls = 0;
  const direct = controlSocket(owner, app, devices, () => ({}), {
    status: () => "registered",
    start: () => {
      throw Error("unexpected start");
    },
    stop: () => {
      calls++;
      if (calls === 1) throw Error("operator refused");
    },
  });
  const external = controlSocket(other, app, devices, () => ({}));
  const post = (unix: string, path: string, data = {}, headers = {}) =>
    fetch("http://localhost" + path, {
      unix,
      method: "POST",
      headers: { host: "pocket.local", ...headers },
      body: JSON.stringify(data),
    });
  try {
    const state = await fetch("http://localhost/state", { unix: owner, headers: { host: "pocket.local" } });
    expect(((await state.json()) as { bun: string }).bun).toBe(Bun.version);
    const check = "/shutdown/check";
    const checked = "/shutdown/checked";
    const cancel = "/shutdown/cancel";
    for (const path of [check, checked, cancel]) {
      expect((await post(owner, path, {}, { origin: app.origin })).status).toBe(403);
      expect((await post(other, path, {}, { forwarded: "for=localhost" })).status).toBe(403);
    }
    type Check = { managed: boolean; instance: string };
    const managed = (await (await post(owner, check)).json()) as Check;
    const remote = (await (await post(other, check)).json()) as Check;
    expect(managed.managed).toBe(true);
    expect(remote.managed).toBe(false);
    const request = { confirm: true, instance: managed.instance };
    expect((await post(owner, checked, { instance: managed.instance })).status).toBe(409);
    expect((await post(other, checked, request)).status).toBe(409);
    devices.admission("B" + "a".repeat(86));
    expect((await post(owner, checked, request)).status).toBe(409);
    expect((await post(owner, "/shutdown", { confirm: true })).status).toBe(409);
    expect(calls).toBe(0);
    devices.deny();
    const acquire = () => post(other, checked, { confirm: true, instance: remote.instance });
    const { token } = (await (await acquire()).json()) as { token: string };
    expect(typeof token).toBe("string");
    expect((await post(other, cancel, { token: "not-the-owner" })).status).toBe(409);
    expect((await post(other, "/deny")).status).toBe(409);
    expect((await post(owner, "/shutdown", { confirm: true })).status).toBe(409);
    expect((await post(other, cancel, { token })).status).toBe(200);
    const next = (await (await acquire()).json()) as { token: string };
    expect((await post(other, cancel, { token })).status).toBe(409);
    expect((await post(other, cancel, next)).status).toBe(200);
    if (process.platform === "darwin") {
      writeFileSync(
        join(root, "settings.json"),
        JSON.stringify({
          site: { host: "desk.pocket.internal", team: "desk-team" },
          identity: { email: "owner@example.invalid", aud: "c".repeat(64) },
          discoverMac: false,
        }),
        { mode: 0o600 },
      );
      devices.admission("B" + "b".repeat(86));
      const cli = join(import.meta.dir, "../scripts/pocket.py");
      const run = (...words: string[]) =>
        Bun.spawn(["python3", "-I", "-B", cli, ...words], {
          env: { HOME: home, PATH: process.env.PATH },
          stdio: ["ignore", "ignore", "ignore"],
        }).exited;
      expect(await run("menu-stop")).toBe(3);
      devices.deny();
      expect(await run("menu-stop")).toBe(1);
      // The owner gives a device another name.
      const ticket = devices.admission("B" + "c".repeat(86));
      if (ticket.trusted || ticket.refused || ticket.wait) throw Error();
      devices.confirm(ticket.code);
      const { id } = devices.list()[0]!;
      expect(await run("rename", id, "工作", "手机")).toBe(0);
      expect(devices.list()[0]!.label).toBe("工作 手机");
      expect(await run("rename", "0".repeat(12), "iPad")).not.toBe(0);
      expect(await run("rename", id)).not.toBe(0);
      expect(await run("rename", id, "a/b")).not.toBe(0);
      expect(devices.list()[0]!.label).toBe("工作 手机");
      devices.forget();
    } else {
      expect((await post(owner, checked, request)).status).toBe(409);
    }
    expect(calls).toBe(1);
    expect((await post(owner, check)).status).toBe(200);
    expect((await post(owner, "/shutdown", { confirm: true })).status).toBe(200);
    expect(calls).toBe(2);
    expect((await post(owner, "/connector", { confirm: true })).status).toBe(409);
  } finally {
    external.stop(true);
    direct.stop(true);
    await app.desk?.shutdown();
    app.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 10_000);

test("a photo left by a killed service is removed later, and nothing else is touched", () => {
  const home = mkdtempSync(join(scratchRoot(), "opk-staging-"));
  const temp = join(home, "temp"),
    kept = join(home, "kept");
  for (const dir of [temp, kept]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const old = new Date(Date.now() - 11 * 60_000);
  const age = (path: string) => lutimesSync(path, old, old);
  writeFileSync(join(kept, "photo.heic"), "another photo");
  // What 2.9.1 leaves when it is stopped or killed during a conversion or a voice note.
  const photo = stagingFolder("image", temp),
    voice = stagingFolder("voice", temp);
  writeFileSync(join(photo, "photo.heic"), "private photo");
  symlinkSync(kept, join(photo, "link"));
  const check = mkdtempSync(join(temp, "opk-check"));
  for (const name of ["work", "omp", "omp-check"]) writeFileSync(join(check, name), "");
  const left = [photo, voice, check];
  left.forEach(age);
  // Still in use, wrong name, not a folder, open to others, or only a link.
  const young = stagingFolder("image", temp);
  const others = ["pocket-image-short", "pocket-materials-AbCdE1", "opk-AbCdE1", "my-pocket-image-AbCdE1"];
  for (const name of others) mkdirSync(join(temp, name), { mode: 0o700 });
  // The name alone proves nothing. Pocket never put these files there.
  for (const name of ["pocket-image-backup", "pocket-voice-AbCdE1", "opk-checklist1"]) {
    others.push(name);
    mkdirSync(join(temp, name), { mode: 0o700 });
    writeFileSync(join(temp, name, "notes.txt"), "mine");
  }
  writeFileSync(join(temp, "pocket-image-AbCdE1"), "a file", { mode: 0o600 });
  mkdirSync(join(temp, "pocket-image-AbCdE2"));
  chmodSync(join(temp, "pocket-image-AbCdE2"), 0o755);
  symlinkSync(kept, join(temp, "pocket-image-AbCdE3"));
  for (const name of [...others, "pocket-image-AbCdE1", "pocket-image-AbCdE2", "pocket-image-AbCdE3"])
    age(join(temp, name));
  age(kept);
  const before = readdirSync(temp);
  try {
    // Always an explicit folder here. A test must never sweep the shared one.
    clearStaging([join(home, "missing"), temp]);
    expect(left.filter(existsSync)).toEqual([]);
    expect(readdirSync(temp).sort()).toEqual(
      before.filter((name) => !left.includes(join(temp, name))).sort(),
    );
    expect(existsSync(young)).toBe(true);
    expect(readFileSync(join(kept, "photo.heic"), "utf8")).toBe("another photo");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test("only one place makes folders in the shared temporary folder", async () => {
  const makers: string[] = [];
  for (const file of new Bun.Glob("*.ts").scanSync(join(import.meta.dir, "../src")))
    if (/mkdtemp|tmpdir\(\)[^)]/.test(await Bun.file(join(import.meta.dir, "../src", file)).text()))
      makers.push(file);
  expect(makers).toEqual(["staging.ts"]);
  // Only the live entry point sweeps: tests and the lab share the same temporary folder.
  const callers: string[] = [];
  for (const file of new Bun.Glob("{src,scripts}/*.ts").scanSync(join(import.meta.dir, "..")))
    if (/^\s*clearStaging\(\);/m.test(await Bun.file(join(import.meta.dir, "..", file)).text()))
      callers.push(file);
  expect(callers).toEqual(["scripts/live.ts"]);
});
