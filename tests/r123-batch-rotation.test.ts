import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BatchRotation,createBatchPlan,groupBatchWindows,type BatchPlan} from '../server/grow/batch-rotation';
import {type GrowOptions,type GrowStatus} from '../server/grow/runner';
import {type RotationRecord} from '../server/grow/rotation';

const MINUTE=60_000;
const DAY=24*60*MINUTE;
const start=Date.parse('2026-11-18T00:00:00Z');
const emails=Array.from({length:23},(_,i)=>`account-${i+1}@example.com`);
const later=()=>new Promise<void>(resolve=>setImmediate(resolve));

function fixture(selected=emails,startBatch=1){
 let now=start;
 let save:BatchPlan|undefined;
 const archived:RotationRecord[]=[];
 const closeCalls:string[]=[];
 const runners:{
  runId:string;email:string;options:GrowOptions;status:GrowStatus;
  stop(reason?:'manual'|'time'):void;summary():any;
 }[]=[];
 const unableToClose=new Set<string>();
 const deps={
  name:(e:string)=>e,now:()=>now,canLaunch:async()=>true,
  close:async(e:string)=>{closeCalls.push(e);return !unableToClose.has(e);},
  archive:(r:RotationRecord)=>archived.push(structuredClone(r)),
  save:(p:BatchPlan)=>{save=structuredClone(p);},
  launch:async(email:string,options:GrowOptions)=>{
   const status={state:'running',country:'US',counts:{collectedRun:0},error:null,endReason:null,
    endsAt:new Date(now+options.stopValue*MINUTE).toISOString()} as GrowStatus;
   const runner={runId:String(now),email,options,status,
    stop(reason:'manual'|'time'='manual'){status.endReason=reason;status.state='stopped';},
    summary(){return {id:this.runId,endedAt:status.state==='running'?null:new Date(now).toISOString(),startedAt:new Date(start).toISOString(),
     endReason:status.endReason,error:status.error,country:'US',state:status.state,counts:{collectedRun:status.counts.collectedRun},
     firstNo:1,lastNo:status.counts.collectedRun};}};
   runners.push(runner);
   return runner;
  },
 };
 const schedule=new BatchRotation(deps,createBatchPlan(selected,now,startBatch));
 const step=async(ms=20_000)=>{now+=ms;await schedule.tick();await later();};
 const finish=(i:number,end:GrowStatus['endReason']='warm_done',error:string|null=null)=>{
  const status=runners[i].status;
  status.state=end==='restricted'?'restricted':error?'failed':'stopped';
  status.endReason=end;
  status.error=error;
 };
 return {schedule,step,finish,runners,archived,closeCalls,unableToClose,
  restore(){
   const restored=new BatchRotation(deps,structuredClone(save!));
   restored.recover(t=>runners.find(r=>r.runId===t.runId)?.summary());
   return restored;
  }};
}

test('batch grouping keeps the selected order and accommodates an additional batch',()=>{
 const groups=groupBatchWindows(emails);
 assert.deepEqual(groups.map(group=>group.length),[10,10,3]);
 assert.deepEqual(groups.flat(),emails);
});

test('starting at batch two keeps group numbers and wraps after the last batch',async()=>{
 const f=fixture(emails,2);
 assert.equal(f.schedule.info().batch,2);
 assert.equal(f.schedule.info().batchEndsAt,new Date(start+DAY).toISOString());
 await f.step(0);
 assert.equal(f.runners[0].email,emails[10]);
 f.finish(0);
 await f.step(DAY);
 await f.step(0);
 assert.equal(f.schedule.info().batch,3);
 await f.step(DAY);
 assert.equal(f.schedule.info().batch,1);
 assert.deepEqual(f.schedule.plan.groups.flat(),emails);
});

test('warming uses four slots, waits for actual closure, and serves earlier completed windows first',async()=>{
 const f=fixture(emails.slice(0,10));
 for(let i=0;i<5;i++)await f.step();
 assert.deepEqual(f.runners.map(r=>r.email),emails.slice(0,4));
 assert.ok(f.runners.every(r=>r.options.warmOnly&&r.options.stopValue===240));
 f.unableToClose.add(emails[0]);
 for(let i=0;i<4;i++)f.finish(i);
 await f.step();
 assert.ok(f.schedule.plan.day.closing.includes(emails[0]));
 for(let i=0;i<3;i++)await f.step();
 assert.deepEqual(f.runners.map(r=>r.email),emails.slice(0,7));
 await f.step();
 assert.equal(f.runners.length,7,'an unclosed browser keeps its slot');
 f.unableToClose.delete(emails[0]);
 await f.step();
 for(let i=0;i<3;i++)f.finish(i+4);
 await f.step();
 for(let i=0;i<4;i++)await f.step();
 assert.equal(f.runners.length,10);
 assert.equal(f.schedule.plan.day.rotation.phase,'warm');
 for(let i=7;i<10;i++)f.finish(i,'warm_timeout');
 await f.step();
 await f.step();
 assert.equal(f.runners[10].email,emails[1],'first successfully closed warm-up takes the first collection turn');
 assert.equal(f.runners[10].options.seedRules.minFollowers,10_000);
 assert.equal(f.runners[10].options.seedRules.maxFollowers,null);
 assert.equal(f.runners[10].options.warmOnly,undefined);
 assert.equal(f.runners[10].options.stopValue,120);
 assert.deepEqual(f.runners[10].options.lowYield,{pages:5,minNew:1});
 assert.ok(f.closeCalls.length>=11);
});

