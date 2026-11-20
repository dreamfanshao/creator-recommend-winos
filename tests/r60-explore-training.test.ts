// R60 short Explore training: orchestration rules with every page / AI / DB effect faked on a simulated clock.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AppError,RestrictionError} from '../server/core/errors';
import {checkStyle,measurement,runExploreTraining,TRAIN,type MediaWatch,type ProfileSnapshot,type SampledTile,type TrainingDeps} from '../server/services/explore-training';
import type {StyleSynthesis} from '../server/ai/explore-training-intelligence';
import type {ContentItem} from '../server/instagram/warmup-driver';

const SEEDS=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const STYLE:StyleSynthesis={targetStyle:'desk tech showcase',criteria:SEEDS.slice(0,3).map((_,i)=>({text:`criterion ${i+1}`,supportingSeeds:SEEDS})),language:'English',region:'US',
 keywords:['desk setup review','minimal desk','tech gadgets','setup tour','gadget review','desk accessories'],hashtagSupplement:[],reason:'r'};
const tiles=(prefix:string,n:number,o:{noImage?:number[]}={}):SampledTile[]=>Array.from({length:n},(_,i)=>({code:`${prefix}${i}`,image:o.noImage?.includes(i)?null:'data:image/jpeg;base64,x',caption:`#desksetup #tech ${i}`,author:`author_${prefix}${i%4}`}));
const snap=(u:string,o:Partial<ProfileSnapshot>={}):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:'data:image/jpeg;base64,g',latestPostAt:Date.now()-86400_000,
 posts:Array.from({length:9},(_,i)=>({index:i+1,code:`${u}_p${i}`,caption:i<3?'#desksetup #techsetup @peer_creator':'#desksetup',takenAt:null,pinned:false,hasImage:true,image:'data:image/jpeg;base64,p'})),...o});

type Opts={minutes?:number;authorised?:boolean;lastLoginAgoMs?:number|null;readable?:(u:string)=>boolean;synth?:StyleSynthesis|null;
 targetRate?:(label:string,i:number)=>boolean;measureCount?:(n24:number,max:number)=>number;like?:()=>'liked'|'unconfirmed';reelTarget?:(key:string)=>boolean;
 media?:()=>MediaWatch;evalCandidate?:(u:string)=>{criteriaMet:boolean;matchingPosts:number}|null;tick?:number;deadlineInProfile?:boolean;synthDeadline?:boolean;
 restrictedJudge?:boolean;cancelAt?:string;readsLeft?:number;extensions?:boolean;save?:()=>'saved'|'already'|'unconfirmed'};
