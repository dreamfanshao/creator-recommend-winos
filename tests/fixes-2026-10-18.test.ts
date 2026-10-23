// Regression tests for docs/test-review-2026-10-18.md R1–R8 (see docs/claude-fix-results-2026-10-18.md).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {ProxiesService,parseProxyLine} from '../server/services/proxies.service';
import {HostsService} from '../server/services/hosts.service';
import {SessionRunner} from '../server/services/sessions';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {safeDayIn,isTimezone} from '../server/core/util';
import {hostFormValues,hostPayload,procurementFormValues,procurementPayload,proxyBulkPayload} from '../web/forms';

async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}

// ---------- R4: no Instagram navigation after a failed / restricted / cancelled session ----------
type Fake={gotos:string[];closed:string[];released:number};
function fakeBrowser(opts:{probe:string;onGoto?:(url:string)=>string}){
 const f:Fake={gotos:[],closed:[],released:0};
 let url='https://www.instagram.com/';// the work page is left on Instagram by a previous session
 const locator:any={innerText:async()=>'',count:async()=>0,filter:()=>locator,first:()=>locator,evaluateAll:async()=>[],isVisible:async()=>false};
 const cookies=[{name:'sessionid',value:'s',domain:'.instagram.com',path:'/',expires:-1,httpOnly:true,secure:true,sameSite:'Lax'},{name:'ds_user_id',value:'42',domain:'.instagram.com',path:'/',expires:-1,httpOnly:false,secure:true,sameSite:'Lax'}];
 const probe:any={goto:async()=>({ok:()=>true}),locator:()=>({innerText:async()=>opts.probe}),close:async()=>{}};
 const context:any={newPage:async()=>probe,cookies:async()=>cookies,addCookies:async()=>{}};
 const page:any={url:()=>url,isClosed:()=>false,on(){},off(){},context:()=>context,locator:()=>locator,waitForTimeout:async()=>{},
  goto:async(u:string)=>{f.gotos.push(u);url=opts.onGoto?.(u)??u;return {ok:()=>true};},
  evaluate:async(_fn:unknown,arg?:unknown)=>Array.isArray(arg)&&typeof arg[0]==='string'&&arg[0].startsWith('/api/v1/')?{status:200,json:{data:{user:{id:'42'}}}}:{timezone:'America/New_York',language:'en-US'}};
 const cloudPc:any={acquire:async()=>({hostId:'h',profileId:'bitprofile1',browser:{},context,page,release:()=>{f.released++;}}),closeProfile:async(_h:unknown,id:string)=>{f.closed.push(id);}};
 return {f,cloudPc};
}
async function sessionSetup(probe:string,onGoto?:(u:string)=>string){
 const {d,store}=await db();
 const host=randomUUID(),proxy=randomUUID(),account=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,'t','124.156.141.30','Administrator','/k','/kh','124.156.141.30')",[host]);
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'http',$2,'h1','US','America/New_York','en-US','bound')",[proxy,store.vault.seal({host:'x',port:1,username:'',password:''})]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,proxy_id,host_id,bit_profile_id,ever_logged_in,warmup_started_on) VALUES($1,'acct_a',$2,'manual','US','America/New_York','en-US','ready',$3,$4,'bitprofile1',true,current_date)",[account,store.vault.seal({username:'acct_a',password:'p',totpSecret:'JBSWY3DPEHPK3PXP'}),proxy,host]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,account]);
 const {f,cloudPc}=fakeBrowser({probe,onGoto});
 const runner=new SessionRunner(store,cloudPc,new ProxiesService(store));
 return {d,store,f,runner,account,proxy};
}
const igRequests=(gotos:string[])=>gotos.filter(u=>u.startsWith('https://www.instagram.com'));

