// R72 (real 2026-10-21, run 71a674cc, the art account): the 3-minute short training was Explore-only — one 12-tile
// sample + judgement took ~96 s and found 0 targets ("target" needed a MAJORITY of criteria; the stored style has one art
// criterion and two generic context criteria), the second round ran into the deadline, nothing was viewed (correctly
// not counted as trained). Now: target selection uses the core judgement; a short session first views ONE seed post
// from the compatible successful history (exact code when recorded, else one profile read + core judgement) within a
// reserved viewing budget, then native Explore, one screen per round, never a round that cannot reach a view.
// Page / AI effects faked on a simulated clock; the history selection runs on an in-memory database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {AppError} from '../server/core/errors';
import {runExploreTraining,trainingSucceeded,TRAIN,type MediaWatch,type ProfileSnapshot,type SampledTile,type TrainingDeps} from '../server/services/explore-training';
import {ExploreTrainingIntelligence} from '../server/ai/explore-training-intelligence';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';

const SEEDS=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'];
const STYLE={targetStyle:'Contemporary creative lifestyle and digital art vlogging that blends professional studio work, brand collaborations, and personal narrative through mixed media visuals.',
 criteria:['Showcases artistic process or final pieces with mixed media visuals.','Integrates personal lifestyle elements such as travel, family moments, or daily routines.','Highlights brand collaborations or cultural products using regional tags.'],
 language:'English + Chinese',region:'unknown',keywords:[],hashtags:[]};
const img='data:image/jpeg;base64,x';
const deadlineError=()=>new AppError('session_deadline','会话时间已用完',409);
type Knobs={measureMs?:number;judgeMs?:number;profileMs?:number;target?:(code:string)=>boolean;reinforce?:TrainingDeps['reinforce'];
 visitFails?:(code:string)=>boolean;day?:{follows:number;likes:number;saves:number};media?:(maxSeconds:number)=>MediaWatch;
 /** time spent closing the post after the visit callback; time a save takes (both may run into the deadline) */
 closeMs?:number;saveMs?:number};
/** A short session (3 min) on a simulated clock; every page / AI step costs time and stops at the deadline like the real guards. */
function shortSession(k:Knobs={}){
 let t=1_000_000_000_000;const start=t,deadline=start+TRAIN.shortMinutes*60_000;
 const log={measures:[] as {left:number;max:number}[],judged:[] as string[][],profiles:[] as string[],opens:[] as string[],visits:[] as string[][],saves:[] as string[],likes:[] as string[]};
 const spend=(ms:number)=>{t+=ms;if(t>=deadline)throw deadlineError();};
 const snap=(u:string):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:img,latestPostAt:t,posts:Array.from({length:9},(_,i)=>({index:i+1,code:`${u}_p${i}`,caption:i===0?'family trip':'new piece',takenAt:null,pinned:false,hasImage:true,image:img}))});
 const d:TrainingDeps={seeds:SEEDS,viewer:'cw_acc',minutes:TRAIN.shortMinutes,startedAt:start,deadline,now:()=>t,rng:()=>0.5,plan:'short',presetStyle:STYLE,reinforce:k.reinforce,
  finalMeasurements:0,interactionsAuthorised:true,lastLoginAt:start-3600_000,guard:async()=>{if(t>=deadline)throw deadlineError();},
  dayCounts:async()=>k.day??{follows:0,likes:0,saves:0},profileReadsLeft:async()=>25,count:async()=>{},
  measureExplore:async max=>{log.measures.push({left:deadline-t,max});spend(k.measureMs??20_000);return Array.from({length:max},(_,i):SampledTile=>({code:`ex${log.measures.length}_${i}`,image:img,caption:'',author:`au${i}`}));},
  openTag:async()=>null,openKeyword:async()=>null,sampleGrid:async()=>[],
  judgeTiles:async(_s,ts)=>{log.judged.push(ts.map(x=>x.code));spend(k.judgeMs??5_000);return {verdicts:new Map(ts.map(x=>[x.code,{verdict:(k.target?.(x.code)??false)?'target' as const:'non_target' as const,reason:''}])),restricted:false};},
  openTile:async code=>{spend(3000);return {key:code,author:'au',caption:'',coverUrl:null,surface:'explore'};},closeTile:async()=>true,notInterested:async()=>'unavailable',
  profile:async u=>{log.profiles.push(u);spend(k.profileMs??20_000);return snap(u);},
  openSeed:async u=>{log.opens.push(u);spend(5000);return true;},
  similar:async()=>({state:'ok',usernames:[]}),keywordAuthors:async()=>[],followProfile:async()=>'followed',
  visitPosts:async(u,codes,visit)=>{log.visits.push(codes);const done:string[]=[];for(const c of codes){spend(4000);if(k.visitFails?.(c))return {codes:done,stopped:'post_not_opened'};await visit({key:c,author:u,caption:'',coverUrl:null,surface:'home'});spend(k.closeMs??1000);done.push(c);}return {codes:done};},
  watchMedia:async max=>{const w=k.media?k.media(max):{kind:'video' as const,watchedSeconds:Math.min(20,max),durationSeconds:20,completed:max>=20,coveredSeconds:Math.min(20,max)};spend(w.watchedSeconds*1000);return w;},
  watch:async s=>{spend(s*1000);},like:async i=>{log.likes.push(i.key);return 'liked';},save:async i=>{log.saves.push(i.key);if(k.saveMs)spend(k.saveMs);return 'saved';},lastFailure:()=>null,
  reels:{open:async()=>false,current:async()=>null,next:async()=>{},back:async()=>{},image:async()=>null},judgeItem:async()=>null,
  analyzeSeed:async()=>null,synthesize:async()=>null,evaluateCandidate:async()=>null,clearRecent:async()=>'skipped',uiLanguage:async()=>'en',
  stopRestricted:async()=>{throw new Error('restricted');},checkpoint:async()=>{},event:async()=>{}};
 return {d,log,start,deadline};
}