function fake(o:Opts={}){
 let t=1_000_000_000_000;const start=t,minutes=o.minutes??20;
 let n24=0,profiles=0;
 const log={calls:[] as string[],follows:[] as {u:string;t:number}[],likes:0,saves:0,measures:0,openTag:[] as string[],openKeyword:[] as string[],evaluated:[] as string[],reelsLeftAt:[] as number[],ni:0,checkpoints:0,events:[] as string[]};
 let cancelled=false;
 const cur={grid:'explore',reel:0,keys:[] as string[]};
 const d:TrainingDeps={
  seeds:SEEDS,viewer:'me_new',minutes,startedAt:start,deadline:start+minutes*60_000,now:()=>t,rng:()=>0.5,extensions:o.extensions,
  interactionsAuthorised:o.authorised??true,lastLoginAt:o.lastLoginAgoMs===null?null:start-(o.lastLoginAgoMs??3600_000),
  guard:async()=>{if(cancelled)throw new AppError('cancelled','x',409);if(t>=start+minutes*60_000)throw new AppError('session_deadline','x',409);},
  dayCounts:async()=>({follows:0,likes:0,saves:0}),profileReadsLeft:async()=>o.readsLeft??25,count:async()=>{},
  measureExplore:async max=>{log.measures++;if(max===24)n24++;log.calls.push(`measure:${max}`);t+=(o.tick??20)*1000;await d.guard();
   const n=o.measureCount?o.measureCount(n24,max):max;return tiles(`m${log.measures}_`,Math.min(n,max));},
  openTag:async tag=>{log.openTag.push(tag);t+=5000;return 'tag';},
  openKeyword:async term=>{log.openKeyword.push(term);t+=5000;return 'keyword';},
  sampleGrid:async max=>{t+=5000;return tiles(`g${log.calls.length}_`,max);},
  judgeTiles:async(_s,ts)=>{t+=4000;if(o.restrictedJudge)return {verdicts:new Map(),restricted:true};
   return {verdicts:new Map(ts.map((x,i)=>[x.code,{verdict:(o.targetRate?o.targetRate(x.code,i):i%4===0)?'target' as const:'non_target' as const,reason:''}])),restricted:false};},
  openTile:async code=>{t+=3000;log.calls.push(`open:${code}`);return {key:code,author:`author_${code.slice(0,-1)}${Number(code.slice(-1))%4}`,caption:'',coverUrl:null,surface:'explore'};},
  closeTile:async()=>{t+=1000;return true;},
  notInterested:async()=>{log.ni++;return 'clicked';},
  profile:async u=>{t+=8000;log.calls.push(`profile:${u}`);if(o.deadlineInProfile&&++profiles===2)t=start+minutes*60_000+1;await d.guard();if(o.readable&&!o.readable(u))return {status:'skipped',reason:'profile_unavailable',headerText:'',gridImage:null,posts:[],latestPostAt:null};return snap(u);},
  similar:async(u)=>({state:'ok',usernames:[`sim_${u.replace(/[^a-z]/g,'')}`]}),
  keywordAuthors:async()=>['kw_author'],
  followProfile:async u=>{log.follows.push({u,t});log.calls.push(`follow:${u}`);return 'followed';},
  visitPosts:async(u,codes,visit)=>{for(const c of codes)await visit({key:c,author:u,caption:'',coverUrl:null,surface:'home'});return {codes};},
  watchMedia:async max=>{const w=o.media?o.media():{kind:'video' as const,watchedSeconds:Math.min(12,max),durationSeconds:12,completed:max>=12};t+=w.watchedSeconds*1000;return w;},
  watch:async s=>{t+=s*1000;await d.guard();},
  like:async()=>{log.likes++;return o.like?o.like():'liked';},
  save:async()=>{log.saves++;return o.save?o.save():'saved';},
  lastFailure:()=>'clicked_no_unlike_5s',
  reels:{open:async()=>true,current:async()=>{const k=`reel${cur.reel}`;return {key:k,author:`r_${cur.reel}`,caption:'',coverUrl:null,surface:'reels'};},
   next:async()=>{log.reelsLeftAt.push(t);cur.reel++;t+=1000;},back:async()=>{cur.reel--;t+=1000;},image:async()=>{t+=500;return 'data:image/jpeg;base64,r';}},
  judgeItem:async(_s,item)=>{t+=1500;return {verdict:o.reelTarget?.(item.key)?'target':'non_target',reason:'',restrictionVisible:false};},
  analyzeSeed:async u=>{t+=3000;return {topic:'tech',visual:'v',format:'f',language:'English',region:'US',regionEvidence:'',frequentWords:[],hashtags:[],postsVisible:9,evidence:'e',restrictionVisible:false};},
  synthesize:async()=>{t+=4000;if(o.synthDeadline){t=start+minutes*60_000+1;throw new AppError('session_deadline','x',409);}return o.synth===undefined?STYLE:o.synth;},
  evaluateCandidate:async(_s,u)=>{log.evaluated.push(u);t+=3000;const e=o.evalCandidate?o.evalCandidate(u):{criteriaMet:true,matchingPosts:8};return e?{...e,postsVisible:9,reason:'r',restrictionVisible:false}:null;},
  clearRecent:async()=>'cleared',uiLanguage:async()=>'en',
  stopRestricted:async reason=>{throw new RestrictionError('action_blocked',reason);},
  checkpoint:async()=>{log.checkpoints++;},
  event:async m=>{log.events.push(m);if(o.cancelAt&&m.includes(o.cancelAt))cancelled=true;},
 };
 return {d,log,clock:()=>t,start};
}

