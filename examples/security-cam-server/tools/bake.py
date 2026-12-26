"""Generate the night camera plates. Run with Blender in background mode."""
import bpy as b, sys, math, random, os
from mathutils import Vector
from math import sin, cos, pi
from random import uniform as rand
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.render.engine='CYCLES'
s.cycles.samples=12
s.cycles.max_bounces=3
s.cycles.use_denoising=True
s.render.resolution_x=2112
s.render.resolution_y=1188
s.render.resolution_percentage=int(os.getenv("SIZE",100))
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
s.world=b.data.worlds.new("Sky")
s.world.use_nodes=True
s.world.node_tree.nodes['Background'].inputs[0].default_value=(.105,.161,.245,1)
out=os.path.join(os.environ['PLATES'], '')
random.seed(114)

def mat(color,rough=.52,tex=0,glow=0,metal=0):
    m=b.data.materials.new(str(color))
    m.use_nodes=True
    nodes=m.node_tree.nodes
    shader=nodes.get("Principled BSDF")
    rgb=tuple((int(color[i:i+2],16)/255)**2.2 for i in (0,2,4))+(1,)
    shader.inputs['Base Color'].default_value=rgb
    shader.inputs['Roughness'].default_value=rough
    shader.inputs['Metallic'].default_value=metal
    if glow:
        shader.inputs['Emission Color'].default_value=rgb
        shader.inputs['Emission Strength'].default_value=glow
    if tex:
        link=m.node_tree.links.new
        n=nodes.new("ShaderNodeTexNoise")
        link(nodes.new('ShaderNodeNewGeometry').outputs['Position'],n.inputs[0])
        n.inputs['Scale'].default_value=tex
        n.inputs['Detail'].default_value=7
        ramp=nodes.new("ShaderNodeValToRGB")
        a,c=ramp.color_ramp.elements
        a.position=.14
        a.color=tuple(v*.4 for v in rgb)
        c.position=.89
        c.color=rgb
        link(n.outputs[0],ramp.inputs[0])
        link(ramp.outputs[0],shader.inputs[0])
        bump=nodes.new("ShaderNodeBump")
        bump.inputs['Strength'].default_value=.38
        bump.inputs['Distance'].default_value= .014
        link(n.outputs[0],bump.inputs["Height"])
        link(bump.outputs[0],shader.inputs['Normal'])
    return m

def obj(data,p):
    o=b.data.objects.new(data.name,data)
    b.context.collection.objects.link(o)
    o.location=p
    return o

def aim(o,p):
    o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
    return o

def light(p,w,target=None,size=.16,c=(1,.63,.32)):
    d=b.data.lights.new('lamp','SPOT' if target else 'POINT')
    d.energy=w
    d.color=c
    d.shadow_soft_size=size
    o=obj(d,p)
    if target:
        d.spot_size=1.96
        d.spot_blend=.82
        aim(o,target)
    return o

def box(p,d,m,r=0,rot=(0,0,0)):
    x,y,z=[v*.5 for v in d]
    mesh=b.data.meshes.new("block")
    mesh.from_pydata([(i*x,j*y,k*z) for k in (-1,1) for j in (-1,1) for i in (-1,1)],[],[(0,2,3,1),(4,5,7,6),(0,1,5,4),(1,3,7,5),(3,2,6,7),(2,0,4,6)])
    mesh.materials.append(m)
    o=obj(mesh,p)
    o.rotation_euler=rot
    if r:
        bev=o.modifiers.new("edge","BEVEL")
        bev.width=r
        bev.segments=3
        bev.harden_normals=True
    return o

def ball(p,d,m,rot=(0,0,0)):
    b.ops.mesh.primitive_uv_sphere_add(segments=24,ring_count=14,location=p,rotation=rot)
    o=b.context.object
    o.scale=d
    o.data.materials.append(m)
    for f in o.data.polygons: f.use_smooth=True
    return o

def rod(a,c,r,m,r2=None):
    v=Vector(c)-Vector(a)
    b.ops.mesh.primitive_cone_add(vertices=32,radius1=r,radius2=r if r2 is None else r2,depth=v.length,location=Vector(a)+v*.5)
    o=b.context.object
    o.rotation_euler=v.to_track_quat('Z','Y').to_euler()
    o.data.materials.append(m)
    return o

