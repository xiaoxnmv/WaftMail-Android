import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, back, click, find, launch, withWebView } from "./emulator.mjs";

// Exercise the installed WebView and the real IME on a dedicated test AVD. Never
// replace the user's density or rotation settings. Restore any original size override.
launch();
await withWebView(async evaluate => {
  const saved = adb("shell", "wm", "size");
  assert.match(saved, /Physical size: \d+x\d+/);
  const original = saved.match(/Override size: (\d+x\d+)/)?.[1] ?? "reset";
  const scale = await evaluate(() => devicePixelRatio);
  assert.ok(scale >= 1 && scale <= 4);
  const reader = '[data-message-id="demo-msg-roadmap-3"]';
  const editor = "[data-mobile-compose] .ProseMirror";
  const resize = async (width, height) => {
    const px = [width, height].map(value => Math.round(value * scale)).join("x");
    adb("shell", "wm", "size", px);
    for (let attempt = 0; attempt < 45; attempt++) {
      if (await evaluate(width => Math.abs(innerWidth - width) <= 2, width)) {
        await delay(450);
        assert.ok(await evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        return;
      }
      await delay(200);
    }
    assert.fail("WebView did not resize");
  };
  try {
    await resize(384, 832);
    await find(evaluate, '[data-mobile-shell="drawer"] [data-tour="list"]');
    await find(evaluate, '.mobile-tabs button:nth-child(3)', "Compose");
    await click(evaluate, '[data-tour="mobile-features"]');
    await click(evaluate, ".mobile-picker > .mobile-accent");
    await find(evaluate, '[data-tab-index="4"] .mobile-row');
    const gesture = await evaluate(() => {
      const handles = [...document.querySelectorAll(".mobile-row button:first-child")];
      const labels = [...document.querySelectorAll(".mobile-name span")].map(s => s.innerText);
      const point = button => {
        const rect = button.getBoundingClientRect();
        const top = (832 - innerHeight) / 2;
        return [rect.x + rect.width / 2, top + rect.y + rect.height / 2]
          .map(value => String(Math.round(value * devicePixelRatio)));
      };
      return { labels, start: point(handles[0]), end: point(handles[3]) };
    });
    const [first, second, third, fourth, last] = gesture.labels;
    try {
      adb("shell", "input", "swipe", ...gesture.start, ...gesture.end, "850");
      await delay(350);
      const moved = await evaluate(() =>
        [...document.querySelectorAll(".mobile-name span")].map(s => s.innerText));
      assert.deepEqual(moved, [second, third, fourth, first, last]);
    } finally {
      back(); // Cancel the preview without changing preferences.
      await delay(450);
    }
    await find(evaluate, '.mobile-tabs button:nth-child(3)', "Compose");
    console.log("PASS Android touch drag across three tabs and cancel without saving");
    await click(evaluate, '[data-thread-id="demo-waftmail:th:th-roadmap"] > [role=button]');
    await find(evaluate, reader);
    await resize(1088, 768);
    await find(evaluate, '[data-mobile-shell="wide"] aside');
    await find(evaluate, reader);
    assert.ok(await evaluate(() => {
      const [sidebar, list, detail] = ["aside", "[data-tour=list]", "[data-tour=reader]"]
        .map(s => document.querySelector(s)?.getBoundingClientRect());
      return sidebar?.width > 0 && list?.width > 0 && detail?.width > 0 &&
        sidebar.right <= list.left + 1 && list.right <= detail.left + 1 && detail.right <= innerWidth + 1;
    }));
    await resize(832, 384);
    await find(evaluate, '[data-mobile-shell="drawer"] [data-tour="reader"]');
    await find(evaluate, reader);
    console.log("PASS phone to tablet to landscape keeps the same conversation and non-overlapping panes");

    await click(evaluate, ".mobile-tabs button:nth-child(3)");
    await find(evaluate, editor);
    // Android may already have opened the IME for the auto-focused To field.
    await delay(1250);
    if (await evaluate(() => innerHeight <= 260)) {
      back();
      await delay(850);
      await find(evaluate, editor);
    }
    const tap = await evaluate(css => {
      const rect = document.querySelector(css).closest(".waftmail-scroll").getBoundingClientRect();
      if (rect.height < 80 || document.querySelector("[data-mobile-compose] [role=row]")) return null;
      // Inset from the top of the editing area, clear of the toolbar and the status bar.
      return [rect.left + 48, rect.top + 56].map(n => String(Math.round(n * devicePixelRatio)));
    }, editor);
    assert.ok(tap, "Expected an empty message with no recipients");
    adb("shell", "input", "tap", ...tap);
    await find(evaluate, editor + ":focus");
    const metrics = await evaluate(async function keyboardLayout() {
      // Gboard may be starting for the first time since boot. Wait for the final inset.
      let previous = 0;
      let stable = 0;
      for (let i = 0; i < 200 && stable < 4; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        stable = innerHeight <= 260 && innerHeight === previous ? stable + 1 : 0;
        previous = innerHeight;
      }
      const body = document.querySelector("[data-compose-editor]").getBoundingClientRect();
      const toolbar = document.querySelector("[data-compose-toolbar]").getBoundingClientRect();
      const send = document.querySelector("[data-compose-toolbar] > div:last-child button:last-child").getBoundingClientRect();
      return { height: innerHeight, body: body.height, separate: body.bottom <= toolbar.top + 1,
        visible: send.left >= 0 && send.right <= innerWidth + 1 && send.top >= toolbar.top && send.bottom <= innerHeight + 1 };
    });
    assert.ok(metrics.height <= 260 && metrics.body >= 48 && metrics.separate && metrics.visible,
      "Check IME layout or enable the software keyboard " + JSON.stringify(metrics));
    back();
    await delay(650);
    await find(evaluate, editor);
    assert.ok(await evaluate(() => innerHeight > 260 && document.querySelector("[data-compose-addresses]").offsetHeight > 0));
    back();
    await delay(550);
    assert.equal(await evaluate(css => !!document.querySelector(css), editor), false);
    await find(evaluate, reader);
    await resize(384, 832);
    back();
    await find(evaluate, '[data-tour="list"]');
    console.log("PASS Android landscape keyboard, visible editor and Send, two-stage Back and portrait restore");
  } finally {
    adb("shell", "wm", "size", original);
  }
});
