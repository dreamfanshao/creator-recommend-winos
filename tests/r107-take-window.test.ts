// R107 (real case 2026-10-26: the operator logged account tas into the BitBrowser window of account jal): the window moves
// to the account whose session it holds — receiving account takes profile + host (provisioned), giving account goes back to
// 'new' with its proxy kept; refused for logged-in accounts, different proxies, active jobs or unfinished runs. Afterwards
// adopt-session (own identity) is possible for the receiving account. In-memory database. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {AdoptSessionService} from '../server/services/adopt-session.service';

const LA='America/Los_Angeles';
async function world(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),proxy=randomUUID(),other=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 for(const p of [proxy,other])await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit) VALUES($1,'p','socks5',$2,$3,'US',$4,'en-US','bound','1.1.1.1',6)",[p,store.vault.seal({host:'1.1.1.1',port:1}),'h'+p,LA]);
 const acct=async(name:string,profile:string|null,proxyId=proxy)=>{const id=randomUUID();
  await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,status_reason,ever_logged_in,proxy_id,host_id,bit_profile_id,profile_created_on) VALUES($1,$2,$3,'purchase','US',$4,'en-US','provisioned','profile_created',false,$5,$6,$7,'2026-10-25')",[id,name,store.vault.seal({}),LA,proxyId,host,profile]);return id;};
 const jobs=new JobsService(store,{execute:async()=>({})});
 return {d,store,host,proxy,other,acct,jobs,svc:new AdoptSessionService(store,jobs)};
}

test('the window moves to the account whose session it holds; the giving account goes back to new (proxy kept); history on both; then adopt-session is possible',async()=>{
 const w=await world();
 const jal=await w.acct('jal.dancing',"bit-jal"),tas=await w.acct('tasveser',"bit-tas");
 const pv=await w.svc.moveWindowPreview(tas,{fromAccountId:jal});
 assert.equal(pv.ok,true,pv.failures.join());
 await assert.rejects(w.svc.moveWindow(tas,{fromAccountId:jal}),/confirm|Invalid|invalid/i,'confirm is required');
 const r=await w.svc.moveWindow(tas,{fromAccountId:jal,confirm:true});
 assert.equal(r.profileId,'bit-jal');assert.equal(r.previousProfileId,'bit-tas');
 const t=await w.store.account(tas),j=await w.store.account(jal);
 assert.equal(t.bit_profile_id,'bit-jal');assert.equal(t.host_id,w.host);assert.equal(t.status,'provisioned');assert.equal(t.proxy_id,w.proxy);assert.equal(t.ever_logged_in,false);
 assert.equal(j.bit_profile_id,null);assert.equal(j.status,'new');assert.equal(j.proxy_id,w.proxy,'proxy binding kept');
 const h=await w.store.query("SELECT account_id,action,snapshot FROM account_history WHERE action LIKE 'window_moved%' ORDER BY action");
 assert.deepEqual(h.map((x:any)=>[x.account_id,x.action]),[[tas,'window_moved_in'],[jal,'window_moved_out']]);
 assert.equal(h[0].snapshot.bit_profile_id,'bit-tas','the receiving account\'s old window is recorded');assert.equal(h[0].snapshot.username,undefined);
 assert.equal((await w.svc.preview(tas)).ok,true,'adopt-session can verify it now');
 await w.d.close();
});

test('refused: different proxy, a system login, an active job, an unfinished run, no window, same account',async()=>{
 const w=await world();
 const a=await w.acct('aaa',"bit-a"),b=await w.acct('bbb',"bit-b"),c=await w.acct('ccc',"bit-c",w.other),none=await w.acct('ddd',null);
 assert.match((await w.svc.moveWindowPreview(a,{fromAccountId:c})).failures.join(),/不是同一个代理/);
 assert.match((await w.svc.moveWindowPreview(a,{fromAccountId:none})).failures.join(),/没有比特窗口/);
 await assert.rejects(w.svc.moveWindowPreview(a,{fromAccountId:a}),/两个账号相同/);
 await w.store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[b]);
 assert.match((await w.svc.moveWindowPreview(a,{fromAccountId:b})).failures.join(),/已由系统登录过/);
 await assert.rejects(w.svc.moveWindow(a,{fromAccountId:b,confirm:true}),/不能移动窗口/);
 assert.equal((await w.store.account(a)).bit_profile_id,'bit-a','nothing changed');
 await w.store.query('UPDATE accounts SET ever_logged_in=false WHERE id=$1',[b]);
 await w.jobs.enqueue('login',b,{});
 assert.match((await w.svc.moveWindowPreview(a,{fromAccountId:b})).failures.join(),/排队或进行中的任务/);
 await w.store.query("UPDATE jobs SET state='cancelled'");
 const run=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{}'::jsonb,'logging_in',5,$2::jsonb,now()+interval '1 day')",[run,JSON.stringify([b])]);
 assert.match((await w.svc.moveWindowPreview(a,{fromAccountId:b})).failures.join(),/未结束任务/);
 await w.store.query("UPDATE runs SET state='cancelled'");
 await w.store.query("UPDATE accounts SET login_hold=$2 WHERE id=$1",[b,`explore_training:${run}`]);
 assert.equal((await w.svc.moveWindowPreview(a,{fromAccountId:b})).ok,true,'a hold of a finished run does not block');
 await w.d.close();
});
