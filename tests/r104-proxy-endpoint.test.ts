// R104 (user decision 2026-10-25: "这个 ip 目前没用了，我买了一个新的…ip 和账号应该在页面可以让我新增修改"): change the address
// of one proxy in place — measured from the host first; R109: the accounts' old windows are closed and detached (each gets a
// NEW window with a random fingerprint when next used; a window that cannot be confirmed closed stops the change),
// refused for logged-in accounts / active jobs / duplicates; edit an account's password / 2FA; the import names the
// existing account it skipped. In-memory database, fake BitBrowser. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {ProxyEndpointService} from '../server/services/proxy-endpoint.service';
import {AccountsService} from '../server/services/accounts.service';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';

const LA='America/Los_Angeles',NEW={protocol:'socks5' as const,host:'204.0.113.11',port:1337,username:'u1',password:'p1'};
async function world(o:{check?:{ip:string|null;country:string|null;timezone:string|null}|'throw';stuckProfile?:string}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),proxy=randomUUID(),log={updates:[] as {profile:string;host:string}[],checks:0,closed:[] as string[]};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent,public_ip) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5,'9.9.9.9')",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'old','socks5',$2,'h-old','US',$3,'en-US','bound','69.0.0.1',6,true)",[proxy,store.vault.seal({host:'69.0.0.1',port:1080,username:'o',password:'o'}),LA]);
 const bit={checkProxy:async()=>{log.checks++;if(o.check==='throw')throw new Error('timeout');return o.check??{ip:'204.0.113.11',country:'US',timezone:LA};},
  updateProxy:async(profile:string,p:any)=>{log.updates.push({profile,host:p.host});}};
 // every old window is running until closed; stuckProfile cannot be closed
 const hosts={cloudPc:{api:async()=>bit,profileRunning:async(_:unknown,id:string)=>!log.closed.includes(id),closeProfile:async(_:unknown,id:string)=>{if(id!==o.stuckProfile)log.closed.push(id);}},pickHost:async()=>host} as any;
 const svc=new ProxyEndpointService(store,hosts);
 return {d,store,host,proxy,log,svc};
}
type W=Awaited<ReturnType<typeof world>>;
async function account(w:W,name:string,o:{loggedIn?:boolean;profile?:boolean;status?:string}={}){
 const id=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,$2,$3,'manual','US',$4,'en-US',$5,$6,$7,$8,$9)",
  [id,name,w.store.vault.seal({username:name,password:'pw',totpSecret:'JBSWY3DPEHPK3PXP'}),LA,o.status??'provisioned',!!o.loggedIn,w.proxy,w.host,o.profile===false?null:'bit-'+name]);
 return id;
}

test('the new address is measured first; the accounts\' old windows are closed and detached (new window next time), never rewritten; the proxy row takes the address and the measured exit; capacity unchanged; audited without credentials',async()=>{
 const w=await world();const a=await account(w,'aaa'),b=await account(w,'bbb'),c=await account(w,'ccc',{profile:false});
 await account(w,'dead',{status:'retired',loggedIn:true});// a retired account never blocks
 const pv=await w.svc.preview(w.proxy,NEW);
 assert.equal(pv.ok,true);assert.equal(pv.accounts.length,3);assert.equal(w.log.checks,0,'preview measures nothing');
 await assert.rejects(w.svc.apply(w.proxy,NEW),(e:any)=>e.code==='confirmation_required');
 const r=await w.svc.apply(w.proxy,{...NEW,confirm:true});
 assert.equal(r.exitIp,'204.0.113.11');assert.equal(r.windowsDetached,2);
 assert.deepEqual(w.log.updates,[],'no old window is rewritten');assert.deepEqual(w.log.closed.sort(),['bit-aaa','bit-bbb']);
 const ep=await w.store.proxyEndpoint(w.proxy);assert.equal(ep.host,NEW.host);assert.equal(ep.port,1337);assert.equal(ep.username,'u1');
 const [p]=await w.store.query('SELECT exit_ip,status,share_limit,parallel_sessions,label FROM proxies WHERE id=$1',[w.proxy]);
 assert.deepEqual({...p},{exit_ip:'204.0.113.11',status:'bound',share_limit:6,parallel_sessions:true,label:'old'});
 for(const id of [a,b,c]){const [x]=await w.store.query('SELECT proxy_id,status,bit_profile_id FROM accounts WHERE id=$1',[id]);assert.equal(x.proxy_id,w.proxy,'binding kept');assert.equal(x.bit_profile_id,null);assert.equal(x.status,id===c?'provisioned':'new');}
 const hist=await w.store.query("SELECT account_id,snapshot FROM account_history WHERE action='proxy_endpoint_changed'");
 assert.equal(hist.find((h:any)=>h.account_id===a).snapshot.oldProfileId,'bit-aaa','the old window id is kept');
 assert.equal(hist.length,3);assert.ok(!JSON.stringify(hist).includes('p1')&&!JSON.stringify(hist).includes('u1'),'no proxy credentials in the history');
 await w.d.close();
});

