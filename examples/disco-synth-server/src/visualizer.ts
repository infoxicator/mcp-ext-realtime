import { WebGLRenderer } from "three";
import { club } from "./club.js";
import { CanvasVisualizer } from "./fallback.js";
import type { Performance } from "./choreography.js";

export class DiscoVisualizer {
  readonly close: () => void;

  constructor(canvas: HTMLCanvasElement, read: () => Performance, syncDeck: (tick: number) => void) {
    const context = canvas.getContext("webgl2", { alpha: false, antialias: true });
    if (!context) {
      const fallback = new CanvasVisualizer(canvas, () => {
        const state = read();
        return { ...state, visuals: state.arrangement.visuals };
      }, syncDeck);
      this.close = () => fallback.close();
      return;
    }
    const renderer = new WebGLRenderer({ canvas, context });
    const stage = club(renderer);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let aspect = 0, frame = 0;
    const observer = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = canvas;
      aspect = h ? w/h : 0;
      renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
      renderer.setSize(w,h,false);
    });
    observer.observe(canvas);
    function draw() {
      frame = requestAnimationFrame(draw);
      const state = read();
      syncDeck(state.tick);
      if (aspect) stage.render(state,motion.matches,aspect);
    }
    draw();
    this.close = () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      stage.close();
    };
  }
}
