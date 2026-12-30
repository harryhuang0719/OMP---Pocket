// How the page of a new device pairs. Used by the suites with a real page.
// The page gets its code by itself. Only Safari on a phone or tablet, and a page of another computer, wait for a tap.
export async function asks(p) {
  const ask = p.locator("#retry"),
    code = p.locator("#binding");
  await p.waitForFunction(() => {
    const [ask, code] = ["retry", "binding"].map((id) => document.getElementById(id));
    return (
      !code.hidden ||
      (!ask.hidden && !ask.disabled && /申请设备编号|Request device code/.test(ask.textContent))
    );
  });
  if (await code.isHidden()) await ask.tap();
  await code.waitFor({ state: "visible" });
}
// The code was confirmed. The page looks every three seconds, or at once after a tap.
export async function enters(p) {
  await p
    .locator("#retry")
    .tap({ timeout: 400 })
    .catch(() => {});
  await p.locator("#shell").waitFor({ state: "visible" });
}
