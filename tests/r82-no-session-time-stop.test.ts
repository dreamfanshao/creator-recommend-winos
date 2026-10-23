// R82 (user decision 2026-10-22: "不要设置会话时间，没找到一直找"): reaching the end of a session's collection window while
// the last batch is still being scored / read is a normal end (results kept), and a session that ran out of time never
// ends the run — the next session follows. Fakes only; nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AppError} from '../server/core/errors';
import {runExploreCollect,type CollectDeps,type CollectRow,type ObservedPost} from '../server/services/explore-collect';
import {SESSION_DROP} from '../server/services/explore-training.service';

const post=(code:string,author:string):ObservedPost=>({code,image:'data:image/jpeg;base64,x',caption:'c',author,following:null,paid:false,coverUrl:null,mediaType:'photo'});
test('the window ends while a batch is being scored → the collection ends normally ("采集时间用完"), earlier accepted rows stay',async()=>{
 let round=0;const rows:CollectRow[]=[];
 const d:CollectDeps={target:50,now:()=>0,end:10*3600_000,guard:async()=>{},acceptedBefore:new Set(),scoredBefore:new Set(),
  exclude:{self:'me',seeds:new Set(),followed:new Set()},
  sample:async()=>{round++;return [post(`code${round}a`,`artist${round}a`),post(`code${round}b`,`artist${round}b`)];},
  score:async posts=>{if(round>=2)throw new AppError('session_deadline','会话时间已用完',409);
   return {byCode:new Map(posts.map((p,k)=>[p.code,{index:k+1,score:80,reason:'ok',imageEvidence:'img',captionEvidence:'',criteriaMet:[1],brandOrShop:false,ad:false}])),restricted:false};},
  save:async r=>{rows.push(r);},stopRestricted:async()=>{throw new Error('restricted');}};
 const r=await runExploreCollect(d);
 assert.equal(r.stopReason,'采集时间用完');assert.equal(r.accepted,2);assert.equal(rows.filter(x=>x.verdict==='accepted').length,2);
});
test('other errors still propagate (a cancellation is not swallowed)',async()=>{
 const d:CollectDeps={target:50,now:()=>0,end:10*3600_000,guard:async()=>{throw new AppError('cancelled','任务已取消',409);},acceptedBefore:new Set(),scoredBefore:new Set(),
  exclude:{self:'me',seeds:new Set(),followed:new Set()},sample:async()=>[],score:async()=>({byCode:new Map(),restricted:false}),save:async()=>{},stopRestricted:async()=>{}};
 await assert.rejects(runExploreCollect(d),(e:any)=>e.code==='cancelled');
});
test('a session that ran out of time is handled like a dropped one (next session, no run failure)',()=>{
 assert.ok(SESSION_DROP.errors.includes('session_deadline'));
});
