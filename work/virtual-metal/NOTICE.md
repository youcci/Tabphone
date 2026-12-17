# Guest graphics components

The guest plug-in is built from the included [reims-vgpu](https://github.com/steelbrain/reims-vgpu/tree/abc5591f05303feed659d4236edfdef15c03aec7) user-mode graphics bundle, headers and wire protocol, with Carryseed's iOS adaptations from patches 0007, 0008, 0009 and 0022 applied to guest files where applicable. See vendor/reims/LICENSE and vendor/reims/LICENSES. The upstream project offers GPL-2.0-or-later or LGPL-3.0-or-later.

The compatibility declarations, build recipe and baseline capability record (gpu/record/adreno840.igdv) come from [Carryseed](https://github.com/everettjf/carryseed/tree/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22). See COPYING. The browser replaces the advertised device name and disables native host extensions. The reference profile is an input for driver discovery. It does not describe WebGPU's full capabilities.

The local relay, test executable and adapted build recipe in this directory are distributed under GPL-3.0-or-later. The script builds the guest components with Xcode and LLVM and packs them into build/device.tar. Tabphone embeds this archive in its HTML. No Apple shader libraries or system disk files are included. The test executable runs inside the emulated system only.
