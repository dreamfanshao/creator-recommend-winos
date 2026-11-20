// One window's grow run (user design 2026-11-10):
//  first run : unfollow everyone → follow 2 bloggers of the window's country per niche (9 niches, 100k–10M followers,
//              no brand/official accounts) → each: watch 3 videos fully + save → each: one recommended blogger of the
//              same country, 3 videos + save (no recommendations on this account → 3 more of the followed blogger)
//  later runs: each followed blogger → one recommended blogger, 1 video + save (fallback: the followed blogger's own)
//  then      : Reels page — the front watches only the window's country and saves one in every 3–5 of those (random;
//              user decision 2026-11-10: no hourly / daily save caps, so saving never stops late in a run), the page's own feed request
//              pages on in the background and every author is recorded (id + username; no country lookup).
//  fresh     : (2026-11-13) like the first run but WITHOUT unfollowing: follow a new batch of bloggers by niche (none
//              chosen before), watch 3 of each + save, one recommended blogger each × 3; then Reels as above
// Stop: by minutes or by count of new authors, or the admin page's stop button. Any challenge / checkpoint / suspended /
// action-blocked signal ends the run at once. The window stays minimized the whole time.
import {appendFileSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium,type Browser,type Page} from 'playwright';
import {sleep} from '../core/util';
import {Human,isPreClickAbort} from '../instagram/human';
import type {Locator} from 'playwright';
import {requestApiPage} from '../instagram/api-collect-page';
import {restrictionFromText,restrictionFromUrl,surfaceText} from '../instagram/restriction';
import {closeIdleWindow,windowEndpoint,hideBrowserApp} from './engine';
import {BRAND_CATEGORY,DEFAULT_SEED_RULES,GROW_COUNTRIES,LOCALES,isOfficial,UI,judgeCountryName,judgeText,localeForIp,memberOf,seedFollowerRejectReason,seedRejectReason,type GrowLocale,type SeedRules} from './locale';
import {countryOf,egressCountry,followingList,infoById,profileByUsername,searchAccounts,toSeedProfile,viewerId,type FullProfile} from './page-api';
import {DIALOG_SCAN,agreeButton,classifyDialog,dismissButton,metaAdAction,tickRow,type DialogScan} from './dialogs';
import {profileFollowControl} from './follow-controls';

export type GrowOptions={
 mode:'full'|'collect'|'fresh';    // full = 养号(首次/后续) + 采集; collect = 只采集; fresh = 关注一批新博主 + 看视频 + 采集
 stopBy:'minutes'|'count';stopValue:number;
 gapMin:number;gapMax:number;      // 后台翻页间隔(秒)
 countryHour:number;               // 「关于此账户」每小时最多查几次
 seedRules:SeedRules;
 /** 轮动 (user decision 2026-11-12): 3 failed pages in a row end this run at once (the rotation moves to the next window)
  *  instead of pausing the paging for 30 → 240 min. */
 switchOnFail?:boolean;
 /** false = the Reels phase only watches (no background paging; the page's own feed is still recorded). 轮动养号. */
 paging?:boolean;
 /** A separate fresh warm-up turn: no Reels collection, at most four hours including connection/setup. */
 warmOnly?:boolean;
 /** 轮动 (user decision 2026-11-13): `pages` successful pages in a row with fewer than `minNew` new authors each end the run. */
 lowYield?:{pages:number;minNew:number};
};
export const DEFAULT_OPTIONS:GrowOptions={mode:'full',stopBy:'count',stopValue:25000,gapMin:1,gapMax:2,countryHour:40,seedRules:DEFAULT_SEED_RULES};

/** seeds[].round: the batch a blogger was followed in (none = the first warm-up); fresh = a new batch still being done. */
export type GrowState={firstDone:boolean;seeds:{username:string;pk:string;niche:string;country?:string;seedSlotCountry?:string;round?:number;followers?:number|null}[];seedRound?:number;
 fresh?:{round:number;picks?:Record<string,string[]>;recDone:string[]};regionNiches?:Record<string,string[]>;firstRecDone?:string[];watched:Record<string,string[]>;usedRecommended:string[];cursor:string|null;saves:number[];countryCalls:number[]};
/** One run in the window's history (runs.jsonl). Collection numbers firstNo..lastNo were added by this run. */
export type GrowRunSummary={id:string;startedAt:string;collectStartedAt:string|null;endedAt:string|null;state:string;error:string|null;
 mode:string|null;stopBy:string|null;stopValue:number|null;country:string;counts:Partial<GrowStatus['counts']>;firstNo:number;lastNo:number;endReason?:string|null;warmOnly?:boolean};
export type GrowStatus={email:string;name:string;state:'starting'|'running'|'stopping'|'stopped'|'failed'|'restricted';phase:string;
 country:string;startedAt:string;collectStartedAt:string|null;endsAt:string|null;error:string|null;warnings:string[];
 counts:{unfollowed:number;followed:number;watched:number;saves:number;pages:number;collectedRun:number;collectedTotal:number;countryCalls:number;country429:number;frontReels:number;frontTarget:number};
 /** why the run ended: time / count reached, paging failed 3 times (switchOnFail), stopped by hand, or an error */
 endReason:'time'|'count'|'paging_failed'|'network'|'low_yield'|'manual'|'error'|'restricted'|'needs_human'|'warm_done'|'warm_timeout'|null;
 recent:string[]};

class StopSignal extends Error{constructor(){super('stopped');}}
class Restricted extends Error{constructor(public code:string){super(code);}}
/** Something on the page a person has to look at (an unknown pop-up, controls that cannot be clicked again and again). */
class NeedsHuman extends Error{}

const IG='https://www.instagram.com';
const META_ACCOUNT_CENTER='https://accountscenter.instagram.com';
const pageOrigin=(url:string)=>URL.canParse(url)?new URL(url).origin:'';
const FOLLOW_CONTROLS=new RegExp(`${UI.follow.source}|${UI.following.source}`,'iu');
/** The running run's summary, rewritten every 30 s; the API turns a left-over one into a history row after a restart. */
export const LIVE_RUN='live-run.json';
export const WARM_MAX_MINUTES=240;
const rnd=(a:number,b:number)=>Math.round(a+Math.random()*(b-a));
/** Waits (s) between retries when the network / proxy is down: 12 minutes in all (user decision 2026-11-13: was 5). */
export const NET_RETRY_S=[30,60,90,120,180,240];
const NET_RETRY_MIN=Math.round(NET_RETRY_S.reduce((a,b)=>a+b,0)/60);
/** The engine refused to open the window because its proxy check failed: waits (s) before trying again. */
const OPEN_RETRY_S=[30,60];
/** 轮动: a page that failed for the network (not Instagram) is retried after these waits (s); one more failure ends the turn. */
export const PAGE_NET_RETRY_S=[20,60,120];
const NET_PAGE_FAIL=/^(timeout|api_timeout|api_network_error)$/;
const now=()=>new Date().toISOString();
type AuthorVerdict={v:1|0|null;by:string;languageAware?:true};

export class GrowRunner{
 readonly status:GrowStatus;
 private stopFlag=false;
 private warmDeadline:number|null=null;
 private browser:Browser|null=null;
 private page!:Page;
 private human!:Human;
 private loc!:GrowLocale;
 private st:GrowState;
 private collected=new Map<string,{no:number;pk:string;username:string}>();
 private authors=new Map<string,AuthorVerdict>();
 private lastCountryAt=0;private countryPausedUntil=0;
 readonly runId=String(Date.now());private firstNo=1;private endedAt:string|null=null;
 constructor(readonly email:string,name:string,readonly opts:GrowOptions,private dir:string){
  mkdirSync(dir,{recursive:true});
  this.st=this.loadState();
  for(const l of this.readLines('collected.jsonl')){try{const d=JSON.parse(l);if(d?.pk&&!this.collected.has(d.pk))this.collected.set(d.pk,d);}catch{/* skip */}}
  for(const l of this.readLines('authors.jsonl')){try{const d=JSON.parse(l);if(d?.pk)this.authors.set(d.pk,{v:d.v,by:d.by,languageAware:d.languageAware===true?true:undefined});}catch{/* skip */}}
  this.firstNo=this.collected.size+1;
  this.status={email,name,state:'starting',phase:'连接窗口',country:'',startedAt:now(),collectStartedAt:null,endsAt:null,error:null,warnings:[],
   counts:{unfollowed:0,followed:0,watched:0,saves:0,pages:0,collectedRun:0,collectedTotal:this.collected.size,countryCalls:0,country429:0,frontReels:0,frontTarget:0},endReason:null,recent:[]};
 }