test('the real failure, reproduced: slow cold Explore with zero matches and no history seed → one screen per round, no round started without 60 s left, nothing viewed → NOT trained',async()=>{
 for(const [measureMs,judgeMs,state] of [[70_000,26_000,'stopped'],[90_000,40_000,'completed']] as const){
  const {d,log}=shortSession({measureMs,judgeMs});
  const r=await runExploreTraining(d);
  assert.equal(r.state,state,`${measureMs}/${judgeMs}`);
  assert.ok(log.measures.every(m=>m.max===TRAIN.short.loopTiles),'one screen of tiles per round');
  assert.ok(log.measures.every(m=>m.left>=TRAIN.short.loopMinMs),'no round started that could not reach a view');
  assert.equal(r.views.effective,0);assert.equal(trainingSucceeded(r),false);
  if(state==='completed')assert.match(r.stopReason,/没有完成任何有效观看/);
 }
});

test('history seed first: one profile read, the core-judged target post really viewed (save-first), then native Explore — trained even when Explore matches nothing',async()=>{
 const {d,log}=shortSession({measureMs:70_000,judgeMs:15_000,profileMs:25_000,target:c=>c==='redhongyi_p3',reinforce:{seed:'redhongyi',codes:[],source:'history_seed:968a00a7'}});
 const r=await runExploreTraining(d);
 assert.deepEqual(r.phases.map(p=>p.name).slice(0,2),['reinforce','loop']);
 assert.deepEqual(log.profiles,['redhongyi'],'exactly one profile read, no other seed');
 assert.equal(log.judged[0].length,9,'its own recent non-pinned covers judged');
 assert.deepEqual(log.visits,[['redhongyi_p3']],'exactly one target post opened, by its code from its own grid');
 assert.deepEqual(log.saves,['redhongyi_p3']);assert.deepEqual(log.likes,['redhongyi_p3']);
 const row=r.seedInjection.find(x=>x.username==='redhongyi')!;
 assert.deepEqual({status:row.status,posts:row.posts,codes:row.codes,targets:row.targets,source:row.source},{status:'visited',posts:1,codes:['redhongyi_p3'],targets:1,source:'history_seed:968a00a7'});
 assert.equal(r.views.effective,1);assert.equal(r.interactions.profileReads,1);
 assert.ok(r.loop.length>=1,'native Explore after the seed');
 assert.equal(trainingSucceeded(r),true);
});

test('a known exact post code from the history: the seed\'s own grid is opened, no sampling or judgement before viewing; a post that no longer opens falls back to one verified post',async()=>{
 const a=shortSession({target:c=>c==='redhongyi_p3',reinforce:{seed:'redhongyi',codes:['redhongyi_p5'],source:'history_post:t1'}});
 const r=await runExploreTraining(a.d);
 assert.deepEqual(a.log.opens,['redhongyi']);assert.deepEqual(a.log.profiles,[]);
 assert.ok(!a.log.judged.some(js=>js.some(c=>c.startsWith('redhongyi_'))),'no judgement of the seed\'s posts');
 assert.deepEqual(a.log.visits[0],['redhongyi_p5']);
 assert.equal(r.seedInjection[0].status,'visited');assert.equal(trainingSucceeded(r),true);
 const b=shortSession({target:c=>c==='redhongyi_p3',reinforce:{seed:'redhongyi',codes:['redhongyi_p5'],source:'history_post:t1'},visitFails:c=>c==='redhongyi_p5'});
 const s=await runExploreTraining(b.d);
 assert.deepEqual(b.log.visits,[['redhongyi_p5'],['redhongyi_p3']],'fallback: one profile read + core judgement');
 assert.deepEqual(b.log.profiles,['redhongyi']);
 assert.deepEqual(s.seedInjection[0].codes,['redhongyi_p3']);assert.equal(trainingSucceeded(s),true);
});

