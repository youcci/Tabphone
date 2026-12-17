from pathlib import Path
import collections,struct
raw=Path("curve/fixtures").read_bytes()
for i,j in enumerate([1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31,3]):
 vals=collections.Counter(hex(struct.unpack_from("<Q",raw,off+4+i*8)[0])for off in range(0,len(raw),284))
 print(j,len(vals),vals.most_common(1))
