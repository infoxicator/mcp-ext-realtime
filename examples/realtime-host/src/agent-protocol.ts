import { z } from "zod";

export const agentProviders = {
  openai: { key: "OPENAI_API_KEY", model: "gpt-4o", label: "OpenAI" },
  anthropic: { key: "ANTHROPIC_API_KEY", model: "claude-sonnet-4-5", label: "Anthropic" },
  gemini: { key: "GEMINI_API_KEY", model: "gemini-2.5-flash", label: "Gemini" },
} as const;

export type AgentProvider = keyof typeof agentProviders;
export const ASTRA_MODEL = "gpt-6.3-astra";
export const GEMINI_LIVE_MODEL = "gemini-4-live";

const jsonObject = z.record(z.string(), z.unknown());
const toolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  arguments: jsonObject,
});

const messageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string() }),
  z.object({ role: z.literal("assistant"), content: z.string(), toolCalls: z.array(toolCallSchema).optional() }),
  z.object({
    role: z.literal("tool"),
    toolCallId: z.string(),
    name: z.string(),
    content: z.string(),
    isError: z.boolean().optional(),
  }),
]);

export const toolSchema = z.object({
  name: z.string(),
  description: z.string(),
  parameters: jsonObject,
});

export const agentTurnRequestSchema = z.object({
  provider: z.enum(["openai", "anthropic", "gemini"]),
  model: z.string().trim().optional(),
  apiKey: z.string().trim().optional(),
  systemPrompt: z.string(),
  messages: z.array(messageSchema).min(1),
  tools: z.array(toolSchema),
  imageBase64: z.string().min(1).optional(),
  channelContext: z.string().optional(),
});

export type AgentTurnRequest = z.infer<typeof agentTurnRequestSchema>;
export type AgentMessage = z.infer<typeof messageSchema>;
export type AgentTool = z.infer<typeof toolSchema>;
export type AgentToolCall = z.infer<typeof toolCallSchema>;

export interface AgentTurnResult {
  text: string;
  toolCalls: AgentToolCall[];
}

export function functionArguments(value: unknown): Record<string, unknown> {
  const decoded: unknown = typeof value === "string" ? JSON.parse(value) : value;
  return jsonObject.parse(decoded);
}