test('measurement: a rate exists only for max fully evaluated tiles; a tile without pixels or verdict is not evidence',()=>{
 const j={verdicts:new Map(tiles('a',24).map((x,i)=>[x.code,{verdict:i<12?'target' as const:'non_target' as const,reason:''}])),restricted:false};
 assert.equal(measurement('x',24,tiles('a',24),j,'').hitRate,0.5);
 const missing=measurement('x',24,tiles('a',24,{noImage:[3]}),j,'');
 assert.equal(missing.hitRate,null);assert.equal(missing.evaluated,23);assert.ok(missing.insufficient);
 assert.equal(measurement('x',24,tiles('a',20),j,'').hitRate,null,'20 tiles never become a 24-tile rate');
 assert.equal(measurement('x',24,tiles('a',24),null,'').hitRate,null,'judge failure → no rate');
});

test('checkStyle: needs enough readable seeds and drops criteria without a majority of the ORIGINAL seeds',()=>{
 assert.equal(checkStyle(SEEDS,['ed.techsource'],STYLE).ok,false,'one readable seed of five is not enough');
 const partial={...STYLE,criteria:[...STYLE.criteria,{text:'only two',supportingSeeds:SEEDS.slice(0,2)},{text:'invented supporter',supportingSeeds:['someone_else','x','y']}]};
 const c=checkStyle(SEEDS,SEEDS.slice(0,4),partial);
 assert.ok(c.ok);if(c.ok){assert.equal(c.criteria.length,3);assert.equal(c.dropped.length,2);assert.ok(c.criteria.every(x=>x.supportingSeeds.every(s=>SEEDS.slice(0,4).includes(s))));}
 const weak={...STYLE,criteria:STYLE.criteria.map(x=>({...x,supportingSeeds:SEEDS.slice(0,2)}))};
 assert.equal(checkStyle(SEEDS,SEEDS,weak).ok,false,'2/5 support is not a majority');
});

test('order (R60 strategy with extensions): baseline BEFORE any seed visit; full run ends with three 24-tile measurements and the strategy mean',async()=>{
 const {d,log}=fake({minutes:30,extensions:true});
 const r=await runExploreTraining(d);
 assert.equal(log.calls[0],'measure:24','baseline is the very first page action');
 assert.ok(log.calls.indexOf('measure:24')<log.calls.findIndex(c=>c.startsWith('profile:')));
 assert.deepEqual(r.phases.map(p=>p.name),['baseline','profiling','expansion','prep','seeds','tags','reels','loop','measure']);
 assert.equal(r.final.length,3);assert.ok(r.final.every(m=>m.hitRate!==null));
 assert.equal(r.finalAverage,r.final.reduce((s,m)=>s+m.hitRate!,0)/3);assert.equal(r.finalPartial,null);
 assert.equal(r.baseline?.hitRate,6/24);assert.equal(r.conclusion,'不明显');
 assert.ok(r.text.includes('【基线命中率】6/24'));assert.equal(r.state,'completed');
});

test('only 1 of 3 measurements complete → no strategy mean, labelled partial, no conclusion',async()=>{
 // baseline + first final measurement see 24 tiles; the last two finals see only 20 (loop rounds use 12)
 const {d}=fake({minutes:30,targetRate:()=>true,measureCount:(n,max)=>max===24&&n>=3?20:max});
 const r=await runExploreTraining(d);
 assert.equal(r.finalAverage,null);assert.deepEqual(r.finalPartial,{complete:1,of:3,average:1});
 assert.equal(r.conclusion,'样本不足');assert.ok(r.text.includes('仅 1/3 次完整测量'));
});

