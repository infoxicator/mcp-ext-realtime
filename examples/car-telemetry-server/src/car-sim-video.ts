/**
 * Pure-Node RGB24 renderer for the live car cockpit & windscreen video stream (640x360).
 * Shows the dusk road ahead at the car's real speed, visible steam when overheating,
 * and live speedometer, tachometer, coolant, pedal bars, and Check Engine lamp.
 *
 * Intentionally omits the gear (OBD-II does not report it) and never reveals the hidden fault.
 */

import type { RoadObject } from "./road-scenery.js";
import { roadSprite, type RoadSprite } from "./road-sprites.js";

export const WIDTH = 640;
export const HEIGHT = 360;
export const FPS = 15;

const STRIDE = WIDTH * 3;
const WINDSCREEN_H = 232;
const ROAD_M = 7;
const HALF = ROAD_M / 2;
const EYE_M = 1.3;
const MIDDLE = -HALF / 2;

export interface CarVideoFrameState {
  speed: number;
  rpm: number;
  throttle: number;
  brake: number;
  load: number;
  coolant: number;
  distance: number;
  grade: number;
  running: boolean;
  codes: readonly string[];
  misfireFlash: number;
  second: number;
  roadObjects: RoadObject[];
}

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const bend = (m: number) => 11 * Math.sin(m / 210) + 5 * Math.sin(m / 83);
const mixChannel = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
const mixRgb = (a: readonly [number, number, number], b: readonly [number, number, number], t: number): [number, number, number] => [
  mixChannel(a[0], b[0], t),
  mixChannel(a[1], b[1], t),
  mixChannel(a[2], b[2], t),
];
const haze = (z: number) => 1 - Math.exp(-z / 150);
const beam = (z: number) => clamp((z - 2) / 7) * Math.exp(-Math.max(0, z - 13) / 26);

// 5x7 uppercase + digit + symbol bitmap font for crisp instrument labels.
const FONT: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ",": ["00000", "00000", "00000", "00000", "00100", "00100", "01000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function setPixel(buf: Buffer, x: number, y: number, r: number, g: number, b: number) {
  if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) return;
  const i = y * STRIDE + x * 3;
  buf[i] = r;
  buf[i + 1] = g;
  buf[i + 2] = b;
}

function blendPixel(buf: Buffer, x: number, y: number, r: number, g: number, b: number, a: number) {
  if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT || a <= 0) return;
  const i = y * STRIDE + x * 3;
  if (a >= 1) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    return;
  }
  const inv = 1 - a;
  buf[i] = (buf[i] * inv + r * a) | 0;
  buf[i + 1] = (buf[i + 1] * inv + g * a) | 0;
  buf[i + 2] = (buf[i + 2] * inv + b * a) | 0;
}

function fillRect(buf: Buffer, x: number, y: number, w: number, h: number, r: number, g: number, b: number, maxY = HEIGHT) {
  const x0 = Math.max(0, x | 0);
  const x1 = Math.min(WIDTH, (x + w) | 0);
  const y0 = Math.max(0, y | 0);
  const y1 = Math.min(maxY, (y + h) | 0);
  if (x1 <= x0 || y1 <= y0) return;
  const px = Buffer.from([r, g, b]);
  for (let row = y0; row < y1; row++) {
    buf.fill(px, row * STRIDE + x0 * 3, row * STRIDE + x1 * 3);
  }
}

function fillQuad(
  buf: Buffer,
  x0l: number, x0r: number, y0: number,
  x1l: number, x1r: number, y1: number,
  r: number, g: number, b: number,
  maxY = WINDSCREEN_H,
) {
  const top = Math.max(0, Math.ceil(Math.min(y0, y1)));
  const bot = Math.min(maxY, Math.ceil(Math.max(y0, y1)));
  const dy = y1 - y0;
  if (bot <= top || Math.abs(dy) < 0.001) return;
  const px = Buffer.from([r, g, b]);
  for (let y = top; y < bot; y++) {
    const t = (y - y0) / dy;
    const xl = Math.max(0, Math.round(x0l + (x1l - x0l) * t));
    const xr = Math.min(WIDTH, Math.round(x0r + (x1r - x0r) * t));
    if (xr > xl) buf.fill(px, y * STRIDE + xl * 3, y * STRIDE + xr * 3);
  }
}

