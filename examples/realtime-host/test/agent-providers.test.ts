import assert from "node:assert/strict";
import test from "node:test";
import { runAgentTurn } from "../agent-providers";

test("OpenAI agent uses the Responses API for gpt-6.2-sol with vision and tools", async () => {
  const originalFetch = globalThis.fetch;
  const captured = { url: "", body: {} as Record<string, unknown> };
  globalThis.fetch = (async (input, init) => {
    captured.url = String(input);
    captured.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({
      output: [
        { type: "message", content: [{ type: "output_text", text: "Checking the browser." }] },
        { type: "function_call", call_id: "call_1", name: "realtime_send", arguments: "{\"payload\":{\"type\":\"browser:click\",\"x\":0.5,\"y\":0.5}}" },
      ],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await runAgentTurn({
      provider: "openai",
      model: "gpt-6.2-sol",
      systemPrompt: "Be helpful.",
      messages: [
        { role: "user", content: "Click the room dropdown." },
        { role: "assistant", content: "", toolCalls: [{ id: "call_0", name: "mcp_list_servers", arguments: {} }] },
        { role: "tool", toolCallId: "call_0", name: "mcp_list_servers", content: "{\"servers\":[]}" },
      ],
      tools: [{ name: "realtime_send", description: "Send live action", parameters: { type: "object", properties: {} } }],
      sourceContext: "Current host source data:\n{}",
      imageBase64: "abc123",
    }, "sk-test");

    assert.equal(captured.url, "https://api.openai.com/v1/responses");
    assert.equal(captured.body.model, "gpt-6.2-sol");
    assert.equal(captured.body.instructions, "Be helpful.");
    assert.deepEqual(captured.body.tools, [{
      type: "function",
      name: "realtime_send",
      description: "Send live action",
      parameters: { type: "object", properties: {} },
      strict: false,
    }]);
    const items = captured.body.input as Array<Record<string, unknown>>;
    assert.equal(items[1]?.type, "function_call");
    assert.equal(items[2]?.type, "function_call_output");
    assert.equal(items[3]?.type, "message");
    assert.deepEqual(items[3]?.content, [
      { type: "input_text", text: "Current host source data:\n{}" },
      { type: "input_image", image_url: "data:image/jpeg;base64,abc123" },
    ]);
    assert.equal(result.text, "Checking the browser.");
    assert.deepEqual(result.toolCalls, [{
      id: "call_1",
      name: "realtime_send",
      arguments: { payload: { type: "browser:click", x: 0.5, y: 0.5 } },
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