 // ---------- files ----------
 private readLines(f:string){const p=join(this.dir,f);return existsSync(p)?readFileSync(p,'utf8').split('\n').filter(Boolean):[];}
 private loadState():GrowState{
  const p=join(this.dir,'state.json');
  const base:GrowState={firstDone:false,seeds:[],watched:{},usedRecommended:[],cursor:null,saves:[],countryCalls:[]};
  try{return existsSync(p)?{...base,...JSON.parse(readFileSync(p,'utf8'))}:base;}catch{return base;}
 }
 private saveState(){writeFileSync(join(this.dir,'state.json'),JSON.stringify(this.st));}
 /** This run as a history row (live while running). */
 summary():GrowRunSummary{
  const o=this.opts;
  return {id:this.runId,startedAt:this.status.startedAt,collectStartedAt:this.status.collectStartedAt,endedAt:this.endedAt,state:this.status.state,error:this.status.error,
   mode:o.mode,stopBy:o.stopBy,stopValue:o.stopValue,country:this.status.country,counts:{...this.status.counts},firstNo:this.firstNo,lastNo:this.collected.size,endReason:this.status.endReason,
   ...(o.warmOnly?{warmOnly:true}:{})};
 }
 private log(msg:string){
  const line=`[${now()}] ${msg}`;
  this.status.recent.push(line);if(this.status.recent.length>200)this.status.recent.splice(0,this.status.recent.length-200);
  try{appendFileSync(join(this.dir,'run.log'),line+'\n');}catch{/* ignore */}
 }
 private phase(p:string){this.status.phase=p;this.log('== '+p);this.writeLive(true);}
 private liveAt=0;
 private writeLive(force=false){
  if(!force&&Date.now()-this.liveAt<30_000)return;this.liveAt=Date.now();
  try{writeFileSync(join(this.dir,LIVE_RUN),JSON.stringify(this.summary()));}catch{/* next time */}
 }

 // ---------- control ----------
 private interruptedTab=false;
 private closeAfterStop=false;
 stopAndClose(){
  if(this.status.state!=='starting'&&this.status.state!=='running'&&this.status.state!=='stopping')return;
  this.closeAfterStop=true;
  this.stop('manual');
 }
 stop(reason?:'manual'|'time'){
  if(this.status.state!=='running'&&this.status.state!=='starting')return;
  this.stopFlag=true;this.status.endReason??=reason??'manual';this.status.state='stopping';
  this.log(reason==='time'?'达到时间上限，结束本轮':'收到停止');
  if(reason){
   this.interruptedTab=true;
   void this.page?.close({runBeforeUnload:false}).catch(()=>{});
  }
 }
 private async closeStoppedWindow(){
  this.phase('关闭窗口');
  for(const delay of [0,1000,2000]){
   if(delay)await sleep(delay);
   if(await closeIdleWindow(this.email).catch(()=>false)){
    this.log('窗口已关闭');
    return;
   }
  }
  const warning='关窗失败，请在浏览器引擎中关闭窗口';
  this.status.warnings.push(warning);
  this.log(warning);
 }
 private stopWarmAtLimit(){
  if(this.stopFlag)return;
  this.stopFlag=true;this.status.endReason='warm_timeout';this.status.state='stopping';
  this.log('养号达到 4 小时上限,结束本轮');
  // Interrupt an in-flight browser operation too; otherwise an unresponsive evaluate could hold the slot indefinitely.
  // Only close this run's work tab. Rotation closes the profile after the run has finished saving its state.
  void this.page?.close({runBeforeUnload:false}).catch(()=>{});
 }
 private checkStop(){
  if(this.warmDeadline!==null&&Date.now()>=this.warmDeadline)this.stopWarmAtLimit();
  if(this.stopFlag)throw new StopSignal();
 }
 private async wait(ms:number){const end=Date.now()+ms;while(Date.now()<end){this.checkStop();await sleep(Math.min(1000,end-Date.now()));}}
 /** Keep the window out of the way: hide its browser app (see hideBrowserApp). Best effort; logged at most 3 times. */
 private hideFails=0;private ws='';
 private async minimizeWindow(){
  if(!this.ws)return;
  if(!await hideBrowserApp(this.ws)&&this.hideFails++<3)this.log('隐藏窗口失败(不影响运行)');
 }
 private async guard(readText=true){
  this.checkStop();
  const u=restrictionFromUrl(this.page.url());if(u)throw new Restricted(u);
  if(readText&&this.page.url().startsWith(IG)){
   const code=restrictionFromText(await surfaceText(this.page));
   if(code&&code!=='rate_limited'&&code!=='please_wait')throw new Restricted(code);
   if(code){this.log(`页面提示「稍后再试」类信息(${code}),暂停 10 分钟`);await this.wait(10*60_000);}
  }
  const origin=pageOrigin(this.page.url());
  if(origin===IG||origin===META_ACCOUNT_CENTER)await this.handleDialogs();
 }
 /**
  * Open a page. A network failure (proxy drop: real 2026-11-10 on 日本环境 1, net::ERR_TUNNEL_CONNECTION_FAILED made 11
  * bloggers be skipped within 0.1 s) waits NET_RETRY_S (30 s … 4 min, 12 min in all) and retries; still down → the run stops.
  */
 /** Set while the work page is navigating (and for a short while after), so the background paging can tell its own
  *  reload from a real failure. */
 private loadingUntil=0;
 private async goto(url:string){
  this.loadingUntil=Date.now()+600_000;
  try{await this.gotoInner(url);}finally{this.loadingUntil=Date.now()+20_000;}
 }
 private async gotoInner(url:string){
  for(let i=0;;i++){
   this.checkStop();
   const err=await this.page.goto(url,{waitUntil:'domcontentloaded',timeout:45_000}).then(()=>null,e=>String(e?.message??e).split('\n')[0]);
   if(!err||!/net::ERR_|Timeout/i.test(err)){if(err)this.log('打开页面失败 '+err);break;}
   if(i>=NET_RETRY_S.length)throw new Error(`网络持续打不开 Instagram(约 ${NET_RETRY_MIN} 分钟):${err}`);
   const s=NET_RETRY_S[i];this.log(`打开页面失败(网络),${s} 秒后重试:${err}`);await this.wait(s*1000);
  }
  await this.wait(rnd(2500,4500));await this.guard();
 }
 /** profileByUsername, retried like goto when the failure looks like the network / page, not the account. */
 private async profile(username:string,o:{minVideos?:number;maxPages?:number}={}){
  for(let i=0;;i++){
   const r=await profileByUsername(this.page,username,o);
   if(r.p||!r.net||i>=NET_RETRY_S.length)return r;
   const s=NET_RETRY_S[i];this.log(`读 @${username} 主页失败(${String(r.err).slice(0,60)}),像是网络问题,${s} 秒后重试`);await this.wait(s*1000);
   if(!this.page.url().startsWith(IG)||/tokens_missing|context/i.test(r.err??''))await this.goto(IG+'/');
  }
 }

 // ---------- pop-ups (see dialogs.ts) ----------
 private dialogsSeen=new Set<string>();
 private noPlay=0;private noPlayRests=0;
 private noteDialog(d:DialogScan,kind:string){
  const key=kind+':'+d.text.slice(0,80);if(this.dialogsSeen.has(key))return;this.dialogsSeen.add(key);
  try{appendFileSync(join(this.dir,'dialogs.log'),JSON.stringify({at:now(),url:this.page.url(),kind,...d})+'\n');}catch{/* ignore */}
 }
 private scanDialog(){return this.page.evaluate(DIALOG_SCAN).catch(()=>null) as Promise<DialogScan|null>;}
 /** Handle known pop-ups. Returns what is on top afterwards: none / ours / unknown (with its first line). */
 private async handleDialogs():Promise<{kind:'none'|'ours'|'unknown';title?:string}>{
  const adActions=new Set<string>();
  for(let step=0;step<6;step++){
   const url=this.page.url(),origin=pageOrigin(url);
   if(origin!==IG&&origin!==META_ACCOUNT_CENTER){
    if(adActions.size)throw new NeedsHuman('Meta 广告偏好流程未返回 Instagram，请人工确认');
    return {kind:'none'};
   }
   const restriction=restrictionFromUrl(url);if(restriction)throw new Restricted(restriction);
   const d=await this.scanDialog();
   if(!d){
    if(origin===META_ACCOUNT_CENTER&&adActions.size){
     await this.page.goto(IG+'/',{waitUntil:'domcontentloaded',timeout:30_000});
     continue;
    }
    if(adActions.size){
     const nav=this.page.locator('a[href^="/reels"],a[href^="/explore"],a[href^="/direct"]');
     const ready=await nav.first().waitFor({state:'visible',timeout:6000}).then(()=>true,()=>false);
     if(!ready)throw new NeedsHuman('Meta 广告偏好流程后未确认返回 Instagram，请人工确认');
    }
    return {kind:'none'};
   }
   const kind=classifyDialog(d.text);const title=d.text.split('\n')[0].slice(0,60);
   if(kind==='meta-ads'){
    const action=metaAdAction(d);
    const key=action&&action.stage+':'+action.label;
    if(!action||!key||adActions.has(key))throw new NeedsHuman('Meta 广告偏好流程需要人工确认');
    this.checkStop();
    try{await this.human.click(this.page.locator(action.selector));}
    catch{this.checkStop();throw new NeedsHuman('Meta 广告偏好控件无法点击，请人工确认');}
    adActions.add(key);
    this.log('已处理 Meta 广告偏好步骤：'+action.label);
    await this.wait(rnd(2000,3500));
    continue;
   }
   if(origin===META_ACCOUNT_CENTER){
    if(adActions.size)throw new NeedsHuman('Meta 广告偏好出现新步骤，请人工确认');
    return {kind:'none'};
   }
   if(kind==='ours')return {kind};
   this.noteDialog(d,kind);
   if(kind==='unknown'){
    if(adActions.size)throw new NeedsHuman('Meta 广告偏好出现新步骤，请人工确认');
    return {kind,title};
   }
   if(kind==='consent'){
    const ticks=d.rows.filter(r=>tickRow(r.text,r.checked));
    for(const r of ticks){await this.human.click(this.page.locator(`[data-grow-dlg="c${r.i}"]`)).catch(()=>{});await this.wait(rnd(600,1200));}
    const bi=agreeButton(d.btns.map(b=>b.text));
    if(bi<0)return {kind:'unknown',title};
    await this.human.click(this.page.locator(`[data-grow-dlg="b${d.btns[bi].i}"]`)).catch(()=>{});
    this.log(`自动处理条款弹窗「${title}」:勾选必选项 ${ticks.length} 个(可选项不勾),点「${d.btns[bi].text}」`);
   }else{
    const bi=dismissButton(d.btns.map(b=>b.text));
    if(bi<0)return {kind:'unknown',title};
    await this.human.click(this.page.locator(`[data-grow-dlg="b${d.btns[bi].i}"]`)).catch(()=>{});
    this.log(`关掉弹窗「${title}」:点「${d.btns[bi].text}」`);
   }
   await this.wait(rnd(2000,3500));
  }
  const d=await this.scanDialog();
  if(d&&classifyDialog(d.text)==='meta-ads')throw new NeedsHuman('Meta 广告偏好流程尚未完成，请人工确认');
  return d?{kind:'unknown',title:d.text.split('\n')[0].slice(0,60)}:{kind:'none'};
 }