test('caps already used today: no save / like / follow, the real view alone trains; a too-slow profile read leaves no viewing time → no open attempted, NOT trained',async()=>{
 const capped=shortSession({target:c=>c==='redhongyi_p3',reinforce:{seed:'redhongyi',codes:[],source:'history_seed:x'},day:{follows:5,likes:3,saves:4}});
 const r=await runExploreTraining(capped.d);
 assert.deepEqual(capped.log.saves,[]);assert.deepEqual(capped.log.likes,[]);
 assert.equal(r.views.effective,1);assert.equal(trainingSucceeded(r),true);
 const slow=shortSession({profileMs:130_000,judgeMs:20_000,target:c=>c==='redhongyi_p3',reinforce:{seed:'redhongyi',codes:[],source:'history_seed:x'}});
 const s=await runExploreTraining(slow.d);
 assert.deepEqual(slow.log.visits,[],'judgement finished inside the viewing reserve → no open');
 assert.equal(s.seedInjection[0].status,'no_time_to_view');
 assert.equal(s.views.effective,0);assert.equal(trainingSucceeded(s),false);
 // a seed that is not part of this request is never used
 const other=shortSession({target:()=>true,reinforce:{seed:'not_a_seed',codes:[],source:'history_seed:x'}});
 const o=await runExploreTraining(other.d);
 assert.deepEqual(other.log.profiles,[]);assert.ok(!o.phases.some(p=>p.name==='reinforce'));
});

test('review edge: slow profile read + long video → watching stops at the tail, no optional save / like without room, and a deadline while closing or saving keeps the real view as seed evidence (stopped, trained); a 0 s view never trains',async()=>{
 const seed={seed:'redhongyi',codes:[],source:'history_seed:x'},target=(c:string)=>c==='redhongyi_p3';
 const longVideo=(max:number):MediaWatch=>({kind:'video',watchedSeconds:max,durationSeconds:600,completed:false,coveredSeconds:max,reason:'time_limit'});
 // a. ~100 s of profile + AI, then a 10-minute video: watched up to deadline − tail, no time left for a save / like,
 //    and closing the post runs into the deadline.
 const a=shortSession({profileMs:90_000,judgeMs:10_000,target,reinforce:seed,media:longVideo,closeMs:30_000});
 const r=await runExploreTraining(a.d);
 assert.equal(r.state,'stopped');
 assert.deepEqual(a.log.saves,[]);assert.deepEqual(a.log.likes,[],'no optional interaction started inside the tail');
 const row=r.seedInjection[0];
 assert.deepEqual({status:row.status,posts:row.posts,codes:row.codes},{status:'visited',posts:1,codes:['redhongyi_p3']},'the real view is kept although the close threw');
 assert.equal(r.views.effective,1);assert.equal(trainingSucceeded(r),true);
 // b. enough room to START a save, but the save (delayed re-read) runs into the deadline: the view is already recorded.
 const b=shortSession({profileMs:60_000,judgeMs:10_000,target,reinforce:seed,media:()=>({kind:'video',watchedSeconds:30,durationSeconds:30,completed:true,coveredSeconds:30}),saveMs:90_000});
 const s=await runExploreTraining(b.d);
 assert.equal(s.state,'stopped');assert.deepEqual(b.log.saves,['redhongyi_p3'],'save-first was attempted');assert.deepEqual(b.log.likes,[]);
 assert.equal(s.seedInjection[0].status,'visited');assert.equal(trainingSucceeded(s),true);
 // c. the post opened but its media never played (0 s): recorded as opened, never as viewed; no second post opened; not trained.
 const c=shortSession({profileMs:60_000,judgeMs:10_000,target,reinforce:seed,media:()=>({kind:'video',watchedSeconds:5,durationSeconds:20,completed:false,coveredSeconds:0,reason:'not_playing'}),closeMs:200_000});
 const z=await runExploreTraining(c.d);
 assert.equal(z.seedInjection[0].status,'opened_not_viewed');assert.equal(c.log.visits.length,1);
 assert.equal(z.views.effective,0);assert.equal(trainingSucceeded(z),false);
});

