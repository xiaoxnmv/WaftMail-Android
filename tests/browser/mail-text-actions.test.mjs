import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": selected mail text actions require a context click", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      await page.setViewport?.(1280, 820);
      await page.startErrorCapture?.();
      const read = (expression) => page.evaluate(expression);
      const until = async (expression) => {
        for (let attempt = 0; attempt < 120; attempt++) {
          if (await read(expression)) return;
          await delay(30);
        }
        assert.fail("Missing rendered state: " + expression);
      };
      const run = (fn, ...args) => read("qa." + fn + "(" + args.map((arg) => JSON.stringify(arg)).join(",") + "); void 0");
      const click = (selector, text) => read(
        "[...document.querySelectorAll(" + JSON.stringify(selector) + ")].find(b => b.textContent.trim() === " +
        JSON.stringify(text) + ").click(); void 0"
      );
      const clickAt = async (expression) => {
        const [x, y] = await read("(() => {const r=(" + expression + ").getBoundingClientRect();" +
          "return [(r.left+r.right)/2,(r.top+r.bottom)/2];})()");
        await page.pointer("move", x, y, "none", 0);
        await page.pointer("down", x, y, "left", 1);
        await page.pointer("up", x, y, "left", 0);
      };
      const screenshot = async (name) => {
        const directory = process.env.WAFT_QA_SCREENSHOT_DIR;
        if (engine.name !== "Chromium" || !directory) return;
        mkdirSync(directory, { recursive: true });
        await delay(160);
        writeFileSync(path.join(directory, name + ".png"), await page.screenshot());
      };
      const cssDir = new URL("../../dist/assets/", import.meta.url);
      const css = readdirSync(cssDir).filter((file) => file.endsWith(".css"))
        .map((file) => readFileSync(new URL(file, cssDir), "utf8")).join("\n");
      assert.ok(css.length > 10_000);
      await read("document.head.appendChild(document.createElement('style')).textContent = " + JSON.stringify(css) + "; void 0");
      await read((await (bundle ??= buildTestBundle("mail-text-actions.tsx", "qa"))) + "\n;void 0");
      await run("mount");
      await until("document.body.innerText.includes('交付时间确认')");
      assert.equal(await read("document.title"), "WaftMail");
      await run("readThread", 0);

      const frame = "document.querySelector('iframe[data-mail-selection-source]')";
      const frameDoc = frame + "?.contentDocument";
      const overlay = "[data-mail-text-actions]";
      const part = (kind) => "[data-mail-text-actions=" + kind + "]";
      const visible = (kind) => "!!document.querySelector('" + part(kind) + "')";
      const close = () => read("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); void 0");
      const select = (whole = false) => read("(() => {" +
        "const frame=" + frame + ",doc=frame.contentDocument,range=doc.createRange();" +
        "frame.focus(); range.selectNodeContents(" + (whole ? "doc.body" : "doc.getElementById('passage')") + ");" +
        "const selected=doc.getSelection(); selected.removeAllRanges(); selected.addRange(range);return selected.toString().trim();})()");
      const clear = () => read(frameDoc + ".getSelection().removeAllRanges(); void 0");
      const keyboard = (key, target = "document.activeElement") =>
        read(target + ".dispatchEvent(new KeyboardEvent('keydown',{key:" + JSON.stringify(key) + ",bubbles:true,cancelable:true})); void 0");
      const passagePoints = () => read("(() => {" +
        "const frame=" + frame + ",element=frame.contentDocument.getElementById('passage');" +
        "const bounds=frame.getBoundingClientRect(),range=element.ownerDocument.createRange();" +
        "range.selectNodeContents(element); const rects=[...range.getClientRects()];" +
        "const point=(rect,x)=>[bounds.left+x,bounds.top+(rect.top+rect.bottom)/2];" +
        "return [point(rects[0],rects[0].left+0.5),point(rects.at(-1),rects.at(-1).right+0.5)];})()");
      const dragPassage = async () => {
        // Windows WebKit can reflow the reader after the first pointer enters the iframe.
        // Hit the passage again at its rendered position before starting the drag.
        const [[x, y]] = await passagePoints();
        await page.pointer("move", x, y, "none", 0);
        await delay(180);
        const [[startX, startY], [endX, endY]] = await passagePoints();
        await page.pointer("move", startX, startY, "none", 0);
        await page.pointer("down", startX, startY, "left", 1);
        for (const part of [0.25, 0.5, 0.75, 1]) {
          await page.pointer("move", startX + (endX - startX) * part, startY + (endY - startY) * part, "left", 1);
        }
        await page.pointer("up", endX, endY, "left", 0);
        return read(frameDoc + ".getSelection().toString().trim()");
      };
      const rightClickAt = async (x, y) => {
        if (engine.name !== "Chromium") {
          // The installed WebKit applications exercise the native entry point.
          assert.equal(await read("window.__waftContextMenu(" + x + " / innerWidth, " + y + " / innerHeight)"), true);
          return;
        }
        await page.pointer("move", x, y, "none", 0);
        await page.pointer("down", x, y, "right", 2);
        await page.pointer("up", x, y, "right", 0);
      };
      const openMenu = async () => {
        const [[x, y]] = await passagePoints();
        await rightClickAt(x + 5, y);
        await until(visible("menu"));
        assert.equal(await read("document.querySelectorAll('" + overlay + "').length"), 1);
      };
      const placement = "(() => { const reader=document.querySelector('[data-tour=reader]').getBoundingClientRect()," +
        "card=document.querySelector('" + overlay + "')?.getBoundingClientRect();" +
        "return {reader:reader.toJSON(),card:card?.toJSON(),fits:!!card && card.width>0 && card.height>0" +
        " && card.left>=reader.left-1 && card.right<=reader.right+1 && card.top>=reader.top-1 && card.bottom<=reader.bottom+1}; })()";
      const checkPlacement = async (stage) => {
        // Reading the result can beat the popover's next positioning frame on CI.
        try {
          await until(placement + ".fits");
        } catch {
          await screenshot("failure-" + stage);
          assert.fail(stage + " outside the reader: " + JSON.stringify(await read(placement)));
        }
      };
      const result = (text) => "document.querySelector('[data-mail-text-result]')?.textContent === " + JSON.stringify(text);

      await until("!!" + frameDoc + "?.getElementById('passage')");
      await delay(360);
      assert.equal(await read(frame + ".getAttribute('sandbox')"), "allow-same-origin");
      const original = await read(frameDoc + ".body.innerText");
      const passage = await read("qa.passage");
      const dragged = await dragPassage();
      assert.equal(dragged, passage, JSON.stringify(await read("({active:document.activeElement?.tagName, width:innerWidth, height:innerHeight})")));
      await delay(320);
      assert.ok(!await read("document.querySelector('" + overlay + "')"));
      assert.deepEqual(await read("qa.requests()"), { translationRequests: [], aiRequests: [], aiCancels: [], aiSetups: [], clipboard: [] });
      await screenshot("00-drag-selection");

      const [[x, y]] = await passagePoints();
      await rightClickAt(x + 5, y - 24);
      assert.ok(!await read("document.querySelector('" + overlay + "')"));
      await select();
      await openMenu();
      await checkPlacement("selection-menu");
      await screenshot("01-selection-menu");
      await page.pointer("down", x + 5, y - 24, "left", 1);
      await page.pointer("up", x + 5, y - 24, "left", 0);
      await until("!(" + visible("menu") + ")");
      await select();
      await openMenu();
      await keyboard("End");
      assert.equal(await read("document.activeElement.innerText"), "问 AI");
      await click(part("menu") + " button", "复制");
      await until("qa.requests().clipboard.length === 1");
      assert.deepEqual(await read("qa.requests().clipboard"), [passage]);
      await until("document.body.innerText.includes('已复制')");
      await run("clearToasts");
      await clear();

      assert.deepEqual(await read(`(() => {
        const sidebar = document.querySelector('[data-tour=sidebar]');
        const editable = document.body.appendChild(document.createElement('textarea'));
        const allowed = [sidebar, editable].map(target => target.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
        ));
        editable.remove();
        return allowed;
      })()`), [false, true]);

      await select();
      if (engine.name === "Chromium") {
        await keyboard("ContextMenu", frameDoc + ".body");
        await until(visible("menu"));
      } else await openMenu();
      await click(part("menu") + " button", "翻译");
      await until(result("请在周五前确认交付日期。"));
      assert.deepEqual(await read("qa.requests().translationRequests"), [
        { messageId: "message-0", segments: [passage], targetLang: "zh-CN" },
      ]);
      assert.equal(await read(frameDoc + ".body.innerText"), original);
      await checkPlacement("selection-translation");
      await screenshot("02-selection-translation");
      await read("document.querySelector('" + part("translate") + " button[aria-label=复制结果]').click(); void 0");
      await until("qa.requests().clipboard[1] === '请在周五前确认交付日期。'");
      await until("!!document.querySelector('" + part("translate") + " button[aria-label=已复制]')");

      await run("fail");
      await read("(() => {const languages=document.querySelector('" + part("translate") + " select');" +
        "languages.value='fr'; languages.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await until("document.querySelector('" + part("translate") + " [role=alert]')?.innerText.includes('Temporary translation failure')");
      await click(part("translate") + " button", "重试");
      await until(result("Veuillez confirmer la date de livraison d’ici vendredi."));
      await close();
      await until("!document.querySelector('" + overlay + "')");
      assert.equal(await read("document.activeElement === document.querySelector('[data-tour=reader]')"), true);
      await read("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true})); void 0");
      await until("!!document.querySelector('[cmdk-input]')");
      await close();
      await until("!document.querySelector('[cmdk-input]')");
      await clear();
      await delay(180);

      await select();
      await openMenu();
      await click(part("menu") + " button", "问 AI");
      await until(visible("ai"));
      assert.deepEqual(await read("qa.requests().aiRequests"), []);
      await click(part("ai") + " button", "解释这段");
      await until(result("对方希望你在周五前确认交付日期。你需要回复具体的交付日期。"));
      assert.deepEqual(await read("qa.requests().aiRequests"), [{ text: passage, question: "解释这段" }]);
      await screenshot("03-selection-ai");

      await read("document.querySelector('" + part("ai") + " input[type=checkbox]').click(); void 0");
      await read("(() => {const input=document.querySelector('" + part("ai") + " input[maxlength]');" +
        "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'什么时候要确认？');" +
        "input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await until("!document.querySelector('" + part("ai") + " button[type=submit]').disabled");
      await run("failAi");
      await read("document.querySelector('" + part("ai") + " button[type=submit]').click(); void 0");
      await until("qa.requests().aiRequests.length===2");
      assert.deepEqual(await read("qa.requests().aiRequests[1]"), {
        text: passage, question: "什么时候要确认？", contextMessageId: "message-0",
      });

      await until("document.querySelector('" + part("ai") + " [role=alert]')?.innerText.includes('Temporary AI failure')");
      await click(part("ai") + " button", "重试");
      await until(result("对方希望你在周五前确认交付日期。你需要回复具体的交付日期。"));
      assert.deepEqual(await read("qa.requests().aiRequests[2]"), await read("qa.requests().aiRequests[1]"));

      // A refused key is fixed in the card, and the same question is asked again by itself.
      await run("failAi", "key");
      await click(part("ai") + " button", "解释这段");
      await until("document.querySelector('" + part("ai") + " [data-ai-failure=key]')?.innerText.includes('AI 服务不认这个密钥')");
      await click(part("ai") + " button", "更新密钥");
      await until("!!document.querySelector('" + part("ai") + " [data-ai-quick-setup]')");
      await read("(() => {const input=document.querySelector('" + part("ai") + " [data-ai-quick-setup] input[type=password]');" +
        "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'sk-new-key');" +
        "input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await click(part("ai") + " [data-ai-quick-setup] button", "连接");
      await until("qa.requests().aiRequests.length === 5");
      await until(result("对方希望你在周五前确认交付日期。你需要回复具体的交付日期。"));
      assert.deepEqual(await read("qa.requests().aiRequests[4]"), await read("qa.requests().aiRequests[3]"));
      assert.deepEqual(await read("qa.requests().aiSetups.map(({ enabled, apiKey }) => ({ enabled, apiKey }))"), [
        { enabled: true, apiKey: "sk-new-key" },
      ]);

      // The answer shows as it is written, and Stop keeps what was written so far.
      await run("defer");
      await click(part("ai") + " button", "解释这段");
      await until("document.querySelector('[data-mail-text-result]')?.textContent === 'Unrelated early words'");
      await click(part("ai") + " [role=status] button", "停止");
      await until("qa.requests().aiCancels.length === 1");
      await until("![...document.querySelectorAll('" + part("ai") + " [role=status]')].some(e => e.innerText.includes('生成中'))");
      assert.equal(await read("document.querySelector('[data-mail-text-result]')?.textContent"), "Unrelated early words");
      assert.ok(!await read("!!document.querySelector('" + part("ai") + " [role=alert]')"));

      await run("defer");
      await click(part("ai") + " button", "提炼要点");
      await until("qa.requests().aiRequests.length === 7");
      await until("document.querySelector('" + part("ai") + " [role=status]')?.innerText.includes('生成中')");
      await run("readThread", 1);
      await until(frame + "?.dataset.mailSelectionSource === 'message-1'");
      assert.ok(!await read(visible("ai")));
      // Closing the card stops the answer it was waiting for.
      await until("qa.requests().aiCancels.length === 2");
      await run("resolve");
      await delay(150);
      assert.ok(!await read("document.body.innerText.includes('Unrelated late response')"));

      await until("!!" + frameDoc + "?.body?.textContent.trim()");
      assert.equal(await select(true), "请查看下周的项目安排。");
      await clickAt("document.querySelector('[data-reader-translate]')");
      await until(visible("translate"));
      assert.deepEqual(await read("qa.requests().translationRequests.at(-1).segments"), ["请查看下周的项目安排。"]);
      await checkPlacement("plain-text-translation");
      await close();
      await clear();
      await delay(180);

      await page.setViewport?.(740, 560);
      await run("dark");
      await run("readThread", 0);
      await until("document.documentElement.classList.contains('dark') && !!" + frameDoc + "?.getElementById('passage')");
      await select();
      await openMenu();
      await click(part("menu") + " button", "翻译");
      await until(result("请在周五前确认交付日期。"));
      await checkPlacement("compact-dark-translation");
      await screenshot("04-selection-compact-dark");
      await close();
      await clear();
      await delay(180);

      await run("disableAi");
      await select();
      await openMenu();
      await click(part("menu") + " button", "问 AI");
      // AI is set up where it was asked for.
      await until("!!document.querySelector('" + part("ai") + " [data-ai-quick-setup]')");
      assert.equal(await read("qa.requests().aiRequests.length"), 7);
      await click(part("ai") + " [data-ai-quick-setup] button", "连接");
      await until("[...document.querySelectorAll('" + part("ai") + " button')].some(b => b.textContent.trim() === '解释这段')");
      assert.equal(await read("qa.requests().aiSetups.at(-1).enabled"), true);
      assert.equal(await read("qa.requests().aiSetups.at(-1).apiKey"), null);
      await close();
      await clear();
      await until("!document.querySelector('" + overlay + "')");
      await read("document.querySelector('[data-reader-translate]').focus(); void 0");
      await keyboard("t");
      await until("qa.requests().translationRequests.some(req => req.messageId === 'message-0' && req.segments.some(segment => segment.includes('Our warehouse team')))");

      await t.test("send undo follows the saved deadline and reopens the exact draft", async () => {
        const notice = "[data-sonner-toast]";
        const canUndo = "!![...document.querySelectorAll('" + notice + " button')].find(button => button.textContent === '撤销发送')";
        await run("queued", "draft:instant", 0);
        assert.equal(await read(canUndo), false);
        await run("queued", "draft:expired", 1400);
        await until("document.body.innerText.includes('邮件将在 2 秒后发出')");
        await until("document.body.innerText.includes('邮件将在 1 秒后发出')");
        await until("!(" + canUndo + ")");
        await run("queued", "draft:undo", 3000);
        await until(canUndo);
        await click(notice + " button", "撤销发送");
        await until("qa.undoResults().reopenedDrafts.length === 1");
        const { cancellations, reopenedDrafts } = await read("qa.undoResults()");
        assert.deepEqual(cancellations, ["draft:undo"]);
        assert.equal(reopenedDrafts[0].draftId, "draft:undo");
        assert.deepEqual(reopenedDrafts[0].to, ["maya@example.test"]);
        await until("document.body.innerText.includes('已撤销发送，返回草稿编辑')");
        await run("clearToasts");
        // Sonner keeps the exiting toast in the DOM during its dismissal animation.
        await until("!document.querySelector('[data-sonner-toast]')");
        await run("queued", "draft:claimed", 3000);
        await until(canUndo);
        await click(notice + " button", "撤销发送");
        await until("document.body.innerText.includes('邮件已进入投递流程')");
        assert.equal(await read("qa.undoResults().reopenedDrafts.length"), 1);
      });

      await t.test("an AI reply shows as it is written, can be stopped, and opens whole", async () => {
        const cancelsBefore = (await read("qa.replies().aiCancels")).length;
        await run("readThread", 0);
        await until("!!document.querySelector('button[aria-label=\"AI 智能回复\"]')");
        await read("document.querySelector('button[aria-label=\"AI 智能回复\"]').click(); void 0");
        const prompt = "input[placeholder=\"输入你的回复要点…\"]";
        await until("!!document.querySelector('" + prompt + "')");
        const ask = (words) => read("(() => {const input=document.querySelector('" + prompt + "');" +
          "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input," + JSON.stringify(words) + ");" +
          "input.dispatchEvent(new Event('input',{bubbles:true}));" +
          "setTimeout(() => input.form.requestSubmit(), 0);})()");
        await run("holdNextReply");
        await ask("告诉她周四交付");
        await until("document.querySelector('[data-ai-writing]')?.innerText.includes('交付日期')");
        await click("button", "停止");
        await until("qa.replies().aiCancels.length === " + (cancelsBefore + 1));
        await until("!document.querySelector('[data-ai-writing]')");
        assert.equal(await read("qa.replies().reopenedDrafts.length"), 1);

        await ask("告诉她周四交付");
        await until("qa.replies().reopenedDrafts.length === 2");
        const opened = (await read("qa.replies().reopenedDrafts"))[1];
        assert.equal(opened.subject, "Re: 交付时间确认");
        assert.ok(opened.htmlBody.includes("交付日期定在周四。"), opened.htmlBody);
        assert.equal((await read("qa.replies().replyRequests")).length, 2);
      });
      assert.deepEqual(page.getApplicationErrors?.() ?? [], []);
    } finally {
      await browser.close();
    }
  });
}
