// 轮动采集 (user decision 2026-11-12): the listed windows queue up and take turns. At most `concurrency` windows run at
// once; each turn collects for `perWindowMinutes` (counted from the start of the Reels collection, so a warm-up does not eat
// the turn); 3 failed pages in a row end the turn at once (GrowOptions.switchOnFail) and the next window starts; the paging
// has no gap. The whole rotation ends when `totalMinutes` (from the click) or `totalCount` new authors (all turns) is
// reached, or by hand. The record is saved on every tick, so a restart of the API leaves an exact, exportable history.
// 2026-11-17: warm 'fresh' = one separate fresh warm-up turn per window (max 4 h); a global barrier then starts collection.
// Low yield (N pages in a row with fewer than M new authors each) ends a collection turn;
// kind 'warm' = 轮动养号: every turn follows a new batch, watches their videos, then watches Reels for reelsMinutes
// (no background paging); each window gets warmRounds turns, no total time; the rotation ends when all are done.
import {DEFAULT_SEED_RULES} from './locale';
import {WARM_MAX_MINUTES,type GrowOptions,type GrowRunSummary,type GrowStatus} from './runner';

export type RotationOptions={
 kind?:'collect'|'warm';           // 轮动采集 (default) / 轮动养号
 emails:string[];                  // the queue, in this order
 concurrency:number;               // windows at the same time
 perWindowMinutes:number;          // one turn's collection time
 totalCount:number;                // new authors in all turns; 0 = no limit
 totalMinutes:number;              // from the click; 0 = no limit (轮动养号)
 /** fresh = all windows finish a separate fresh warm-up turn (max 4 h) before any collection turns. */
 warm:'first'|'always'|'never'|'fresh';
 lowPages?:number;lowNew?:number;  // low yield: lowPages pages in a row with < lowNew new authors each → next window (0 = off)
 warmRounds?:number;reelsMinutes?:number; // 轮动养号: turns per window, Reels minutes per turn
 countryHour:number;minFollowers:number;maxFollowers:number|null;
};
export type RotationTurn={email:string;name:string;runId:string;mode:'full'|'collect'|'fresh';phase?:'warm'|'collect';country:string;startedAt:string;endedAt:string|null;
 state:string;endReason:string|null;error:string|null;collected:number;firstNo:number;lastNo:number};
export type RotationRecord={id:string;state:'running'|'stopping'|'done'|'stopped'|'interrupted';startedAt:string;endsAt:string|null;endedAt:string|null;
 /** Present on the two-stage fresh rotation; absent on legacy records. */
 phase?:'warm'|'collect';
 batch?:{number:number;total:number};
 endReason:'time'|'count'|'manual'|'no_window'|'interrupted'|'rounds'|null;opts:RotationOptions;collected:number;turns:RotationTurn[];
 excluded:Record<string,string>;log:string[];
 /** no new window is opened before this time: several windows ended on network / proxy failures one after another */
 pausedUntil?:string|null};

/** What the rotation needs from a running window (GrowRunner in production, a fake in tests). */
export type RunnerLike={readonly runId:string;readonly status:GrowStatus;stop(reason?:'manual'|'time'):void;summary():GrowRunSummary};
export type RotationDeps={
 launch(email:string,opts:GrowOptions):Promise<RunnerLike>;   // throws when the window cannot start
 busy(email:string):boolean;                                   // a run (any) is active on this window
 name(email:string):string;
 save(r:RotationRecord):void;
 now():number;
 /** close the window (user decision 2026-11-12: a window that is not collecting is closed; it is opened on its turn) */
 close(email:string):Promise<boolean>;
};

