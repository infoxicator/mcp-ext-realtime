import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { RealtimeRegistry, withRealtimeReference } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteTextSchema, type FeedProtocol, type Note } from "./protocol.js";
import { describeFootage, FeedSession } from "./session.js";
import type { VideoSource } from "./sources.js";
import { DirectViews, type ConfigureApp } from "./direct.js";
import { captureStill, peerOutput } from "./video.js";

export type { ConfigureApp } from "./direct.js";
export { cached, fetchJson } from "./fetch.js";
export { archiveCameras, configuredSource, youtubeSource, type Archive, type VideoSource } from "./sources.js";
export { describeWeather, localTime, openMeteo } from "./weather.js";

const MAX_NOTES = 20;
const CONDITIONS_INTERVAL_MS = 2_000;

export interface FeedCamera {
  name: string;
  location: string;
  /** Says whether the footage is live, before it is opened. */
  footage: string;
  /** Why this camera cannot be opened now, if it cannot. */
  unavailable?: () => string | undefined;
}

interface ToolText { name: string; title: string; description: string }

export interface FeedOptions<Conditions> {
  name: string;
  sourceId: string;
  /** The live state, for the model: what the caller watches, the conditions and their notes. */
  stateResource: string;
  title: string;
  description: string;
  appUri: string;
  appHtml: URL;
  cameras: Record<string, FeedCamera>;
  protocol: FeedProtocol<Conditions>;
  /** Footage for a camera, best first. */
  resolve: (cameraId: string) => AsyncIterable<VideoSource>;
  conditions: () => Promise<Conditions>;
  /** "brief" goes into the live state, so it must only change when that would matter to a model. */
  describeConditions: (conditions: Conditions, detail: "brief" | "full") => string;
  /** Saved with a note, such as a position. */
  noteDetail?: (conditions: Conditions) => string | null;
  tools: Record<"connect" | "conditions" | "list" | "snapshot" | "note", ToolText>;
}

export interface FeedDefinition extends FeedOptions<any> {
  paramsSchema: z.ZodType<{ cameraId: string }>;
}

export interface FeedServer {
  registry: RealtimeRegistry;
  createServer: () => McpServer;
  /** Looks up the first camera's stream and the conditions early, so that the first viewer waits less. */
  warm: () => void;
  /** Adds the stream for hosts without `realtime`, if `DIRECT_VIEW_URL` is set. */
  configureApp: ConfigureApp;
}

