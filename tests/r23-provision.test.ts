// R23: bindable-proxy count matches bind (available_from), and a profile without a bound proxy goes back through
// provision. R109 (user decision 2026-10-26: "新增ip或账号时都要新增窗口且随机指纹"): it takes any free proxy and gets a NEW
// window (random fingerprint, the account stored in it) instead of the old window being rewritten; rolled back on any
// failure before the new window exists. Offline only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {ProxiesService} from '../server/services/proxies.service';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {WebJobHandlers} from '../server/services/handlers';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AiService} from '../server/services/ai.service';

async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}
const plusDays=(n:number)=>{const t=new Date(Date.parse(dayIn('UTC')+'T00:00:00Z')+n*86400_000);return t.toISOString().slice(0,10);};
async function addProxy(store:Store,o:{timezone?:string;locale?:string;availableFrom?:string|null;status?:string}={}){
 const id=randomUUID();
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,available_from) VALUES($1,'socks5',$2,$3,'US',$4,$5,$6,$7::date)",
  [id,store.vault.seal({host:'203.0.113.'+Math.floor(Math.random()*200),port:1080,username:'u',password:'p'}),randomUUID(),o.timezone??'America/Denver',o.locale??'en-US',o.status??'available',o.availableFrom??null]);
 return id;
}
/** A provisioned, never-logged-in account whose profile exists but whose proxy was released (proxy_id NULL). */
async function orphanProfile(store:Store,extra:Record<string,unknown>={}){
 const host=randomUUID(),account=randomUUID(),username='pha_'+account.slice(0,8);
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,$2,'124.156.141.30','Administrator','/k','/kh','124.156.141.30')",[host,'h_'+account.slice(0,8)]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,proxy_id,host_id,bit_profile_id) VALUES($1,$4,$2,'manual','US','America/Denver','en-US','provisioned',NULL,$3,$5)",
  [account,store.vault.seal({username,password:'p',totpSecret:'JBSWY3DPEHPK3PXP'}),host,username,(extra.bit_profile_id as string)??'bitprofile-old']);
 for(const [k,v] of Object.entries(extra))await store.query(`UPDATE accounts SET ${k}=$2 WHERE id=$1`,[account,v]);
 return {account,host};
}
function fakeBit(o:{ip?:string|null;country?:string;createFails?:boolean;oldRunning?:boolean}={}){
 const calls:string[]=[],inputs:any[]=[];
 const bit={checkProxy:async()=>{calls.push('check');return {ip:o.ip===undefined?'203.0.113.7':o.ip,country:o.country??'US',timezone:null,raw:{}};},
  updateProxy:async(id:string)=>{calls.push('update:'+id);},
  createProfile:async(input:any)=>{calls.push('create');inputs.push(input);if(o.createFails)throw new Error('bit_rejected');return 'bitprofile-new';}};
 const cloudPc={api:async()=>bit,profileRunning:async(_:unknown,id:string)=>{calls.push('running:'+id);return !!o.oldRunning&&!calls.includes('close:'+id);},closeProfile:async(_:unknown,id:string)=>{calls.push('close:'+id);}};
 return {bit,calls,inputs,cloudPc};
}
const handlersWith=(store:Store,bit:any,cloudPc?:any)=>new WebJobHandlers(store,null as any,null as any,{cloudPc:cloudPc??{api:async()=>bit},pickHost:async()=>{throw new Error('no new host');}} as any,new ProxiesService(store));
const provisionJob=(account:string)=>({id:randomUUID(),kind:'provision',account_id:account,run_id:null,payload:{country:'US'}} as any);

test('freeCount uses the same availability as bind: a proxy released today (available tomorrow) is not free today',async()=>{
 const {d,store}=await db();const proxies=new ProxiesService(store);
 await addProxy(store,{availableFrom:plusDays(1)});await addProxy(store,{availableFrom:plusDays(1)});// e.g. the released 72 and 88
 assert.equal(await proxies.freeCount('US'),0);
 assert.equal(await store.tx(sql=>proxies.bind(randomUUID(),'US',sql)),null);
 await addProxy(store,{availableFrom:dayIn('UTC')});await addProxy(store,{availableFrom:null});
 assert.equal(await proxies.freeCount('US'),2,'today and no date both count');
 await addProxy(store,{status:'bound'});
 assert.equal(await proxies.freeCount('US'),2);
 await d.close();
});