test('confirmation and failures hold one account and allow queueing it again',async()=>{
 const f=fixture(emails.slice(0,3));
 await f.step();await f.step();await f.step();
 f.finish(0,'needs_human','弹窗需要确认');
 f.finish(1,'network','网络不通');
 f.finish(2);
 await f.step();await f.step();
 assert.equal(f.schedule.info().accounts[0].status,'review');
 assert.equal(f.schedule.info().accounts[1].status,'failed');
 assert.equal(f.schedule.info().phase,'collect');
 assert.equal(f.runners[3].email,emails[2]);
 f.schedule.requeue(emails[0]);f.schedule.requeue(emails[1]);
 f.finish(3,'time');
 await f.step();await f.step();await f.step();
 assert.deepEqual(f.runners.slice(4).map(run=>run.email),emails.slice(0,2));
 assert.ok(f.runners.slice(4).every(run=>run.options.warmOnly));
 f.schedule.pause(emails[0]);
 await f.step();
 assert.equal(f.schedule.info().accounts[0].status,'paused');
 assert.equal(f.schedule.info().accounts[1].status,'warming');
});

test('the 24-hour deadline stops work and starts the next batch only after closing the old window',async()=>{
 const f=fixture();
 await f.step();
 f.unableToClose.add(emails[0]);
 await f.step(DAY);
 assert.equal(f.runners[0].status.endReason,'time');
 await f.step();
 assert.equal(f.schedule.info().batch,1);
 assert.equal(f.runners.length,1);
 f.unableToClose.clear();
 await f.step();
 await f.step();
 assert.equal(f.schedule.info().batch,2);
 assert.equal(f.schedule.info().batchStartedAt,new Date(start+DAY).toISOString());
 assert.equal(f.schedule.info().phase,'warm');
 assert.deepEqual(f.archived.map(r=>[r.state,r.endReason]),[['done','time']]);
 await f.step();
 assert.equal(f.runners[1].email,emails[10]);
});

test('restart restores the current deadline, completed warm-up and the close-before-reopen rule',async()=>{
 const f=fixture(emails.slice(0,2));
 await f.step();await f.step();
 f.finish(0);
 f.schedule.pause(emails[1]);
 const restored=f.restore();
 assert.deepEqual(restored.plan.day.closing,emails.slice(0,2));
 assert.equal(restored.info().batchEndsAt,new Date(start+DAY).toISOString());
 assert.equal(restored.plan.day.members[emails[0]].warmed,true);
 assert.equal(restored.plan.holds[emails[1]].kind,'paused');
 await restored.tick();await later();
 assert.deepEqual(restored.plan.day.closing,[]);
 assert.equal(restored.info().accounts[0].status,'queued');
 assert.equal(restored.info().accounts[1].status,'paused');
});

test('collection switches to the waiting account when available and resumes without a fixed wait',async()=>{
 const f=fixture(emails.slice(0,2));
 await f.step();f.finish(0);
 await f.step();f.finish(1);
 await f.step();await f.step();
 assert.equal(f.runners[2].email,emails[0]);
 f.finish(2,'low_yield');
 await f.step();
 assert.equal(f.runners[3].email,emails[1]);
 f.schedule.pause(emails[0]);
 f.finish(3,'low_yield');
 await f.step();await f.step();
 assert.equal(f.runners[4].email,emails[1],'the queue may reuse the only eligible account');
});

test('an older plan resumes with the current follower policy and ignores persisted rest timestamps',async()=>{
 const f=fixture(emails.slice(0,1));
 await f.step();f.finish(0);
 await f.step();
 const old=f.schedule.plan as BatchPlan&{restMinutes:number};
 old.restMinutes=30;
 Object.assign(old.day.members[emails[0]],{readyAt:start+DAY*10});
 Object.assign(old.day.rotation.opts,{minFollowers:100_000,maxFollowers:10_000_000});
 f.schedule.persist();
 const restored=f.restore();
 await restored.tick();
 assert.equal(f.runners[1].options.mode,'collect');
 assert.equal(restored.plan.day.rotation.opts.minFollowers,10_000);
 assert.equal(restored.plan.day.rotation.opts.maxFollowers,null);
});
