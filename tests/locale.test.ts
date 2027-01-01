import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { english } from "../web/english.ts";
import { resolveLanguage, preference } from "../web/locale.ts";
import { definitions } from "../src/commands.ts";

test("interface language is independent of model, script, region and pairing", () => {
  for (const tag of ["zh", "zh-SG", "zh-Hant-TW", "cmn-Hans", "yue-HK", "zh_CN"])
    expect(resolveLanguage("system", tag)).toBe("zh");
  for (const tag of ["en-GB", "en", "en-US", "fr-CA", "ja", "zhx"])
    expect(resolveLanguage("system", tag)).toBe("en");
  for (const raw of [null, undefined, "", {}, 42, "auto", "EN", "__proto__"])
    expect(preference(raw)).toBe("system");
  expect(resolveLanguage(preference("en"), "zh-CN")).toBe("en");
  expect(resolveLanguage(preference("zh"), "en-US")).toBe("zh");
});

test("each static Chinese control, accessible name and command has English copy", () => {
  const html = readFileSync(resolve(import.meta.dir, "../web/index.html"), "utf8");
  const source = [
    ...html.matchAll(/>([^<>]+)</g),
    ...html.matchAll(/(?:title|aria-label|aria-description|placeholder|alt|content)="([^"]+)"/g),
  ].map((m) => m[1].trim());
  const labels = [...source, ...definitions.flatMap((c) => [c.desc, c.hint])].filter(
    (v) => /\p{Script=Han}/u.test(v) && v !== "中文",
  );
  expect(labels.length).toBeGreaterThan(300);
  const missing = labels.filter(
    (v) => !Object.hasOwn(english, v) || !english[v as keyof typeof english].trim(),
  );
  expect([...new Set(missing)]).toEqual([]);
  const untranslated = Object.keys(english).filter((k) =>
    /\p{Script=Han}/u.test(english[k as keyof typeof english]),
  );
  expect(untranslated).toEqual([]);
});

test("the notes of an older Pocket on another computer have English copy too", () => {
  for (const note of [
    "OMP 返回错误，请在 Mac 查看详情。",
    "模型登录已失效，请在 Mac 的 OMP 重新登录。",
    "模型额度暂不可用。可用 /model 查看其他已登录模型。",
    "Mac 暂时连不上模型，请检查网络后再发。",
    "OMP 未完成本轮。用 /session 核对模型和会话状态。",
  ])
    expect([note, Object.hasOwn(english, note)]).toEqual([note, true]);
});

import { msg, setHostName, uiLabel } from "../web/locale.ts";
import { unreadableAt } from "../web/inbox.ts";
test("host labels update only Pocket controls, never arbitrary titles or command text", () => {
  try {
    setHostName("WSL2");
    expect(msg("Mac 在线")).toBe("WSL2 在线");
    expect(msg("已有文件夹请在 Mac 菜单栏选择「添加项目…」。")).toContain("./omp-pocket project add");
    expect(uiLabel("Project Mac file.xls")).toBe("Project Mac file.xls");
    setHostName("anything else");
    expect(msg("Mac")).toBe("WSL2");
    setHostName("Linux");
    expect(msg("Mac")).toBe("Linux");
    expect(unreadableAt()).toBe("Linux 现在读不到 Codex，在 Linux 上运行 ./omp-pocket codex 看原因");
  } finally {
    setHostName("Mac");
  }
});

test("the rows of Codex speak English on an English page", () => {
  const page = `
    globalThis.window = globalThis;
    Object.defineProperty(navigator, "language", { value: "en-US" });
    const { answerAt, unreadableAt, waitingWords } = await import("./web/inbox.ts");
    const { waited } = await import("./web/brief.ts");
    const { setHostName } = await import("./web/locale.ts");
    const on = (host) => (setHostName(host), unreadableAt());
    const row = (state, more) => waitingWords({ state, ...more });
    console.log(JSON.stringify([
      row("queued"), row("failed", { line: "No space left." }), row("failed"), row("question"), row("finished"),
      row("question", { ask: "Which one first?" }),
      answerAt(), answerAt("Studio"), answerAt("", "queued"), answerAt("Studio", "queued"),
      unreadableAt(), on("Linux"), on("WSL2"), unreadableAt("Studio"),
      ...[1435, 1440, 2880].map((minutes) => waited(minutes * 60_000)),
    ]));`;
  const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", page], {
    cwd: resolve(import.meta.dir, ".."),
  });
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual([
    "Queued",
    "Failed: No space left.",
    "Failed",
    "Has a question for you",
    "Finished",
    "Which one first?",
    "Answer in the Codex window on your computer",
    "Answer in the Codex window on Studio",
    "Queued. Codex gets to it when this session is open on your computer",
    "Queued. Codex gets to it when this session is open on Studio",
    "Your Mac cannot read Codex now. Run ./omp-pocket codex on it to see why",
    "Your Linux host cannot read Codex now. Run ./omp-pocket codex on it to see why",
    "Your WSL2 host cannot read Codex now. Run ./omp-pocket codex on it to see why",
    "Studio cannot read Codex now. Run ./omp-pocket codex on that computer to see why",
    "23h 55m",
    "1 day",
    "2 days",
  ]);
});

test("the alerts page speaks English on an English page", () => {
  const page = `
    globalThis.window = globalThis;
    Object.defineProperty(navigator, "language", { value: "en-US" });
    const { alertRules } = await import("./web/alerts.ts");
    const push = { mode: "important", key: "", failed: false, detail: true };
    console.log(JSON.stringify([alertRules(push), alertRules({ ...push, rests: true })]));`;
  const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", page], {
    cwd: resolve(import.meta.dir, ".."),
  });
  expect(run.stderr.toString()).toBe("");
  const [before, now] = JSON.parse(run.stdout.toString()) as string[],
    progress = "To hear about work in progress, choose “Events and progress”. ";
  expect(before).toStartWith(
    progress + "Anything you have already seen in Pocket is not sent. OMP or Codex writes",
  );
  expect(now).toBe(
    progress +
      "While you are at your Mac and its menu bar app (2.15 or later) is running, this device stays quiet when a run finishes, fails or ends with a question, and gets no progress alerts. When you leave (Mac locked, or 5 minutes without keyboard and mouse), results you have not looked at ring once, as one alert. Pop-up questions, approvals, revisions and sessions the menu does not list still ring right away. " +
      before.slice(progress.length),
  );
});
