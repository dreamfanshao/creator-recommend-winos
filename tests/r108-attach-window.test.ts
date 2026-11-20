// R108 (real case 2026-10-26: the system's windows for jal/shi/tas were deleted in BitBrowser; a hand-made copy
// ig-jal-42cc05_1 holds account tas's manual login): an existing window that no account owns, configured with exactly the
// account's proxy, is registered as that never-logged-in account's window (then adopt-session verifies the identity).
// Fake host, in-memory database. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {InitializationService} from '../server/services/initialization.service';
import {AdoptSessionService} from '../server/services/adopt-session.service';

const WIN='abbc8586c7b5401db4200a4f6a3ccd61';
async function world(){
 const db=new Database('embedded',':memory:');await db.init();const store=new Store(db as unknown as DbService);
 const host=randomUUID(),proxy=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,'test','1.2.3.4','a','/k','/kh','1.2.3.4')",[host]);
 await store.query("INSERT INTO proxies(id,endpoint_cipher,endpoint_hash,country,timezone,locale,status,share_limit,parallel_sessions) VALUES($1,$2,'h','US','America/Los_Angeles','en-US','bound',6,true)",[proxy,store.vault.seal({host:'204.141.243.11',port:1337})]);
 const acct=async(name:string,profile:string|null)=>{const id=await store.insertAccount({username:name,credentials:{username:name,password:'pw'},source:'purchase'});
  await store.query("UPDATE accounts SET status='provisioned',status_reason='admin_window_moved_in',proxy_id=$2,host_id=$3,bit_profile_id=$4,timezone='America/Los_Angeles',country='US',locale='en-US' WHERE id=$1",[id,proxy,host,profile]);return id;};
 const bitState={profiles:{[WIN]:{host:'204.141.243.11',port:1337},'other-win':{host:'38.64.83.41',port:1080}} as Record<string,{host:string;port:number}>};
 const hosts={pickHost:async()=>host,cloudPc:{api:async()=>({profileIds:async()=>Object.keys(bitState.profiles),profileProxy:async(id:string)=>bitState.profiles[id]??null})}} as any;
 const jobs=new JobsService(store,{execute:async()=>({})});
 return {db,store,host,proxy,acct,jobs,bitState,service:new InitializationService(store,jobs,hosts),adopt:new AdoptSessionService(store,jobs)};
}

test('an existing window with the same proxy, owned by no account, becomes the account\'s window; history keeps the old id; adopt-session is then possible',async()=>{
 const w=await world();
 const tas=await w.acct('tasveser','deleted-26');
 const pv=await w.service.attachWindowPreview(tas,{profileId:WIN});
 assert.equal(pv.ok,true,pv.failures.join());
 await assert.rejects(w.service.attachWindow(tas,{profileId:WIN}),/confirm|invalid|Invalid/,'confirm required');
 const r=await w.service.attachWindow(tas,{profileId:WIN,confirm:true});
 assert.equal(r.previousProfileId,'deleted-26');
 const a=await w.store.account(tas);
 assert.equal(a.bit_profile_id,WIN);assert.equal(a.host_id,w.host);assert.equal(a.status,'provisioned');assert.equal(a.ever_logged_in,false);
 const [h]=await w.store.query("SELECT snapshot FROM account_history WHERE account_id=$1 AND action='window_attached_by_admin'",[tas]);
 assert.equal(h.snapshot.bit_profile_id,'deleted-26');assert.equal(h.snapshot.profileId,WIN);assert.equal(h.snapshot.username,undefined);
 assert.equal((await w.adopt.preview(tas)).ok,true);
 await w.db.close();
});

test('refused: window missing on the host, another proxy, owned by another account, a system login, an active job',async()=>{
 const w=await world();
 const tas=await w.acct('tasveser','deleted-26'),owner=await w.acct('owner','held-win');
 assert.match((await w.service.attachWindowPreview(tas,{profileId:'missing123'})).failures.join(),/没有这个窗口/);
 assert.match((await w.service.attachWindowPreview(tas,{profileId:'other-win'})).failures.join(),/代理与账号绑定的代理不一致/);
 w.bitState.profiles['held-win']={host:'204.141.243.11',port:1337};
 assert.match((await w.service.attachWindowPreview(tas,{profileId:'held-win'})).failures.join(),/已属于账号/);
 await assert.rejects(w.service.attachWindow(tas,{profileId:'held-win',confirm:true}),/不能登记窗口/);
 await w.store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[tas]);
 assert.match((await w.service.attachWindowPreview(tas,{profileId:WIN})).failures.join(),/已由系统登录过/);
 await w.store.query('UPDATE accounts SET ever_logged_in=false WHERE id=$1',[tas]);
 await w.jobs.enqueue('login',tas,{});
 assert.match((await w.service.attachWindowPreview(tas,{profileId:WIN})).failures.join(),/排队或进行中的任务/);
 assert.equal((await w.store.account(tas)).bit_profile_id,'deleted-26','nothing changed');
 void owner;await w.db.close();
});
