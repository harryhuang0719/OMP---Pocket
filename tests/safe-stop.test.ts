import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { controlSocket } from "../src/console.ts";
import { createService } from "../src/service.ts";
import { Desk } from "../src/desk.ts";
import { Devices } from "../src/devices.ts";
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
      const menuStop = () =>
        Bun.spawn(["python3", "-I", "-B", cli, "menu-stop"], {
          env: { HOME: home, PATH: process.env.PATH },
          stdio: ["ignore", "ignore", "ignore"],
        }).exited;
      expect(await menuStop()).toBe(3);
      devices.deny();
      expect(await menuStop()).toBe(1);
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
