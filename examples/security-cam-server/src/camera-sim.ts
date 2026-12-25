import type { CameraId, SceneEvent, SceneState } from "./camera.js";

export const WIDTH = 640;
export const HEIGHT = 360;
export const FPS = 24;
const STRIDE = WIDTH * 3;

type Color = number;
type Point = [x: number, y: number];

function box(frame: Buffer, x: number, y: number, width: number, height: number, color: Color) {
  const pixel = Buffer.from([color >> 16, (color >> 8) & 255, color & 255]);
  const left = Math.max(0, x);
  const right = Math.min(WIDTH, x + width);
  for (let row = Math.max(0, y); row < Math.min(HEIGHT, y + height); row++) {
    if (right > left) frame.fill(pixel, row * STRIDE + left * 3, row * STRIDE + right * 3);
  }
}

function polygon(frame: Buffer, points: Point[], color: Color) {
  const first = Math.min(...points.map(([, y]) => y));
  const last = Math.max(...points.map(([, y]) => y));
  for (let y = first; y < last; y++) {
    const crossings = points.flatMap(([x1, y1], index) => {
      const [x2, y2] = points[(index + 1) % points.length];
      if (y < Math.min(y1, y2) || y >= Math.max(y1, y2)) return [];
      return [x1 + (x2 - x1) * (y - y1) / (y2 - y1)];
    }).sort((a, b) => a - b);
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const left = Math.round(crossings[index]);
      box(frame, left, y, Math.round(crossings[index + 1]) - left, 1, color);
    }
  }
}

function backdrop(cameraId: CameraId) {
  const frame = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    const sky = y < 195;
    const shade = Math.floor(y / 14) * 0x010101;
    box(frame, 0, y, WIDTH, 1, (sky ? 0x354b59 : 0x354639) + shade);
  }

  const driveway = cameraId === "front-driveway";
  if (driveway) {
    polygon(frame, [[202, 184], [454, 184], [638, 360], [24, 360]], 0x6a7070);
    polygon(frame, [[238, 184], [430, 184], [569, 360], [79, 360]], 0x555d5e);
    box(frame, 126, 95, 357, 112, 0x9e8f79);
    polygon(frame, [[100, 98], [178, 41], [444, 41], [510, 98]], 0x333a40);
    polygon(frame, [[115, 96], [181, 47], [441, 47], [501, 96]], 0x48545a);
    box(frame, 147, 116, 213, 89, 0x333e43);
    box(frame, 154, 123, 199, 82, 0x626e72);
    for (let y = 130; y < 205; y += 9) box(frame, 154, y, 199, 2, 0x465257);
    box(frame, 385, 115, 41, 90, 0x584439);
    box(frame, 391, 121, 29, 22, 0x809ca0);
    box(frame, 414, 161, 4, 4, 0xeeca80);
    box(frame, 437, 124, 30, 23, 0x453e38);
    box(frame, 440, 127, 24, 17, 0x6f878e);
  } else {
    polygon(frame, [[228, 192], [460, 192], [591, 360], [76, 360]], 0x777568);
    for (let y = 213; y < 360; y += 23) {
      const delta = y - 192;
      box(frame, Math.round(228 - delta * .9), y, Math.round(232 + delta * 1.67), 2, 0x595950);
    }
    box(frame, 70, 95, 487, 102, 0x574a3d);
    for (let x = 74; x < 557; x += 14) box(frame, x, 103, 11, 91, 0x896f5a);
    box(frame, 70, 108, 487, 5, 0x9d8366);
    box(frame, 362, 100, 92, 97, 0x504238);
    for (let x = 366; x < 451; x += 14) box(frame, x, 103, 11, 90, 0x77604d);
    box(frame, 425, 152, 15, 4, 0xc8ab75);
    box(frame, 159, 218, 50, 6, 0x564739);
    box(frame, 164, 224, 40, 27, 0x795d43);
    box(frame, 172, 203, 24, 15, 0x376353);
  }

  for (const x of [26, 533, 595]) {
    const y = x === 533 ? 139 : 154;
    box(frame, x + 12, y, 7, 93, 0x2c2a25);
    foliage(frame, x + 15, y - 4, 40, 52, 2_600);
  }
  if (driveway) for (const x of [452, 476]) foliage(frame, x, 200, 17, 13, 700);
  else for (const x of [120, 250, 500]) foliage(frame, x, 194, 26, 15, 900);
  texture(frame);
  return frame;
}

