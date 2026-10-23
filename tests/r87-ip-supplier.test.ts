// R87 (user decisions 2026-10-22): automatic static IP purchases from OnesProxy when every proxy is full (each IP serves at
// most 5 accounts, in parallel); one order at a time, daily / unit-price / balance limits; the credentials are kept only in
// the encrypted settings. A later session of an API run that already trained skips the training. Fake supplier, in-memory
// database. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {RunsService} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';
import {OnesProxyService,type OnesFetch} from '../server/procurement/onesproxy.service';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3';
const TEST_UID='uid_test_123',TEST_TOKEN='tok_test_456';
type Sup={price?:number;balance?:number;ready?:boolean;labels?:any[];bandwidths?:any[];calls:{path:string;body:any;headers:any}[]};
function supplier(s:Sup):OnesFetch{
 return async(url,init)=>{
  const path=new URL(url).pathname,body=init.body?JSON.parse(init.body):null;s.calls.push({path,body,headers:init.headers});
  const ok=(data:any)=>({ok:true,status:200,json:async()=>({code:200,message:'success',data})});
  if(path==='/v1/openApi/user/balance')return ok({balance:s.balance??100});
  if(path==='/v1/openApi/openApiStaticGetVersionPrice')return ok({results:[{country_code:'losangeles',country_name:'losangeles',per_proxy_price:s.price??19.1,set_up_fee:0},{country_code:'newyork',country_name:'newyork',per_proxy_price:19.1,set_up_fee:0}]});
  if(path==='/v1/openApi/openApiStaticGetLabels')return ok({proxy_type:body.proxy_type,results:s.labels??[{label_id:1,en_name:'TikTok',label_type:'E-commerce'},{label_id:7,en_name:'Instagram',label_type:'E-commerce'},{label_id:8,en_name:'Instagram',label_type:'social media'}]});
  if(path==='/v1/openApi/openApiStaticGetBandwidths')return ok({proxy_type:body.proxy_type,results:s.bandwidths??[{name:'10Mbps',bandwidth:10,price:0},{name:'11Mbps',bandwidth:11,price:1.4}]});
  if(path==='/v1/openApi/openApiStaticPurchaseNewIp')return ok({results:{order_no:'TO_TEST_1',quantity:1,balance:80,days:30,amount:19.1}});
  if(path==='/v1/openApi/openApiStaticGetList')return ok({count:1,results:[{proxy_id:'ST1',username:'pu1',password:'pp1',ip:'eproxy.onesproxy.vip',port:'13474',protocols:'socks5',proxy_status:s.ready?1:0,country_code:'US',country_name:'Los Angeles',out_ip:'45.1.2.3',order_id:body.order_id,expired_at_unix:Math.floor(Date.now()/1000)+30*86400}]});
  return {ok:false,status:404,json:async()=>({code:404})};
 };
}
async function world(o:{sup:Sup;configure?:Record<string,unknown>|false;shareLimit?:number}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const ip=new OnesProxyService(store,supplier(o.sup));
 if(o.configure!==false)await ip.configure({userId:TEST_UID,token:TEST_TOKEN,...(o.configure??{})});
 return {d,store,ip};
}

test('settings: the credentials are stored encrypted and never returned; defaults = static residential native ISP, losangeles, 30 days, Instagram, 10Mbps, UDP off, auto-renew off (R88), 3 per day, unit price ≤ 25',async()=>{
 const w=await world({sup:{calls:[]}});
 const st=await w.ip.status() as any;
 assert.equal(st.configured,true);assert.equal(st.userIdMasked,'uid***');assert.equal(st.token,undefined);assert.equal(st.userId,undefined);
 assert.deepEqual({t:st.proxyType,f:st.proxyFormat,l:st.location,d:st.days,r:st.autoRenew,lb:st.label,bw:st.bandwidth,u:st.udp,m:st.maxPerDay,p:st.maxUnitPrice},{t:'StaticResidentialProxy',f:'StaticNativeISPIP',l:'losangeles',d:30,r:false,lb:'Instagram',bw:10,u:false,m:3,p:25});
 const [row]=await w.store.query("SELECT value::text AS v FROM settings WHERE key='onesproxy'");
 assert.doesNotMatch(row.v,new RegExp(TEST_TOKEN));assert.doesNotMatch(row.v,new RegExp(TEST_UID));
 await w.d.close();
});