camera=obj(b.data.cameras.new("CCTV"),(3.55,-10,3.85))
aim(camera,(0,-1,.61))
camera.data.lens=32
s.camera=camera
# Keep the world fill on reflective surfaces and darken only the sky.
nodes=s.world.node_tree.nodes
mix=nodes.new("ShaderNodeMixRGB")
s.world.node_tree.links.new(nodes.new("ShaderNodeLightPath").outputs[0],mix.inputs[0])
mix.inputs[1].default_value=(.105,.161,.245,1)
mix.inputs[2].default_value=(.012,.025,.052,1)
s.world.node_tree.links.new(mix.outputs[0],nodes['Background'].inputs[0])
dark=mat("212428",.34)
steel=mat("929899",.27,metal=.75)
wood=mat("a37450",.43,5)
wall=mat("afa79c",.7,4)
slate=mat("63666a",.39,3)
porcelain=mat("eae4d7")
glass=mat("213042",.11,metal=.5)
warm=mat("ffcf91",glow=15)
leaf=[mat(c,.46) for c in ["406128","294228","849045","1b3c23","647044"]]
concrete=[mat(c,.325,5.6) for c in ["a2a19e","9f9e99","a9a69f"]]
timber=[mat(c,.47,7) for c in ["845331","a1704d","70452e","966043"]]

def plant(x,y,z,w,h,n=1300):
    verts,faces=[],[]
    mesh=b.data.meshes.new('leaves')
    for i in range(n):
        t=rand(0,2*pi)
        q=rand(-1,1)
        l=rand(.48,1.08)
        a=w*l*(1-q*q)**.5
        v=Vector((cos(t)*a,sin(t)*a,h*l*q))
        d=Vector((rand(-.06,.06),rand(-.06,.06),rand(-.03,.095)))
        e=Vector((rand(-.029,.029),rand(-.03,.03),rand(-.015,.015)))
        verts.extend([v-d,v-e,v+d,v+e,v+Vector((0,0,.015))])
        for j in range(4): faces.append((5*i+j,5*i+(j+1)%4,5*i+4))
    mesh.from_pydata(verts,[],faces)
    for m in leaf: mesh.materials.append(m)
    for f in mesh.polygons: f.material_index=random.randrange(len(leaf))
    obj(mesh,(x,y,z))
    ball((x,y,z),(.68*w,.68*w,.68*h),leaf[3])

def pot(x,y,h):
    rod((x,y,0),(x,y,h),.19,dark,.31)
    rod((x,y,h-.05),(x,y,h+.01),.327,slate)
    plant(x,y,h+.27,.38,.38)

def window(x,y):
    box((x,y,1.56),(2,.18,1.82),dark,.03)
    box((x,y-.1,1.56),(1.89,.02,1.71),mat("f9ba76",glow=.55))
    for j in range(32):
        box((x,y-.14, .74+j*.052),(1.87,.043,.027),wood,.005,(-.31,0,0))
    for a in [-.94,0,.94]: box((x+a,y-.17,1.56),(.06,.095,1.81),dark)
    box((x,y-.19,.65),(2.09,.29,.07),slate)