 // ---------- limits ----------
 private inLast(ts:number[],ms:number){const t=Date.now();return ts.filter(x=>t-x<ms).length;}
 private countryReady(){
  this.st.countryCalls=this.st.countryCalls.filter(x=>Date.now()-x<3600_000);
  return Date.now()>=this.countryPausedUntil&&Date.now()-this.lastCountryAt>=20_000&&this.st.countryCalls.length<this.opts.countryHour;
 }
 /** "About this account" with spacing (≥20 s), hourly cap and a 30-minute pause after a 429. */
 private async country(pk:string,waitForSlot:boolean):Promise<1|0|null|'skip'>{
  if(!this.countryReady()){
   if(!waitForSlot)return 'skip';
   while(!this.countryReady())await this.wait(5000);
  }
  const r=await this.countryRaw(pk);
  return r===undefined?'skip':judgeCountryName(this.loc,r);
 }
 /** One "About this account" call (caller checked countryReady): the country name, null = not shared, undefined = failed. */
 private async countryRaw(pk:string):Promise<string|null|undefined>{
  this.lastCountryAt=Date.now();this.st.countryCalls.push(Date.now());this.status.counts.countryCalls++;
  const r=await countryOf(this.page,pk);
  if(r.status===429||/429/.test(r.err??'')){this.status.counts.country429++;this.countryPausedUntil=Date.now()+30*60_000;this.log('「关于此账户」接口 429,暂停 30 分钟');return undefined;}
  if(r.err){this.log('查国家失败 '+String(r.err).slice(0,80));return undefined;}
  return r.country??null;
 }
 /** A language match can fill a regional seed slot even when the profile does not identify a country. */
 private async regionSeed(p:{pk:string;fullName:string;bio:string}):Promise<{v:1|0|null;member:{code:string;name:string}|null}>{
  const text=`${p.fullName} ${p.bio}`;
  const v=judgeText(this.loc,text,true);
  if(v!==null)return {v,member:memberOf(this.loc,{text})};
  while(!this.countryReady())await this.wait(5000);
  const name=await this.countryRaw(p.pk);
  return {v:judgeCountryName(this.loc,name),member:memberOf(this.loc,{text,countryName:name})};
 }

 // ---------- main ----------
 async run(){
  let warmTimer:NodeJS.Timeout|undefined;
  if(this.opts.warmOnly){
   this.warmDeadline=Date.parse(this.status.startedAt)+WARM_MAX_MINUTES*60_000;
   this.status.endsAt=new Date(this.warmDeadline).toISOString();
   warmTimer=setTimeout(()=>this.stopWarmAtLimit(),Math.max(0,this.warmDeadline-Date.now()));warmTimer.unref?.();
  }
  try{
   await this.connect();
   this.checkStop();
   this.status.state='running';
   if(this.opts.mode==='full'){
    if(!this.st.firstDone){await this.firstWarm();this.st.firstDone=true;this.saveState();}
    else await this.laterWarm();
   }else if(this.opts.mode==='fresh')await this.freshWarm();
   this.checkStop();
   if(this.opts.warmOnly){this.status.endReason='warm_done';this.log('新博主和推荐博主养号流程完成,结束本轮');}
   else await this.collect();
  }catch(e:any){
   if(this.status.endReason==='warm_timeout'&&!(e instanceof Restricted)){/* deadline closed the work tab */}
   else if(e instanceof NeedsHuman){this.status.state='failed';this.status.endReason='needs_human';this.status.error=e.message;this.log('!!! '+e.message);}
   else if(e instanceof Restricted){this.status.state='restricted';this.status.error=`出现账号限制或验证：${e.code}`;this.log('!!! '+this.status.error);}
   else if(!(e instanceof StopSignal)&&!this.interruptedTab){this.status.state='failed';this.status.error=String(e?.message??e).split('\n')[0].slice(0,300);this.log('出错: '+this.status.error);}
  }finally{
   if(warmTimer)clearTimeout(warmTimer);
   this.stopFlag=true;
   try{this.saveState();}catch(e){
    this.status.error??='保存窗口进度失败';
    this.log('保存窗口进度失败 '+String(e instanceof Error?e.name:e).slice(0,80));
   }
   if(this.onResponse)this.page?.off('response',this.onResponse);
   if(this.closeAfterStop)await this.closeStoppedWindow();
   if(this.status.state!=='restricted'&&this.status.state!=='failed')this.status.state=this.status.error?'failed':'stopped';
   if(this.status.state==='restricted')this.status.endReason='restricted';
   else if(this.status.state==='failed'&&this.status.endReason!=='needs_human')this.status.endReason='error';
   this.log(this.status.state==='stopped'?'已结束':'结束状态 '+this.status.state);
   this.endedAt=now();
   try{appendFileSync(join(this.dir,'runs.jsonl'),JSON.stringify(this.summary())+'\n');rmSync(join(this.dir,LIVE_RUN),{force:true});}catch(e:any){this.log('写运行记录失败 '+String(e?.message??e));}
   // Never browser.close(): over CDP that could close the user's real window. The connection is just dropped.
   this.browser=null;
  }
 }

 private async connect(){
  // real 2026-11-15: the engine's proxy check before opening timed out (读响应超时) on a blip of the proxy chain → retry twice
  let ws='';
  for(let i=0;;i++){
   this.checkStop();
   try{ws=await windowEndpoint(this.email);break;}
   catch(e:any){
    if(e?.code!=='engine_proxy_down'||i>=OPEN_RETRY_S.length)throw e;
    const s=OPEN_RETRY_S[i];this.log(`${String(e.message).slice(0,80)},${s} 秒后重试`);await this.wait(s*1000);
   }
  }
  this.checkStop();
  this.ws=ws;
  this.browser=await chromium.connectOverCDP(ws,{timeout:60_000});
  this.browser.on('disconnected',()=>{if(this.status.state==='running'||this.status.state==='starting'){this.log('浏览器连接断开');this.stopFlag=true;this.status.error='浏览器连接断开';}});
  const ctx=this.browser.contexts()[0];if(!ctx)throw new Error('窗口里没有浏览器上下文');
  this.page=ctx.pages().find(p=>p.url().includes('instagram.com'))??ctx.pages()[0]??await ctx.newPage();
  this.checkStop();
  ctx.on('page',()=>{void this.minimizeWindow();});   // a new tab (the IP lookup tab) brings the app back to the front
  // Minimize before anything else: the window is visible from the moment the engine opens it, and the egress check
  // below (a new tab + ipinfo) can take up to NET_RETRY_MIN minutes on a slow proxy — the window used to stay in
  // front all that time, and the rotation reopens a window every turn (user 2026-11-15: 窗口一直弹出来,影响工作).
  await this.minimizeWindow();
  this.phase('环境检查');
  // real 2026-11-11 (新加坡环境 1): both lookups timed out once on a slow proxy and the run failed at once; retry like goto
  let eg=await egressCountry(this.page);
  for(let i=0;!eg&&i<NET_RETRY_S.length;i++){const s=NET_RETRY_S[i];this.log(`查出口 IP 国家失败(网络),${s} 秒后重试`);await this.wait(s*1000);eg=await egressCountry(this.page);}
  if(!eg)throw new Error(`查不到出口 IP 的国家(网络持续不通,约 ${NET_RETRY_MIN} 分钟)`);
  this.status.country=eg.country;
  const loc=localeForIp(eg.country);
  if(!loc)throw new Error(`出口国家是 ${eg.country},目前支持:${GROW_COUNTRIES.map(c=>c==='ARAB'?`阿拉伯语国家(${LOCALES.ARAB.members!.map(m=>m.code).join('/')})`:`${LOCALES[c].name}(${c})`).join('、')}`);
  this.loc=loc;
  if(loc.code!==eg.country)this.log(`出口 ${eg.country} 属于「${loc.name}」,按整个地区找博主、刷内容`);
  if(!this.loc.tz.some(z=>eg.timezone.startsWith(z)))this.status.warnings.push(`时区 ${eg.timezone} 和 IP 国家不一致(应为 ${this.loc.tz[0]}${this.loc.tz.length>1?' 等':''})`);
  if(!this.loc.browserLangs.some(l=>eg.language.toLowerCase().startsWith(l)))this.status.warnings.push(`浏览器语言 ${eg.language} 和 IP 国家不一致(应为 ${this.loc.browserLangs.join(' / ')})`);
  this.log(`出口 ${eg.country},时区 ${eg.timezone},语言 ${eg.language}${this.status.warnings.length?' | '+this.status.warnings.join(';'):''}`);
  await this.minimizeWindow();   // the ipinfo tab was opened in a new tab; make sure the window is down again
  this.human=new Human(this.page);
  if(!this.page.url().startsWith(IG))await this.goto(IG+'/');
  await this.guard();
  if(!await viewerId(this.page))throw new Error('这个窗口还没登录 Instagram,请先手动登录');
  const ui=String(await this.page.evaluate(()=>document.documentElement.lang).catch(()=>'')).toLowerCase();
  this.log(`Instagram 界面语言 ${ui||'未知'}`);
 }

