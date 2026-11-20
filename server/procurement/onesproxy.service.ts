import {Inject,Injectable,Optional} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {MAX_SHARE_LIMIT} from '../services/proxy-sharing.service';
import {Store} from '../services/store';

/**
 * R87 (user decision 2026-10-22: "增加自动买 ip，每个 IP 限制登录五个账号，ip 用完就去买新的"): static IPs bought from
 * OnesProxy (https://thirdapi.onesproxy.com, headers Userid / Token) when no proxy has a free slot. One order at a time,
 * quantity 1; the bought IP is added as a proxy shared by up to 5 accounts in parallel. Hard limits: purchases per day,
 * unit price, balance. The credentials live only in the encrypted settings (never in code, logs or API answers).
 * R88 (user decision 2026-10-23, from the supplier's own order page): 静态住宅代理 / 原生住宅 / 业务类型 Instagram / 美国-洛杉矶 /
 * 10Mbps / UDP 关闭 / SOCKS5/HTTP / 自动续费关闭. The business type is the supplier's label id (looked up by name), the
 * bandwidth must be one the supplier offers for the location; neither found → no order. SOCKS5/HTTP is the supplier's
 * delivery for this endpoint (the API has no delivery parameter).
 */
export const ONESPROXY_BASE='https://thirdapi.onesproxy.com';
export type OnesFetch=(url:string,init:{method:string;headers:Record<string,string>;body?:string;signal?:AbortSignal})=>Promise<{ok:boolean;status:number;json:()=>Promise<any>}>;
export const ONESPROXY_FETCH='ONESPROXY_FETCH';
const KEY='onesproxy';
const settingsInput=z.object({
 userId:z.string().trim().min(1).max(100).optional(),token:z.string().trim().min(1).max(200).optional(),
 autoBuy:z.boolean().optional(),
 proxyType:z.string().regex(/^[A-Za-z]{3,60}$/).optional(),proxyFormat:z.string().regex(/^[A-Za-z]{3,60}$/).optional(),
 /** the supplier's location code (a country or city code from its price list, e.g. losangeles) */
 location:z.string().regex(/^[A-Za-z_-]{2,40}$/).optional(),
 /** identity of the bought IPs (must match where they exit, checked by the egress verification) */
 country:z.string().regex(/^[A-Z]{2}$/).optional(),timezone:z.string().min(3).max(60).optional(),locale:z.string().regex(/^[a-z]{2}-[A-Z]{2}$/).optional(),
 days:z.union([z.literal(30),z.literal(90),z.literal(180),z.literal(360)]).optional(),autoRenew:z.boolean().optional(),
 /** business type: the supplier's label name (its label id is looked up when ordering) */
 label:z.string().trim().min(2).max(40).optional(),
 /** Mbps, must be offered by the supplier for the location */
 bandwidth:z.number().int().min(1).max(1000).optional(),udp:z.boolean().optional(),
 maxPerDay:z.number().int().min(0).max(50).optional(),maxUnitPrice:z.number().positive().max(1000).optional(),
}).strict();
export type OnesSettings={userId:string;token:string;autoBuy:boolean;proxyType:string;proxyFormat:string;location:string;country:string;timezone:string;locale:string;days:number;autoRenew:boolean;label:string;bandwidth:number;udp:boolean;maxPerDay:number;maxUnitPrice:number};
const DEFAULTS:Omit<OnesSettings,'userId'|'token'>={autoBuy:true,proxyType:'StaticResidentialProxy',proxyFormat:'StaticNativeISPIP',location:'losangeles',country:'US',timezone:'America/Los_Angeles',locale:'en-US',days:30,autoRenew:false,label:'Instagram',bandwidth:10,udp:false,maxPerDay:3,maxUnitPrice:25};
/** pending supplier orders older than this without listed proxies → needs_review (no new order meanwhile) */
const IMPORT_WAIT_MS=30*60_000;

@Injectable()
export class OnesProxyService{
 private ordering=false;
 constructor(@Inject(Store) private store:Store,@Optional() @Inject(ONESPROXY_FETCH) private http:OnesFetch=(url,init)=>fetch(url,init as RequestInit) as any){}

