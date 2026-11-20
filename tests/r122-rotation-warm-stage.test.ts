import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Rotation,rotationTotals,turnOptions,type RotationOptions} from '../server/grow/rotation';
import {GrowRunner,WARM_MAX_MINUTES} from '../server/grow/runner';
import {GrowService} from '../server/grow/grow.service';
import {LOCALES} from '../server/grow/locale';

const options:RotationOptions={emails:['a','b','c'],concurrency:1,perWindowMinutes:120,totalMinutes:24*60,totalCount:0,
 warm:'fresh',countryHour:40,minFollowers:100000,maxFollowers:10000000,lowPages:3,lowNew:2};
function rotation(overrides:Partial<RotationOptions>={}){
 let time=Date.parse('2026-11-17T00:00:00Z'),seq=0;
 const runs:any[]=[],closed:string[]=[];
 const rot=new Rotation({now:()=>time,busy:()=>false,name:e=>e,save:()=>{},close:async e=>{closed.push(e);return true;},
  launch:async(email,opts)=>{
   const run:any={runId:String(++seq),email,opts,status:{state:'running',country:'KR',counts:{collectedRun:0},endReason:null,error:null},
    stop(){this.status.state='stopped';this.status.endReason??='manual';},summary(){return {firstNo:1,lastNo:this.status.counts.collectedRun};}};
   runs.push(run);return run;
  }},{...options,...overrides});
 return {rot,runs,closed,advance:(ms=3*60_000)=>{time+=ms;},finish:(run:any,reason='warm_done')=>{run.status.state='stopped';run.status.endReason=reason;}};
}

test('fresh rotation: A warm → B warm → C warm → A collect; warm turns count and never page',async()=>{
 const f=rotation();
 await f.rot.tick();
 for(let i=0;i<3;i++){
  const run=f.runs[i];assert.equal(run.email,options.emails[i]);assert.equal(run.opts.warmOnly,true);
  assert.equal(run.opts.stopValue,240);assert.equal(run.opts.paging,false);assert.equal(run.opts.lowYield,undefined);
  f.finish(run,i===1?'warm_timeout':'warm_done');f.advance();await f.rot.tick();
 }
 assert.deepEqual(f.closed,['a','b','c']);assert.equal(f.rot.rec.phase,'collect');
 assert.deepEqual(f.runs.map(r=>[r.email,r.opts.mode]),[['a','fresh'],['b','fresh'],['c','fresh'],['a','collect']]);
 assert.equal(f.runs[3].opts.warmOnly,undefined);assert.equal(f.runs[3].opts.stopValue,120);
 assert.deepEqual(f.runs[3].opts.lowYield,{pages:3,minNew:2});
 assert.deepEqual(f.rot.rec.turns.map(t=>t.phase),['warm','warm','warm','collect']);
 assert.deepEqual(rotationTotals(f.rot.rec).map(t=>[t.email,t.turns,t.collected]),[['a',2,0],['b',1,0],['c',1,0]]);
});

test('fresh rotation: parallel warm-ups have a barrier, including the final slow window',async()=>{
 const f=rotation({concurrency:2});await f.rot.tick();f.advance();await f.rot.tick();
 assert.deepEqual(f.rot.running(),['a','b']);
 f.finish(f.runs[0]);f.advance();await f.rot.tick();assert.deepEqual(f.rot.running(),['b','c']);
 f.finish(f.runs[1]);f.advance();await f.rot.tick();
 assert.equal(f.runs.length,3,'free slot must not collect before C finishes');assert.equal(f.rot.rec.phase,'warm');
 f.finish(f.runs[2],'warm_timeout');f.advance();await f.rot.tick();
 assert.equal(f.rot.rec.phase,'collect');assert.equal(f.runs[3].email,'a');
 f.advance();await f.rot.tick();assert.equal(f.runs[4].email,'b');
});

