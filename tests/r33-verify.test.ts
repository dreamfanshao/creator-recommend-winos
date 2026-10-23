// R33 (2026-10-19, real queue): 21 verify_pending rows, the first 19 people-list celebrities without a cover, the last 2
// already accepted by the feed (cover) judgement; the old query read 15 by created_at and judged them all at once, even
// for a target of 1. Isolated in-memory DB and stubs only; no browser, no server.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {RestrictionError} from '../server/core/errors';
import {Store} from '../server/services/store';
import {WebJobHandlers} from '../server/services/handlers';
import {runVerification,VERIFY_QUEUE_SQL,type VerifyDeps,type VerifyRow} from '../server/services/verify-pipeline';

const ev=(u:string)=>({id:'e-'+u,username:u,url:`https://www.instagram.com/${u}/`,items:[{id:'i',kind:'ui',text:u}],evidenceScope:'visible_profile_text',observedAt:'t'}) as any;
const decision=(u:string,verdict:'accepted'|'rejected'|'unknown')=>({username:u,verdict,reason:verdict,evidenceRefs:[],countryVerified:verdict==='accepted',country:verdict==='accepted'?'US':null});

async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}
async function seedRun(store:Store,target=1){
 const run=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'verifying',$4,'[]'::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:null,target,seeds:[],accountsPerRun:1,skipWarmup:true}),JSON.stringify({themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'}),target]);
 // Same order as observed: 19 people rows first (oldest), then a covered row without a feed verdict, then 2 feed-accepted.
 let t=0;const add=async(u:string,source:string,feed:object|null)=>{t++;await store.query(
  "INSERT INTO candidates(id,run_id,username,source,stage,reason,feed_decision,created_at) VALUES($1,$2,$3,$4,'verify_pending','x',$5::jsonb,now()-make_interval(secs=>$6))",
  [randomUUID(),run,u,source,feed?JSON.stringify(feed):null,1000-t]);};
 for(let i=0;i<19;i++)await add(`celeb_${i}`,'people',null);
 await add('covered_no_feed','explore',null);
 await add('feed_ok_1','explore',{username:'feed_ok_1',verdict:'accepted',reason:'tech cover'});
 // R41: verification only reads Explore candidates — the 2nd feed-accepted row is an Explore post too.
 await add('feed_ok_2','explore',{username:'feed_ok_2',verdict:'accepted',reason:'tech cover'});
 return run;
}

test('queue order: feed-accepted first, then other covered rows, then people (people are kept, only later)',async()=>{
 const {d,store}=await db();const run=await seedRun(store);
 const rows=(await store.query(VERIFY_QUEUE_SQL,[run,60])).map((r:any)=>r.username);
 assert.deepEqual(rows.slice(0,3),['feed_ok_1','feed_ok_2','covered_no_feed']);
 assert.equal(rows.length,22);assert.deepEqual(rows.slice(3),Array.from({length:19},(_,i)=>`celeb_${i}`));
 await d.close();
});

/** Stub deps over in-memory rows: records reads, judged batches and marks. */
function stub(o:{target:number;verdicts:Record<string,'accepted'|'rejected'|'unknown'>;cached?:string[];unreadable?:string[];throwAtRead?:number;timeLeft?:()=>boolean}){
 const log={reads:[] as string[],batches:[] as string[][],marks:{} as Record<string,string>};
 let accepted=0;
 const deps:VerifyDeps={
  remaining:async()=>o.target-accepted,
  cached:async r=>o.cached?.includes(r.username)?{status:'ok',reason:null,evidence:ev(r.username),followers:null}:null,
  read:async(r,index)=>{if(o.throwAtRead===index)throw new RestrictionError('rate_limited');log.reads.push(r.username);
   return o.unreadable?.includes(r.username)?{status:'skipped',reason:'private_profile',evidence:null,followers:null}:{status:'ok',reason:null,evidence:ev(r.username),followers:1000};},
  judge:async e=>{log.batches.push(e.map(x=>x.username));const out={accepted:[] as any[],rejected:[] as any[],unknown:[] as any[]};
   for(const x of e){const v=o.verdicts[x.username];if(v)out[v].push(decision(x.username,v));}return out;},
  markUnreadable:async(r,reason)=>{log.marks[r.username]='unknown:'+reason;},
  markVerdict:async(r,v)=>{log.marks[r.username]=v;if(v==='accepted')accepted++;},
  timeLeft:o.timeLeft??(()=>true),
 };
 return {deps,log};
}
const rows=(...u:string[]):VerifyRow[]=>u.map(x=>({id:'id-'+x,username:x}));

test('target 1 and the first row qualifies: exactly ONE profile read and one judge call',async()=>{
 const {deps,log}=stub({target:1,verdicts:{a:'accepted',b:'accepted'}});
 const r=await runVerification(rows('a','b','c'),15,deps);
 assert.deepEqual(log.reads,['a']);assert.deepEqual(log.batches,[['a']]);assert.deepEqual(r,{read:1,evaluated:1,skipped:0,accepted:1});
 assert.deepEqual(log.marks,{a:'accepted'},'b and c untouched (stay pending)');
});

test('target 1, first rejected / unreadable: continues with the next rows one by one until accepted',async()=>{
 const {deps,log}=stub({target:1,verdicts:{a:'rejected',c:'accepted'},unreadable:['b']});
 const r=await runVerification(rows('a','b','c','d'),15,deps);
 assert.deepEqual(log.reads,['a','b','c']);assert.deepEqual(log.batches,[['a'],['c']]);
 assert.deepEqual(log.marks,{a:'rejected',b:'unknown:private_profile',c:'accepted'});assert.equal(r.accepted,1);
});

test('batches are min(3, still needed); nothing is forced to accepted; an unanswered row stays pending',async()=>{
 const {deps,log}=stub({target:5,verdicts:{a:'unknown',b:'rejected',d:'accepted'}});// c gets no answer
 await runVerification(rows('a','b','c','d','e'),15,deps);
 assert.deepEqual(log.batches,[['a','b','c'],['d','e']]);
 assert.deepEqual(log.marks,{a:'unknown',b:'rejected',d:'accepted'});assert.ok(!('c' in log.marks)&&!('e' in log.marks));
});

test('cached profiles cost no read budget; when the budget is spent the rest stays pending',async()=>{
 const {deps,log}=stub({target:9,verdicts:{},cached:['a','b']});
 const r=await runVerification(rows('a','b','c','d'),1,deps);
 assert.deepEqual(log.reads,['c']);assert.equal(r.read,1);assert.deepEqual(log.batches,[['a','b','c']]);assert.ok(!('d' in log.marks));
});

test('out of session time: stops before the next profile',async()=>{
 let n=0;const {deps,log}=stub({target:9,verdicts:{},timeLeft:()=>++n<=2});
 await runVerification(rows('a','b','c'),15,deps);
 assert.deepEqual(log.reads,['a','b']);
});

// ---------- the real handler: order, per-read quota count, restriction mid-way keeps the count ----------
function fakeIg(o:{limitOn?:string}){
 let current='about:blank';const visited:string[]=[];
 const page:any={url:()=>current,waitForTimeout:async()=>{},
  evaluate:async()=>{const u=new URL(current).pathname.slice(1,-1);return {headers:1,text:`${u}\nName ${u}\n10 posts\n2,000 followers\n5 following\nTech reviews`,privateText:false};}};
 const ig:any={page,remainingMs:()=>60*60_000,guard:async()=>{},
  goto:async(u:string)=>{const name=new URL(u).pathname.slice(1,-1);if(name===o.limitOn)throw new RestrictionError('rate_limited');visited.push(name);current=u;}};
 return {ig,visited};
}
async function handlerFor(store:Store,verdicts:Record<string,'accepted'|'rejected'|'unknown'>){
 const judged:string[][]=[];
 const ai:any={creator:async()=>({filterCandidates:async(_p:any,e:any[])=>{judged.push(e.map(x=>x.username));const out={accepted:[] as any[],rejected:[] as any[],unknown:[] as any[]};
  for(const x of e){const v=verdicts[x.username]??'unknown';out[v].push(decision(x.username,v));}return out;}})};
 return {h:new WebJobHandlers(store,null as any,ai,null as any,null as any),judged};
}
async function accountFor(store:Store){
 const id=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,timezone) VALUES($1,'acct_x',$2,'manual','warming','America/Chicago')",[id,store.vault.seal({})]);
 return await store.account(id);
}

