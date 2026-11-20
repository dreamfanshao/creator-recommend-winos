// The local fingerprint-browser engine (OMGgrow / CloakBrowser) that owns the user's windows.
// Only the window list (without any proxy credential), open-with-endpoint and the endpoint are used.
import {readFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {AppError} from '../core/errors';

const ENGINE_URL=process.env.GROW_ENGINE_URL??'http://127.0.0.1:50327';
const TOKEN_FILE=process.env.GROW_ENGINE_TOKEN_FILE??'/Users/jike/Developer/omggrow/omggrow-ai-browser-v1.0.13/engine/data/cloak-api-token';

/** A window as shown to the admin page: never any proxy host, port, user or password. */
export type GrowWindow={email:string;seq:number|null;name:string;isOpen:boolean;isBusy:boolean;locale:string;timezone:string;lastEgressCountry:string;proxyRegion:string;hasProxyHost:boolean};

function token(){
 try{return readFileSync(TOKEN_FILE,'utf8').trim();}
 catch{throw new AppError('engine_token_missing','读不到浏览器引擎的令牌文件(GROW_ENGINE_TOKEN_FILE)',500);}
}

async function call<T>(path:string,init:RequestInit={},timeoutMs=90_000):Promise<{status:number;json:T|null}>{
 const c=new AbortController();const t=setTimeout(()=>c.abort(),timeoutMs);
 try{
  const r=await fetch(ENGINE_URL+path,{...init,signal:c.signal,headers:{Authorization:'Bearer '+token(),...(init.body?{'content-type':'application/json'}:{}),...(init.headers??{})}});
  let json:T|null=null;try{json=await r.json() as T;}catch{/* empty */}
  return {status:r.status,json};
 }catch(e){
  if(e instanceof AppError)throw e;
  throw new AppError('engine_unreachable',`连不上浏览器引擎 ${ENGINE_URL}`,502);
 }finally{clearTimeout(t);}
}

const s=(v:unknown)=>typeof v==='string'?v:'';
export function toWindow(p:any):GrowWindow{
 const proxy=p?.proxy&&typeof p.proxy==='object'?p.proxy:{};
 return {email:s(p?.email),seq:Number.isFinite(Number(p?.seq))&&p?.seq!==null?Number(p.seq):null,name:s(p?.name),isOpen:!!p?.isOpen,isBusy:!!p?.isBusy,
  locale:s(p?.persona?.locale),timezone:s(p?.persona?.timezone),lastEgressCountry:s(p?.lastEgressCountry),proxyRegion:s(proxy.region),hasProxyHost:!!s(proxy.host)};
}

export async function listWindows():Promise<GrowWindow[]>{
 const r=await call<any[]>('/v1/profiles',{},20_000);
 if(r.status!==200||!Array.isArray(r.json))throw new AppError('engine_error',`浏览器引擎返回 HTTP ${r.status}`,502);
 return r.json.map(toWindow).filter(w=>w.email).sort((a,b)=>(a.seq??1e9)-(b.seq??1e9));
}

export async function browserCapacity(){
 const r=await call<{maxOpen:number;maxInFlight:number;availableSlots:number;inFlight:number;busy:string[]}>('/v1/status',{},20_000);
 const d=r.json;
 if(r.status!==200||!d||![d.maxOpen,d.maxInFlight,d.availableSlots,d.inFlight].every(Number.isInteger)||!Array.isArray(d.busy)){
  throw new AppError('engine_error','无法读取浏览器窗口容量',502);
 }
 return d;
}

export async function closeIdleWindow(email:string){
 const capacity=await browserCapacity();
 if(capacity.busy.includes(email))return false;
 return closeWindow(email);
}

/**
 * The CDP endpoint of a window. Not open → open it with an exposed endpoint. Open without an endpoint (opened from the
 * desktop client) → close and reopen it with one: the profile directory (login, cookies) is kept by the engine.
 */
/** Close a window through the engine (the profile — login, cookies — is kept). 轮动: a window is closed between its turns. */
export async function closeWindow(email:string):Promise<boolean>{
 const r=await call(`/v1/profiles/${encodeURIComponent(email)}/close`,{method:'POST',body:'{}'},60_000);
 return r.status===200||r.status===201||r.status===204||r.status===404;
}
export async function windowEndpoint(email:string):Promise<string>{
 const e=encodeURIComponent(email);
 let r=await call<any>(`/v1/profiles/${e}/endpoint`,{},20_000);
 if(r.status===200&&s(r.json?.browserWSEndpoint))return r.json.browserWSEndpoint;
 if(r.status===409){
  await call(`/v1/profiles/${e}/close`,{method:'POST',body:'{}'},60_000);
  await new Promise(res=>setTimeout(res,3000));
 }else if(r.status!==404)throw new AppError('engine_error',`取窗口连接失败 HTTP ${r.status}`,502);
 const o=await call<any>(`/v1/profiles/${e}/open`,{method:'POST',body:JSON.stringify({exposeEndpoint:true})},180_000);
 // the engine's own check before opening (「代理失败不打开浏览器」): its proxy chain did not answer → the caller may retry
 if(o.status===409&&s(o.json?.code)==='EPROXYDOWN')throw new AppError('engine_proxy_down',`打开窗口失败:${s(o.json?.error)||'代理不可用'}`,502);
 if(o.status!==200&&o.status!==201)throw new AppError('engine_open_failed',`打开窗口失败:${s(o.json?.error)||'HTTP '+o.status}`,502);
 if(s(o.json?.browserWSEndpoint))return o.json.browserWSEndpoint;
 r=await call<any>(`/v1/profiles/${e}/endpoint`,{},20_000);
 if(r.status===200&&s(r.json?.browserWSEndpoint))return r.json.browserWSEndpoint;
 throw new AppError('engine_no_endpoint','窗口已打开但没有可连接的地址',502);
}

const run=(cmd:string,args:string[])=>new Promise<string>((res,rej)=>execFile(cmd,args,{timeout:10_000},(e,out)=>e?rej(e):res(String(out))));
/**
 * Hide a window's browser app on macOS (like ⌘H), found by its CDP port. Real 2026-11-16: CloakBrowser starts Chromium
 * with --start-maximized and CDP Browser.setWindowBounds {windowState:'minimized'} is silently ignored (state stays
 * "maximized"), so the windows stayed in front. Hiding the app (tested on a throw-away profile) leaves the page
 * "visible" — document.visibilityState, requestAnimationFrame at 60/s, video playing — and gives focus back to the
 * user's app. A new tab un-hides it, so callers hide again on every new page. Each window is its own Chromium process,
 * so only this window is hidden. Returns false (never throws) when it could not.
 */
export async function hideBrowserApp(wsEndpoint:string):Promise<boolean>{
 if(process.platform!=='darwin')return false;
 try{
  const port=new URL(wsEndpoint).port;if(!/^\d+$/.test(port))return false;
  const pid=(await run('/usr/sbin/lsof',['-t','-nP',`-iTCP:${port}`,'-sTCP:LISTEN'])).trim().split('\n')[0];
  if(!/^\d+$/.test(pid))return false;
  const out=await run('/usr/bin/osascript',['-l','JavaScript','-e',`ObjC.import("AppKit");const a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});if(a.isNil())"none";else{a.hide;delay(0.3);""+a.isHidden}`]);
  return out.trim()==='true';
 }catch{return false;}
}