test('fresh rotation: failed warm-up retries before collection, restricted accounts are excluded',async()=>{
 const f=rotation({emails:['a','b'],concurrency:2});await f.rot.tick();f.advance();await f.rot.tick();
 f.runs[0].status.state='failed';f.runs[0].status.error='test failure';f.finish(f.runs[1]);
 f.advance();await f.rot.tick();assert.equal(f.runs.length,2);assert.equal(f.rot.rec.phase,'warm');
 f.advance(31*60_000);await f.rot.tick();assert.equal(f.runs[2].email,'a');assert.equal(f.runs[2].opts.warmOnly,true);
 f.runs[2].status.state='restricted';f.runs[2].status.endReason='restricted';f.runs[2].status.error='challenge';
 f.advance();await f.rot.tick();
 assert.ok(f.rot.rec.excluded.a);assert.equal(f.rot.rec.phase,'collect');assert.equal(f.runs[3].email,'b');
});

test('fresh rotation: task time limit and manual stop still stop the warm stage without collecting',async()=>{
 for(const manual of [false,true]){
  const f=rotation({totalMinutes:10});await f.rot.tick();
  if(manual)f.rot.stop();else f.advance(10*60_000);
  await f.rot.tick();assert.equal(f.rot.rec.endReason,manual?'manual':'time');assert.equal(f.runs.length,1);
  assert.equal(f.rot.rec.phase,'warm');assert.equal(f.rot.active,false);
 }
});

function runner(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'grow-warm-stage-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const run:any=new GrowRunner('a','A',turnOptions(options,true),dir);
 run.loc=LOCALES.KR;
 run.connect=async()=>{};run.collect=async()=>assert.fail('warm-only turn must never enter Reels collection');
 return {run,dir};
}

test('warm-only runner completes seed and recommended videos, persists its own zero-collection round',async t=>{
 const {run,dir}=runner(t);const steps:string[]=[];
 run.findSeeds=async(round:number)=>{steps.push('find');run.st.seeds.push({username:'seed',pk:'123',niche:'food',round});};
 run.ensureFollows=async()=>{steps.push('follow');};
 run.watchBlogger=async(u:string,n:number)=>{steps.push(`watch ${u} ${n}`);};
 run.recommendedOf=async(u:string,n:number)=>{steps.push(`recommended ${u} ${n}`);};
 await run.run();assert.deepEqual(steps,['find','follow','watch seed 3','recommended seed 3']);
 assert.equal(run.status.endReason,'warm_done');assert.equal(run.status.collectStartedAt,null);assert.equal(run.status.state,'stopped');
 const saved=JSON.parse(readFileSync(join(dir,'runs.jsonl'),'utf8').trim());
 assert.equal(saved.warmOnly,true);assert.equal(saved.counts.collectedRun,0);assert.equal(saved.endReason,'warm_done');
});

test('warm-only runner deadline stops at four hours and preserves unfinished batch for a future warm-up',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-17T00:00:00Z')});
 const {run,dir}=runner(t);let entered!:()=>void,release!:()=>void;
 const started=new Promise<void>(r=>{entered=r;}),pending=new Promise<void>(r=>{release=r;});
 run.findSeeds=async()=>{entered();await pending;};
 run.ensureFollows=async()=>assert.fail('expired warm-up must not start following');
 const task=run.run();await started;
 t.mock.timers.tick((WARM_MAX_MINUTES*60-1)*1000);assert.equal(run.status.state,'running');
 t.mock.timers.tick(1000);assert.equal(run.status.endReason,'warm_timeout');assert.equal(run.status.state,'stopping');
 release();await task;assert.equal(run.status.state,'stopped');assert.equal(run.status.collectStartedAt,null);
 const state=JSON.parse(readFileSync(join(dir,'state.json'),'utf8'));assert.equal(state.fresh.round,1);
 assert.equal(state.firstDone,false);assert.equal(run.summary().endReason,'warm_timeout');
});

test('manual stop during warm-up retains manual reason even when the warm deadline passes',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-17T00:00:00Z')});
 const {run}=runner(t);let entered!:()=>void,release!:()=>void;
 const started=new Promise<void>(r=>{entered=r;}),pending=new Promise<void>(r=>{release=r;});
 run.freshWarm=async()=>{entered();await pending;};
 const task=run.run();await started;run.stop();t.mock.timers.tick(WARM_MAX_MINUTES*60_000);
 release();await task;assert.equal(run.status.endReason,'manual');
});

