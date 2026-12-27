import type { Cockpit } from "./protocol.js";
import { RoadScenery, type RoadObject } from "./road-scenery.js";
import { roadSprite, type RoadSprite } from "./road-sprites.js";
import { conifers, hash, type Sprite } from "./trees.js";

/**
 * What the driver sees through the windscreen: a country road at nightfall, lit by the car's own lamps.
 * Everything is placed by the distance driven, so it moves exactly as fast as the car. Drawn here, because the sandbox loads nothing.
 */

interface Scene {
  distance: number;
  speed: number;
  grade: number;
  braking: boolean;
  lamps: boolean;
  oncoming: number;
  roadObjects: RoadObject[];
}

const cutouts = new WeakMap<RoadSprite, HTMLCanvasElement>();

function cutout(sprite: RoadSprite): HTMLCanvasElement {
  const cached = cutouts.get(sprite);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = sprite.width;
  canvas.height = sprite.height;
  canvas.getContext("2d")!.putImageData(new ImageData(sprite.pixels, sprite.width, sprite.height), 0, 0);
  cutouts.set(sprite, canvas);
  return canvas;
}

const ROAD_M = 7;
const HALF = ROAD_M / 2;
const EYE_M = 1.3;
const FAR_M = 320;
/** We drive in the right lane, so the middle of the road is to our left. */
const MIDDLE = -HALF / 2;
const TAU = Math.PI * 2;

type Colour = readonly [number, number, number];
const FOG: Colour = [58, 72, 88];
const mix = (a: Colour, b: Colour, amount: number): Colour => [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount];
const css = ([r, g, b]: Colour, alpha = 1) => `rgba(${r | 0},${g | 0},${b | 0},${alpha})`;
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The road bends gently. Only for looks: nobody has to steer. */
const bend = (metre: number) => 11 * Math.sin(metre / 210) + 5 * Math.sin(metre / 83);
const smooth = (value: number, seed: number) => {
  const cell = Math.floor(value);
  const part = value - cell;
  const ease = part * part * (3 - 2 * part);
  return hash(cell + seed * 57.3) * (1 - ease) + hash(cell + 1 + seed * 57.3) * ease;
};
const ridge = (value: number, seed: number) => smooth(value, seed) * 0.55 + smooth(value * 2.3, seed + 1) * 0.27 + smooth(value * 5.1, seed + 2) * 0.12 + smooth(value * 12, seed + 3) * 0.06;

/** How much of the far haze covers something at this distance. */
const haze = (z: number) => 1 - Math.exp(-z / 150);
/** Dipped beams: nothing right under the car, brightest at about 14 m, gone at about 80 m. */
const beam = (z: number) => clamp((z - 2) / 7) * Math.exp(-Math.max(0, z - 13) / 24);

let grains: HTMLCanvasElement | undefined;
/** Light and dark specks: small stones in the asphalt, and blades in the grass. */
function grain(): HTMLCanvasElement {
  if (grains) return grains;
  grains = document.createElement("canvas");
  grains.width = grains.height = 512;
  const context = grains.getContext("2d")!;
  const image = context.createImageData(512, 512);
  for (let index = 0; index < 512 * 512; index++) {
    const value = (Math.random() + Math.random() + Math.random()) / 3 - 0.5;
    const tone = value > 0 ? 210 : 0;
    image.data.set([tone, tone, tone, Math.min(255, Math.abs(value) * 520)], index * 4);
  }
  context.putImageData(image, 0, 0);
  return grains;
}

