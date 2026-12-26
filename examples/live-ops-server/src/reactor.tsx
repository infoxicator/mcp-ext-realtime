import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { TEMPERATURE_THRESHOLD, type OpsStatus, type TelemetryTick } from "./ops-protocol.js";

type Readings = { tick?: TelemetryTick; status: OpsStatus | null; connected: boolean };

export function reactorState({tick,status,connected}: Readings) {
  const running = Boolean(connected && tick && status !== "estop" && tick.rpm > 0);
  const heat = Math.max(0, Math.min(1, ((tick?.tempC ?? 0) - 48) / (TEMPERATURE_THRESHOLD - 48)));
  return {
    running, heat,
    steam: running ? Math.max(0,Math.min(1,((tick?.tempC ?? 0)-65)/35)) : 0,
    power: running ? (tick?.loadPercent ?? 0) / 100 : 0,
    rpm: running ? tick!.rpm : 0,
  };
}

function vessel(renderer: T.WebGLRenderer) {
  const scene = new T.Scene();
  scene.fog = new T.FogExp2(0x0d1520,.043);
  scene.background = new T.Color(0x0d1520);
  const camera = new T.PerspectiveCamera(33,1,.1,80);
  const steel = new T.MeshPhongMaterial({color:0x788da0, specular:0x94a2af, shininess:56});
  const dark = new T.MeshPhongMaterial({color:0x1b2b3c, specular:0x465b64, shininess:48});
  const ceramic = new T.MeshPhongMaterial({color:0xc2d0d5, specular:0x647588, shininess:27});
  const brass = new T.MeshPhongMaterial({color:0xd08b41, specular:0x944922, shininess:39});
  const carbon = new T.MeshPhongMaterial({color:0x08121d, shininess:18});
  const glowing = new T.MeshBasicMaterial({fog:false});
  const core = new T.MeshPhongMaterial({color:0x365364,shininess:63});
  const rotor = new T.Group(), shield = new T.Group();
  scene.add(rotor,shield);
  const pieces = new T.Group();
  function piece(geometry:T.BufferGeometry,material:T.Material,x:number,y:number,z:number,parent=pieces) {
    const mesh = new T.Mesh(geometry,material);
    mesh.position.set(x,y,z);
    parent.add(mesh);
    return mesh;
  }
  function drum(material:T.Material,y:number,r:number,h:number,x=0,z=0,parent=pieces){
    return piece(new T.CylinderGeometry(r,r,h,r>.7?64:16),material,x,y,z,parent);
  }
  function pipe(points:number[][],radius:number,material:T.Material) {
    const path = new T.CatmullRomCurve3(points.map(([x,y,z])=>new T.Vector3(x,y,z)),false,"catmullrom",.36);
    piece(new T.TubeGeometry(path,44,radius,12,false),material,0,0,0);
  }
  // Armoured pedestal, pressure vessel and flanged inspection chamber.
  for(const [y,r,h,mat] of [
    [.065,1.94,.13,carbon],[.18,1.76,.13,dark],[.279,1.68,.06,steel],
    [.375,1.33,.16,carbon],[.507,1.23,.12,brass],[.696,1.21,.267,dark],
    [.879,1.32,.1,steel],[1.025,1.11,.22,carbon],[1.84,.77,1.57,core],
    [2.695,1.14,.167,carbon],[2.82,1.32,.088,steel],[3.032,1.21,.344,dark],
    [3.236,1.24,.058,brass],[3.34,1.18,.16,steel],[3.47,1.02,.105,dark],
    [3.56,.86,.077,carbon],[3.634,.86,.078,steel],
  ] as const) drum(mat,y,r,h);
  drum(steel,0,1.024,.185,0,0,shield);
  drum(dark,.09,1.037,.024,0,0,shield);
  for(let i=0;i<32;i++){
    const a=i*Math.PI/16, x=Math.sin(a),z=Math.cos(a);
    drum(steel,3.456,.051,.081,1.116*x,1.116*z);
    drum(steel,.326,.047,.058,1.54*x,1.54*z);
    drum(i%2?glowing:steel,1.85,.043,1.52,.823*x,.823*z);
    piece(new T.BoxGeometry(.111,.16,.045),i%4?steel:carbon,1.21*x,.67,1.21*z).rotation.y=a;
    if(i%4===0){
      drum(steel,1.84,.056,1.87,x*1.173,z*1.173);
      for(const y of [1.01,2.687]) drum(dark,y,.103,.182,x*1.173,z*1.173);
      piece(new T.BoxGeometry(.18,.22,.21),ceramic,x*1.156,3.046,z*1.156).rotation.y=a;
      piece(new T.BoxGeometry(.058,.123,.022),carbon,x*1.262,3.046,z*1.262).rotation.y=a;
    }
  }
  for(const y of [.425,.808,1.12,2.58,2.908,3.526]) drum(glowing,y,y<1?1.29:y>3?.891:1.218,.026);
  for(let j=0;j<7;j++){
    piece(new T.TorusGeometry(.924,.019,8,64),steel,0,1.25+.195*j,0).rotation.x=Math.PI/2;
  }
  // A cutaway at the top exposes the turbine. Rotation is slowed to avoid aliasing.
  rotor.position.y=3.665;
  drum(dark,.01,.212,.133,0,0,rotor);
  for(let i=0;i<10;i++){
    const a=i*Math.PI*.2;
    const blade=piece(new T.BoxGeometry(.165,.042,.502),steel,.475*Math.sin(a),.015,.475*Math.cos(a),rotor);
    blade.rotation.set(.21,a+.32,.37,"YXZ");
  }
  for(const k of [-1,1]){
    for(const z of [-.54,.41]){
      pipe([[k*1.1,3.11,z],[k*1.55,3.11,z],[k*1.83,2.82,z],[k*1.83,.905,z],[k*1.58,.619,z],[k*1.135,.619,z]],.127,steel);
      for(const y of [1.05,1.17,2.56,2.68]) drum(dark,y,.167,.063,k*1.824,z);
      drum(brass,1.77,.144,.16,k*1.866,z);
    }
    const x=k*2.39;
    drum(dark,1.15,.36,2.19,x);
    drum(steel,1.28,.372,1.31,x);
    for(const y of [.26,.54,1.97,2.19])drum(carbon,y,.401,.073,x);
    drum(brass,2.26,.283,.074,x);
    drum(steel,2.48,.152,.39,x);
    drum(dark,2.65,.21,.084,x);
    drum(carbon,2.698,.138,.016,x);
    pipe([[k*.912,3.31,-.42],[k*1.56,3.53,-.42],[k*2.43,3.48,-.64],[k*2.61,2.94,-.66],[k*2.388,1.46,-.206]],.066,brass);
    pipe([[k*1.22,.313,.03],[k*2.298,.313,0],[k*3.48,.14,-.138],[k*3.48,.139,-3.96]],.085,steel);
    drum(dark,.11,.21,.205,k*3.48,-3.96);
    drum(brass,.213,.143,.031,k*3.48,-3.96);
    for(let i=0;i<8;i++){
      piece(new T.BoxGeometry(.103,.058,.03),i%2?dark:glowing,x,.905+i*.097,.377);
    }
  }
  // Batch static geometry by material, keeping emissive parts addressable.
  for(const mat of [steel,dark,ceramic,brass,carbon,glowing,core]){
    const geometry:T.BufferGeometry[]=[];
    for(const part of pieces.children) {
      if(!(part instanceof T.Mesh)||part.material!==mat)continue;
      part.updateMatrix();
      geometry.push(part.geometry.applyMatrix4(part.matrix));
    }
    scene.add(new T.Mesh(mergeGeometries(geometry),mat));
  }
  const floor = new T.GridHelper(30,46,0x26374d,0x213246);
  scene.add(floor);
  const sun = new T.DirectionalLight(0xffefd9,2.32);
  sun.position.set(-4,7,3);
  const back = new T.DirectionalLight(0x80bfff,3.46);
  back.position.set(1,3,-4);
  const bounce = new T.PointLight(0x6cebe1,3,7);
  bounce.position.set(.4,1.76,1.64);
  scene.add(new T.HemisphereLight(0xc3d9fa,0x203856,1.04),sun,back,bounce);
  const glowCanvas=document.createElement("canvas");
  glowCanvas.width=glowCanvas.height=128;
  const brush=glowCanvas.getContext("2d")!;
  const gradient=brush.createRadialGradient(64,64,0,64,64,64);
  gradient.addColorStop(0,"#fff");
  gradient.addColorStop(.39,"#ffffff73");
  gradient.addColorStop(1,"#ffffff00");
  brush.fillStyle=gradient;
  brush.fillRect(0,0,128,128);
  const glowMap=new T.CanvasTexture(glowCanvas);
  const spread=new T.Sprite(new T.SpriteMaterial({map:glowMap,blending:T.AdditiveBlending,depthWrite:false}));
  spread.position.set(.41,1.834,1.02);
  spread.scale.set(3.43,2.89,1);
  scene.add(spread);
  const steam=Array.from({length:44},()=>{
    const puff=new T.Sprite(new T.SpriteMaterial({map:glowMap,depthWrite:false,color:0xdfecff}));
    scene.add(puff);
    return puff;
  });
  const cold=new T.Color(0x38efd6),warm=new T.Color(0xffa43e),hot=new T.Color(0xff3717);
  let angle=0, time=0;
  return {
    draw(readings:Readings,aspect:number,dt:number,still:boolean){
      const {heat,power,rpm,running,steam:vent}=reactorState(readings);
      if(!still) {
        angle+=dt*rpm*Math.PI/1800;
        time+=dt;
      }
      rotor.rotation.y=angle;
      shield.scale.y=running?1:7.8;
      shield.position.y=running?2.52:1.84;
      if(running) glowing.color.copy(cold).lerp(warm,Math.min(1,heat*1.63)).lerp(hot,Math.max(0,heat*2.6-1.6));
      else glowing.color.set(0x243647);
      core.emissive.copy(glowing.color).multiplyScalar(power);
      bounce.intensity=8*power;
      bounce.color.copy(glowing.color);
      spread.material.color.copy(glowing.color);
      spread.material.opacity=.29*power;
      steam.forEach((puff,i)=>{
        puff.visible=vent>0;
        if(!puff.visible)return;
        const sign=i%2?1:-1;
        const f=(time*.76+i*.618)%1;
        const drift=Math.sin(i*28+f*3)*.258*f;
        puff.position.set(sign*(2.39+f*.42)+drift,2.695+f*1.924,.085*Math.sin(i*31));
        puff.scale.setScalar(.212+f*.916);
        puff.material.opacity=vent*(1-f)*.286;
      });
      camera.aspect=aspect;
      camera.position.set(3.34,5.23,8.48).multiplyScalar(Math.max(1,1.243/aspect));
      camera.lookAt(0,1.846,0);
      camera.updateProjectionMatrix();
      renderer.render(scene,camera);
    },
    close(){
      scene.traverse(o=>{
        if(o instanceof T.Mesh || o instanceof T.GridHelper || o instanceof T.Sprite){
          if(!(o instanceof T.Sprite))o.geometry.dispose();
          o.material.dispose();
        }
      });
      glowMap.dispose();
      renderer.dispose();
    },
  };
}

