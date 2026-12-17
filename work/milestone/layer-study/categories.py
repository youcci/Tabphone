from walk import *
cats={}
for cat in ptrs('__objc_catlist'):
 try:
  ext=cstr(pointer(cat))
  cl=pointer(cat+8)
  cls=cstr(pointer((pointer(cl+32)&~7)+24))
 except:continue
 for m in (pointer(cat+16),pointer(cat+24)):
  if m==0 or m&1: continue
  for c,a,n,i in list_methods(cls,m):
   name=cstr(origin+n)
   cats[i]=c+'('+ext+')::'+name
   named[i]=cats[i]
if __name__=='__main__':
 for i,name in cats.items():
  if re.search(sys.argv[1],name):print(hex(i),digest(i),finish(i)-i,name)