let clouds: HTMLCanvasElement | undefined;
function cloudBands(): HTMLCanvasElement {
  if (clouds) return clouds;
  clouds = document.createElement("canvas");
  clouds.width = 384;
  clouds.height = 128;
  const context = clouds.getContext("2d")!;
  const image = context.createImageData(384, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 384; x++) {
      // Stretched sideways, as clouds near the horizon are. Wraps around, because it turns with the bends.
      const angle = x / 384 * TAU;
      const [u, v] = [Math.cos(angle) * 5 + 20, Math.sin(angle) * 5 + 20];
      const low = y / 128;
      const cover = smooth(u + y * 0.16, 4) * 0.4 + smooth(v * 1.7 + y * 0.23, 5) * 0.3 + smooth((u + v) * 2.6 + y * 0.42, 6) * 0.2 + smooth(u * 7 + y * 0.9, 7) * 0.1;
      const alpha = clamp((cover - 0.47) * 3.4) * (0.2 + 0.8 * low);
      const lit = mix([30, 42, 62], [196, 142, 112], low ** 3);
      image.data.set([lit[0], lit[1], lit[2], alpha * 175], (y * 384 + x) * 4);
    }
  }
  context.putImageData(image, 0, 0);
  return clouds;
}

export function drawRoad(context: CanvasRenderingContext2D, width: number, height: number, { distance, speed, grade, braking, lamps, oncoming, roadObjects }: Scene): void {
  if (width < 2 || height < 2) return;
  const bob = speed > 1 ? (Math.sin(distance * 0.9) + Math.sin(distance * 2.3) * 0.5) * 0.0006 * Math.min(1, speed / 15) : 0;
  const horizon = height * (0.46 - grade * 1.6 + (braking ? 0.006 : 0) + bob);
  const focal = Math.max(width * 0.6, height * 1.05);
  const heading = (bend(distance + 14) - bend(distance)) / 14;
  const light = lamps ? 1 : 0;
  /** Metres right of our line, above the road and ahead of us, to pixels. */
  const at = (x: number, y: number, z: number): [number, number] => [
    width / 2 + (x + bend(distance + z) - bend(distance) - heading * z) * focal / z,
    horizon + (EYE_M - y) * focal / z,
  ];
  const fill = (colour: string | CanvasGradient, points: Array<[number, number]>) => {
    context.fillStyle = colour;
    context.beginPath();
    points.forEach(([x, y], index) => index ? context.lineTo(x, y) : context.moveTo(x, y));
    context.fill();
  };
  /** A piece of something flat that follows the road, between two distances. */
  const strip = (from: number, to: number, left: number, right: number, colour: string, y = 0) => {
    const near = Math.max(from, 1.4);
    if (to > near) fill(colour, [at(left, y, near), at(right, y, near), at(right, y, to), at(left, y, to)]);
  };
  const glow = (x: number, y: number, radius: number, colour: Colour, alpha: number) => {
    if (radius < 0.5 || alpha <= 0) return;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, css(colour, alpha));
    gradient.addColorStop(0.25, css(colour, alpha * 0.35));
    gradient.addColorStop(1, css(colour, 0));
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  };

  // Sky
  const sky = context.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, "#0b1322");
  sky.addColorStop(0.45, "#1a2a42");
  sky.addColorStop(0.72, "#3f526a");
  sky.addColorStop(0.88, "#8a7d7c");
  sky.addColorStop(1, "#c99a72");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, horizon + 2);
  for (let star = 0; star < 46; star++) {
    const y = hash(star + 0.5) * horizon * 0.5;
    context.fillStyle = `rgba(220,230,255,${0.5 * hash(star + 9.1) * (1 - y / (horizon * 0.55))})`;
    context.fillRect(((hash(star) * 1.4 - heading * 0.8) % 1.4) * width, y, 1.2, 1.2);
  }
  const bands = cloudBands();
  const turn = (((-heading * 0.5) % 1) + 1) % 1 * width * 1.6;
  for (const x of [turn - width * 1.6, turn]) context.drawImage(bands, x, horizon * 0.12, width * 1.6 + 1, horizon * 0.88);

  // Hills, and then the edge of a forest. Each is darker and nearer than the last.
  for (const [colour, tall, scale, drift, seed] of [
    [[84, 92, 106], 0.15, 0.0032, 0.5, 11], [[56, 68, 84], 0.095, 0.0055, 0.8, 21], [[34, 45, 56], 0.05, 0.012, 1.1, 31],
  ] as Array<[Colour, number, number, number, number]>) {
    const points: Array<[number, number]> = [[0, horizon + 3]];
    for (let x = 0; x <= width + 3; x += 3) {
      const place = (x - width / 2 + heading * width * drift) * scale * (1_000 / width) + 50;
      const woods = seed > 20 ? hash(Math.floor(place * 60)) * (seed > 30 ? 0.013 : 0.004) : 0;
      points.push([x, horizon - height * (tall * ridge(place, seed) + woods)]);
    }
    points.push([width, horizon + 3]);
    const shade = context.createLinearGradient(0, horizon - height * tall, 0, horizon);
    shade.addColorStop(0, css(colour));
    shade.addColorStop(1, css(mix(colour, FOG, 0.55)));
    fill(shade, points);
  }

  // Ground: it comes out of the haze at the horizon, so that there is no hard line.
  const ground = context.createLinearGradient(0, horizon, 0, height);
  ground.addColorStop(0, css(FOG));
  ground.addColorStop(0.05, "#2a3640");
  ground.addColorStop(0.2, "#141c20");
  ground.addColorStop(1, "#080b0d");
  context.fillStyle = ground;
  context.fillRect(0, horizon, width, height - horizon + 1);

  const texture = grain();
  /** The specks of one slice, `scale` of them to a metre. */
  const specks = (near: number, far: number, half: number, scale: number, alpha: number) => {
    const [[left], [right], [, low], [, high]] = [at(MIDDLE - half, 0, near), at(MIDDLE + half, 0, near), at(0, 0, near), at(0, 0, far)];
    const from = (((distance + near) * scale) % 440 + 440) % 440;
    context.globalAlpha = alpha;
    // The picture lies upside down, because further along the road is higher up.
    context.save();
    context.translate(0, low);
    context.scale(1, -1);
    context.drawImage(texture, 0, from, Math.min(512, half * 2 * scale), Math.max(1, Math.min(70, (far - near) * scale)), left, 0, right - left, low - high + 0.5);
    context.restore();
    context.globalAlpha = 1;
  };

  // Verge and asphalt, in slices that stay in their place on the road.
  const slices: number[] = [];
  for (let z = 1.4; z < FAR_M; z += Math.max(0.35, z * 0.045)) slices.push(z);
  for (let index = slices.length - 2; index >= 0; index--) {
    const [near, far] = [slices[index], slices[index + 1] * 1.003];
    const z = (near + far) / 2;
    const lit = beam(z) * light;
    const covered = haze(z);
    const place = distance + z;
    const grass = 0.75 + 0.5 * smooth(place * 0.9, 41);
    // The beams fade to the sides, so the grass gets darker in steps too small to see.
    const field = (share: number) => css(mix(mix([12, 17, 17], [58, 64, 48], lit * share * grass), FOG, covered));
    if (z < 60) {
      for (const [out, share] of [[40, 0.03], [22, 0.12], [15, 0.24], [10.5, 0.4], [7.5, 0.55], [5, 0.68]]) strip(near, far, MIDDLE - HALF - out, MIDDLE + HALF + out, field(share));
      specks(near, far, 24, 9, 0.16 + 0.3 * lit);
    }
    strip(near, far, MIDDLE - HALF - 1.1, MIDDLE + HALF + 1.1, css(mix(mix([20, 23, 25], [104, 98, 84], lit * 0.8 * grass), FOG, covered)));
    const worn = 0.92 + 0.16 * smooth(place * 0.35, 42);
    strip(near, far, MIDDLE - HALF, MIDDLE + HALF, css(mix(mix([25, 29, 34], [112, 112, 108], lit * 0.8 * worn), FOG, covered)));
    // The tyres of other cars have polished two tracks in each lane.
    if (z < 90) for (const track of [-2.6, -0.95, 0.95, 2.6]) for (const wide of [0.42, 0.3, 0.16]) strip(near, far, MIDDLE + track - wide, MIDDLE + track + wide, `rgba(8,10,13,${0.05 * (1 - z / 90)})`);
    if (z < 60) specks(near, far, HALF, 40, 0.1 + 0.32 * lit * (1 - z / 60));
  }
  // Repairs and joints give the eye something to measure the speed by.
  for (let mark = Math.floor((distance + 110) / 9) * 9; mark > distance; mark -= 9) {
    const z = mark - distance;
    const kind = hash(mark);
    const alpha = 0.34 * (1 - z / 110);
    if (kind > 0.86) strip(z, z + 2.5 + 3 * hash(mark + 1), MIDDLE + (kind > 0.93 ? 0.3 : -HALF + 0.3), MIDDLE + (kind > 0.93 ? HALF - 0.4 : -0.3), `rgba(9,11,14,${alpha * 0.45})`);
    else if (kind > 0.3) strip(z, z + 0.09, MIDDLE - HALF, MIDDLE + HALF, `rgba(6,8,10,${alpha * 1.5})`);
  }

  // Paint: glass beads in it send the light of the lamps back.
  const paint = (z: number) => css(mix(mix([92, 98, 104], [246, 240, 222], clamp(light * (beam(z) * 1.1 + 0.25 * Math.exp(-z / 70)))), FOG, haze(z) * 0.9));
  for (let index = slices.length - 2; index >= 0; index--) {
    const [near, far] = [slices[index], slices[index + 1] * 1.003];
    for (const side of [-1, 1]) strip(near, far, MIDDLE + side * (HALF - 0.28) - 0.06, MIDDLE + side * (HALF - 0.28) + 0.06, paint(near));
  }
  for (let mark = Math.floor((distance + 200) / 12) * 12; mark > distance - 12; mark -= 12) {
    for (let part = 0; part < 4; part += 1) strip(mark - distance + part, mark - distance + part + 1.01, MIDDLE - 0.06, MIDDLE + 0.06, paint(Math.max(1.4, mark - distance + part)));
  }

  // The light on the road ahead is wider than it is far.
  if (light) {
    context.save();
    context.globalCompositeOperation = "screen";
    context.translate(width / 2, horizon + EYE_M * focal / 9);
    context.scale(1, 0.34);
    glow(0, 0, width * 0.55, [255, 232, 196], 0.17);
    context.restore();
  }

  // Trees, posts and the guard rail, from far to near.
  const woods = conifers();
  const spacing = 4;
  for (let place = Math.floor((distance + FAR_M) / spacing) * spacing; place > distance + 1.5; place -= spacing) {
    const z = place - distance;
    const id = Math.round(place / spacing);
    const appearing = clamp((FAR_M - z) / 50);
    for (const side of [-1, 1]) {
      const seed = id * 2 + (side + 1) / 2;
      // Clearings, so that it is not a tunnel.
      const dense = smooth(place / 70, side + 61);
      if (hash(seed) < dense * 1.15 - 0.12) {
        const deep = hash(seed + 0.31) ** 1.4;
        const tree = woods[Math.floor(hash(seed + 0.53) * woods.length)];
        tallTree(tree, MIDDLE + side * (HALF + 5 + deep * 26), z, 7 + 8 * hash(seed + 0.77), appearing, deep);
      }
    }
    if (id % 6 === 0) for (const side of [-1, 1]) post(MIDDLE + side * (HALF + 0.75), z, side);
    if (id % 1 === 0 && smooth(place / 130, 77) > 0.62) rail(MIDDLE + HALF + 1.5, z);
  }

  function tallTree(sprite: Sprite, x: number, z: number, tall: number, appearing: number, deep: number) {
    const [footX, footY] = at(x, -0.15, z);
    const high = tall * focal / z;
    const wide = high * sprite.aspect;
    if (footX + wide < 0 || footX - wide > width || high < 3) return;
    const covered = haze(z);
    const lit = beam(z * 0.75) * light * (1 - deep) * 0.9;
    const put = (picture: HTMLCanvasElement, alpha: number) => {
      if (alpha < 0.02) return;
      context.globalAlpha = alpha * appearing;
      context.drawImage(picture, footX - wide / 2, footY - high, wide, high);
    };
    put(sprite.dark, 1);
    put(sprite.lit, lit);
    put(sprite.haze, covered * 0.92);
    context.globalAlpha = 1;
  }

  function post(x: number, z: number, side: number) {
    if (z > 170) return;
    const [footX, footY] = at(x, 0, z);
    const [, topY] = at(x, 0.95, z);
    const thick = Math.max(0.8, 0.11 * focal / z);
    const tall = footY - topY;
    context.fillStyle = css(mix(mix([48, 54, 60], [226, 224, 214], beam(z) * light), FOG, haze(z)));
    context.fillRect(footX - thick / 2, topY, thick, tall);
    context.fillStyle = "rgba(14,16,20,.9)";
    context.fillRect(footX - thick / 2, topY + tall * 0.1, thick, tall * 0.26);
    const back = light * clamp(z / 8) * Math.exp(-z / 95);
    const colour: Colour = side > 0 ? [255, 138, 64] : [240, 244, 255];
    context.fillStyle = css(mix([90, 80, 76], colour, clamp(back * 1.6)));
    context.fillRect(footX - thick * 0.3, topY + tall * 0.14, thick * 0.6, tall * 0.17);
    context.globalCompositeOperation = "screen";
    glow(footX, topY + tall * 0.22, 2 + 0.3 * focal / z + 5 * back, colour, back * 0.75);
    context.globalCompositeOperation = "source-over";
  }

  function rail(x: number, z: number) {
    if (z > 150) return;
    const [near, far] = [Math.max(1.5, z), z + spacing];
    const lit = Math.max(0.16, beam(z)) * light;
    const steel = (shine: number) => css(mix(mix([34, 40, 47], [176, 180, 180], lit * shine), FOG, haze(z)));
    const [footX, footY] = at(x, 0, z);
    const [, topY] = at(x, 0.7, z);
    const thick = Math.max(0.6, 0.1 * focal / z);
    context.fillStyle = steel(0.4);
    context.fillRect(footX - thick / 2, topY, thick, footY - topY);
    // Two rounded ridges with a groove between them.
    for (const [low, high, shine] of [[0.45, 0.52, 0.55], [0.52, 0.57, 1], [0.57, 0.63, 0.35], [0.63, 0.7, 0.75], [0.7, 0.76, 1]] as const) {
      fill(steel(shine), [at(x, low, near), at(x, high, near), at(x, high, far), at(x, low, far)]);
    }
  }

  // Somebody coming the other way.
  if (oncoming > 2 && oncoming < FAR_M) {
    const x = MIDDLE - HALF / 2;
    const size = focal / oncoming;
    const [middleX, middleY] = at(x, 0.65, oncoming);
    const near = clamp(1 - oncoming / 60);
    if (near > 0) {
      const [, roof] = at(x, 1.45, oncoming);
      const [, base] = at(x, 0.12, oncoming);
      context.fillStyle = `rgba(8,11,15,${near})`;
      context.beginPath();
      context.roundRect(middleX - 0.9 * size, (roof + base) / 2, 1.8 * size, (base - roof) / 2, 0.16 * size);
      context.fill();
      fill(`rgba(12,16,22,${near})`, [[middleX - 0.8 * size, (roof + base) / 2 + 1], [middleX - 0.6 * size, roof], [middleX + 0.6 * size, roof], [middleX + 0.8 * size, (roof + base) / 2 + 1]]);
    }
    context.globalCompositeOperation = "screen";
    const strong = clamp(1.15 - oncoming / FAR_M);
    for (const lamp of [-0.66, 0.66]) {
      const [lampX, lampY] = [middleX + lamp * size, middleY];
      glow(lampX, lampY, 5 + 1.5 * size, [255, 240, 214], 0.75 * strong);
      glow(lampX, lampY, 1.5 + 0.16 * size, [255, 252, 244], 1);
      // Its reflection in the asphalt.
      const [, road] = at(x, 0, oncoming * 0.94);
      context.save();
      context.translate(lampX, road);
      context.scale(0.35, 1.5);
      glow(0, 0, 3 + 0.9 * size, [255, 232, 200], 0.2 * strong);
      context.restore();
    }
    context.globalCompositeOperation = "source-over";
  }

  // Haze over the horizon ties the far things together.
  const mist = context.createLinearGradient(0, horizon - height * 0.07, 0, horizon + height * 0.06);
  mist.addColorStop(0, css(FOG, 0));
  mist.addColorStop(0.55, css([104, 102, 104], 0.36));
  mist.addColorStop(1, css(FOG, 0));
  context.fillStyle = mist;
  context.fillRect(0, horizon - height * 0.07, width, height * 0.13);

  for (const object of roadObjects) {
    const [x, y] = at(object.x, 0, object.z);
    const sprite = roadSprite(object);
    const w = sprite.metresWide * focal / object.z;
    const h = sprite.metresTall * focal / object.z;
    context.drawImage(cutout(sprite), x - w / 2, y - h, w, h);
  }

  // The bonnet, which catches a little of the sky, and the dark edge of the glass.
  const shake = speed > 1 ? Math.sin(distance * 2.1) * 0.5 : 0;
  const lip = height * 0.93 + shake;
  const bonnet = context.createLinearGradient(0, lip - height * 0.02, 0, height);
  bonnet.addColorStop(0, "#1b232c");
  bonnet.addColorStop(0.35, "#0d1217");
  bonnet.addColorStop(1, "#06080a");
  context.fillStyle = bonnet;
  context.beginPath();
  context.moveTo(-2, height + 2);
  context.lineTo(-2, height * 0.985);
  context.bezierCurveTo(width * 0.2, lip - height * 0.012, width * 0.34, lip - height * 0.02, width * 0.5, lip - height * 0.02);
  context.bezierCurveTo(width * 0.66, lip - height * 0.02, width * 0.8, lip - height * 0.012, width + 2, height * 0.985);
  context.lineTo(width + 2, height + 2);
  context.fill();
  const edge = context.createRadialGradient(width / 2, height * 0.5, Math.min(width, height) * 0.45, width / 2, height * 0.5, Math.hypot(width, height) * 0.58);
  edge.addColorStop(0, "rgba(3,5,8,0)");
  edge.addColorStop(1, "rgba(3,5,8,.72)");
  context.fillStyle = edge;
  context.fillRect(0, 0, width, height);
}

