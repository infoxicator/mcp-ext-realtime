import * as T from "three";
import { dancers } from "./dancers.js";
import { cues, type Performance } from "./choreography.js";

const PI = Math.PI;
const vertexShader = `
  varying vec2 v;
  void main() {
    v=uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
const paletteShader = `
  varying vec2 v;
  uniform vec3 a,b,c;
  uniform float power,beat,kick,root;
  float noise(vec2 p){return fract(sin(dot(p,vec2(79.4,351.7)))*4375.3);}
`;

// UVs are fixed to the geometry. The mirror tiles sample a moving, quantised light field.
const mirrors = paletteShader + `
  void main(){
    vec2 grid=vec2(58.,30.);
    vec2 cell=floor(v*grid);
    vec2 ang=cell/grid*vec2(6.283,3.14159);
    float r=noise(cell);
    float stripe=sin(ang.x*6.+ang.y*2.+beat*.48+r*.9);
    float flash=pow(max(0.,stripe),9.)*pow(r,2.);
    vec3 col=mix(a,c,.5+.5*cos(ang.x*4.+ang.y*7.));
    col=mix(col,b,step(.6,r)*.6);
    vec2 q=abs(fract(v*grid)-.5);
    float bevel=1.-smoothstep(.42,.5,max(q.x,q.y));
    gl_FragColor=vec4((.06+sqrt(col)*(.1+r*.43)+flash*1.95)*(.46+.54*bevel)*power,1.);
  }`;
const floorShader = paletteShader + `
  uniform float mode;
  void main(){
    vec2 p=(v-.5)*vec2(32.,24.);
    vec2 g=p*1.3;
    vec2 tile=floor(g);
    vec2 f=abs(fract(g)-.5);
    float edge=max(f.x,f.y);
    float dist=length(tile+vec2(.5,1.));
    float sweep=.5+.5*cos(dist*.9-beat*1.57+root*.52);
    float r=noise(tile);
    vec3 tint=mix(a,b,smoothstep(.15,.83,r));
    tint=mix(tint,c,smoothstep(.78,.93,r));
    float glow=.12+.4*sweep+.27*kick;
    if(mode==2.) glow=.07+.65*smoothstep(.432,.48,edge);
    if(mode==3.) glow=.1+.43*pow(sweep,4.);
    float border=1.-smoothstep(.46,.51,edge);
    float reflections=pow(abs(cos(p.x*1.32+.18*sin(p.y*20.))),14.)*.15;
    vec3 light=sqrt(tint)*(border*glow*(.52+.71*r)+reflections);
    gl_FragColor=vec4(vec3(.035,.025,.077)+light*power*(1.-smoothstep(4.,12.,length(p))),1.);
  }`;
const beamVertex = `
  varying vec2 v;
  varying float falloff;
  void main() {
    v=uv;
    vec4 pos=modelViewMatrix*vec4(position,1.);
    falloff=abs(dot(normalize(normalMatrix*normal),normalize(pos.xyz)));
    gl_Position=projectionMatrix*pos;
  }`;
const beamShader = `
  varying float falloff;
  varying vec2 v;
  uniform vec3 tint;
  uniform float strength;
  void main(){
    float fade=pow(v.y,1.65);
    gl_FragColor=vec4(sqrt(tint),strength*smoothstep(.02,.52,falloff)*(.12+fade)*smoothstep(0.,.26,v.y));
  }`;

export function club(renderer: T.WebGLRenderer) {
  const scene = new T.Scene();
  scene.background = new T.Color(0x070514);
  scene.fog = new T.FogExp2(0x110b24,.048);
  const camera = new T.PerspectiveCamera(42,1,.1,80);
  const dance = dancers(scene);
  const uniforms = {
    a:{value:new T.Color()}, b:{value:new T.Color()}, c:{value:new T.Color()},
    power:{value:1}, beat:{value:0}, kick:{value:0}, root:{value:0}, mode:{value:0},
  };
  const colours = [uniforms.a.value, uniforms.b.value, uniforms.c.value];
  const neon = Array.from({length:5},()=>new T.MeshBasicMaterial());
  const black = new T.MeshPhongMaterial({color:0x15131f, shininess:32});
  const rim = new T.MeshPhongMaterial({color:0x494353, shininess:55});
  const cube = new T.BoxGeometry();
  function mesh(geo: T.BufferGeometry, mat: T.Material, x: number,y: number,z: number, parent: T.Object3D = scene) {
    const item = new T.Mesh(geo,mat);
    parent.add(item);
    item.position.set(x,y,z);
    return item;
  }
  function box(x:number,y:number,z:number,w:number,h:number,d:number,mat:T.Material,parent?:T.Object3D) {
    const item = mesh(cube,mat,x,y,z,parent);
    item.scale.set(w,h,d);
    return item;
  }
  const floor = mesh(new T.PlaneGeometry(32,24),new T.ShaderMaterial({uniforms,vertexShader,fragmentShader:floorShader}),0,-.013,0);
  floor.rotation.x = -PI/2;
  scene.add(new T.HemisphereLight(0xffdeef,0x523a92,.54));
  const key = new T.DirectionalLight(0xffffff,3.8);
  key.position.set(6,5,-5);
  scene.add(key);
  const fill = new T.DirectionalLight(0xffffff,1.12);
  fill.position.set(-5,3,-2);
  scene.add(fill);

  const halo = new T.PlaneGeometry(1,1);
  function glow(x:number,y:number,z:number,width:number,colour:T.Color,opacity:number) {
    const mat = new T.ShaderMaterial({vertexShader,uniforms:{tint:{value:colour},opacity:{value:opacity}},
      fragmentShader:`varying vec2 v;uniform vec3 tint;uniform float opacity;
        void main(){float r=length(v-.5)*2.;gl_FragColor=vec4(sqrt(tint),opacity*pow(max(0.,1.-r),3.));}`,
      transparent:true,blending:T.AdditiveBlending,depthWrite:false});
    const disc = mesh(halo,mat,x,y,z);
    disc.scale.setScalar(width);
    return disc;
  }
  const ball = mesh(new T.SphereGeometry(.79,64,40),new T.ShaderMaterial({uniforms,vertexShader,fragmentShader:mirrors}),0,3.52,-.72);
  box(0,5.08,-.72,.026,2.4,.026,rim);
  glow(0,3.52,-1.62,6,colours[0],.85);
  glow(-.46,3.93,-.12,1.07,new T.Color(0xe5faff),1.6);
  glow(.48,3.12,-.06,.78,colours[2],1.45);
  for(const k of [-1,1]) {
    glow(k*2,1.29,-3.3,8,colours[k+1],.58);
    glow(k*3.86,.52,-2.36,3.6,colours[1],1.48);
    for(let i=0;i<8;i++) {
      box(k*(3.28+.17*i),.32,-2.4,.109,.081,.12,neon[i%5]);
    }
  }
  const modes = Array.from({length:4},()=>new T.Group());
  scene.add(...modes);
  // Architectural portals and a fan of triangular lasers share the stage opening.
  for (const mode of [0,3]) {
    const sides = mode===0 ? 8 : 3;
    const ring = new T.TorusGeometry(1,.006,6,sides);
    for(let i=0;i<14;i++){
      const portal = mesh(ring,neon[i%5],0,mode===0?2.45:1.75,-3.9-i*1.45,modes[mode]);
      portal.scale.set(mode===0?6.6:5.7,mode===0?3.5:4.7,1);
    }
  }
  for(let i=0;i<8;i++){
    const ring = mesh(new T.TorusGeometry(1.65+i*.62,.018,6,96),neon[i%5],0,3.5,-5-i*.45,modes[1]);
    ring.scale.x = 1.65;
  }
  const stars = new T.BufferGeometry();
  const dots = Array.from({length:2600},(_,i)=>[Math.sin(i*37)*26,Math.sin(i*11)*11+3,-5-(i%127)*.19]);
  stars.setAttribute("position",new T.Float32BufferAttribute(dots.flat(),3));
  modes[2].add(new T.Points(stars,new T.PointsMaterial({color:0xeeffff,size:.049,fog:false})));
  const planet = mesh(new T.IcosahedronGeometry(3.7,1),new T.MeshBasicMaterial({wireframe:true,color:0x78ffee}),0,3.1,-9,modes[2]);
  const cones:T.Mesh[]=[];
  for(const k of [-1,1]) {
    const stack = new T.Group();
    stack.position.set(k*5.38,0,-1.32);
    stack.rotation.y=-k*.26;
    scene.add(stack);
    for(let i=0;i<3;i++){
      const y=.58+i*1.15;
      box(0,y,0,1.26,1.13,1.04,black,stack);
      box(0,y,.532,1.14,1.04,.024,rim,stack);
      const woofer = mesh(new T.CylinderGeometry(.422,.481,.132,40),black,0,y,.609,stack);
      woofer.rotation.x = PI/2;
      mesh(new T.TorusGeometry(.446,.016,8,48),neon[k+1],0,y,.674,stack);
      cones.push(mesh(new T.SphereGeometry(.192,20,12),rim,0,y,.66,stack));
    }
    for(let i=0;i<11;i++) {
      const x=k*(6.73+i*.346);
      box(x,2.5,-3,.086,5,.075,neon[i%5]);
      box(x,2.5,-3.14,.33,5.1,.19,black);
    }
    glow(k*5,2,-3.3,9,colours[k+1],.54);
  }
  const beams = Array.from({length:10},(_,i)=>{
    const x=(i-4.5)*1.78;
    const tint=colours[i%3];
    box(x,5.21,-1.75,.41,.42,.41,black);
    const mat=new T.ShaderMaterial({
      vertexShader:beamVertex,fragmentShader:beamShader,transparent:true,blending:T.AdditiveBlending,depthWrite:false,
      uniforms:{tint:{value:tint},strength:{value:1}},
    });
    const cone=mesh(new T.CylinderGeometry(.072,1.21,1,24,1,true),mat,x,5,-1.75);
    glow(x,5,-1.64,2.32,tint,1.36);
    mesh(new T.SphereGeometry(.111,10,8),neon[i%3],x,5,-1.75);
    const pool=glow(x,.003,0,4,tint,.58);
    pool.rotation.x=-PI/2;
    return {cone,mat,pool,x};
  });
  box(0,5.56,-1.75,22,.13,.22,rim);
  const up = new T.Vector3(0,1,0), dir = new T.Vector3();
  const themes = ["neon-tunnel","disco-ball","starfield-grid","laser-prism"];
  return {
    render(state:Performance,still:boolean,aspect:number) {
      const { beat, root, kick, clap, bass, wash, sparkle, lead, haze, energy } = cues(state,still);
      const {theme,palette,intensity}=state.arrangement.visuals;
      const mode=themes.indexOf(theme);
      modes.forEach((g,i)=>{g.visible=mode===i;});
      const power=.33+.81*intensity;
      neon.forEach((m,i)=>{
        m.color.set(palette[i%palette.length]);
        if(i<3) colours[i].copy(m.color);
        m.color.multiplyScalar(power*(1+.58*wash+.35*lead));
      });
      uniforms.mode.value=mode;
      uniforms.beat.value=beat;
      uniforms.root.value=root;
      uniforms.kick.value=kick;
      uniforms.power.value=power;
      key.color.copy(colours[2]);
      fill.color.copy(colours[1]);
      ball.rotation.y=beat*.23;
      ball.scale.setScalar((mode===1?1.38:.92)+.05*sparkle);
      planet.rotation.y=beat*.082;
      modes[mode].children.forEach((portal,i)=>{
        if(mode===0) portal.rotation.z=PI/8+i*.038+.14*Math.sin(i*.48+beat*PI/4);
        if(mode===3) portal.rotation.z=PI/2+.24*Math.sin(i*.36+beat*PI/4);
      });
      for(const driver of cones) driver.scale.z=.47+bass*.67;
      beams.forEach(({cone,mat,pool,x},i)=>{
        const sweep=Math.sin(beat*PI/4+i*1.19+mode);
        const tx=x*.53+sweep*3.23;
        const tz=1.86+1.49*Math.cos(beat*PI/8+i*1.37);
        dir.set(x-tx,5,-1.75-tz);
        cone.position.set((x+tx)*.5,2.5,(tz-1.75)*.5);
        cone.scale.set(mode===3?.18:1,dir.length(),mode===3?.18:1);
        cone.quaternion.setFromUnitVectors(up,dir.normalize());
        mat.uniforms.strength.value=power*(.35+haze+.24*clap+.26*energy+.18*lead);
        pool.position.set(tx,.004,tz);
      });
      dance(beat,bass,clap);
      camera.aspect=aspect;
      camera.fov=aspect<1.6 ? 55 : 42;
      camera.position.set((still?0:1.62*Math.sin(beat*PI/8)),2.05+.43*Math.cos(beat*PI/4),7.92+Math.max(0,1.44-aspect)*3+.47*Math.cos(beat*PI/4));
      camera.lookAt(0,2.18,-.36);
      camera.updateProjectionMatrix();
      renderer.render(scene,camera);
    },
    close(){
      scene.traverse(o=>{
        if(o instanceof T.Mesh || o instanceof T.Points){
          o.geometry.dispose();
          o.material.dispose();
          if(o instanceof T.InstancedMesh) o.dispose();
        }
      });
      renderer.dispose();
    },
  };
}
