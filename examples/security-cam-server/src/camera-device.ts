import { createSimulation } from "./camera-sim.js";
import {
  cameras, ptzLabels, sceneEvents, type Actor, type CameraId, type Direction, type SceneEvent, type SceneState, type SourceKind,
} from "./camera.js";

/** `ok` is false when the action had no effect. */
export interface ActionResult {
  ok: boolean;
  message: string;
}

const LIMIT = 100;
const STEP = 15;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** One physical camera. Everyone who may use this server shares it, with or without an open connection. */
export class Camera {
  readonly state: SceneState;
  private event: SceneEvent = "clear";
  /** What the user last did to the camera itself. */
  private aimedByUser?: string;
  private readonly render;
  private readonly listeners = new Set<() => void>();

  constructor(id: CameraId, private readonly source: SourceKind) {
    this.render = createSimulation(id);
    this.state = {
      type: "scene:state", cameraId: id, cameraName: cameras[id].name, source,
      ptz: { pan: 0, tilt: 0, zoom: 1 }, spotlight: false, anomaly: null, flags: [], lastActions: {},
    };
  }

  /** The simulated picture at this moment. */
  readonly frame = () => this.render(this.state, this.event);

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed(actor: Actor, label: string) {
    this.state.lastActions[actor] = { label, timestamp: Date.now() };
    for (const listener of this.listeners) listener();
  }

  private get fixed(): ActionResult | undefined {
    if (this.source === "sim") return undefined;
    return { ok: false, message: `${this.state.cameraName} shows a real ${this.source} source, which has no motor or light. Nothing changed.` };
  }

  move(direction: Direction, actor: Actor): ActionResult {
    if (this.fixed) return this.fixed;
    const { pan, tilt, zoom } = this.state.ptz;
    const next = { pan, tilt, zoom };
    switch (direction) {
      case "left": next.pan = clamp(pan - STEP, -LIMIT, LIMIT); break;
      case "right": next.pan = clamp(pan + STEP, -LIMIT, LIMIT); break;
      case "up": next.tilt = clamp(tilt - STEP, -LIMIT, LIMIT); break;
      case "down": next.tilt = clamp(tilt + STEP, -LIMIT, LIMIT); break;
      case "zoom_in": next.zoom = Math.min(3, zoom + 0.25); break;
      case "zoom_out": next.zoom = Math.max(1, zoom - 0.25); break;
      case "reset": Object.assign(next, { pan: 0, tilt: 0, zoom: 1 }); break;
    }
    if (next.pan === pan && next.tilt === tilt && next.zoom === zoom) {
      const why = direction === "reset" ? "already centred" : "at its limit in that direction";
      return { ok: false, message: `The camera did not move, because it is ${why}. ${this.position()}` };
    }
    this.state.ptz = next;
    if (actor === "human") this.aimedByUser = ptzLabels[direction];
    this.changed(actor, ptzLabels[direction]);
    return { ok: true, message: `The camera moved. ${this.position()}` };
  }

  setSpotlight(enabled: boolean, actor: Actor): ActionResult {
    if (this.fixed) return this.fixed;
    const state = enabled ? "on" : "off";
    if (this.state.spotlight === enabled) return { ok: true, message: `The spotlight was already ${state}.` };
    this.state.spotlight = enabled;
    if (actor === "human") this.aimedByUser = `Spotlight ${state}`;
    this.changed(actor, `Spotlight ${state}`);
    return { ok: true, message: `The spotlight is ${state}.` };
  }

  flag(note: string, actor: Actor): ActionResult {
    this.state.flags = [...this.state.flags.slice(-4), { note, timestamp: Date.now() }];
    this.changed(actor, `Flagged: ${note}`);
    return { ok: true, message: `Saved to the camera's log: ${note}` };
  }

  /** Puts something in the simulated picture. Only the user can, and the model has to notice it in the video. */
  simulate(event: SceneEvent) {
    if (this.source !== "sim") return;
    this.event = event;
    this.state.anomaly = event === "clear" ? null : sceneEvents[event];
    this.changed("human", event === "clear" ? "Cleared scene" : sceneEvents[event]);
  }

  private position() {
    const { pan, tilt, zoom } = this.state.ptz;
    const aim = [
      pan && `${Math.abs(pan)}% ${pan < 0 ? "left" : "right"}`,
      tilt && `${Math.abs(tilt)}% ${tilt < 0 ? "up" : "down"}`,
    ].filter(Boolean).join(" and ");
    return `It points ${aim || "straight ahead"} at ${zoom}× zoom.`;
  }

  /** What the picture cannot tell the model. It does not say what is in view. */
  describe(): string {
    const { cameraName, spotlight, flags } = this.state;
    if (this.source !== "sim") return `${cameraName}: a fixed ${this.source} source. It cannot move and has no spotlight.`;
    // Not the simulated events: the model should see those in the video.
    return [
      `${cameraName}, a simulated camera. ${this.position()} The spotlight is ${spotlight ? "on" : "off"}.`,
      ...(this.aimedByUser ? [`Last change from the user's side: ${this.aimedByUser}.`] : []),
      ...(flags.length ? [`Flagged: ${flags.map(({ note }) => note).join("; ")}.`] : []),
    ].join("\n");
  }
}
