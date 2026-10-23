// R12: restriction evidence (redacted trigger source). R13: run message when every account is cooling.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {RestrictionError} from '../server/core/errors';
import {RestrictionGuard,routeCategory} from '../server/instagram/restriction';
import {Store} from '../server/services/store';
import {ProxiesService} from '../server/services/proxies.service';
import {SessionRunner} from '../server/services/sessions';
import {JobsService} from '../server/services/jobs.service';
import {RunsService,coolingMessage} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AiService} from '../server/services/ai.service';

const SECRET_USER='secret_user.01';
const fakeResponse=(url:string,status:number,resourceType='xhr',method='POST')=>({url:()=>url,status:()=>status,headers:()=>({'set-cookie':'sessionid=abc','x-ig-set-www-claim':'tok'}),request:()=>({resourceType:()=>resourceType,method:()=>method}),json:async()=>({})});
function fakePage(initialUrl='https://www.instagram.com/'){
 let url=initialUrl;const listeners:((r:any)=>void)[]=[];
 return {listeners,setUrl:(u:string)=>{url=u;},emit:(r:any)=>listeners.forEach(l=>l(r)),
  page:{url:()=>url,on:(_e:string,l:any)=>listeners.push(l),off:()=>{},evaluate:async()=>''} as any};
}

test('R12 route categories keep host and a coarse route only (no usernames, ids or query strings)',()=>{
 const cases:[string,string,string][]=[
  [`https://www.instagram.com/api/v1/users/web_profile_info/?username=${SECRET_USER}`,'www.instagram.com','api_v1/users'],
  [`https://www.instagram.com/${SECRET_USER}/`,'www.instagram.com','profile'],
  ['https://www.instagram.com/p/C9xYzAbC123/','www.instagram.com','post'],
  ['https://www.instagram.com/graphql/query?doc_id=26119595701076165&variables=%7B%7D','www.instagram.com','graphql'],
  ['https://www.instagram.com/explore/search/keyword/?q=phone%20review','www.instagram.com','explore/search'],
  ['https://www.instagram.com/accounts/login/?next=%2F','www.instagram.com','accounts/login'],
  ['https://i.instagram.com/api/v1/feed/timeline/','i.instagram.com','api_v1/feed'],
  ['https://www.instagram.com/ajax/bz?__a=1&__req=2','www.instagram.com','ajax'],
  ['https://www.instagram.com/','www.instagram.com','root'],
  ['https://evil.example/x/y/z','other','other'],
 ];
 for(const [url,host,route] of cases)assert.deepEqual(routeCategory(url),{host,route},url);
});

test('R12 guard: real HTTP 429 still stops at once and now carries redacted evidence; first signal wins',async()=>{
 const f=fakePage();const guard=new RestrictionGuard(f.page);guard.stage='open_home';
 f.emit(fakeResponse(`https://www.instagram.com/graphql/query?doc_id=1&variables={"username":"${SECRET_USER}"}`,429));
 f.emit(fakeResponse('https://www.instagram.com/challenge/AbC/',200,'document','GET'));
 const err=await guard.check(false).then(()=>null,e=>e);
 assert.ok(err instanceof RestrictionError);assert.equal(err.restriction,'rate_limited');
 assert.deepEqual(err.evidence,{source:'http_status',httpStatus:429,host:'www.instagram.com',route:'graphql',resourceType:'xhr',method:'POST',stage:'open_home'});
 assert.deepEqual(err.details,{evidence:err.evidence});
 const dump=JSON.stringify({evidence:err.evidence,details:err.details,message:err.message});
 for(const leak of [SECRET_USER,'doc_id','variables','sessionid','tok','set-cookie'])assert.equal(dump.includes(leak),false,leak);
 // Page-URL signals record where the page is, not its query or path values.
 const g=fakePage(`https://www.instagram.com/challenge/?next=/${SECRET_USER}/`);
 const e2=await new RestrictionGuard(g.page).check(false).then(()=>null,e=>e);
 assert.equal(e2.restriction,'challenge');assert.equal(e2.evidence.source,'page_url');assert.equal(e2.evidence.route,'challenge');
 assert.equal(JSON.stringify(e2.evidence).includes(SECRET_USER),false);
});

