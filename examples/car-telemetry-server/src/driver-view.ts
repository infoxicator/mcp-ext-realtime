import * as T from "three";
import { highway } from "./highway.js";
import { drawRoad, type Travel } from "./road.js";
import type { SimulatedFault } from "./protocol.js";
import { cutaway } from "./engine-view.js";

export type CameraMode = "Chase" | "Cockpit" | "X-ray";

export function driverView(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("webgl2",{antialias:true,alpha:false});
  if (!context) return null;
  const renderer = new T.WebGLRenderer({canvas,context});
  const route = highway();
  let engine: ReturnType<typeof cutaway> | undefined;
  let aspect = 0;
  const observer = new ResizeObserver(()=>{
    const {clientWidth:w,clientHeight:h} = canvas;
    aspect = h ? w/h : 0;
    renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
    renderer.setSize(w,h,false);
  });
  observer.observe(canvas);
  return {
    draw(road:ReturnType<Travel["advance"]>, mode:CameraMode, answer?:SimulatedFault) {
      if (!aspect) return;
      if (mode==="X-ray" && answer) {
        engine ??= cutaway();
        engine.update(answer,aspect);
        renderer.render(engine.scene,engine.camera);
      } else {
        route.render(road,mode==="Cockpit",aspect);
        renderer.render(route.scene,route.camera);
      }
    },
    close(){
      observer.disconnect();
      for(const stage of [route,engine]) stage?.scene.traverse(o=>{
        if(o instanceof T.Mesh || o instanceof T.GridHelper){
          o.geometry.dispose();
          o.material.dispose();
          if(o instanceof T.InstancedMesh)o.dispose();
        }
      });
      route.disposeTextures();
      renderer.dispose();
    },
  };
}

export function fallback(canvas: HTMLCanvasElement,road: ReturnType<Travel["advance"]>) {
  const context=canvas.getContext("2d");
  if(!context)return;
  const scale=Math.min(2,devicePixelRatio);
  const {clientWidth:w,clientHeight:h}=canvas;
  if(canvas.width!==Math.round(w*scale)||canvas.height!==Math.round(h*scale)){
    canvas.width=Math.round(w*scale);
    canvas.height=Math.round(h*scale);
  }
  context.setTransform(scale,0,0,scale,0,0);
  drawRoad(context,w,h,road);
}
