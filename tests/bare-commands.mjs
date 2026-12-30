// A real OMP with synthetic session commands, no skills, no MCP provider
// and no private grant. Real device protocol, local model and disposable HOME.
import { hostLabel } from "./host-label.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import { webkit, chromium } from "playwright";
import { asks, enters } from "./pairing.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const engine of [webkit, chromium])
  for (const locale of ["zh-CN", "en-US"]) {
    const en = locale === "en-US";
    const label = engine.name() + "-" + locale;
    const child = spawn("bun", ["--no-env-file", "tests/preview.ts", "native", "bare"], {
        cwd: root,
        stdio: ["pipe", "pipe", "inherit"],
      }),
      rl = createInterface({ input: child.stdout }),
      ready = once(rl, "line");
    const b = await engine.launch();
    const errors = [];
    const p = await b.newPage({
      viewport: en ? { width: 320, height: 568 } : { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      locale,
      deviceScaleFactor: 2,
    });
    const $ = (id) => p.locator("#" + id);
    const tap = (id) => $(id).tap();
    const type = async (line) => {
      await $("input").fill(line);
      await tap("send");
    };
    const local = async (cmd) => {
      const response = once(rl, "line");
      child.stdin.write(cmd + "\n");
      return (await response)[0];
    };
    const counts = async () => JSON.parse(await local("counts"));
    const capture = async (suffix) => {
      if (process.env.POCKET_QA_OUT) {
        await p.waitForTimeout(240);
        await p.screenshot({
          path: resolve(process.env.POCKET_QA_OUT, label + "-native-" + suffix + ".png"),
          scale: "css",
        });
      }
    };
    p.setDefaultTimeout(15500);
    try {
      const url = (await ready)[0].split(" ")[1];
      assert.match(url, /^http:\/\/127\.0\.0\.1:/);
      p.on("request", (q) => {
        if (!q.url().startsWith(url)) errors.push("unexpected request");
      });
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await asks(p);
      await $("binding").waitFor({ state: "visible" });
      const code = (await $("binding").innerText()).replaceAll(" ", "");
      assert(/^[A-F0-9]{8}$/.test(code));
      assert.equal(await local("bind " + code), "linked");
      await enters(p);
      await $("shell").waitFor({ state: "visible" });
      assert(await $("startIsolated").isVisible());
      assert((await $("newHint").innerText()).includes("MCP"));
      await capture("home");
      await tap("create");
      await p.waitForFunction(
        (host) => document.querySelector("#mode").innerText === host,
        hostLabel.toUpperCase(),
      );
      assert.deepEqual(await counts(), { turns: 0, workspaces: 0, native: 1 });
      const out = $("clientOut");
      for (const term of ["/skills", "/skills fixture_probe_2"]) {
        await type(term);
        const directory = out.locator(".directory");
        await directory.waitFor();
        const shown = await directory.innerText();
        assert.match(shown, en ? /session commands/i : /会话命令/);
        assert.doesNotMatch(shown, /fixture_probe_|LOCAL_FIXTURE_ONLY|profileUnavailable|×26/);
        assert.equal(
          await directory
            .locator(".directory-item")
            .filter({ hasText: /fixture_probe_/ })
            .count(),
          0,
        );
        assert.equal(await $("feed").evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
        await capture(term === "/skills" ? "list" : "unknown");
        await directory.getByRole("button", { name: en ? "Close tools" : "收起工具列表" }).tap();
      }
      await type("/health");
      await $("healthView")
        .getByText(en ? "Session commands only · source unknown" : "仅会话命令，来源未标明", { exact: true })
        .waitFor();
      assert(await $("probeSearch").isHidden());
      assert.doesNotMatch(
        await $("healthView").innerText(),
        /fixture_probe_|LOCAL_FIXTURE_ONLY|profileUnavailable|×26/,
      );
      assert.deepEqual(await counts(), { turns: 0, workspaces: 0, native: 1 });
      assert.deepEqual(errors, []);
      await capture("health");
      console.log(
        label,
        "PASS bare-only native profile, full and filtered directory, no false service, no inference",
      );
    } catch (e) {
      await capture("error");
      console.log(label, "page errors", errors.slice(0, 4));
      throw e;
    } finally {
      await b.close();
      if (child.exitCode === null) {
        child.stdin.write("stop\n");
        await once(child, "exit");
      }
      rl.close();
    }
  }