def yard(patio):
    box((0,0,-.12),(35,40,.16),dark)
    for i in range(-9,10):
        for j in range(10):
            w,h=(1.34,.73) if patio else (2.12,1.82)
            box(((i+(.5 if patio and j%2 else 0))*w,-j*h-.2,-.045),(w-.009,h-.009,.09),random.choice(concrete),.005)
    if patio:
        for i in range(-62,66):
            box((.15*i,1.04,1.18),(.144,.102,2.36+rand(-.02,.02)),random.choice(timber),.008)
        for z in [.38,1.92,2.36]: box((0,.94,z),(18,.16,.098),wood)
        for x in range(-7,9,2): box((x,.87,1.22),(.17,.18,2.44),dark,.014)
        for i in range(-6,7):
            plant(i*1.25,1.9,2,1.12,rand(.7,1.85),2400)
        box((0,.72,1.12),(1.65,.13,2.23),dark)
        for i in range(-5,6): box((i*.142,.63,1.12),(.133,.08,2.08),timber[2],.006)
        box((.56,.54,1.07),(.28,.11,.08),steel,.02)
        for x in [-1,1]:
            box((x,.72,2.04),(.16,.29,.31),dark,.03)
            light((x,.44,1.89),45,(x,0,0))
        for i in range(-12,13):
            def cord(a): return (a*.47,.12,2.54+.34*(a/12)**2)
            rod(cord(i),cord(i+1),.01,dark)
            x,y,z=cord(i)
            rod((x,y,z-.11),(x,y,z),.023,dark)
            ball((x,y,z-.14),(.045,.045,.06),warm)
            if i%3==0: light((x,y,z-.22),6)
        cushion=mat("d3c5a6",.8,14)
        for j in range(3):
            y=-.42-j*.96
            box((-3.25,y,.23),(1,.94,.33),wood,.04)
            box((-3.2,y,.48),(.99,.93,.22),cushion,.09)
            box((-3.63,y,.84),(.24,.91,.77),cushion,.11,(0,-.18,0))
            box((-3.37,y,.78),(.3,.55,.49),slate,.13,(.28,.19,.12))
        for x in [-2.4,2.95]: pot(x,.04,.69)
        for x in [-1.77,1.72,3.9]: plant(x,.54,.36,.48,.56)
        for x in [3.3,4.1]:
            for y in [-1,-2.5]: box((x,y,.36),(.07,.07,.72),dark)
        for i in range(12): box((3.7,-.94-i*.15,.74),(1.16,.144,.062),wood,.008)
        pot(3.47,-3.15,.42)
    else:
        box((0,1.29,2.45),(19,1,5),wall)
        for i in range(20): box((0,.72,.13+i*.24),(18,.14,.231),wall,.006)
        box((-3.59,.07,1.51),(5.38,1.63,3.11),slate)
        box((-3.6,-.77,1.18),(4.97,.11,2.43),dark)
        for i in range(16):
            box((-3.61,-.85,.074+.147*i),(4.79,.084,.141),slate,.009)
        for x in [-5.37,-4.21,-3.05,-1.89]:
            box((x,-.905,2.04),(1.02,.09,.28),dark,.018)
            box((x,-.96,2.04),(.93,.02,.205),glass)
        box((0,-.25,2.98),(17,2.8,.24),dark,.02)
        for i in range(28): box((0,-1.58+.094*i,2.847),(16,.09,.03),wood)
        box((.12,.51,1.27),(1.86,.42,2.57),dark)
        box((.12,.254,1.24),(1.18,.12,2.42),wood,.021)
        for i in range(15): box((.12,.18,.104+i*.16),(1.12,.049,.153),timber[2],.005)
        for x in [-.63,.88]: box((x,.26,1.25),(.19,.12,2.31),glass)
        for z in [1.01,1.53]: box((.56,.101,z),(.038,.12,.038),steel)
        box((.56,.04,1.27),(.04,.04,.61),steel,.01)
        box((.15,-.08,.031),(1.39,.76,.065),dark,.018)
        window(3.54,.59)
        for x in [1.33,1.43,1.53,1.63,1.73,1.83,1.93,2.03]:
            box((x,.46,1.43),(.069,.52,2.86),wood)
        for x in [-4.25,-1.37,.14,3.55]:
            y=-1.24 if x<0 else -.54
            rod((x,y,2.81),(x,y,2.84),.094,warm)
            light((x,y,2.76),175 if x==.14 else 90,(x,y+.24,0))
        pot(1.48,-.32,.56)
        for x in [-1.12,1.79]:
            box((x,-1.01 if x<0 else .03,1.89),(.148,.16,.36),dark,.018)
            for k in [-1,1]:
                y=-1.01 if x<0 else .03
                box((x,y,1.89+.18*k),(.127,.14,.026),warm)
                light((x,y,1.89+.214*k),12,(x,y+.32,1.89+k))
        box((4.94,-.58,.18),(5.54,2,.4),slate,.04)
        for i in range(9): plant(2.61+i*.54,-.74,.61,.54,rand(.36,.79))
        for x in [2.78,4.24]:
            light((x,-1.35,.49),19,(x,-.82,1.25))
        for i in range(3):
            box((3.76,-2.13-i*.83,.018),(2.82,.74,.05),wall,.014)
    for j in range(5): plant(-5.84+j*.25,-4-j*.56,.25,.72,.63)
    for i in range(70):
        x,y=rand(-6,5),rand(-6,0)
        if abs(x)>1.9: box((x,y,.008),(.066,.031,.009),random.choice(timber),.004,(0,0,rand(0,6)))