test('five seeds but only one readable → no style (report says why); R87: seed-only training on the readable seed — no Explore judgement or measurement',async()=>{
 const {d,log}=fake({readable:u=>u==='andru'});
 const r=await runExploreTraining(d);
 assert.equal(r.seedOnly,true);assert.equal(r.state,'completed');assert.match(r.styleError??'',/只有 1\/5/);
 assert.deepEqual(log.follows.map((f:any)=>f.u),['andru'],'only the readable seed');assert.equal(log.measures,1,'baseline only');
});

test('hashtags open the tag page; keywords open the keyword page with the phrase intact (never "desksetupreview")',async()=>{
 const {d,log}=fake({minutes:60,extensions:true});
 await runExploreTraining(d);
 assert.ok(log.openTag.every(t=>/^[a-z0-9_]+$/.test(t)));
 assert.ok(log.openKeyword.includes('desk setup review'),'keyword phrase kept');
 assert.ok(!log.openTag.includes('desksetupreview'));
});

// R110 (user decision 2026-10-26): no count caps any more — follows stay ≥ 90 s apart and none in the first 8 min after login.
test('R110 no count caps: follows ≥90 s apart, none in the first 8 min after login; nothing without authorisation; Not interested only on non_target',async()=>{
 const {d,log}=fake({minutes:60});
 const r=await runExploreTraining(d);
 assert.equal(r.interactions.likes,log.likes);assert.equal(r.interactions.saves,log.saves);assert.equal(r.interactions.caps,undefined);
 for(let i=1;i<log.follows.length;i++)assert.ok(log.follows[i].t-log.follows[i-1].t>=TRAIN.followGapMs);
 const fresh=fake({minutes:60,lastLoginAgoMs:60_000});
 const r2=await runExploreTraining(fresh.d);
 assert.ok(fresh.log.follows.every(f=>f.t-(fresh.start-60_000)>=TRAIN.followNotBeforeLoginMs));
 assert.ok(r2.seedInjection.some(s=>s.follow==='too_soon_after_login'));
 const none=fake({authorised:false});
 const r3=await runExploreTraining(none.d);
 assert.equal(none.log.follows.length+none.log.likes+none.log.saves+none.log.ni,0);assert.equal(r3.interactions.authorised,false);
});

// R112 (user decision 2026-10-27: "只停点赞")
test('the first unconfirmed like stops the likes only; follows and saves go on',async()=>{
 const {d,log}=fake({minutes:60,like:()=>'unconfirmed'});
 const r=await runExploreTraining(d);
 assert.equal(log.likes,1);assert.equal(r.interactions.stopped,null);assert.match(r.interactions.likesStopped??'',/停止点赞/);
 assert.ok(log.follows.length>1,'follows go on');assert.ok(log.saves>1,'saves go on');assert.equal(r.interactions.failures[0].step,'clicked_no_unlike_5s');
 assert.match(r.text,/【互动停止】点赞 未确认/);
});
test('after the likes stopped, any further unconfirmed result stops every interaction',async()=>{
 let saves=0;
 const {d,log}=fake({minutes:60,like:()=>'unconfirmed',save:()=>++saves>=2?'unconfirmed':'saved'});
 const r=await runExploreTraining(d);
 assert.equal(log.likes,1);assert.match(r.interactions.stopped??'',/收藏/);assert.equal(log.saves,2,'no save after the stop');
 assert.deepEqual(r.interactions.failures.map(f=>f.action),['点赞','收藏']);
});
test('an unconfirmed follow first still stops every interaction',async()=>{
 const {d}=fake({minutes:60});
 const real=d.followProfile;let n=0;d.followProfile=async u=>++n===1?'unconfirmed':real(u);
 const r=await runExploreTraining(d);
 assert.match(r.interactions.stopped??'',/关注/);assert.equal(r.interactions.likesStopped??null,null);
});