function drawCircleFilled(buf: Buffer, cx: number, cy: number, radius: number, r: number, g: number, b: number, alpha = 1, maxY = HEIGHT) {
  const r2 = radius * radius;
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(maxY - 1, Math.ceil(cy + radius));
  const px = alpha >= 1 ? Buffer.from([r, g, b]) : null;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dx = Math.sqrt(Math.max(0, r2 - dy * dy));
    const x0 = Math.max(0, Math.round(cx - dx));
    const x1 = Math.min(WIDTH - 1, Math.round(cx + dx));
    if (px) {
      if (x1 >= x0) buf.fill(px, y * STRIDE + x0 * 3, y * STRIDE + (x1 + 1) * 3);
    } else {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, dy) / radius;
        blendPixel(buf, x, y, r, g, b, alpha * (1 - d * d));
      }
    }
  }
}

function drawLine(buf: Buffer, x0: number, y0: number, x1: number, y1: number, thickness: number, r: number, g: number, b: number) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  const rad = Math.max(0, (thickness - 1) / 2);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = Math.round(x0 + (x1 - x0) * t);
    const y = Math.round(y0 + (y1 - y0) * t);
    if (rad <= 0.5) setPixel(buf, x, y, r, g, b);
    else fillRect(buf, x - rad, y - rad, thickness, thickness, r, g, b);
  }
}

function drawText(buf: Buffer, text: string, x: number, y: number, scale: number, r: number, g: number, b: number) {
  const upper = text.toUpperCase();
  let cursor = x | 0;
  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT[upper[i]!] ?? FONT[" "]!;
    for (let row = 0; row < 7; row++) {
      const line = glyph[row]!;
      for (let col = 0; col < 5; col++) {
        if (line[col] === "1") fillRect(buf, cursor + col * scale, (y | 0) + row * scale, scale, scale, r, g, b);
      }
    }
    cursor += 6 * scale;
  }
}

function drawRoadSprite(buf: Buffer, sprite: RoadSprite, x: number, y: number, scale: number, fog: number) {
  const width = sprite.metresWide * scale;
  const height = sprite.metresTall * scale;
  const left = x - width / 2;
  const top = y - height;
  for (let row = Math.max(0, Math.ceil(top)); row < Math.min(WINDSCREEN_H, y); row++) {
    const sourceRow = Math.floor((row - top) * sprite.height / height) * sprite.width;
    for (let col = Math.max(0, Math.ceil(left)); col < Math.min(WIDTH, left + width); col++) {
      const i = (sourceRow + Math.floor((col - left) * sprite.width / width)) * 4;
      if (!sprite.pixels[i + 3]) continue;
      const r = mixChannel(sprite.pixels[i], FOG[0], fog);
      const g = mixChannel(sprite.pixels[i + 1], FOG[1], fog);
      const b = mixChannel(sprite.pixels[i + 2], FOG[2], fog);
      setPixel(buf, col, row, r, g, b);
    }
  }
}

function drawDial(
  buf: Buffer,
  cx: number,
  cy: number,
  radius: number,
  value: number,
  max: number,
  redline: number | null,
  unit: string,
  displayText: string,
  ticks: number,
) {
  // Bezel & face
  drawCircleFilled(buf, cx, cy, radius + 3, 46, 56, 70);
  drawCircleFilled(buf, cx, cy, radius, 16, 21, 29);

  // Sweep from 135 deg to 405 deg (270 deg total)
  const start = (135 * Math.PI) / 180;
  const sweep = (270 * Math.PI) / 180;

  // Redline arc if any
  if (redline !== null) {
    for (let deg = 0; deg <= 40; deg++) {
      const frac = redline / max + (1 - redline / max) * (deg / 40);
      const ang = start + sweep * frac;
      const x0 = cx + Math.cos(ang) * (radius - 7);
      const y0 = cy + Math.sin(ang) * (radius - 7);
      const x1 = cx + Math.cos(ang) * (radius - 2);
      const y1 = cy + Math.sin(ang) * (radius - 2);
      drawLine(buf, x0, y0, x1, y1, 2, 224, 62, 62);
    }
  }

  // Tick marks
  for (let i = 0; i <= ticks; i++) {
    const frac = i / ticks;
    const ang = start + sweep * frac;
    const inner = radius - 9;
    const outer = radius - 2;
    const isRed = redline !== null && frac * max >= redline;
    drawLine(
      buf,
      cx + Math.cos(ang) * inner,
      cy + Math.sin(ang) * inner,
      cx + Math.cos(ang) * outer,
      cy + Math.sin(ang) * outer,
      2,
      isRed ? 240 : 175,
      isRed ? 80 : 192,
      isRed ? 80 : 210,
    );
  }

  // Needle
  const frac = clamp(value / max, 0, 1.03);
  const ang = start + sweep * frac;
  drawLine(
    buf,
    cx - Math.cos(ang) * 8,
    cy - Math.sin(ang) * 8,
    cx + Math.cos(ang) * (radius - 11),
    cy + Math.sin(ang) * (radius - 11),
    2,
    255, 118, 56,
  );
  drawCircleFilled(buf, cx, cy, 5, 220, 228, 238);

  // Digital value & unit inside lower dial
  const labelW = displayText.length * 6;
  drawText(buf, displayText, cx - labelW / 2, cy + 16, 1, 238, 244, 250);
  const unitW = unit.length * 6;
  drawText(buf, unit, cx - unitW / 2, cy + 27, 1, 134, 152, 174);
}

