import type {Browser,BrowserContext,Page} from 'playwright';
import {AppError} from '../core/errors';
import type {Tunnel} from './ssh-tunnel';

/**
 * R40 redacted connection lifecycle of one session (times only; no URL, no page content, no host data). Real case
 * 2026-10-19 12:06: "Target page, context or browser has been closed" while BitBrowser, the profile process, its CDP
 * port and the work page itself were still alive on the server (.local-review/r40-server-state.json) — so the closure
 * seen here is not proof that the browser was closed or crashed. The verdict names which signal came FIRST.
 */
export type ConnectionVerdict='ssh_tunnel_down'|'transport_closed'|'context_closed'|'page_crashed'|'page_closed'|'unknown';
export type ConnectionDiag={
 verdict:ConnectionVerdict;
 pageClosedAt:string|null;pageCrashedAt:string|null;contextClosedAt:string|null;browserDisconnectedAt:string|null;
 tunnelDownAt:string|null;tunnelExit:{byUs:boolean;kind:string;code:number|null;signal:string|null;sshError?:string|null}|null;
 pageIsClosed:boolean;browserConnected:boolean|null;tunnelAlive:boolean|null;at:string;
};
/** Ties within this window go to the more fundamental cause (a dropped transport also closes its pages). */
const TIE_MS=1500;
const ORDER:Exclude<ConnectionVerdict,'unknown'>[]=['ssh_tunnel_down','transport_closed','context_closed','page_crashed','page_closed'];

/** Playwright's "target closed" family (never a guard/restriction error). */
export function isTargetClosed(e:unknown){
 return e instanceof Error&&!(e instanceof AppError)&&/Target page, context or browser has been closed|Target closed|Browser has been closed|browser has disconnected|Connection closed/i.test(e.message);
}

export class ConnectionWatch{
 private t:{page?:number;crash?:number;context?:number;browser?:number}={};
 private off:(()=>void)[]=[];
 constructor(private page:Page,context?:BrowserContext|null,private browser?:Browser|null,private tunnel?:Tunnel|null,private now:()=>number=Date.now){
  // Only real event emitters are watched (stand-ins without on/off are simply not observed).
  const on=(target:any,event:string,key:keyof ConnectionWatch['t'])=>{if(typeof target?.on!=='function')return;const fn=()=>{this.t[key]??=this.now();};target.on(event,fn);this.off.push(()=>target.off?.(event,fn));};
  on(page,'close','page');on(page,'crash','crash');
  if(context)on(context,'close','context');
  if(browser)on(browser,'disconnected','browser');
 }
 detach(){for(const f of this.off.splice(0))f();}
 private connected():boolean|null{return typeof this.browser?.isConnected==='function'?this.browser.isConnected():null;}
 /**
  * The diagnosis once the close signals have landed: a dropped CDP connection first closes its pages, and its own
  * "disconnected" event can arrive after the caller already saw the page error — wait (≤ maxMs) for it.
  */
 async settled(maxMs=1000):Promise<ConnectionDiag>{
  // Bounded by iterations (not by the clock: a frozen/test clock must never make this wait forever).
  for(let waited=0;waited<maxMs&&this.t.browser===undefined&&!(this.tunnel?.ended?.()&&!this.tunnel.ended()!.byUs);waited+=100){
   if(this.connected()===false)break;
   await new Promise(r=>setTimeout(r,100));
  }
  return this.diag();
 }
 diag():ConnectionDiag{
  if(this.connected()===false)this.t.browser??=this.now();
  const end=this.tunnel?.ended?.()??null,tunnelDown=end&&!end.byUs?end.at:undefined;
  const times:Record<Exclude<ConnectionVerdict,'unknown'>,number|undefined>={ssh_tunnel_down:tunnelDown,transport_closed:this.t.browser,context_closed:this.t.context,page_crashed:this.t.crash,page_closed:this.t.page};
  const seen=ORDER.filter(k=>times[k]!==undefined);
  const first=seen.length?Math.min(...seen.map(k=>times[k]!)):null;
  const verdict:ConnectionVerdict=first===null?'unknown':ORDER.find(k=>times[k]!==undefined&&times[k]!-first<=TIE_MS)!;
  const iso=(n?:number)=>n===undefined?null:new Date(n).toISOString();
  return {verdict,pageClosedAt:iso(this.t.page),pageCrashedAt:iso(this.t.crash),contextClosedAt:iso(this.t.context),browserDisconnectedAt:iso(this.t.browser),
   tunnelDownAt:iso(tunnelDown),tunnelExit:end?{byUs:end.byUs,kind:end.kind,code:end.code,signal:end.signal,sshError:end.sshError??null}:null,
   pageIsClosed:typeof this.page?.isClosed==='function'?this.page.isClosed():false,browserConnected:this.connected(),tunnelAlive:typeof this.tunnel?.alive==='function'?this.tunnel.alive():null,at:new Date(this.now()).toISOString()};
 }
}

/** Error code of a closed target: a lost transport (SSH tunnel / CDP connection) vs the page/context itself. */
export const closedCode=(d:ConnectionDiag|null)=>d&&(d.verdict==='ssh_tunnel_down'||d.verdict==='transport_closed')?'transport_closed':'browser_target_closed';
const LABEL:Record<ConnectionVerdict,string>={ssh_tunnel_down:'SSH 隧道先断开',transport_closed:'CDP 连接先断开（浏览器进程未必关闭）',context_closed:'浏览器上下文关闭',page_crashed:'页面崩溃',page_closed:'工作页被关闭（连接仍在）',unknown:'未观察到关闭信号'};
export const describeClosed=(d:ConnectionDiag|null)=>LABEL[d?.verdict??'unknown'];

/** A Playwright target-closed error → explicit AppError with the redacted diagnosis (not a restriction). */
export function closedTargetError(d:ConnectionDiag|null,extra:{message?:string;details?:Record<string,unknown>}={}){
 return new AppError(closedCode(d),extra.message??`浏览器页面或连接中途关闭：${describeClosed(d)}；不是账号限制，未自动重试`,502,{connection:d,...extra.details});
}
