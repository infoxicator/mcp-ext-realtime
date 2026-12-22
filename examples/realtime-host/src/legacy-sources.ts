/**
 * TODO(realtime-host): delete this file. Sources no longer describe their app payloads, and a host must
 * not know them. The bridge still sends payloads itself, so until it acts through MCP tools and reads
 * observations, this supplies the schemas and hints that the old descriptors carried.
 */
import { z } from "zod";
import * as disco from "@mcp-realtime/disco-synth-server/protocol";
import * as board from "../../collab-canvas-server/src/board-protocol";
import * as browser from "../../browser-kvm-server/src/protocol";
import * as camera from "../../security-cam-server/src/camera";
import * as doc from "../../live-doc-server/src/doc-protocol";
import * as nasa from "../../nasa-video-server/src/protocol";
import * as ops from "../../live-ops-server/src/ops-protocol";
import * as pty from "../../live-ops-server/src/pty-protocol";
import * as canvas from "../../tldraw-mcp-server/src/canvas-protocol";
import * as tokyo from "../../tokyo-traffic-server/src/protocol";
import * as wateringHole from "../../watering-hole-server/src/protocol";

type JsonSchema = Record<string, unknown>;
interface LegacySource {
  clientMessageSchema: JsonSchema;
  serverMessageSchema: JsonSchema;
  modelHints?: { summary: string };
}

const describe = (client: z.ZodType, server: z.ZodType, summary?: string): LegacySource => ({
  clientMessageSchema: z.toJSONSchema(client, { io: "input" }) as JsonSchema,
  serverMessageSchema: z.toJSONSchema(server) as JsonSchema,
  ...(summary && { modelHints: { summary } }),
});

const process: LegacySource = { clientMessageSchema: ops.opsClientMessageSchema, serverMessageSchema: ops.opsServerMessageSchema };

const sources: Record<string, LegacySource> = {
  [camera.SOURCE_ID]: { clientMessageSchema: camera.cameraClientMessageSchema, serverMessageSchema: camera.cameraServerMessageSchema },
  [nasa.SOURCE_ID]: describe(nasa.clientMessageSchema, nasa.sceneStateSchema),
  [tokyo.SOURCE_ID]: describe(tokyo.clientMessageSchema, tokyo.serverMessageSchema),
  [wateringHole.SOURCE_ID]: describe(wateringHole.clientMessageSchema, wateringHole.serverMessageSchema),
  [browser.SOURCE_ID]: describe(browser.clientMessageSchema, browser.serverMessageSchema),
  [board.SOURCE_ID]: {
    clientMessageSchema: board.collabClientMessageSchema,
    serverMessageSchema: board.collabServerMessageSchema,
    modelHints: { summary: "Observe live shape/cursor deltas from the human and emit cursor:move, shape:upsert, shape:move, edge:upsert with actor='agent'." },
  },
  [canvas.SOURCE_ID]: describe(canvas.clientMessage, canvas.serverMessage,
    "Live shapes, human pointer coordinates, pointingAt hits, and selections stream over the WebSocket into the host "
    + "(read from Current host source data or realtime_inspect—do NOT call HTTP tldraw_get_shapes or tldraw_apply_actions while connected). "
    + "Use realtime_send with tldraw:apply_ops (agent cursor follows edits automatically) or tldraw:cursor to point at a canvas position. "
    + "Read x/y relative to parentId and place new shapes away from existing shapes."),
  [doc.SOURCE_ID]: describe(doc.docClientMessage, doc.docServerMessage,
    "Use doc_get_state to read the document and exact live human selection. "
    + "Use doc:replace_selection with selectionConnectionId and expectedText, or use doc:replace_match with unique exact text. "
    + "Offsets are zero-based UTF-16. Line and column numbers are one-based. Edits automatically move the Agent cursor."),
  [disco.SOURCE_ID]: {
    clientMessageSchema: disco.clientMessageSchema,
    serverMessageSchema: disco.serverMessageSchema,
    modelHints: { summary: "Use synth:patch for one atomic edit per prompt. Change chords or presets next-bar, mixer and tempo next-beat, and play/pause immediately. Send prompt with the user's utterance for the ticker. Call disco_get_state for current groove or disco_apply_patch without opening a source." },
  },
  [pty.PTY_SOURCE]: describe(pty.ptyCommandSchema, pty.ptyMessageSchema,
    "Send pty:input with raw keystrokes (include a carriage return for Enter). On a runaway-worker alert, send pty:signal with SIGINT. Ask before confirming deployment."),
  [ops.TELEMETRY_SOURCE]: {
    ...process,
    modelHints: { summary: "Watch for temperature at or above 88°C or process fault output. Send ops:estop or process:interrupt with actor model." },
  },
  [ops.PROCESS_SOURCE]: process,
  [ops.PROCESS_SOURCE_ALIAS]: process,
};

export function legacySource(sourceId: string | undefined): Partial<LegacySource> {
  return sources[sourceId ?? ""] ?? {};
}