export function Reactor(props:Readings) {
  const ref=useRef<HTMLCanvasElement>(null);
  const latest=useRef(props);
  const [unavailable,setUnavailable]=useState(false);
  useEffect(()=>{latest.current=props;},[props]);
  useEffect(()=>{
    const canvas=ref.current!;
    const context=canvas.getContext("webgl2",{antialias:true});
    if(!context){setUnavailable(true);return;}
    const renderer=new T.WebGLRenderer({canvas,context});
    const model=vessel(renderer);
    const motion=matchMedia("(prefers-reduced-motion: reduce)");
    let aspect=0,frame=0,last=0;
    const size=new ResizeObserver(()=>{
      const {clientWidth:w,clientHeight:h}=canvas;
      aspect=h?w/h:0;
      renderer.setPixelRatio(Math.min(2,devicePixelRatio));
      renderer.setSize(w,h,false);
    });
    size.observe(canvas);
    function draw(now:number){
      frame=requestAnimationFrame(draw);
      if(aspect)model.draw(latest.current,aspect,Math.min(.05,(now-last)/1000),motion.matches);
      last=now;
    }
    frame=requestAnimationFrame(draw);
    return ()=>{cancelAnimationFrame(frame);size.disconnect();model.close();};
  },[]);
  return <div className="panel reactor-model">
    <canvas ref={ref} aria-label="Reactor vessel and turbine" />
    {unavailable && <span>3D view requires WebGL 2</span>}
  </div>;
}