test('manual stop API keeps a window reserved until the in-flight launch and final close settle',async t=>{
 const {run,dir}=runner(t);
 let releaseLaunch!:()=>void,releaseClose!:()=>void,closing!:()=>void;
 let closes=0;
 run.connect=()=>new Promise<void>(resolve=>{releaseLaunch=resolve;});
 const startedClosing=new Promise<void>(resolve=>{closing=resolve;});
 run.closeStoppedWindow=async()=>{
  closes++;
  assert.equal(run.status.state,'stopping');
  assert.equal(run.summary().endedAt,null);
  assert.ok(readFileSync(join(dir,'state.json'),'utf8'));
  closing();
  await new Promise<void>(resolve=>{releaseClose=resolve;});
 };
 const service:GrowService=Object.create(GrowService.prototype);
 Object.assign(service,{runners:new Map([[run.email,run]])});
 const task=run.run();
 assert.equal(service.stop(run.email).state,'stopping');
 assert.equal(closes,0);
 releaseLaunch();await startedClosing;
 assert.equal(service.stop(run.email).state,'stopping');
 releaseClose();await task;
 assert.equal(closes,1);
 assert.equal(run.status.state,'stopped');
 assert.equal(run.status.error,null);
 assert.equal(JSON.parse(readFileSync(join(dir,'runs.jsonl'),'utf8')).endReason,'manual');
});

test('warm deadline closes the work tab to interrupt a blocked browser operation without marking failure',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-17T00:00:00Z')});
 const {run}=runner(t);let entered!:()=>void,reject!: (e:Error)=>void;let closed=0;
 const started=new Promise<void>(r=>{entered=r;}),pending=new Promise<void>((_,r)=>{reject=r;});
 run.page={close:async()=>{closed++;reject(new Error('Target page has been closed'));}};
 run.freshWarm=async()=>{entered();await pending;};
 const task=run.run();await started;t.mock.timers.tick(WARM_MAX_MINUTES*60_000);await task;
 assert.equal(closed,1);assert.equal(run.status.state,'stopped');assert.equal(run.status.error,null);
 assert.equal(run.status.endReason,'warm_timeout');assert.equal(run.status.collectStartedAt,null);
});

test('language evidence replaces a previous country rejection for an author',async t=>{
 const {dir}=runner(t);
 const file=join(dir,'authors.jsonl');
 writeFileSync(file,JSON.stringify({pk:'123',v:0,by:'country'})+'\n');
 const run:any=new GrowRunner('a','A',turnOptions(options,true),dir);
 run.loc=LOCALES.ES;
 let profileReads=0;
 run.page={evaluate:async()=>{
  profileReads++;
  return {u:{fullName:'Creadora de México',bio:'Hoy les muestro mi rutina, muy fácil y todo rápido 🇲🇽'}};
 }};
 run.country=async()=>assert.fail('a matching language needs no country lookup');
 assert.equal(await run.resolve({pk:'123',text:''},true),1);
 assert.equal(await run.resolve({pk:'123',text:''},true),1);
 assert.equal(profileReads,1);
 const rows=readFileSync(file,'utf8').trimEnd().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(rows[1],{pk:'123',v:1,by:'profile',languageAware:true});
 run.loc=LOCALES.GB;
 run.country=async()=>null;
 assert.equal(await run.bloggerVerdict({pk:'123',fullName:'',bio:'This is my favourite place'},false),null);
});

test('regional warm-up uses a language-only seed without assigning it a verified country',async t=>{
 const {run}=runner(t);
 run.loc={...LOCALES.ARAB,niches:LOCALES.ARAB.niches.slice(0,1),
  seedCountries:[{code:'EG',search:'مصر'}],nichesPerCountry:1};
 run.wait=async()=>{};
 run.countryRaw=async()=>assert.fail('a matching language needs no country lookup');
 run.search=async()=>({status:200,usernames:['fixture']});
 run.profile=async()=>({p:{pk:'123',username:'fixture',fullName:'نور',bio:'وصفة سهلة',category:'Digital creator',
  followers:150_000,isPrivate:false,isVerified:false,posts:[{takenAt:Date.now()}]}});
 await run.findRegionSeeds();
 assert.equal(run.st.seeds.length,1);
 assert.equal(run.st.seeds[0].country,undefined);
 assert.equal(run.st.seeds[0].seedSlotCountry,'EG');
});
