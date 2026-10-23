// R64 recommendation collection rules (native Explore only, author from the post's own record, 0–100 score, ≥60 accepted,
// unique authors, honest "not judged"). Every page / AI effect is faked; the scoring fake keys strictly by post code.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {COLLECT,runExploreCollect,type CollectDeps,type CollectRow,type ObservedPost} from '../server/services/explore-collect';
import type {TileScore} from '../server/ai/explore-training-intelligence';

const post=(code:string,author:string|null,o:Partial<ObservedPost>={}):ObservedPost=>({code,image:'data:image/jpeg;base64,x',caption:`caption ${code}`,author,following:null,paid:false,coverUrl:null,mediaType:'photo',...o});
const sc=(score:unknown,o:Partial<TileScore>={}):Omit<TileScore,'index'>=>({score:typeof score==='number'&&Number.isInteger(score)&&score>=0&&score<=100?score:null,reason:`r${String(score)}`,imageEvidence:'oil painting of a figure',captionEvidence:'',criteriaMet:[1,2],brandOrShop:false,ad:false,...o});

function fake(rounds:ObservedPost[][],scoreOf:(p:ObservedPost)=>Omit<TileScore,'index'>|null,o:Partial<CollectDeps>={}){
 let t=0,i=0;const rows:CollectRow[]=[],batches:number[]=[];
 const d:CollectDeps={target:50,now:()=>t,end:10*3600_000,guard:async()=>{},acceptedBefore:new Set(),scoredBefore:new Set(),
  exclude:{self:'me_acc',seeds:new Set(['seed_a']),followed:new Set(['followed_x'])},
  sample:async()=>{t+=30_000;return rounds[i++]??[];},
  score:async posts=>{batches.push(posts.length);t+=10_000;const byCode=new Map<string,TileScore>();posts.forEach((p,k)=>{const s=scoreOf(p);if(s)byCode.set(p.code,{index:k+1,...s});});return {byCode,restricted:false};},
  save:async r=>{rows.push(r);},stopRestricted:async()=>{throw new Error('restricted');},...o};
 return {d,rows,batches};
}

test('threshold: 60 accepted, 59 not, a missing / non-integer / out-of-range score is "not judged" (never accepted, never a default)',async()=>{
 const scores:Record<string,unknown>={c60:60,c59:59,cnull:null,cfrac:72.5,cstr:'88',c101:101};
 const {d,rows}=fake([[post('c60','a60'),post('c59','a59'),post('cnull','anull'),post('cfrac','afrac'),post('cstr','astr'),post('c101','a101')]],p=>p.code==='cnull'?null:sc(scores[p.code]));
 const r=await runExploreCollect(d);
 const by=(c:string)=>rows.find(x=>x.post.code===c)!;
 assert.equal(by('c60').verdict,'accepted');assert.equal(by('c60').score,60);
 assert.equal(by('c59').verdict,'below_threshold');assert.equal(by('c59').score,59);
 for(const c of ['cnull','cfrac','cstr','c101']){assert.equal(by(c).verdict,'unscored',c);assert.equal(by(c).score,null,c);}
 assert.equal(r.accepted,1);assert.equal(r.belowThreshold,1);assert.equal(r.unscored.aiFailed+r.unscored.invalidScore,4);
});

test('a high score without image evidence is not accepted; no author / no image → not judged; ad / brand / self / seed / followed excluded',async()=>{
 const {d,rows}=fake([[post('n1',null),post('n2','a2',{image:null}),post('n3','me_acc'),post('n4','seed_a'),post('n5','followed_x'),post('n6','a6',{following:true}),
  post('n7','a7',{paid:true}),post('n8','a8'),post('n9','a9'),post('n10','a10')]],
  p=>p.code==='n8'?sc(95,{brandOrShop:true}):p.code==='n9'?sc(95,{ad:true}):p.code==='n10'?sc(90,{imageEvidence:'  '}):sc(90));
 const r=await runExploreCollect(d);
 assert.equal(r.accepted,0);
 assert.deepEqual(r.unscored,{noAuthor:1,noImage:1,aiFailed:0,invalidScore:1});
 assert.deepEqual({self:r.excluded.self,seed:r.excluded.seed,followed:r.excluded.followed,ad:r.excluded.ad,brand:r.excluded.brand},{self:1,seed:1,followed:2,ad:2,brand:1});
 assert.ok(!rows.some(x=>x.verdict==='accepted'));
});

