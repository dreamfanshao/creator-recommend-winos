import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountsService} from '../server/services/accounts.service';
import {InitializationService} from '../server/services/initialization.service';
import {dayIn} from '../server/core/util';

async function world(){
 const db=new Database('embedded',':memory:');await db.init();const store=new Store(db as unknown as DbService);
 const host=randomUUID(),proxy=randomUUID(),ids:string[]=[],closed:string[]=[];
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,'test','1.2.3.4','a','/k','/kh','1.2.3.4')",[host]);
 await store.query("INSERT INTO proxies(id,endpoint_cipher,endpoint_hash,country,timezone,locale,status,share_limit,parallel_sessions) VALUES($1,$2,'h','US','America/Los_Angeles','en-US','bound',6,true)",[proxy,store.vault.seal({host:'204.141.243.11',port:1080})]);
 for(let i=0;i<3;i++){
  const id=await store.insertAccount({username:'acc'+i,credentials:{username:'acc'+i,password:'secret',totpSecret:'JBSWY3DPEHPK3PXP'},source:'manual'});ids.push(id);
  await store.query("UPDATE accounts SET status='ip_network_review',status_reason='login_information_rejected',proxy_id=$2,host_id=$3,bit_profile_id=$4,timezone='America/Los_Angeles',country='US' WHERE id=$1",[id,proxy,host,'profile'+i]);
  await store.bumpDay(id,dayIn('America/Los_Angeles'),{logins:1,login_attempts:1});
 }
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,ids[0]]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const state={failCheck:false,failClose:false,afterClose:null as null|(()=>Promise<void>)};
 const hosts={pickHost:async()=>host,cloudPc:{api:async()=>({checkProxy:async()=>({ip:'204.141.243.11',country:state.failCheck?'CA':'US',timezone:'America/Los_Angeles'})}),
  profileRunning:async(_:unknown,p:string)=>!closed.includes(p),closeProfile:async(_:unknown,p:string)=>{if(state.failClose)throw Error('cannot close');closed.push(p);await state.afterClose?.();}}} as any;
 return {db,store,proxy,ids,jobs,closed,state,service:new InitializationService(store,jobs,hosts),accounts:new AccountsService(store,jobs,hosts,new ProxiesService(store))};
}

test('proxy initialization resets three failed accounts atomically, closes windows, measures exit, preserves credentials/counters/capacity/history',async()=>{
 const w=await world();try{
  const before=await w.store.query('SELECT * FROM account_days ORDER BY account_id');
  const preview=await w.service.preview('proxies',w.proxy);assert.equal(preview.ok,true);assert.equal(preview.accounts.length,3);assert.equal(w.closed.length,0);
  await assert.rejects(w.service.apply('proxies',w.proxy,{}));
  const r=await w.service.apply('proxies',w.proxy,{confirm:true});assert.equal(r.accountsReset,3);assert.equal(w.closed.length,3);
  for(const id of w.ids){const a=await w.store.account(id);assert.equal(a.status,'new');assert.equal(a.proxy_id,null);assert.equal(a.bit_profile_id,null);assert.equal((await w.store.accountCredentials(id)).password,'secret');}
  assert.deepEqual(await w.store.query('SELECT * FROM account_days ORDER BY account_id'),before);
  const p=await w.store.proxy(w.proxy);assert.equal(p.status,'available');assert.equal(p.account_id,null);assert.equal(p.share_limit,6);assert.equal(p.parallel_sessions,true);assert.equal(p.exit_ip,'204.141.243.11');
  const history=await w.store.query('SELECT snapshot FROM account_history');assert.equal(history.length,3);assert.ok(!JSON.stringify(history).includes('secret'));
  assert.equal((await w.store.query('SELECT * FROM proxy_history')).length,1);
  assert.equal((await w.store.query('SELECT * FROM jobs')).length,0);
 }finally{await w.db.close();}
});

test('one account reset preserves the other accounts and primary shared proxy binding',async()=>{
 const w=await world();try{
  await w.service.apply('accounts',w.ids[0],{confirm:true});
  const p=await w.store.proxy(w.proxy);assert.equal(p.status,'bound');assert.ok(w.ids.slice(1).includes(p.account_id!));
  for(const id of w.ids.slice(1)){assert.equal((await w.store.account(id)).status,'ip_network_review');assert.equal((await w.store.account(id)).proxy_id,w.proxy);}
  assert.deepEqual(w.closed,['profile0']);
 }finally{await w.db.close();}
});

test('reset refuses successful accounts, active jobs/runs and failed exit checks; never detaches a window whose closure failed',async()=>{
 for(const kind of ['logged','job','run','egress','close','race'] as const){
  const w=await world();try{
   const id=w.ids[0];
   if(kind==='logged')await w.store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[id]);
   if(kind==='job')await w.jobs.enqueue('login',id);
   if(kind==='run')await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{}','warming',100,$2::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify([id])]);
   if(kind==='egress')w.state.failCheck=true;
   if(kind==='close')w.state.failClose=true;
   if(kind==='race')w.state.afterClose=async()=>{await w.jobs.enqueue('login',id);};
   await assert.rejects(w.service.apply('proxies',w.proxy,{confirm:true}),kind);
   assert.equal((await w.store.account(id)).proxy_id,w.proxy,kind);
   assert.equal((await w.store.proxy(w.proxy)).status,'bound',kind);
   assert.equal((await w.store.query('SELECT * FROM account_history')).length,0,kind);
  }finally{await w.db.close();}
 }
});

test('manual rate-limit release also works after status has already recovered; counters and restriction reason are kept',async()=>{
 const w=await world();try{
  const id=w.ids[0],day=dayIn('America/Los_Angeles');
  await w.store.query("UPDATE accounts SET status='warming',ever_logged_in=true WHERE id=$1",[id]);
  await w.store.query("UPDATE account_days SET restricted=true,restriction='rate_limited' WHERE account_id=$1",[id]);
  assert.equal((await w.accounts.list()).find(a=>a.id===id)?.rate_limited_today,true);
  const before=await w.store.day(id,day);
  assert.equal((await w.accounts.action(id,'clear_cooldown') as any).clearedRateLimit,true);
  const after=await w.store.day(id,day);assert.deepEqual(after,{...before,restricted:false});assert.equal((await w.store.account(id)).status,'warming');
  await w.store.query("UPDATE account_days SET restricted=true,restriction='challenge' WHERE account_id=$1",[id]);
  await assert.rejects(w.accounts.action(id,'clear_cooldown'));assert.equal((await w.store.day(id,day)).restricted,true);
 }finally{await w.db.close();}
});