 // ---------- profile controls ----------
 private async header(username:string){
  const heading=this.page.locator('h1,h2,[role=heading]',{hasText:new RegExp(`^${username.replace(/[.]/g,'\\.')}$`,'i')});
  const named=this.page.locator('header:visible').filter({has:heading});
  if(await named.count()===1)return named;

  const profile=await this.page.evaluate(()=>location.pathname).catch(()=>'');
  if(profile.replace(/\/$/,'').toLowerCase()!=='/'+username.toLowerCase())return null;
  const prefix='/'+username.toLowerCase();
  const links=(suffix:string)=>this.page.locator(`a[href="${prefix}/${suffix}/" i],a[href="${prefix}/${suffix}" i]`);
  const scoped=(selector:string)=>this.page.locator(selector).filter({has:links('followers')}).filter({has:links('following')});
  const header=scoped('header:visible');
  if(await header.count()===1)return header;
  const section=scoped(':is(main,[role="main"]) section:visible');
  return await section.count()===1?section:null;
 }
 /**
  * Wait until the profile header shows its follow or following button. Real 2026-11-11 (阿联酋环境 1, ar UI, slow
  * proxy): the header and name were there, but the 「متابعة」 button rendered seconds later, and 3 profiles in a row
  * were logged as 「找不到按钮」.
  * Real 2026-11-13 (5 windows, Mac swap 11/12 GB): 日本环境 1 waited 30–45 s per profile and 3 in a row had no button
  * yet → the turn stopped, though the page was fine once loaded. Wait ~40 s; then reload the profile once (headerReady).
  */
 private async waitHeaderButtons<T>(find:()=>Promise<T|null>){
  for(let i=0;i<26;i++){
   const control=await find();
   if(control)return control;
   await this.wait(1500);
  }
  return null;
 }
 /** The follow / following button is there, after one reload of the profile if the first ~40 s showed none. */
 private async headerReady<T>(username:string,find:()=>Promise<T|null>){
  const control=await this.waitHeaderButtons(find);
  if(control)return control;
  this.log(`@${username} 主页 40 秒还没出现关注按钮,刷新再等一次`);
  await this.goto(`${IG}/${username}/`);
  const afterReload=await this.waitHeaderButtons(find);
  if(!afterReload)this.log(`@${username} 刷新后还是没有匹配到关注按钮,当时页面:${await this.pageSnap()}`);
  return afterReload;
 }
 /**
  * One line describing what the page shows, for the log when a control / the player never appeared. Real 2026-11-13/14:
  * runs of 「没出现播放器」 and one 「连续 3 个账号都没点到关注」 (印尼环境 1) cleared by themselves, and nothing recorded what the
  * page looked like.
  */
 private async pageSnap():Promise<string>{
  const s:any=await Promise.race([this.page.evaluate(()=>{
   const vs=[...document.querySelectorAll('video')].map(v=>{const r=v.getBoundingClientRect();return `${Math.round(r.width)}x${Math.round(r.height)}`;});
   return {path:location.pathname,title:document.title,language:document.documentElement.lang,vs,headers:document.querySelectorAll('header').length,dialogs:document.querySelectorAll('[role="dialog"]').length,
    text:(document.body?.innerText||'').replace(/\s+/g,' ').trim().slice(0,160)};
  }).catch(e=>({err:String(e?.message??e).split('\n')[0].slice(0,80)})),sleep(10_000).then(()=>({err:'页面 10 秒没响应'}))]);
  if(s.err)return `读不到(${s.err})`;
  return `${s.path} · 界面语言 ${s.language||'未知'} · 标题「${s.title}」 · 视频 ${s.vs.length?s.vs.join(','):'0'} · header ${s.headers} · 弹窗 ${s.dialogs} · 文字「${s.text||'空'}」`;
 }
 private async headerButton(username:string,name:RegExp){
  const header=await this.header(username);
  return header?this.actionButton(header,name):null;
 }
 private async actionButton(scope:Locator,name:RegExp){
  const named=scope.getByRole('button',{name}).filter({visible:true});
  const count=await named.count();
  if(count===1)return named;
  if(count>1)return null;
  const text=scope.locator('button:visible,[role="button"]:visible').filter({hasText:name});
  return await text.count()===1?text:null;
 }
 /**
  * A human click that tolerates a page still settling: when the pointer path detects the target moved / re-rendered
  * BEFORE the press (Human's pre-click aborts: nothing was clicked), wait and re-find the control, up to 3 tries; then skip
  * this one control. Any other error still ends the run. (Real 2026-11-10, 日本环境 1: the 2nd unfollow aborted with
  * "移动鼠标期间页面布局变化" while the profile was still loading, which used to fail the whole run.)
  */
 private async tryClick(find:()=>Promise<Locator|null>,what:string):Promise<boolean>{
  for(let i=0;i<3;i++){
   this.checkStop();
   const loc=await find();if(!loc){this.log(`${what}:找不到按钮`);return false;}
   try{await this.human.click(loc);return true;}
   catch(e){
    if(!isPreClickAbort(e)||this.page.isClosed())throw e;
    if(e.code==='page_obstructed'){
     // something covers the page: a known pop-up is handled; an unknown one needs a person (real 2026-11-10, 韩国环境 3)
     const d=await this.handleDialogs();
     if(d.kind==='unknown')throw new NeedsHuman(`窗口里有弹窗挡住了操作,需要手动处理:「${d.title}」(内容已记在 dialogs.log)`);
    }
    this.log(`${what}:页面还在变化(${e.code}),稍后重新找按钮`);await this.wait(rnd(1500,3000));
   }
  }
  this.log(`${what}:3 次都没点到,跳过`);return false;
 }
 /** 'ok' done and confirmed · 'unconfirmed' clicked, result not seen · 'missed' nothing was clicked */
 private async unfollow(username:string):Promise<'ok'|'unconfirmed'|'missed'>{
  await this.goto(`${IG}/${username}/`);
  await this.headerReady(username,()=>this.headerButton(username,FOLLOW_CONTROLS));
  if(!await this.tryClick(()=>this.headerButton(username,UI.following),`@${username} 已关注按钮`))return 'missed';
  await this.wait(rnd(1200,2200));
  const item=()=>this.actionButton(this.page.locator('[role="dialog"],[aria-modal="true"]'),UI.unfollow);
  if(!await item()){await this.page.keyboard.press('Escape').catch(()=>{});this.log(`@${username} 没出现「取消关注」,跳过`);return 'missed';}
  if(!await this.tryClick(item,`@${username} 取消关注`)){await this.page.keyboard.press('Escape').catch(()=>{});return 'missed';}
  await this.wait(rnd(1500,2500));
  const ok=!!await this.headerButton(username,UI.follow);
  this.log(`取消关注 @${username} ${ok?'✓':'(未确认)'}`);
  return ok?'ok':'unconfirmed';
 }
 private async follow(username:string):Promise<'ok'|'already'|'unconfirmed'|'missed'>{
  const find=()=>profileFollowControl(this.page,username);
  const already=()=>{this.log(`@${username} 已经关注过，跳过`);return 'already' as const;};
  await this.goto(`${IG}/${username}/`);
  const control=await this.headerReady(username,find);
  if(control?.kind==='already')return already();
  if(!control){this.log(`@${username} 关注按钮:找不到按钮`);return 'missed';}
  const clicked=await this.tryClick(async()=>{
   const next=await find();
   return next?.kind==='follow'?next.button:null;
  },`@${username} 关注按钮`);
  if(!clicked)return (await find())?.kind==='already'?already():'missed';
  await this.wait(rnd(2000,3500));
  const ok=(await find())?.kind==='already';
  this.log(`关注 @${username} ${ok?'✓':'(未确认)'}`);
  return ok?'ok':'unconfirmed';
 }
 /**
  * Three accounts in a row where nothing could be clicked = something is wrong with the page. Real 2026-11-13 22:35–22:40
  * (印尼环境 1, 5 windows): 3 profiles in a row never showed the button even after a reload, and the turn stopped; the same 3
  * followed fine on the next turn. So the first time: rest 5 min, back to the home page, go on; a second run of 3 → stop.
  */
 private missedInRow=0;private missRested=false;
 private async countMiss(r:string,what:string){
  if(r!=='missed'){this.missedInRow=0;this.missRested=false;return;}
  if(++this.missedInRow<3)return;
  if(this.missRested)throw new NeedsHuman(`连续 3 个账号都没点到「${what}」按钮(歇过 5 分钟也一样),已停止,请打开窗口看一下页面`);
  this.missRested=true;this.missedInRow=0;
  this.log(`连续 3 个账号都没点到「${what}」按钮,歇 5 分钟、回首页后再试`);
  await this.wait(300_000);await this.goto(IG+'/');
 }
 /**
  * Follow every chosen blogger this account does not follow yet (the following list is the truth). Runs in the first
  * warm-up and at the start of every later run, so a follow step that failed (韩国环境 3, 2026-11-10: a consent pop-up
  * covered the page, 0 of 18 followed) is made up next time. Waits 1–3 min only after a real click.
  */
 private async ensureFollows(){
  const viewer=await viewerId(this.page);
  const {users,status}=await followingList(this.page,viewer,300);
  if(status!==200){this.log(`读关注列表失败(HTTP ${status}),这次不补关注`);return;}
  const have=new Set(users.map(u=>u.username.toLowerCase()));
  const todo=this.st.seeds.filter(s=>!have.has(s.username.toLowerCase()));
  if(!todo.length){this.log(`关注博主 ${this.st.seeds.length} 个都已关注`);return;}
  this.log(`要关注 ${todo.length} 个(共 ${this.st.seeds.length} 个关注博主)`);
  for(const s of todo){
   if(s.followers==null){
    const profile=(await this.profile(s.username)).p;
    if(profile?.followers!=null){s.followers=profile.followers;this.saveState();}
    if(profile?.followedByViewer){
     this.log(`@${s.username} 已经关注过，跳过`);
     await this.countMiss('already','关注');
     continue;
    }
   }
   const rejected=seedFollowerRejectReason(s.followers,this.opts.seedRules);
   if(rejected){this.log(`跳过关注 @${s.username}: ${rejected}`);continue;}
   const r=await this.follow(s.username);
   if(r==='ok')this.status.counts.followed++;
   await this.countMiss(r,'关注');
   if(r==='already')continue;
   if(r==='ok'||r==='unconfirmed')await this.wait(rnd(60_000,180_000));
   else await this.wait(rnd(3000,6000));
  }
 }

