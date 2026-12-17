import fs from 'node:fs';
import {quartzLibrary} from '../app/quartz-library.mjs';
const fd=fs.openSync("inputs/data.img","r");
const lib=await quartzLibrary({size:fs.fstatSync(fd).size,slice:(start,end)=>({arrayBuffer(){const a=new Uint8Array(end-start);fs.readSync(fd,a,0,a.length,start);return a.buffer;}})});
process.stdout.write(lib);
