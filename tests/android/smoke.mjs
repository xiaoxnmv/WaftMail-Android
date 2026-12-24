import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, app, back, click, find, launch, withWebView } from "./emulator.mjs";

// Use the English API 35 test image in portrait orientation with the demo mailbox.
async function backTo(evaluate, selector) {
  back();
  await delay(450);
  await find(evaluate, selector);
}
async function openEditor(evaluate) {
  await click(evaluate, '[data-tour="mobile-features"]');
  await click(evaluate, ".mobile-picker > .mobile-accent");
}
const save = ".mobile-picker > .mobile-section-title button:last-child";
const reset = ".mobile-picker > .mobile-section-title:last-child button:first-child";
const menu = '[data-tour="mobile-menu"]';
const inbox = '[data-tour="list"]';
const reader = '[data-message-id="demo-msg-roadmap-3"]';
const row = '[data-thread-id="demo-waftmail:th:th-roadmap"] > [role="button"]';
const edit = "[data-mobile-compose] .ProseMirror";

launch();
await withWebView(async evaluate => {
  const prefs = await evaluate(() => window.__TAURI_INTERNALS__.invoke("get_mobile_preferences"));
  if (!prefs.introDone) {
    await find(evaluate, '[role="dialog"]', "Get started");
    await evaluate(() => [...document.querySelectorAll("button")].find(b => b.innerText === "Get started").click());
    await find(evaluate, '[role="dialog"]', "Custom mailbox");
    back();
  }
  if (!prefs.tourDone) {
    await find(evaluate, "[data-tour-card]");
    await delay(650);
    assert.equal(await evaluate(() => document.querySelector("[data-tour-card]").getBoundingClientRect().bottom <
      document.querySelector(".mobile-bar").getBoundingClientRect().top), true);
    await evaluate(() => [...document.querySelectorAll("[data-tour-card] button")]
      .find(b => b.innerText === "Skip tour").click());
    await delay(500);
    assert.equal(await evaluate(async () => (await window.__TAURI_INTERNALS__.invoke("get_mobile_preferences")).tourDone), true);
  }
  await find(evaluate, inbox);
  const noCustomizations = ["bottom", "sidebar"].every(bar => !prefs.navigation || (
    prefs.navigation[bar].every(item => !item.label && !item.hidden && !item.accountId && item.target === item.icon) &&
    prefs.navigation[bar].map(i => i.target).join(",") === (bar === "bottom"
      ? "inbox,todos,compose,ai,settings" : "inbox,starred,snoozed,todos,sent,drafts,archive,spam,trash")
  ));
  assert.ok(noCustomizations, "Run on a test profile with default navigation");
  await click(evaluate, menu);
  await find(evaluate, "aside .mobile-links");
  await backTo(evaluate, inbox);
  assert.equal(await evaluate(() => !!document.querySelector(".mobile-scrim")), false);
  await click(evaluate, '.mobile-tabs button:nth-child(2)');
  await find(evaluate, 'input[placeholder="Add a to-do"]');
  await backTo(evaluate, inbox);
  await click(evaluate, '.mobile-tabs button:nth-child(5)');
  await click(evaluate, "[data-settings-to=notifications]");
  await find(evaluate, ".waft-settings", "Background push");
  await backTo(evaluate, "[data-settings-page=home]");
  await backTo(evaluate, inbox);
  assert.equal(await evaluate(() => !!document.querySelector(".waft-settings")), false);
  await openEditor(evaluate);
  await click(evaluate, '[data-tab-index="0"] .mobile-row button:nth-child(4)');
  await click(evaluate, '[data-tab-index="0"] .mobile-row button:nth-child(5)');
  await click(evaluate, ".mobile-segments button:last-child");
  await click(evaluate, ".mobile-name");
  await evaluate(() => {
    const input = document.querySelector(".mobile-edit input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Android test inbox");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(evaluate, save);
  await find(evaluate, ".mobile-tabs button:nth-child(4):last-child");
});

adb("shell", "am", "force-stop", app);
launch();
await withWebView(async evaluate => {
  await find(evaluate, ".mobile-tabs button:nth-child(4):last-child");
  assert.equal(await evaluate(() => !!document.querySelector('[role="dialog"]')), false);
  await click(evaluate, menu);
  await find(evaluate, "aside .mobile-links", "Android test inbox");
  await backTo(evaluate, inbox);
  await openEditor(evaluate);
  await click(evaluate, reset);
  await click(evaluate, ".mobile-segments button:last-child");
  await click(evaluate, reset);
  await click(evaluate, save);
  await find(evaluate, ".mobile-tabs button:nth-child(5):last-child");
  console.log("PASS Android startup, Back, settings, navigation save, immediate restart and reset");

  await find(evaluate, row);
  const clean = await evaluate(async () => {
    const detail = await window.__TAURI_INTERNALS__.invoke("get_thread_detail", {
      threadId: "demo-waftmail:th:th-roadmap", spam: false,
    });
    return !detail.messages.some(msg => msg.isDraft);
  });
  assert.ok(clean, "Use a test profile without unfinished replies to the roadmap sample");
  await click(evaluate, row);
  await find(evaluate, reader);
  if (await evaluate(css => !!document.querySelector(css + ' [data-message-heading="closed"]'), reader)) {
    await click(evaluate, reader + " header");
  }
  await click(evaluate, reader + " [data-message-reply]");
  await find(evaluate, edit);
  await find(evaluate, "[data-mobile-compose]", "mo.chen@waft.example");
  await find(evaluate, "[data-reply-quote]");
  const filename = "waft-test-" + Date.now() + ".txt";
  const inserted = await evaluate(function editReply(filename) {
    const editor = document.querySelector("[data-mobile-compose] .ProseMirror");
    editor.focus();
    const range = document.createRange();
    range.setStart(editor.querySelector("p"), 0);
    range.collapse(true);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const changed = document.execCommand("insertText", false, "Android draft fixture");
    const transfer = new DataTransfer();
    transfer.items.add(new File(["synthetic attachment"], filename, { type: "text/plain" }));
    const picker = document.querySelector("[data-mobile-compose] input[type=file]");
    picker.files = transfer.files;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    return changed;
  }, filename);
  assert.equal(inserted, true);
  await find(evaluate, "[data-mobile-compose]", filename);
  await delay(450);
  back();
  await delay(800);
  if (await evaluate(css => !!document.querySelector(css), edit)) back();
  await find(evaluate, "[data-discard-draft]");
  const exported = await evaluate(async function checkDraft(filename) {
    const { invoke } = window.__TAURI_INTERNALS__;
    const detail = await invoke("get_thread_detail", { threadId: "demo-waftmail:th:th-roadmap", spam: false });
    const draft = detail.messages.find(msg => msg.isDraft);
    if (!draft || draft.to.length !== 1 || draft.to[0].email !== "mo.chen@waft.example" ||
        draft.cc.length || draft.bcc.length || !draft.snippet.includes("Android draft fixture") ||
        draft.attachments.length !== 1 || draft.attachments[0].filename !== filename) return false;
    const saved = await invoke("save_attachment_to_downloads", { attachmentId: draft.attachments[0].id });
    return saved.name === filename && saved.path.startsWith("content://media/");
  }, filename);
  assert.equal(exported, true);
  assert.equal(adb("shell", "cat", "/sdcard/Download/" + filename), "synthetic attachment");
  await evaluate(() => [...document.querySelectorAll("[data-message-id] button")]
    .find(el => el.innerText.includes("Continue editing")).click());
  await find(evaluate, edit, "Android draft fixture");
  await find(evaluate, "[data-mobile-compose]", filename);
  // Discard just the new local test reply. This script never sends mail.
  await click(evaluate, "[data-mobile-compose] [data-discard-draft]");
  await delay(700);
  assert.equal(await evaluate(css => !!document.querySelector(css), edit), false);
  await backTo(evaluate, inbox);
  console.log("PASS Android reply, quoted message, attachment, Back, draft reopen and original bytes in Downloads");
});