 // ---------- videos ----------
 private async watchCurrent(capSec=90):Promise<number>{
  const t0=Date.now();
  for(;;){
   this.checkStop();
   // real 2026-11-11/12 (Mac swapping, 5 windows): one evaluate hung for hours and the log said 「看了 17900s」; cap each read
   const v:any=await Promise.race([this.page.evaluate(()=>{
    const vs=[...document.querySelectorAll('video')] as HTMLVideoElement[];
    const cur=vs.map(v=>({v,r:v.getBoundingClientRect()})).filter(x=>x.r.width>50&&x.r.height>50).sort((a,b)=>Math.abs(a.r.top)-Math.abs(b.r.top))[0]?.v;
    if(!cur)return null;if(cur.paused)cur.play().catch(()=>{});return {d:cur.duration,t:cur.currentTime,ended:cur.ended};
   }).catch(()=>null),sleep(15_000).then(()=>null)]);
   const el=(Date.now()-t0)/1000;
   // real 2026-11-12 (阿联酋环境 1, slow proxy): 18 of its videos were 「看了 0s 没播放」 after a 10-s wait; give the player 20 s
   if(!v){if(el>20)return 0;await sleep(1000);continue;}
   const minWatch=isFinite(v.d)&&v.d>0?Math.min(v.d-1,capSec):8;
   if(el>capSec||(isFinite(v.d)&&el>v.d+8)||(el>=minWatch&&(v.ended||(isFinite(v.d)&&v.t>=v.d-0.4))))return Math.round(el);
   await sleep(1000);
  }
 }
 /** Save the current video (the one save control of its container; svg aria-label in the interface language). No caps. */
 private async saveCurrent():Promise<string>{
  // no function declarations inside evaluate: the dev runner (tsx/esbuild keepNames) would inject an undefined __name
  const marked=await this.markSave();
  if(marked!=='ok')return marked==='already'?'已收藏过':'没找到收藏按钮';
  const clicked=await this.tryClick(async()=>await this.markSave()==='ok'?this.page.locator('[data-grow-save="1"]').first():null,'收藏按钮');
  if(!clicked)return '没点到收藏';
  this.st.saves=[...this.st.saves.filter(x=>Date.now()-x<86400_000),Date.now()];this.status.counts.saves++;this.saveState();
  await this.wait(rnd(800,1500));
  return '收藏';
 }
 private async markSave():Promise<string>{
  const normalize=(label:string)=>label.normalize('NFC').trim().toLowerCase();
  const marked=await this.page.evaluate(([save,saved])=>{
   const saveNames=new Set(save);
   const savedNames=new Set(saved);
   document.querySelectorAll('[data-grow-save]').forEach(e=>e.removeAttribute('data-grow-save'));
   const vs=[...document.querySelectorAll('video')] as HTMLVideoElement[];
   const cur=vs.map(v=>({v,r:v.getBoundingClientRect()})).filter(x=>x.r.width>50).sort((a,b)=>Math.abs(a.r.top)-Math.abs(b.r.top))[0]?.v;
   if(!cur)return 'no_video';
   for(let box:HTMLElement|null=cur;box&&box!==document.body;box=box.parentElement){
    const buttons=new Map<Element,'save'|'saved'>();
    for(const item of box.querySelectorAll('[aria-label]')){
     const name=(item.getAttribute('aria-label')??'').normalize('NFC').trim().toLowerCase();
     const state=saveNames.has(name)?'save':savedNames.has(name)?'saved':null;
     if(!state)continue;
     const button=item.closest('button,[role="button"]');
     if(!button||!box.contains(button)||!button.getClientRects().length)continue;
     if(state==='saved'||!buttons.has(button))buttons.set(button,state);
    }
    if(!buttons.size)continue;
    if(buttons.size>1)return 'no_button';
    const [button,state]=[...buttons][0];
    if(state==='saved')return 'already';
    button.setAttribute('data-grow-save','1');
    return 'ok';
   }
   return 'no_button';
  },[UI.save.map(normalize),UI.saved.map(normalize)] as const).catch(()=>'error');
  return marked;
 }
 /**
  * Visit the blogger, then watch `n` of their videos fully and save each. Fewer than `n` unseen videos in the 12 newest
  * posts → read further back (up to 4 pages = 48 posts; real 2026-11-10: @blu___ray's 24 newest posts held 1 video).
  */
 private async watchBlogger(username:string,n:number,prof?:FullProfile):Promise<number>{
  const seen=new Set(this.st.watched[username]??[]);
  const pick=(p:FullProfile)=>[...p.posts.filter(x=>x.isVideo&&!x.pinned),...p.posts.filter(x=>x.isVideo&&x.pinned)].filter(x=>!seen.has(x.code)).slice(0,n);
  let p=prof;
  if(!p||pick(p).length<n){
   const r=await this.profile(username,{minVideos:seen.size+n,maxPages:4});
   if(r.p)p=r.p;
   else if(!p){this.log(`@${username} 读不到主页(${String(r.err).slice(0,60)}),跳过`);return 0;}
  }
  const vids=pick(p);
  if(!vids.length){this.log(`@${username} 最近 ${p.posts.length} 条帖子里没有没看过的视频`);return 0;}
  if(vids.length<n)this.log(`@${username} 最近 ${p.posts.length} 条帖子里只有 ${vids.length} 个没看过的视频`);
  await this.goto(`${IG}/${username}/`);
  let done=0;
  for(const v of vids){
   await this.goto(`${IG}/reel/${v.code}/`);
   let sec=await this.watchCurrent();
   // real 2026-11-13 10:33–10:51 (5 windows, swap full): US/UK/DE got runs of 「看了 0s 没播放」 (no <video> within 20 s) that cleared by
   // themselves; reload once, don't count an unplayed video as watched, and rest after 3 in a row
   if(!sec){this.log(`@${username} 视频 ${v.code} 20 秒没出现播放器,刷新再试一次`);await this.goto(`${IG}/reel/${v.code}/`);sec=await this.watchCurrent();}
   if(!sec){
    // the first miss of a run records what the page shows (real 2026-11-13/14: runs of 30–50 min, cause unseen)
    this.log(`@${username} 视频 ${v.code} 还是没播放,不算看过${this.noPlay===0&&!this.noPlayRests?`;当时页面:${await this.pageSnap()}`:''}`);
    // real 2026-11-13 21:27–22:18 (美国环境 1) / 22:33–23:04 (德国环境 1): 2-min rests every 3 misses did not outlast the run → 2, 5, then 10 min
    if(++this.noPlay>=3){
     this.noPlay=0;const m=[2,5,10][Math.min(this.noPlayRests++,2)];
     this.log(`连续 3 个视频没播放(页面/网络太慢),歇 ${m} 分钟`);await this.wait(m*60_000);
    }
    continue;
   }
   this.noPlay=0;this.noPlayRests=0;
   const r=await this.saveCurrent();
   (this.st.watched[username]??=[]).push(v.code);this.status.counts.watched++;done++;this.saveState();
   this.log(`@${username} 视频 ${v.code} 看了 ${sec}s ${r}`);
   await this.wait(rnd(2000,5000));
  }
  return done;
 }

 // ---------- country of a blogger (profile first, then "About this account") ----------
 private async bloggerVerdict(p:{pk:string;fullName:string;bio:string},waitForSlot:boolean):Promise<1|0|null>{
  const t=judgeText(this.loc,`${p.fullName} ${p.bio}`,true);
  if(t!==null)return t;
  const c=await this.country(p.pk,waitForSlot);
  return c==='skip'?null:c;
 }

