// R81 (user decision 2026-10-22): a seed grid that was not captured is looked at once more (pause, re-open, longer wait)
// and the report says why. Pure helper with fakes; nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sampleWithRetry,PROFILE_GRID_RETRY} from '../server/services/explore-training-job';

const shot=(image:string|null,posts=image?9:0)=>({image,posts:Array.from({length:posts},(_,i)=>i)});
function fakes(results:ReturnType<typeof shot>[],reopen:{ok:boolean;reason?:string}={ok:true}){
 const log:string[]=[];
 return {log,sample:async(w?:number)=>{log.push(`sample:${w??'default'}`);return results.shift()!;},reopen:async()=>{log.push('reopen');return reopen;},pause:async()=>{log.push('pause');}};
}

test('first capture has an image → no retry',async()=>{
 const f=fakes([shot('img')]);
 const r=await sampleWithRetry(f.sample,f.reopen,f.pause);
 assert.equal(r.sample.image,'img');assert.equal(r.gridRetried,false);assert.equal(r.gridReason,null);assert.deepEqual(f.log,['sample:default']);
});
test('no image → pause, re-open, sample again with the longer wait; success is used',async()=>{
 const f=fakes([shot(null),shot('img')]);
 const r=await sampleWithRetry(f.sample,f.reopen,f.pause);
 assert.deepEqual(f.log,['sample:default','pause','reopen',`sample:${PROFILE_GRID_RETRY.waitMs}`]);
 assert.equal(r.sample.image,'img');assert.equal(r.gridRetried,true);assert.equal(r.gridReason,null);
});
test('still nothing after the retry → the reason says no tiles / tiles without images; only one retry',async()=>{
 const a=fakes([shot(null,0),shot(null,0)]);
 const ra=await sampleWithRetry(a.sample,a.reopen,a.pause);
 assert.equal(ra.gridReason,'no_tiles');assert.equal(ra.gridRetried,true);assert.equal(a.log.filter(x=>x.startsWith('sample')).length,2);
 const b=fakes([shot(null,0),shot(null,9)]);
 assert.equal((await sampleWithRetry(b.sample,b.reopen,b.pause)).gridReason,'no_tile_images');
});
test('the re-open itself fails → no second capture; the reason names it',async()=>{
 const f=fakes([shot(null)],{ok:false,reason:'profile_unavailable'});
 const r=await sampleWithRetry(f.sample,f.reopen,f.pause);
 assert.equal(r.gridReason,'reopen_profile_unavailable');assert.deepEqual(f.log,['sample:default','pause','reopen']);
});
