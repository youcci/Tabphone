import sys
rows=open('milestone/ms-warm.log').read().splitlines()
src=open('milestone/wshares.py').read().replace(" q=json", " if int(l.split()[1])//1000//5<max(0,(int(rows[next(i for i in range(-1,-len(rows),-1) if rows[i].startswith('TRACE '))].split()[1])//1000//5)-1):continue\n q=json")
exec(src)
