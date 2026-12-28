import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UsageProvider } from "../src/usage-provider.ts";
import { scratchRoot } from "./scratch.mjs";

const now = 1_800_000_000_000;
const hour = 3_600_000;
const week = 7 * 24 * hour;
const privateText = "not-for-the-phone";
const codex = "openai-codex";
const primary = {
  id: "openai-codex:primary",
  window: { id: "7d", durationMs: week, resetsAt: now + week },
  amount: {
    unit: "percent",
    used: 25,
    limit: 100,
    remaining: 75,
    usedFraction: 0.25,
    remainingFraction: 0.75,
  },
  status: "ok",
};
const sample = {
  generatedAt: now,
  reports: [{ provider: codex, fetchedAt: now, limits: [primary] }],
};

// The fixture rejects any command other than the fixed read. No real OMP,
// credentials, workspace or network access, even when a fixture is missing.
function fixture() {
  const home = mkdtempSync(join(scratchRoot(), "pocket-usage-"));
  const binary = join(home, "fixture omp");
  writeFileSync(
    binary,
    `#!/bin/sh
[ "$PWD" = / ] && [ "$#" = 4 ] && [ "$1" = usage ] && [ "$2" = --json ] &&
  [ "$3" = --redact ] && [ "$4" = --no-extensions ] || exit 2
printf . >> "$HOME/calls"
printf '${privateText}' >&2
case "$MODE" in
  fail) /bin/cat "$HOME/reply"; exit 1 ;;
  wait) exec /bin/sleep 30 ;;
  *) exec /bin/cat "$HOME/reply" ;;
esac
`,
    { mode: 0o700 },
  );
  const env = { HOME: home, MODE: "" };
  const provider = new UsageProvider({ binary, env, cwd: home });
  setSystemTime(now);
  return {
    env,
    provider,
    calls: () => readFileSync(join(home, "calls"), "utf8").length,
    reply(value: unknown) {
      writeFileSync(join(home, "reply"), typeof value === "string" ? value : JSON.stringify(value));
    },
    [Symbol.dispose]() {
      provider.clear();
      setSystemTime();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("only host-safe quota facts survive multi-account CLI output, including redaction fragments", async () => {
  using f = fixture();
  const metadata = {
    email: privateText,
    orgId: privateText,
    orgName: privateText,
    accountId: privateText,
    credentialId: 923485,
    planType: "plus",
    active: true,
    allowed: true,
  };
  f.reply({
    generatedAt: now,
    reports: [
      {
        provider: codex,
        fetchedAt: now,
        metadata,
        limits: [
          { ...primary, label: privateText, scope: { accountId: privateText }, notes: [privateText] },
          {
            id: "openai-codex:secondary",
            window: { id: "1h", durationMs: 0 },
            amount: { unit: "percent", remainingFraction: 0 },
            status: "exhausted",
          },
        ],
        resetCredits: { credits: [{ id: privateText, title: privateText }] },
      },
      {
        provider: codex,
        metadata: { ...metadata, planType: privateText, credentialId: 923486, allowed: false },
        limits: [{ id: privateText, amount: { unit: "percent", used: 70 }, status: privateText }],
      },
    ],
    accountsWithoutUsage: [{ provider: privateText, email: privateText }, { provider: codex }],
    disabledCredentials: [{ provider: codex, reason: privateText, id: 923487 }],
    capacity: { [privateText]: privateText },
  });
  expect(await f.provider.read(false)).toEqual({
    state: "ok",
    checkedAt: now,
    accounts: [
      {
        provider: codex,
        number: 1,
        plan: "Plus",
        state: "ok",
        fetchedAt: now,
        windows: [
          {
            meter: "standard",
            durationMs: week,
            resetsAt: now + week,
            unit: "percent",
            remainingFraction: 0.75,
            status: "ok",
          },
        ],
      },
      {
        provider: codex,
        number: 2,
        state: "limited",
        windows: [{ remainingFraction: 0.3, unit: "percent" }],
      },
      { provider: "other", number: 1, state: "unreported", windows: [] },
      { provider: codex, number: 3, state: "unreported", windows: [] },
      { provider: codex, number: 4, state: "disabled", windows: [] },
    ],
  });
});

test("Claude shared and model-specific meters keep missing resets and absolute balances distinct", async () => {
  using f = fixture();
  f.reply({
    reports: [
      {
        provider: "anthropic",
        metadata: { subscriptionPlan: "Max 20x" },
        limits: [
          { id: "anthropic:5h", amount: { unit: "percent", usedFraction: 0.25 } },
          { id: "anthropic:7d", amount: { unit: "percent", remaining: 10 }, status: "warning" },
          { id: "anthropic:7d:opus", amount: { unit: "percent", used: 100 }, status: "exhausted" },
          { id: "anthropic:7d:sonnet", amount: { unit: "percent", used: 0 } },
          { id: "anthropic:extra", amount: { unit: "usd", used: 2.5, limit: 10 } },
        ],
      },
      {
        provider: "anthropic",
        limits: [{ id: "anthropic:7d", amount: { unit: "percent", remaining: 0 }, status: "exhausted" }],
      },
    ],
  });
  const [first, second] = (await f.provider.read(false)).accounts;
  expect(first.plan).toBe("Max 20x");
  expect(first.state).toBe("ok");
  expect(first.windows).toEqual([
    { meter: "standard", unit: "percent", durationMs: 5 * hour, remainingFraction: 0.75 },
    { meter: "standard", unit: "percent", durationMs: week, remainingFraction: 0.1, status: "warning" },
    { meter: "opus", unit: "percent", durationMs: week, remainingFraction: 0, status: "limited" },
    { meter: "sonnet", unit: "percent", durationMs: week, remainingFraction: 1 },
    { meter: "extra", unit: "usd", remaining: 7.5, limit: 10, remainingFraction: 0.75 },
  ]);
  expect(second.state).toBe("limited");
});

test("Codex slot names do not imply durations; Spark and overage do not block the chat meter", async () => {
  using f = fixture();
  f.reply({
    reports: [
      {
        provider: codex,
        limits: [
          { id: "openai-codex:primary", amount: { unit: "percent", used: 100 }, status: "warning" },
          { ...primary, id: "openai-codex:spark:secondary", status: "exhausted" },
          { id: "openai-codex:spend-cap", amount: { unit: "credits", remaining: 0, limit: 400 } },
        ],
      },
    ],
  });
  const [account] = (await f.provider.read(false)).accounts;
  expect(account.state).toBe("ok");
  expect(account.windows[0]).toEqual({
    meter: "standard",
    unit: "percent",
    remainingFraction: 0,
    status: "warning",
  });
  expect(account.windows[1]).toMatchObject({ meter: "spark", status: "limited" });
  expect(account.windows[2]).toMatchObject({ meter: "credits", remaining: 0, limit: 400 });
});

test("empty, unsupported, malformed, oversized and failed reads never echo CLI details", async () => {
  using f = fixture();
  f.reply({ reports: [] });
  expect(await f.provider.read(false)).toEqual({ state: "empty", checkedAt: now, accounts: [] });
  f.provider.clear();
  f.reply({
    reports: [
      null,
      { provider: codex, limits: "invalid" },
      {
        provider: "__proto__",
        metadata: { planType: "constructor" },
        limits: [
          null,
          { amount: { unit: privateText, remaining: 1 } },
          { amount: { unit: "percent", remainingFraction: 8, used: -1 } },
          { amount: { unit: "tokens", remaining: "20", limit: null } },
        ],
      },
    ],
  });
  expect(await f.provider.read(false)).toEqual({
    state: "ok",
    checkedAt: now,
    partial: true,
    accounts: [{ provider: "other", number: 1, state: "unreported", windows: [] }],
  });
  const unavailable = { state: "unavailable" as const, checkedAt: now, accounts: [] };
  for (const body of [
    privateText,
    { reports: [], error: privateText },
    { reports: [null] },
    { ...sample, generatedAt: now / 1000 },
    { ...sample, raw: "x".repeat(1_048_576) },
  ]) {
    f.provider.clear();
    f.reply(body);
    expect(await f.provider.read(false)).toEqual(unavailable);
  }
  f.provider.clear();
  f.reply(sample);
  f.env.MODE = "fail";
  expect(await f.provider.read(false)).toEqual(unavailable);
});

test("readers coalesce; successful, manual, failed and expired reads keep separate freshness", async () => {
  using f = fixture();
  f.reply(sample);
  const [initial, concurrent] = await Promise.all([f.provider.read(false), f.provider.read(true)]);
  expect(initial.state).toBe("ok");
  expect(concurrent).toEqual(initial);
  setSystemTime(now + 9_999);
  await f.provider.read(true);
  expect(f.calls()).toBe(1);
  setSystemTime(now + 10_000);
  f.reply({
    ...sample,
    generatedAt: now + 10_000,
    reports: [{ ...sample.reports[0], fetchedAt: now + 10_000 }],
  });
  const fresh = await f.provider.read(true);
  expect(fresh.checkedAt).toBe(now + 10_000);
  setSystemTime(now + 69_999);
  expect(await f.provider.read(false)).toEqual(fresh);
  expect(f.calls()).toBe(2);
  f.env.MODE = "fail";
  setSystemTime(now + 70_000);
  const stale = await f.provider.read(false);
  expect(stale).toEqual({ ...fresh, state: "stale" });
  expect(await f.provider.read(true)).toEqual(stale);
  expect(f.calls()).toBe(3);
  setSystemTime(now + 310_000);
  expect((await f.provider.read(false)).state).toBe("unavailable");
});

test("a passed reset or old provider snapshot is not made fresh by a local read", async () => {
  using f = fixture();
  const window = { ...primary.window, resetsAt: now + 1_000 };
  f.reply({ reports: [{ provider: codex, limits: [{ ...primary, window }] }] });
  expect((await f.provider.read(false)).state).toBe("ok");
  setSystemTime(now + 1_001);
  expect((await f.provider.read(false)).state).toBe("stale");
  expect(f.calls()).toBe(1);
  f.provider.clear();
  f.reply({ generatedAt: now, reports: [{ ...sample.reports[0], fetchedAt: now - 80_000 }] });
  const cached = await f.provider.read(true);
  expect(cached.state).toBe("ok");
  expect(cached.accounts[0].fetchedAt).toBe(now - 80_000);
  f.provider.clear();
  f.reply({ generatedAt: now, reports: [{ ...sample.reports[0], fetchedAt: now - 15 * 60_000 }] });
  expect((await f.provider.read(true)).state).toBe("stale");
});

test("revocation aborts an outstanding read without reviving its cache or clearing its successor", async () => {
  using f = fixture();
  f.reply(sample);
  await f.provider.read(false);
  setSystemTime(now + 15_000);
  f.env.MODE = "wait";
  const old = f.provider.read(true);
  f.provider.clear();
  f.env.MODE = "";
  f.reply({ reports: [] });
  const next = f.provider.read(false);
  expect(await old).toEqual({ state: "unavailable", accounts: [], checkedAt: now + 15_000 });
  expect((await next).state).toBe("empty");
  f.reply(sample);
  expect((await f.provider.read(false)).state).toBe("empty");
});