def render(name):
    s.render.filepath=out+name+'.png'
    b.ops.render.render(write_still=True)

mode=sys.argv[-1]
if mode in ('front','back'):
    yard(mode=='back')
    render(mode)
    light((3.38,-9.6,3.75),1950,(0,-1,0),.24,(.78,.93,1)).data.spot_size=1.04
    render(mode+'-lit')

def package():
    paper=mat("cf975f",.59,39)
    tape=mat("e5bd83",.27)
    box((0,0,.209),(.69,.48,.416),paper,.009)
    box((0,0,.211),(.104,.484,.423),tape,.003)
    box((0,0,.423),(.004,.477,.002),wood)
    box((.17,-.05,.42),(.18,.23,.004),porcelain)
    for i in range(19):
        box((.104+.007*i,-.107,.424),(rand(.001,.006),.062,.003),dark)
    for i in range(4): box((.164,.036-.014*i,.423),(.112,.005,.002),dark)
    for i in range(2):
        x=-.257+.062*i
        box((x,-.241,.226),(.011,.004,.094),dark)
        for k in [-1,1]: box((x+.011*k,-.241,.26),(.011,.004,.039),dark,0,(0,-.7*k,0))
    box((-.226,-.241,.166),(.122,.003,.012),dark)

def person(phase):
    jacket=mat("be8549",.68,22)
    cuff=mat("795638",.78,19)
    denim=mat("344257",.7,28)
    skin=mat("be8067")
    hair=mat("2b201b",.63,38)
    cap=mat("26313b",.8,29)
    t=sin(phase)
    for k in [-1,1]:
        a=(.102*k,0,.906)
        knee=(.116*k,.05+k*.076,.525)
        foot=(.137*k,k*.145,.111)
        rod(a,knee,.112,denim,.084)
        ball(knee,(.086,.092,.093),denim)
        rod(knee,foot,.085,denim,.067)
        for i in range(3): ball((foot[0],foot[1]+.017,.159+i*.026),(.076,.083,.045),denim,(rand(-.22,.22),0,0))
        box((foot[0],foot[1]+.052,.036),(.149,.296,.057),slate,.028)
        box((foot[0],foot[1]+.052,.088),(.151,.29,.098),dark,.048)
    ball((0,0,.925),(.222,.167,.16),denim)
    lean=.033*t
    for i in range(6):
        ball((lean*i/6,0,.963+i*.083),(.222+i*.005,.16+.01*sin(i),.103),jacket)
    ball((lean,0,1.434),(.248,.152,.117),jacket)
    rod((lean,0,1.42),(lean,.02,1.64),.078,skin)
    ball((lean,.035,1.67),(.109,.13,.149),skin)
    ball((lean,.005,1.716),(.119,.127,.144),hair)
    ball((lean,.02,1.78),(.132,.156,.113),cap)
    ball((lean,.142,1.77),(.118,.115,.013),cap)
    box((lean,-.124,1.788),(.06,.013,.021),slate,.006)
    ball((lean,-.094,1.491),(.179,.128,.097),cuff)
    ball((lean,-.11,1.524),(.16,.116,.077),jacket)
    for k in [-1,1]:
        shoulder=(lean+.226*k,0,1.41)
        elbow=(lean+k*.307,.066 if k>0 else -.039,1.137 if k<0 else 1.286+.03*t)
        hand=(lean+k*.296,.055,.86) if k<0 else (lean+.278,.28+.066*t,1.5+.042*t)
        for p,q in [(shoulder,elbow),(elbow,hand)]:
            rod(p,q,.091,jacket,.074)
            ball(p,(.092,.106,.1),jacket)
        ball(hand,(.052,.056,.079),skin)
        ball((hand[0],hand[1]-.02,hand[2]+(.054 if k<0 else -.056)),(.067,.07,.058),cuff)
    # Sling bag
    box((lean,-.176,1.252),(.056,.035,.568),dark,.012,(0,.68,0))
    box((-.106,-.189,1.08),(.29,.103,.207),cap,.04,(0,.14,0))
    box((-.106,-.241,1.113),(.251,.021,.015),steel,.005,(0,.14,0))

