import {AppError} from '../core/errors';

// Narrow startup-target guard (R73: on by default; CDP_STARTUP_TARGET_GUARD=false disables it).
// Observed 2026-10-18 on BitBrowser 7.1.5: a launch tab with targetInfo.url="" whose frame url is ":" (title
// "Untitled") never initialises, and Playwright connectOverCDP waits on it until timeout. Closing that one tab by
// hand made connectOverCDP succeed immediately. This guard closes ONLY such stuck tabs, over raw CDP, before
// Playwright attaches. Anything with a real URL (about:blank, chrome://, http(s), extensions, devtools) is untouched.

export type CdpTarget={targetId:string;type:string;url:string;title?:string;attached?:boolean};
export interface CdpSession{send<T=any>(method:string,params?:Record<string,unknown>):Promise<T>;close():void}
export type PreflightOptions={settleMs?:number;maxClose?:number;sleep?:(ms:number)=>Promise<void>};
export type PreflightReport={closed:number;created:number;summary:TargetSummary};
export type TargetSummary={pages:number;emptyOrColon:number;aboutBlank:number;web:number;extension:number;other:number;nonPage:number};

/** Strict predicate: a page target whose URL is exactly "" or ":". */
export const isStuckStartupPage=(t:CdpTarget)=>t.type==='page'&&(t.url===''||t.url===':');

/** Counts by category only (no URLs, titles or ids) for redacted diagnostics. */
export function summarizeTargets(targets:CdpTarget[]):TargetSummary{
 const s:TargetSummary={pages:0,emptyOrColon:0,aboutBlank:0,web:0,extension:0,other:0,nonPage:0};
 for(const t of targets){
  if(t.type!=='page'){s.nonPage++;continue;}
  s.pages++;
  if(t.url===''||t.url===':')s.emptyOrColon++;
  else if(t.url==='about:blank')s.aboutBlank++;
  else if(/^https?:\/\//.test(t.url))s.web++;
  else if(/^chrome-extension:\/\//.test(t.url))s.extension++;
  else s.other++;
 }
 return s;
}

/**
 * Close page targets that stay at url "" / ":" across two observations settleMs apart. Never closes the last page:
 * an about:blank page is created first. More than maxClose stuck pages (or a failed create) closes nothing and
 * throws cdp_startup_target_unstable for a human to look at.
 */
export async function sanitizeStartupTargets(cdp:CdpSession,options:PreflightOptions={}):Promise<PreflightReport>{
 const settleMs=options.settleMs??1500,maxClose=options.maxClose??3,sleep=options.sleep??(ms=>new Promise(r=>setTimeout(r,ms)));
 const read=async()=>((await cdp.send<{targetInfos:CdpTarget[]}>('Target.getTargets')).targetInfos??[]);
 const first=await read();
 const suspects=new Set(first.filter(isStuckStartupPage).map(t=>t.targetId));
 if(!suspects.size)return {closed:0,created:0,summary:summarizeTargets(first)};
 await sleep(settleMs);
 const second=await read();
 // Still stuck after settling (a tab that was merely navigating has a real URL by now).
 const stuck=second.filter(t=>isStuckStartupPage(t)&&suspects.has(t.targetId));
 const summary=summarizeTargets(second);
 if(!stuck.length)return {closed:0,created:0,summary};
 if(stuck.length>maxClose)throw new AppError('cdp_startup_target_unstable',`启动时有 ${stuck.length} 个卡住的空白页，超过保护上限，未关闭任何页面`,502,{summary});
 let created=0;
 const otherPages=second.filter(t=>t.type==='page'&&!stuck.some(s=>s.targetId===t.targetId));
 if(!otherPages.length){
  try{await cdp.send('Target.createTarget',{url:'about:blank'});created=1;}
  catch{throw new AppError('cdp_startup_target_unstable','无法新建 about:blank 以替换卡住的启动页，未关闭任何页面',502,{summary});}
 }
 let closed=0;
 for(const t of stuck){
  const r=await cdp.send<{success?:boolean}>('Target.closeTarget',{targetId:t.targetId}).catch(()=>null);
  if(r?.success!==false&&r!==null)closed++;
 }
 return {closed,created,summary};
}

/** Minimal raw CDP client over the (tunnelled) browser WebSocket, using Node's global WebSocket. */
export async function openCdpSession(wsUrl:string,timeoutMs=10000):Promise<CdpSession>{
 const ws=new WebSocket(wsUrl);
 await new Promise<void>((resolve,reject)=>{
  const t=setTimeout(()=>{ws.close();reject(new AppError('cdp_unavailable','CDP WebSocket 握手超时',502));},timeoutMs);
  ws.addEventListener('open',()=>{clearTimeout(t);resolve();},{once:true});
  ws.addEventListener('error',()=>{clearTimeout(t);reject(new AppError('cdp_unavailable','CDP WebSocket 连接失败',502));},{once:true});
 });
 let id=0;const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:unknown)=>void;timer:NodeJS.Timeout}>();
 ws.addEventListener('message',ev=>{
  let msg:any;try{msg=JSON.parse(String(ev.data));}catch{return;}
  const p=typeof msg.id==='number'?pending.get(msg.id):undefined;if(!p)return;
  pending.delete(msg.id);clearTimeout(p.timer);
  if(msg.error)p.reject(new AppError('cdp_command_failed',`CDP 命令失败：${String(msg.error.message??'').slice(0,120)}`,502));else p.resolve(msg.result??{});
 });
 return {
  send:(method,params={})=>new Promise((resolve,reject)=>{
   const msgId=++id;const timer=setTimeout(()=>{pending.delete(msgId);reject(new AppError('cdp_command_timeout',`CDP 命令超时：${method}`,502));},timeoutMs);
   pending.set(msgId,{resolve,reject,timer});ws.send(JSON.stringify({id:msgId,method,params}));
  }),
  close:()=>{for(const p of pending.values())clearTimeout(p.timer);pending.clear();try{ws.close();}catch{/* already closed */}},
 };
}

/** Default preflight wiring: open, sanitize, always close the raw session. */
export async function runStartupPreflight(wsUrl:string,options:PreflightOptions={}){
 const cdp=await openCdpSession(wsUrl);
 try{return await sanitizeStartupTargets(cdp,options);}finally{cdp.close();}
}

/** Best-effort redacted target counts for a failed connect (never throws). */
export async function describeTargetsForError(wsUrl:string):Promise<TargetSummary|null>{
 try{const cdp=await openCdpSession(wsUrl,5000);try{return summarizeTargets(((await cdp.send<{targetInfos:CdpTarget[]}>('Target.getTargets')).targetInfos)??[]);}finally{cdp.close();}}
 catch{return null;}
}
