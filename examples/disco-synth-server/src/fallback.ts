import type { Arrangement } from "./protocol.js";

type Visuals = Arrangement["visuals"];
const TAU = Math.PI * 2;

function pointPath(ctx: CanvasRenderingContext2D, points: Array<[number, number]>, close = true): void {
  ctx.beginPath();
  for (const [index, [x, y]] of points.entries()) {
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (close) ctx.closePath();
}

export class CanvasVisualizer {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly observer: ResizeObserver;
  private readonly stars = Array.from({ length: 170 }, (_, i) => ({
    x: Math.sin(i * 726.47) * 1.65, y: Math.cos(i * 913.17) * 1.10,
    z: (i * 0.61803398875) % 1, hue: i % 3, size: 0.7 + (i % 5) * 0.24,
  }));
  private width = 0;
  private height = 0;
  private frame = 0;
  private lastFrame = 0;
  private phase = 0;
  private energy = 0;
  private beat = 0;
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly read: () => { tick: number; playing: boolean; energy: number; visuals: Visuals },
    private readonly syncDeck: (tick: number) => void,
  ) {
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
    this.frame = requestAnimationFrame(this.draw);
  }

  close(): void {
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
  }

  private resize(): void {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  private readonly draw = (time: number): void => {
    this.frame = requestAnimationFrame(this.draw);
    const ctx = this.ctx;
    const { width, height } = this;
    const { tick, playing, energy, visuals } = this.read();
    this.syncDeck(tick);
    if (!ctx || width < 1 || height < 1) return;
    const dt = Math.min(0.05, (time - (this.lastFrame || time)) / 1000);
    this.lastFrame = time;
    const motion = this.reducedMotion.matches ? 0 : 1;
    this.phase += dt * (playing ? 1 : 0.22) * motion;
    this.energy += (energy - this.energy) * 0.18;
    const beat = playing && motion ? Math.exp(-((tick % 4) / 4) * 6) : 0;
    this.beat += (beat - this.beat) * 0.25;
    const power = (0.32 + this.beat * 0.63 + this.energy * 0.6) * visuals.intensity * motion;
    const colors = visuals.palette;
    const x = width * 0.5;
    const y = height * 0.47;
    const focal = Math.min(width * 0.52, height * 0.78);
    const glow = ctx.createRadialGradient(x, y, 0, x, y, Math.max(width, height) * 0.65);
    glow.addColorStop(0, colors[0] + "58");
    glow.addColorStop(0.45, "#130d26");
    glow.addColorStop(1, "#06060f");
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";
    this.drawStars(ctx, x, y, focal, colors, power, visuals.theme === "starfield-grid" ? 1 : 0.65);
    if (visuals.theme === "neon-tunnel") {
      this.drawTunnel(ctx, x, y, focal, colors, power);
    } else if (visuals.theme === "disco-ball") {
      this.drawGrid(ctx, x, height * 0.68, colors, power, 0.50);
      this.drawBall(ctx, x, y, focal * 0.37, colors, power);
    } else if (visuals.theme === "starfield-grid") {
      this.drawGrid(ctx, x, height * 0.49, colors, power, 0.9);
      this.drawPrism(ctx, x, height * 0.41, focal * 0.25, colors, power);
    } else {
      this.drawTunnel(ctx, x, y, focal, colors, power, 3);
      this.drawPrism(ctx, x, y, focal * 0.35, colors, power);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  };

  private drawStars(ctx: CanvasRenderingContext2D, cx: number, cy: number, focal: number, colors: string[], power: number, scale: number): void {
    for (const star of this.stars) {
      const depth = 1 - ((star.z + this.phase * 0.08) % 1);
      const zoom = focal / (0.38 + depth * 3.5);
      const x = cx + star.x * zoom;
      const y = cy + star.y * zoom;
      ctx.fillStyle = colors[star.hue % colors.length];
      ctx.globalAlpha = (1 - depth) * (0.38 + power * 0.30) * scale;
      const size = star.size * (1.45 - depth) * scale;
      ctx.fillRect(x, y, size * (1 + power * 1.7), size);
    }
  }

  private drawTunnel(ctx: CanvasRenderingContext2D, cx: number, cy: number, focal: number, colors: string[], power: number, sides = 8): void {
    const rings = 23;
    const phase = this.phase * 0.46 % 1;
    const ripple = Math.sin(this.phase * 0.85);
    const points = (index: number) => {
      const depth = (index - phase + 1) * 0.28;
      const radius = focal * (1 + power * 0.11) / (depth + 0.14);
      const rotation = this.phase * 0.17 + depth * 0.26 + Math.PI / (sides === 8 ? 8 : 2);
      return Array.from({ length: sides }, (_, vertex): [number, number] => {
        const angle = TAU * vertex / sides + rotation;
        return [cx + Math.cos(angle) * radius * 1.26 + ripple * depth * 3, cy + Math.sin(angle) * radius * 0.75];
      });
    };
    let previous: Array<[number, number]> | undefined;
    for (let i = rings; i >= 0; i--) {
      const ring = points(i);
      const depth = 1 - i / rings;
      const color = colors[(Math.floor(this.phase * 0.46) + i) % colors.length];
      const alpha = (0.13 + depth * depth * 0.68) * (0.52 + power * 0.48);
      if (previous) {
        ctx.strokeStyle = colors[0];
        ctx.globalAlpha = alpha * 0.26;
        ctx.lineWidth = 0.7 + depth * 1.1;
        for (let k = 0; k < sides; k++) {
          pointPath(ctx, [previous[k], ring[k]], false);
          ctx.stroke();
        }
      }
      pointPath(ctx, ring);
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha * 0.17;
      ctx.lineWidth = 5 + depth * 5 + power * 3;
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.5;
      ctx.lineWidth = 2.7 + depth * 1.5;
      ctx.stroke();
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 0.8 + depth * 1.2;
      ctx.strokeStyle = i % 4 === 0 ? "#eae2ff" : color;
      ctx.stroke();
      previous = ring;
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D, cx: number, horizon: number, colors: string[], power: number, opacity: number): void {
    const h = this.height - horizon;
    ctx.strokeStyle = colors[0];
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = opacity * (0.35 + power * 0.35);
    for (let line = -13; line <= 13; line++) {
      pointPath(ctx, [[cx + line * 3, horizon], [cx + line * this.width / 11, this.height]], false);
      ctx.stroke();
    }
    for (let line = 0; line < 15; line++) {
      const depth = ((line + this.phase * 2.6) % 15) / 15;
      const y = horizon + depth ** 3 * h;
      ctx.strokeStyle = colors[line % colors.length];
      ctx.globalAlpha = opacity * depth * (0.41 + power * 0.45);
      pointPath(ctx, [[0, y], [this.width, y]], false);
      ctx.stroke();
    }
  }

  private drawBall(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, colors: string[], power: number): void {
    const spin = this.phase * 0.76;
    const tilt = 0.26;
    const rows = 15;
    const columns = 30;
    const vertex = (row: number, column: number) => {
      const latitude = Math.PI * (row / rows - 0.5);
      const longitude = column * TAU / columns + spin;
      const x = Math.sin(longitude) * Math.cos(latitude);
      const y = Math.sin(latitude);
      const z = Math.cos(longitude) * Math.cos(latitude);
      return [x, y * Math.cos(tilt) - z * Math.sin(tilt), z * Math.cos(tilt) + y * Math.sin(tilt)];
    };
    ctx.globalAlpha = 0.45 + power * 0.30;
    const halo = ctx.createRadialGradient(cx, cy, radius * 0.35, cx, cy, radius * 2.0);
    halo.addColorStop(0, colors[1]);
    halo.addColorStop(1, colors[0] + "00");
    ctx.fillStyle = halo;
    ctx.fillRect(cx - radius * 2, cy - radius * 2, radius * 4, radius * 4);
    // Opaque mirrors over a dark core keep each tile's color; additive tiles wash out to white.
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#150b26";
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const normal = vertex(row + 0.5, col + 0.5);
        if (normal[2] <= 0.055) continue;
        const tile = [vertex(row + 0.04, col + 0.04), vertex(row + 0.04, col + 0.96),
          vertex(row + 0.96, col + 0.96), vertex(row + 0.96, col + 0.04)];
        const shine = Math.max(0, normal[0] * -0.33 + normal[1] * -0.58 + normal[2] * 0.75) ** 8;
        const glint = ((row * 171 + col * 47) % 93) / 93;
        ctx.fillStyle = shine > 0.8 || glint > 0.94 ? "#f6efff" : colors[(col + row) % colors.length];
        ctx.globalAlpha = Math.min(1, 0.16 + 0.50 * shine + 0.30 * glint + power * 0.24);
        pointPath(ctx, tile.map(([x, y]) => [cx + x * radius, cy + y * radius]));
        ctx.fill();
      }
    }
  }

  private drawPrism(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, colors: string[], power: number): void {
    const rotation = this.phase * 0.69;
    const ring = Array.from({ length: 4 }, (_, i): [number, number] => [
      Math.cos(i * TAU / 4 + rotation) * size,
      Math.sin(i * TAU / 4 + rotation) * size * 0.36,
    ]);
    for (const [index, [x, y]] of ring.entries()) {
      const [nextX, nextY] = ring[(index + 1) % ring.length];
      for (const polarity of [-1, 1]) {
        const color = colors[(index + Number(polarity > 0)) % colors.length];
        pointPath(ctx, [[cx + x, cy + y], [cx + nextX, cy + nextY], [cx, cy + polarity * size * 1.33]]);
        ctx.fillStyle = color;
        ctx.globalAlpha = (0.14 + 0.28 * power) * (0.75 + y / size);
        ctx.fill();
        ctx.globalAlpha = 0.66 + power * 0.31;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6 + power * 1.8;
        ctx.stroke();
      }
    }
  }
}
