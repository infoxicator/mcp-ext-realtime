import * as T from "three";
import { conifers } from "./trees.js";
import { coupe } from "./coupe.js";
import type { Travel } from "./road.js";
import { roadSprite, type RoadSprite } from "./road-sprites.js";

type Road = ReturnType<Travel["advance"]>;
const bend=(m:number)=>11*Math.sin(m/210)+5*Math.sin(m/83);
const hash=(n:number)=>Math.abs(Math.sin(n*234.1)*32768)%1;
const vertexShader=`
  varying vec3 p;
  void main(){p=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}
`;
const asphalt=`
  varying vec3 p;
  uniform float metres, heading, lamps, brakes;
  float bend(float m){return 11.*sin(m/210.)+5.*sin(m/83.);}
  float grain(vec2 q){return fract(sin(dot(floor(q),vec2(23.84,42.71)))*34536.);}
  void main(){
    float z=-p.z,m=metres+z;
    float x=p.x-bend(m)+bend(metres)+z*heading+1.75;
    float side=abs(x);
    float dist=length(p.xz);
    float noise=grain(vec2(x,m)*64.)*.17+grain(vec2(x,m)*18.)*.17;
    float beam=smoothstep(2.,7.,z)*exp(-max(0.,z-14.)*.046)*lamps;
    float cone=1.-smoothstep(.42,1.,abs(abs(p.x)-.76)/max(.3,1.+z*.32));
    float pool=exp(-length(vec2(x-2.85,mod(m+18.,36.)-18.))*.32);
    vec3 lighting=vec3(.094,.118,.165)+vec3(.49,.514,.522)*cone*beam+pool*vec3(.55,.35,.17);
    float shoulder=smoothstep(3.55,3.67,side);
    vec3 surface=mix(vec3(.69,.7,.76),vec3(.31,.38,.36),shoulder);
    float aa=min(.19,.01+fwidth(x));
    float marking=1.-smoothstep(.034,.06+aa,abs(side-3.34));
    if(mod(m,12.)<4.) marking+=1.-smoothstep(.046,.068+aa,side);
    surface+=vec3(marking)*1.23;
    vec3 col=surface*lighting*(.72+noise);
    float rear=exp(-abs(abs(p.x)-.684)*5.-abs(z+2.25)*.99)*step(z,-1.83);
    col+=vec3(.76,.044,.022)*rear*(.325*lamps+.58*brakes);
    col*=.24+.76*smoothstep(.35,1.35,length(p.xz*vec2(.9,.48)));
    col=mix(col,vec3(.205,.251,.332),smoothstep(27.,166.,dist));
    gl_FragColor=vec4(col,1.);
  }`;
const sky=`
  varying vec3 p;
  void main(){
    vec3 d=normalize(p-cameraPosition);
    float h=max(.0,d.y);
    vec3 col=mix(vec3(.051,.098,.195),vec3(.345,.446,.596),exp(-h*7.));
    col+=vec3(.36,.14,.036)*exp(-h*19.);
    float a=length(d-vec3(.323,.156,-.933));
    col+=vec3(.91,.855,.726)*(1.-smoothstep(.022,.023,a)+.22*exp(-a*16.));
    vec2 id=floor(d.xy*470.);
    float dotLight=fract(sin(dot(id,vec2(25.21,92.01)))*19435.84);
    if(dotLight>.9983) col+=.42*smoothstep(.04,.31,h);
    gl_FragColor=vec4(col,1.);
  }`;