test('no free slot → ONE order (quantity 1, the configured product / location / days, R88: Instagram label id, 10Mbps, UDP off, auto-renew off, Userid + Token headers); while it opens nothing else is ordered; once listed it becomes a proxy for 5 accounts in parallel',async()=>{
 const sup:Sup={calls:[]};const w=await world({sup});
 const a=await w.ip.ensureCapacity(null);
 assert.equal(a.state,'ordered');assert.match(a.message,/已自动购买 1 个新 IP（订单 TO_TEST_1，losangeles）/);
 const price=sup.calls.find(c=>c.path==='/v1/openApi/openApiStaticGetVersionPrice')!;
 assert.deepEqual(price.body,{proxy_type:'StaticResidentialProxy',proxy_format:'StaticNativeISPIP',days:30},'days is a number (a string is refused by the live API)');
 const buy=sup.calls.find(c=>c.path==='/v1/openApi/openApiStaticPurchaseNewIp')!;
 assert.deepEqual(buy.body,{proxy_type:'StaticResidentialProxy',proxy_format:'StaticNativeISPIP',buy_data:[{country_code:'losangeles',count:1}],days:30,auto_extend:-1,bandwidth:10,label_id:8,udp_status:0},'the social-media Instagram label');
 assert.deepEqual(sup.calls.find(c=>c.path.endsWith('GetBandwidths'))!.body,{proxy_type:'StaticResidentialProxy',proxy_format:'StaticNativeISPIP',country_code:'losangeles'});
 assert.equal(buy.headers.Userid,TEST_UID);assert.equal(buy.headers.Token,TEST_TOKEN);
 const b=await w.ip.ensureCapacity(null);
 assert.equal(b.state,'pending');assert.equal(sup.calls.filter(c=>c.path.endsWith('PurchaseNewIp')).length,1,'never a second order while one opens');
 assert.equal((await w.store.query('SELECT count(*)::int AS n FROM proxies'))[0].n,0,'not listed yet');
 sup.ready=true;await w.ip.reconcile();
 const [p]=await w.store.query('SELECT label,protocol,country,timezone,locale,exit_ip,status,share_limit,parallel_sessions,expires_at FROM proxies');
 assert.deepEqual({protocol:p.protocol,country:p.country,tz:p.timezone,locale:p.locale,exit:p.exit_ip,status:p.status,share:p.share_limit,parallel:p.parallel_sessions},
  {protocol:'socks5',country:'US',tz:LA,locale:'en-US',exit:'45.1.2.3',status:'available',share:5,parallel:true});
 assert.ok(p.expires_at);assert.match(p.label,/OnesProxy .*TO_TEST_1/);
 const [o]=await w.store.query('SELECT state,proxy_ids FROM proxy_orders');assert.equal(o.state,'fulfilled');assert.equal(o.proxy_ids.length,1);
 await w.ip.reconcile();assert.equal((await w.store.query('SELECT count(*)::int AS n FROM proxies'))[0].n,1,'imported once');
 await w.d.close();
});

test('hard limits: not configured / turned off → no order; unit price above the cap, balance too low, the daily count used → no order and the reason',async()=>{
 const n=await world({sup:{calls:[]},configure:false});
 assert.equal((await n.ip.ensureCapacity(null)).state,'off');await n.d.close();
 const off=await world({sup:{calls:[]},configure:{autoBuy:false}});
 assert.deepEqual((await off.ip.ensureCapacity(null)).state,'off');await off.d.close();
 const cases:[string,Sup,Record<string,unknown>,RegExp][]=[
  ['price',{price:40,calls:[]},{},/单价 40.*超过上限 25/],
  ['balance',{balance:5,calls:[]},{},/余额 5 不足/],
  ['per day',{calls:[]},{maxPerDay:0},/每天最多 0 个/],
  ['bandwidth price',{bandwidths:[{name:'10Mbps',bandwidth:10,price:30}],calls:[]},{},/带宽 30.*超过上限 25/],
 ];
 for(const [name,sup,cfg,why] of cases){
  const w=await world({sup,configure:cfg});
  const r=await w.ip.ensureCapacity(null);
  assert.equal(r.state,'limit',name);assert.match(r.message,why,name);
  assert.equal(sup.calls.filter(c=>c.path.endsWith('PurchaseNewIp')).length,0,name);
  await w.d.close();
 }
});