test('prepare: provisioned profile with proxy_id NULL gets a provision job (no longer stuck in logging_in); no login job',async()=>{
 const {d,store}=await db();
 const {account}=await orphanProfile(store);await addProxy(store);
 const run=randomUUID();
 const profile={themeId:'consumer_technology',themeLabel:'消费电子与数码',subtopics:[],styleTraits:[],keywords:['phone review'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
 await store.query("INSERT INTO runs(id,source,request,profile,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'logging_in','x',5,$4::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'phone',country:'US',target:5,seeds:[],accountsPerRun:1,skipWarmup:false}),JSON.stringify(profile),JSON.stringify([account])]);
 const jobs=new JobsService(store,{execute:async()=>{throw new Error('no job may run');}});
 const duck=new AccountDuckService(store,async()=>{throw new Error('supplier must not be contacted');});
 const runs=new RunsService(store,jobs,new AiService(store,(async()=>{throw new Error('no AI');}) as any),new ProxiesService(store),duck);
 await runs.advance(run);
 const rows=await store.query('SELECT kind FROM jobs WHERE account_id=$1',[account]);
 assert.deepEqual(rows.map((r:any)=>r.kind),['provision']);
 // A logged-in account without a proxy is never rebound automatically: the run asks a human.
 await store.query('DELETE FROM jobs');await store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[account]);
 await store.query("UPDATE runs SET state='logging_in',attention=NULL WHERE id=$1",[run]);
 await runs.advance(run);
 const r=await runs.get(run);
 assert.equal(r.state,'needs_attention');assert.match(r.message,/更换出口需人工确认/);
 assert.equal((await store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,0);
 await d.close();
});

test('provision with a released proxy: any free proxy is bound and a NEW window is made (random fingerprint, account stored); the old window is closed and kept',async()=>{
 const {d,store}=await db();const {account}=await orphanProfile(store);
 const proxy=await addProxy(store,{timezone:'America/New_York'});// R109: the new window follows the new proxy's identity
 const f=fakeBit({oldRunning:true});
 const res=await handlersWith(store,f.bit,f.cloudPc).execute(provisionJob(account),async()=>false);
 assert.deepEqual(res,{profileId:'bitprofile-new',checkedCountry:'US',replacedProfile:true});
 assert.ok(!f.calls.some(c=>c.startsWith('update:')),'the old window is never rewritten');
 assert.ok(f.calls.includes('close:bitprofile-old'),'the running old window is closed');
 assert.equal(f.inputs[0].timezone,'America/New_York');
 assert.deepEqual(f.inputs[0].login,{userName:(await store.account(account)).username,password:'p',totpSecret:'JBSWY3DPEHPK3PXP'},'the account is stored in the window');
 const a=await store.account(account);
 assert.deepEqual({proxy:a.proxy_id,profile:a.bit_profile_id,tz:a.timezone},{proxy,profile:'bitprofile-new',tz:'America/New_York'});
 assert.equal((await store.proxy(proxy)).exit_ip,'203.0.113.7');
 const [h]=await store.query("SELECT snapshot FROM account_history WHERE account_id=$1 AND action='window_replaced_new_proxy'",[account]);
 assert.deepEqual({old:h.snapshot.oldProfileId,new:h.snapshot.newProfileId},{old:'bitprofile-old',new:'bitprofile-new'});
 await d.close();
});

test('provision with a released proxy refuses for a logged-in account and without a free proxy',async()=>{
 const {d,store}=await db();
 const {account}=await orphanProfile(store);
 const f=fakeBit();
 await assert.rejects(handlersWith(store,f.bit,f.cloudPc).execute(provisionJob(account),async()=>false),(e:any)=>e.code==='no_free_proxy');
 const c=await orphanProfile(store,{ever_logged_in:true,bit_profile_id:'bitprofile-c'});await addProxy(store);
 await assert.rejects(handlersWith(store,f.bit,f.cloudPc).execute(provisionJob(c.account),async()=>false),(e:any)=>e.code==='proxy_rebind_requires_review');
 assert.deepEqual(f.calls,[]);
 assert.equal((await new ProxiesService(store).freeCount('US')),1,'nothing was bound');
 await d.close();
});

test('provision with a released proxy rolls the binding back when the exit IP cannot be measured or the window cannot be made',async()=>{
 for(const [label,opts,code] of [['no exit ip',{ip:null},'proxy_check_required'],['create fails',{createFails:true},'bit_rejected']] as const){
  const {d,store}=await db();const {account}=await orphanProfile(store);const proxy=await addProxy(store);
  const f=fakeBit(opts);
  await assert.rejects(handlersWith(store,f.bit,f.cloudPc).execute(provisionJob(account),async()=>false),(e:any)=>(e.code??e.message)===code,label);
  const a=await store.account(account);
  assert.deepEqual({proxy:a.proxy_id,profile:a.bit_profile_id},{proxy:null,profile:'bitprofile-old'},label);
  const p=await store.proxy(proxy);
  assert.deepEqual({account:p.account_id,status:p.status,burned:p.burned},{account:null,status:'available',burned:false},label);
  await d.close();
 }
});

test('R109: a new account\'s first window stores the account (platform, user name, password, 2FA key) and asks for a random fingerprint',async()=>{
 const {d,store}=await db();const proxy=await addProxy(store);
 const host=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,'h-new','124.156.141.30','Administrator','/k','/kh','124.156.141.30')",[host]);
 const id=await store.insertAccount({username:'fresh_one',credentials:{username:'fresh_one',password:'pw-9',totpSecret:'JBSWY3DPEHPK3PXP'},source:'manual'});
 await store.query('UPDATE accounts SET host_id=$2 WHERE id=$1',[id,host]);
 const f=fakeBit();
 const res=await handlersWith(store,f.bit,f.cloudPc).execute(provisionJob(id),async()=>false);
 assert.deepEqual(res,{profileId:'bitprofile-new',checkedCountry:'US'});
 assert.deepEqual(f.inputs[0].login,{userName:'fresh_one',password:'pw-9',totpSecret:'JBSWY3DPEHPK3PXP'});
 const a=await store.account(id);assert.equal(a.proxy_id,proxy);assert.equal(a.bit_profile_id,'bitprofile-new');assert.equal(a.status,'provisioned');
 await d.close();
});
