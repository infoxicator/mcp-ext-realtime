/** For an App, which gets its messages from its host and needs no MCP client. */
export * from "./protocol.js";
import { ServerMessageSchema, type ServerMessage } from "./protocol.js";

export function parseViewMessage(payload: unknown): ServerMessage | undefined {
  return ServerMessageSchema.safeParse(payload).data;
}
