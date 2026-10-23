import type {Browser,BrowserContext,Page} from 'playwright';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {BitBrowserClient,forwardedCdp,validateCdpEndpoint,type BitOpenReceipt} from './bitbrowser-client';
import {openSshTunnel,type SshHost,type Tunnel,type TunnelFactory} from './ssh-tunnel';
import type {PreflightReport,TargetSummary} from './cdp-preflight';

export type HostRef=SshHost&{id:string;bitApiPort:number;bitToken?:{header:string;value:string};maxOpen:number};
export type BrowserHandle={hostId:string;profileId:string;browser:Browser;context:BrowserContext;page:Page;release:()=>void;tunnel?:Tunnel};

type Entry={profileId:string;browser:Browser;context:BrowserContext;page:Page;tunnel:Tunnel;busy:boolean;lastUsed:number};
type HostState={api?:{tunnel:Tunnel;client:BitBrowserClient};entries:Map<string,Entry>;opening:Map<string,Promise<Entry>>};

export type CloudPcDeps={
 tunnel:TunnelFactory;
 connect:(ws:string)=>Promise<Browser>;
 bit?:(port:number,token?:{header:string;value:string})=>BitBrowserClient;
 /** Called before each real /browser/open; throws when the host's daily open quota is used up. */
 countOpen:(hostId:string)=>Promise<void>;
 /** All profile ids bound on the host (so profiles left open by a previous process count toward max_open). */
 profilesOnHost?:(hostId:string)=>Promise<string[]>;
 /** R60: profiles kept open for manual inspection (training handoff) — never closed by evict(). */
 protectedProfiles?:(hostId:string)=>Promise<string[]>;
 /** Optional narrow startup-tab guard run on the forwarded ws before Playwright attaches (CDP_STARTUP_TARGET_GUARD). */
 preflight?:(ws:string)=>Promise<PreflightReport>;
 /** Best-effort redacted target counts attached to a failed connect. */
 describeTargets?:(ws:string)=>Promise<TargetSummary|null>;
};

/**
 * R77 (real 2026-10-21/22: BitBrowser answered /browser/open with "打开窗口失败，请尝试降低接口请求频率重试" when several
 * runs opened windows within seconds, and right after a profile was created): opens on one host are serialised with a
 * minimum gap, and THAT rejection (route /browser/open, a request-frequency message) is retried after a back-off. No
 * window was opened by a rejected call; any other error is raised at once.
 */
export const OPEN_PACING={gapMs:4000,backoffMs:[10_000,20_000,40_000]};
const OPEN_THROTTLED=/降低接口请求频率|请求频率|频繁|too many|too frequent|rate limit/i;
export function isOpenThrottled(e:unknown){return e instanceof AppError&&e.code==='bit_rejected'&&(e.details as any)?.route==='/browser/open'&&OPEN_THROTTLED.test(e.message);}
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const isInstagram=(url:string)=>{try{return new URL(url).hostname==='www.instagram.com';}catch{return false;}};

/**
 * One SSH API tunnel per host, one CDP tunnel + one CDP connection per open profile.
 * Profiles stay open between sessions (free plan: 50 opens/day). We never call browser.close() on a
 * CDP connection — closing a profile is always BitBrowser /browser/close.
 */
export class CloudPcClient{
 private hosts=new Map<string,HostState>();
 /** R77: per host, the tail of the open queue and when the last open was sent. */
 private openQueue=new Map<string,{tail:Promise<unknown>;last:number}>();
 private async openPaced(hostId:string,bit:BitBrowserClient,profileId:string):Promise<BitOpenReceipt>{
  const q=this.openQueue.get(hostId)??{tail:Promise.resolve(),last:0};this.openQueue.set(hostId,q);
  const run=async()=>{
   for(let attempt=0;;attempt++){
    const wait=q.last+OPEN_PACING.gapMs-Date.now();if(wait>0)await sleep(wait);
    q.last=Date.now();
    try{return await bit.open(profileId);}
    catch(e){
     if(!isOpenThrottled(e)||attempt>=OPEN_PACING.backoffMs.length)throw e;
     log.warn('bit_open_throttled',{hostId,attempt:attempt+1,backoffMs:OPEN_PACING.backoffMs[attempt]});
     await sleep(OPEN_PACING.backoffMs[attempt]);
    }
   }
  };
  const mine=q.tail.then(run,run);q.tail=mine.catch(()=>{});
  return mine;
 }
 constructor(private deps:CloudPcDeps){}
 private state(hostId:string){let s=this.hosts.get(hostId);if(!s){s={entries:new Map(),opening:new Map()};this.hosts.set(hostId,s);}return s;}