export function highway(){
  const scene=new T.Scene();
  scene.fog=new T.FogExp2(0x394765,.013);
  const camera=new T.PerspectiveCamera(42,1,.04,490);
  const vehicle=coupe(scene);
  scene.add(new T.HemisphereLight(0xc4dbff,0x303443,1.72));
  const moon=new T.DirectionalLight(0x99ccff,2.28);
  moon.position.set(6,6,-3);
  const amber=new T.DirectionalLight(0xffbf89,1.22);
  amber.position.set(-5,3,3);
  scene.add(moon,amber);
  const uniforms={metres:{value:0},heading:{value:0},lamps:{value:1},brakes:{value:0}};
  const plane=new T.Mesh(new T.PlaneGeometry(480,460),new T.ShaderMaterial({vertexShader,fragmentShader:asphalt,uniforms}));
  plane.rotation.x=-Math.PI/2;
  scene.add(plane);
  scene.add(new T.Mesh(new T.SphereGeometry(325,32,24),new T.ShaderMaterial({vertexShader,fragmentShader:sky,side:T.BackSide})));

  const transform=new T.Object3D();
  // Cross two cutout planes per conifer so the forest retains depth on bends.
  const needles=new T.CanvasTexture(conifers()[2].dark);
  needles.colorSpace=T.SRGBColorSpace;
  const pine=new T.PlaneGeometry(1,1);
  function batch(geometry:T.BufferGeometry,material:T.Material,count:number){
    const mesh=new T.InstancedMesh(geometry,material,count);
    mesh.frustumCulled=false;
    scene.add(mesh);
    return mesh;
  }
  const box=new T.BoxGeometry();
  const steel=new T.MeshPhongMaterial({color:0x596777});
  const trees=batch(pine,new T.MeshBasicMaterial({map:needles,side:T.DoubleSide,alphaTest:.32}),900);
  const trunks=batch(box,new T.MeshLambertMaterial({color:0x201a1b}),450);
  const poles=batch(box,steel,160);
  const strips=batch(box,new T.MeshBasicMaterial({color:0xffc48a}),100);
  const halos=batch(new T.PlaneGeometry(1,1),new T.ShaderMaterial({
    transparent:true,blending:T.AdditiveBlending,depthWrite:false,
    vertexShader:`
      varying vec2 v;
      void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}
    `,
    fragmentShader:`
      varying vec2 v;
      void main(){
        float r=length(v-.5);
        gl_FragColor=vec4(1.,.622,.248,.57*pow(max(0.,1.-2.*r),3.));
      }
    `,
  }),10);
  const oncoming=new T.Group();
  for(const k of [-1,1]){
    const lamp=new T.Mesh(new T.SphereGeometry(.142,10,8),new T.MeshBasicMaterial({color:0xffedce}));
    lamp.position.set(k*.722,.665,0);
    oncoming.add(lamp);
  }
  scene.add(oncoming);
  const sceneryTextures = new Map<RoadSprite, T.DataTexture>();
  const scenery = {
    "speed-sign": new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ alphaTest: 0.45, fog: false })),
    deer: new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ alphaTest: 0.45, fog: false })),
  };
  scene.add(...Object.values(scenery));

  function textureFor(sprite: RoadSprite): T.DataTexture {
    const cached = sceneryTextures.get(sprite);
    if (cached) return cached;
    const texture = new T.DataTexture(sprite.pixels, sprite.width, sprite.height);
    texture.colorSpace = T.SRGBColorSpace;
    texture.flipY = true;
    texture.magFilter = T.LinearFilter;
    texture.minFilter = T.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    sceneryTextures.set(sprite, texture);
    return texture;
  }
  const batches=[trees,trunks,poles,strips,halos];
  function put(mesh:T.InstancedMesh,x:number,y:number,z:number,w:number,h:number,d:number,angle=0){
    transform.position.set(x,y,-z);
    transform.rotation.y=angle;
    transform.scale.set(w,h,d);
    transform.updateMatrix();
    mesh.setMatrixAt(mesh.count++,transform.matrix);
  }
  // Pools of light and reflector posts repeat at fixed world coordinates.
  function render(road:Road, cockpit:boolean, aspect:number){
    const {distance,braking,lamps,grade,speed}=road;
    const origin=bend(distance), heading=(bend(distance+14)-origin)/14;
    const center=(z:number)=>bend(distance+z)-origin-heading*z-1.75;
    uniforms.metres.value=distance;
    uniforms.heading.value=heading;
    uniforms.lamps.value=Number(lamps);
    uniforms.brakes.value=Number(braking);
    vehicle.update(cockpit,distance,braking,lamps,center(35)+1.75);
    for(const mesh of batches)mesh.count=0;
    for(const k of [-1,1]) {
      for(let i=-5;i<190;i++) {
        const id=Math.floor(distance/1.26)+i;
        const seed=id*2+k*3217;
        const z=id*1.26-distance;
        const x=center(z)+k*(5.65+hash(seed)*21);
        const h=4+hash(seed+9)*12;
        put(trunks,x,h*.23,z,.245,h*.46,.26);
        put(trees,x,h*.5,z,h*.54,h,1,seed);
        put(trees,x,h*.5,z,h*.54,h,1,seed+Math.PI/2);
      }
      for(let i=-1;i<=29;i++){
        const id=Math.floor(distance/6)+i, z=id*6-distance;
        const x=center(z)+k*3.97;
        put(poles,x,.392,z,.099,.784,.09);
        put(strips,x,.73,z+.002,.112,.117,.11);
        const delta=center(z+6)-center(z);
        put(poles,x+.5*delta,.485,z+3,.099,.168,6.055,-Math.atan(delta/6));
        if(k===1 && id%6===0){
          put(poles,x+.51,3.82,z,.09,7.64,.09);
          put(poles,x-.465,7.61,z,2.04,.082,.086);
          put(strips,x-1.226,7.53,z,.703,.109,.274);
          put(halos,x-1.226,7.49,z-.18,6.6,6.6,1);
        }
      }
    }
    for(const mesh of batches)mesh.instanceMatrix.needsUpdate=true;
    oncoming.position.set(center(road.oncoming)-1.75,0,-road.oncoming);
    scenery["speed-sign"].visible = scenery.deer.visible = false;
    for (const object of road.roadObjects) {
      const mesh = scenery[object.kind];
      const sprite = roadSprite(object);
      mesh.visible = true;
      if (!mesh.material.map) mesh.material.needsUpdate = true;
      mesh.material.map = textureFor(sprite);
      mesh.scale.set(sprite.metresWide, sprite.metresTall, 1);
      mesh.position.set(center(object.z) + 1.75 + object.x, sprite.metresTall / 2, -object.z);
    }
    amber.intensity=.7+2.2*Math.exp(-Math.abs((distance+18)%36-18)*.244);
    const bob=Math.min(1,speed/12)*Math.sin(distance*.95)*.007;
    camera.aspect=aspect;
    camera.fov=cockpit?61:aspect<1.4?55:39;
    if(cockpit){
      camera.position.set(-.32,1.32+bob,.069);
      camera.lookAt(-.24,1.097+grade*3,-5);
    }else{
      camera.position.set(1.48,2.48+bob,7.38);
      camera.lookAt(0,1.02+grade*3,-1.68);
    }
    if(aspect>1.75) camera.setViewOffset(1000*aspect,1000,-aspect*(cockpit?55:112),0,1000*aspect,1000);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }
  return {
    camera, scene, render,
    disposeTextures() {
      needles.dispose();
      for (const texture of sceneryTextures.values()) texture.dispose();
    },
  };
}
