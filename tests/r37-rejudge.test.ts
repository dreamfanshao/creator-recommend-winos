// R37: the AI cover quota is shared across sources (home/reels first) instead of "explore collected first takes it
// all"; an explicit re-judgement of quota-skipped candidates from stored covers; resumed quick sessions browse the
// topic for 3 minutes. Isolated DB and stubs; no browser, no server, no AI.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {WebJobHandlers} from '../server/services/handlers';
import {balancedQueue,defaultRuleSettings,FEED_QUOTA_REASON,filterCandidates} from '../server/services/collect-pipeline';
import {QUICK,runQuickSession,type QuickDeps} from '../server/services/quick-session';

const cand=(u:string,source:string)=>({username:u,fullName:'',isVerified:false,following:false,source,label:'Suggested Reel',mediaCode:u,mediaId:u,mediaType:'reel',caption:'tech review',coverUrl:'https://x.cdninstagram.com/'+u,likes:null,comments:null,paidPartnership:false,observedAt:'t'}) as any;
/** The real R36 composition, in collection order: explore first (21), then home/feed (5), then reels (13). */
const REAL=[...Array.from({length:21},(_,i)=>cand(`ex_${i}`,'explore')),...Array.from({length:5},(_,i)=>cand(`home_${i}`,'feed')),...Array.from({length:13},(_,i)=>cand(`reel_${i}`,'reels'))];
const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any;

test('balancedQueue: same total (24), home and reels no longer starved by explore collected first',()=>{
 const [q,over]=balancedQueue(REAL,24);
 const by=(l:any[],s:string)=>l.filter(c=>c.source===s).length;
 assert.equal(q.length,24);assert.equal(over.length,REAL.length-24);
 assert.deepEqual({feed:by(q,'feed'),reels:by(q,'reels'),explore:by(q,'explore')},{feed:5,reels:10,explore:9});
 assert.deepEqual(q.slice(0,3).map(c=>c.source),['feed','reels','explore'],'round-robin from home/reels');
 assert.deepEqual(balancedQueue(REAL.slice(0,21),24)[0].length,21,'one source alone still uses the quota');
});

test('filterCandidates: the AI sees the balanced 24; the rest is recorded as quota-skipped (same AI total, same rules)',async()=>{
 const sent:string[]=[];
 const out=await filterCandidates(profile,REAL,{self:'me',seeds:new Set(),following:new Set(),seen:new Set()},defaultRuleSettings(),{
  cover:async c=>'data:'+c.username,
  sheet:async cards=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))} as any}),
  feed:async(_p,s)=>{sent.push(...s.candidates.map(c=>c.username));return {accepted:[],rejected:s.candidates.map(c=>({username:c.username,reason:'off topic'})),unknown:[]} as any;},
 },{requireCaption:false,maxFeedCards:24});
 assert.equal(sent.length,24);assert.ok(['home_0','home_4','reel_0'].every(u=>sent.includes(u)));
 const skipped=out.filter(o=>o.reason===FEED_QUOTA_REASON);assert.equal(skipped.length,15);
 assert.ok(skipped.every(o=>o.stage==='feed_unknown'&&o.candidate.source!=='feed'));
});

test('resumed quick (validated reuse) browses the topic for 3 minutes; a fresh quick keeps 9',async()=>{
 const minutes:number[]=[];
 const base=(reused?:Map<string,any>):QuickDeps=>({seeds:['s_a'],viewer:'v',interactionsAuthorised:false,lastLoginAt:0,now:Date.now,rng:()=>0.5,reused,
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{},countFollow:async()=>{},dayCounts:async()=>({follows:0,likes:0,saves:0}),
  openSeed:async u=>({status:'ok',url:'',username:u}),watchPosts:async()=>({codes:[]}),dwell:async()=>{},follow:async()=>'followed',similar:async()=>({state:'ok',usernames:[]}),
  topic:async b=>{minutes.push(b.minutes);return null;},collect:async()=>({}),verify:async()=>({read:0,evaluated:0,skipped:0,accepted:0}),event:async()=>{},stopRestricted:async()=>{throw new Error('x');}});
 await runQuickSession(base(new Map([['s_a',{posts:2,dwellSeconds:90,fromJob:'old'}]])));
 await runQuickSession(base());
 assert.deepEqual(minutes,[QUICK.resumeTopicMinutes,QUICK.topicMinutes]);assert.equal(QUICK.resumeTopicMinutes,3);
});

