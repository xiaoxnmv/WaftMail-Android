/** Debug APK only. Do not point this at an emulator with personal data. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const serial = process.env.WAFT_TEST_SERIAL || "emulator-5574";
export const app = "app.waftmail.android";
assert.match(serial, /^emulator-\d+$/);
export const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], {
  encoding: "utf8", timeout: 30000, windowsHide: true,
}).trim();
assert.equal(adb("shell", "getprop", "ro.kernel.qemu"), "1");
assert.match(adb("emu", "avd", "name").split(/\r?\n/)[0].trim(), /^WaftMail_Test_[\w-]+$/);
assert.match(adb("shell", "dumpsys", "package", app), /\bDEBUGGABLE\b/);

export function launch() {
  adb("shell", "am", "start", "-W", "-n", app + "/.MainActivity");
}

export const back = () => adb("shell", "input", "keyevent", "KEYCODE_BACK");
export async function find(evaluate, selector, text) {
  const found = await evaluate(async function waitFor({ selector, text }) {
    for (let i = 0; i < 120; i++) {
      const el = document.querySelector(selector);
      if (el && (!text || el.innerText.includes(text))) return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  }, { selector, text });
  assert.ok(found, "Missing " + selector);
}
export async function click(evaluate, selector) {
  await find(evaluate, selector);
  await evaluate(css => document.querySelector(css).click(), selector);
  await delay(250);
}

export async function withWebView(run) {
  const pid = adb("shell", "pidof", app);
  assert.match(pid, /^\d+$/);
  const port = adb("forward", "tcp:0", "localabstract:webview_devtools_remote_" + pid);
  let socket;
  try {
    let tab;
    for (let attempt = 0; attempt < 60 && !tab; attempt++) {
      const list = await fetch("http://127.0.0.1:" + port + "/json/list", {
        signal: AbortSignal.timeout(2000), redirect: "error",
      }).then(response => response.json()).catch(() => []);
      tab = list.find(t => t.type === "page" && t.url === "http://tauri.localhost/");
      if (!tab) await delay(250);
    }
    assert.ok(tab, "The local Waft debug WebView is unavailable");
    const endpoint = new URL(tab.webSocketDebuggerUrl);
    assert.equal(endpoint.origin, "ws://127.0.0.1:" + port);
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("Could not connect to the app"));
    });
    let id = 0;
    // All calls are serialized. No shell commands or test hooks are added to the app.
    async function evaluate(fn, arg) {
      const expression = "(" + fn.toString() + ")(" + JSON.stringify(arg) + ")";
      const reply = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("WebView timed out")), 45000);
        socket.onmessage = ({ data }) => {
          const result = JSON.parse(data);
          if (result.id !== id) return;
          clearTimeout(timeout);
          resolve(result);
        };
        socket.send(JSON.stringify({ id: ++id, method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true, userGesture: true } }));
      });
      if (reply.error || reply.result.exceptionDetails) {
        throw new Error("WebView check failed in " + (fn.name || "anonymous check") + ": " +
          (reply.result?.exceptionDetails?.exception?.description?.split("\n")[0] || "IPC error"));
      }
      return reply.result.result.value;
    }
    // The initial page URL is published before Tauri injects its IPC bridge on a cold launch.
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      ready = await evaluate(() => location.origin === "http://tauri.localhost" &&
        document.readyState === "complete" && typeof window.__TAURI_INTERNALS__?.invoke === "function");
      if (!ready) await delay(250);
    }
    assert.ok(ready, "The app did not finish loading its local IPC bridge");
    const demoOnly = await evaluate(async function guard() {
      const accounts = await window.__TAURI_INTERNALS__.invoke("list_accounts");
      return accounts.length === 1 && accounts[0].provider === "demo" &&
        accounts[0].id === "demo-waftmail" && accounts[0].email === "alex@waft.example";
    });
    assert.equal(demoOnly, true, "Only the original synthetic mailbox is permitted");
    return await run(evaluate);
  } finally {
    socket?.close();
    adb("forward", "--remove", "tcp:" + port);
  }
}
