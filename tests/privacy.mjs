// A disposable signed device, a private native OMP profile and synthetic outputs.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const engine of [webkit, chromium]) {
  const name = engine.name(),
    child = spawn("bun", ["--no-env-file", "tests/preview.ts", "native", "unlicensed"], {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    });
  const rl = createInterface({ input: child.stdout }),
    line = once(rl, "line"),
    errors = [];
  const b = await engine.launch();
  let p,
    origin,
    step = "setup";
  const local = async (s) => {
    const next = once(rl, "line");
    child.stdin.write(s + "\n");
    return (await next)[0];
  };
  const counts = async () => JSON.parse(await local("counts"));
  async function pair(second = false) {
    const p = await b.newPage({
      viewport: second ? { width: 834, height: 1194 } : { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      colorScheme: second ? "light" : "dark",
    });
    p.setDefaultTimeout(17000);
    p.on("pageerror", (e) => errors.push(e.message.slice(0, 150)));
    p.on("request", (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith("blob:")) errors.push("external request");
    });
    await p.goto(origin);
    await asks(p);
    await p.locator("#binding").waitFor({ state: "visible" });
    const code = (await p.locator("#binding").innerText()).replaceAll(" ", "");
    assert.match(code, /^[A-F0-9]{8}$/);
    assert.equal(await local((second ? "add " : "bind ") + code), second ? "added" : "linked");
    await enters(p);
    await p.locator("#shell").waitFor();
    return p;
  }
  const $ = (s) => p.locator("#" + s),
    tap = (s) => $(s).tap(),
    type = async (s) => {
      await $("input").fill(s);
      await tap("send");
    };
  const restricted = /private[-_ ]search|\/lookup\b|语义命中|offline-test-grant|fixture-only-data/i;
  const status = async (enabled) => {
    await type("/health");
    await $("statusLines").getByText("原生 OMP").waitFor();
    assert.equal(await $("probeSearch").isVisible(), enabled);
    if (enabled) {
      await $("statusLines").getByText("private-search", { exact: true }).waitFor();
      await tap("probeSearch");
      await $("statusLines").getByText("语义命中", { exact: true }).waitFor();
      assert.doesNotMatch(await $("statusLines").innerText(), /fixture-only-data|offline-test-grant/);
    } else {
      assert.doesNotMatch(await $("statusLines").innerText(), restricted);
      assert.equal(await $("probeSearch").textContent(), "");
    }
    await tap("centerClose");
  };
  const menu = async (enabled) => {
    await $("input").fill("/lookup");
    if (enabled) await $("choices").getByText("/lookup <任务>", { exact: true }).waitFor();
    else {
      await p.waitForTimeout(180);
      assert.doesNotMatch(await $("choices").innerText(), restricted);
    }
    await $("input").fill("");
  };
  const list = async (enabled) => {
    await tap("dockSkills");
    const root = $("quickSkills");
    await root.locator(".quick-row").first().waitFor();
    await $("quickFilter").fill("private-search");
    if (enabled) await root.getByRole("button", { name: "填入技能 private-search", exact: true }).waitFor();
    else {
      await p.waitForTimeout(150);
      assert.equal(await root.locator(".quick-row").count(), 0);
    }
    await tap("quickClose");
  };
  try {
    origin = (await line)[0].split(" ")[1];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
    p = await pair();
    await tap("create");
    await p.waitForFunction(
      (host) => document.getElementById("mode").innerText === host,
      hostLabel.toUpperCase(),
    );
    step = "registered, service access denied";
    await status(false);
    await menu(false);
    await list(false);
    await type("/skill:private-search 不应投递");
    await p
      .getByText(new RegExp(`未在 ${hostLabel} 找到该技能`))
      .first()
      .waitFor();
    assert.equal((await counts()).turns, 0);
    await $("input").fill("");
    step = "independently authorized";
    assert.equal(await local("test-grant"), "updated");
    await status(true);
    await menu(true);
    await list(true);
    await type("/lookup 仅测试本地合成数据");
    await $("entries").getByText("skill://private-search", { exact: false }).first().waitFor();
    await $("entries").locator(".assistant").first().waitFor();
    await $("busyActions").waitFor({ state: "hidden" });
    assert.equal((await counts()).turns, 1);
    step = "revoked while the same device is connected";
    assert.equal(await local("test-revoke"), "updated");
    await p.waitForTimeout(500);
    await status(false);
    await menu(false);
    await list(false);
    await type("/skill private-search 再次尝试");
    await p
      .getByText(new RegExp(`未在 ${hostLabel} 找到该技能`))
      .first()
      .waitFor();
    assert.equal((await counts()).turns, 1);
    assert.deepEqual(errors, []);
    console.log(
      name,
      "PASS separate authorization, explicit probe, one authorized turn, revocation and cached directory removal",
    );
  } catch (e) {
    console.error(name, step);
    throw e;
  } finally {
    await b.close();
    if (child.exitCode === null) {
      const stop = once(child, "exit");
      child.stdin.write("stop\n");
      await stop;
    }
    rl.close();
  }
}
