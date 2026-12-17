from pathlib import Path
for p in (Path("README.md"),Path("vgpu/performance.md")):
 s=p.read_text()
 token='\nRead the serial console **after launchd**.'
 assert s.count(token)==1
 addition="""- Another automatic cold boot timed out with partially loaded Home icons over a black background. A separate boot opened World Clock and completed 657 operations with two glass passes. A subsequent transition failed to compile a fixed-function fragment variant. I reproduced this class of compiler error with two specializations, covering boolean masks and three-channel gamma lookup. Both now pass WebGPU pipeline creation. The browser test covers 28 fixed-function cases in total, including maximum-channel and angular texture coordinates.

### Display handoff

The four-core browser path implements Carryseed’s `kPresent` request. The worker keeps up to two complete copies from the existing mapped Metal readback. The display selects the IOSurface by ID after the guest’s event wait. Only then can it acknowledge a copy and release the compositor’s buffer early. A missing, unsupported or retired surface goes through the original panel connection. The guest still receives its shared-memory writes. A successful transfer prints `Metal display copied IOSurface` once. The normal panel handles power and input in either mode.
"""
 if '### Display handoff' not in s:p.write_text(s.replace(token,addition+token))
