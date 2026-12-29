// Disposable paired browsers only. A synthetic tone is sufficient for the
// transport fixture. Opt in to the local recognizer with a synthetic WAV.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// No physical mic or permission prompt in CI. The headless shell can reject
// even a fake device. Replace only the input source; both browser engines
// must really encode, stop and decode the resulting MediaStream.
export function virtualMicrophone() {
  let first = true;
  const tracks = [];
  async function microphone(options) {
    if (!options?.audio || options.video) throw Error("Unexpected media request");
    if (first) {
      first = false;
      throw new DOMException("Test denial", "NotAllowedError");
    }
    const context = new AudioContext({ sampleRate: 48000 });
    const source = context.createOscillator();
    const output = context.createMediaStreamDestination();
    source.connect(output);
    source.start();
    await context.resume();
    tracks.push(...output.stream.getTracks());
    output.stream.addEventListener(
      "inactive",
      () => {
        source.stop();
        void context.close();
      },
      { once: true },
    );
    return output.stream;
  }
  microphone.states = () => tracks.map((t) => t.readyState);
  // Bind the source to the test navigator, not an ephemeral WebKit wrapper.
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: microphone } });
}

export function sample(seconds, silent = false) {
  const count = 16000 * seconds;
  const wav = Buffer.alloc(44 + count * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(count * 2, 40);
  if (!silent)
    for (let i = 0; i < count; i++) wav.writeInt16LE(Math.round(3000 * Math.sin(i * 0.18)), 44 + 2 * i);
  return wav;
}

export async function inputFlow({ name, p, local, send, tap, shot, phone, pair }) {
  const $ = (id) => p.locator("#" + id),
    click = (id) => tap(p, id),
    state = () => local("state home");
  const voice = (step) => p.locator(`#voiceDialog[open][data-state=${step}]`).waitFor();
  async function choose(button, file) {
    const selecting = p.waitForEvent("filechooser");
    await click(button);
    await (await selecting).setFiles(file);
  }
  const file = (buffer) => choose("voiceChoose", { name: "memo.wav", mimeType: "audio/wav", buffer });
  async function fit(id, controls) {
    // Rotation and Pocket's visual-viewport callback run in separate frames.
    await p.waitForFunction(({ width, height }) => {
      const space = parseFloat(document.body.style.getPropertyValue("--sheet-space"));
      return innerWidth === width && space > 0 && space <= height + 1;
    }, p.viewportSize());
    await $(id).evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((a) => a.finished));
    });
    const box = await $(id).boundingBox();
    assert(
      box &&
        box.x >= -1 &&
        box.y >= -1 &&
        box.x + box.width <= p.viewportSize().width + 1 &&
        box.y + box.height <= p.viewportSize().height + 1,
      JSON.stringify({ id, box, view: p.viewportSize() }),
    );
    for (const key of controls) {
      const b = await $(key).boundingBox();
      assert(
        b &&
          b.width >= 43 &&
          b.height >= 43 &&
          b.x >= box.x - 1 &&
          b.x + b.width <= box.x + box.width + 1 &&
          b.y >= box.y - 1 &&
          b.y + b.height <= box.y + box.height + 1,
        JSON.stringify({ key, b, box }),
      );
    }
    assert(await $(id).evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  }
  const rows = await $("entries").textContent();
  assert.equal((await state()).quotas, 0);
  assert.equal((await state()).transcriptions, 0);
  await $("input").fill("/");
  await $("choices").getByText("/voice", { exact: true }).waitFor();
  await $("choices").getByText("/usage", { exact: true }).waitFor();
  const menu = await $("choices").innerText();
  assert.match(menu, /Show model \(read-only\)/i);
  assert.doesNotMatch(menu, /\/compact|\/clear\b|\/handoff|\/project\b|\/steer/);
  for (const invalid of ["/usage reset", "/voice send", "/effort high", "/model something"]) {
    await send(p, invalid);
    assert.equal(await $("input").inputValue(), invalid);
    assert.equal(await p.locator("dialog[open]").count(), 0);
  }
  assert.equal((await state()).quotas, 0);
  await send(p, "／usage show");
  await $("usageAccounts")
    .getByText(/Remaining 7%/)
    .first()
    .waitFor();
  await $("usageSession").getByText("5,108", { exact: true }).waitFor();
  assert.match(await $("usageContext").innerText(), /3,456 \/ 32,000 tokens/);
  assert.match(await $("usageSession").innerText(), /\$0\.013/);
  const limits = await $("usageAccounts").innerText();
  for (const text of [
    "OpenAI Codex #1",
    "OpenAI Codex #2",
    "Low quota",
    "Reset time passed",
    "Reset time unknown",
    "Active account not reported",
  ])
    assert(limits.includes(text), text);
  assert.equal(await p.locator(".usageActive").count(), 0);
  await fit("usageCenter", ["usageClose", "usageRefresh"]);
  await shot(p, "usage");
  await $("usageAccounts")
    .getByText(/Reset time unknown/)
    .scrollIntoViewIfNeeded();
  await shot(p, "quotas");
  await click("usageRefresh");
  await $("usageAccounts")
    .getByText(/Remaining 61%/)
    .first()
    .waitFor();
  assert.match(await $("usageAccounts").innerText(), /outdated/);
  assert.equal((await state()).quotas, 2);
  await click("usageClose");
  assert.equal(await $("entries").textContent(), rows);
  await $("input").fill("Keep this draft.");
  await click("usageKey");
  await $("usageSession").getByText("5,108", { exact: true }).waitFor();
  await click("usageClose");
  assert.equal(await $("input").inputValue(), "Keep this draft.");
  // The command rail is a wide-layout control, not part of the phone header.
  await p.setViewportSize({ width: 1024, height: 768 });
  await click("dockCommand");
  await $("choices").getByText("/usage", { exact: true }).tap();
  await $("usageSession").getByText("5,108", { exact: true }).waitFor();
  await click("usageClose");
  assert.equal(await $("input").inputValue(), "Keep this draft.");
  await p.setViewportSize({ width: 393, height: 852 });
  await click("openInfo");
  await $("languageOptions").locator('[data-language="zh"]').tap();
  await click("usageInfo");
  await $("usageAccounts")
    .getByText(/额度较低/)
    .first()
    .waitFor();
  await p.emulateMedia({ colorScheme: "dark" });
  await p.setViewportSize({ width: 320, height: 568 });
  await fit("usageCenter", ["usageClose", "usageRefresh"]);
  await shot(p, "usage-compact-zh");
  await p.setViewportSize({ width: 844, height: 390 });
  await fit("usageCenter", ["usageClose", "usageRefresh"]);
  await shot(p, "usage-landscape");
  await click("usageClose");
  await p.setViewportSize({ width: 393, height: 852 });
  await click("openInfo");
  await click("voiceInfo");
  await voice("idle");
  await fit("voiceDialog", ["voiceChoose", "voiceClose"]);
  await shot(p, "voice-zh");
  await click("voiceClose");
  await click("openInfo");
  await $("languageOptions").locator('[data-language="en"]').tap();
  await click("closeInfo");
  await p.emulateMedia({ colorScheme: "light" });
  await choose("pickAttachment", {
    name: "keep.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("existing attachment"),
  });
  await $("fileChips")
    .getByText(/keep\.txt/)
    .first()
    .waitFor();
  await shot(p, "composer");
  await click("voiceKey");
  await voice("idle");
  await fit("voiceDialog", ["voiceChoose", "voiceClose"]);
  await shot(p, "voice");
  await file(Buffer.from("#EXTM3U\nforeign.m4a"));
  await $("voiceError")
    .getByText(/short clip/)
    .waitFor();
  await file(sample(1, true));
  await $("voiceError")
    .getByText(/No clear speech/)
    .waitFor();
  await file(sample(61));
  await $("voiceError")
    .getByText(/60 seconds/)
    .waitFor();
  const tracks = () => p.evaluate(() => navigator.mediaDevices.getUserMedia.states());
  assert.deepEqual(await tracks(), []);
  const records = await p.evaluate(() => typeof MediaRecorder !== "undefined");
  // Only WebKit on Linux comes without a recorder. The page then takes a file and says why.
  assert(records || (name === "webkit" && process.platform === "linux"));
  if (records) {
    await click("voiceStart");
    await $("voiceError")
      .getByText(/denied/i)
      .waitFor();
    await $("voiceKeyboard").waitFor();
    await click("voiceStart");
    await voice("recording");
    assert.deepEqual(await tracks(), ["live"]);
    await $("voiceTime")
      .getByText(/0:0[1-9]/)
      .waitFor();
    await shot(p, "recording");
    await click("voiceStop");
    await voice("ready");
    assert.deepEqual(await tracks(), ["ended"]);
    await click("voiceReset");
    await voice("idle");
    await click("voiceStart");
    await voice("recording");
    await click("voiceClose");
    assert.deepEqual(await tracks(), ["ended", "ended"]);
  } else await click("voiceClose");
  assert.equal((await state()).transcriptions, 0);
  await click("voiceKey");
  await voice("idle");
  if (records)
    console.log(
      name,
      "PASS denied permission, native recording, local decode, cancellation and track release",
    );
  else {
    await $("voiceError")
      .getByText(/can’t record/)
      .waitFor();
    assert(await $("voiceStart").isHidden());
    await $("voiceKeyboard").waitFor();
    console.log(name, "PASS no recorder in this browser: the page says so and takes a file");
  }
  const source = process.env.POCKET_QA_VOICE_WAV;
  const m4a = name === "webkit" && source && process.env.POCKET_QA_VOICE_M4A;
  if (m4a)
    await choose("voiceChoose", { name: "memo.m4a", mimeType: "audio/mp4", buffer: readFileSync(m4a) });
  else await file(source ? readFileSync(source) : sample(23));
  await voice("ready");
  await shot(p, "voice-ready");
  assert.equal((await state()).transcriptions, 0);
  await local("offline home");
  await p.waitForFunction(() => document.getElementById("dot").classList.contains("idle"));
  await click("voiceTranscribe");
  await $("voiceError")
    .getByText(/Connection lost/)
    .waitFor();
  await local("online home");
  await p.waitForFunction(() => !document.getElementById("dot").classList.contains("idle"));
  assert.equal((await state()).transcriptions, 0, "a reconnect must not resend the clip");
  assert.equal(await $("input").inputValue(), "Keep this draft.");
  await local("voice home fail");
  await click("voiceRetry");
  await $("voiceError")
    .getByText(/Transcription failed/)
    .waitFor();
  assert.equal((await state()).transcriptions, 1);
  await local("advance home");
  await click("voiceRetry");
  await $("voiceReview").waitFor({ timeout: source ? 95000 : 7200 });
  const recognized = await $("voiceReview").inputValue();
  if (source) assert.match(recognized, /工作进度|测试报告/);
  else assert.equal(recognized, "Review the local report.");
  assert.equal((await state()).transcriptions, 2);
  assert.equal((await state()).sent.length, 0);
  if (!source) assert.equal((await state()).audioBytes, 736000);
  assert.equal(await $("input").inputValue(), "Keep this draft.");
  await fit("voiceDialog", ["voiceInsert", "voiceReset", "voiceClose"]);
  await shot(p, "voice-review");
  await p.setViewportSize({ width: 320, height: 568 });
  await $("voiceReview").fill("x".repeat(2000));
  await click("voiceInsert");
  await $("voiceError").getByText(/2,000/).waitFor();
  assert.equal(await $("input").inputValue(), "Keep this draft.");
  await $("voiceReview").fill("Check @/private");
  await click("voiceInsert");
  await $("voiceError")
    .getByText(/file references/)
    .waitFor();
  await $("voiceReview").fill("Edited locally.");
  await fit("voiceDialog", ["voiceInsert", "voiceReset", "voiceClose"]);
  await shot(p, "voice-compact");
  await click("voiceInsert");
  assert.equal(await $("input").inputValue(), "Keep this draft.\nEdited locally.");
  assert.match(await $("fileChips").innerText(), /keep\.txt/);
  assert.equal(await $("entries").textContent(), rows);
  assert.deepEqual((await state()).sent, []);
  assert.doesNotMatch(
    await p.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /Edited locally|Team 5x|Review the local report|remainingFraction/,
  );
  console.log(
    name,
    "PASS private usage, refresh, account warnings, command scope, file bounds, manual retry and no-send draft",
    source ? (m4a ? "local ASR (M4A)" : "local ASR (WAV)") : "two encrypted pieces",
  );
  await p.setViewportSize({ width: 393, height: 852 });
  await $("fileChips").locator("button").first().tap();
  await $("input").fill("");
  if (source) {
    await send(p, "/resources");
    const stats = p.locator('.resource-speech[data-state="idle"]');
    await stats.waitFor();
    assert.equal(await stats.locator(".speech-current").count(), 0);
    assert.match(
      await stats.locator(".speech-peak").innerText(),
      /Last sampled peak.*(?:Footprint|RSS) \d+(?:\.\d+)? [GM]iB/s,
    );
    await shot(p, "voice-peak");
    await click("centerClose");
  }
  const hold = async (page) => {
    await local("advance home");
    await local("voice home hold");
    if (page === p && !(await $("input").inputValue())) await send(p, "/voice");
    else await tap(page, "voiceKey");
    const picker = page.waitForEvent("filechooser");
    await tap(page, "voiceChoose");
    await (await picker).setFiles({ name: "sample.wav", mimeType: "audio/wav", buffer: sample(1) });
    await tap(page, "voiceTranscribe");
    await page.locator("#voiceDialog[open][data-state=sending]").waitFor();
    assert.equal((await local("listening home")).ok, true);
    assert.equal((await state()).canStop, false);
  };
  await hold(p);
  const closed = Date.now();
  await click("voiceClose");
  assert.equal((await local("aborted home")).ok, true);
  assert(Date.now() - closed < 3500, "direct close must not wait for lease expiry");
  assert.equal((await state()).interrupted, 1);
  await $("input").fill("Unsent draft");
  await hold(p);
  await local("offline home");
  await $("voiceError")
    .getByText(/Connection lost/)
    .waitFor();
  assert.equal((await local("aborted home")).ok, true);
  const beforeRetry = await state();
  assert.equal(beforeRetry.interrupted, 2);
  await local("online home");
  await p.waitForFunction(() => !document.getElementById("dot").classList.contains("idle"));
  await $("voiceRetry").waitFor();
  assert.equal((await state()).transcriptions, beforeRetry.transcriptions);
  assert.equal(await $("input").inputValue(), "Unsent draft");
  await click("voiceClose");
  await $("input").fill("");
  console.log(
    name,
    "PASS immediate dialog cancellation, lease expiry with an open proxy, no silent retry or draft loss",
  );
  // Text that was made or edited here outlives the lock screen. A recording does not.
  const away = (page, hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  const says = (page, text) => page.locator("#toast").filter({ hasText: text }).waitFor();
  const clip = async (page) => {
    await local("advance home");
    await local("voice home answer");
    await tap(page, "voiceKey");
    const picker = page.waitForEvent("filechooser");
    await tap(page, "voiceChoose");
    await (await picker).setFiles({ name: "memo.wav", mimeType: "audio/wav", buffer: sample(1) });
    await page.locator("#voiceDialog[open][data-state=ready]").waitFor();
  };
  const recognise = async (page) => {
    await clip(page);
    await tap(page, "voiceTranscribe");
    await page.locator("#voiceReview").waitFor({ timeout: source ? 95000 : 7200 });
  };
  await $("input").fill("First line");
  await recognise(p);
  await $("voiceReview").fill("Call the lab first.");
  await away(p, true);
  assert.equal(await $("voiceDialog").count(), 0);
  assert.equal(await $("input").inputValue(), "First line\nCall the lab first.");
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.endsWith(":draft")));
  assert.doesNotMatch(await p.evaluate(() => JSON.stringify(localStorage)), /Call the lab/);
  await p.evaluate(() => (document.getElementById("toast").hidden = true));
  await away(p, false);
  await says(p, /draft/i);
  // Text that cannot join the draft waits in the sheet and says why. Closing it is a choice.
  await recognise(p);
  await $("voiceReview").fill("Check @/private");
  await away(p, true);
  await away(p, false);
  assert.equal(await $("voiceReview").inputValue(), "Check @/private");
  await $("voiceError")
    .getByText(/file references/)
    .waitFor();
  await click("voiceClose");
  assert.equal(await $("input").inputValue(), "First line\nCall the lab first.");
  // Audio is cleared, and the page says so afterwards.
  const before = (await state()).transcriptions;
  await clip(p);
  await away(p, true);
  assert.equal(await $("voiceDialog").count(), 0);
  await away(p, false);
  await says(p, /audio.*cleared/i);
  assert.equal((await state()).transcriptions, before);
  assert.deepEqual((await state()).sent, []);
  await $("input").fill("");
  console.log(
    name,
    "PASS transcribed text goes into the draft when the page is left; audio is cleared, with a note",
  );
  const tablet = await phone(1024, 768);
  await pair(tablet, "home", true);
  await tablet.locator("#takeHere").waitFor();
  assert(await tablet.locator("#voiceKey").isHidden());
  await tap(tablet, "usageKey");
  await tablet
    .locator("#usageNotice")
    .getByText(/Only context/)
    .waitFor();
  assert(await tablet.locator("#usageRefresh").isHidden());
  assert.doesNotMatch(await tablet.locator("#usageCenter").innerText(), /Plus|5,108|Team 5x/);
  await shot(tablet, "observer");
  await tap(tablet, "usageClose");
  await hold(p);
  await tap(tablet, "takeHere");
  await tap(tablet, "claimControl");
  await $("voiceDialog").waitFor({ state: "detached" });
  await $("observing").waitFor();
  assert.equal((await local("aborted home")).ok, true);
  assert.equal((await state()).interrupted, 3);
  assert.equal(await $("input").inputValue(), "");
  assert.deepEqual((await state()).sent, []);
  console.log(
    name,
    "PASS observer context only; takeover stopped in-flight recognition and discarded the result",
  );
  if (await tablet.locator("#center").isVisible()) await tap(tablet, "centerClose");
  // Text that is ready when another device takes over stays on this one, as a draft.
  await recognise(tablet);
  await tablet.locator("#voiceReview").fill("Ask for the second sample.");
  await tap(p, "takeHere");
  await tap(p, "claimControl");
  await tablet.locator("#voiceDialog").waitFor({ state: "detached" });
  await tablet.locator("#observing").waitFor();
  assert.equal(await tablet.locator("#input").inputValue(), "Ask for the second sample.");
  assert.equal(await $("input").inputValue(), "");
  await tap(tablet, "takeHere");
  await tap(tablet, "claimControl");
  await $("observing").waitFor();
  if (await tablet.locator("#center").isVisible()) await tap(tablet, "centerClose");
  assert.equal(await tablet.locator("#input").inputValue(), "Ask for the second sample.");
  assert.deepEqual((await state()).sent, []);
  await tablet.locator("#input").fill("");
  console.log(name, "PASS a takeover leaves transcribed text in the draft of the device that made it");
  await hold(tablet);
  await tablet.close();
  assert.equal((await local("aborted home")).ok, true);
  assert.equal((await state()).interrupted, 4);
  assert.deepEqual((await state()).sent, []);
  console.log(name, "PASS closing the controlling page leaves no transcription in flight");
}
