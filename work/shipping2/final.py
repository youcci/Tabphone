from pathlib import Path
import hashlib,re
out=Path('../outputs')
digest=hashlib.sha256((out/'Tabphone.html').read_bytes()).hexdigest()
assert digest==hashlib.sha256(Path('shipping2/Tabphone.html').read_bytes()).hexdigest()
raw=Path('shipping2/cold.log').read_text().splitlines()
assert not any(re.search('rejected|halted|^Error|guest fault|abort_with',l,re.I) for l in raw)
assert raw[-1]=='Inputs unchanged, only initial request.'
lines=['Selected system events from the final Chromium cold boot','Tabphone.html SHA-256 '+digest,'','The harness sampled the browser console. Repeated lines can occur when the console scrolls.','Actions are browser input events. A guest shader is recorded after its WebGPU submission and shared writes complete.','']
for i,line in enumerate(raw):
 if line.startswith(('Cold launchd','action ','WAKE','Inputs unchanged','[GPU] Metal display copied')):
  lines.append(line)
 if 'guest breakpoint' in line:
  lines.append('Guest breakpoint in chronod during startup. The boot continued.')
 if line.startswith('[GPU] QuartzCore glass executed:'):
  lines.append(line)
  if i+1<len(raw) and raw[i+1].startswith('[GPU] WebGPU completed'):lines.append(raw[i+1])
 if 'displacement_map_lph' in line or '3762 Metal ops' in line:lines.append(line)
(out/'Tabphone-Metal-run.txt').write_text('\n'.join(lines)+'\n')
for p in (Path("README.md"),Path("vgpu/performance.md")):
 s=p.read_text()
 token='### What the cold boots showed'
 assert s.count(token)==1
 addition="""### Final standalone build

I used a fresh Chromium session with four browser cores, a 1170 × 2532 display, Experimental Metal enabled, no checkpoint and a disposable write overlay. The unmodified HTML completed the following sequence in a single boot. It took about 11½ minutes to reach full-color Home and about 19 minutes through the last return Home, including waits between test steps. The wallpaper appeared after the icons. Some apps took tens of seconds to open. These timings describe one run on this Mac.

| Screen or action | Verified on the delivered page |
| --- | --- |
| Home | Loaded the wallpaper, app icons and dock and completed both distance-texture and analytical background draws. The display acknowledged a direct IOSurface copy. |
| Control Center over Home | The controls showed colors from the wallpaper. One submission using both background families contained 1,984 operations. |
| Calculator | Opened from Control Center in about 50 seconds. Entering 7 + 5 produced 12. The menu used `displacement_map_lph` and glass draws. Scientific mode reopened the menu over the keypad. Returning Home completed a 3,762-operation submission. |
| Clock | Opened World Clock. Switching to Stopwatch completed 617- and 928-operation submissions with `glass_foreground_sdf_lph`. Returned Home. |
| Settings | Opened Settings, scrolled the list and opened Control Center. The same controls showed a gray, blurred list beneath them. Dismissed the panel and returned to full-color Home. |

The browser log contained no rejected Metal buffers, calls or pipelines during this run. The harness saw one HTTP request for the page and no subsequent HTTP requests. All three input modification times were unchanged. The log still reported a guest breakpoint in the ChronoCore service. A successful run does not establish support for all apps, builds or GPU operations. The images of the stock interfaces show this run. The older startup probe and Apple logo images are separate.

"""
 if '### Final standalone build' not in s:s=s.replace(token,addition+token)
 s=s.replace(' The Home, Settings and Control Center over Settings screenshots are from that run.','')
 s=s.replace(' The screenshots with “Metal” in their names show these browser tests. Earlier diagnostic messages can still appear in the console after a successful retry.','')
 if p.name=='performance.md' and '[Selected boot and GPU events]' not in s:s=s.replace('[Scientific Calculator menu](Tabphone-Metal-Calculator-Menu.png)','[Scientific Calculator menu](Tabphone-Metal-Calculator-Menu.png) · [Selected boot and GPU events](Tabphone-Metal-run.txt)')
 p.write_text(s)
