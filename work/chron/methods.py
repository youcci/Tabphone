from maps import *
def db(name):
 d=globals().copy()
 d['__name__']='scan'
 # Resolve the shared selector base once from QuartzCore.
 code=src[src.index('base=next'):].replace("'QuartzCore'",repr(name))
 code=code[:code.index('symtab=')]+code[code.index('def uleb'):].replace('def uleb','syms={}\ndef uleb')
 exec(code,d)
 return d
def classes(d):
 code=Path('milestone/layer-study/classes.py').read_text()
 code=code[code.index('def pointer'):].replace('sel=ptrs(\'__objc_selrefs\');se=set(sel)','')
 code=code[:code.index('met=list')]+'\n'
 exec(code,d)
 return d
if __name__=='__main__':
 d=db('QuartzCore')
 exec(Path('milestone/layer-study/classes.py').read_text().split('from q import *')[1],d)
 origin=d['origin']; print('origin',hex(origin))
 Path('chron/origin').write_text(str(origin))
 for name in ['UIKitCore','Gestures','SpringBoardHome']:
  print('module',name,flush=True)
  d=classes(db(name))
  ss=[]
  for c,a,n,i in d['methods']:
   if c in ['UIApplication','UIWindow','UIGestureRecognizer','UIPanGestureRecognizer','UITapGestureRecognizer','UITouch','UIEvent','UIEventFetcher','UIEventDispatcher','_UIEventDeferringManager','SBIconController','SBIconView','SBIconScrollView']:
    label=d['cstr'](origin+n)
    if re.search('gesture|touch|event|pan|highlight|press|tap|drag|position|launch|select|offset',label,re.I):ss.append(f'{i:x} {c}::{label}')
  Path('chron/'+name+'.txt').write_text('\n'.join(sorted(ss)))
  print(len(ss),flush=True)