 async api(host:HostRef):Promise<BitBrowserClient>{
  const s=this.state(host.id);
  if(s.api&&s.api.tunnel.alive())return s.api.client;
  s.api?.tunnel.close();
  const tunnel=await this.deps.tunnel(host,host.bitApiPort);
  const client=(this.deps.bit??((port,token)=>new BitBrowserClient(port,token)))(tunnel.localPort,host.bitToken);
  s.api={tunnel,client};return client;
 }

 /** Exclusive handle on a profile's work page. Reuses an open, healthy connection when possible. */
 async acquire(host:HostRef,profileId:string):Promise<BrowserHandle>{
  const s=this.state(host.id);
  let entry=s.entries.get(profileId);
  if(entry&&(!entry.browser.isConnected()||!entry.tunnel.alive()||entry.page.isClosed())){this.drop(s,entry);entry=undefined;}
  if(entry?.busy)throw new AppError('profile_busy','该环境正在执行其他任务',409);
  if(!entry){
   let pending=s.opening.get(profileId);
   if(!pending){pending=this.connectProfile(host,profileId).finally(()=>s.opening.delete(profileId));s.opening.set(profileId,pending);}
   entry=await pending;s.entries.set(profileId,entry);
  }
  entry.busy=true;entry.lastUsed=Date.now();
  const e=entry;
  return {hostId:host.id,profileId,browser:e.browser,context:e.context,page:e.page,tunnel:e.tunnel,release:()=>{e.busy=false;e.lastUsed=Date.now();}};
 }

 private async connectProfile(host:HostRef,profileId:string):Promise<Entry>{
  const bit=await this.api(host);
  // Whether the profile is already running decides who may close it on failure. An unknown answer must never be
  // treated as "not running" (that would close a user's open profile on a failed connect): stop here instead.
  let running:Record<string,number>;
  try{running=await bit.alive([profileId]);}
  catch{throw new AppError('bit_status_unknown','无法确认环境是否已在运行，未打开也未关闭任何环境',502);}
  const openedHere=!running[profileId];
  if(openedHere){
   // A stale binding (window deleted in the client) must not evict other windows, spend the open quota or lead to a
   // new environment: confirm the window exists first. A refused detail is "missing" only while the client is
   // demonstrably signed in (a signed-out client refuses every call).
   try{await bit.detail(profileId);}
   catch(e){
    if(e instanceof AppError&&e.code==='bit_rejected'){
     const signedIn=await bit.loginCheck().then(()=>true,()=>false);
     if(signedIn)throw new AppError('bit_profile_missing','账号绑定的比特窗口不存在（可能已在客户端删除）：未打开、未新建环境、未关闭其他窗口；请人工核对账号与窗口绑定',409);
    }
    throw e;
   }
   await this.evict(host,1);await this.deps.countOpen(host.id);
  }
  // On an already running profile, /browser/open returns the existing DevTools endpoint.
  const receipt=await this.openPaced(host.id,bit,profileId);
  let tunnel:Tunnel|undefined;
  try{
   const {remotePort}=validateCdpEndpoint(receipt.ws);
   tunnel=await this.deps.tunnel(host,remotePort);
   const ws=forwardedCdp(receipt.ws,tunnel.localPort);
   if(this.deps.preflight){
    const report=await this.deps.preflight(ws);
    if(report.closed||report.created)log.warn('cdp_startup_targets_cleaned',{hostId:host.id,profileId,closed:report.closed,created:report.created,summary:report.summary});
   }
   let browser:Browser;
   try{browser=await this.deps.connect(ws);}
   catch{
    const summary=await this.deps.describeTargets?.(ws).catch(()=>null)??null;
    throw new AppError('cdp_connect_timeout','CDP 连接失败或超时',502,summary?{targets:summary}:undefined);
   }
   const contexts=browser.contexts();
   if(contexts.length!==1)throw new AppError('ambiguous_browser_context','环境内浏览器上下文数量异常');
   const context=contexts[0];
   const pages=context.pages();
   // One work page: keep the first Instagram tab (or a blank one), close duplicate Instagram tabs.
   const ig=pages.filter(p=>isInstagram(p.url()));
   for(const extra of ig.slice(1))await extra.close().catch(()=>{});
   const page=ig[0]??pages.find(p=>p.url()==='about:blank')??await context.newPage();
   log.info('profile_connected',{hostId:host.id,profileId,reused:!openedHere});
   return {profileId,browser,context,page,tunnel,busy:false,lastUsed:Date.now()};
  }catch(e){
   tunnel?.close();
   // Do not leak a profile this call opened; never close one that was already running before (reused).
   if(openedHere)await bit.close(profileId).then(()=>log.warn('profile_closed_after_connect_failure',{hostId:host.id,profileId}),()=>log.warn('profile_close_after_failure_failed',{hostId:host.id,profileId}));
   throw e;
  }
 }

