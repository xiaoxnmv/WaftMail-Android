import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, app, find, launch, withWebView } from "./emulator.mjs";

// Only the dedicated AVD and its original demo account pass withWebView's guard.
// Never use force-stop: Android intentionally suppresses jobs for stopped packages.
launch();
let before;
await withWebView(async read => {
  const settings = await read(() => window.__TAURI_INTERNALS__.invoke("android_sync_settings", { action: "read" }));
  assert.ok(settings.enabled && settings.scheduled && !settings.wifi && !settings.pending,
    "Enable periodic mail and allow all networks in the test profile");
  before = settings.last;
  await find(read, '[data-waft-scroll="list"]');
  const swipe = (from, to) => adb("shell", "input", "swipe", from, "625", to, "625", "360");
  swipe("145", "580");
  await find(read, ".mobile-scrim");
  await delay(400);
  swipe("510", "140");
  await delay(550);
  assert.equal(await read(() => !!document.querySelector(".mobile-scrim")), false);
});
console.log("PASS Android list swipe opens drawer and reverse swipe closes it");
const processId = () => adb("shell", "pidof " + app + " || true");
adb("shell", "input", "keyevent", "KEYCODE_HOME");
for (let i = 0; i < 12 && processId(); i++) {
  await delay(1000);
  adb("shell", "am", "kill", app);
  await delay(300);
}
assert.equal(processId(), "", "App did not leave memory");
assert.match(adb("shell", "cmd", "jobscheduler", "run", "-f", app, "41501"), /Running job/i);
let finished = false;
for (let i = 0; i < 60; i++) {
  await delay(500);
  const status = adb("shell", "run-as", app, "cat", "shared_prefs/mail_schedule.xml");
  const last = Number(status.match(/name="last" value="(\d+)"/)?.[1]);
  if (last > before) {
    assert.match(status, /name="result" value="0"/, "Expected successful run without eligible accounts");
    finished = true;
    break;
  }
}
assert.ok(finished, "System job did not finish after process eviction");
assert.ok(!adb("shell", "dumpsys", "window").split("\n").some(line =>
  line.includes("mCurrentFocus") && line.includes(app)));
launch();
await withWebView(async read => {
  const current = await read(() => window.__TAURI_INTERNALS__.invoke("android_sync_settings", { action: "read" }));
  assert.ok(current.scheduled && current.last > before && current.result === 0);
});
console.log("PASS periodic system job starts without Activity, skips demo and survives app reopen");