test('unique authors: two ≥60 posts of one author give ONE recommendation; an author accepted earlier in the run is never added again',async()=>{
 const {d,rows}=fake([[post('p1','artist_one'),post('p2','artist_one'),post('p3','artist_two'),post('p4','old_one')]],()=>sc(80),{acceptedBefore:new Set(['old_one'])});
 const r=await runExploreCollect(d);
 assert.equal(r.accepted,2);assert.equal(r.acceptedTotal,3);
 assert.deepEqual(rows.filter(x=>x.verdict==='accepted').map(x=>x.post.author),['artist_one','artist_two']);
 assert.equal(r.excluded.duplicate,2);
});

test('scores attach strictly by post code: a score row for one tile never lands on another tile\'s author',async()=>{
 // Only code "good" scores 90; its neighbour "bad" (another author) scores 10. Even if the batch order changes, each
 // author gets its own post's score.
 const {d,rows}=fake([[post('bad','author_bad'),post('good','author_good')]],p=>sc(p.code==='good'?90:10));
 await runExploreCollect(d);
 assert.equal(rows.find(x=>x.post.author==='author_good')!.score,90);
 assert.equal(rows.find(x=>x.post.author==='author_bad')!.score,10);
 assert.deepEqual(rows.filter(x=>x.verdict==='accepted').map(x=>x.post.author),['author_good']);
});

test('50 is reachable in one session: batches never exceed 24, stops exactly at 50, later ≥60 posts are "surplus" (not counted)',async()=>{
 const rounds=Array.from({length:6},(_,r)=>Array.from({length:30},(_,k)=>post(`r${r}_${k}`,`author_${r}_${k}`)));
 const {d,rows,batches}=fake(rounds,p=>sc(Number(p.code.split('_')[1])%3===0?40:75));// 2/3 of posts ≥60
 const r=await runExploreCollect(d);
 assert.equal(r.reached,true);assert.equal(r.acceptedTotal,50);assert.equal(rows.filter(x=>x.verdict==='accepted').length,50);
 assert.ok(batches.every(n=>n<=COLLECT.batchMax),`batches ${batches}`);
 assert.ok(rows.every(x=>x.verdict!=='surplus'||x.score!>=60));
 assert.equal(new Set(rows.filter(x=>x.verdict==='accepted').map(x=>x.post.author)).size,50,'unique');
});

test('not reached: time limit or Explore keeps showing nothing new → honest stop reason, no padding',async()=>{
 const {d}=fake([[post('a','au'),post('b','bu')],[],[],[]],()=>sc(70));
 const r=await runExploreCollect(d);
 assert.equal(r.reached,false);assert.equal(r.acceptedTotal,2);assert.match(r.stopReason,/没有新的帖子/);
 const t=fake(Array.from({length:50},(_,k)=>[post(`x${k}`,`ux${k}`)]),()=>sc(70),{end:95_000});
 const r2=await runExploreCollect(t.d);
 assert.equal(r2.reached,false);assert.match(r2.stopReason,/时间用完/);assert.ok(r2.acceptedTotal<50);
});

test('AI judgement failure: the whole batch stays "not judged" (nothing accepted)',async()=>{
 const {d,rows}=fake([[post('a','au'),post('b','bu')]],()=>sc(90),{score:async()=>null});
 const r=await runExploreCollect(d);
 assert.equal(r.accepted,0);assert.equal(r.unscored.aiFailed,2);assert.ok(rows.every(x=>x.verdict==='unscored'&&x.score===null));
});
