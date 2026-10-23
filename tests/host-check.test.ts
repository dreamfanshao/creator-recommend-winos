// Regression: host connectivity test must prove the BitBrowser login, and setup-host.ps1 only reports firewall state.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {HostsService} from '../server/services/hosts.service';
import {BitBrowserClient} from '../server/infra/bitbrowser-client';

async function setup(responses:Record<string,unknown>){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const id=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'hk','124.156.141.30','Administrator','/k','/kh')",[id]);
 const calls:string[]=[];
 const transport=(async(url:string)=>{const path=new URL(url).pathname;calls.push(path);const body=responses[path];
  if(body instanceof Error)throw body;if(body instanceof Response)return body;return new Response(JSON.stringify(body),{status:200});}) as unknown as typeof fetch;
 const hosts=new HostsService(store,{api:async()=>new BitBrowserClient(40000,undefined,transport)} as any);
 return {d,store,id,hosts,calls};
}

test('host test fails when BitBrowser answers /health but is signed out (real remote responses)',async()=>{
 const t=await setup({'/health':{success:true,data:'ok'},'/browser/list':{success:false,msg:'token 失效，请检查登录状态'}});
 const r=await t.hosts.test(t.id);
 assert.equal(r.ok,false);assert.match(r.message!,/未登录或登录已失效：token 失效，请检查登录状态/);
 assert.deepEqual(t.calls,['/health','/browser/list']);
 const [row]=await t.store.query('SELECT status,status_message FROM hosts WHERE id=$1',[t.id]);
 assert.equal(row.status,'error');
 await t.d.close();
});

test('host test passes only with health and a logged-in list; list contents are not stored',async()=>{
 const t=await setup({'/health':{success:true,data:'ok'},'/browser/list':{success:true,data:{list:[{id:'2c9c29a28a1b2c3d4e5f',name:'ig-secret'}],totalNum:1}}});
 assert.deepEqual(await t.hosts.test(t.id),{ok:true});
 const [row]=await t.store.query('SELECT status,status_message FROM hosts WHERE id=$1',[t.id]);
 assert.equal(row.status,'ok');assert.equal(row.status_message,'隧道、比特本地 API 与登录状态正常');
 assert.equal(JSON.stringify(row).includes('ig-secret'),false);
 const down=await setup({'/health':new Error('ECONNREFUSED')});
 const r=await down.hosts.test(down.id);assert.equal(r.ok,false);assert.deepEqual(down.calls,['/health'],'no list call when the API is unreachable');
 await t.d.close();await down.d.close();
});

test('list transport/HTTP/shape errors after a good /health are "check failed", not "signed out"',async()=>{
 for(const [label,list] of [['network',new Error('socket hang up')],['http',new Response('bad gateway',{status:502})],['shape',new Response('<html>',{status:200})]] as const){
  const t=await setup({'/health':{success:true,data:'ok'},'/browser/list':list});
  const r=await t.hosts.test(t.id);
  assert.equal(r.ok,false,label);assert.match(r.message!,/登录状态校验失败/,label);assert.doesNotMatch(r.message!,/未登录/,label);
  await t.d.close();
 }
});

test('setup-host.ps1 reports firewall profile state but never enables or changes profiles',()=>{
 const ps=readFileSync('ops/windows/setup-host.ps1','utf8');
 const code=ps.replace(/<#[\s\S]*?#>/g,'').split('\n').filter(l=>!l.trim().startsWith('#')).join('\n');
 assert.match(code,/Get-NetFirewallProfile/);
 assert.equal((code.match(/Write-FirewallProfileReport/g)??[]).length,3,'defined once, called in the plan and in the final report');
 assert.doesNotMatch(code,/Set-NetFirewallProfile|netsh\s+advfirewall\s+set/i,'no automatic profile enabling or default-action changes');
});