 async settings():Promise<OnesSettings|null>{const s=await this.store.getSetting<Partial<OnesSettings>>(KEY);return s?{...DEFAULTS,...s} as OnesSettings:null;}
 /** status without the credentials */
 async status(){
  const s=await this.settings();
  const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM proxy_orders WHERE provider='onesproxy' AND state<>'failed' AND created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'");
  const orders=await this.store.query("SELECT id,order_no,state,location,amount,message,proxy_ids,created_at,updated_at FROM proxy_orders WHERE provider='onesproxy' ORDER BY created_at DESC LIMIT 20");
  if(!s)return {configured:false,orders,todayOrders:n};
  const {userId,token,...rest}=s;
  return {configured:!!userId&&!!token,userIdMasked:userId?userId.slice(0,3)+'***':null,...rest,todayOrders:n,orders};
 }
 async configure(body:unknown){
  const input=settingsInput.parse(body),cur=await this.settings();
  const next={...(cur??DEFAULTS),...input};
  if(!next.userId||!next.token)throw new AppError('invalid_request','需要 OnesProxy 的 User ID 和 API 密钥',400);
  await this.store.setSetting(KEY,next,true);
  return this.status();
 }
 private async call(s:OnesSettings,method:'GET'|'POST',path:string,body?:unknown){
  let res;
  try{res=await this.http(ONESPROXY_BASE+path,{method,headers:{Userid:s.userId,Token:s.token,'Content-Type':'application/json'},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20_000)});}
  catch{throw new AppError('proxy_supplier_unreachable','OnesProxy 接口无响应',502);}
  let json:any=null;try{json=await res.json();}catch{throw new AppError('proxy_supplier_shape',`OnesProxy 返回无法解析（HTTP ${res.status}）`,502);}
  if(!res.ok||json?.code!==200)throw new AppError('proxy_supplier_error',`OnesProxy 返回错误（HTTP ${res.status}，code ${json?.code??'—'}：${String(json?.message??'').slice(0,160)}）`,502);
  return json.data;
 }
 async balance(){const s=await this.need();return {balance:Number((await this.call(s,'GET','/v1/openApi/user/balance'))?.balance)};}
 async prices(){
  const s=await this.need();
  // days must be a NUMBER (verified against the live API 2026-10-23: a string gives code 400 "Parameter Error", unlike the docs)
  const d=await this.call(s,'POST','/v1/openApi/openApiStaticGetVersionPrice',{proxy_type:s.proxyType,proxy_format:s.proxyFormat,days:s.days});
  return (Array.isArray(d?.results)?d.results:[]).map((x:any)=>({code:String(x.country_code),name:String(x.country_name??''),price:Number(x.per_proxy_price),setupFee:Number(x.set_up_fee??0)}));
 }
 async labels(){
  const s=await this.need();
  const d=await this.call(s,'POST','/v1/openApi/openApiStaticGetLabels',{proxy_type:s.proxyType});
  return (Array.isArray(d?.results)?d.results:[]).map((x:any)=>({id:Number(x.label_id),name:String(x.en_name??''),type:String(x.label_type??'')}));
 }
 async bandwidths(location?:string){
  const s=await this.need();
  const d=await this.call(s,'POST','/v1/openApi/openApiStaticGetBandwidths',{proxy_type:s.proxyType,proxy_format:s.proxyFormat,country_code:location??s.location});
  return (Array.isArray(d?.results)?d.results:[]).map((x:any)=>({name:String(x.name??''),mbps:Number(x.bandwidth),price:Number(x.price??0)}));
 }
 /** the label id of the configured business type (several with the same name → the social-media one) */
 private async labelId(s:OnesSettings){
  const all=(await this.labels()).filter((x:{name:string})=>x.name.toLowerCase()===s.label.toLowerCase());
  return (all.find((x:{type:string})=>/social/i.test(x.type))??all[0])?.id??null;
 }
 private async need(){const s=await this.settings();if(!s?.userId||!s.token)throw new AppError('proxy_supplier_not_configured','未配置 OnesProxy',400);return s;}

 /**
  * Called when no proxy has a free slot. Places ONE order (quantity 1) when allowed; otherwise says why not.
  * pending = an order is already on its way (nothing new is ordered).
  */
 async ensureCapacity(runId:string|null):Promise<{state:'off'|'pending'|'ordered'|'limit'|'error';message:string}>{
  const s=await this.settings();
  if(!s?.userId||!s.token)return {state:'off',message:'未配置自动买 IP（OnesProxy）'};
  if(!s.autoBuy)return {state:'off',message:'自动买 IP 未开启'};
  await this.reconcile().catch(()=>{});
  const [open]=await this.store.query("SELECT order_no,state,created_at FROM proxy_orders WHERE provider='onesproxy' AND state IN ('submitting','submitted') ORDER BY created_at DESC LIMIT 1");
  if(open)return {state:'pending',message:`新 IP 订单 ${open.order_no??'提交中'} 正在开通，到货后继续`};
  const [review]=await this.store.query("SELECT order_no FROM proxy_orders WHERE provider='onesproxy' AND state='needs_review' LIMIT 1");
  if(review)return {state:'limit',message:`IP 订单 ${review.order_no??'—'} 长时间未开通，需人工核对后才会再买`};
  if(this.ordering)return {state:'pending',message:'正在提交新 IP 订单'};
  const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM proxy_orders WHERE provider='onesproxy' AND state<>'failed' AND created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'");
  if(n>=s.maxPerDay)return {state:'limit',message:`今天已自动买 ${n} 个 IP（每天最多 ${s.maxPerDay} 个）`};
  this.ordering=true;
  const id=randomUUID();
  try{
   const price=(await this.prices()).find((x:{code:string})=>x.code.toLowerCase()===s.location.toLowerCase());
   if(!price)return {state:'error',message:`OnesProxy 价格表里没有地区 ${s.location}`};
   if(!(price.price+price.setupFee<=s.maxUnitPrice))return {state:'limit',message:`IP 单价 ${price.price}（开通费 ${price.setupFee}）超过上限 ${s.maxUnitPrice}`};
   const labelId=await this.labelId(s);
   if(!labelId)return {state:'error',message:`OnesProxy 业务类型里没有 ${s.label}`};
   const bw=(await this.bandwidths()).find((x:{mbps:number})=>x.mbps===s.bandwidth);
   if(!bw)return {state:'error',message:`OnesProxy 在 ${s.location} 不提供 ${s.bandwidth}Mbps 带宽`};
   const cost=price.price+price.setupFee+bw.price;
   if(!(cost<=s.maxUnitPrice))return {state:'limit',message:`IP 单价 ${price.price}（开通费 ${price.setupFee}，带宽 ${bw.price}）超过上限 ${s.maxUnitPrice}`};
   const {balance}=await this.balance();
   if(!(balance>=cost))return {state:'limit',message:`OnesProxy 余额 ${balance} 不足（需要 ${cost}）`};
   // the order row first: a crash after the supplier call never leads to a second order (it stays "submitting" for review)
   await this.store.query("INSERT INTO proxy_orders(id,provider,state,location,quantity,run_id,message) VALUES($1,'onesproxy','submitting',$2,1,$3,'提交中')",[id,s.location,runId]);
   const d=await this.call(s,'POST','/v1/openApi/openApiStaticPurchaseNewIp',{proxy_type:s.proxyType,proxy_format:s.proxyFormat,buy_data:[{country_code:s.location,count:1}],days:s.days,auto_extend:s.autoRenew?1:-1,bandwidth:s.bandwidth,label_id:labelId,udp_status:s.udp?1:0});
   const orderNo=String(d?.results?.order_no??'');
   if(!orderNo){await this.store.query("UPDATE proxy_orders SET state='needs_review',message='下单返回没有订单号，需人工核对（不会再自动下单）',updated_at=now() WHERE id=$1",[id]);return {state:'error',message:'下单返回没有订单号'};}
   await this.store.query("UPDATE proxy_orders SET state='submitted',order_no=$2,amount=$3,message=$4,updated_at=now() WHERE id=$1",[id,orderNo,Number(d?.results?.amount)||null,`已下单 1 个 ${s.location} 静态 IP（${s.label}，${s.bandwidth}Mbps，UDP ${s.udp?'开':'关'}，${s.days} 天，自动续费${s.autoRenew?'开':'关'}），等待开通`]);
   log.info('proxy_order_submitted',{provider:'onesproxy',orderNo,location:s.location});
   await this.reconcile().catch(()=>{});
   return {state:'ordered',message:`已自动购买 1 个新 IP（订单 ${orderNo}，${s.location}），到货后继续`};
  }catch(e){
   const msg=e instanceof AppError?e.message:'下单失败';
   // an error AFTER the order row was written may mean the supplier took the order → review, never a silent re-order
   await this.store.query("UPDATE proxy_orders SET state=CASE WHEN state='submitting' THEN 'needs_review' ELSE state END,message=$2,updated_at=now() WHERE id=$1",[id,`下单时出错：${msg}；需人工核对，不会自动重复下单`]).catch(()=>{});
   return {state:'error',message:`自动买 IP 失败：${msg}`};
  }finally{this.ordering=false;}
 }

 /** Imports the IPs of submitted orders once the supplier lists them as running (status 1) with credentials. */
 async reconcile(){
  const s=await this.settings();if(!s?.userId||!s.token)return;
  const rows=await this.store.query("SELECT id,order_no,created_at FROM proxy_orders WHERE provider='onesproxy' AND state='submitted' AND order_no IS NOT NULL");
  for(const o of rows){
   let d;try{d=await this.call(s,'POST','/v1/openApi/openApiStaticGetList',{proxy_type:s.proxyType,proxy_format:s.proxyFormat,order_id:o.order_no,page:1,page_size:50});}
   catch(e){log.warn('proxy_order_lookup_failed',{orderNo:o.order_no,code:e instanceof AppError?e.code:'error'});continue;}
   const ready=(Array.isArray(d?.results)?d.results:[]).filter((x:any)=>Number(x.proxy_status)===1&&x.ip&&x.port&&x.username&&x.password);
   if(!ready.length){
    if(Date.now()-Date.parse(o.created_at)>IMPORT_WAIT_MS)await this.store.query("UPDATE proxy_orders SET state='needs_review',message='下单 30 分钟后仍未开通，需人工核对（不会再自动下单）',updated_at=now() WHERE id=$1 AND state='submitted'",[o.id]);
    continue;
   }
   const ids:string[]=[];
   for(const x of ready){
    const protocol=String(x.protocols??'socks5').toLowerCase().includes('socks')?'socks5':'http';
    const endpoint={host:String(x.ip),port:Number(x.port),username:String(x.username),password:String(x.password)};
    const hash=this.store.vault.lookup(`${protocol}://${endpoint.host}:${endpoint.port}:${endpoint.username}`);
    const [ex]=await this.store.query('SELECT id FROM proxies WHERE endpoint_hash=$1',[hash]);
    if(ex){ids.push(ex.id);continue;}
    const pid=randomUUID();
    const expires=Number(x.expired_at_unix)>0?new Date(Number(x.expired_at_unix)*1000).toISOString():null;
    await this.store.query(`INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,exit_ip,expires_at,status,share_limit,parallel_sessions)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'available',$11,true)`,[pid,`OnesProxy ${x.country_name??s.location} ${o.order_no}`.slice(0,80),protocol,this.store.vault.seal(endpoint),hash,s.country,s.timezone,s.locale,x.out_ip?String(x.out_ip):null,expires,MAX_SHARE_LIMIT]);
    ids.push(pid);
   }
   await this.store.query("UPDATE proxy_orders SET state='fulfilled',proxy_ids=$2::jsonb,message=$3,updated_at=now() WHERE id=$1",[o.id,JSON.stringify(ids),`已开通并加入代理 ${ids.length} 个（每个最多 ${MAX_SHARE_LIMIT} 个账号，并行）`]);
   log.info('proxy_order_fulfilled',{provider:'onesproxy',orderNo:o.order_no,proxies:ids.length});
  }
 }
}