test('R4 egress failure: zero Instagram navigation, page parked on about:blank, profile closed, account proxy_lost',async()=>{
 const t=await sessionSetup('{"ip":"124.156.141.30","country":"HK"}');
 let bodyRan=false;
 await assert.rejects(t.runner.run(t.account,{kind:'collect',minutes:5},async()=>{bodyRan=true;}),(e:any)=>e.code==='egress_host_ip');
 assert.equal(bodyRan,false);
 assert.deepEqual(t.f.gotos,['about:blank'],'only about:blank, never Instagram');
 assert.deepEqual(t.f.closed,['bitprofile1']);assert.equal(t.f.released,1);
 assert.equal((await t.store.account(t.account)).status,'proxy_lost');
 assert.equal((await t.store.proxy(t.proxy)).status,'egress_mismatch');
 await t.d.close();
});

test('R4 restriction during navigation: no follow-up Instagram request; R76: a challenge retires the account (no cooling)',async()=>{
 const t=await sessionSetup('{"ip":"73.1.2.3","country":"US"}',u=>u==='https://www.instagram.com/'?'https://www.instagram.com/challenge/AbC/':u);
 await assert.rejects(t.runner.run(t.account,{kind:'collect',minutes:5},async()=>{}),(e:any)=>e.code==='challenge');
 assert.deepEqual(igRequests(t.f.gotos),['https://www.instagram.com/'],'the single session navigation, nothing after the restriction');
 assert.equal(t.f.gotos.at(-1),'about:blank');assert.deepEqual(t.f.closed,[]);
 // R76 (user decision 2026-10-21): no cooling — a ban / verification wall retires the logged-in account (replaced by a new purchase).
 const a=await t.store.account(t.account);assert.equal(a.status,'retired');assert.equal(a.status_reason,'restricted:challenge');assert.equal(a.cooldown_until,null);
 await t.d.close();
});

test('R4 body failure, cancellation and success all end on about:blank without extra Instagram requests',async()=>{
 for(const outcome of ['error','cancel','ok'] as const){
  const t=await sessionSetup('{"ip":"73.1.2.3","country":"US"}');
  const run=t.runner.run(t.account,{kind:'collect',minutes:5,cancelled:async()=>outcome==='cancel'},async ctx=>{
   if(outcome==='error')throw new Error('boom');
   if(outcome==='cancel')await ctx.ig.guard();
   return 'done';
  });
  if(outcome==='ok')assert.equal(await run,'done');else await assert.rejects(run);
  if(outcome==='cancel')assert.deepEqual(t.f.gotos,['about:blank'],'cancelled before navigation');
  else assert.deepEqual(t.f.gotos,['https://www.instagram.com/','about:blank'],outcome);
  assert.equal(t.f.released,1);
  await t.d.close();
 }
});

// ---------- R1: timezone validation ----------
test('R1 host timezone is validated on write; a legacy bad row no longer breaks the list',async()=>{
 const {d,store}=await db();
 const hosts=new HostsService(store,{} as any);
 const base={name:'hk',sshHost:'124.156.141.30',sshUser:'Administrator',keyPath:'/k',knownHostsPath:'/kh'};
 await assert.rejects(hosts.save({...base,openTz:'Not/A_Timezone'}),(e:any)=>e.name==='ZodError'&&/IANA/.test(e.issues[0].message));
 await hosts.save({...base,name:'ok',openTz:'Asia/Shanghai'});
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,open_tz) VALUES($1,'legacy','1.2.3.4','a','/k','/kh','Not/A_Timezone')",[randomUUID()]);
 const list=await hosts.list();
 assert.equal(list.length,2);assert.equal(list.find((h:any)=>h.name==='legacy')!.tz_valid,false);assert.equal(list.find((h:any)=>h.name==='ok')!.tz_valid,true);
 assert.equal(isTimezone('America/Chicago'),true);assert.equal(isTimezone('Not/A_Timezone'),false);assert.match(safeDayIn('Not/A_Timezone'),/^\d{4}-\d{2}-\d{2}$/);
 await d.close();
});

