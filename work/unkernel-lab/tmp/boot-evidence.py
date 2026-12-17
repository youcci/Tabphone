from pathlib import Path
import re
def events(path):
    full=Path(path).read_text(errors='replace')
    data=full.split('Darwin Bootstrapper Version',1)[1]
    result=[]
    wanted=r'\[GPU\] (?:QuartzCore glass executed:|WebGPU completed (?:848|852) |Metal display copied|.*[Rr]ejected|.*link failed)|\[VM\] (?:19s|649s)|ikernel: (?:guest breakpoint|panel link|.*CollectionsPoster.*host signal)|Home verified|Icon grid only|App frame |Clock verified|Lock Screen verified|Unlock attempt before wallpaper|\[VM\] Available RAM'
    for l in data.splitlines():
        if re.search(wanted,l) and l.strip() not in result:result.append(l.strip())
    frames=re.findall(r"t: (\d+(?:\.\d+)?),\s+frames: '(\d+)',\s+glass: ([^\r\n}]+)",data)
    for i,rec in enumerate(frames):
        if i==0 or i==len(frames)-1 or rec[2]!=frames[i-1][2]:
            result.append(f'Observation at {rec[0]} s   frame {rec[1]}   glass {rec[2].strip()}')
    return '\n'.join(result)
out=Path('../../outputs/Tabphone-unkernel-system.txt')
out.write_text('Selected browser observations after launchd\nRepeated console lines have been removed. The last rows of each group show changes to the glass indicator and the final frame observed by the boot loop.\n\nWorkspace Carryseed 8b8d85c   3072 MiB   4 CPUs\n'+events('final-boot.log')+'\n\nCarryseed 0.3.1 guest   3840 MiB   4 CPUs\n'+events('new-boot.log')+'\n')
out.write_text(out.read_text()+'\nCarryseed 0.3.1 guest   3840 MiB   4 CPUs   1/8 guest clock\n'+events('paced-final.log')+'\n')
