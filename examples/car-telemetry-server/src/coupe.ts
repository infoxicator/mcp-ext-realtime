import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export function block(parent:T.Object3D, mat:T.Material, x:number,y:number,z:number, w:number,h:number,d:number,r=0) {
  const shape = r ? new RoundedBoxGeometry(w,h,d,2,r) : new T.BoxGeometry(w,h,d);
  const object = new T.Mesh(shape,mat);
  object.position.set(x,y,z);
  parent.add(object);
  return object;
}

export function coupe(scene:T.Scene) {
  const body = new T.Group(), cabin = new T.Group();
  scene.add(body,cabin);
  const paint = new T.MeshPhongMaterial({color:0x608498,specular:0xaccfe8,shininess:62});
  const glass = new T.MeshPhongMaterial({color:0x0b1626,specular:0x4c879c,shininess:25});
  const trim = new T.MeshPhongMaterial({color:0x10131c,shininess:22});
  const alloy = new T.MeshPhongMaterial({color:0xaebeca,shininess:45});
  const tail = new T.MeshBasicMaterial({color:0xff281c});
  const lens = new T.MeshBasicMaterial({color:0x640707});
  const beam = new T.MeshBasicMaterial({color:0xe6faff});
  // Cross sections follow the fenders, belt line, glasshouse and fastback roof.
  function shell(rows:number[][], material:T.Material) {
    const xyz:number[]=[], indices:number[]=[];
    for(const [z,w,lo,hi,top] of rows) {
      const row = xyz.length/3;
      const profile = [[0,hi],[top*.77,hi-.012],[top,hi-.046],[w*.984,lo+(hi-lo)*.71],[w,lo+(hi-lo)*.53],[w*.965,lo+.045],[w*.89,lo],[0,lo]];
      for(const k of [-1,1]) {
        for(const [x,y] of k<0?profile:[...profile].reverse()) xyz.push(k*x,y,z);
      }
      if(row) for(let j=0;j<15;j++){
        const a=row+j;
        indices.push(a-16,a,a+1,a-16,a+1,a-15);
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position",new T.Float32BufferAttribute(xyz,3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    material.side=T.DoubleSide;
    body.add(new T.Mesh(geo,material));
  }
  shell([[-2.23,.71,.24,.68,.67],[-2.05,.94,.18,.79,.78],[-1.42,.97,.16,.89,.84],
    [-.78,.922,.15,.87,.82],[.52,.917,.15,.92,.79],[1.28,.986,.15,1.005,.84],
    [1.87,.97,.17,.98,.85],[2.12,.91,.24,.936,.77]],paint);
  shell([[-1.26,.79,.768,.84,.68],[-.52,.807,.816,1.34,.619],[-.21,.811,.83,1.409,.635],
    [.48,.826,.85,1.4,.62],[1.47,.84,.877,1.026,.689],[1.61,.78,.894,.966,.66]],glass);
  block(body,paint,0,1.384,.104,1.29,.061,.975,.03);
  block(body,paint,0,.573,2.073,1.828,.689,.188,.088);
  block(body,trim,0,.74,2.154,1.796,.217,.092,.044);
  block(body,paint,0,.949,2.057,1.787,.052,.21,.023);
  block(body,lens,0,.777,2.206,1.66,.067,.017,.008);
  block(body,tail,0,.783,2.217,1.628,.016,.011);
  block(body,trim,0,.29,2.166,1.66,.237,.104,.047);
  block(body,trim,0,.51,2.174,.596,.192,.042,.018);
  block(body,alloy,0,.513,2.201,.463,.122,.014,.006);
  for(let i=-3;i<=3;i++) block(body,trim,.054*i,.515,2.21,.029,.063,.008);
  for(let i=-3;i<=3;i++) block(body,trim,i*.125,.203,2.188,.025,.146,.119);
  const wheels:T.Group[]=[];
  for(const k of [-1,1]) {
    const pillar=block(body,paint,.697*k,1.166,.998,.115,.096,1.243,.046);
    pillar.rotation.x=.395;
    pillar.rotation.y=k*.096;
    block(body,paint,.982*k,1,-.616,.248,.111,.16,.05);
    block(body,trim,.887*k,.971,-.616,.18,.055,.085);
    block(body,trim,.908*k,.194,.013,.067,.102,2.26,.026);
    block(body,tail,.681*k,.748,2.216,.36,.078,.028,.013);
    for(let i=0;i<5;i++) block(body,tail,k*(.532+i*.068),.704,2.22,.025,.063,.014).rotation.z=-.42*k;
    block(body,beam,.698*k,.589,-2.14,.36,.097,.123,.032);
    for(const r of [.084,.061]) {
      const pipe=new T.Mesh(new T.CylinderGeometry(r,r,.17,24),r>.07?alloy:trim);
      pipe.rotation.x=Math.PI/2;
      pipe.position.set(k*.622,.284,2.18-r*.3);
      body.add(pipe);
    }
    for(const z of [-1.395,1.389]) {
      const wheel=new T.Group();
      body.add(wheel);
      wheel.position.set(.899*k,.345,z);
      wheels.push(wheel);
      for(const r of [.354,.241,.205]) {
        const part=new T.Mesh(new T.CylinderGeometry(r,r,.255-r*.16,36),r===.241?alloy:trim);
        part.rotation.z=Math.PI/2;
        wheel.add(part);
      }
      for(let j=0;j<5;j++) block(wheel,alloy,k*.122,0,0,.024,.422,.026).rotation.x=j*Math.PI/5;
    }
  }
  // The wheel and coaming sit inside the near plane of the chase camera.
  block(cabin,trim,0,.898,-.88,2,.277,.67,.092);
  block(cabin,paint,0,.969,-1.47,1.85,.077,1.43,.037).rotation.x=-.062;
  const steering=new T.Group();
  cabin.add(steering);
  steering.position.set(-.32,1.027,-.485);
  const ring=new T.Mesh(new T.TorusGeometry(.221,.022,12,56),trim);
  steering.add(ring);
  block(steering,alloy,0,0,0,.434,.033,.036,.012);
  block(steering,trim,0,.008,0,.21,.138,.084,.035);
  for(const k of [-1,1]){
    block(cabin,trim,.79*k,1.36,-.799,.114,1.06,.127,.046).rotation.x=.67;
    block(cabin,alloy,.549*k,.94,-.574,.598,.009,.017);
  }
  block(cabin,trim,.08,1.554,-.771,.342,.103,.057,.024);
  block(cabin,glass,.08,1.554,-.738,.315,.084,.018,.009);
  return {body,update(cockpit:boolean,distance:number,braking:boolean,lamps:boolean,turn:number){
    body.visible=!cockpit;
    cabin.visible=cockpit;
    steering.rotation.z=-turn*2.7;
    for(const wheel of wheels) wheel.rotation.x=-distance/.345;
    tail.color.set(braking?0xff9682:lamps?0xff2b21:0x771019);
  }};
}