/** Leaves, lighter towards the camera's lamp. */
function foliage(frame: Buffer, x: number, y: number, width: number, height: number, count: number) {
  for (let index = 0; index < count; index++) {
    const angle = Math.random() * Math.PI * 2;
    const far = Math.sqrt(Math.random()) * (0.8 + 0.25 * Math.sin(angle * 5 + x));
    const light = Math.round(34 + 52 * index / count * (0.5 + Math.random() * 0.5) - 14 * Math.sin(angle) * far);
    box(frame, Math.round(x + Math.cos(angle) * far * width), Math.round(y + Math.sin(angle) * far * height), 2 + index % 2, 2,
      light << 16 | Math.round(light * 1.15) << 8 | light);
  }
}

/** Rough surfaces, and the light of the camera's own lamp, which fades with distance. */
function texture(frame: Buffer) {
  const coarse = Float32Array.from({ length: 81 * 46 }, Math.random);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const [u, v] = [x % 8 / 8, y % 8 / 8];
      const at = (y >> 3) * 81 + (x >> 3);
      const stain = (coarse[at] * (1 - u) + coarse[at + 1] * u) * (1 - v) + (coarse[at + 81] * (1 - u) + coarse[at + 82] * u) * v;
      const sky = y < 94;
      const rough = sky ? 1 : 0.8 + 0.16 * stain + 0.2 * Math.random() * Math.min(1, y / HEIGHT + 0.2);
      const lamp = 1.25 - 0.7 * Math.min(1, ((x - WIDTH / 2) / 400) ** 2 + ((y - 235) / 270) ** 2);
      for (let part = 0; part < 3; part++) {
        const place = y * STRIDE + x * 3 + part;
        frame[place] = Math.min(255, frame[place] * rough * lamp * (sky ? 0.8 : 1));
      }
    }
  }
}

function ellipse(frame: Buffer, x: number, y: number, width: number, height: number, color: Color) {
  for (let row = -height; row <= height; row++) {
    const half = Math.round(width * Math.sqrt(1 - (row / height) ** 2));
    box(frame, x - half, y + row, half * 2 + 1, 1, color);
  }
}

function drawPerson(frame: Buffer, x: number, t: number) {
  const step = Math.round(Math.sin(t * 7) * 5);
  ellipse(frame, x, 262, 20, 3, 0x3c4143);
  polygon(frame, [[x - 8, 230], [x, 230], [x - 1 - step, 260], [x - 7 - step, 260]], 0x2b3034);
  polygon(frame, [[x, 230], [x + 8, 230], [x + 7 + step, 260], [x + 1 + step, 260]], 0x363c41);
  polygon(frame, [[x - 9, 201], [x + 9, 201], [x + 12, 209], [x + 10, 236], [x - 10, 236], [x - 12, 209]], 0x8d8371);
  polygon(frame, [[x - 12, 207], [x - 8, 205], [x - 9 + step, 230], [x - 14 + step, 229]], 0x746c5d);
  polygon(frame, [[x + 8, 205], [x + 12, 207], [x + 14 - step, 229], [x + 9 - step, 230]], 0x9c9180);
  box(frame, x - 3, 197, 6, 6, 0x8f7d6c);
  ellipse(frame, x, 192, 6, 7, 0xae9a86);
  polygon(frame, [[x - 7, 190], [x - 5, 184], [x + 5, 184], [x + 7, 190]], 0x33373a);
}