test('verify job: reads the feed-accepted candidate first, stops at target 1 after ONE read, counts it at once',async()=>{
 const {d,store}=await db();const run=await seedRun(store,1);const account=await accountFor(store);const today='2026-10-19';
 const {h,judged}=await handlerFor(store,{feed_ok_1:'accepted'});const {ig,visited}=fakeIg({});
 const r=await (h as any).verify({account,ig,context:null,today,userId:'1'},{run_id:run,id:randomUUID()});
 assert.deepEqual(r,{read:1,evaluated:1,skipped:0,accepted:1});assert.deepEqual(visited,['feed_ok_1']);assert.deepEqual(judged,[['feed_ok_1']]);
 assert.equal((await store.day(account.id,today)).profile_reads,1);
 const pending=(await store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='verify_pending'",[run]))[0].n;
 assert.equal(pending,21,'every other row stays verify_pending');
 await d.close();
});

test('verify job: a restriction on the 2nd profile propagates; the 1st real read stays counted; later rows stay pending',async()=>{
 const {d,store}=await db();const run=await seedRun(store,1);const account=await accountFor(store);const today='2026-10-19';
 const {h}=await handlerFor(store,{feed_ok_1:'rejected'});
 const {ig,visited}=fakeIg({limitOn:'feed_ok_2'});
 await assert.rejects((h as any).verify({account,ig,context:null,today,userId:'1'},{run_id:run,id:randomUUID()}),(e:any)=>e instanceof RestrictionError);
 assert.deepEqual(visited,['feed_ok_1']);
 assert.equal((await store.day(account.id,today)).profile_reads,1,'the completed read is not lost');
 const [a]=await store.query("SELECT stage,verdict FROM candidates WHERE run_id=$1 AND username='feed_ok_1'",[run]);assert.deepEqual(a,{stage:'verified',verdict:'rejected'});
 const pending=(await store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='verify_pending'",[run]))[0].n;assert.equal(pending,21);
 await d.close();
});
