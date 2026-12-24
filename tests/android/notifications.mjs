import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, launch, withWebView } from "./emulator.mjs";

launch();
await withWebView(async evaluate => {
  await evaluate(async function requireNotifications() {
    const { invoke } = window.__TAURI_INTERNALS__;
    const prefs = await invoke("get_mobile_preferences");
    if (!prefs.tourDone) throw Error("Complete onboarding before testing notifications");
    if ((await invoke("notification_permission")) !== "allowed" ||
        !(await invoke("get_settings")).newMailNotifications) {
      throw Error("Allow notifications in the app and on the test emulator");
    }
  });
});
const avd = adb("emu", "avd", "name").split("\n")[0].trim();
adb("shell", "input", "keyevent", "KEYCODE_HOME");
const outcome = adb("shell", "am", "instrument", "-w", "-e", "waftFixture", avd,
  "-e", "postForTap", "true", "app.waftmail.android.test/androidx.test.runner.AndroidJUnitRunner");
assert.match(outcome, /OK \(4 tests\)/);
console.log("PASS Android Keystore, private file boundary, notification controls and de-duplication");

// Inspect the system shade only on the dedicated English-language test image.
adb("shell", "cmd", "statusbar", "expand-notifications");
try {
  await delay(1300);
  // API 35 can report a successful dump to /dev/tty without returning any XML.
  const hierarchy = "/data/local/tmp/waft-shade-" + process.pid + ".xml";
  let screen;
  try {
    adb("shell", "uiautomator", "dump", hierarchy);
    screen = adb("shell", "cat", hierarchy);
  } finally {
    adb("shell", "rm", "-f", hierarchy);
  }
  const label = screen.match(/<node [^>]*text="You have new mail\."[^>]*package="com\.android\.systemui"[^>]*>/);
  assert.ok(label, "Waft test notification not found in the system shade");
  const bounds = label[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  assert.ok(bounds);
  const [, x1, y1, x2, y2] = bounds.map(Number);
  adb("shell", "input", "tap", String((x1 + x2) >> 1), String((y1 + y2) >> 1));
  await delay(2000);
} finally {
  adb("shell", "cmd", "statusbar", "collapse");
}
await withWebView(async evaluate => {
  const opened = await evaluate(async function checkReader() {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (document.querySelector('[data-message-id="demo-msg-roadmap-3"]')) {
        return (await window.__TAURI_INTERNALS__.invoke("take_notification_target")) === null;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  });
  assert.equal(opened, true, "Tap must open the synthetic conversation and consume its target");
});
console.log("PASS tapping a system notification opens the expected conversation");