async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}
async function seed(store:Store,status:string,extra:Record<string,unknown>={}){
 const host=randomUUID(),proxy=randomUUID(),account=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,'t','124.156.141.30','Administrator','/k','/kh','124.156.141.30')",[host]);
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'http',$2,$3,'US','America/Chicago','en-US','bound')",[proxy,store.vault.seal({host:'x',port:1,username:'',password:''}),randomUUID()]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,proxy_id,host_id,bit_profile_id) VALUES($1,$2,$3,'manual','US','America/Chicago','en-US',$4,$5,$6,'bitprofile1')",[account,SECRET_USER,store.vault.seal({username:SECRET_USER,password:'p',totpSecret:'JBSWY3DPEHPK3PXP'}),status,proxy,host]);
 for(const [k,v] of Object.entries(extra))await store.query(`UPDATE accounts SET ${k}=$2 WHERE id=$1`,[account,v]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,account]);
 const profile={themeId:'consumer_technology',themeLabel:'消费电子与数码',subtopics:[],styleTraits:[],keywords:['phone review'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
 await store.query("INSERT INTO runs(id,source,request,profile,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'logging_in','等待首次登录（代理时区 9–23 点执行）',5,$4::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'phone',country:'US',target:5,seeds:[],accountsPerRun:1,skipWarmup:false}),JSON.stringify(profile),JSON.stringify([account])]);
 return {account,run};
}

test('R12 session: first Instagram navigation hit by HTTP 429 → strict stop, evidence in run_event, no extra Instagram request',async()=>{
 const {d,store}=await db();const {account,run}=await seed(store,'provisioned');
 const f=fakePage('about:blank');const gotos:string[]=[];
 const page={...f.page,isClosed:()=>false,waitForTimeout:async()=>{},context:()=>context,locator:()=>({innerText:async()=>'',count:async()=>0,filter(){return this;},first(){return this;},evaluateAll:async()=>[]}),
  evaluate:async()=>({timezone:'America/Chicago',language:'en-US'}),
  goto:async(u:string)=>{gotos.push(u);f.setUrl(u);if(u==='https://www.instagram.com/')f.emit(fakeResponse(`https://www.instagram.com/graphql/query?variables=${SECRET_USER}`,429));return {ok:()=>true};}};
 const probe={goto:async()=>({ok:()=>true}),locator:()=>({innerText:async()=>'{"ip":"73.1.2.3","country":"US","timezone":"America/Chicago"}'}),close:async()=>{}};
 const context={newPage:async()=>probe,cookies:async()=>[]};
 const cloudPc:any={acquire:async()=>({page,context,release:()=>{}}),closeProfile:async()=>{throw new Error('must not close on restriction');}};
 const runner=new SessionRunner(store,cloudPc,new ProxiesService(store));
 const err=await runner.run(account,{kind:'login',minutes:5,runId:run},async()=>{throw new Error('body must not run');}).then(()=>null,e=>e);
 assert.ok(err instanceof RestrictionError);assert.equal(err.evidence.stage,'open_home');
 assert.deepEqual(gotos,['https://www.instagram.com/','about:blank'],'one navigation, then park; nothing else');
 // R76 (user decision 2026-10-21): no cooling — the session stopped strictly; the account keeps its status.
 const a=await store.account(account);assert.equal(a.status,'provisioned');assert.equal(a.cooldown_until,null);assert.equal(a.ever_logged_in,false);
 const [day]=await store.query('SELECT sessions,logins FROM account_days WHERE account_id=$1',[account]);assert.deepEqual({s:day.sessions,l:day.logins},{s:1,l:0});
 const [ev]=await store.query("SELECT message,data FROM run_events WHERE run_id=$1 AND step='restriction'",[run]);
 assert.match(ev.message,/HTTP 429 · www\.instagram\.com · graphql · xhr · 阶段 open_home/);
 assert.deepEqual(ev.data.evidence,{source:'http_status',httpStatus:429,host:'www.instagram.com',route:'graphql',resourceType:'xhr',method:'POST',stage:'open_home'});
 assert.equal(JSON.stringify(ev).includes(SECRET_USER),false);
 await d.close();
});

test('R12 jobs: a failed job keeps the redacted evidence in jobs.result and its run event',async()=>{
 const {d,store}=await db();const {account,run}=await seed(store,'ready');
 const evidence={source:'http_status' as const,httpStatus:429,host:'www.instagram.com',route:'api_v1/discover',resourceType:'fetch',method:'GET',stage:'body:collect'};
 const jobs=new JobsService(store,{execute:async()=>{throw new RestrictionError('rate_limited',undefined,evidence);}});
 await jobs.enqueue('collect',account,{runId:run});await jobs.tick();await jobs.drain();
 const [job]=await store.query('SELECT state,error_code,result FROM jobs');
 assert.deepEqual({state:job.state,code:job.error_code,result:job.result},{state:'failed',code:'rate_limited',result:{evidence}});
 const [ev]=await store.query("SELECT data FROM run_events WHERE run_id=$1 AND step='collect'",[run]);
 assert.deepEqual(ev.data,{code:'rate_limited',evidence});
 await d.close();
});

test('R13 all accounts cooling before first login: exact cooldown/reason, run not cancelled, no purchase, no job',async()=>{
 const {d,store}=await db();
 const {account,run}=await seed(store,'cooling',{status_reason:'rate_limited',status_before_cooling:'provisioned',cooldown_until:'2026-10-19T16:03:00Z'});
 const jobs=new JobsService(store,{execute:async()=>{throw new Error('no job may run');}});
 const duck=new AccountDuckService(store,async()=>{throw new Error('supplier must not be contacted');});
 const runs=new RunsService(store,jobs,new AiService(store,(async()=>{throw new Error('no AI');}) as any),new ProxiesService(store),duck);
 await runs.advance(run);
 const r=await runs.get(run);
 assert.equal(r.state,'logging_in');
 assert.match(r.message,/账号冷却中：sec\*\*\*（rate_limited）至 2026-10-19 16:03 UTC/);
 assert.match(r.message,/最早 2026-10-19 16:03 UTC 到期，调度运行时继续（调度关闭时需手动推进），任务不取消、不自动采购/);
 assert.doesNotMatch(r.message,/自动继续/);
 assert.doesNotMatch(r.message,/等待首次登录/);
 assert.equal((await store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,0);
 assert.equal((await store.query('SELECT count(*)::int AS n FROM purchase_quotes'))[0].n,0);
 assert.equal(JSON.stringify(r).includes(SECRET_USER),false,'username stays masked');
 // Cooldown over → back to provisioned → the normal waiting message returns.
 await store.query("UPDATE accounts SET status='provisioned',cooldown_until=NULL WHERE id=$1",[account]);
 await runs.advance(run);
 assert.doesNotMatch((await runs.get(run)).message,/冷却/);
 assert.equal(coolingMessage([{username:'abcdef',status:'cooling',status_reason:'x',cooldown_until:null},{username:'ghijkl',status:'ready',status_reason:'',cooldown_until:null}] as any),null,'mixed accounts: not all cooling');
 await d.close();
});
