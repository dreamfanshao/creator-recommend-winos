// R100 (real 2026-10-23: the host's 5 windows full of kept windows of FINISHED runs → a freshly bought account's first
// login failed with host_capacity and the account was dropped): only an unfinished run's window is protected from
// eviction; host_capacity is a pause (retried), never a reason to drop the account. In-memory database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {PROTECTED_PROFILES_SQL} from '../server/services/hosts.service';
import {SESSION_DROP} from '../server/services/explore-training.service';

test('protected windows: the hold of an unfinished run protects its window; holds of finished (completed / failed / cancelled) runs do not',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 const mk=async(name:string,state:string|null)=>{
  let hold=null;
  if(state){const run=randomUUID();await store.query("INSERT INTO runs(id,source,request,state,target,deadline_at) VALUES($1,'ui','{\"mode\":\"explore\",\"seeds\":[]}'::jsonb,$2,10,now()+interval '1 day')",[run,state]);hold='explore_training:'+run;}
  await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,host_id,bit_profile_id,login_hold) VALUES($1,$2,$3,'purchase','US','America/Los_Angeles','en-US','warming',true,$4,$5,$6)",[randomUUID(),name,store.vault.seal({}),host,'bit-'+name,hold]);
 };
 await mk('running','warming');await mk('attention','needs_attention');
 await mk('done','completed');await mk('failed','failed');await mk('cancelled','cancelled');await mk('free',null);
 const kept=(await store.query(PROTECTED_PROFILES_SQL,[host])).map((r:any)=>r.bit_profile_id).sort();
 assert.deepEqual(kept,['bit-attention','bit-running']);
 await d.close();
});

test('host_capacity is a session pause for a get-recommendations run (retried after the pause, never the end of the run)',()=>{
 assert.ok(SESSION_DROP.errors.includes('host_capacity'));
});
