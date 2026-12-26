"""Pack Blender renders using ImageMagick, only needed when rebuilding assets."""
import json, os, subprocess
from pathlib import Path
src=Path(os.environ['PLATES'])
def magick(*args):
    return subprocess.check_output(['magick',*args])
atlas={}
layers=[]
y=0
for suffix in ['', '-lit']:
    for name in ['front','back']:
        key=name+suffix
        magick(src/(key+'.png'),'-strip','-quality','94','assets/'+key+'.jpg')
    for name in ['van','box',*[f'visitor{i}' for i in range(5)]]:
        key=name+suffix
        path=src/(key+'.png')
        w,h=map(int,magick('identify','-format','%w %h',path).split())
        atlas[key]=dict(width=w,height=h,y=y)
        layers.append(path)
        y+=h
magick('-background','none','-gravity','West',*layers,'-append','-strip','-depth','8','PNG32:assets/actors.png')
Path('assets/actors.json').write_text(json.dumps(atlas,indent=2)+'\n')
