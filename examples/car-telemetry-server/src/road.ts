import type { Cockpit } from "./protocol.js";

/** What the driver sees through the windscreen. Drawn from the distance driven, so it moves exactly as fast as the car. */

interface Scene { distance: number; speed: number; grade: number; braking: boolean }

const ROAD_M = 7.5;
const CAMERA_M = 1.25;
const FAR_M = 260;

/** The road bends gently. Only for looks: nobody has to steer. */
const bend = (metre: number) => 9 * Math.sin(metre / 190) + 4 * Math.sin(metre / 71);
/** The same number for the same place, so that a tree stays where it is. */
const noise = (value: number) => { const x = Math.sin(value * 127.1) * 43_758.5453; return x - Math.floor(x); };

export function drawRoad(context: CanvasRenderingContext2D, width: number, height: number, { distance, speed, grade, braking }: Scene): void {
  const horizon = height * (0.47 - grade * 2.2 + (braking ? 0.008 : 0));
  const focal = width * 0.62;
  const heading = (bend(distance + 18) - bend(distance)) / 18;
  /** Metres right of our line, above the road and ahead of us, to pixels. */
  const project = (x: number, y: number, z: number) => ({
    x: width / 2 + (x + bend(distance + z) - bend(distance) - heading * z) * focal / z,
    y: horizon + (CAMERA_M - y) * focal / z,
  });

  const sky = context.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, "#141a3a");
  sky.addColorStop(0.55, "#4a3560");
  sky.addColorStop(0.86, "#c9614c");
  sky.addColorStop(1, "#f6a85c");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, horizon + 1);

  // Two ranges of hills, the near one moving more with the bends.
  for (const [color, tall, drift, scale] of [["#5c3a5c", 0.13, 0.3, 0.0042], ["#33284a", 0.075, 0.7, 0.0085]] as const) {
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(0, horizon);
    for (let x = 0; x <= width; x += 8) {
      const at = (x + heading * width * drift * 3 + 400) * scale;
      context.lineTo(x, horizon - height * tall * (0.45 + 0.3 * Math.sin(at) + 0.25 * Math.sin(at * 2.7 + 1)));
    }
    context.lineTo(width, horizon);
    context.fill();
  }

  const ground = context.createLinearGradient(0, horizon, 0, height);
  ground.addColorStop(0, "#3b2d48");
  ground.addColorStop(1, "#17182a");
  context.fillStyle = ground;
  context.fillRect(0, horizon, width, height - horizon);

  const strip = (from: number, to: number, left: number, right: number, color: string) => {
    const near = Math.max(from, 1.5);
    if (to <= near) return;
    const [a, b, c, d] = [project(left, 0, near), project(right, 0, near), project(right, 0, to), project(left, 0, to)];
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.lineTo(c.x, c.y);
    context.lineTo(d.x, d.y);
    context.fill();
  };
  const half = ROAD_M / 2;
  // We drive in the right lane, so the road is centred to our left.
  const middle = -half / 2;
  for (let z = FAR_M; z > 1; z *= 0.86) strip(z * 0.86, z * 1.01, middle - half, middle + half, "#252638");
  for (let z = FAR_M; z > 1; z *= 0.86) {
    strip(z * 0.86, z * 1.01, middle - half + 0.15, middle - half + 0.3, "#c9bfae");
    strip(z * 0.86, z * 1.01, middle + half - 0.3, middle + half - 0.15, "#c9bfae");
  }
  const dash = 9;
  for (let mark = Math.floor((distance + FAR_M) / dash) * dash; mark > distance - dash; mark -= dash) {
    strip(mark - distance, mark - distance + 3.4, middle - 0.08, middle + 0.08, "#e9dcc2");
  }

  const spacing = 13;
  for (let place = Math.floor((distance + FAR_M) / spacing) * spacing; place > distance + 2; place -= spacing) {
    const z = place - distance;
    const id = place / spacing;
    for (const side of [-1, 1]) {
      const seed = id * 2 + (side + 1) / 2;
      if (id % 4 === 0) {
        // Reflector posts.
        const foot = project(middle + side * (half + 0.7), 0, z);
        const top = project(middle + side * (half + 0.7), 0.95, z);
        const thick = Math.max(1, 0.12 * focal / z);
        context.fillStyle = "#b9b3c4";
        context.fillRect(foot.x - thick / 2, top.y, thick, foot.y - top.y);
        context.fillStyle = side > 0 ? "#ff8d4f" : "#f4ecd8";
        context.fillRect(foot.x - thick / 2, top.y + (foot.y - top.y) * 0.15, thick, (foot.y - top.y) * 0.18);
      } else if (noise(seed) > 0.35) {
        const x = middle + side * (half + 5 + noise(seed + 0.3) * 22);
        const tall = 4 + noise(seed + 0.7) * 5;
        const foot = project(x, 0, z);
        const top = project(x, tall, z);
        const wide = tall * 0.24 * focal / z;
        context.fillStyle = z > 90 ? "#2c2440" : "#1a1a30";
        context.beginPath();
        context.moveTo(foot.x - wide, foot.y);
        context.lineTo(top.x, top.y);
        context.lineTo(foot.x + wide, foot.y);
        context.fill();
      }
    }
  }

  // Our headlights, and the bonnet.
  const beam = context.createRadialGradient(width / 2, height * 1.02, 10, width / 2, height * 0.9, width * 0.42);
  beam.addColorStop(0, "rgba(255, 226, 170, .2)");
  beam.addColorStop(1, "rgba(255, 226, 170, 0)");
  context.fillStyle = beam;
  context.fillRect(0, horizon, width, height - horizon);
  const shake = speed > 1 ? Math.sin(distance * 2.1) * 0.6 : 0;
  context.fillStyle = "#0c0e1a";
  context.beginPath();
  context.moveTo(0, height);
  context.quadraticCurveTo(width * 0.5, height * 0.86 + shake, width, height);
  context.fill();
}

/** The scene between two ticks, so that 20 readings a second look smooth. A real car reports no distance, so it is added up from the speed. */
export class Travel {
  private distance = 0;
  private speed = 0;
  private grade = 0;
  private braking = false;

  update(speed: number | null, cockpit?: Cockpit): void {
    this.speed = (speed ?? 0) / 3.6;
    this.braking = (cockpit?.brake ?? 0) > 0.1;
    if (!cockpit) return;
    // Far off means another car. Otherwise close the gap without a visible jump.
    const gap = cockpit.distance - this.distance;
    this.distance += Math.abs(gap) > 20 ? gap : gap * 0.15;
    this.grade = cockpit.grade;
  }

  advance(seconds: number): Scene {
    this.distance += this.speed * Math.min(seconds, 0.1);
    return { distance: this.distance, speed: this.speed, grade: this.grade, braking: this.braking };
  }
}
