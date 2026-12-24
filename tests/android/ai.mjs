import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { adb, launch, withWebView } from "./emulator.mjs";

// Only the provider is simulated. Rust builds the prompts, parses the streams and writes the tasks.
const calls = [];
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, "/v1/chat/completions");
    assert.equal(request.method, "POST");
    if (request.headers.authorization !== "Bearer synthetic-emulator-only") throw Error("Test key missing");
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.model, "waft-test-model");
    const input = JSON.parse(body.messages.find(m => m.role === "user").content);
    let result;
    if (Array.isArray(input.sources) && input.sources.length === 1) {
      calls.push("todos");
      result = { sources: [{ index: 0, items: [{ title: "Review the Waft fixture", dueOn: null }] }] };
    } else if (input.question === "Follow up" && Array.isArray(input.history)) {
      assert.deepEqual(input, { question: "Follow up", history: [["First", "Hello"]] });
      calls.push("chat");
      result = "Second answer";
    } else if (input.draftText) {
      calls.push("polish");
      result = { revisedSubject: null, revisedHtml: "<p>Shorter draft.</p>", changeSummary: "Shortened" };
    } else if (input.myIdentity && input.replyToRecipient && input.conversationHistory) {
      calls.push("reply");
      result = { subject: "Re: Review", textBody: "I will review the fixture." };
    } else {
      throw Error("Unexpected model request");
    }
    const content = typeof result === 'string' ? result : JSON.stringify(result);
    if (body.stream) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const part of content.match(/.{1,9}/g)) {
        response.write("data: " + JSON.stringify({ choices: [{ delta: { content: part } }] }) + "\n\n");
      }
      response.end("data: [DONE]\n\n");
    } else {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
  } catch {
    response.writeHead(400).end();
  }
});

async function exerciseModel(baseUrl) {
  const bridge = window.__TAURI_INTERNALS__;
  const invoke = bridge.invoke;
  const cfg = await invoke("get_ai_config");
  const settings = await invoke("get_settings");
  if (cfg.enabled || cfg.hasApiKey || settings.autoExtractTodos) throw Error("Use a clean test profile");
  const synthetic = {
    enabled: true, baseUrl, providerPreset: "custom", autoAnalyzePhishing: false,
    model: "waft-test-model", apiKey: "synthetic-emulator-only",
  };
  const source = { accountId: "demo-waftmail", messageId: "demo-msg-roadmap-3" };
  const before = (await invoke("list_mail_todos", source)).map(task => task.id);
  const stream = async (name, req) => {
    const parts = [];
    const callback = bridge.transformCallback(({ index, message }) => {
      if (message) parts[index] = message.delta;
    });
    try {
      const result = await invoke(name, { ...(name === "ai_chat" ? req : { req }), requestId: crypto.randomUUID(), onEvent: "__CHANNEL__:" + callback });
      await new Promise(resolve => setTimeout(resolve, 150));
      return [result, parts.join("")];
    } catch (error) {
      throw Error(name + " " + (error.kind ?? "failed"));
    } finally {
      bridge.unregisterCallback(callback);
    }
  };
  let manual;
  try {
    const configured = await invoke("save_ai_config", { req: synthetic });
    if (!configured.hasApiKey) throw Error("Could not retrieve test credential");
    const [answer, chatStream] = await stream("ai_chat", { question: "Follow up", history: [["First", "Hello"]] });
    if (answer !== "Second answer" || answer !== chatStream) throw Error("Inconsistent chat stream");
    const [reply, replyStream] = await stream("ai_generate_reply", {
      threadId: "demo-waftmail:th:th-roadmap", intent: "confirm", tone: "formal", customInstruction: "",
    });
    const [polish, polishStream] = await stream("ai_polish_draft", {
      subject: "Review", draftHtml: "<p>Draft</p>", draftText: "Draft",
      action: "shorter", tone: "formal", customInstruction: "",
    });
    const summary = await invoke("extract_mail_todos", source);
    const tasks = await invoke("list_mail_todos", source);
    const task = tasks.find(t => !before.includes(t.id) && t.title === "Review the Waft fixture");
    if (!task) throw Error("Missing extracted task");
    await invoke("update_mail_todo", { id: task.id, completed: true });
    manual = await invoke("add_mail_todo", { accountId: source.accountId, dueOn: null, title: "Fixture" });
    await invoke("rename_mail_todo", { id: manual, title: "Renamed test task" });
    const all = await invoke("list_mail_todos", { accountId: source.accountId, messageId: null });
    return {
      reply: reply.textBody === "I will review the fixture." && replyStream === reply.textBody,
      polish: polish.revisedHtml === "<p>Shorter draft.</p>" && polishStream === polish.revisedHtml,
      extracted: summary.scanned === 1 && summary.added === 1 && all.some(t => t.id === task.id && t.completed),
      manual: all.some(t => t.id === manual && t.title === "Renamed test task"),
    };
  } finally {
    try {
      await invoke("save_ai_config", { req: { ...synthetic, enabled: false, apiKey: "" } });
    } finally {
      await invoke("save_ai_config", { req: { ...cfg, apiKey: null } });
    }
    if (manual) await invoke("update_mail_todo", { id: manual, completed: null });
    for (const task of await invoke("list_mail_todos", source)) {
      if (!before.includes(task.id) && task.title === "Review the Waft fixture") {
        await invoke("update_mail_todo", { id: task.id, completed: null });
      }
    }
  }
}

launch();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = "tcp:" + server.address().port;
try {
  adb("reverse", "--no-rebind", port, port);
  try {
    await withWebView(async evaluate => {
      const outcome = await evaluate(exerciseModel, "http://127.0.0.1:" + server.address().port + "/v1");
      assert.deepEqual(outcome, { reply: true, polish: true, extracted: true, manual: true });
      assert.deepEqual(calls, ["chat", "reply", "polish", "todos"]);
      console.log("PASS Android AI reply, polish, extracted and manual tasks (loopback model)");
    });
  } finally {
    adb("reverse", "--remove", port);
  }
} finally {
  server.close();
}