// ---------- R2/R3: proxy bulk import ----------
test('R2/R3 bulk import: blank expiry is null, bad percent-encoding is a line error, missing scheme needs a protocol',async()=>{
 const {d,store}=await db();const proxies=new ProxiesService(store);
 const shared={country:'US',timezone:'America/Chicago',locale:'en-US'};
 const r1=await proxies.bulk({...shared,lines:'http://u1:p1@192.0.2.10:12321',expiresAt:'',protocol:''});
 assert.deepEqual(r1,[{line:1,ok:true}]);
 const r2=await proxies.bulk({...shared,lines:['socks5://user:%ZZ@192.0.2.11:1080','http://u2:p2@192.0.2.12:12321','192.0.2.13:12321:u3:p3','ftp://192.0.2.14:21'].join('\n')});
 assert.equal(r2[0].ok,false);assert.match(r2[0].message!,/% 编码/);
 assert.deepEqual(r2[1],{line:2,ok:true});
 assert.equal(r2[2].ok,false);assert.match(r2[2].message!,/选择协议/);
 assert.equal(r2[3].ok,false);
 const r3=await proxies.bulk({...shared,lines:'192.0.2.13:12321:u3:p3',protocol:'http'});assert.deepEqual(r3,[{line:1,ok:true}]);
 const r4=await proxies.bulk({...shared,lines:'http://u5:p5@192.0.2.15:12321',expiresAt:'tomorrow'});
 assert.equal(r4[0].ok,false);assert.ok(r4[0].message!.length<120,'short field error, not a regex dump');assert.match(r4[0].message!,/expiresAt/);
 const saved=await store.query("SELECT protocol,expires_at FROM proxies ORDER BY created_at");
 assert.deepEqual(saved.map((p:any)=>[p.protocol,p.expires_at]),[['http',null],['http',null],['http',null]]);
 assert.equal(parseProxyLine('socks5h://a:b@h:1').ok,true);
 assert.deepEqual(parseProxyLine('h:99999:u:p','http'),{ok:false,error:'端口无效'});
 await d.close();
});

// ---------- R6: procurement switch mapping; purchases stay off ----------
test('R6 procurement form maps purchaseEnabled ↔ allowPurchase and saving keeps purchase disabled',async()=>{
 const {d,store}=await db();const duck=new AccountDuckService(store,async()=>{throw new Error('supplier must not be contacted');});
 const status=await duck.status();
 const form=procurementFormValues(status);assert.equal(form.allowPurchase,false);assert.equal('purchaseEnabled' in form,false);
 const body=procurementPayload({...form,username:'member',password:'pw',registrationCountry:' us '});
 assert.equal(body.allowPurchase,false);assert.equal(body.registrationCountry,'US');
 const saved=await duck.configure(body);assert.equal(saved.purchaseEnabled,false);assert.equal(saved.autoPurchase,false);
 assert.equal(procurementFormValues(saved).allowPurchase,false);
 assert.equal(procurementFormValues({...saved,purchaseEnabled:true}).allowPurchase,true,'display follows the API');
 assert.equal('password' in procurementPayload({...form,username:'member',password:''}),false,'blank password keeps the saved one');
 await d.close();
});

// ---------- R7: BitBrowser auth header add / keep / replace / clear ----------
test('R7 host form: token is write-only; blank keeps, values replace, switch clears',async()=>{
 const {d,store}=await db();const hosts=new HostsService(store,{} as any);
 const add=hostPayload({...hostFormValues(null),name:'hk',sshHost:'124.156.141.30',keyPath:'/k',knownHostsPath:'/kh',publicIp:' ',bitTokenHeader:'x-api-key',bitTokenValue:'s3cret'});
 assert.equal(add.publicIp,null);
 const {id}=await hosts.save(add);
 let row=(await hosts.list())[0];assert.equal(row.has_token,true);assert.equal(JSON.stringify(row).includes('s3cret'),false);
 const form=hostFormValues(row);assert.equal(form.bitTokenValue,'');assert.equal(form.keyPath,'/k');
 await hosts.save(hostPayload({...form,maxOpen:2}),id);
 row=(await hosts.list())[0];assert.equal(row.has_token,true,'blank keeps the saved token');assert.equal(row.max_open,2);
 assert.deepEqual((await store.hostRef(id)).bitToken,{header:'x-api-key',value:'s3cret'});
 await hosts.save(hostPayload({...form,bitTokenHeader:'x-api-key',bitTokenValue:'n3w'}),id);
 assert.deepEqual((await store.hostRef(id)).bitToken,{header:'x-api-key',value:'n3w'});
 await hosts.save(hostPayload({...form,clearBitToken:true}),id);
 assert.equal((await hosts.list())[0].has_token,false);
 assert.deepEqual(proxyBulkPayload({lines:'a',expiresAt:'  ',protocol:undefined,country:'us'}),{lines:'a',protocol:null,country:'US',timezone:'',locale:'',label:'',expiresAt:null});
 await d.close();
});

