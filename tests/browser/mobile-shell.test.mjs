import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": Android drawer, custom navigation, reply and tablet layout", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      const read = (expression) => page.evaluate("document.querySelector('iframe').contentWindow.eval("
        + JSON.stringify(expression) + ")");
      const until = async (expression) => {
        for (let i = 0; i < 150; i++) {
          if (await read(expression)) return;
          await delay(40);
        }
        const errors = await read("window.fixtureErrors");
        assert.fail(expression + " " + JSON.stringify(errors));
      };
      const click = async (selector) => {
        const query = "document.querySelector(" + JSON.stringify(selector) + ")";
        await until("!!" + query);
        await read(query + ".click();void 0");
      };
      await page.evaluate(`document.body.replaceChildren();var frame=document.createElement("iframe");
        frame.width=390;frame.height=820;document.body.append(frame);void 0`);
      await read(`Object.defineProperty(navigator,"userAgent",{value:"Mozilla/5.0 (Linux; Android 15; wv)"});
        Object.defineProperty(navigator,"platform",{value:"Linux aarch64"});
        window.fixtureErrors = [];
        window.addEventListener("error", e => fixtureErrors.push(e.error?.stack?.slice(0, 800) || e.message));
        window.addEventListener("unhandledrejection", e => fixtureErrors.push(String(e.reason)));
        const memory = new Map();
        Object.defineProperty(window,"localStorage",{value:{
          getItem:key=>memory.get(key)??null, setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)
        }});
        document.documentElement.dataset.windowPlatform="mobile";void 0`);
      const script = await (bundle ??= buildTestBundle("mobile-shell.tsx", "fixture", { styles: true }));
      await read(script + "\n;fixture.mount();void 0");
      await until("fixture.state().rows.length === 3 && !!document.querySelector('[data-mobile-shell=drawer]')");
      assert.equal(await read("!!document.querySelector('[data-tour=sidebar]')"), false);
      assert.equal(await read("document.querySelectorAll('.mobile-tabs button').length"), 5);
      assert.equal(await read("document.documentElement.scrollWidth <= innerWidth"), true);
      assert.equal(await read("Array.from(document.querySelectorAll('[data-mail-hover-actions] button')).some(b => b.offsetWidth > 0)"), false);
      await click(".mobile-tabs button:nth-child(4)");
      await until("!!document.querySelector('.waft-settings .mobile-settings-close')");
      await until("document.querySelector('.mobile-settings-close').getBoundingClientRect().height >= 44");
      await click(".mobile-settings-close");
      await until("!document.querySelector('.waft-settings')");
      await read("fixture.configureChat();void 0");
      await click(".mobile-tabs button:nth-child(4)");
      await until("!!document.querySelector('.mobile-chat textarea')");
      const ask = async question => {
        await read("(() => {const box = document.querySelector('.mobile-chat textarea');" +
          "Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, " +
          JSON.stringify(question) + ");box.dispatchEvent(new Event('input', {bubbles:true}));})()");
        await until("!!document.querySelector('.mobile-chat button[type=submit]:enabled')");
        await click(".mobile-chat button[type=submit]");
      };
      await ask("one");
      await until("document.querySelector('.chat-answer')?.textContent === 'Answer one'");
      await ask("two");
      await until("document.querySelectorAll('.chat-answer')[1]?.textContent === 'Answer one / two'");
      await read("fixture.edgeBack();void 0");
      await until("!document.querySelector('.mobile-chat')");
      await read("fixture.navigate('sent');void 0");
      await read("fixture.navigate('archive');void 0");
      await read("fixture.edgeBack();void 0");
      await until("fixture.folder() === 'sent'");
      await read("fixture.edgeBack();void 0");
      await until("fixture.folder() === 'inbox'");
      await read("fixture.delivery();void 0");
      await until("!!document.querySelector('[data-y-position=top][data-x-position=center] .delivery-pill')");
      await until("(() => { const box = document.querySelector('.delivery-pill').getBoundingClientRect();" +
        "return box.top >= 0 && box.top < 60 && Math.abs(box.x + box.width / 2 - innerWidth / 2) < 2; })()");
      await read("fixture.dismissDelivery();void 0");
      await read("fixture.replayTour();void 0");
      await until("!!document.querySelector('[data-tour-card] [role=status]')");
      await until("document.querySelector('[data-tour-card]').getBoundingClientRect().bottom < document.querySelector('.mobile-bar').getBoundingClientRect().top");
      await read("fixture.finishTour();void 0");
      await until("!document.querySelector('[data-tour-card]')");
      await click(".mobile-bar > button:first-child");
      await until("!!document.querySelector('.mobile-links')");
      await click(".mobile-scrim");
      await click(".mobile-bar > button:last-child");
      await click(".mobile-picker > .mobile-accent");
      // One continuous gesture across several rows, not one press on each arrow.
      await until("document.querySelectorAll('.mobile-row').length === 5");
      await delay(300);
      const names = "Array.from(document.querySelectorAll('.mobile-name span'), s => s.textContent)";
      const initial = await read(names);
      const handles = await page.evaluate(`(() => {
        const box = frame.getBoundingClientRect();
        return Array.from(frame.contentDocument.querySelectorAll('.mobile-row button:first-child'), b => {
          const r = b.getBoundingClientRect();
          return [box.x + frame.clientLeft + r.x + r.width / 2, box.y + frame.clientTop + r.y + r.height / 2];
        });
      })()`);
      const drag = async indices => {
        await page.pointer("move", ...handles[indices[0]], "none", 0);
        await page.pointer("down", ...handles[indices[0]], "left", 1);
        for (const i of indices.slice(1)) {
          await page.pointer("move", ...handles[i], "left", 1);
          await delay(80);
        }
        await page.pointer("up", ...handles[indices.at(-1)], "left", 0);
        await delay(100);
      };
      await drag([0, 1, 2, 3]);
      assert.deepEqual(await read(names), [initial[1], initial[2], initial[3], initial[0], initial[4]]);
      await drag([3, 2, 1, 0]);
      assert.deepEqual(await read(names), initial);
      await click('[data-tab-index="0"] .mobile-row button:nth-child(4)');
      await click('[data-tab-index="0"] .mobile-row button:nth-child(5)');
      await click(".mobile-picker > .mobile-section-title button:last-child");
      await until("fixture.navigation().bottom[0].hidden");
      assert.equal(await read("fixture.navigation().bottom[0].target"), "todos");
      assert.equal(await read("fixture.navigation().sidebar[0].target"), "inbox");
      await until("document.querySelectorAll('.mobile-tabs button').length === 4");
      await read("fixture.clickLetter(1);void 0");
      await until("fixture.state().rendered.includes('Unread sample Bravo')");
      assert.equal(await read("!!document.querySelector('[data-tour=list]')"), false);
      for (const width of [320, 390]) {
        await page.evaluate("frame.width=" + width + ";void 0");
        await until("innerWidth === " + width + " && !!document.querySelector('[data-reader-toolbar]')");
        await delay(240);
        const controls = await read(`Array.from(document.querySelectorAll('[data-reader-toolbar] button'), b => {
          const {left, right, bottom, top} = b.getBoundingClientRect();
          return {label: b.getAttribute("aria-label"), left, right, bottom, top};
        })`);
        assert.ok(controls.length >= 10);
        const sender = await read(`(() => {
          const row = document.querySelector('[data-message-heading="open"]');
          const label = row.querySelector('span');
          const address = row.querySelector('[data-sender-address]');
          return [label.clientWidth >= label.scrollWidth, !!address?.offsetWidth,
            row.clientWidth >= row.scrollWidth];
        })()`);
        assert.deepEqual(sender, [true, true, true]);
        for (const [i, a] of controls.entries()) {
          assert.ok(a.left >= 0 && a.right <= width && a.bottom > a.top, JSON.stringify(a));
          for (const b of controls.slice(i + 1)) {
            assert.ok(a.bottom <= b.top || a.top >= b.bottom || a.left >= b.right || a.right <= b.left,
              "overlap " + JSON.stringify([a, b]));
          }
        }
      }
      await read(`document.querySelector("[data-reader-more]").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));void 0`);
      await until("!!document.querySelector('[role=menuitem]')");
      await read(`[...document.querySelectorAll("[role=menuitem]")]
        .find(b => b.textContent.includes("Export PDF / print")).click();void 0`);
      await until("!!fixture.printPreview()");
      const print = await read("fixture.printPreview()");
      assert.match(print, /Unread sample Bravo/);
      assert.match(print, /sender@example\.test/);
      assert.match(print, /default-src 'none'/);
      assert.doesNotMatch(print, /<script\b|<iframe\b/i);
      await until("!document.querySelector('[role=menu]')");
      await click(".mobile-tabs button:nth-child(3)");
      await until("!!document.querySelector('.mobile-chat .chat-intro button')");
      assert.equal(await read("document.querySelectorAll('.chat-turn').length"), 0);
      await click(".mobile-chat .chat-intro button");
      await until("!!document.querySelector('[data-radix-popper-content-wrapper] [role=dialog]')");
      await read("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));void 0");
      await until("!document.querySelector('[data-radix-popper-content-wrapper] [role=dialog]')");
      await click("[data-reader-replies] button:first-child");
      await until("!!document.querySelector('[data-mobile-compose] .ProseMirror')");
      assert.equal(await read("fixture.draft().to[0]"), "sender@example.test");
      assert.equal(await read("fixture.latestDraft() === undefined"), true);
      // In landscape with Gboard open the API 35 emulator leaves only 112 CSS pixels.
      await page.evaluate("frame.width=832;frame.height=112;void 0");
      await until("innerHeight === 112 && innerWidth === 832");
      await read("document.querySelector('[data-mobile-compose] .ProseMirror').focus();void 0");
      await until("document.activeElement.classList.contains('ProseMirror')");
      const compact = await read(`(() => {
        const editor = document.activeElement.closest('.waftmail-scroll').getBoundingClientRect();
        const toolbar = document.querySelector('[data-compose-toolbar]').getBoundingClientRect();
        const send = document.querySelector('[data-compose-toolbar] > div:last-child button:last-child').getBoundingClientRect();
        return [editor.height >= 48, editor.bottom <= toolbar.top + 1, send.top >= toolbar.top,
          send.left >= 0 && send.right <= innerWidth && send.bottom <= innerHeight + 1];
      })()`);
      assert.deepEqual(compact, [true, true, true, true]);
      await page.evaluate("frame.width=390;frame.height=820;void 0");
      await until("innerHeight === 820 && !!document.querySelector('[data-compose-addresses]').offsetHeight");
      await read("window.dispatchEvent(new Event('waftmail:compose-back'));void 0");
      await until("!fixture.draft()");
      await page.evaluate("document.querySelector('iframe').width=1200;void 0");
      await until("!!document.querySelector('[data-mobile-shell=wide] [data-tour=sidebar]')");
      await until("!!document.querySelector('[data-tour=list]') && !!document.querySelector('[data-tour=reader]')");
      assert.equal(await read("fixture.state().selected"), "1");
      assert.deepEqual(await read("window.fixtureErrors"), []);
    } finally {
      await browser.close();
    }
  });
}