// ---------- explicit re-judgement of the run's quota-skipped candidates (no new collection) ----------
async function setup(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),run=randomUUID(),job=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'seh_acct',$2,'manual','warming',true,'America/Chicago','US')",[account,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:['https://www.instagram.com/seed_a/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(profile),JSON.stringify([account])]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'quick',$2,$3,'cancelled',now()-interval '30 minutes',now()-interval '10 minutes')",[job,account,run]);
 await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-interval '20 minutes')",[run,JSON.stringify({seeds:[{username:'seed_a',status:'visited',posts:2,dwellSeconds:120}]})]);
 const add=(u:string,source:string,stage:string,reason:string,cover:string|null)=>store.query("INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,stage,reason) VALUES($1,$2,$3,$4,'Suggested Reel','tech review',$5,$6,$7)",[randomUUID(),run,u,source,cover,stage,reason]);
 for(const [u,s] of [['home_1','feed'],['reel_1','reels'],['reel_2','reels'],['ex_1','explore']])await add(u,s,'feed_unknown',FEED_QUOTA_REASON,'https://x.cdninstagram.com/'+u);
 await add('judged_unknown','explore','feed_unknown','作者不可读','https://x.cdninstagram.com/j');// already judged → untouched
 await add('no_cover','reels','feed_unknown',FEED_QUOTA_REASON,null);// cannot be judged from a stored cover
 await add('already_rejected','explore','feed_rejected','off topic','https://x.cdninstagram.com/r');
 return {d,store,account,run,job};
}

test('re-judge: only quota-skipped rows with a stored cover are judged; rows updated in place; nothing new; no collect count',async()=>{
 const t=await setup();
 const h=new WebJobHandlers(t.store,null as any,null as any,null as any,null as any);
 const sent:string[]=[];
 (h as any).feedDeps=async()=>({requireCaption:false,deps:{cover:async (c:any)=>'data:'+c.username,
  sheet:async (cards:any[])=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))}}),
  feed:async(_p:any,s:any)=>{sent.push(...s.candidates.map((c:any)=>c.username));return {accepted:[{username:'reel_1',reason:'tech cover'}],rejected:s.candidates.filter((c:any)=>c.username!=='reel_1').map((c:any)=>({username:c.username,reason:'off topic'})),unknown:[]};}}});
 const before=(await t.store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[t.run]))[0].n;
 const account=await t.store.account(t.account);
 const r=await (h as any).rejudgeFeedQuota({account,ig:{page:null},context:null,today:'2026-10-19'},(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 assert.deepEqual(sent.sort(),['ex_1','home_1','reel_1','reel_2']);
 assert.deepEqual(r,{rejudged:4,verifyPending:1,feedRejected:3,feedUnknown:0});
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[t.run]))[0].n,before,'no new candidate');
 const row=async(u:string)=>(await t.store.query('SELECT stage,verdict,reason FROM candidates WHERE run_id=$1 AND username=$2',[t.run,u]))[0];
 assert.deepEqual(await row('reel_1'),{stage:'verify_pending',verdict:null,reason:'重判：tech cover'},'cover passed → still needs strict profile verification');
 assert.deepEqual(await row('judged_unknown'),{stage:'feed_unknown',verdict:null,reason:'作者不可读'});
 assert.deepEqual(await row('no_cover'),{stage:'feed_unknown',verdict:null,reason:FEED_QUOTA_REASON});
 assert.deepEqual((await t.store.day(t.account,'2026-10-19')).collect_sessions,0,'not a collection');
 await t.d.close();
});

test('resume with collectMode=rejudge_quota: payload carries it (admin option); refused when nothing is quota-skipped',async()=>{
 const t=await setup();
 const runs=new RunsService(t.store,new JobsService(t.store,{execute:async()=>({})}),{} as any,new ProxiesService(t.store),new AccountDuckService(t.store,async()=>{throw new Error('no supplier');}));
 const r=await runs.resumeQuick(t.run,{fromJobId:t.job,collectMode:'rejudge_quota'});
 assert.equal(r.collectMode,'rejudge_quota');
 const [j]=await t.store.query('SELECT payload FROM jobs WHERE id=$1',[r.jobId]);assert.deepEqual(j.payload,{reuseObservationFrom:t.job,collectMode:'rejudge_quota'});
 await t.store.query("UPDATE jobs SET state='cancelled',finished_at=now() WHERE id=$1",[r.jobId]);
 await t.store.query("UPDATE candidates SET reason='x' WHERE reason=$1",[FEED_QUOTA_REASON]);
 await assert.rejects(runs.resumeQuick(t.run,{fromJobId:t.job,collectMode:'rejudge_quota'}),(e:any)=>e.code==='nothing_to_rejudge');
 await assert.rejects(runs.resumeQuick(t.run,{fromJobId:t.job,collectMode:'something_else'}));
 await t.d.close();
});