 // ---------- first warm-up ----------
 private async firstWarm(){
  this.phase('清空关注列表');
  const viewer=await viewerId(this.page);
  const {users}=await followingList(this.page,viewer,300);
  this.log(`当前关注 ${users.length} 个`);
  const times:number[]=[];
  const keep=new Set(this.st.seeds.map(s=>s.username.toLowerCase()));
  for(const u of users){
   if(keep.has(u.username.toLowerCase()))continue;
   while(this.inLast(times,3600_000)>=30)await this.wait(60_000);
   const r=await this.unfollow(u.username);
   if(r==='ok')this.status.counts.unfollowed++;
   await this.countMiss(r,'取消关注');
   if(r==='missed'){await this.wait(rnd(3000,6000));continue;}   // nothing clicked → no pause needed
   times.push(Date.now());await this.wait(rnd(30_000,90_000));
  }
  this.phase('按赛道找匹配的博主并关注');
  await this.findSeeds();
  await this.ensureFollows();
  // a stopped / restarted first run continues where it was: videos already watched and seeds already done are not redone
  this.phase('看关注博主的视频(每人 3 个)');
  for(const s of this.st.seeds){const left=3-(this.st.watched[s.username]?.length??0);if(left>0)await this.watchBlogger(s.username,left);}
  this.phase('看推荐博主的视频(每人 3 个)');
  const done=this.st.firstRecDone??=[];
  for(const s of this.recommendSeeds()){
   if(done.includes(s.username))continue;
   await this.recommendedOf(s.username,3);done.push(s.username);this.saveState();
  }
 }
 private async laterWarm(){
  this.phase('看推荐博主的视频(每个关注博主 1 个推荐博主 × 1 个视频)');
  if(!this.st.seeds.length){this.log('没有记录的关注博主,跳过养号');return;}
  await this.ensureFollows();
  for(const s of this.recommendSeeds())await this.recommendedOf(s.username,1);
 }

 /**
  * 关注一批新博主 (user decision 2026-11-13): the first run's warm-up without unfollowing anyone. A new batch (round) of
  * bloggers by niche — none chosen in an earlier batch — is followed, 3 of each one's videos watched + saved, then one
  * recommended blogger each × 3. A stopped batch is continued by the next fresh run (same round, nothing redone).
  */
 private async freshWarm(){
  const f=this.st.fresh??={round:(this.st.seedRound??0)+1,recDone:[]};this.saveState();
  this.phase(`关注一批新博主(第 ${f.round} 批,不取关)`);
  await this.findSeeds(f.round);
  this.checkStop();
  const batch=this.st.seeds.filter(s=>(s.round??0)===f.round);
  // real 2026-11-13 (美国环境 1): every search came back empty on a swapping Mac; the empty batch was counted as done and
  // the next run started 「第 2 批」. An empty batch is an error: the run fails, the same batch number is tried again.
  if(!batch.length)throw new Error(`第 ${f.round} 批一个新博主都没选到(搜索都没有结果,多半是页面太慢或网络问题),下次重试这一批`);
  this.log(`第 ${f.round} 批新博主 ${batch.length} 个(累计关注博主 ${this.st.seeds.length} 个)`);
  await this.ensureFollows();
  this.checkStop();
  this.phase('看新关注博主的视频(每人 3 个)');
  for(const s of batch){const left=3-(this.st.watched[s.username]?.length??0);if(left>0)await this.watchBlogger(s.username,left);}
  this.phase('看推荐博主的视频(每人 3 个)');
  for(const s of this.recommendSeeds(batch)){
   if(f.recDone.includes(s.username))continue;
   await this.recommendedOf(s.username,3);f.recDone.push(s.username);this.saveState();
  }
  this.checkStop();
  this.st.seedRound=f.round;delete this.st.fresh;this.st.firstDone=true;this.saveState();
 }

 /** Followed bloggers whose recommendations are watched (a region may limit this to some countries). */
 private recommendSeeds(from=this.st.seeds){
  const only=this.loc.recommendFrom;
  if(!only)return from;
  const list=from.filter(s=>s.country&&only.includes(s.country));
  this.log(`推荐博主只从 ${only.map(c=>this.loc.members?.find(m=>m.code===c)?.name??c).join('、')} 的关注博主找:${list.length} 个(共 ${from.length} 个)`);
  return list;
 }
 /** Keyword search; an empty result is tried once more after a short wait (slow page / network). */
 private async search(q:string){
  let r=await searchAccounts(this.page,q);await this.guard();
  if(!r.usernames.length){
   this.log(`搜「${q}」没有结果(页面状态 ${r.status||'没打开'}),10 秒后再搜一次`);await this.wait(10_000);
   r=await searchAccounts(this.page,q);await this.guard();
  }
  return r;
 }
 /** Choose the bloggers of batch `round` (0 = the first warm-up): 2 per niche, never one chosen before. */
 private async findSeeds(round=0){
  if(this.loc.seedCountries)return this.findRegionSeeds(round);
  const rules=this.opts.seedRules;const have=new Set(this.st.seeds.map(s=>s.username.toLowerCase()));const tried=new Set<string>();
  for(const niche of this.loc.niches){
   let got=this.st.seeds.filter(s=>s.niche===niche.key&&(s.round??0)===round).length;
   const queue:string[]=[];
   for(const kw of niche.keywords){
    if(got>=2)break;
    this.checkStop();
    const r=await this.search(kw);
    this.log(`[${niche.label}] 搜「${kw}」得到 ${r.usernames.length} 个账号`);
    queue.push(...r.usernames.slice(0,20));await this.wait(rnd(3000,6000));
    while(queue.length&&got<2){
     const u=queue.shift()!;const key=u.toLowerCase();
     if(tried.has(key)||have.has(key))continue;tried.add(key);
     const r2=await this.profile(u);await this.wait(rnd(2000,4000));
     if(!r2.p){continue;}
     const p=r2.p;const why=seedRejectReason(toSeedProfile(p),rules);
     if(why){this.log(`[${niche.label}] 跳过 @${u}: ${why}`);continue;}
     let v:1|0|null,member:{code:string;name:string}|null=null;
     if(this.loc.members){({v,member}=await this.regionSeed(p));}else v=await this.bloggerVerdict(p,true);
     if(v!==1){this.log(`[${niche.label}] 跳过 @${u}: ${v===0?'语言或地区不匹配':'国家无法确认'}`);continue;}
     this.st.seeds.push({username:p.username,pk:p.pk,followers:p.followers,niche:niche.key,...(member?{country:member.code}:{}),...(round?{round}:{})});have.add(key);got++;this.saveState();
     this.log(`[${niche.label}] 选中 @${p.username}(粉丝 ${p.followers}${this.loc.members?`,${member?.name??'国家未知'}`:''})`);
     // related profiles of a chosen seed are good next candidates for the same niche
     queue.unshift(...p.related.slice(0,6));
    }
   }
   if(got<2)this.status.warnings.push(`${niche.label} 只找到 ${got} 个符合条件的博主`);
  }
  this.log(`共选中 ${this.st.seeds.length} 个关注博主`);
 }
 /**
  * A region (ARAB): one seed per niche in each planned country, searched as "<niche word> <country word>". A candidate
  * fills a matching country slot when available, otherwise the current search slot. A search slot is kept separately
  * from the profile country.
  */
 private async findRegionSeeds(round=0){
  const rules=this.opts.seedRules,plan=this.loc.seedCountries!,mem=this.loc.members!;
  const have=new Set(this.st.seeds.map(s=>s.username.toLowerCase())),tried=new Set<string>();
  const has=(n:string,c:string)=>this.st.seeds.some(s=>s.niche===n&&(s.seedSlotCountry??s.country)===c&&(s.round??0)===round);
  const inRound=()=>this.st.seeds.filter(s=>(s.round??0)===round);
  const cname=(c:string)=>mem.find(m=>m.code===c)?.name??c;
  // each country's niches: picked at random once, kept in state.json so a restart fills the same slots
  const per=Math.min(this.loc.nichesPerCountry??this.loc.niches.length,this.loc.niches.length);
  // a new batch draws its own niches per country (kept in state.fresh so a restart fills the same slots)
  const picks=round?(this.st.fresh!.picks??={}):(this.st.regionNiches??={});
  for(const c of plan)if(!picks[c.code]?.length)picks[c.code]=[...this.loc.niches.map(n=>n.key)].sort(()=>Math.random()-0.5).slice(0,per);
  this.saveState();
  const wants=(n:string,c:string)=>!!picks[c]?.includes(n);
  const label=(k:string)=>this.loc.niches.find(n=>n.key===k)?.label??k;
  this.log(`阿拉伯语地区:${plan.length} 个国家各随机 ${per} 个赛道,每格 1 个博主,共 ${plan.length*per} 个(这一批已有 ${inRound().length} 个)`);
  for(const c of plan)this.log(`  ${cname(c.code)}:${picks[c.code].map(label).join('、')}`);
  for(const niche of this.loc.niches)for(const c of plan){
   if(!wants(niche.key,c.code)||has(niche.key,c.code))continue;
   const tag=`[${niche.label}·${cname(c.code)}]`;
   for(const kw of niche.keywords){
    if(has(niche.key,c.code))break;
    this.checkStop();
    const q=`${kw} ${c.search}`;
    const r=await this.search(q);
    this.log(`${tag} 搜「${q}」得到 ${r.usernames.length} 个账号`);await this.wait(rnd(3000,6000));
    for(const u of r.usernames.slice(0,15)){
     if(has(niche.key,c.code))break;
     const key=u.toLowerCase();if(tried.has(key)||have.has(key))continue;tried.add(key);
     const r2=await this.profile(u);await this.wait(rnd(2000,4000));
     if(!r2.p)continue;
     const p=r2.p;const why=seedRejectReason(toSeedProfile(p),rules);
     if(why){this.log(`${tag} 跳过 @${u}: ${why}`);continue;}
     const {v,member}=await this.regionSeed(p);
     if(v!==1){this.log(`${tag} 跳过 @${u}: ${v===0?'不是阿拉伯语地区博主':'国家无法确认'}`);continue;}
     const slot=member&&wants(niche.key,member.code)&&!has(niche.key,member.code)?member.code:c.code;
     this.st.seeds.push({username:p.username,pk:p.pk,followers:p.followers,niche:niche.key,
      ...(member?{country:member.code}:{}),...(member?.code===slot?{}:{seedSlotCountry:slot}),...(round?{round}:{})});
     have.add(key);this.saveState();
     this.log(`[${niche.label}·${cname(slot)}] 选中 @${p.username}(粉丝 ${p.followers}，${member?.name??'语言匹配'})`);
    }
   }
   if(!has(niche.key,c.code))this.status.warnings.push(`${cname(c.code)}「${niche.label}」没找到符合条件的博主`);
  }
  this.log(`这一批共选中 ${inRound().length} 个关注博主`);
  {const by:Record<string,number>={};for(const s of inRound()){const n=mem.find(m=>m.code===s.country)?.name??'国家未知';by[n]=(by[n]??0)+1;}
   this.log('按国家:'+Object.entries(by).map(([k,c])=>`${k} ${c}`).join('、'));}
 }

