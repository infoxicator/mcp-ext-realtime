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
        { type: "function_call", call_id: "call_1", name: "lab_click", arguments: "{\"x\":0.5}" },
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
        { role: "assistant", content: "", toolCalls: [{ id: "call_0", name: "lab_list", arguments: {} }] },
        { role: "tool", toolCallId: "call_0", name: "lab_list", content: "{\"servers\":[]}" },
      ],
      tools: [{ name: "lab_click", description: "Send live action", parameters: { type: "object", properties: {} } }],
      context: [{ type: "text", text: "Live state" }, { type: "image", data: "abc123", mimeType: "image/png" }],
    }, "sk-test");

    assert.equal(captured.url, "https://api.openai.com/v1/responses");
    assert.equal(captured.body.model, "gpt-6.2-sol");
    assert.equal(captured.body.instructions, "Be helpful.");
    assert.deepEqual(captured.body.tools, [{
      type: "function",
      name: "lab_click",
      description: "Send live action",
      parameters: { type: "object", properties: {} },
      strict: false,
    }]);
    const items = captured.body.input as Array<Record<string, unknown>>;
    assert.equal(items[1]?.type, "function_call");
    assert.equal(items[2]?.type, "function_call_output");
    assert.equal(items[3]?.type, "message");
    assert.deepEqual(items[3]?.content, [
      { type: "input_text", text: "Live state" },
      { type: "input_image", image_url: "data:image/png;base64,abc123" },
    ]);
    assert.equal(result.text, "Checking the browser.");
    assert.deepEqual(result.toolCalls, [{
      id: "call_1",
      name: "lab_click",
      arguments: { x: 0.5 },
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("images in a tool result reach OpenAI and Anthropic as images", async (t) => {
  const bodies: Array<Record<string, never>> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ output: [], content: [] });
  });
  const request = {
    systemPrompt: "", tools: [], context: [{ type: "text" as const, text: "Live state" }],
    messages: [
      { role: "user" as const, content: "Look." },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "1", name: "look", arguments: {} }] },
      { role: "tool" as const, toolCallId: "1", name: "look", content: "A photo.", images: [{ type: "image" as const, data: "abc", mimeType: "image/png" }] },
    ],
  };
  await runAgentTurn({ ...request, provider: "openai" }, "key");
  await runAgentTurn({ ...request, provider: "anthropic" }, "key");
  assert.deepEqual((bodies[0].input as Array<{ output?: unknown }>)[2].output, [
    { type: "input_text", text: "A photo." }, { type: "input_image", image_url: "data:image/png;base64,abc" },
  ]);
  const last = (bodies[1].messages as Array<{ content: Array<{ content?: unknown }> }>).at(-1)!;
  assert.deepEqual(last.content[0].content, [
    { type: "text", text: "A photo." }, { type: "image", source: { type: "base64", media_type: "image/png", data: "abc" } },
  ]);
  assert.deepEqual(last.content[1], { type: "text", text: "Live state" });
});
