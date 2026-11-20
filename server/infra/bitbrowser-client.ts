import {z} from 'zod';
import {AppError} from '../core/errors';

// BitBrowser (比特浏览器) Local API, reached through the SSH tunnel on 127.0.0.1.
// Field names follow the public examples; milestone M1 verifies them against the installed client
// with scripts/bit-probe.ts. If they differ, only this file changes.
export type BitProxy={protocol:'socks5'|'http'|'https';host:string;port:number;username:string;password:string};
/** R109: the Instagram account the window is for — stored in the window's platform account (user name, password, 2FA key). */
export type BitPlatformLogin={userName:string;password:string;totpSecret?:string|null};
export type BitProfileInput={name:string;remark:string;proxy:BitProxy;timezone:string;locale:string;coreVersion:string;overrides?:Record<string,unknown>;login?:BitPlatformLogin};
/** R109: the platform a window's account belongs to (BitBrowser opens it and keeps the account with it). */
export const BIT_PLATFORM='https://www.instagram.com/';
/** R113 (user decision 2026-10-27: "ip查询渠道选IP2Location"): the IP lookup service of every new window (the value the
 *  installed client stores for that choice, observed on the host 2026-10-27; the other windows had 'DB-IP'). */
export const BIT_IP_CHECK='ip2location';
export type BitOpenReceipt={ws:string;http?:string;pid?:number;coreVersion?:string};
export type BitProxyCheck={ip:string|null;country:string|null;timezone:string|null;raw:Record<string,unknown>};

const envelope=z.object({success:z.boolean(),msg:z.string().max(2000).optional(),data:z.unknown().optional()}).passthrough();
const openData=z.object({ws:z.string().max(500),http:z.string().max(200).optional(),pid:z.number().int().optional(),coreVersion:z.string().max(40).optional()}).passthrough();

export function validateCdpEndpoint(raw:string){
 let u:URL;try{u=new URL(raw);}catch{throw new AppError('bit_contract_mismatch','比特返回的 CDP 地址无法解析');}
 if(u.protocol!=='ws:'||!['127.0.0.1','localhost'].includes(u.hostname)||u.username||u.password||u.search||u.hash||!/^\/devtools\/browser\/[a-zA-Z0-9_-]{1,100}$/.test(u.pathname)||!/^\d+$/.test(u.port))
  throw new AppError('bit_contract_mismatch','比特返回的 CDP 地址不是本机 DevTools 地址');
 return {remotePort:Number(u.port),path:u.pathname};
}
/** Rewrite the remote loopback ws URL to the local end of its CDP tunnel. */
export function forwardedCdp(raw:string,localPort:number){return `ws://127.0.0.1:${localPort}${validateCdpEndpoint(raw).path}`;}

export function profilePayload(input:BitProfileInput){
 return {
  name:input.name.slice(0,50),remark:input.remark.slice(0,200),
  // R109 (user decision 2026-10-26: "创建指纹浏览器把ins的账号密码都填上，以及2fa"): the window's platform account.
  ...(input.login?{platform:BIT_PLATFORM,userName:input.login.userName,password:input.login.password,...(input.login.totpSecret?{faSecretKey:input.login.totpSecret}:{})}:{}),
  // R109 ("新增ip或账号时都要新增窗口且随机指纹"): every new window gets its own random fingerprint once, at creation
  // (observed on the host 2026-10-26: the API windows already had isRandomFinger=true and distinct values); it is not
  // re-randomized at each launch (randomFingerprint stays false), so the account keeps one device.
  isRandomFinger:true,randomFingerprint:false,ipCheckService:BIT_IP_CHECK,
  proxyMethod:2,proxyType:input.proxy.protocol,host:input.proxy.host,port:String(input.proxy.port),proxyUserName:input.proxy.username,proxyPassword:input.proxy.password,
  browserFingerPrint:{
   coreVersion:input.coreVersion,ostype:'PC',os:'Win32',
   // Identity follows the proxy, never the Hong Kong host: no IP-derived guesses.
   isIpCreateTimeZone:false,timeZone:input.timezone,
   isIpCreateLanguage:false,languages:input.locale,isIpCreateDisplayLanguage:false,displayLanguages:input.locale,
   webRTC:'0',
   ...(input.overrides??{}),
  },
 };
}

