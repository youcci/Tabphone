from results import *
import collections
def timing(s):
 x=results(s); m=med(x)
 print(s,'all',cells(m), 'pass and gap',stats(x))
 print('later',cells(later(x)))
 print([tuple(round(f[0],3)for f in row)for row in x])
 print('work', [median(row[i][6] for row in x)for i in [0,1]])
 print('motion', [median(row[i][3] for row in x)for i in [0,1]])
if __name__=='__main__':
 for k in ['stacklink','smooth','inner','span']:timing(k)
