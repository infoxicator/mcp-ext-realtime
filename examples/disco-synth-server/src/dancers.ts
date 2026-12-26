import * as T from "three";

// One draw per shape for the entire dance floor. Coordinates in metres, soles at y=0.
export function dancers(scene: T.Scene) {
  const sphere = new T.SphereGeometry(1, 12, 9);
  const taper = new T.CylinderGeometry(.72, 1, 1, 12);
  const surface = new T.MeshPhongMaterial({ shininess: 26, specular: 0x443353 });
  const forms = [sphere, taper].map(geometry => {
    const mesh = new T.InstancedMesh(geometry, surface, 440);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  });
  const dummy = new T.Object3D();
  const axis = new T.Vector3(0,1,0);
  const direction = new T.Vector3();
  const tint = new T.Color();
  const placement = new T.Matrix4();
  const result = new T.Matrix4();
  function add(shape: number, colour: number) {
    const mesh = forms[shape];
    dummy.updateMatrix();
    mesh.setMatrixAt(mesh.count, result.multiplyMatrices(placement, dummy.matrix));
    mesh.setColorAt(mesh.count++, tint.set(colour));
  }
  function oval(x: number,y: number,z: number,w: number,h: number,d: number,colour: number) {
    dummy.position.set(x,y,z);
    dummy.rotation.set(0,0,0);
    dummy.scale.set(w,h,d);
    add(0, colour);
  }
  type Pt = [number,number,number];
  function limb(a: Pt, b: Pt, r: number, colour: number, depth = r) {
    dummy.position.set(...a);
    direction.set(...b).sub(dummy.position);
    dummy.position.addScaledVector(direction,.5);
    dummy.scale.set(r,direction.length(),depth);
    dummy.quaternion.setFromUnitVectors(axis,direction.normalize());
    add(1,colour);
  }
  const positions = [
    [-2.5,1.3,.77], [2.4,1.5,-.88], [-1.12,-.4,-.54], [1.13,-.22,.42],
    [-4.25,.42,-.33], [4.1,.4,.32], [-.3,1.87,.53], [-5.68,2.4,.93], [5.67,2.15,-1],
    [-3.23,-1.45,.3],[3.3,-1.45,-.67],[-1.95,-1.8,.18],[2.12,-1.8,-1.1],
  ];
  const shade = new T.ShaderMaterial({
    transparent:true, depthWrite:false,
    vertexShader:`varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 v;void main(){gl_FragColor=vec4(.008,.003,.021,.87*(1.-smoothstep(.0,.5,length(v-.5))));}`,
  });
  const patch = new T.PlaneGeometry(1.67,1.1);
  for(const [x,z] of positions) {
    const shadow = new T.Mesh(patch,shade);
    shadow.rotation.x = -Math.PI/2;
    shadow.position.set(x,.001,z);
    scene.add(shadow);
  }
  return (beat: number, bass: number, clap: number) => {
    for (const mesh of forms) mesh.count = 0;
    positions.forEach(([x,z,angle], i) => {
      const t = Math.PI * beat + i * 1.18;
      const side = Math.sin(t), bounce = .5 + .5*Math.cos(t*2);
      const hip = .101*side, h = .95 - .072*bounce - bass*.055;
      const shoulder = hip*.5 + Math.sin(t+.95)*.055;
      const skin = [0x995337,0xcf8164,0x793d2d,0xc99472][i%4];
      const shirt = [0xffba57,0x3271ad,0xd94784,0x61bca9,0x1d152b,0x8744ca,0xe29dce][i%7];
      const pants = [0x211d30,0x19142a,0x674455,0x292341][i%4];
      const hair = i%5 === 1 ? 0x926241 : 0x18111b;
      placement.makeRotationY(Math.PI + angle + side*.2);
      placement.scale(direction.setScalar(.96 + (i%3)*.055));
      placement.setPosition(x,0,z);
      oval(hip,h,0,.191,.157,.142,pants);
      limb([hip,h-.025,0],[hip,h+.164,0],.18,shirt,.132);
      limb([shoulder,h+.47,0],[hip,h+.13,0],.195,shirt,.128);
      oval(shoulder,h+.425,0,.244,.124,.138,shirt);
      limb([shoulder,h+.48,0],[shoulder,h+.624,0],.077,skin);
      const head = shoulder + .031*side;
      oval(head,h+.69,.015,.118,.154,.133,skin);
      oval(head,h+.751,-.02,.133,.125,.152,hair);
      if (i%3 === 0) oval(head,h+.754,-.058,.207,.19,.191,hair);
      if (i%3 === 1) oval(head,h+.649,-.12,.154,.225,.106,hair);
      if (i%4 === 2) oval(head,h+.9,-.05,.092,.105,.101,hair);
      for (const k of [-1,1]) {
        const step = Math.max(0,k*side);
        const foot: Pt = [k*(.222+.073*step),.103+.061*step,.09*k];
        const knee: Pt = [k*.154+hip,.492,.125+.158*bounce+.074*step];
        limb([hip+k*.096,h,0],knee,.111,pants);
        oval(...knee,.092,.091,.092,pants);
        limb(foot,knee,i%2 ? .097 : .137,pants);
        oval(foot[0],foot[1]-.044,foot[2]+.057,.087,.061,.163,0x151221);
        const raise = .5+.5*Math.sin(t*.5+k*1.5);
        const reach = i%4===0 || k===(i%2 ? -1 : 1) ? raise : .06;
        const joint: Pt = [shoulder+k*.21,h+.414,0];
        const elbow: Pt = [shoulder+k*(.326+.16*reach),h+.124+.462*reach,.062+.087*side];
        const bend = .27*Math.cos(1.71*reach);
        const hand: Pt = [elbow[0]+k*(.062-.099*reach),elbow[1]+.265*Math.sin(1.71*reach)+.052*clap,elbow[2]+bend];
        limb(joint,elbow,.074,shirt);
        oval(...joint,.078,.084,.085,shirt);
        oval(...elbow,.057,.058,.058,skin);
        limb(elbow,hand,.06,skin);
        oval(...hand,.044,.077,.045,skin);
      }
    });
    for (const mesh of forms) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  };
}
