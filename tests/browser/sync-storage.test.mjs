import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": sync queue progress and account storage in a narrow window", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      await page.evaluate("const f = document.createElement('iframe'); f.id='qa-viewport'; f.width='740'; f.height='560'; document.body.append(f); void 0");
      const read = (expression) => page.evaluate("document.querySelector('#qa-viewport').contentWindow.eval("
        + JSON.stringify(expression) + ")");
      assert.equal(await read("innerWidth"), 740);
      const until = async (expression) => {
        for (let i = 0; i < 100; i++) {
          if (await read(expression)) return;
          await delay(35);
        }
        assert.fail("Expected " + expression);
      };
      await read((await (bundle ??= buildTestBundle("sync-storage.tsx", "fixture"))) + "\n;void 0");
      await read("fixture.mount(); fixture.setStatus('writing', 99); void 0");
      await until("document.body.textContent.includes('剩余 99 项')");
      await read("fixture.setStatus('writing', 5); void 0");
      await until("document.body.textContent.includes('剩余 5 项')");
      await read("fixture.setStatus('retrying', 5); void 0");
      await until("document.body.textContent.includes('有 5 项邮件操作等待提交')");
      await read("fixture.selectOther(); void 0");
      await until("!document.body.textContent.includes('有 5 项邮件操作等待提交')");
      await read("fixture.openSettings(); void 0");
      await until("document.body.textContent.includes('本地存储')");
      await read("fixture.click('管理'); void 0");
      await until("document.body.textContent.includes('448.0 KB')");
      await read("fixture.click('清理附件缓存'); void 0");
      await until("document.body.textContent.includes('再次打开时需联网')");
      assert.deepEqual(await read("fixture.cleanupCalls()"), []);
      assert.ok(await read("(() => { const button = [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='确认清理'); const r=button.getBoundingClientRect(); return r.width>0&&r.left>=0&&r.right<=innerWidth&&button.scrollWidth<=button.clientWidth+1; })()"));
      await read("fixture.click('确认清理'); void 0");
      await until("fixture.cleanupCalls().length===1");
      assert.deepEqual(await read("fixture.cleanupCalls()"), [{ accountId: "gmail-test", olderBodies: false }]);
      // The mock records the call before Settings refreshes the counts and re-enables cleanup.
      await until("!document.body.textContent.includes('448.0 KB') && " +
        "[...document.querySelectorAll('button:enabled')].some(b => b.textContent.trim()==='清理旧邮件正文')");
      await read("fixture.click('清理旧邮件正文'); void 0");
      await until("document.body.textContent.includes('保留邮件列表和主题搜索')");
      await read("fixture.click('取消'); void 0");
      assert.equal(await read("fixture.cleanupCalls().length"), 1);
      await read("fixture.click('联系人'); void 0");
      await until("document.body.textContent.includes('导入联系人')");
      await read("fixture.chooseContactFile(); void 0");
      await until("document.body.textContent.includes('将导入 1 位，重复 1 位，无效 0 项')");
      assert.deepEqual(await read("fixture.contactActions()"), ["preview_contact_import"]);
      await read("fixture.click('取消'); void 0");
      await until("!document.body.textContent.includes('确认导入')");
      await read("fixture.chooseContactFile(); void 0");
      await until("document.body.textContent.includes('确认导入')");
      await read("fixture.click('确认导入'); void 0");
      await until("fixture.contactActions().includes('import_contacts_csv')");
      await until("!document.body.textContent.includes('确认导入')");
      await read("fixture.click('导出联系人'); void 0");
      await until("fixture.contactActions().includes('export_contacts_csv')");
    } finally {
      await browser.close();
    }
  });
}
