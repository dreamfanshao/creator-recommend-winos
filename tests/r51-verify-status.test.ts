// R51: while this run's verify job is queued/running on its account, the quick run said "等待可用账号" (real
// 2026-10-20 08:53–08:55). Status text only: the run shows the verification; no job is queued or changed.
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

const PROFILE={themeId:'beauty_skincare',themeLabel:'美妆护肤',subtopics:[],styleTraits:[],keywords:['makeup'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
async function setup(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const los=randomUUID(),run=randomUUID(),other=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country,topic_key) VALUES($1,'lostinmountpinxs.ig',$2,'manual','warming',true,'America/Los_Angeles','US','beauty_skincare')",[los,store.vault.seal({})]);
 // R55 review: a valid, fully configured account (host + bound proxy), as in reality.
 {const host=randomUUID(),proxy=randomUUID();
  await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
  await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at,account_id) VALUES($1,'p','socks5',$2,$3,'US',$4,'en-US','bound','1.1.1.1',now(),$5)",[proxy,store.vault.seal({h:'x'}),randomUUID(),'America/Los_Angeles',los]);
  await store.query('UPDATE accounts SET host_id=$2,proxy_id=$3,locale=$4,bit_profile_id=$5 WHERE id=$1',[los,host,proxy,'en-US','p-'+los.slice(0,8)]);}
 for(const id of [run,other])await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','x',1,$4::jsonb,now()+interval '1 day')",
  [id,JSON.stringify({request:'beauty',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(PROFILE),JSON.stringify([los])]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'quick',$2,$3,'done',now()-interval '20 minutes',now()-interval '5 minutes')",[randomUUID(),los,run]);
 await store.query("INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,account_id,stage,reason) VALUES($1,$2,'shrinath_x','explore','Explore grid post','art','https://x.cdninstagram.com/a',$3,'verify_pending','重判：ok')",[randomUUID(),run,los]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,los,run,other,runs,jobs};
}
const snapshot=async(t:any)=>t.store.query('SELECT id,kind,state,run_id FROM jobs ORDER BY id');
const row=async(t:any)=>(await t.store.query('SELECT state,message FROM runs WHERE id=$1',[t.run]))[0];

test('this run\'s verify job queued / running → the run shows the verification (not "等待可用账号"); no job queued or changed',async()=>{
 const t=await setup();
 const v=await t.jobs.enqueue('verify',t.los,{runId:t.run,priority:20});
 const before=await snapshot(t);
 await t.runs.advance(t.run);
 assert.deepEqual(await row(t),{state:'verifying',message:'主页核验已排队：待核验 1 位（已合格 0/1）'});
 await t.store.query("UPDATE jobs SET state='running',started_at=now() WHERE id=$1",[v]);
 await t.runs.advance(t.run);
 assert.deepEqual(await row(t),{state:'verifying',message:'主页核验进行中：待核验 1 位（已合格 0/1）'});
 assert.deepEqual((await snapshot(t)).map((j:any)=>[j.id,j.kind,j.run_id]),before.map((j:any)=>[j.id,j.kind,j.run_id]),'no job added');
 await t.d.close();
});

test('the account busy with ANOTHER run\'s job still reads "等待可用账号" (nothing else changes)',async()=>{
 const t=await setup();
 await t.jobs.enqueue('verify',t.los,{runId:t.other,priority:20});
 const before=await snapshot(t);
 await t.runs.advance(t.run);
 assert.deepEqual(await row(t),{state:'collecting',message:'快速模式：等待可用账号（已合格 0/1）'});
 assert.deepEqual(await snapshot(t),before);
 await t.d.close();
});