 /** One recommended blogger of `seed` (same country, not brand) → watch `n`; none → `n` more of the seed's own. Logs why. */
 private async recommendedOf(seed:string,n:number){
  const sim=await this.similarFromPage(seed);
  const skip=new Set([...this.st.seeds.map(s=>s.username.toLowerCase()),...this.st.usedRecommended,seed.toLowerCase()]);
  const why:Record<string,number>={};const no=(k:string)=>{why[k]=(why[k]??0)+1;};
  let tried=0;
  for(const u of sim.list){
   if(tried>=8)break;
   if(skip.has(u.toLowerCase())){no('已用过/是关注博主');continue;}
   tried++;
   const r=await this.profile(u);await this.wait(rnd(1500,3000));
   const p=r.p;
   if(!p){no('读不到主页');continue;}
   if(p.isPrivate){no('私密');continue;}
   if(!p.posts.some(x=>x.isVideo)){no('最近没有视频');continue;}
   if(isOfficial(p)||(p.category&&BRAND_CATEGORY.test(p.category))){no('品牌/官方');continue;}
   const v=await this.bloggerVerdict(p,true);
   if(v!==1){no(v===0?'语言或地区不匹配':'国家无法确认');continue;}
   this.st.usedRecommended.push(u.toLowerCase());this.saveState();
   this.log(`@${seed} 的推荐博主 @${u}`);
   await this.watchBlogger(u,n,p);return;
  }
  const detail=sim.why||`相似账号 ${sim.list.length} 个,${Object.entries(why).map(([k,c])=>`${k} ${c}`).join('、')||'都不可用'}`;
  this.log(`@${seed} 没有可用的推荐博主(${detail}),改看 @${seed} 自己的 ${n} 个视频`);
  await this.watchBlogger(seed,n);
 }
 /** The profile's "Similar accounts" list on the page (en / ja / ko / zh wording; ko unverified). `why` = no list. */
 private async similarFromPage(seed:string):Promise<{list:string[];why:string}>{
  await this.goto(`${IG}/${seed}/`);
  const SIMILAR=UI.similar;
  // real 2026-11-10 (韩国环境 2): 13 of 18 profiles had no header 2.5–4.5 s after load, though follows on the same
  // profiles had found it. Give the header up to ~30 s (2026-11-13: slow Mac); if it never shows, log what the page did show.
  for(let i=0;i<20&&!await this.header(seed);i++)await this.wait(1500);
  if(!await this.header(seed)){
   const seen=await this.page.evaluate(`(() => ({path: location.pathname, heads: [...document.querySelectorAll('header h1, header h2')].map(e => (e.innerText || '').trim().slice(0, 40)).slice(0, 4), headers: document.querySelectorAll('header').length}))()`).catch(()=>null) as any;
   return {list:[],why:`主页头部没读到${seen?`:页面 ${seen.path},header ${seen.headers} 个,标题 ${JSON.stringify(seen.heads)}`:''}`};
  }
  await this.waitHeaderButtons(()=>this.headerButton(seed,FOLLOW_CONTROLS));
  if(!await this.headerButton(seed,SIMILAR))return {list:[],why:'主页上没有「相似账号」按钮'};
  const before=new Set(await this.links());
  if(!await this.tryClick(()=>this.headerButton(seed,SIMILAR),`@${seed} 相似账号按钮`))return {list:[],why:'点不到「相似账号」按钮'};
  await this.wait(rnd(2500,4000));
  const list=(await this.links()).filter(u=>!before.has(u)&&u!==seed.toLowerCase()).slice(0,20);
  return {list,why:list.length?'':'点开「相似账号」后列表是空的'};
 }
 private links(){return this.page.evaluate(()=>{const out:string[]=[];const res=['explore','reels','direct','accounts','stories','p','reel','about','legal'];
  document.querySelectorAll('main a[href]').forEach(a=>{const m=(a.getAttribute('href')||'').match(/^\/([A-Za-z0-9._]{1,30})\/$/);const u=m&&m[1].toLowerCase();if(u&&!res.includes(u)&&!out.includes(u))out.push(u);});return out;}).catch(()=>[] as string[]);}

 // ---------- Reels: watch the window's country, collect every author ----------
 private media=new Map<string,{code:string;id:string;pk:string;username:string;text:string}>();
 private onResponse:((r:any)=>void)|null=null;
 private uiQueue:string[]=[];
 private collectorAfter:string|null|undefined;private collectorBusy=false;

 private record(pk:string|null|undefined,username:string|null|undefined){
  if(!pk||!/^\d+$/.test(pk)||!username||this.collected.has(pk))return;
  const d={no:this.collected.size+1,pk,username};
  this.collected.set(pk,d);appendFileSync(join(this.dir,'collected.jsonl'),JSON.stringify(d)+'\n');
  this.status.counts.collectedRun++;this.status.counts.collectedTotal=this.collected.size;this.writeLive();
  if(this.status.counts.collectedRun%100===0)this.log(`本次已采 ${this.status.counts.collectedRun},累计 ${this.collected.size}`);
 }
 private collectDone(){
  const done=this.opts.stopBy==='count'?this.status.counts.collectedRun>=this.opts.stopValue:!!this.status.endsAt&&Date.now()>=Date.parse(this.status.endsAt);
  if(done)this.status.endReason??=(this.opts.stopBy==='count'?'count':'time');
  return done;
 }
 private walk(o:any,out:any[]){
  if(Array.isArray(o)){for(const x of o)this.walk(x,out);return;}
  if(!o||typeof o!=='object')return;
  const u=o.user||o.owner;
  if(typeof o.code==='string'&&u?.username)out.push({code:o.code,id:String(o.pk??o.id??'').split('_')[0],pk:String(u.pk??u.id??''),username:String(u.username),text:`${u.full_name??''} ${o.caption?.text??''}`});
  for(const k in o){const v=o[k];if(v&&typeof v==='object')this.walk(v,out);}
 }

 private async collect(){
  this.phase(this.opts.paging===false?`刷 Reels(${this.opts.stopValue} 分钟,不翻页采集)`:'Reels 边刷边采');
  this.status.collectStartedAt=now();
  if(this.opts.stopBy==='minutes')this.status.endsAt=new Date(Date.now()+this.opts.stopValue*60_000).toISOString();
  this.onResponse=async(r:any)=>{
   if(!/\/graphql\/query|\/api\/graphql/.test(r.url()))return;
   let body='';try{body=await r.text();}catch{return;}
   if(!body.includes('clips__home__connection'))return;
   let j:any;try{j=JSON.parse(body);}catch{return;}
   let after:any;try{after=JSON.parse(new URLSearchParams(r.request().postData()??'').get('variables')??'{}').after??null;}catch{/* none */}
   const mine=this.collectorBusy&&this.collectorAfter!==undefined&&after===this.collectorAfter;
   const ms:any[]=[];this.walk(j,ms);
   for(const m of ms){if(!this.media.has(m.code))this.media.set(m.code,m);if(!mine&&!this.uiQueue.includes(m.code))this.uiQueue.push(m.code);if(!mine)this.record(m.pk,m.username);}
  };
  this.page.on('response',this.onResponse);
  await this.openReels();
  // any loop ending with an error stops the others; a restriction wins over a plain stop
  const res=await Promise.allSettled([this.trainerLoop(),this.collectorLoop(),this.prefetchLoop()].map(p=>p.catch(e=>{this.stopFlag=true;throw e;})));
  const errs=res.filter(r=>r.status==='rejected').map(r=>(r as PromiseRejectedResult).reason);
  const err=errs.find(e=>e instanceof Restricted)??errs.find(e=>!(e instanceof StopSignal));
  if(err)throw err;
  if(this.status.state==='restricted')return;
  this.log(`采集结束:本次 ${this.status.counts.collectedRun},累计 ${this.collected.size},翻页 ${this.status.counts.pages}`);
 }
 private async openReels(){
  await this.goto(`${IG}/reels/`);
  await this.page.locator('video').first().waitFor({timeout:20_000}).catch(()=>{});
  const blobs:string[]=await this.page.locator('script[type="application/json"]').evaluateAll((ss:any[])=>ss.map(s=>s.textContent||'').filter(t=>t.includes('"code"')&&t.includes('"username"'))).catch(()=>[]);
  for(const t of blobs){try{const ms:any[]=[];this.walk(JSON.parse(t),ms);for(const m of ms){if(!this.media.has(m.code))this.media.set(m.code,m);if(!this.uiQueue.includes(m.code))this.uiQueue.push(m.code);this.record(m.pk,m.username);}}catch{/* skip */}}
 }

