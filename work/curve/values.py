from pathlib import Path
import collections,json,struct
raw=Path("curve/fixtures").read_bytes()
for j in [4,8,12,16,20,24,28,32,36,40,44,48,52,60,64,68,72,76,84,88,92,96,100]:
 vals=collections.Counter(round(struct.unpack_from('<f',raw,off+172+j)[0],6)for off in range(0,len(raw),284))
 print(j,len(vals),vals.most_common(3))
