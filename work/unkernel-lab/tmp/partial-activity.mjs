import {readFileSync,writeFileSync} from 'node:fs';
import {activityReport,activitySummary} from '../report-activity.mjs';
import {analyze} from '../report-timeline.mjs';
const dir='tmp/next-'+process.argv[2]+'/';
const read=k=>readFileSync(dir+k,'utf8');
const trace=JSON.parse(read('timeline.json')),times=JSON.parse(read('intermediate.json')),failure=JSON.parse(read('failure.json'));
const bins=read('activity.jsonl').trim().split('\n').map(l=>JSON.parse(l));
const results=activityReport(trace,times,bins);
const event=failure.inputMs.at(-1),updates=failure.framesMs.slice(event.frame);
const {framesMs,inputMs,...options}=times;
const combined={complete:false,reason:failure.reason,
  description:'Statistics end at the last successful screen check. The failed gesture is excluded.',
  options,terminal:{...failure.lastStatus,updatesAfterLastInput:updates.length,
    firstSubsequentUpdateMs:updates[0]-event.ms},
  timing:analyze(trace,times),cpu:{summary:activitySummary(trace,times,bins,results),results}};
const data=JSON.stringify(combined,null,2)+'\n';
if(data.includes('/Users/'))throw Error('Local path');
writeFileSync('../../outputs/Tabphone-'+process.argv[3]+'.json',data);