function drawVan(frame: Buffer, x: number) {
  ellipse(frame, x + 76, 289, 88, 6, 0x3a3f41);
  polygon(frame, [[x + 2, 207], [x + 8, 203], [x + 100, 203], [x + 112, 208], [x + 131, 238], [x + 148, 244], [x + 152, 252], [x + 152, 280], [x, 280]], 0xb9bdb9);
  polygon(frame, [[x, 262], [x + 152, 262], [x + 152, 280], [x, 280]], 0x8b908d);
  polygon(frame, [[x + 104, 212], [x + 110, 212], [x + 127, 238], [x + 104, 238]], 0x2b3236);
  box(frame, x + 82, 212, 18, 26, 0x343b3f);
  for (const seam of [x + 48, x + 80, x + 102]) box(frame, seam, 208, 1, 70, 0x848986);
  box(frame, x + 88, 246, 8, 2, 0x707572);
  box(frame, x + 145, 252, 7, 7, 0xf4efdf);
  box(frame, x, 246, 3, 12, 0x7a4a44);
  for (const wheel of [x + 30, x + 122]) {
    ellipse(frame, wheel, 278, 14, 13, 0x4d5250);
    ellipse(frame, wheel, 280, 11, 11, 0x1b1f21);
    ellipse(frame, wheel, 280, 5, 5, 0x767b79);
  }
}

export function createSimulation(cameraId: CameraId) {
  const background = backdrop(cameraId);
  const startedAt = performance.now();
  let lastEvent: SceneEvent = "clear";
  let eventStartedAt = startedAt;

  return (scene: SceneState, event: SceneEvent) => {
    const now = performance.now();
    const t = (now - startedAt) / 1000;
    const frame = Buffer.from(background);
    if (event !== lastEvent) {
      lastEvent = event;
      eventStartedAt = now;
    }
    const elapsed = (now - eventStartedAt) / 1000;
    switch (event) {
      case "person_at_door":
        drawPerson(frame, Math.round(310 + Math.min(elapsed / 3, 1) * 74 + Math.sin(t * 2) * 2), t);
        break;
      case "delivery_van":
        drawVan(frame, Math.round(598 - Math.min(elapsed / 4, 1) * 333));
        break;
      case "package_left":
        ellipse(frame, 402, 219, 19, 3, 0x2c3032);
        box(frame, 387, 200, 22, 19, 0x9a8263);
        polygon(frame, [[409, 200], [417, 196], [417, 214], [409, 219]], 0x6f5d47);
        polygon(frame, [[387, 200], [395, 196], [417, 196], [409, 200]], 0xb9a07f);
        box(frame, 396, 200, 4, 19, 0xb8aa92);
        break;
      case "motion_alert":
        drawPerson(frame, Math.round(155 + 70 * Math.sin(elapsed * 1.5)), t);
        break;
    }
    const { pan, tilt, zoom } = scene.ptz;
    if (pan === 0 && tilt === 0 && zoom === 1 && !scene.spotlight) return frame;

    // Reserve crop space for panning and tilting at the widest zoom.
    const scale = Math.max(pan || tilt ? 1.2 : 1, zoom);
    const width = WIDTH / scale;
    const height = HEIGHT / scale;
    const left = (WIDTH - width) * (0.5 + pan / 200);
    const top = (HEIGHT - height) * (0.5 + tilt / 200);
    const view = Buffer.allocUnsafe(frame.length);
    const columns = Array.from({ length: WIDTH }, (_, x) => 3 * Math.floor(left + x / scale));
    for (let y = 0; y < HEIGHT; y++) {
      const row = Math.floor(top + y / scale) * STRIDE;
      for (let x = 0; x < WIDTH; x++) {
        const input = row + columns[x];
        const output = y * STRIDE + x * 3;
        const light = scene.spotlight
          ? Math.max(0, 1 - ((x - WIDTH / 2) / 220) ** 2 - ((y - HEIGHT / 2) / 145) ** 2)
          : 0;
        view[output] = Math.min(255, frame[input] + light * 96);
        view[output + 1] = Math.min(255, frame[input + 1] + light * 80);
        view[output + 2] = Math.min(255, frame[input + 2] + light * 42);
      }
    }
    return view;
  };
}