/** An MCP server for a set of public cameras. */
export function createFeedServer<Conditions>(options: FeedOptions<Conditions>): FeedServer {
  const { name, cameras, tools, protocol, sourceId } = options;
  const { cameraIdSchema } = protocol;
  const cameraParams = z.object({ cameraId: cameraIdSchema.default(cameraIdSchema.options[0]) });
  const feed: FeedDefinition = { ...options, paramsSchema: cameraParams };

  const registry = new RealtimeRegistry();
  const sessions = new Map<string, FeedSession>();
  /** Notes belong to a caller, on every connection they have. */
  const notes = new Map<string, Note[]>();

  /** The latest conditions. They are only looked up while someone reads the state or watches a camera. */
  let conditions: Conditions | undefined;
  let polling: ReturnType<typeof setInterval> | undefined;
  let read = false;

  async function poll() {
    if (!read && sessions.size === 0) {
      clearInterval(polling);
      polling = undefined;
      return;
    }
    read = false;
    const latest = await options.conditions().catch(() => undefined);
    if (latest && JSON.stringify(latest) !== JSON.stringify(conditions)) {
      conditions = latest;
      for (const session of sessions.values()) session.publish();
    }
    // Asks who still reads the state, too.
    registry.stateChanged(sourceId);
  }

  const direct = new DirectViews(feed, (viewer, output) => {
    const id = randomUUID();
    const session = new FeedSession(viewer, output, feed, () => conditions ?? null, () => notes.get(viewer.caller) ?? [],
      () => registry.stateChanged(sourceId), (note) => addNote(viewer.caller, note));
    sessions.set(id, session);
    pollNow();
    return {
      session,
      async stop() {
        sessions.delete(id);
        registry.stateChanged(sourceId);
        await session.stop();
      },
    };
  });

  function pollNow() {
    if (polling) return;
    polling = setInterval(() => void poll(), CONDITIONS_INTERVAL_MS);
    polling.unref();
    void poll();
  }

  function describeState(caller: string): string {
    read = true;
    pollNow();
    const watching = [...sessions.values()].filter(({ viewer }) => viewer.caller === caller);
    const said = (notes.get(caller) ?? []).slice(-3).map(({ by, kind, cameraId, text }) =>
      `${kind} on ${cameras[cameraId].name} by the ${by === "human" ? "user" : "model"}: “${text}”`);
    return [
      ...(watching.length ? new Set(watching.map((session) => session.describe())) : ["No camera is open."]),
      ...(conditions ? [
        `${watching.every(({ live }) => live) ? "Current" : "Current, so it may not match the picture"}: ${options.describeConditions(conditions, "brief")}`,
      ] : []),
      ...(said.length ? [`Notes: ${said.join("; ")}.`] : []),
    ].join("\n");
  }

  async function addNote(caller: string, note: Pick<Note, "kind" | "text" | "cameraId" | "by">) {
    const conditions = options.noteDetail && await options.conditions().catch(() => undefined);
    const detail = conditions && options.noteDetail?.(conditions) || null;
    notes.set(caller, [...notes.get(caller) ?? [], { ...note, id: randomUUID(), detail, timestamp: Date.now() }].slice(-MAX_NOTES));
    for (const session of sessions.values()) if (session.viewer.caller === caller) session.publish();
    registry.stateChanged(sourceId);
    return detail;
  }

  registry.registerSource({
    id: sourceId, title: options.title, description: options.description,
    profiles: ["webrtc"],
    media: [{ kind: "video", direction: "server-to-host" }],
    data: ["observations", "app"],
    stateResource: options.stateResource,
  }, {
    describeState: ({ caller }) => [{ type: "text", text: describeState(caller) }],
    authorize: ({ params }) => {
      const { data } = cameraParams.safeParse(params);
      return !!data && !cameras[data.cameraId].unavailable?.();
    },
    onPeer(connection, peer) {
      const { caller, connectionId } = connection;
      sessions.set(connectionId, new FeedSession(connection, peerOutput(peer), feed, () => conditions ?? null, () => notes.get(caller) ?? [],
        () => registry.stateChanged(sourceId), (note) => addNote(caller, note)));
    },
    onConnect: ({ connectionId }) => sessions.get(connectionId)?.start(),
    onApp: ({ connectionId }, payload) => sessions.get(connectionId)?.receive(payload),
    async onClose({ connectionId }) {
      const session = sessions.get(connectionId);
      sessions.delete(connectionId);
      registry.stateChanged(sourceId);
      await session?.stop();
    },
  });

  const refuse = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });
  const readOnly = { readOnlyHint: true };

  function createServer() {
    const server = new McpServer({ name, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });

    registerAppTool(server, tools.connect.name, {
      ...tools.connect, inputSchema: cameraParams, annotations: readOnly, _meta: { ui: { resourceUri: options.appUri } },
    }, async ({ cameraId }, ctx) => {
      const { name: cameraName, location, footage, unavailable } = cameras[cameraId];
      const problem = unavailable?.();
      if (problem) return refuse(problem);
      const conditions = await options.conditions();
      return withRealtimeReference<CallToolResult>({
        content: [{
          type: "text",
          text: `${cameraName} (${location}). ${footage}\nCurrent: ${options.describeConditions(conditions, "full")}\nFor one picture, use ${tools.snapshot.name}.`,
        }],
        structuredContent: { camera: { id: cameraId, name: cameraName, location }, conditions },
        _meta: direct.offer(registry.callerId(ctx.http?.authInfo), cameraId),
      }, { sourceId, params: { cameraId } });
    });

    server.registerTool(tools.conditions.name, { ...tools.conditions, inputSchema: z.object({}), annotations: readOnly }, async () => {
      const conditions = await options.conditions();
      return {
        content: [{ type: "text", text: options.describeConditions(conditions, "full") }],
        structuredContent: { conditions },
      };
    });

    server.registerTool(tools.list.name, { ...tools.list, inputSchema: z.object({}), annotations: readOnly }, async () => ({
      content: [{ type: "text", text: Object.entries(cameras).map(([id, { name, location, footage, unavailable }]) =>
        `${id}: ${name} (${location}). ${unavailable?.() ?? footage}`).join("\n") }],
    }));

    server.registerTool(tools.snapshot.name, { ...tools.snapshot, inputSchema: cameraParams, annotations: readOnly }, async ({ cameraId }) => {
      const problem = cameras[cameraId].unavailable?.();
      if (problem) return refuse(problem);
      for await (const source of options.resolve(cameraId)) {
        const picture = await captureStill(source).catch(() => undefined);
        if (!picture) continue;
        const text = source.footage === "live"
          ? `${cameras[cameraId].name} now, from the live stream “${source.title}”.`
          : `${describeFootage({ footage: source.footage, videoTitle: source.title })} This is its first picture, so it says nothing about ${cameras[cameraId].location} now.`;
        return { content: [{ type: "text", text }, { type: "image", data: picture.toString("base64"), mimeType: "image/jpeg" }] };
      }
      return refuse("No footage could be opened for this camera.");
    });

    server.registerTool(tools.note.name, {
      ...tools.note, inputSchema: cameraParams.extend({ kind: protocol.kindSchema, text: noteTextSchema }),
    }, async ({ cameraId, kind, text }, ctx) => {
      const detail = await addNote(registry.callerId(ctx.http?.authInfo), { by: "model", kind, text, cameraId });
      return { content: [{ type: "text", text: `Saved a ${kind} on ${cameras[cameraId].name}${detail ? ` (${detail})` : ""}: ${text}` }] };
    });

    registerAppResource(server, options.title, options.appUri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri: options.appUri, mimeType: RESOURCE_MIME_TYPE, text: await readFile(options.appHtml, "utf8"), _meta: direct.resourceMeta }],
    }));

    return server;
  }

  function warm() {
    void options.resolve(cameraIdSchema.options[0])[Symbol.asyncIterator]().next().catch(() => {});
    void options.conditions().catch(() => {});
  }

  return { registry, createServer, warm, configureApp: direct.addRoutes };
}
