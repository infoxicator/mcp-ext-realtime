import { z } from "zod";

export const APP_URI = "ui://security-cam/mcp-app.html";

export const cameraIdSchema = z.enum(["front-driveway", "back-patio"]);
export type CameraId = z.infer<typeof cameraIdSchema>;
export const DEFAULT_CAMERA: CameraId = "front-driveway";
/** Each camera is its own source, because each has its own state. */
export const sourceIdOf = (cameraId: CameraId) => `security-cam-${cameraId}`;
export const SOURCE_ID = sourceIdOf(DEFAULT_CAMERA);

export const cameras = {
  "front-driveway": { id: "front-driveway", name: "Front Driveway" },
  "back-patio": { id: "back-patio", name: "Back Patio" },
} satisfies Record<CameraId, { id: CameraId; name: string }>;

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
export type Direction = keyof typeof ptzLabels;
export const directionSchema = z.enum(Object.keys(ptzLabels) as Array<keyof typeof ptzLabels>);

// Input from the user's side only. A host may add an `actor`, which is ignored: the model acts through tools.
export const cameraCommandSchema = z.discriminatedUnion("type", [
  /** Asks for the state again. A host can attach the view after the server sent it. */
  z.object({ type: z.literal("scene:sync") }),
  z.object({ type: z.literal("ptz:move"), direction: directionSchema }),
  z.object({ type: z.literal("camera:spotlight"), enabled: z.boolean() }),
  z.object({ type: z.literal("scene:inject_event"), event: eventSchema }),
]);
export type CameraCommand = z.input<typeof cameraCommandSchema>;

const actionSchema = z.object({ label: z.string(), timestamp: z.number() });
/** Which path an action came through, shown as a hint. An App can also call tools, so it proves nothing. */
export type Actor = "human" | "model";
/** For the user's view. The model gets an observation instead. */
export const sceneStateSchema = z.object({
  type: z.literal("scene:state"),
  cameraId: cameraIdSchema,
  cameraName: z.string(),
  source: sourceSchema,
  ptz: z.object({ pan: z.number(), tilt: z.number(), zoom: z.number() }),
  spotlight: z.boolean(),
  anomaly: z.string().nullable(),
  flags: z.array(z.object({ note: z.string(), timestamp: z.number() })),
  lastActions: z.object({ human: actionSchema.optional(), model: actionSchema.optional() }),
});
export type SceneState = z.infer<typeof sceneStateSchema>;

export const cameraClientMessageSchema = z.toJSONSchema(cameraCommandSchema) as Record<string, unknown>;
export const cameraServerMessageSchema = z.toJSONSchema(sceneStateSchema) as Record<string, unknown>;

export function describeCamera(id: CameraId, source: SourceKind) {
  return { id, name: cameras[id].name, source };
}