const ACTIVE=['starting','running','stopping'];
const LAUNCH_GAP_MS=20_000;       // windows are opened one by one: opening several browsers at once spikes the Mac
const REST_MS=2*60_000;           // a window that just ended waits at least this long before its next turn
const FAIL_REST_MS=30*60_000;     // after a failed turn (error, network)
const MAX_FAILS=2;                // failed turns in a row → the window leaves this rotation
// real 2026-11-15: the proxy chain (Surge's node) dropped for about 1.5 h; every window failed within minutes of opening and the
// rotation kept reopening them. Network ends of 2+ windows within NET_SPAN_MS pause new turns (5 → 10 → 20 → 30 min) and
// such a turn does not count toward the window's exclusion: it is not the window's fault.
const NET_SPAN_MS=10*60_000;
export const NET_PAUSE_MIN=[5,10,20,30];
const NET_ERROR=/代理不可用|EPROXYDOWN|网络持续|查不到出口 IP|ERR_TUNNEL|ERR_PROXY|ERR_TIMED_OUT|ERR_CONNECTION/;
/** A turn that ended because the network / proxy chain did not answer (not Instagram, not the account). */
export function isNetworkEnd(endReason:string|null,error:string|null){return endReason==='network'||(endReason==='error'&&NET_ERROR.test(error??''));}

export function turnOptions(o:RotationOptions,firstTurn:boolean):GrowOptions{
 const seedRules={...DEFAULT_SEED_RULES,minFollowers:o.minFollowers,maxFollowers:o.maxFollowers};
 if(o.kind==='warm')return {mode:'fresh',stopBy:'minutes',stopValue:o.reelsMinutes??30,gapMin:0,gapMax:0,countryHour:o.countryHour,seedRules,paging:false};
 if(o.warm==='fresh'&&firstTurn)return {mode:'fresh',warmOnly:true,stopBy:'minutes',stopValue:WARM_MAX_MINUTES,gapMin:0,gapMax:0,countryHour:o.countryHour,seedRules,paging:false};
 const mode=o.warm==='always'||(o.warm==='first'&&firstTurn)?'full':'collect';
 const out:GrowOptions={mode,stopBy:'minutes',stopValue:o.perWindowMinutes,gapMin:0,gapMax:0,countryHour:o.countryHour,seedRules,switchOnFail:true};
 if((o.lowPages??0)>0&&(o.lowNew??0)>0)out.lowYield={pages:o.lowPages!,minNew:o.lowNew!};
 return out;
}
export const endReasonText:Record<string,string>={time:'到时间',count:'到数量',paging_failed:'翻页连续失败 3 次',network:'网络/代理不通',low_yield:'连续几页新博主偏少',manual:'手动停止',error:'出错',restricted:'账号受限',needs_human:'待人工确认',interrupted:'服务重启中断',no_window:'没有可用窗口',rounds:'养号轮次完成',warm_done:'养号完成',warm_timeout:'养号满 4 小时'};
const modeText:Record<string,string>={full:'养号 + 采集',collect:'只采集',fresh:'关注新博主 + 采集'};