 /** Close least-recently-used idle profiles so that `room` more can open within max_open. */
 async evict(host:HostRef,room:number){
  const bit=await this.api(host),s=this.state(host.id);
  const ids=[...new Set([...s.entries.keys(),...(await this.deps.profilesOnHost?.(host.id).catch(()=>[])??[])])];
  const running=ids.length?await bit.alive(ids).catch(()=>({} as Record<string,number>)):{};
  const openCount=Object.keys(running).length;
  let excess=openCount+room-host.maxOpen;if(excess<=0)return;
  // R60: a window handed off for manual inspection is not idle — never closed here (unknown answer → treat all as kept).
  const kept=new Set(this.deps.protectedProfiles?await this.deps.protectedProfiles(host.id).catch(()=>ids):[]);
  // Running but not connected in this process (e.g. after a restart) are idle by definition: close those first.
  const orphans=Object.keys(running).filter(id=>!s.entries.has(id)&&!kept.has(id));
  for(const id of orphans){if(excess<=0)break;await bit.close(id).catch(()=>{});excess--;}
  const idle=[...s.entries.values()].filter(e=>!e.busy&&!kept.has(e.profileId)).sort((a,b)=>a.lastUsed-b.lastUsed);
  for(const e of idle){if(excess<=0)break;await this.closeProfile(host,e.profileId);excess--;}
  if(excess>0)throw new AppError('host_capacity','宿主同时打开的环境已达上限且都在执行任务',409);
 }

 async closeProfile(host:HostRef,profileId:string){
  const s=this.state(host.id),entry=s.entries.get(profileId);
  if(entry?.busy)throw new AppError('profile_busy','环境正在执行任务，不能关闭',409);
  if(entry)this.drop(s,entry);
  await (await this.api(host)).close(profileId);
 }

 /** R56: ids of the profiles on this host configured with this proxy host:port (credentials are never read here). */
 async profilesWithProxy(host:HostRef,endpoint:{host:string;port:number}):Promise<string[]>{
  const bit=await this.api(host),want=endpoint.host.trim().toLowerCase(),out:string[]=[];
  for(const id of await bit.profileIds()){const p=await bit.profileProxy(id);if(p&&p.host===want&&p.port===endpoint.port)out.push(id);}
  return out;
 }
 /** R52: whether BitBrowser still reports a process for this profile (throws when the query fails or is malformed). */
 async profileRunning(host:HostRef,profileId:string):Promise<boolean>{
  // Strict: a malformed answer throws (bit_contract_mismatch) → the caller treats it as unknown, never as closed.
  return (await (await this.api(host)).aliveStrict([profileId])).has(profileId);
 }

 private drop(s:HostState,entry:Entry){entry.tunnel.close();s.entries.delete(entry.profileId);}

 shutdown(){for(const s of this.hosts.values()){for(const e of s.entries.values())e.tunnel.close();s.api?.tunnel.close();}this.hosts.clear();}
}

export const defaultTunnelFactory:TunnelFactory=(host,remotePort)=>openSshTunnel(host,remotePort);
