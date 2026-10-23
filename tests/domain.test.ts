import {test} from 'node:test';
import assert from 'node:assert/strict';
import {STAGES,captionMatches,isReady,sessionBudget,stageFor,warmupDay,watchSeconds} from '../server/domain/warmup-policy';
import {cooldownUntil,dueSession,inActiveWindow,planDay} from '../server/domain/schedule';
import {backoffMs,feedQuota,requestsPerMinute} from '../server/domain/pacing';
import {canTransition,purchaseQuantity} from '../server/domain/account-state';

const seq=(...values:number[])=>{let i=0;return ()=>values[i++%values.length];};

test('warmup stages follow the plan table (days 1–3 observe, 4–7 light, 8+ stable)',()=>{
 assert.equal(warmupDay('2026-10-01','2026-10-01'),1);
 assert.deepEqual([1,3,4,7,8,30].map(d=>stageFor(d).stage),['observe','observe','light','light','stable','stable']);
 assert.deepEqual([STAGES.observe.likesPerDay,STAGES.observe.followsPerDay,STAGES.light.likesPerDay,STAGES.light.followsPerDay,STAGES.stable.likesPerDay,STAGES.stable.followsPerDay],[0,0,10,2,20,5]);
 assert.equal(STAGES.light.likesPerSession,3);
 const b=sessionBudget(STAGES.light,{likes:9,follows:2},{followEnabled:true},()=>0);
 assert.deepEqual([b.minutes,b.likes,b.follows],[10,1,0]);
 assert.equal(sessionBudget(STAGES.stable,{likes:0,follows:0},{followEnabled:false}).follows,0);
 assert.equal(isReady(8,7,false,7),true);assert.equal(isReady(7,7,false,7),false);assert.equal(isReady(9,7,true,7),false);
 // R34: the calendar alone is not evidence — 7 days of directed (topic-search) warmup are required.
 assert.equal(isReady(30,7,false,2),false);assert.equal(isReady(30,7,false,6),false);assert.equal(isReady(8,7,false,8),true);
});

test('watch time is random 8–30 s (no fixed 12 s) and longer for topical captions',()=>{
 const values=Array.from({length:400},()=>watchSeconds(Math.random()<0.5));
 assert.ok(values.every(v=>v>=8&&v<=30));assert.ok(new Set(values).size>10);
 assert.ok(watchSeconds(true,()=>0)>=18);assert.ok(watchSeconds(false,()=>0.999)<=14);
 assert.equal(captionMatches('My new iPhone camera test',['smartphone reviews','iphone']),true);
 assert.equal(captionMatches('Dinner recipe',['tech product reviews']),false);
});

test('session plan: inside 09:00–23:00 proxy time, ≥2 h apart, fixed per day; cooldown next morning',()=>{
 for(let i=0;i<50;i++){
  const plan=planDay('2026-10-20','America/New_York',3);
  const hours=plan.map(p=>Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit'}).format(new Date(p.at))));
  assert.ok(hours.every(h=>h>=9&&h<23),String(hours));
  for(let k=1;k<plan.length;k++)assert.ok(Date.parse(plan[k].at)-Date.parse(plan[k-1].at)>=2*3600_000);
 }
 const plan=[{at:'2026-10-20T14:00:00.000Z',kind:'warmup' as const,done:false},{at:'2026-10-20T20:00:00.000Z',kind:'warmup' as const,done:false}];
 assert.equal(dueSession(plan,new Date('2026-10-20T13:00:00Z')),-1);
 assert.equal(dueSession(plan,new Date('2026-10-20T14:30:00Z')),0);
 assert.equal(dueSession(plan,new Date('2026-10-20T19:00:00Z')),-1,'missed sessions older than 3 h are skipped, not replayed');
 const until=cooldownUntil('America/New_York','2026-10-20',()=>0);
 assert.equal(until.toISOString(),'2026-10-21T13:00:00.000Z');
 assert.equal(inActiveWindow('America/New_York',new Date('2026-10-20T14:00:00Z')),true);
 assert.equal(inActiveWindow('America/New_York',new Date('2026-10-20T06:00:00Z')),false);
});

test('pacing and procurement helpers',()=>{
 assert.deepEqual([100,500,1000,2000].map(requestsPerMinute),[4,2.5,2,1.5]);
 assert.deepEqual([1,2,3,9].map(backoffMs),[15000,30000,60000,120000]);
 assert.equal(feedQuota(20),32);
 assert.equal(purchaseQuantity(2,'US','US'),3);assert.equal(purchaseQuantity(2,'','US'),3);assert.equal(purchaseQuantity(3,'','US'),5);assert.equal(purchaseQuantity(0,'',''),0);
 assert.equal(canTransition('logging_in','credential_rejected'),true);
 assert.equal(canTransition('credential_rejected','warming'),false);
 assert.equal(canTransition('retired','ready'),false);
 void seq;
});