function drawBar(buf: Buffer, x: number, y: number, w: number, h: number, label: string, frac: number, r: number, g: number, b: number, rightText: string) {
  drawText(buf, label, x, y, 1, 156, 174, 196);
  drawText(buf, rightText, x + w - rightText.length * 6, y, 1, 226, 236, 246);
  const barY = y + 10;
  fillRect(buf, x, barY, w, h, 26, 33, 44);
  const fillW = Math.round(clamp(frac) * w);
  if (fillW > 0) fillRect(buf, x, barY, fillW, h, r, g, b);
}

const FOG: readonly [number, number, number] = [58, 72, 88];
const SLICES: number[] = [];
for (let z = 1.6; z < 220; z += Math.max(0.7, z * 0.08)) SLICES.push(z);

/** Stateful renderer that interpolates road motion and oncoming traffic between 20 Hz ticks. */
export class CarVideoRenderer {
  private readonly frame = Buffer.alloc(WIDTH * HEIGHT * 3);
  private oncoming = 240;
  private lastAt = performance.now();

  render(state: CarVideoFrameState): Buffer {
    const now = performance.now();
    const dt = Math.min(0.2, Math.max(0, (now - this.lastAt) / 1_000));
    this.lastAt = now;

    const speedMs = state.speed / 3.6;
    this.oncoming -= (speedMs + 19) * dt;
    if (this.oncoming < 1) this.oncoming = 220 + ((state.distance * 13) % 260);

    const buf = this.frame;
    const distance = state.distance;
    const light = state.running ? 1 : 0.18;
    const shakeY = (state.speed > 3 ? Math.sin(distance * 0.9) * 1.1 : 0) + (state.misfireFlash > 0 ? Math.sin(now * 0.08) * 2.5 : 0);
    const horizon = Math.round(WINDSCREEN_H * (0.47 - state.grade * 1.5 + (state.brake > 0.1 ? 0.015 : 0)) + shakeY);
    const focal = 340;
    const heading = (bend(distance + 14) - bend(distance)) / 14;

    const project = (x: number, y: number, z: number): [number, number] => [
      WIDTH / 2 + (x + bend(distance + z) - bend(distance) - heading * z) * focal / z,
      horizon + (EYE_M - y) * focal / z,
    ];

    // 1. Dusk sky gradient
    for (let y = 0; y < Math.min(WINDSCREEN_H, horizon + 1); y++) {
      const t = y / Math.max(1, horizon);
      const col = t < 0.55
        ? mixRgb([11, 19, 34], [48, 66, 92], t / 0.55)
        : mixRgb([48, 66, 92], [190, 144, 110], (t - 0.55) / 0.45);
      fillRect(buf, 0, y, WIDTH, 1, col[0], col[1], col[2], WINDSCREEN_H);
    }

    // 2. Distant dark hills silhouette
    for (let x = 0; x < WIDTH; x += 2) {
      const p = (x - WIDTH / 2 + heading * WIDTH * 0.6) * 0.006 + 12;
      const hillH = Math.round(14 + 13 * Math.sin(p) + 7 * Math.sin(p * 2.3 + 1.1));
      const top = Math.max(0, horizon - hillH);
      fillRect(buf, x, top, 2, horizon - top + 1, 34, 46, 58, WINDSCREEN_H);
    }

    // 3. Dusk ground gradient
    for (let y = Math.max(0, horizon); y < WINDSCREEN_H; y++) {
      const t = (y - horizon) / Math.max(1, WINDSCREEN_H - horizon);
      const col = mixRgb(FOG, [9, 13, 16], clamp(t ** 0.55));
      fillRect(buf, 0, y, WIDTH, 1, col[0], col[1], col[2], WINDSCREEN_H);
    }

    // 4. Road & verge perspective strips
    for (let i = SLICES.length - 2; i >= 0; i--) {
      const near = SLICES[i]!;
      const far = SLICES[i + 1]!;
      const z = (near + far) / 2;
      const lit = beam(z) * light;
      const cov = haze(z);

      const [vl0, y0] = project(MIDDLE - HALF - 1.4, 0, near);
      const [vr0] = project(MIDDLE + HALF + 1.4, 0, near);
      const [vl1, y1] = project(MIDDLE - HALF - 1.4, 0, far);
      const [vr1] = project(MIDDLE + HALF + 1.4, 0, far);
      const verge = mixRgb(mixRgb([18, 24, 22], [82, 82, 68], lit * 0.75), FOG, cov);
      fillQuad(buf, vl0, vr0, y0, vl1, vr1, y1, verge[0], verge[1], verge[2]);

      const [rl0] = project(MIDDLE - HALF, 0, near);
      const [rr0] = project(MIDDLE + HALF, 0, near);
      const [rl1] = project(MIDDLE - HALF, 0, far);
      const [rr1] = project(MIDDLE + HALF, 0, far);
      const asphalt = mixRgb(mixRgb([24, 28, 34], [110, 110, 106], lit * 0.85), FOG, cov);
      fillQuad(buf, rl0, rr0, y0, rl1, rr1, y1, asphalt[0], asphalt[1], asphalt[2]);

      // Road edge paint
      const paint = mixRgb(mixRgb([88, 94, 100], [244, 238, 220], clamp(light * (beam(z) * 1.15 + 0.2))), FOG, cov * 0.85);
      for (const side of [-1, 1]) {
        const e = MIDDLE + side * (HALF - 0.25);
        const [el0] = project(e - 0.08, 0, near);
        const [er0] = project(e + 0.08, 0, near);
        const [el1] = project(e - 0.08, 0, far);
        const [er1] = project(e + 0.08, 0, far);
        fillQuad(buf, el0, er0, y0, el1, er1, y1, paint[0], paint[1], paint[2]);
      }

      // Dashed centre line
      const seg = (((distance + z) % 12) + 12) % 12;
      if (seg < 4.2) {
        const [cl0] = project(MIDDLE - 0.08, 0, near);
        const [cr0] = project(MIDDLE + 0.08, 0, near);
        const [cl1] = project(MIDDLE - 0.08, 0, far);
        const [cr1] = project(MIDDLE + 0.08, 0, far);
        fillQuad(buf, cl0, cr0, y0, cl1, cr1, y1, paint[0], paint[1], paint[2]);
      }
    }

    // 5. Roadside reflector posts
    const postSpacing = 24;
    for (let place = Math.floor((distance + 150) / postSpacing) * postSpacing; place > distance + 2; place -= postSpacing) {
      const z = place - distance;
      const back = light * clamp(z / 8) * Math.exp(-z / 85);
      for (const side of [-1, 1]) {
        const [px, fy] = project(MIDDLE + side * (HALF + 0.8), 0, z);
        const [, ty] = project(MIDDLE + side * (HALF + 0.8), 0.95, z);
        const w = Math.max(1, Math.round(0.14 * focal / z));
        const h = Math.max(2, Math.round(fy - ty));
        const postCol = mixRgb(mixRgb([48, 54, 62], [218, 218, 210], beam(z) * light), FOG, haze(z));
        fillRect(buf, px - w / 2, ty, w, h, postCol[0], postCol[1], postCol[2], WINDSCREEN_H);
        const refCol = side > 0 ? [255, 146, 62] as const : [235, 242, 255] as const;
        if (back > 0.15) drawCircleFilled(buf, px, ty + h * 0.22, Math.max(2, 2 + 0.35 * focal / z), refCol[0], refCol[1], refCol[2], clamp(back * 0.7), WINDSCREEN_H);
      }
    }

    // 6. Oncoming car headlights
    if (this.oncoming > 3 && this.oncoming < 190) {
      const oz = this.oncoming;
      const ox = MIDDLE - HALF / 2;
      const sz = focal / oz;
      const [mx, my] = project(ox, 0.65, oz);
      if (oz < 55) {
        const [, ry] = project(ox, 1.4, oz);
        const [, by] = project(ox, 0.12, oz);
        fillRect(buf, mx - 0.85 * sz, ry, 1.7 * sz, by - ry, 12, 16, 24, WINDSCREEN_H);
      }
      const glowA = clamp(1.1 - oz / 190);
      for (const side of [-0.62, 0.62]) {
        const lx = mx + side * sz;
        drawCircleFilled(buf, lx, my, 4 + 1.1 * sz, 255, 238, 206, 0.55 * glowA, WINDSCREEN_H);
        drawCircleFilled(buf, lx, my, Math.max(1.5, 0.2 * sz), 255, 252, 244, 0.95, WINDSCREEN_H);
      }
    }

    for (const object of state.roadObjects) {
      const [x, y] = project(object.x, 0, object.z);
      drawRoadSprite(buf, roadSprite(object), x, y, focal / object.z, haze(object.z) * 0.65);
    }

    // 7. Curved bonnet/hood at bottom of windscreen
    for (let x = 0; x < WIDTH; x++) {
      const nx = (x / WIDTH - 0.5) * 2;
      const hoodTop = Math.round(WINDSCREEN_H - 22 + nx * nx * 13 + (state.speed > 2 ? Math.sin(distance * 2.1) * 0.7 : 0));
      fillRect(buf, x, hoodTop, 1, WINDSCREEN_H - hoodTop, 22, 28, 36, WINDSCREEN_H);
      if (hoodTop < WINDSCREEN_H) setPixel(buf, x, hoodTop, 56, 70, 86);
    }

    // 8. Visible steam plumes rising from under the hood when overheating (>= 103 C)
    if (state.coolant >= 103) {
      const intensity = clamp((state.coolant - 103) / 14, 0.2, 1);
      for (let puff = 0; puff < 14; puff++) {
        const phase = (state.second * 0.65 + puff * 0.17) % 1;
        const px = WIDTH * (0.28 + ((puff * 37) % 44) / 100) + Math.sin(phase * 6 + puff) * (12 + phase * 18);
        const py = WINDSCREEN_H - 18 - phase * 135;
        const rad = 14 + phase * 34;
        drawCircleFilled(buf, px, py, rad, 215, 224, 232, intensity * (1 - phase) * 0.55, WINDSCREEN_H);
      }
    }

    // 9. Dashboard bezel & instruments
    fillRect(buf, 0, WINDSCREEN_H, WIDTH, 2, 66, 80, 98);
    fillRect(buf, 0, WINDSCREEN_H + 2, WIDTH, HEIGHT - WINDSCREEN_H - 2, 11, 15, 22);

    drawDial(buf, 92, 297, 50, state.speed, 160, null, "KM/H", `${Math.round(state.speed)}`, 8);
    drawDial(buf, 220, 297, 50, state.rpm, 6000, 5600, "RPM", `${Math.round(state.rpm)}`, 6);

    // Right status & telemetry panel
    const px = 294;
    const pw = 330;

    // Top status pill
    const statusText = !state.running ? "ENGINE OFF" : state.speed < 2 ? "IDLING" : "DRIVING";
    const statusBg: readonly [number, number, number] = !state.running ? [52, 60, 74] : state.speed < 2 ? [24, 92, 110] : [22, 112, 68];
    fillRect(buf, px, 244, 112, 20, statusBg[0], statusBg[1], statusBg[2]);
    drawText(buf, statusText, px + 8, 250, 1, 240, 248, 255);

    // Check Engine Light / OBD Codes badge
    const celLit = state.codes.length > 0;
    const celText = celLit ? `MIL: ${state.codes.join(",")}` : "ENGINE LIGHT: OFF";
    const celBg: readonly [number, number, number] = celLit ? [196, 112, 14] : [26, 33, 44];
    fillRect(buf, px + 120, 244, pw - 120, 20, celBg[0], celBg[1], celBg[2]);
    drawText(buf, celText.slice(0, 28), px + 128, 250, 1, celLit ? 255 : 140, celLit ? 248 : 156, celLit ? 220 : 176);

    // Overheat banner or live coolant bar
    const hot = state.coolant >= 103;
    drawBar(
      buf, px, 272, pw, 9,
      hot ? "COOLANT OVERHEATING!" : "COOLANT",
      clamp((state.coolant - 50) / 75),
      hot ? 236 : 56, hot ? 58 : 168, hot ? 58 : 226,
      `${Math.round(state.coolant)} C`,
    );

    // Throttle, Brake, and Engine Load bars
    drawBar(buf, px, 297, 158, 8, "THROTTLE", state.throttle / 100, 62, 196, 122, `${Math.round(state.throttle)}%`);
    drawBar(buf, px + 172, 297, 158, 8, "BRAKE", state.brake, 232, 74, 74, `${Math.round(state.brake * 100)}%`);
    drawBar(
      buf, px, 323, pw, 8,
      state.misfireFlash > 0 ? "ENGINE LOAD (SHUDDER)" : "ENGINE LOAD",
      state.load / 100,
      state.misfireFlash > 0 ? 245 : 238, state.misfireFlash > 0 ? 158 : 182, 54,
      `${Math.round(state.load)}%`,
    );

    return buf;
  }
}