test('history selection: the newest compatible SUCCESSFUL training with a viewed seed of this request (exact codes when recorded); failed / incompatible / other-seed records ignored; no history → a request seed supporting most criteria',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const acc=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in) VALUES($1,'cw_acc',$2,'purchase','US','America/Los_Angeles','en-US','warming',true)",[acc,store.vault.seal({})]);
 const add=async(o:{kind:'full'|'short';success:boolean;seeds:string[];actions?:any;injected?:any[];ageS:number})=>{
  const job=randomUUID();
  await store.query("INSERT INTO account_trainings(id,account_id,job_id,kind,success,state,seeds,style,actions,created_at) VALUES($1,$2,$3,$4,$5,'completed',$6::jsonb,$7::jsonb,$8::jsonb,now()-make_interval(secs=>$9))",
   [randomUUID(),acc,job,o.kind,o.success,JSON.stringify(o.seeds),JSON.stringify(STYLE),JSON.stringify(o.actions??{}),o.ageS]);
  if(o.injected)await store.query("INSERT INTO training_reports(job_id,account_id,state,report) VALUES($1,$2,'completed',$3::jsonb)",[job,acc,JSON.stringify({seedInjection:o.injected})]);
 };
 const svc=new ExploreTrainingService(store,{} as any,{} as any,{} as any);
 // only the old full training, as in the real case: its report names the viewed seed, without codes (pre-R72)
 await add({kind:'full',success:true,seeds:SEEDS,ageS:3000,injected:[{username:'feigiap',status:'no_target_posts',posts:0},{username:'redhongyi',status:'visited',posts:1}]});
 const fullId=(await store.query("SELECT id FROM account_trainings WHERE kind='full'"))[0].id;
 assert.deepEqual(await svc.reinforceFor(acc,SEEDS,STYLE),{seed:'redhongyi',codes:[],source:`history_seed:${fullId}`});
 // newer records: a failed one and an incompatible one (both with recorded codes) are ignored; a newer successful short wins
 await add({kind:'short',success:false,seeds:SEEDS,ageS:200,actions:{visitedSeeds:[{username:'lyn_hui',codes:['FAILED0001']}]}});
 await add({kind:'full',success:true,seeds:['ed.techsource','booredatwork','uravgconsumer'],ageS:100,actions:{visitedSeeds:[{username:'ed.techsource',codes:['TECH000001']}]}});
 await add({kind:'short',success:true,seeds:SEEDS,ageS:500,actions:{visitedSeeds:[{username:'outsider',codes:['OUT0000001']},{username:'sheenaliam',codes:['SHEE000001']}]}});
 const r=await svc.reinforceFor(acc,SEEDS,STYLE);
 assert.equal(r?.seed,'sheenaliam');assert.deepEqual(r?.codes,['SHEE000001']);assert.match(r!.source,/^history_post:/);
 // no compatible history at all → the request's first seed supporting at least half of the stored criteria
 const none=await svc.reinforceFor(randomUUID(),['lyn_hui','ronnaldong'],{criteriaSupport:[{supportingSeeds:['ronnaldong','x']},{supportingSeeds:['ronnaldong']},{supportingSeeds:['lyn_hui']}]});
 assert.deepEqual(none,{seed:'ronnaldong',codes:[],source:'request_seed'});
 await d.close();
});

test('training target selection uses the core judgement: art with only the art criterion is a target; generic context criteria without the core are not (no majority rule either way)',async()=>{
 const tile=(index:number,o:Record<string,unknown>)=>({index,verdict:'target',criteriaMet:[1],coreMatch:'yes',coreEvidence:'a painting in progress',reason:'r',...o});
 const ai={complete:async()=>({restrictionVisible:false,tiles:[
  tile(1,{criteriaMet:[1]}),// the style's content, one of three criteria
  tile(2,{criteriaMet:[2,3],coreMatch:'no',coreEvidence:'family dinner selfie'}),// two context criteria, no art
  tile(3,{coreEvidence:'  '}),// core claimed without evidence
  tile(4,{verdict:'non_target',coreMatch:'no',criteriaMet:[]})]})} as any;
 const r=await new ExploreTrainingIntelligence(ai).judgeTiles(STYLE,img,[1,2,3,4].map(i=>({index:i,caption:'',author:null})));
 assert.deepEqual(r.verdicts.map(v=>v.verdict),['target','unknown','unknown','non_target']);
});