test('R88: no Instagram business type, or the 10Mbps bandwidth not offered for the location → no order and the reason',async()=>{
 for(const [name,sup,why] of [['label',{labels:[{label_id:1,en_name:'TikTok',label_type:'social media'}],calls:[]},/业务类型里没有 Instagram/],
  ['bandwidth',{bandwidths:[{name:'20Mbps',bandwidth:20,price:14}],calls:[]},/不提供 10Mbps/]] as [string,Sup,RegExp][]){
  const w=await world({sup});
  const r=await w.ip.ensureCapacity(null);
  assert.equal(r.state,'error',name);assert.match(r.message,why,name);
  assert.equal(sup.calls.filter(c=>c.path.endsWith('PurchaseNewIp')).length,0,name);
  assert.equal((await w.store.query('SELECT count(*)::int AS n FROM proxy_orders'))[0].n,0,name);
  await w.d.close();
 }
});

test('the get-recommendations run: every proxy full → an IP is bought automatically and the run waits; once the IP is listed the account is bought and bound to it',async()=>{
 const sup:Sup={calls:[]};
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),s={submits:0};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',1,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 const rez=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'rez_tech',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-rez')",[rez,store.vault.seal({}),LA,P38,host]);
 await store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed','[\"ed.techsource\",\"booredatwork\",\"andru\"]'::jsonb,'{\"targetStyle\":\"tech\",\"criteria\":[\"a\"]}'::jsonb,now(),now())",[randomUUID(),rez]);
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>5000,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:5000,payTypeId:'bal',quantity:qty}),
  submit:async()=>{s.submits++;return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`new_${s.submits}:pw:JBSWY3DPEHPK3PXP`});
 const duck=new AccountDuckService(store,factory);
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:true,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:5000});
 const ip=new OnesProxyService(store,supplier(sup));await ip.configure({userId:TEST_UID,token:TEST_TOKEN});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck,undefined,ip);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 const r=await runs.create({request:'',target:50,seeds:['https://www.instagram.com/jamescharles/','https://www.instagram.com/desiperkins/']},'ui');
 let st=(await svc.report(r.id)).run;
 assert.equal(st.state,'acquiring');assert.match(st.message,/没有空余代理容量：已自动购买 1 个新 IP（订单 TO_TEST_1/);
 assert.equal(s.submits,0,'no account bought yet (no slot)');
 // the IP opens → imported at the next tick; the run buys its account and binds it to the new IP
 sup.ready=true;
 await store.query("UPDATE runs SET request=jsonb_set(request,'{training,retryAfter}','\"2000-01-01T00:00:00Z\"') WHERE id=$1",[r.id]);
 await svc.advanceAll();
 assert.equal(s.submits,1);
 const [acc]=await store.query("SELECT a.proxy_id,p.label FROM accounts a JOIN proxies p ON p.id=a.proxy_id WHERE a.username='new_1'");
 assert.match(acc.label,/OnesProxy/);
 st=(await svc.report(r.id)).run;assert.notEqual(st.state,'failed');
 await d.close();
});

test('a later session of an API run whose account already trained in THIS run skips the training (straight to the collection)',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),acc=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound',5,true)",[P38,store.vault.seal({host:'x',port:1}),LA]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'vib_b',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-v')",[acc,store.vault.seal({}),LA,P38,host]);
 const req={mode:'explore',seeds:['https://www.instagram.com/a1/','https://www.instagram.com/a2/'],training:{minutes:20,proxyId:P38,account:{mode:'auto'},interactions:true,country:'US',recommend:{target:100,minScore:60,collectMinutes:40,via:'reels',minutes:null}}};
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',100,$3::jsonb,now()+interval '1 day')",[run,JSON.stringify(req),JSON.stringify([acc])]);
 await store.query(`UPDATE accounts SET login_hold='explore_training:'||$2 WHERE id=$1`,[acc,run]);
 await store.query("INSERT INTO account_trainings(id,account_id,run_id,kind,success,state,seeds,started_at,finished_at) VALUES($1,$2,$3,'full',true,'completed','[\"a1\",\"a2\"]'::jsonb,now(),now())",[randomUUID(),acc,run]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,payload,started_at,finished_at) VALUES($1,'explore_train',$2,$3,'failed','transport_closed','{}'::jsonb,now(),now())",[randomUUID(),acc,run]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('x');}));
 await svc.advance(run);
 const [j]=await store.query("SELECT payload FROM jobs WHERE run_id=$1 AND state='queued'",[run]);
 assert.equal(j.payload.skipTraining,true);assert.equal(j.payload.minutes,0);assert.equal(j.payload.recommend.via,'reels');
 const [ev]=await store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='explore_train' ORDER BY id DESC LIMIT 1",[run]);
 assert.match(ev.message,/跳过训练，直接接着获取/);
 await d.close();
});