/** The scene between two ticks, so that 20 readings a second look smooth. A real car reports no distance, so it is added up from the speed. */
export class Travel {
  private readonly scenery = new RoadScenery();
  private distance = 0;
  private second = 0;
  private simulated = false;
  private speed = 0;
  private grade = 0;
  private braking = false;
  private lamps = true;
  /** How far ahead the next car the other way is. */
  private oncoming = 700;

  update(speed: number | null, second: number, cockpit?: Cockpit): void {
    this.speed = (speed ?? 0) / 3.6;
    this.second = second;
    this.simulated = Boolean(cockpit);
    this.braking = (cockpit?.brake ?? 0) > 0.1;
    if (!cockpit) return;
    this.scenery.update(cockpit.distance, speed ?? 0, second);
    this.lamps = cockpit.running;
    // Far off means another car. Otherwise close the gap without a visible jump.
    const gap = cockpit.distance - this.distance;
    this.distance += Math.abs(gap) > 20 ? gap : gap * 0.15;
    this.grade = cockpit.grade;
  }

  advance(seconds: number): Scene {
    const passed = Math.min(seconds, 0.1);
    this.second += passed;
    this.distance += this.speed * passed;
    this.oncoming -= (this.speed + 19) * passed;
    if (this.oncoming < 0) this.oncoming = 500 + 900 * Math.random();
    const { distance, speed, grade, braking, lamps, oncoming } = this;
    const roadObjects = this.simulated ? this.scenery.objects(distance, this.second) : [];
    return { distance, speed, grade, braking, lamps, oncoming, roadObjects };
  }
}
