import type { AgentTurnRequest, AgentTurnResult } from "./agent-protocol";

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

const NOT_A_MODEL = "This is Mock, not a model. It only repeats the live state, or calls a tool that you name.";

/** Stands in for a model without an API key: calls the tool that the prompt names, or repeats the live state. */
export function mockTurn({ messages, tools, context = [] }: Pick<AgentTurnRequest, "messages" | "tools" | "context">): AgentTurnResult {
  const state = context.flatMap((block) => block.type === "text" ? [block.text] : []).slice(1, -1).join("\n");
  const last = messages.at(-1)!;
  if (last.role === "tool") {
    return { text: [`${last.name} returned: ${last.content}`, state && `The live state is now:\n${state}`].filter(Boolean).join("\n\n"), toolCalls: [] };
  }
  const json = last.content.match(/\{[^]*\}/)?.[0];
  const said = new Set(words(last.content.replace(json ?? "", "")));
  const [tool] = tools.filter(({ name }) => words(name).every((word) => said.has(word)))
    .sort((a, b) => b.name.length - a.name.length);
  if (tool) {
    try {
      return { text: "", toolCalls: [{ id: crypto.randomUUID(), name: tool.name, arguments: json ? JSON.parse(json) : {} }] };
    } catch {
      return { text: `The arguments for ${tool.name} are not valid JSON.`, toolCalls: [] };
    }
  }
  if (state) return { text: `${NOT_A_MODEL}\n\nThe live state is:\n${state}`, toolCalls: [] };
  return {
    text: tools.length ? `${NOT_A_MODEL} Name a tool to call it, with JSON arguments if it needs them. I have: ${tools.map(({ name }) => name).join(", ")}.`
      : "No tools are available. Connect an MCP server first.",
    toolCalls: [],
  };
}
