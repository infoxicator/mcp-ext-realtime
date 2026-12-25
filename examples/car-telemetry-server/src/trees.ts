/** The same number for the same place, so that a tree stays where it is. */
export const hash = (value: number) => { const x = Math.sin(value * 127.1 + 311.7) * 43_758.5453; return x - Math.floor(x); };

/** One tree three times: in the dark, in the light of the lamps, and as a shape in the haze. */
export interface Sprite { dark: HTMLCanvasElement; lit: HTMLCanvasElement; haze: HTMLCanvasElement; aspect: number }

const WIDE = 320;
const TALL = 640;
let sprites: Sprite[] | undefined;

/** Spruces grown from a few thousand strokes each. They are drawn once and then only scaled. */
export function conifers(): Sprite[] {
  return sprites ??= Array.from({ length: 5 }, (_, seed) => grow(seed + 1));
}

function grow(seed: number): Sprite {
  const slim = 0.62 + 0.38 * hash(seed);
  const lean = (hash(seed + 0.2) - 0.5) * 14;
  const paint = (colour: (depth: number, chance: number) => string) => {
    const canvas = document.createElement("canvas");
    canvas.width = WIDE;
    canvas.height = TALL;
    const context = canvas.getContext("2d")!;
    context.lineCap = "round";
    const trunk = (part: number) => WIDE / 2 + lean * (1 - part);
    context.fillStyle = colour(0.1, 0.4);
    context.beginPath();
    context.moveTo(trunk(0), 6);
    context.lineTo(trunk(1) + 6, TALL);
    context.lineTo(trunk(1) - 6, TALL);
    context.fill();
    // Whorls of branches from the top down, longer towards the ground, with gaps where some broke off.
    let count = 0;
    for (let y = 8; y < TALL * 0.95; y += 3.4 + 4.6 * (y / TALL)) {
      const part = y / TALL;
      const reach = (6 + (WIDE * 0.47) * part ** 0.86) * slim * (0.72 + 0.4 * hash(seed * 31 + Math.floor(y / 13)));
      for (let branch = 0; branch < 9; branch++) {
        count += 1;
        const chance = hash(seed * 101 + count);
        const side = branch % 2 ? 1 : -1;
        const length = reach * (0.35 + 0.65 * chance);
        const droop = length * (0.16 + 0.3 * hash(count + seed * 7)) + 3;
        const [x, tipX, tipY] = [trunk(part), trunk(part) + side * length, y + droop];
        context.strokeStyle = colour(length / (WIDE * 0.5), hash(count * 1.7 + seed));
        context.lineWidth = 1 + 1.6 * part;
        context.beginPath();
        context.moveTo(x, y);
        context.quadraticCurveTo(x + side * length * 0.55, y + droop * 0.15, tipX, tipY);
        context.stroke();
        // Needles hang from it in loose tufts, at no regular distance, so that no single branch stands out.
        for (let tuft = 0; tuft < 5 + 11 * part; tuft++) {
          const along = hash(count * 3.1 + tuft * 7.7 + seed);
          const sway = hash(count + tuft * 1.9);
          const [tuftX, tuftY] = [x + side * length * along, y + droop * along ** 1.7];
          context.strokeStyle = colour(length * along / (WIDE * 0.5), sway * 0.7 + 0.3 * chance);
          context.lineWidth = 0.8 + 1.5 * part * sway;
          context.beginPath();
          context.moveTo(tuftX, tuftY);
          context.lineTo(tuftX + side * (sway * 1.5 - 0.35) * (3 + 7 * part), tuftY + (4 + 13 * part) * (0.35 + hash(tuft + count * 0.7)));
          context.stroke();
        }
      }
    }
    return canvas;
  };
  const shade = (base: number[], spread: number) => (depth: number, chance: number) => {
    const level = 0.62 + spread * chance + 0.35 * depth;
    return `rgb(${base.map((part) => Math.round(part * level)).join()})`;
  };
  // The lamps point at the road, so they reach the lower branches and hardly the top.
  const lit = paint(shade([62, 66, 54], 0.8));
  const context = lit.getContext("2d")!;
  const reach = context.createLinearGradient(0, 0, 0, TALL);
  reach.addColorStop(0, "rgba(0,0,0,.12)");
  reach.addColorStop(0.55, "rgba(0,0,0,.5)");
  reach.addColorStop(0.9, "#000");
  context.globalCompositeOperation = "destination-in";
  context.fillStyle = reach;
  context.fillRect(0, 0, WIDE, TALL);
  return { dark: paint(shade([15, 21, 23], 0.45)), lit, haze: paint(() => "rgb(58,72,88)"), aspect: WIDE / TALL };
}
