import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, app, launch, withWebView } from "./emulator.mjs";

// Exercise the real foreground service via the existing private command. This test
// runs only with a demo account, so no IMAP credentials or server are needed.
launch();
const settings = (read, action, options) => read(request =>
  window.__TAURI_INTERNALS__.invoke("android_sync_settings", request), { action, options });
const service = () => adb("shell", "dumpsys", "activity", "services", app + "/.InstantMailService");
await withWebView(async read => {
  const initial = await settings(read, "read");
  assert.ok(initial.enabled && initial.scheduled && initial.alertsAllowed);
  assert.equal(initial.liveUntil, 0);
  assert.deepEqual(initial.listening, []);
  await assert.rejects(settings(read, "startLive", { duration: 1 }));
  try {
    await settings(read, "startLive", { duration: 30 });
    for (let i = 0; i < 40; i++) {
      if ((await settings(read, "read")).liveUntil) break;
      await delay(250);
    }
    const status = await settings(read, "read");
    assert.ok(status.liveUntil > await read(() => Date.now()) + 29 * 60000);
    assert.equal(status.starting, false);
    assert.equal(status.liveFailed, false);
    adb("shell", "input", "keyevent", "KEYCODE_HOME");
    await delay(1500);
    assert.match(service(), /isForeground=true.*foregroundId=44/s);
  } finally {
    launch();
    const stopped = await settings(read, "stopLive");
    assert.equal(stopped.liveUntil, 0);
    assert.ok(stopped.scheduled && stopped.minutes === initial.minutes);
  }
});
await delay(600);
assert.doesNotMatch(service(), /isForeground=true/);
console.log("PASS Android instant mail countdown, background service, stop and periodic fallback");