export class BitBrowserClient{
 constructor(private port:number,private token?:{header:string;value:string},private transport:typeof fetch=fetch){}
 /** R65: every error of a Local API call carries the route it came from (details.route, e.g. '/browser/open'), kept on
  *  the failed job — a later decision (an infrastructure retry) is made from that, never from a message alone. */
 private async post<T=unknown>(path:string,body:unknown,timeoutMs=20000):Promise<T>{
  const route={route:path};
  let response:Response;
  try{
   response=await this.transport(`http://127.0.0.1:${this.port}${path}`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),
    headers:{'content-type':'application/json',...(this.token?{[this.token.header]:this.token.value}:{})},body:JSON.stringify(body)});
  }catch{throw new AppError('bit_unreachable','比特本地 API 无响应（客户端未运行或隧道断开）',502,route);}
  if(!response.ok)throw new AppError('bit_http_error',`比特本地 API HTTP ${response.status}`,502,route);
  const text=await response.text();
  if(text.length>256_000)throw new AppError('bit_contract_mismatch','比特响应过大',400,route);
  let parsed;try{parsed=envelope.parse(JSON.parse(text));}catch{throw new AppError('bit_contract_mismatch','比特响应结构无法识别',400,route);}
  if(!parsed.success)throw new AppError('bit_rejected',`比特拒绝请求：${(parsed.msg??'').slice(0,200)}`,502,route);
  return parsed.data as T;
 }
 async health(){await this.post('/health',{},8000);return true;}
 /** Logged-in check: /browser/list answers success:false ("token 失效") while the client is signed out.
  * Returns only a count; profile names/ids never leave this method. */
 async loginCheck():Promise<{profiles:number|null}>{
  const data=await this.post<any>('/browser/list',{page:0,pageSize:1},15000);
  const total=Number(data?.totalNum??data?.total);
  return {profiles:Number.isFinite(total)?total:Array.isArray(data?.list)?data.list.length:null};
 }
 async createProfile(input:BitProfileInput):Promise<string>{
  const data=await this.post<any>('/browser/update',profilePayload(input));
  const id=String(data?.id??'');if(!/^[a-zA-Z0-9_-]{6,64}$/.test(id))throw new AppError('bit_contract_mismatch','创建环境未返回环境 ID');
  return id;
 }
 async updateProxy(id:string,proxy:BitProxy){await this.post('/browser/proxy/update',{ids:[id],proxyMethod:2,proxyType:proxy.protocol,host:proxy.host,port:String(proxy.port),proxyUserName:proxy.username,proxyPassword:proxy.password});}
 async open(id:string):Promise<BitOpenReceipt>{
  const data=openData.safeParse(await this.post('/browser/open',{id,args:[],queue:true},60000));
  if(!data.success)throw new AppError('bit_contract_mismatch','打开环境未返回 ws 地址',400,{route:'/browser/open'});
  validateCdpEndpoint(data.data.ws);return data.data;
 }
 async close(id:string){await this.post('/browser/close',{id},30000);}
 async remove(id:string){await this.post('/browser/delete',{id},30000);}
 async detail(id:string){return this.post<Record<string,unknown>>('/browser/detail',{id});}
 /** R56: every profile id on this BitBrowser client (paged /browser/list; malformed pages are a contract mismatch). */
 async profileIds(max=2000):Promise<string[]>{
  const out:string[]=[];
  for(let page=0;out.length<max;page++){
   const data=await this.post<any>('/browser/list',{page,pageSize:100},15000);
   if(!data||!Array.isArray(data.list))throw new AppError('bit_contract_mismatch','比特环境列表返回的不是列表');
   for(const r of data.list){const id=String(r?.id??'');if(!/^[a-zA-Z0-9_-]{6,64}$/.test(id))throw new AppError('bit_contract_mismatch','比特环境列表含无效的环境 ID');out.push(id);}
   const total=Number(data.totalNum??data.total);
   if(!data.list.length||(Number.isFinite(total)&&out.length>=total))break;
  }
  return out;
 }
 /**
  * R56: the proxy host/port a profile is configured with (only those two fields leave this method — never the proxy
  * user name or password). null: the profile has no proxy configured. A malformed answer is a contract mismatch.
  */
 async profileProxy(id:string):Promise<{host:string;port:number}|null>{
  const d=await this.detail(id);
  if(!d||typeof d!=='object')throw new AppError('bit_contract_mismatch','比特环境详情返回的不是对象');
  const host=(d as any).host,port=(d as any).port;
  if((host===undefined||host===null||host==='')&&(port===undefined||port===null||port===''))return null;
  const n=Number(port);
  if(typeof host!=='string'||!host.trim()||!Number.isInteger(n)||n<1||n>65535)throw new AppError('bit_contract_mismatch','比特环境详情中的代理地址无法识别');
  return {host:host.trim().toLowerCase(),port:n};
 }
 /** Map of profile id → pid for the profiles currently running. */
 /**
  * R52 strict variant for the close confirmation only: the success data must be a plain object mapping profile ids to
  * valid PIDs (positive integers, or digit strings). null, an array, a missing data field or any other value is a
  * contract mismatch (thrown) — never read as "nothing is running". Returns the ids reported alive.
  */
 async aliveStrict(ids:string[]):Promise<Set<string>>{
  const data=await this.post<unknown>('/browser/pids/alive',{ids});
  if(!data||typeof data!=='object'||Array.isArray(data))throw new AppError('bit_contract_mismatch','比特进程查询返回的不是环境 ID → PID 映射');
  const out=new Set<string>();
  for(const [k,v] of Object.entries(data as Record<string,unknown>)){
   const pid=typeof v==='number'?v:typeof v==='string'&&/^\d{1,10}$/.test(v)?Number(v):NaN;
   if(!Number.isInteger(pid)||pid<=0)throw new AppError('bit_contract_mismatch','比特进程查询返回了无效的 PID');
   out.add(k);
  }
  return out;
 }
 async alive(ids:string[]):Promise<Record<string,number>>{
  const data=await this.post<any>('/browser/pids/alive',{ids});
  return data&&typeof data==='object'?Object.fromEntries(Object.entries(data).filter(([,v])=>typeof v==='number'||typeof v==='string').map(([k,v])=>[k,Number(v)])):{};
 }
 /** Proxy check executed by the BitBrowser client on the host, through the proxy. */
 async checkProxy(proxy:BitProxy):Promise<BitProxyCheck>{
  const data=await this.post<any>('/checkagent',{host:proxy.host,port:String(proxy.port),proxyType:proxy.protocol,proxyUserName:proxy.username,proxyPassword:proxy.password},30000);
  const info=(data?.data&&typeof data.data==='object'?data.data:data)??{};
  const pick=(...keys:string[])=>{for(const k of keys)if(typeof info[k]==='string'&&info[k])return info[k] as string;return null;};
  const code=(pick('countryCode','country_code')??pick('country')??'').toUpperCase();
  return {ip:pick('ip','query'),country:/^[A-Z]{2}$/.test(code)?code:null,timezone:pick('timeZone','timezone'),raw:{}};
 }
}