def van():
    white=mat("deded6",.28,metal=.17)
    rubber=mat("101112",.73)
    stop=mat("fa2109",glow=3)
    head=mat("eeffff",glow=12)
    box((0,0,.406),(4.32,1.74,.277),dark,.106)
    box((-.498,0,1.294),(3.5,1.88,1.742),white,.167)
    box((1.44,0,.85),(1.54,1.857,.918),white,.15)
    box((1.516,0,1.618),(.126,1.72,1.061),glass,.054,(0,-.488,0))
    box((1.17,0,2.067),(.382,1.758,.147),white,.065)
    box((1.268,0,1.59),(.305,1.787,.856),dark,.041,(0,-.46,0))
    box((1.92,0,1.246),(.634,1.732,.143),white,.057,(0,.156,0))
    box((2.178,0,.763),(.122,1.863,.352),dark,.051)
    box((2.224,0,.961),(.045,.852,.33),dark,.018)
    box((2.257,0,.69),(.036,.5,.136),porcelain,.01)
    for i in range(5): box((2.247,0,.867+i*.056),(.015,.81,.012),steel)
    for k in [-1,1]:
        box((2.199,.654*k,1.04),(.101,.431,.148),head,.05)
        box((-2.206,.847*k,1.18),(.131,.172,.655),stop,.06)
        box((1.52,.864*k,1.618),(.128,.128,1.086),white,.048,(0,-.484,0))
        box((.947,.926*k,1.642),(.598,.055,.69),glass,.04)
        box((1.348,.9*k,1.57),(.31,.053,.64),glass,.032,(0,-.436,0))
        box((1.288,1.041*k,1.41),(.088,.346,.068),dark,.031)
        box((1.295,1.181*k,1.533),(.178,.135,.307),dark,.062)
        box((-.36,.937*k,.596),(3.749,.072,.149),dark,.014)
        for x in [.603,-1.202]:
            box((x,.939*k,1.422),(.013,.012,1.426),slate)
            box((x+.131,.953*k,1.18),(.167,.052,.045),dark,.02)
        box((-1.03,.944*k,1.339),(1.99,.022,.035),steel,.01)
        box((-1.164,.947*k,.974),(2.09,.018,.099),mat("cc6524"))
        for x in [-1.486,1.443]:
            def wheel(a,c,r,m): rod((x,a*k,.376),(x,c*k,.376),r,m)
            wheel(.79,.951,.424,rubber)
            wheel(.818,.99,.375,rubber)
            wheel(.99,1,.235,steel)
            wheel(1,1.012,.133,slate)
            wheel(1.012,1.023,.081,steel)
            for i in range(8):
                t=i*pi/4
                ball((x+.177*cos(t),1.004*k,.376+.177*sin(t)),(.034,.009,.034),dark)
    for i in range(5): box((-.562,-.62+i*.31,2.165),(2.96,.081,.026),white,.013)

if mode=='actors':
    s.render.film_transparent=True
    s.render.use_border=True
    s.render.use_crop_to_border=True
    s.cycles.samples=10
    light((-.4,.1,3.11),164)
    light((2,-4,2.9),99,None,1.8,(.94,.83,.68))
    light((-3,-3,3),124,None,1,(.61,.71,1))
    lamp=light((3,-8,3.75),1340,(0,-1,0),.24,(.78,.93,1))
    lamp.data.spot_size=1.04
    for name in ['box','van','visitor0','visitor1','visitor2','visitor3','visitor4']:
        existing=set(b.data.objects)
        if name=='box': package()
        elif name=='van': van()
        else: person(math.asin(int(name[-1])*.5-1))
        wide=name=='van'
        for o in set(b.data.objects)-existing:
            o.location+=Vector((-.5,-2.36,0) if wide else (0,-.58,0))
        b.context.view_layer.update()
        from bpy_extras.object_utils import world_to_camera_view
        corners=[world_to_camera_view(s,camera,o.matrix_world @ Vector(v)) for o in set(b.data.objects)-existing for v in o.bound_box]
        s.render.border_min_x=max(0,min(v.x for v in corners)-.004)
        s.render.border_min_y=max(0,min(v.y for v in corners)-.004)
        s.render.border_max_x=min(1,max(v.x for v in corners)+.004)
        s.render.border_max_y=min(1,max(v.y for v in corners)+.004)
        for lit in [False,True]:
            lamp.hide_render=not lit
            render(name+('-lit' if lit else ''))
        for o in set(b.data.objects)-existing: b.data.objects.remove(o,do_unlink=True)
