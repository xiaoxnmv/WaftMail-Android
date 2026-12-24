import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, back, click, find, launch, withWebView } from "./emulator.mjs";

const reader = '[data-message-id="demo-msg-roadmap-3"]';
launch();
await withWebView(async evaluate => {
  if (!await evaluate(css => !!document.querySelector(css), reader)) {
    await click(evaluate, '[data-thread-id="demo-waftmail:th:th-roadmap"] > [role=button]');
  }
  await find(evaluate, reader);
  // A cancelled print must release the document and leave the original reader intact.
  for (let attempt = 0; attempt < 2; attempt++) {
    await evaluate(() => {
      const more = document.querySelector("[data-reader-more]");
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await find(evaluate, '[role="menu"]', "Export PDF / print");
    await evaluate(() => [...document.querySelectorAll('[role="menuitem"]')]
      .find(el => el.innerText.trim() === "Export PDF / print").click());
    let preview = false;
    for (let n = 0; n < 35 && !preview; n++) {
      await delay(300);
      preview = /mCurrentFocus=.*com\.android\.printspooler\//.test(adb("shell", "dumpsys", "window"));
    }
    assert.equal(preview, true, "The Android print dialog did not open");
    await delay(1200);
    // No printer is selected and no document is submitted.
    back();
    await delay(1100);
    await find(evaluate, reader);
    assert.equal(await evaluate(() => document.visibilityState), "visible");
  }
  back();
  await find(evaluate, '[data-tour="list"]');
  console.log("PASS Android PDF preview, cancel, reopen, cancel and return to list");
});
