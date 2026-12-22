import { randomUUID } from "node:crypto";
import type { Content, Part } from "@google/genai";
import {
  agentProviders,
  functionArguments,
  type AgentContent,
  type AgentTurnRequest,
  type AgentTurnResult,
} from "./src/agent-protocol";

async function postJson<T>(url: string, headers: Record<string, string>, body: unknown, redact?: string): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) {
    const errBody = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    const rawDetail = typeof errBody?.error?.message === "string" ? errBody.error.message : "";
    const detail = (redact ? rawDetail.replaceAll(redact, "[redacted]") : rawDetail).slice(0, 280);
    throw new Error(`Upstream HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  return response.json() as Promise<T>;
}

interface OpenAIResponsesReply {
  output_text?: string;
  output?: Array<
    | {
        type: "message";
        content?: Array<{ type?: string; text?: string }>;
      }
    | {
        type: "function_call";
        call_id?: string;
        id?: string;
        name?: string;
        arguments?: string;
      }
    | { type: string }
  >;
}

type OpenAIInputPart =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string };

type OpenAIInputItem =
  | { type: "message"; role: "user"; content: OpenAIInputPart[] }
  | { type: "message"; role: "assistant"; content: Array<{ type: "output_text"; text: string }> }
  | { type: "function_call"; call_id: string; name: string; arguments: string }
  | { type: "function_call_output"; call_id: string; output: string | OpenAIInputPart[] };

const openAIPart = (block: AgentContent): OpenAIInputPart => block.type === "text"
  ? { type: "input_text", text: block.text }
  : { type: "input_image", image_url: `data:${block.mimeType};base64,${block.data}` };

async function openAITurn(request: AgentTurnRequest, apiKey: string, model: string): Promise<AgentTurnResult> {
  const input: OpenAIInputItem[] = [];
  for (const message of request.messages) {
    if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.toolCallId,
        output: message.images?.length
          ? [{ type: "input_text", text: message.content }, ...message.images.map(openAIPart)]
          : message.content,
      });
      continue;
    }
    if (message.role === "user") {
      input.push({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: message.content }],
      });
      continue;
    }
    if (message.content) {
      input.push({
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: message.content }],
      });
    }
    for (const call of message.toolCalls ?? []) {
      input.push({
        type: "function_call",
        call_id: call.id,
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      });
    }
  }

  if (request.context?.length) {
    const context = request.context.map(openAIPart);
    const latest = input.at(-1);
    if (latest?.type === "message" && latest.role === "user") latest.content.push(...context);
    else input.push({ type: "message", role: "user", content: context });
  }

  const response = await postJson<OpenAIResponsesReply>(
    "https://api.openai.com/v1/responses",
    { Authorization: `Bearer ${apiKey}` },
    {
      model,
      instructions: request.systemPrompt,
      input,
      tools: request.tools.length
        ? request.tools.map((tool) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: false,
          }))
        : undefined,
    },
    apiKey,
  );

  const output = response.output ?? [];
  const textParts: string[] = [];
  const toolCalls: AgentTurnResult["toolCalls"] = [];
  for (const item of output) {
    if (item.type === "message" && "content" in item && Array.isArray(item.content)) {
      for (const part of item.content) {
        if ((part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
          textParts.push(part.text);
        }
      }
    } else if (item.type === "function_call" && "name" in item && typeof item.name === "string") {
      toolCalls.push({
        id: item.call_id || item.id || randomUUID(),
        name: item.name,
        arguments: functionArguments(item.arguments ?? "{}"),
      });
    }
  }
  return {
    text: textParts.join("\n") || response.output_text || "",
    toolCalls,
  };
}

type ClaudeBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string | ClaudeBlock[]; is_error?: boolean };

const claudeBlock = (block: AgentContent): ClaudeBlock => block.type === "text"
  ? { type: "text", text: block.text }
  : { type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } };

async function anthropicTurn(request: AgentTurnRequest, apiKey: string, model: string): Promise<AgentTurnResult> {
  const messages: Array<{ role: "user" | "assistant"; content: ClaudeBlock[] }> = [];
  const append = (role: "user" | "assistant", content: ClaudeBlock[]) => {
    const previous = messages.at(-1);
    if (previous?.role === role) previous.content.push(...content);
    else messages.push({ role, content });
  };
  for (const message of request.messages) {
    if (message.role === "tool") {
      append("user", [{
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.images?.length
          ? [{ type: "text", text: message.content }, ...message.images.map(claudeBlock)]
          : message.content,
        is_error: message.isError,
      }]);
      continue;
    }
    const blocks: ClaudeBlock[] = message.content ? [{ type: "text", text: message.content }] : [];
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
      }
    }
    if (blocks.length) append(message.role, blocks);
  }
  if (request.context?.length) append("user", request.context.map(claudeBlock));

  const response = await postJson<{ content: ClaudeBlock[] }>(
    "https://api.anthropic.com/v1/messages",
    { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    {
      model,
      max_tokens: 2048,
      system: request.systemPrompt,
      messages,
      tools: request.tools.length ? request.tools.map(({ name, description, parameters }) => ({
        name, description, input_schema: parameters,
      })) : undefined,
    },
    apiKey,
  );
  return {
    text: response.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n"),
    toolCalls: response.content.flatMap((block) => block.type === "tool_use"
      ? [{ id: block.id, name: block.name, arguments: block.input }]
      : []),
  };
}

// A normalized tool ID can carry Gemini's opaque continuation signature across
// stateless requests. Preserve the upstream ID only when the provider supplied it.
function geminiCallId(id?: string, signature?: string): string {
  if (id && !signature) return id;
  return `gemini:${Buffer.from(JSON.stringify([randomUUID(), id, signature])).toString("base64url")}`;
}

function geminiCallMetadata(id: string): { id?: string; thoughtSignature?: string } {
  if (!id.startsWith("gemini:")) return { id };
  const [, original, signature] = JSON.parse(Buffer.from(id.slice("gemini:".length), "base64url").toString());
  return {
    id: typeof original === "string" ? original : undefined,
    thoughtSignature: typeof signature === "string" ? signature : undefined,
  };
}

const geminiPart = (block: AgentContent): Part => block.type === "text"
  ? { text: block.text }
  : { inlineData: { mimeType: block.mimeType, data: block.data } };

async function geminiTurn(request: AgentTurnRequest, apiKey: string, model: string): Promise<AgentTurnResult> {
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 45_000 } });
  const contents: Content[] = [];
  // Function responses hold only JSON, so their images follow the last of them.
  let toolImages: Part[] = [];
  const flushToolImages = () => {
    if (toolImages.length) contents.push({ role: "user", parts: toolImages });
    toolImages = [];
  };
  for (const message of request.messages) {
    if (message.role === "tool") {
      const part: Part = {
        functionResponse: {
          name: message.name,
          id: geminiCallMetadata(message.toolCallId).id,
          response: message.isError ? { error: message.content } : { result: message.content },
        },
      };
      const previous = contents.at(-1);
      if (previous?.parts?.[0]?.functionResponse) previous.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
      toolImages.push(...message.images?.map(geminiPart) ?? []);
      continue;
    }
    flushToolImages();
    const parts: Part[] = message.content ? [{ text: message.content }] : [];
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        const { id, thoughtSignature } = geminiCallMetadata(call.id);
        parts.push({
          functionCall: { id, name: call.name, args: call.arguments },
          thoughtSignature,
        });
      }
    }
    if (parts.length) contents.push({ role: message.role === "assistant" ? "model" : "user", parts });
  }
  flushToolImages();
  const context = request.context?.map(geminiPart) ?? [];
  if (context.length) {
    const previous = contents.at(-1);
    if (previous?.role === "user" && !previous.parts?.[0]?.functionResponse) previous.parts?.push(...context);
    else contents.push({ role: "user", parts: context });
  }

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: request.systemPrompt,
      tools: request.tools.length ? [{
        functionDeclarations: request.tools.map(({ name, description, parameters }) => ({
          name, description, parametersJsonSchema: parameters,
        })),
      }] : undefined,
    },
  });
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  return {
    text: parts.flatMap((part) => part.text && !part.thought ? [part.text] : []).join(""),
    toolCalls: parts.flatMap((part) => {
      const call = part.functionCall;
      if (!call?.name) return [];
      return [{
        id: geminiCallId(call.id, part.thoughtSignature),
        name: call.name,
        arguments: call.args ?? {},
      }];
    }),
  };
}

const handlers = { openai: openAITurn, anthropic: anthropicTurn, gemini: geminiTurn };

export function runAgentTurn(request: AgentTurnRequest, apiKey: string): Promise<AgentTurnResult> {
  return handlers[request.provider](request, apiKey, request.model || agentProviders[request.provider].model);
}