 private async collectorLoop(){
  if(this.opts.paging===false)return;
  let fails=0,netFails=0,block=0,pauseN=0,low=0;const ly=this.opts.lowYield;
  while(!this.stopFlag&&!this.collectDone()){
   if(Date.now()<block){await this.wait(3000);continue;}
   // the front is reloading the page (periodic refresh, 「卡在同一条」, a profile): wait instead of failing
   if(Date.now()<this.loadingUntil){await this.wait(2000);continue;}
   this.collectorBusy=true;this.collectorAfter=this.st.cursor;
   const seen=[...this.media.values()].slice(-30).map(m=>m.id).filter(Boolean);
   const r:any=await Promise.race([requestApiPage(this.page,'reels',this.st.cursor,seen).catch(e=>({ok:false,reason:'evaluate',detail:String(e?.message??e).slice(0,80)})),sleep(45_000).then(()=>({ok:false,reason:'timeout'}))]);
   this.collectorBusy=false;
   if(!r.ok){
    if(r.reason==='api_restricted'&&/challenge|checkpoint|login_required|action_blocked/.test(String(r.detail)))throw new Restricted(`翻页接口返回 ${r.detail}`);
    // real 2026-11-12: the periodic Reels refresh (every 60-90 min) cut the request in flight (api_network_error) and the
    // reloading page had no tokens yet (api_tokens_missing): 3 「failures」 within 7 s → a 30-min pause after about 1.1 h
    // in nearly every run. A failure caused by our own reload does not count.
    if(Date.now()<this.loadingUntil&&/api_network_error|api_tokens_missing|evaluate/.test(String(r.reason))){this.log(`翻页被页面刷新打断(${r.reason}),不计失败`);await this.wait(3000);continue;}
    fails++;this.st.cursor=null;this.log(`翻页失败 ${r.reason}${r.detail?' '+r.detail:''}`);
    // real 2026-11-15: the proxy chain dropped for 1.5 h; 3 network failures within 15 s ended every turn and the rotation
    // reopened window after window. Network failures wait 20 s → 1 min → 2 min first; a 4th in a row ends the turn as 'network'.
    netFails=NET_PAGE_FAIL.test(String(r.reason))?netFails+1:0;
    if(this.opts.switchOnFail&&netFails===fails){
     if(netFails>PAGE_NET_RETRY_S.length){this.status.endReason='network';this.log(`翻页连续 ${netFails} 次网络失败(代理/网络不通),结束本轮`);this.stopFlag=true;return;}
     const s=PAGE_NET_RETRY_S[netFails-1];this.log(`像是网络问题,${s} 秒后再翻`);await this.wait(s*1000);continue;
    }
    if(fails>=3&&this.opts.switchOnFail){this.status.endReason='paging_failed';this.log('翻页连续失败 3 次,结束本轮(轮动换下一个窗口)');this.stopFlag=true;return;}
    if(fails>=3){const mins=Math.min(240,30*2**pauseN);pauseN++;fails=0;block=Date.now()+mins*60_000;this.log(`翻页连续失败 3 次,暂停 ${mins} 分钟(前台照常刷)`);}
    await this.wait(rnd(this.opts.gapMin*1000,this.opts.gapMax*1000)+2000);continue;
   }
   fails=0;netFails=0;pauseN=0;
   const before=this.status.counts.collectedRun;
   for(const it of r.items as any[]){this.record(it.userId,it.username);if(it.code&&!this.media.has(it.code))this.media.set(it.code,{code:it.code,id:String(it.mediaId??'').split('_')[0],pk:String(it.userId??''),username:it.username,text:''});}
   this.status.counts.pages++;this.st.cursor=r.hasMore?r.cursor:null;this.saveState();
   const got=this.status.counts.collectedRun-before;
   if(this.status.counts.pages%20===0)this.log(`翻页 ${this.status.counts.pages} 页,本页作品 ${r.mediaCount} 新作者 ${got},本次已采 ${this.status.counts.collectedRun}`);
   if(ly&&ly.pages>0){
    low=got<ly.minNew?low+1:0;
    if(low>=ly.pages){this.status.endReason='low_yield';this.log(`连续 ${ly.pages} 页每页新作者都少于 ${ly.minNew} 个(最后一页 ${got} 个),结束本轮(轮动换下一个窗口)`);this.stopFlag=true;return;}
   }
   await this.wait(rnd(this.opts.gapMin*1000,this.opts.gapMax*1000));
  }
 }

 /** Country of an upcoming author: video text → cached author → profile name/bio → "About this account". */
 private async resolve(m:{pk:string;text:string},allowCountry:boolean):Promise<1|0|null>{
  const t=judgeText(this.loc,m.text);
  const a=this.cachedAuthor(m.pk);
  if(a&&a.v===1)return 1;
  if(t!==null)return t;
  if(a)return a.v;
  if(!/^\d+$/.test(m.pk))return null;
  const info=await infoById(this.page,m.pk);
  if(info.u){
   const t2=judgeText(this.loc,`${info.u.fullName} ${info.u.bio}`,true);
   if(t2!==null){this.remember(m.pk,t2,'profile');return t2;}
  }
  if(!allowCountry)return null;
  const c=await this.country(m.pk,false);
  if(c==='skip')return null;
  this.remember(m.pk,c===1?1:0,'country');return c===1?1:0;
 }
 private cachedAuthor(pk:string):AuthorVerdict|undefined{
  const verdict=this.authors.get(pk);
  // A rejection from the country-only rules can be reconsidered once under the new language rules.
  if(verdict&&verdict.v!==1&&!verdict.languageAware&&this.loc.langs.some(lang=>lang!=='en'))return undefined;
  return verdict;
 }
 private remember(pk:string,v:1|0|null,by:string){
  const verdict:AuthorVerdict={v,by,languageAware:true};
  this.authors.set(pk,verdict);
  appendFileSync(join(this.dir,'authors.jsonl'),JSON.stringify({pk,...verdict})+'\n');
 }
 private currentIdx=0;
 /** Reels front: save one of every 3–5 watched videos of the window's country (random each time). */
 private saveIn=rnd(3,5);
 private async prefetchLoop(){
  while(!this.stopFlag&&!this.collectDone()){
   const next=this.uiQueue.slice(this.currentIdx+1,this.currentIdx+6).map(c=>this.media.get(c)).find(m=>m&&/^\d+$/.test(m.pk)&&!this.cachedAuthor(m.pk)&&judgeText(this.loc,m.text)===null);
   if(!next){await this.wait(1500);continue;}
   await this.resolve(next,true).catch(()=>null);
   if(!this.cachedAuthor(next.pk))this.remember(next.pk,null,'unknown');
   await this.wait(rnd(1000,2000));
  }
 }

 private async currentCode(){
  const m=this.page.url().match(/\/reels?\/([A-Za-z0-9_-]+)/);return m?.[1]??'';
 }
 private async trainerLoop(){
  let last='',same=0,lastLoad=Date.now();const win:number[]=[];
  while(!this.stopFlag&&!this.collectDone()){
   await this.guard(false);
   if(Date.now()-lastLoad>rnd(60,90)*60_000){this.log('定期刷新 Reels 页');await this.openReels();lastLoad=Date.now();continue;}
   const code=await this.currentCode();
   if(!code||code===last){
    if(++same>=6){same=0;this.log('卡在同一条,刷新');await this.openReels();lastLoad=Date.now();}
    else{await this.page.keyboard.press('ArrowDown').catch(()=>{});await this.wait(2000);}
    continue;
   }
   same=0;last=code;this.status.counts.frontReels++;
   if(!this.uiQueue.includes(code))this.uiQueue.push(code);
   this.currentIdx=this.uiQueue.indexOf(code);
   const m=this.media.get(code);
   if(m)this.record(m.pk,m.username);
   let v:1|0|null=null;
   // the prefetch loop usually resolved this author already; otherwise one inline check (profile, then country if allowed now)
   if(m)v=await this.resolve(m,true);
   win.push(v===1?1:0);if(win.length>50)win.shift();
   if(v===1){
    this.status.counts.frontTarget++;
    const sec=await this.watchCurrent();
    let r='没播放';
    if(sec){if(--this.saveIn<=0){r=await this.saveCurrent();this.saveIn=rnd(3,5);}else r=`(再看 ${this.saveIn} 个收藏)`;}
    this.log(`[刷] @${m?.username??'?'} 看了 ${sec}s ${r}`);
   }else{
    await this.wait(rnd(1000,2000));
   }
   await this.guard();
   if(this.status.counts.frontReels%20===0){const w=win.slice(-20);this.log(`前台最近 ${w.length} 条匹配内容占比 ${Math.round(100*w.reduce((a,b)=>a+b,0)/w.length)}%`);}
   await this.page.keyboard.press('ArrowDown').catch(()=>{});await this.wait(rnd(1200,2000));
  }
 }
}
