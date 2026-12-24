import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adb, app, back, click, find, launch, withWebView } from "./emulator.mjs";

const threadId = "demo-waftmail:th:th-roadmap";
const row = '[data-thread-id="' + threadId + '"] > [role="button"]';
const editor = "[data-mobile-compose] .ProseMirror";
const marker = "Android reply-all check " + Date.now();

async function openThread(evaluate) {
  if (!await evaluate(() => !!document.querySelector('[data-message-id="demo-msg-roadmap-3"]'))) {
    await click(evaluate, row);
  }
  await find(evaluate, '[data-message-id="demo-msg-roadmap-3"]');
}

async function drafts(evaluate) {
  return evaluate(async id => {
    const { messages } = await window.__TAURI_INTERNALS__.invoke("get_thread_detail", { threadId: id, spam: false });
    return messages.filter(m => m.isDraft).map(m => ({
      id: m.id, account: m.accountId, to: m.to.map(p => p.email), cc: m.cc.map(p => p.email),
      bcc: m.bcc.map(p => p.email), snippet: m.snippet, attachments: m.attachments.length,
    }));
  }, threadId);
}

async function action(evaluate, number, index) {
  const card = '[data-message-id="demo-msg-roadmap-' + number + '"]';
  await find(evaluate, card);
  if (await evaluate(css => !!document.querySelector(css + ' [data-message-heading="closed"]'), card)) {
    await click(evaluate, card + " header");
  }
  await find(evaluate, card + " [data-message-reply]");
  await evaluate(({ card, index }) => {
    const button = document.querySelectorAll(card + " [data-message-reply]")[index];
    if (!button || !button.getClientRects().length) throw new Error("Missing reply action");
    button.click();
  }, { card, index });
}

async function discard(evaluate) {
  await click(evaluate, "[data-mobile-compose] [data-discard-draft]");
  for (let i = 0; i < 50 && await evaluate(css => !!document.querySelector(css), editor); i++) {
    await delay(100);
  }
  assert.equal(await evaluate(css => !!document.querySelector(css), editor), false);
  assert.equal((await drafts(evaluate)).length, 0);
}

// Work exclusively on the original synthetic profile. Never press Send.
launch();
let saved;
await withWebView(async evaluate => {
  assert.equal((await drafts(evaluate)).length, 0, "Use a fixture with no pending roadmap drafts");
  await openThread(evaluate);
  await action(evaluate, 1, 1);
  await find(evaluate, editor);
  await find(evaluate, "[data-reply-quote]");
  assert.equal(await evaluate(text => {
    const body = document.querySelector("[data-mobile-compose] .ProseMirror");
    body.focus();
    getSelection().collapse(body.querySelector("p"), 0);
    return document.execCommand("insertText", false, text);
  }, marker), true);
  await delay(550);
  back();
  await delay(750);
  if (await evaluate(css => !!document.querySelector(css), editor)) back();
  await find(evaluate, "[data-discard-draft]");
  const list = await drafts(evaluate);
  assert.equal(list.length, 1);
  saved = list[0];
  assert.equal(saved.account, "demo-waftmail");
  assert.deepEqual(saved.to, ["zhixia@studio-aura.design"]);
  assert.deepEqual(saved.cc, ["mo.chen@waft.example"]);
  assert.deepEqual(saved.bcc, []);
  assert.equal(saved.attachments, 0);
  assert.ok(saved.snippet.includes(marker));
});

adb("shell", "am", "force-stop", app);
launch();
await withWebView(async evaluate => {
  assert.deepEqual(await drafts(evaluate), [saved]);
  await openThread(evaluate);
  await find(evaluate, "[data-discard-draft]");
  await evaluate(() => [...document.querySelectorAll("[data-message-id] button")]
    .find(el => el.innerText.includes("Continue editing")).click());
  await find(evaluate, editor, marker);
  await find(evaluate, "[data-reply-quote]");
  const addresses = await evaluate(() =>
    [...document.querySelectorAll("[data-compose-addresses] > div")].slice(1, -1).map(row =>
      [...row.querySelectorAll("span[title]")].map(tag => tag.title)));
  assert.deepEqual(addresses, [saved.to, saved.cc]);
  await discard(evaluate);
  console.log("PASS Android Reply All keeps the original sender and Cc, excludes self, and survives process restart");

  // The first sample has metadata-only attachments. Never silently omit them.
  await action(evaluate, 1, 2);
  await find(evaluate, "[data-sonner-toaster]", "Could not fetch the original attachment");
  assert.equal(await evaluate(css => !!document.querySelector(css), editor), false);
  assert.equal((await drafts(evaluate)).length, 0);

  // A different message in the same thread can still be forwarded without recipients.
  await action(evaluate, 3, 2);
  await find(evaluate, editor + " blockquote", "Figma");
  const forward = await evaluate(() => {
    const fields = document.querySelector("[data-compose-addresses]");
    return {
      subject: fields.lastElementChild.querySelector("input").value,
      recipients: [...fields.children].slice(1, -1).flatMap(row =>
        [...row.querySelectorAll("span[title], input")].map(el => el.title || el.value).filter(Boolean)),
      quote: !!document.querySelector("[data-reply-quote]"),
    };
  });
  assert.match(forward.subject, /^Fwd: .*Q4/);
  assert.deepEqual(forward.recipients, []);
  assert.equal(forward.quote, false);
  await discard(evaluate);
  back();
  await find(evaluate, row);
  console.log("PASS Android reports missing attachments and can forward another message with no inherited recipients");
});
