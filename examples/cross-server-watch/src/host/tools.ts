/** What a model can call to follow live sources and look back at them. The headless host and the browser host offer the same. */
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import type { SourceHistory, View } from "./history.js";

export interface HistoryTool<Picture> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  call: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ text: string; images: Picture[]; isError?: boolean }>;
}

export function historyTools<Picture>({ keepMs, view, sources, history, follow, stop }: {
  keepMs: number;
  view?: View;
  /** By the name that the model uses, with the name of the server. */
  sources: () => Array<[string, { server: string; source: RealtimeSource }]>;
  history: (name: string) => SourceHistory<Picture> | undefined;
  /** Returns what the model should know. */
  follow: (name: string, signal?: AbortSignal) => Promise<string>;
  stop: (name: string) => Promise<string>;
}): Array<HistoryTool<Picture>> {
  const text = (value: unknown) => ({ text: typeof value === "string" ? value : JSON.stringify(value), images: [] });
  const name = { source: { type: "string", description: "Its name in live_sources" } };
  const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
  return [{
    name: "live_sources", parameters: object({}),
    description: "The live sources that the connected servers offer, and which of them the host follows. They come from separate servers that do not know each other.",
    call: async () => text(sources().map(([key, { server, source }]) => ({
      name: key, server, title: source.title, description: source.description, status: history(key)?.status ?? "not followed",
      ...(history(key)?.kinds.length && { gives: history(key)!.kinds }),
    }))),
  }, {
    name: "follow_source", parameters: object(name, ["source"]),
    description: "Ask the host to follow a live source, so that you can look back at it later. The user decides.",
    call: async ({ source }, signal) => text(await follow(String(source), signal)),
  }, {
    name: "stop_source", parameters: object(name, ["source"]),
    description: "Stop following one source and delete what the host kept of it.",
    call: async ({ source }) => text(await stop(String(source))),
  }, {
    name: "look_back",
    description: `What a followed source sent, for up to the last ${(view?.keepMs ?? keepMs) / 1000} seconds. All sources are on one clock, the host's: plusMinusMs says how far each time can be off, `
      + "and missing lists the times for which nothing arrived. Pictures and measurements are spread over the time you ask for, so ask again for a shorter time to see more detail.",
    parameters: object({
      ...name, from: { type: "string", description: "ISO 8601. Default: as far back as possible" }, to: { type: "string", description: "ISO 8601. Default: now" },
      max: { type: "number", description: "At most this many pictures (up to 20) or parts (up to 100)" },
    }, ["source"]),
    call: async ({ source, from, to, max }) => {
      const found = history(String(source));
      if (!found) return { ...text(`"${String(source)}" is not followed.`), isError: true };
      const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : undefined;
      const { data, images } = await found.look({ from: time(from), to: time(to), ...(typeof max === "number" && { max }) }, view);
      return { text: JSON.stringify(data), images };
    },
  }];
}

/** Every source, by its ID, or with its server's name in front when two servers use the same ID. */
export function namedSources<S>(servers: Iterable<{ name: string; sources: RealtimeSource[]; server: S }>): Map<string, { server: S; source: RealtimeSource }> {
  const found = new Map<string, { server: S; source: RealtimeSource }>();
  for (const { name, sources, server } of servers) for (const source of sources) found.set(found.has(source.id) ? `${name}/${source.id}` : source.id, { server, source });
  return found;
}
