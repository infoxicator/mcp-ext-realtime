import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import atlas from "../assets/actors.json" with { type: "json" };
import type { CameraId, SceneEvent, SceneState } from "./camera.js";

export const WIDTH = 640;
export const HEIGHT = 360;
export const FPS = 24;
const W = 2112, H = 1188;
const textures = new Map<string, Buffer>();

// Decode only on first use. Real camera sources never load the plates.
function pixels(file: string) {
  let data = textures.get(file);
  if (!data) {
    const path = fileURLToPath(new URL("../assets/" + file, import.meta.url));
    data = execFileSync("ffmpeg", ["-v", "error", "-i", path, "-pix_fmt", "rgba", "-f", "rawvideo", "-"],
      { maxBuffer: 32 << 20 });
    textures.set(file, data);
  }
  return data;
}

type View = SceneState["ptz"];
function viewport(image: Buffer, { pan, tilt, zoom }: View) {
  // 3 sensor pixels per output pixel at 1x, plus 10% PTZ overscan.
  const step = 3 / zoom;
  const left = (W - WIDTH * step) * (.5 + pan / 200);
  // Aim between face and threshold as the field of view narrows.
  const top = (H - HEIGHT * step) * (.5 + tilt / 200)
    - 32 * (zoom - 1) * (1 - Math.abs(tilt) / 100);
  const frame = Buffer.allocUnsafe(WIDTH * HEIGHT * 3);
  let i = 0;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const u = left + x * step, v = top + y * step;
      const a = 4 * (Math.floor(v) * W + Math.floor(u));
      const b = 4 * (Math.ceil(v) * W + Math.ceil(u));
      const c = 4 * (Math.floor(v) * W + Math.ceil(u));
      const d = 4 * (Math.ceil(v) * W + Math.floor(u));
      const fx = u % 1, fy = v % 1;
      for (let k = 0; k < 3; k++) {
        frame[i++] = (image[a+k] * (1-fx) + image[c+k] * fx) * (1-fy)
          + (image[d+k] * (1-fx) + image[b+k] * fx) * fy;
      }
    }
  }
  return { frame, left, top, step };
}

// Contact points in the unzoomed image. Crop the light, shadow and actor together.
function composite(frame: Buffer, view: ReturnType<typeof viewport>, event: SceneEvent, t: number, lit: boolean) {
  if (event === "clear") return;
  const van = event === "delivery_van", parcel = event === "package_left";
  const pose = Math.round(2 + 2 * Math.sin(t * 3.2));
  const name = van ? "van" : parcel ? "box" : "visitor" + pose;
  const rect = atlas[(name + (lit ? "-lit" : "")) as keyof typeof atlas];
  const image = pixels("actors.png");
  const zoom = 3 / view.step;
  const approach = Math.max(0, 1 - t / 2.4) ** 2;
  const x = van ? 290 - 39 * approach : parcel ? 337 : event === "motion_alert" ? 286 + 32 * Math.sin(t * 1.5) : 338;
  const y = van ? 247 - 8 * approach : parcel ? 210 : 215;
  const cx = ((x + 32) * 3 - view.left) / view.step;
  const ground = ((y + 18) * 3 - view.top) / view.step;
  const size = van ? .755 - .021 * approach : 1;
  const width = rect.width * size / view.step, height = rect.height * size / view.step;
  const drop = parcel ? Math.max(0, 1 - (t / .32) ** 2) * 14 + Math.max(0, 1 - t / .65) * Math.abs(Math.sin(t * 19)) * 4 : 0;
  const left = Math.round(cx - width / 2);
  const top = Math.round(ground - height - drop * zoom);

  function shadow(dx: number, dy: number, rx: number, ry: number, opacity: number, slope = 0) {
    for (let x = Math.max(0, Math.floor(cx + (dx-rx)*zoom)); x < Math.min(WIDTH,cx + (dx+rx)*zoom); x++) {
      const u = (x-cx)/zoom - dx;
      const mid = ground + (dy + slope*u)*zoom;
      for (let y = Math.max(0, Math.floor(mid-ry*zoom)); y < Math.min(HEIGHT, mid+ry*zoom); y++) {
        const f = 1 - opacity * Math.max(0, 1 - (u/rx)**2 - ((y-mid)/(ry*zoom))**2);
        const i = (y*WIDTH+x)*3;
        frame[i] *= f;
        frame[i+1] *= f;
        frame[i+2] *= f;
      }
    }
  }
  if (van) {
    shadow(0,-31,148,48,.96,.19);
    shadow(0,-25,125,24,.87,.19);
    shadow(-87,-35,26,6,.97,.19);
    shadow(56,-6,25,6,.99,.19);
    shadow(56,-7,17,4,.99,.19);
  } else {
    if (parcel) {
      shadow(-2,-7,31,9,.98,.14);
      shadow(-3,-6,25,3,.99,.14);
      shadow(-3,-8,26,6,.88,.14);
    } else {
      shadow(-8,-3,11,3,.99,.08);
      shadow(11,-9,12,4,.99,.08);
      shadow(-3,-6,24,9,.81,.11);
    }
    shadow(-9,-2,parcel ? 30 : 17,parcel ? 10 : 24,lit ? .17 : .37,-.34);
  }
  for (let y = Math.max(0,top); y < Math.min(HEIGHT,top+height); y++) {
    const row = (rect.y + Math.floor((y-top)*rect.height/height)) * atlas.van.width;
    for (let x = Math.max(0,left); x < Math.min(WIDTH,left+width); x++) {
      const src = 4 * (row + Math.floor((x-left)*rect.width/width));
      const alpha = image[src+3] / 255;
      if (!alpha) continue;
      const dst = 3 * (y*WIDTH+x);
      for (let k = 0; k < 3; k++) frame[dst+k] += (image[src+k]-frame[dst+k])*alpha;
    }
  }
}

const digits = [0x7b6f,0x2492,0x73e7,0x73cf,0x5bc9,0x79cf,0x79ef,0x7249,0x7bef,0x7bcf];
function timestamp(frame: Buffer) {
  const stamp = new Date().toISOString().slice(0,19).replace("T"," ");
  for (let j = 0; j < stamp.length; j++) {
    const ch = stamp[j];
    const glyph = ch === "-" ? 0x1c0 : ch === ":" ? 0x410 : ch === " " ? 0 : digits[Number(ch)];
    for (let p = 0; p < 15; p++) {
      if (!(glyph & (1 << (14-p)))) continue;
      const start = 3 * ((HEIGHT-23 + 2*Math.floor(p/3))*WIDTH + 14 + 9*j + 2*(p%3));
      for (let row = 0; row < 2; row++) {
        const i = start + 3*WIDTH*row;
        frame.fill(235,i,i+6);
      }
    }
  }
}

export function createSimulation(cameraId: CameraId) {
  let lastEvent: SceneEvent = "clear";
  let since = 0;
  let previous = "";
  let view: ReturnType<typeof viewport>;
  return (scene: SceneState, event: SceneEvent) => {
    const { ptz, spotlight } = scene;
    const key = [ptz.pan, ptz.tilt, ptz.zoom, spotlight].join();
    if (previous !== key) {
      const plate = cameraId === "front-driveway" ? "front" : "back";
      view = viewport(pixels(plate + (spotlight ? "-lit" : "") + ".jpg"), ptz);
      previous = key;
    }
    const now = performance.now();
    if (lastEvent !== event) {
      since = now;
      lastEvent = event;
    }
    const frame = Buffer.from(view.frame);
    composite(frame, view, event, (now-since)/1000, spotlight);
    timestamp(frame);
    return frame;
  };
}
