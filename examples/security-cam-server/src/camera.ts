import { z } from "zod";

export const CHANNEL_ID = "security-cam-feed";
export const APP_URI = "ui://security-cam/mcp-app.html";
export const CONTROL_LABEL = "mcp-control";

export const cameraIdSchema = z.enum(["front-driveway", "back-patio"]);
export type CameraId = z.infer<typeof cameraIdSchema>;
export const DEFAULT_CAMERA: CameraId = "front-driveway";

export const cameras = {
  "front-driveway": { id: "front-driveway", name: "Front Driveway", objects: ["Garage", "Driveway", "Front door"] },
  "back-patio": { id: "back-patio", name: "Back Patio", objects: ["Fence", "Patio", "Garden"] },
} satisfies Record<CameraId, { id: CameraId; name: string; objects: string[] }>;

export const sourceSchema = z.enum(["sim", "webcam", "screen", "rtsp"]);
export type SourceKind = z.infer<typeof sourceSchema>;

export const sceneEvents = {
  person_at_door: "Person at Door",
  delivery_van: "Delivery Van",
  package_left: "Package Left",
  motion_alert: "Motion Alert",
  clear: "Clear",
} as const;

const eventSchema = z.enum(Object.keys(sceneEvents) as Array<keyof typeof sceneEvents>);
export type SceneEvent = z.infer<typeof eventSchema>;

export const ptzLabels = {
  left: "Pan left",
  right: "Pan right",
  up: "Tilt up",
  down: "Tilt down",
  zoom_in: "Zoom in",
  zoom_out: "Zoom out",
  reset: "Reset view",
} as const;
const directionSchema = z.enum(Object.keys(ptzLabels) as Array<keyof typeof ptzLabels>);

const actor = z.enum(["human", "model"]).default("human");
export const cameraCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ptz:move"), direction: directionSchema, actor }),
  z.object({ type: z.literal("camera:spotlight"), enabled: z.boolean(), actor }),
  z.object({ type: z.literal("camera:flag"), reason: z.string().trim().min(1).max(500), actor }),
  z.object({ type: z.literal("scene:inject_event"), event: eventSchema, actor }),
]);
export type CameraCommand = z.input<typeof cameraCommandSchema>;

const actionSchema = z.object({ label: z.string(), timestamp: z.number() });
export const sceneStateSchema = z.object({
  type: z.literal("scene:state"),
  cameraId: cameraIdSchema,
  cameraName: z.string(),
  source: sourceSchema,
  ptz: z.object({ pan: z.number(), tilt: z.number(), zoom: z.number() }),
  spotlight: z.boolean(),
  anomaly: z.string().nullable(),
  objects: z.array(z.string()),
  timestamp: z.number(),
  lastActions: z.object({ human: actionSchema.optional(), model: actionSchema.optional() }),
});
export type SceneState = z.infer<typeof sceneStateSchema>;

export const cameraClientMessageSchema = z.toJSONSchema(cameraCommandSchema) as Record<string, unknown>;
export const cameraServerMessageSchema = z.toJSONSchema(sceneStateSchema) as Record<string, unknown>;

export function describeCamera(id: CameraId, source: SourceKind) {
  return { id, name: cameras[id].name, source };
}
