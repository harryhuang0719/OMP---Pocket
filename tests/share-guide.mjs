// Real signed test device, dedicated local relay and disposable OMP only.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { mkdirSync } from "node:fs";
import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
import { asks, enters } from "./pairing.mjs";
const mode = process.argv[2];
assert(["webkit", "chromium"].includes(mode));
const host = hostLabel;
const proc = spawn("bun", ["--no-env-file", "tests/preview.ts", "share-only"], {
  cwd: resolve(import.meta.dirname, ".."),
  stdio: ["pipe", "pipe", "inherit"],
});
const events = createInterface({ input: proc.stdout });
const event = () => once(events, "line", { signal: AbortSignal.timeout(30000) });
const initial = event();
async function local(v) {
  const ready = event();
  proc.stdin.write(v + "\n");
  return (await ready)[0];
}
const browser = await (mode === "webkit" ? webkit : chromium).launch();
const errors = [];
let p;
const $ = (id) => p.locator("#" + id),
  tap = async (id) => $(id).tap();
async function command(line) {
  await $("input").fill(line);
  await tap("send");
}
async function shot(name) {
  if (!process.env.POCKET_QA_OUT) return;
  mkdirSync(process.env.POCKET_QA_OUT, { recursive: true });
  await p.waitForTimeout(270);
  await p.screenshot({
    path: resolve(process.env.POCKET_QA_OUT, mode + "-share-" + name + ".png"),
    scale: "css",
  });
}
try {
  const origin = (await initial)[0].split(" ")[1];
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const en = mode === "chromium";
  p = await browser.newPage({
    viewport: { width: 393, height: 852 },
    locale: en ? "en-US" : "zh-CN",
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    colorScheme: en ? "dark" : "light",
  });
  p.setDefaultTimeout(16000);
  p.on("pageerror", (e) => errors.push(e.name));
  p.on("request", (r) => {
    if (!r.url().startsWith(origin) && !r.url().startsWith("blob:")) errors.push("external");
  });
  await p.goto(origin);
  await asks(p);
  await $("binding").waitFor();
  const code = (await $("binding").textContent()).replaceAll(" ", "");
  assert.match(code, /^[A-F0-9]{8}$/);
  assert.equal(await local("bind " + code), "linked");
  await enters(p);
  await $("shell").waitFor();
  await $("startShare").waitFor();
  assert((await $("startMac").isHidden()) && (await $("sourceSwitch").isHidden()));
  assert((await $("hostState").textContent()).includes(host));
  assert(await $("hubInfo").isHidden());
  await command("/hub");
  await $("projectHub").waitFor();
  assert.equal(await p.locator("#projectHub .hub-project").count(), 0);
  assert.match(await $("projectHub").innerText(), /Native projects are off|未启用原生项目/);
  await p.keyboard.press("Escape");
  await $("station").waitFor({ state: "hidden" });
  await command("/mac");
  const guide = $("shareGuide");
  await guide.waitFor();
  assert((await guide.innerText()).includes(en ? "Shared sessions only" : "仅主动分享"));
  assert((await guide.innerText()).includes(host));
  const commands = await guide.locator("code").allTextContents();
  assert.equal(commands.length, 2);
  assert.match(commands[0], /^\/collab ws:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(commands[1], commands[0].replace("/collab ", "/collab view "));
  await guide.locator(".share-refresh").tap();
  await shot("idle");
  for (const [width, height] of [
    [320, 568],
    [466, 678],
    [951, 669],
    [768, 1024],
  ]) {
    await p.setViewportSize({ width, height });
    await p.waitForTimeout(360);
    const valid = await guide.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        [...el.querySelectorAll("button")].every(
          (b) => b.getBoundingClientRect().width >= 36 && b.getBoundingClientRect().height >= 42,
        ),
    );
    assert(valid, "usable controls at " + width);
    if (width === 320 || width === 951) await shot(String(width));
  }
  await guide.locator(".share-head button").tap();
  await command("/mac not-a-session");
  await guide.waitFor();
  assert.equal(await $("rooms").locator(".room").count(), 0);
  assert.deepEqual(JSON.parse(await local("counts")), { native: 0, workspaces: 0, turns: 0 });
  await p.setViewportSize({ width: 393, height: 852 });
  assert.equal(await local("share-local"), "share-checked");
  await $("rooms").locator(".room").first().waitFor({ state: "attached" });
  assert((await $("rooms").innerText()).includes(host + " · "));
  assert.equal(await $("rooms").locator(".room").count(), 1);
  assert(await $("sourceSwitch").isHidden());
  await command("/resources");
  await $("resourceBody").locator(".process-line").waitFor();
  assert.equal(await $("resourceBody").locator(".process-line").count(), 1);
  assert.match(await $("resourceBody").innerText(), en ? /Shared terminals/ : /电脑分享/);
  assert.match(await $("resourceBody").innerText(), en ? /In view/ : /正在查看/);
  assert.doesNotMatch(await $("resourceBody").innerText(), /Draft or transfer|草稿或传输中/);
  assert.equal(await $("resourceBody").locator("#releaseIdle,.idle-options").count(), 0);
  await tap("centerClose");
  await command("/attach");
  await guide.locator(".share-session").waitFor();
  await shot("connected");
  assert.equal(JSON.parse(await local("counts")).turns, 0);
  assert.equal(await local("share-stop"), "share-checked");
  await p.waitForFunction(() => !document.querySelector("#rooms .room"));
  assert.equal(await local("share-view"), "share-checked");
  await p.waitForFunction((english) => {
    const text = document.querySelector("#mode")?.textContent ?? "";
    return english ? /read.only/i.test(text) : text === "只读";
  }, en);
  assert.equal(JSON.parse(await local("counts")).turns, 0);
  await shot("readonly");
  assert.equal(await local("share-stop"), "share-checked");
  assert.deepEqual(errors, []);
  console.log(
    mode,
    "PASS explicit-share guidance and controls, host label, live and view-only, no catalog or model turn",
  );
} catch (e) {
  if (p) await shot("failure").catch(() => {});
  throw e;
} finally {
  await browser.close();
  if (proc.exitCode === null) {
    const done = once(proc, "exit");
    proc.stdin.write("stop\n");
    await done;
  }
  events.close();
}
