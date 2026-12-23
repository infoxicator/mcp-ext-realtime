/**
 * Reads the answers of tools that return what is new since a cursor. This is the private agreement that polling needs: which tool belongs to which
 * source, what its cursor is called, and where the times are. MCP defines none of it.
 */
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { Item } from "./history.js";

export interface PollRecipe { tool: string; kind: "picture" | "samples" | "sound"; everyMs: number; args?: Record<string, unknown> }

interface Answer {
  asOf: string; clockErrorMs: number | null; cursor: number;
  pictures?: string[]; unit?: string; intervalMs?: number; batches?: Array<{ start: string; values: number[] }>; from?: string; to?: string;
}

export function readPoll({ kind }: PollRecipe, { content }: CallToolResult, arrived: number) {
  const answer = JSON.parse(content.flatMap((block) => block.type === "text" ? [block.text] : [])[0]!) as Answer;
  const time = { arrived, timed: true };
  const items: Item[] = [];
  if (kind === "picture") {
    const images = content.flatMap((block) => block.type === "image" ? [Buffer.from(block.data, "base64")] : []);
    answer.pictures!.forEach((at, i) => items.push({ kind, jpeg: images[i]!, from: Date.parse(at), to: Date.parse(at), ...time }));
  } else if (kind === "samples") {
    for (const { start, values } of answer.batches!) {
      items.push({ kind, unit: answer.unit!, intervalMs: answer.intervalMs!, values, from: Date.parse(start), to: Date.parse(start) + values.length * answer.intervalMs!, ...time });
    }
  } else {
    const block = content.find((item) => item.type === "audio");
    if (block?.type === "audio") {
      const wav = Buffer.from(block.data, "base64");
      const rate = wav.readUInt32LE(24);
      const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.byteLength));
      items.push({ kind, rate, pcm, from: Date.parse(answer.from!), to: Date.parse(answer.to!), ...time });
    }
  }
  return { items, asOf: Date.parse(answer.asOf), clockErrorMs: answer.clockErrorMs, cursor: answer.cursor };
}
