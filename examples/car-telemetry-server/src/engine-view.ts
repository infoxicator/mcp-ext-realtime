import * as T from "three";
import type { SimulatedFault } from "./protocol.js";
import { block } from "./coupe.js";

export const component: Record<SimulatedFault,string> = {
  vacuum_leak:"Intake vacuum hose", weak_fuel_pump:"Fuel delivery", ignition_misfire:"Ignition coil",
  cooling_fan:"Radiator fan", slipping_clutch:"Clutch plates",
};

export function cutaway(){
  const scene=new T.Scene();
  scene.background=new T.Color(0x07121d);
  const camera=new T.PerspectiveCamera(36,1,.05,60);
  const light=new T.DirectionalLight(0xbdeaff,3.8);
  light.position.set(1,4,3);
  scene.add(light,new T.HemisphereLight(0x8abcff,0x18283c,1.9));
  const grid=new T.GridHelper(16,60,0x315572,0x183149);
  grid.position.y=-.83;
  scene.add(grid);
  const steel=new T.MeshPhongMaterial({color:0x6889a0,shininess:47});
  const rubber=new T.MeshPhongMaterial({color:0x273b4d});
  const ghost=new T.MeshPhongMaterial({color:0x62ccff,transparent:true,opacity:.19,depthWrite:false});
  const parts=Object.fromEntries(Object.keys(component).map(k=>[k,new T.MeshPhongMaterial()])) as Record<SimulatedFault,T.MeshPhongMaterial>;
  function cylinder(x:number,y:number,z:number,r:number,h:number,m:T.Material){
    const part=new T.Mesh(new T.CylinderGeometry(r,r,h,32),m);
    scene.add(part);
    part.position.set(x,y,z);
    return part;
  }
  function hose(path:number[][],r:number,m:T.Material){
    const curve=new T.CatmullRomCurve3(path.map(([x,y,z])=>new T.Vector3(x,y,z)));
    scene.add(new T.Mesh(new T.TubeGeometry(curve,28,r,10,false),m));
  }
  block(scene,ghost,0,.026,0,1.73,1.08,.94,.096);
  block(scene,rubber,0,-.498,0,1.56,.171,.812,.078);
  block(scene,steel,0,.431,0,1.76,.125,.88,.042);
  for(let i=0;i<4;i++){
    const x=(i-1.5)*.394, y=i===0||i===3?.11:-.142;
    cylinder(x,y,0,.177,.235,steel);
    cylinder(x,y+.073,0,.18,.029,rubber);
    cylinder(x,-.267,0,.057,.436,steel);
    const coil=i===2?parts.ignition_misfire:rubber;
    cylinder(x,.562,0,.087,.326,coil);
    block(scene,coil,x,.728,0,.196,.1,.152,.025);
    hose([[x,.356,.281],[x,.32,.64],[x,-.176,.73],[.126,-.59,.5]],.061,steel);
  }
  hose([[-.72,.55,-.25],[-.888,.888,-.31],[-.335,.967,-.27],[.444,.938,-.244],[.769,.571,-.277]],.058,parts.vacuum_leak);
  cylinder(-1.28,.222,.45,.172,.677,parts.weak_fuel_pump);
  for(const y of [-.04,.494])cylinder(-1.28,y,.45,.179,.046,steel);
  hose([[-1.28,.57,.45],[-1.18,.822,.46],[-.479,.59,.326],[.71,.59,.325]],.032,parts.weak_fuel_pump);
  for(let i=0;i<5;i++){
    cylinder(1.005+i*.091,-.177,0,.427-i*.022,.077,i%2?steel:parts.slipping_clutch).rotation.z=Math.PI/2;
  }
  cylinder(1.55,-.177,0,.095,.46,steel).rotation.z=Math.PI/2;
  block(scene,ghost,-.78,-.19,1.16,1.17,1.1,.084,.05);
  for(let i=0;i<16;i++) block(scene,rubber,-1.318+i*.071,-.19,1.122,.017,1.08,.028);
  for(let i=0;i<7;i++){
    const angle=i*2*Math.PI/7;
    const blade=block(scene,parts.cooling_fan,-.78+Math.cos(angle)*.267,-.19+Math.sin(angle)*.267,1.253,.402,.132,.066,.029);
    blade.rotation.z=angle+.32;
  }
  cylinder(-.78,-.19,1.278,.124,.099,steel).rotation.x=Math.PI/2;
  return {scene,camera,update(answer:SimulatedFault,aspect:number){
    for(const [name,m] of Object.entries(parts)){
      m.color.set(name===answer?0xff6532:0x628ca0);
      m.emissive.set(name===answer?0xe4370a:0x001222);
    }
    camera.aspect=aspect;
    camera.position.set(2.84,2.1,4.432).multiplyScalar(Math.max(1,1.36/aspect));
    camera.lookAt(0,.068,.25);
    if(aspect>1.7)camera.setViewOffset(aspect*1000,1000,-aspect*165,0,aspect*1000,1000);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }};
}
