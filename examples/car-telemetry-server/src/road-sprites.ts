import { DEER_POSES, type RoadObject, type SpeedLimit } from "./road-scenery.js";

type Colour = readonly [number, number, number];
type Point = readonly [number, number];

export interface RoadSprite {
  width: number;
  height: number;
  metresWide: number;
  metresTall: number;
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

/** Small cutouts shared by the software video renderer and the browser views. */
function sprite(width: number, height: number, metresWide: number, metresTall: number) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  function span(y: number, left: number, right: number, [r, g, b]: Colour) {
    for (let x = Math.max(0, Math.ceil(left)); x < Math.min(width, Math.ceil(right)); x++) {
      const i = (y * width + x) * 4;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = 255;
    }
  }
  function polygon(colour: Colour, ...points: Point[]) {
    const top = Math.max(0, Math.ceil(Math.min(...points.map(([, y]) => y))));
    const bottom = Math.min(height, Math.ceil(Math.max(...points.map(([, y]) => y))));
    for (let y = top; y < bottom; y++) {
      const edges: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[(i + 1) % points.length];
        if ((ay > y) !== (by > y)) edges.push(ax + (bx - ax) * (y - ay) / (by - ay));
      }
      edges.sort((a, b) => a - b);
      for (let i = 0; i < edges.length; i += 2) span(y, edges[i], edges[i + 1], colour);
    }
  }
  function rect(x: number, y: number, w: number, h: number, colour: Colour) {
    for (let row = y; row < y + h; row++) span(row, x, x + w, colour);
  }
  function circle(x: number, y: number, radius: number, colour: Colour) {
    for (let row = y - radius; row < y + radius; row++) {
      const half = Math.sqrt(radius ** 2 - (row - y) ** 2);
      span(row, x - half, x + half, colour);
    }
  }
  return { image: { width, height, metresWide, metresTall, pixels }, polygon, rect, circle };
}

const digits: Record<string, string[]> = {
  "0": ["01110", "11011", "11011", "11011", "11011", "11011", "01110"],
  "4": ["00011", "00111", "01111", "11011", "11111", "00011", "00011"],
  "5": ["11111", "11000", "11000", "11110", "00011", "11011", "01110"],
  "8": ["01110", "11011", "11011", "01110", "11011", "11011", "01110"],
};

function speedSign(limit: SpeedLimit): RoadSprite {
  const { image, circle, rect } = sprite(112, 144, 2.55, 3.28);
  rect(53, 66, 7, 78, [124, 132, 140]);
  rect(53, 66, 2, 78, [195, 200, 202]);
  circle(56, 54, 50, [242, 237, 220]);
  circle(56, 54, 48, [214, 36, 39]);
  circle(56, 54, 39, [255, 251, 234]);
  for (const [index, digit] of [...String(limit)].entries()) {
    digits[digit].forEach((row, y) => {
      [...row].forEach((pixel, x) => {
        if (pixel === "1") rect(29 + index * 30 + x * 5, 36 + y * 5, 5, 5, [20, 23, 26]);
      });
    });
  }
  return image;
}

function deer(pose: number): RoadSprite {
  const { image, polygon, circle } = sprite(160, 128, 2.5, 2);
  const coat: Colour = [173, 116, 70];
  const shade: Colour = [106, 70, 49];
  const light: Colour = [221, 174, 119];
  const cream: Colour = [238, 216, 172];
  const dark: Colour = [45, 32, 26];
  const phase = pose === 0 ? 0 : (pose - 1) * 2 * Math.PI / DEER_POSES;
  const lift = pose === 0 ? 0 : Math.round(3 + 3 * Math.sin(2 * phase));

  function leg(x: number, stride: number, far: boolean) {
    const swing = pose === 0 ? 0 : Math.sin(phase + stride);
    const hip = 74 - lift;
    const knee = x + swing * 13 + (x > 90 ? 9 : 0);
    const hoof = x + swing * 24 + (far ? 7 : 0);
    const ground = 124 - (far ? 4 : 0) - Math.max(0, swing) * 18;
    polygon(far ? shade : coat,
      [x - 5, hip - 11], [x + 8, hip - 7], [knee + 3, 96 - lift],
      [hoof + 2, ground], [hoof - 3, ground], [knee - 2, 97 - lift], [x - 4, hip + 7]);
    polygon(dark, [hoof - 3, ground - 3], [hoof + 2, ground - 3], [hoof + 2, ground + 2], [hoof - 5, ground + 2]);
  }
  leg(65, Math.PI, true);
  leg(120, 0, true);
  leg(61, 0, false);
  leg(115, Math.PI, false);

  const body = (colour: Colour, ...points: Point[]) =>
    polygon(colour, ...points.map(([x, y]): Point => [x, y - lift]));

  // Tail, rump, torso and the sloped shoulder into the raised neck.
  body(cream, [123, 53], [149, 42], [141, 54], [127, 63]);
  body(coat, [41, 35], [56, 40], [64, 49], [109, 49], [130, 46], [137, 55],
    [132, 72], [119, 82], [102, 78], [80, 82], [61, 79], [50, 67], [47, 49]);
  body(light, [58, 51], [110, 50], [130, 47], [134, 54], [106, 58], [70, 60]);
  body(cream, [52, 43], [58, 51], [58, 63], [68, 74], [101, 77], [117, 74], [105, 80],
    [78, 83], [61, 78], [52, 67], [47, 52]);

  // Tapered muzzle, ears and branching antlers.
  body(coat, [51, 29], [43, 24], [29, 27], [22, 35], [14, 41], [16, 47], [27, 47], [42, 39], [53, 40]);
  body(light, [43, 29], [44, 19], [60, 16], [54, 24], [48, 30]);
  body(shade, [34, 28], [22, 21], [18, 14], [29, 17], [38, 25]);
  body(cream, [37, 27], [33, 16], [21, 9], [17, 1], [23, 6], [29, 9], [29, 1],
    [32, 9], [36, 14], [38, 5], [41, 1], [40, 13], [42, 24]);
  body(cream, [46, 27], [46, 16], [51, 10], [52, 2], [55, 1], [55, 12],
    [50, 19], [50, 24]);
  body(dark, [14, 41], [21, 40], [22, 44], [17, 47], [14, 46]);
  circle(33, 34 - lift, 2, dark);
  return image;
}

const signs = { 40: speedSign(40), 50: speedSign(50), 80: speedSign(80) };
const deerPoses = Array.from({ length: DEER_POSES + 1 }, (_, pose) => deer(pose));

export function roadSprite(object: RoadObject): RoadSprite {
  return object.kind === "speed-sign" ? signs[object.limit] : deerPoses[object.pose];
}