test('refused: a logged-in account on the proxy, a queued job, the address of another proxy; a failed / mismatching measurement changes nothing',async()=>{
 let w=await world();await account(w,'aaa',{loggedIn:true,status:'warming'});
 let pv=await w.svc.preview(w.proxy,NEW);assert.equal(pv.ok,false);assert.match(pv.failures.join(),/已登录过/);
 await assert.rejects(w.svc.apply(w.proxy,{...NEW,confirm:true}),(e:any)=>e.code==='endpoint_refused');assert.equal(w.log.checks,0);
 await w.d.close();
 w=await world();const a=await account(w,'aaa');
 await w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload) VALUES($1,'login',$2,'queued','{}'::jsonb)",[randomUUID(),a]);
 pv=await w.svc.preview(w.proxy,NEW);assert.match(pv.failures.join(),/排队或进行中/);await w.d.close();
 w=await world();await account(w,'aaa');
 const other=randomUUID(),hash=w.store.vault.lookup(`socks5://${NEW.host}:${NEW.port}:${NEW.username}`);
 await w.store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'socks5','x',$2,'US',$3,'en-US','available')",[other,hash,LA]);
 pv=await w.svc.preview(w.proxy,NEW);assert.match(pv.failures.join(),/另一个代理/);await w.d.close();
 for(const check of ['throw' as const,{ip:'204.0.113.11',country:'CA',timezone:null},{ip:'204.0.113.11',country:'US',timezone:'America/New_York'},{ip:'9.9.9.9',country:'US',timezone:null},{ip:null,country:null,timezone:null}]){
  w=await world({check});await account(w,'aaa');
  await assert.rejects(w.svc.apply(w.proxy,{...NEW,confirm:true}),(e:any)=>['endpoint_unconfirmed','endpoint_check_failed'].includes(e.code));
  assert.equal(w.log.updates.length,0);assert.equal((await w.store.proxyEndpoint(w.proxy)).host,'69.0.0.1');
  await w.d.close();
 }
});

test('an old window that cannot be confirmed closed: nothing is changed (address, exit, windows)',async()=>{
 const w=await world({stuckProfile:'bit-bbb'});const a=await account(w,'aaa');await account(w,'bbb');
 await assert.rejects(w.svc.apply(w.proxy,{...NEW,confirm:true}),(e:any)=>e.code==='endpoint_window_running');
 const [p]=await w.store.query('SELECT exit_ip FROM proxies WHERE id=$1',[w.proxy]);assert.equal(p.exit_ip,'69.0.0.1');
 assert.equal((await w.store.proxyEndpoint(w.proxy)).host,'69.0.0.1');assert.equal((await w.store.account(a)).bit_profile_id,'bit-aaa');
 await w.d.close();
});

test('account edit: password / 2FA replaced (username kept), refused while a job runs; import names the existing account it skipped',async()=>{
 const w=await world();const a=await account(w,'kept_name');
 const jobs=new JobsService(w.store,{execute:async()=>({})});
 const svc=new AccountsService(w.store,jobs,{} as any,new ProxiesService(w.store));
 await assert.rejects(svc.update(a,{}),/至少修改/);
 await assert.rejects(svc.update(a,{totpSecret:'not base32!'}),/Base32/);
 await svc.update(a,{password:'new-pw',totpSecret:'abcd efgh ijkl mnop'});
 const c=await w.store.accountCredentials(a);
 assert.deepEqual(c,{username:'kept_name',password:'new-pw',totpSecret:'ABCDEFGHIJKLMNOP'});
 await w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload) VALUES($1,'login',$2,'running','{}'::jsonb)",[randomUUID(),a]);
 await assert.rejects(svc.update(a,{password:'x'}),(e:any)=>e.code==='account_busy');
 await w.store.query("UPDATE accounts SET status='retired',status_reason='restricted:suspended' WHERE id=$1",[a]);
 const r=await svc.importLines({lines:'kept_name:pw:JBSWY3DPEHPK3PXP|||||'});
 assert.equal(r.added,0);assert.deepEqual(r.existing,[{username:'kep***',status:'retired',reason:'restricted:suspended'}]);
 await w.d.close();
});
