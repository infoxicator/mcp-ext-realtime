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
    box(frame, x + 12, y, 9, 93, 0x423e35);
    polygon(frame, [[x - 24, y + 32], [x - 16, y - 28], [x + 11, y - 55], [x + 39, y - 43], [x + 57, y + 24], [x + 22, y + 58]], 0x253c33);
    polygon(frame, [[x - 20, y + 7], [x - 12, y - 25], [x + 11, y - 50], [x + 30, y - 39], [x + 24, y + 10]], 0x365346);
  }
  return frame;
}

function drawPerson(frame: Buffer, x: number, t: number) {
  const step = Math.round(Math.sin(t * 8) * 5);
  polygon(frame, [[x - 20, 257], [x + 20, 257], [x + 35, 264], [x - 35, 264]], 0x41494a);
  box(frame, x - 9, 235, 8, 24 - step, 0x283236);
  box(frame, x + 2, 235, 8, 24 + step, 0x24303a);
  box(frame, x - 11, 209, 22, 30, 0xd39c44);
  box(frame, x - 15, 211, 5, 21, 0x947037);
  box(frame, x + 10, 212, 6, 21, 0x947037);
  box(frame, x - 6, 195, 13, 14, 0xc28e68);
  box(frame, x - 8, 194, 16, 5, 0x3a3432);
}

function drawVan(frame: Buffer, x: number) {
  polygon(frame, [[x - 7, 280], [x + 152, 280], [x + 166, 293], [x - 19, 293]], 0x252e30);
  polygon(frame, [[x, 223], [x + 105, 223], [x + 133, 244], [x + 150, 249], [x + 150, 281], [x, 281]], 0xd4dbd5);
  box(frame, x + 4, 262, 142, 8, 0x40645e);
  box(frame, x + 12, 235, 66, 16, 0xaebeb5);
  polygon(frame, [[x + 103, 231], [x + 109, 231], [x + 127, 247], [x + 103, 247]], 0x526a70);
  box(frame, x + 142, 253, 8, 6, 0xf2df9c);
  for (const wheel of [x + 27, x + 118]) {
    box(frame, wheel - 9, 274, 18, 17, 0x253239);
    box(frame, wheel - 4, 279, 8, 7, 0x7b8b89);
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
    // Movement along the tree line keeps the scene active between injected events.
    for (let index = 0; index < 12; index++) {
      const x = Math.round(488 + (index * 13 + t * (9 + index % 4)) % 133);
      const y = Math.round(156 + index * 9 + 5 * Math.sin(t + index));
      box(frame, x, y, 3, 2, index % 2 ? 0x698166 : 0x526e58);
    }
    switch (event) {
      case "person_at_door":
        drawPerson(frame, Math.round(310 + Math.min(elapsed / 3, 1) * 74 + Math.sin(t * 2) * 2), t);
        break;
      case "delivery_van":
        drawVan(frame, Math.round(598 - Math.min(elapsed / 4, 1) * 333));
        break;
      case "package_left":
        box(frame, 385, 208, 28, 20, 0xb5854e);
        box(frame, 389, 207, 23, 4, 0xcfa471);
        box(frame, 401, 208, 4, 14, 0xe5ca91);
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