test('authors of target posts are followed ONLY after their own profile passes (criteria, ≥7/9, 30 days); rejected → recorded, not followed',async()=>{
 const {d,log}=fake({minutes:60,extensions:true,evalCandidate:u=>u.startsWith('author_g')?{criteriaMet:true,matchingPosts:5}:{criteriaMet:true,matchingPosts:8}});
 const r=await runExploreTraining(d);
 for(const f of log.follows.filter(f=>f.u.startsWith('author_')))assert.ok(log.evaluated.includes(f.u),`${f.u} checked before follow`);
 const rejected=r.discovered.filter(x=>x.status==='rejected');
 assert.ok(rejected.length>0);assert.ok(rejected.every(x=>!log.follows.some(f=>f.u===x.username)));
 assert.match(rejected[0].reason,/不足 7/);
});

test('videos: only an element-confirmed end counts as full; partial is recorded with its reason',async()=>{
 const {d}=fake({minutes:30,media:()=>({kind:'video',watchedSeconds:30,durationSeconds:90,completed:false,reason:'time_limit'})});
 const r=await runExploreTraining(d);
 assert.equal(r.views.videoFull,0);assert.ok(r.views.videoPartial>0);assert.ok(r.views.partialReasons.time_limit>0);
 assert.ok(r.text.includes('视频完整 0'));
});

test('reels: unconfirmed reels are left ~2 s after arrival, verdicts arrive later, only targets are revisited and watched',async()=>{
 const {d}=fake({minutes:60,extensions:true,reelTarget:k=>k==='reel2'});
 const r=await runExploreTraining(d);
 assert.ok(r.reels.observed>=5);assert.equal(r.reels.target,1);assert.equal(r.reels.revisited,1);
 assert.ok(r.reels.offTargetDwellMs.count>0);
 // 500 ms screenshot + wait to 2 s; the previous verdict (1.5 s) lands while the next reel plays and is reported honestly
 assert.ok(r.reels.offTargetDwellMs.max!>=TRAIN.reels.leaveMs);
});

test('closed loop: three rounds averaging ≥70 % end the loop early, then measurement',async()=>{
 const {d}=fake({minutes:60,targetRate:(code,i)=>code.startsWith('m')?i%10!==9:i%4===0});
 const r=await runExploreTraining(d);
 assert.equal(r.state,'early_success');assert.equal(r.earlyStop?.round,3);assert.equal(r.loop.length,3);assert.equal(r.final.length,3);
});

test('a restriction seen by the AI ends the training at once (restricted, rethrown)',async()=>{
 const {d}=fake({restrictedJudge:true});
 await assert.rejects(runExploreTraining(d),(e:unknown)=>e instanceof RestrictionError);
});

test('deadline crossed inside profiling (page guard) → stopped, returned with an honest partial report',async()=>{
 // the second profile read (screenshot / tile capture inside the page layer) runs past the training deadline: the page
 // guard (bound to the training deadline) throws there — not in a phase loop
 const {d,log}=fake({minutes:10,deadlineInProfile:true});
 const r=await runExploreTraining(d);
 assert.equal(r.state,'stopped');assert.match(r.stopReason,/截止/);
 assert.equal(log.calls.filter(c=>c.startsWith('profile:')).length,2,'no further profile after the deadline');
 assert.equal(r.final.length,0);assert.equal(r.finalAverage,null);assert.equal(r.conclusion,'样本不足');
 assert.equal(log.follows.length+log.likes+log.saves,0,'nothing after the deadline');
 assert.ok(r.finishedAt);
});

test('deadline reached while an AI request is pending (synthesis) → stopped; no later page action',async()=>{
 const {d,log}=fake({synthDeadline:true});
 const r=await runExploreTraining(d);
 assert.equal(r.state,'stopped');
 const after=log.calls.slice(log.calls.lastIndexOf('profile:austinnotduncan')+1);
 assert.deepEqual(after,[],'no measurement, open or follow after the deadline');
});

test('cancellation stops the training (cancelled, rethrown)',async()=>{
 const {d}=fake({cancelAt:'画像'});
 await assert.rejects(runExploreTraining(d),(e:unknown)=>e instanceof AppError&&e.code==='cancelled');
});
