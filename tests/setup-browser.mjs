// The setup page talks only to a temporary loopback form. It cannot install software.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const script = [
  "import sys,json",
  "sys.path.insert(0,'scripts')",
  "import installer",
  "answer=installer.wizard(launch=False)",
  "print(json.dumps(answer),flush=True)",
].join("\n");
for (const engine of [webkit, chromium]) {
  const b = await engine.launch();
  try {
    for (const [lang, net, width, height] of [
      ["zh", "public", 933, 800],
      ["en", "private", 390, 844],
    ]) {
      const child = spawn("python3", ["-I", "-B", "-c", script], {
        cwd: resolve(import.meta.dirname, ".."),
        // An empty home: the page looks for Bun in the settings folder too.
        env: { ...process.env, HOME: tmpdir(), OMP_POCKET_LANG: lang },
        stdio: ["ignore", "pipe", "inherit"],
      });
      const output = createInterface({ input: child.stdout });
      const started = once(output, "line");
      const page = await b.newPage({
        viewport: { width, height },
        colorScheme: lang === "zh" ? "light" : "dark",
      });
      try {
        const line = (await started)[0],
          target = line.split(" ").at(-1);
        const origin = new URL(target).origin;
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        const denied = await fetch(target, {
          headers: { Origin: "https://other.example.test" },
          method: "POST",
          body: new URLSearchParams({ mode: "private" }),
        });
        assert.equal(denied.status, 403);
        const errors = [];
        page.on("request", (r) => {
          if (!r.url().startsWith(origin)) errors.push("outside");
        });
        page.setDefaultTimeout(5000);
        await page.goto(target);
        await page.locator("form").waitFor();
        assert.equal(await page.locator("html").getAttribute("lang"), lang === "zh" ? "zh-CN" : "en");
        assert.equal(await page.locator('input[type="password"]').count(), 0);
        if (net === "private") {
          await page.locator("#local").check();
          await page.locator('input[name="ip"]').fill("192.168.31.57");
        } else {
          await page.locator('input[name="host"]').fill("pocket.example.test");
        }
        assert(await page.locator(net === "private" ? ".cloud" : ".private").isHidden());
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POCKET_QA_OUT)
          await page.screenshot({
            path: resolve(process.env.POCKET_QA_OUT, "setup-" + lang + "-" + engine.name() + ".png"),
            fullPage: true,
          });
        const response = once(output, "line");
        await page.locator('button[type="submit"]').click();
        await page.locator("body>p").waitFor();
        const answer = JSON.parse((await response)[0]);
        assert.equal(answer.mode, net);
        assert.equal(
          net === "private" ? answer.ip : answer.host,
          net === "private" ? "192.168.31.57" : "pocket.example.test",
        );
        assert.deepEqual(errors, []);
        console.log(engine.name(), lang, net, "PASS local form, origin and no credentials");
      } finally {
        await page.close();
        if (child.exitCode === null) child.kill("SIGTERM");
        output.close();
      }
    }
  } finally {
    await b.close();
  }
}