export class Rotation{
 readonly rec:RotationRecord;
 private live=new Map<string,RunnerLike>();       // email → runner of its current turn
 private lastEnd=new Map<string,{at:number;failed:boolean}>();
 private failsInRow=new Map<string,number>();
 private cursor=0;private lastLaunch=-Infinity;private launching=false;
 private netEnds:{email:string;at:number;counted:boolean}[]=[];private netLevel=0;
 constructor(private deps:RotationDeps,opts:RotationOptions,id=String(deps.now())){
  const t=deps.now();
  this.rec={id,state:'running',startedAt:new Date(t).toISOString(),endsAt:opts.totalMinutes>0?new Date(t+opts.totalMinutes*60_000).toISOString():null,endedAt:null,endReason:null,
   opts,collected:0,turns:[],excluded:{},log:[],...(opts.kind!=='warm'&&opts.warm==='fresh'?{phase:'warm' as const}:{})};
  if(this.warmKind)this.note(`轮动养号开始:${opts.emails.length} 个窗口,同时 ${opts.concurrency} 个,每个 ${opts.warmRounds??1} 轮(每轮关注一批新博主、看视频,再刷 Reels ${opts.reelsMinutes??30} 分钟)`);
  else this.note(`轮动开始:${opts.emails.length} 个窗口,同时 ${opts.concurrency} 个,每个采 ${opts.perWindowMinutes} 分钟,总时长 ${opts.totalMinutes} 分钟${opts.totalCount?`,总数 ${opts.totalCount} 个`:''}${opts.lowPages&&opts.lowNew?`,连续 ${opts.lowPages} 页每页新博主少于 ${opts.lowNew} 个就换下一个`:''}`);
  if(this.stagedWarm)this.note('先按队列轮动养号,每个窗口最多 4 小时;全部养号轮次结束后再轮动采集');
 }
 private get warmKind(){return this.rec.opts.kind==='warm';}
 private get stagedWarm(){return this.rec.opts.kind!=='warm'&&this.rec.opts.warm==='fresh';}
 private warmed(email:string){return this.rec.turns.some(x=>x.email===email&&x.phase==='warm'&&!!x.endedAt&&['warm_done','warm_timeout'].includes(x.endReason??''));}
 /** 轮动养号: turns of this window that finished (Reels time reached). */
 private roundsDone(email:string){return this.rec.turns.filter(x=>x.email===email&&x.endReason==='time').length;}
 private roundsLeft(email:string){return this.warmKind&&this.roundsDone(email)>=(this.rec.opts.warmRounds??1);}
 get active(){return this.rec.state==='running'||this.rec.state==='stopping';}
 private note(m:string){this.rec.log.push(`[${new Date(this.deps.now()).toISOString()}] ${m}`);if(this.rec.log.length>500)this.rec.log.splice(0,this.rec.log.length-500);}
 /** Manual stop: every running turn is stopped; the record ends when they have. */
 stop(){if(this.rec.state!=='running')return;this.rec.state='stopping';this.rec.endReason='manual';this.note('收到停止,停止所有正在跑的窗口');for(const r of this.live.values())r.stop('manual');this.deps.save(this.rec);}
 running(){return [...this.live.keys()];}
 /** One scheduling step (called every few seconds). */
 async tick(){
  if(!this.active)return;
  const t=this.deps.now();
  this.follow(t);
  // 2. the whole rotation's limits
  if(this.rec.state==='running'){
   const why=this.rec.endsAt&&t>=Date.parse(this.rec.endsAt)?'time':this.rec.opts.totalCount&&this.rec.collected>=this.rec.opts.totalCount?'count':null;
   if(why){this.rec.state='stopping';this.rec.endReason=why;this.note(`${endReasonText[why]}(共采 ${this.rec.collected} 个),停止所有窗口`);for(const r of this.live.values())r.stop();this.follow(t);}
  }
  if(this.rec.state==='stopping'){
   if(!this.live.size){this.rec.state=this.rec.endReason==='manual'?'stopped':'done';this.rec.endedAt=new Date(t).toISOString();this.note('轮动结束');}
   this.deps.save(this.rec);return;
  }
  // Do not let a free slot collect while another window is still warming (or waiting for its warm retry).
  if(this.rec.phase==='warm'&&!this.live.size&&!this.launching&&this.rec.opts.emails.every(e=>this.rec.excluded[e]||this.warmed(e))
   &&this.rec.opts.emails.some(e=>!this.rec.excluded[e])){
   this.rec.phase='collect';this.cursor=0;
   this.note('所有可用窗口的养号轮次已结束,按原队列开始轮动采集');
  }
  // 3. fill the free slots, one window per LAUNCH_GAP_MS (not while paused for the network)
  if(this.rec.pausedUntil&&t>=Date.parse(this.rec.pausedUntil)){this.rec.pausedUntil=null;this.note('网络暂停结束,继续开窗口');}
  if(!this.rec.pausedUntil&&this.live.size<this.rec.opts.concurrency&&!this.launching&&t-this.lastLaunch>=LAUNCH_GAP_MS){
   const next=this.pick(t);
   if(next)await this.launch(next,t);
   else if(!this.live.size&&this.rec.opts.emails.every(e=>this.rec.excluded[e])){this.rec.state='done';this.rec.endReason='no_window';this.rec.endedAt=new Date(t).toISOString();this.note('所有窗口都退出了轮动,结束');}
  }
  if(this.warmKind&&this.rec.state==='running'&&!this.live.size&&!this.launching&&this.rec.opts.emails.every(e=>this.rec.excluded[e]||this.roundsLeft(e))
   &&this.rec.opts.emails.some(e=>!this.rec.excluded[e])){
   this.rec.state='done';this.rec.endReason='rounds';this.rec.endedAt=new Date(t).toISOString();this.note('所有窗口的养号轮次都完成了,结束');
  }
  this.deps.save(this.rec);
 }
 /** 1. follow the live turns: numbers, and the end of a turn (rest, exclusion). */
 private follow(t:number){
  for(const [email,r] of [...this.live]){
   const turn=this.rec.turns.find(x=>x.runId===r.runId&&x.email===email);if(!turn)continue;
   const s=r.status;const sum=r.summary();
   turn.collected=s.counts.collectedRun;turn.state=s.state;turn.country=s.country||turn.country;turn.firstNo=sum.firstNo;turn.lastNo=sum.lastNo;
   if(ACTIVE.includes(s.state))continue;
   turn.endedAt=new Date(t).toISOString();turn.endReason=s.endReason??(s.state==='stopped'?'manual':'error');turn.error=s.error;
   this.live.delete(email);
   const net=isNetworkEnd(turn.endReason,turn.error);
   // during a network pause a failed turn is the network's fault, not the window's
   const failed=s.state==='failed'&&!(net&&this.rec.pausedUntil);
   this.lastEnd.set(email,{at:t,failed});
   this.failsInRow.set(email,failed?(this.failsInRow.get(email)??0)+1:net?(this.failsInRow.get(email)??0):0);
   if(!net&&(turn.collected>0||['time','count','low_yield'].includes(turn.endReason)))this.netLevel=0;
   this.note(`${turn.name} 本轮结束:${endReasonText[turn.endReason]??turn.endReason},采 ${turn.collected} 个${turn.error?`(${turn.error})`:''}`);
   if(net)this.netEnd(email,t,failed);
   this.closeLater(email,turn.name);
   if(s.state==='restricted')this.rec.excluded[email]=`账号受限:${s.error??''}`;
   else if((this.failsInRow.get(email)??0)>=MAX_FAILS)this.rec.excluded[email]=`连续 ${MAX_FAILS} 轮出错:${s.error??''}`;
   if(this.rec.excluded[email])this.note(`${turn.name} 退出本次轮动:${this.rec.excluded[email]}`);
  }
  this.rec.collected=this.rec.turns.reduce((a,x)=>a+x.collected,0);
 }
 /** A turn ended on the network: 2+ windows within NET_SPAN_MS → pause new turns; their failures are not counted. */
 private netEnd(email:string,t:number,counted:boolean){
  if(this.rec.pausedUntil)return;
  this.netEnds=this.netEnds.filter(x=>t-x.at<NET_SPAN_MS);this.netEnds.push({email,at:t,counted});
  const who=new Set(this.netEnds.map(x=>x.email));if(who.size<2)return;
  for(const x of this.netEnds){
   if(!x.counted)continue;
   this.failsInRow.set(x.email,Math.max(0,(this.failsInRow.get(x.email)??1)-1));
   const last=this.lastEnd.get(x.email);if(last)last.failed=false;
   if(this.rec.excluded[x.email]&&this.rec.excluded[x.email].startsWith('连续')){delete this.rec.excluded[x.email];this.note(`${this.deps.name(x.email)} 重新回到轮动(之前的失败是网络问题)`);}
  }
  this.netEnds=[];
  const m=NET_PAUSE_MIN[Math.min(this.netLevel++,NET_PAUSE_MIN.length-1)];
  this.rec.pausedUntil=new Date(t+m*60_000).toISOString();
  this.note(`${who.size} 个窗口接连因为网络/代理不通结束,像是本机网络或代理链路出了问题,${m} 分钟内不开新窗口`);
 }
 /** Close a window whose turn ended (in the background; a window started again meanwhile is left open). */
 private closeLater(email:string,name:string){
  void this.deps.close(email).then(ok=>{if(!this.live.has(email))this.note(ok?`${name} 窗口已关闭,等下一轮再打开`:`${name} 关窗口失败,下一轮会重新打开`);},
   e=>this.note(`${name} 关窗口失败:${String(e?.message??e).slice(0,80)}`));
 }
 /** The next window in queue order after the last one started: not excluded, not running anything, rested. */
 private pick(t:number):string|null{
  const list=this.rec.opts.emails;
  for(let i=0;i<list.length;i++){
   const idx=(this.cursor+i)%list.length;const e=list[idx];
   if(this.rec.excluded[e]||this.live.has(e)||this.deps.busy(e)||this.roundsLeft(e))continue;
   if(this.rec.phase==='warm'&&this.warmed(e))continue;
   const last=this.lastEnd.get(e);if(last&&t-last.at<(last.failed?FAIL_REST_MS:REST_MS))continue;
   this.cursor=idx+1;return e;
  }
  return null;
 }
 private async launch(email:string,t:number){
  this.launching=true;this.lastLaunch=t;
  // a window's first turn = its first turn that got going (a turn that failed to start did not warm anything up)
  const first=!this.rec.turns.some(x=>x.email===email&&x.endReason!=='error');
  const opts=turnOptions(this.rec.opts,this.stagedWarm?this.rec.phase==='warm':first);const name=this.deps.name(email);
  try{
   const r=await this.deps.launch(email,opts);
   this.live.set(email,r);
   this.rec.turns.push({email,name,runId:r.runId,mode:opts.mode,...(this.stagedWarm?{phase:this.rec.phase}:{}),country:r.status.country,startedAt:new Date(t).toISOString(),endedAt:null,state:r.status.state,
    endReason:null,error:null,collected:0,firstNo:r.summary().firstNo,lastNo:r.summary().lastNo});
   this.note(`${name} 开始第 ${this.rec.turns.filter(x=>x.email===email).length} 轮(${opts.warmOnly?'养号,最多 4 小时':this.warmKind?`养号,刷 Reels ${opts.stopValue} 分钟`:modeText[opts.mode]})`);
  }catch(e:any){
   const msg=String(e?.message??e).slice(0,200);
   this.lastEnd.set(email,{at:t,failed:true});this.failsInRow.set(email,(this.failsInRow.get(email)??0)+1);
   this.note(`${name} 启动失败:${msg}`);
   if((this.failsInRow.get(email)??0)>=MAX_FAILS){this.rec.excluded[email]=`连续 ${MAX_FAILS} 次启动失败:${msg}`;this.note(`${name} 退出本次轮动`);}
  }finally{this.launching=false;}
 }
}

/** Per-window totals of a rotation (for the counts table / CSV). */
export function rotationTotals(r:RotationRecord){
 const by=new Map<string,{email:string;name:string;country:string;turns:number;collected:number}>();
 for(const t of r.turns){const x=by.get(t.email)??{email:t.email,name:t.name,country:t.country,turns:0,collected:0};x.turns++;x.collected+=t.collected;if(t.country)x.country=t.country;by.set(t.email,x);}
 return r.opts.emails.map(e=>by.get(e)).filter(Boolean) as {email:string;name:string;country:string;turns:number;collected:number}[];
}
