import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, app, launch, withWebView } from "./emulator.mjs";

// Exercise the real foreground service via the existing private command. This test
// runs only with a demo account, so no IMAP credentials or server are needed.
launch();
const settings = (read, action, options) => read(request =>
  window.__TAURI_INTERNALS__.invoke("android_sync_settings", request), { action, options });
const service = () => adb("shell", "dumpsys", "activity", "services", app + "/.InstantMailService");
async function waitForService(expected) {
  for (let i = 0; i < 40; i++) {
    if (/isForeground=true.*foregroundId=44/s.test(service()) === expected) return;
    await delay(500);
  }
  assert.fail("Unexpected foreground listener state: expected " + expected);
}
await withWebView(async read => {
  const initial = await settings(read, "read");
  assert.ok(initial.enabled && initial.scheduled && initial.alertsAllowed);
  assert.equal(initial.continuous, false);
  assert.deepEqual(initial.listening, []);
  await settings(read, "startLive");
  await waitForService(true);
  const status = await settings(read, "read");
  assert.ok(status.continuous && status.liveActive && !status.liveFailed);
});
try {
  adb("shell", "input", "keyevent", "KEYCODE_HOME");
  await delay(1500);
  await waitForService(true);
  // Only reboot an explicitly selected, isolated demo emulator.
  if (process.env.WAFT_TEST_REBOOT === "1") {
    adb("reboot");
    await delay(5000);
    let booted = false;
    for (let i = 0; i < 180; i++) {
      try {
        if (adb("shell", "getprop", "sys.boot_completed") === "1") {
          booted = true;
          break;
        }
      } catch { /* transport is offline during boot */ }
      await delay(3000);
    }
    assert.ok(booted);
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
    adb("shell", "wm", "dismiss-keyguard");
    await waitForService(true);
    console.log("PASS listener restored without launching the Activity");
  }
} finally {
  launch();
  await withWebView(async read => {
    const stopped = await settings(read, "stopLive");
    assert.ok(!stopped.continuous && !stopped.liveActive && stopped.scheduled);
  });
}
await waitForService(false);
console.log("PASS continuous listener, background, stop and periodic fallback");