// ---------- R5: Account Duck read-only adapter, sanitized local fixture (no real supplier) ----------
import {createServer} from 'node:http';
import {DuckHttpClient,duckProductId} from '../server/procurement/account-duck-client';
test('R5 quote: off-sale 2836 falls back; >512 KB catalog is readable; variant listings are skipped; nothing is purchased',async()=>{
 const requests:string[]=[];
 const goods=(id:string,o:{onSale:boolean;price:string;stock:number;models?:string})=>`<script>var vm={isLogin: true, balance: 50.00, product: {ProductId: '${id}', price: ${o.price}, inStock: ${o.stock}, minBuy: 1, maxBuy: 100, isOnSale: ${o.onSale}}, productModels: [${o.models??''}]}</script>ProductId: '${id}'`;
 const pages:Record<string,string>={
  '/User':'<div class="info-label">余额</div><div class="info-value">¥50.00</div><div>欢迎回来，member</div><script>isLogin: true</script>',
  [`/goods/${duckProductId}.html`]:goods(duckProductId,{onSale:false,price:'1.68',stock:0}),
  '/goods/2222.html':goods('2222',{onSale:true,price:'2.12',stock:500}),
  '/goods/3333.html':goods('3333',{onSale:true,price:'1.00',stock:500,models:"{id:'m1'}"}),
  '/':`<a href="/goods/${duckProductId}.html">Instagram 2FA</a><a href="/goods/3333.html">INS账号 套餐</a><a href="/goods/2222.html">Instagram 老号</a>`+'<!--'+'x'.repeat(700_000)+'-->',
 };
 const server=createServer((req,res)=>{requests.push(`${req.method} ${req.url}`);
  if(req.url?.startsWith('/api/SysPayType/GetPayMethod')){res.setHeader('content-type','application/json');res.end(JSON.stringify({Code:200,Data:[{Text:'余额(¥50.00)',Value:'bal',AddPrice:0,MinAmount:0}]}));return;}
  const body=pages[req.url??''];if(body===undefined){res.statusCode=404;res.end();return;}res.setHeader('content-type','text/html');res.end(body);});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));
 const port=(server.address() as any).port;
 try{
  const c=await DuckHttpClient.open(undefined,false,`http://127.0.0.1:${port}`);
  const report:any=await c.diagnose({username:'member',password:'pw'});
  assert.equal(report.authenticate.ok,true);assert.equal(report.product.onSale,false);assert.equal(report.quote.code,'supplier_product');
  assert.equal(report.catalog.instagramListings,3,'large catalog page is parsed, not supplier_shape');
  assert.deepEqual({ok:report.fallbackQuote.ok,productId:report.fallbackQuote.productId,unitCents:report.fallbackQuote.unitCents},{ok:true,productId:'2222',unitCents:212},'variant listing 3333 skipped, not fatal');
  assert.equal(JSON.stringify(report).includes('pw'),false,'no credentials in the report');
  await assert.rejects(c.submit(report.fallbackQuote),(e:any)=>e.code==='purchase_disabled');
  await c.close();
  assert.ok(requests.every(r=>r.startsWith('GET ')),'read-only: only GET requests reached the supplier fixture');
  assert.ok(!requests.some(r=>r.includes('/order/buy')));
 }finally{server.close();}
});

test('DATA_DIR=:memory: stays in memory instead of creating a ":memory:" directory',async()=>{
 const {execFileSync}=await import('node:child_process');
 const out=execFileSync(process.execPath,['-e',"process.env.DATA_DIR=':memory:';require('./node_modules/tsx/dist/cjs/api/index.cjs').register();console.log(require('./server/config.ts').config.dataDir)"],{encoding:'utf8',env:{...process.env,DATA_DIR:':memory:'}});
 assert.equal(out.trim(),':memory:');
});
