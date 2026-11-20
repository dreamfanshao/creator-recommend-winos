import {Injectable,OnModuleDestroy} from '@nestjs/common';
import {appendFileSync,existsSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {z} from 'zod';
import {config} from '../config';
import {AppError} from '../core/errors';
import {browserCapacity,closeIdleWindow,closeWindow,listWindows,type GrowWindow} from './engine';
import {log} from '../core/logger';
import {BatchRotation,BATCH_SIZE,BATCH_WINDOWS,createBatchPlan,type BatchPlan} from './batch-rotation';
import {collectedCsv,csvCell,DEFAULT_SEED_RULES} from './locale';
import {Rotation,rotationTotals,type RotationOptions,type RotationRecord} from './rotation';
import {DEFAULT_OPTIONS,GrowRunner,LIVE_RUN,type GrowOptions,type GrowRunSummary,type GrowStatus} from './runner';

const StartBody=z.object({
 email:z.string().min(1).max(200),
 mode:z.enum(['full','collect','fresh']).default('full'),
 stopBy:z.enum(['minutes','count']).default(DEFAULT_OPTIONS.stopBy),
 stopValue:z.number().int().min(1).max(100_000),
 gapMin:z.number().min(0).max(120).default(DEFAULT_OPTIONS.gapMin),
 gapMax:z.number().min(0).max(300).default(DEFAULT_OPTIONS.gapMax),
 countryHour:z.number().int().min(0).max(200).default(DEFAULT_OPTIONS.countryHour),
 minFollowers:z.number().int().min(0).default(DEFAULT_SEED_RULES.minFollowers),
 maxFollowers:z.number().int().min(1).nullable().default(DEFAULT_SEED_RULES.maxFollowers),
}).refine(b=>b.gapMax>=b.gapMin,{message:'翻页间隔上限不能小于下限'}).refine(b=>b.maxFollowers===null||b.maxFollowers>=b.minFollowers,{message:'粉丝上限不能小于下限'});

/** 轮动 (user decision 2026-11-12): defaults = each window 2 h, 3 failed pages → next window, no paging gap.
 *  2026-11-13: 3 pages in a row with < 2 new authors each → next window; kind warm = 轮动养号 (rounds per window, no total time). */
const RotationBody=z.object({
 kind:z.enum(['collect','warm']).default('collect'),
 emails:z.array(z.string().min(1).max(200)).min(1).max(100).optional(),
 concurrency:z.number().int().min(1).max(20).default(4),
 perWindowMinutes:z.number().int().min(5).max(24*60).default(120),
 totalCount:z.number().int().min(0).max(10_000_000).default(0),
 totalMinutes:z.number().int().min(0).max(7*24*60).default(12*60),
 warm:z.enum(['first','always','never','fresh']).default('first'),
 lowPages:z.number().int().min(0).max(100).default(3),
 lowNew:z.number().int().min(0).max(100).default(2),
 warmRounds:z.number().int().min(1).max(50).default(1),
 reelsMinutes:z.number().int().min(1).max(600).default(30),
 countryHour:z.number().int().min(0).max(200).default(DEFAULT_OPTIONS.countryHour),
 minFollowers:z.number().int().min(0).default(DEFAULT_SEED_RULES.minFollowers),
 maxFollowers:z.number().int().min(1).nullable().default(DEFAULT_SEED_RULES.maxFollowers),
 // 定时启动 (user request 2026-11-14): ISO time; later than ~now → kept as the schedule and started then (at most 7 days ahead)
 startAt:z.string().datetime().optional(),
}).refine(b=>b.maxFollowers===null||b.maxFollowers>=b.minFollowers,{message:'粉丝上限不能小于下限'})
 .refine(b=>b.kind==='warm'||b.totalMinutes>=10,{message:'总时长至少 10 分钟'})
 .refine(b=>!b.startAt||Date.parse(b.startAt)<=Date.now()+7*86400_000,{message:'定时最多 7 天以后'});
type RotationBodyT=z.infer<typeof RotationBody>;
/** A rotation that starts later (定时启动). Kept in _rotations/scheduled.json, so an API restart keeps it. */
type RotationSchedule={at:string;createdAt:string;body:RotationBodyT};
/** Missed while the API was down: still started when the API is back within this long, else dropped with a note. */
const SCHEDULE_GRACE_MS=60*60_000;

const BatchEmail=z.string().max(128).regex(/^[^\s@/\\,;|]+@[^\s@/\\,;|]+$/);
const BatchBody=z.object({
 startBatch:z.number().int().min(1).default(1),
 emails:z.array(BatchEmail).min(1).max(100)
  .refine(emails=>new Set(emails).size===emails.length,{message:'批次账号不能重复'}),
}).refine(b=>b.startBatch<=Math.ceil(b.emails.length/BATCH_SIZE),{path:['startBatch'],message:'所选起始批次不存在'});
const BatchAction=z.object({email:BatchEmail,action:z.enum(['pause','continue','retry'])});

const ACTIVE=['starting','running','stopping'];
type Row={no:number;pk:string;username:string};
const csvText=(lines:(string|number)[][])=>'﻿'+lines.map(l=>l.map(csvCell).join(',')).join('\n')+'\n';

/** 养号 + Reels 采集 (one run per window at a time) and 轮动. Runs live in this process; files under <dataDir>/grow/<window>/. */
@Injectable()
export class GrowService implements OnModuleDestroy{
 private runners=new Map<string,GrowRunner>();
 private rotation:Rotation|null=null;private timer:NodeJS.Timeout|null=null;private ticking=false;
 private names=new Map<string,string>();
 private schedule:RotationSchedule|null=null;private scheduleNote:string|null=null;private schedTimer:NodeJS.Timeout|null=null;
 private batch:BatchRotation|null=null;
 private batchStarting=false;
 private batchTimer:NodeJS.Timeout|null=null;
 private batchWarningAt=0;
 constructor(){
  this.closeLeftRuns();
  this.loadBatch();
  this.markInterrupted();
  this.loadSchedule();
 }
 /**
  * A run that was going when the API stopped (tsx watch reload, crash) never wrote its runs.jsonl row; its live snapshot
  * becomes that row now (state stopped, 「服务重启中断」), with the collection numbers it really added.
  */
 private closeLeftRuns(){
  try{
   const base=join(config.dataDir,'grow');if(!existsSync(base))return;
   for(const f of readdirSync(base)){
    const d=join(base,f),p=join(d,LIVE_RUN);if(!existsSync(p))continue;
    try{
     const r=JSON.parse(readFileSync(p,'utf8')) as GrowRunSummary;
     const runs=existsSync(join(d,'runs.jsonl'))?readFileSync(join(d,'runs.jsonl'),'utf8'):'';
     if(r?.id&&!runs.includes(`"id":"${r.id}"`)){
      let last=r.lastNo;
      try{for(const l of readFileSync(join(d,'collected.jsonl'),'utf8').split('\n')){if(!l)continue;const no=JSON.parse(l).no;if(no>last)last=no;}}catch{/* keep */}
      const row={...r,lastNo:last,counts:{...r.counts,collectedRun:Math.max(0,last-r.firstNo+1)},state:'stopped',error:'服务重启中断',endReason:'interrupted',endedAt:statSync(p).mtime.toISOString()};
      appendFileSync(join(d,'runs.jsonl'),JSON.stringify(row)+'\n');
     }
    }catch{/* unreadable snapshot */}
    rmSync(p,{force:true});
   }
  }catch{/* no data dir */}
 }
 onModuleDestroy(){
  if(this.timer)clearInterval(this.timer);
  if(this.schedTimer)clearInterval(this.schedTimer);
  if(this.batchTimer)clearInterval(this.batchTimer);
 }
 private dir(email:string){return join(config.dataDir,'grow',email.replace(/[^A-Za-z0-9._@-]/g,'_'));}
 private rotDir(){return join(config.dataDir,'grow','_rotations');}

 async windows():Promise<(GrowWindow&{run:GrowStatus|null;collectedTotal:number;firstDone:boolean;inRotation:boolean;lastRun:{collected:number;endedAt:string|null;state:string}|null})[]>{
  const list=await listWindows();
  const rot=new Set(this.rotation?.active?this.rotation.running():[]);
  if(this.batch?.active){
   for(const turn of this.batch.plan.day.rotation.turns)if(!turn.endedAt)rot.add(turn.email);
  }
  return list.map(w=>{
   this.names.set(w.email,w.name||w.email);
   const d=this.dir(w.email);const r=this.runners.get(w.email);
   let collectedTotal=0,firstDone=false;
   try{if(existsSync(join(d,'collected.jsonl')))collectedTotal=readFileSync(join(d,'collected.jsonl'),'utf8').split('\n').filter(Boolean).length;}catch{/* none */}
   try{if(existsSync(join(d,'state.json')))firstDone=!!JSON.parse(readFileSync(join(d,'state.json'),'utf8')).firstDone;}catch{/* none */}
   // 上次运行采集 (user request 2026-11-12): the newest finished run of this window (not the live one)
   const live=r&&ACTIVE.includes(r.status.state)?r.runId:null;
   const last=this.history(w.email).find(x=>x.id!==live&&x.endedAt);
   const lastRun=last?{collected:last.counts?.collectedRun??Math.max(0,last.lastNo-last.firstNo+1),endedAt:last.endedAt,state:last.state}:null;
   return {...w,run:r?r.status:null,collectedTotal:r?r.status.counts.collectedTotal:collectedTotal,firstDone,inRotation:rot.has(w.email),lastRun};
  });
 }
 private busy(email:string){const r=this.runners.get(email);return !!r&&ACTIVE.includes(r.status.state);}
 private async launch(email:string,opts:GrowOptions,forBatch=false){
  if(this.busy(email))throw new AppError('grow_running','这个窗口已经在跑了',409);
  const w=(await listWindows()).find(x=>x.email===email);
  if(!w)throw new AppError('window_not_found','找不到这个浏览器窗口',404);
  if(forBatch&&(w.isOpen||w.isBusy))throw new AppError('window_busy','该窗口正在使用，请关闭后重试',409);
  if(!forBatch)this.requireBatchIdle();
  if(this.busy(email))throw new AppError('grow_running','这个窗口已经在跑了',409);
  this.names.set(email,w.name||email);
  const r=new GrowRunner(email,w.name||email,opts,this.dir(email));
  this.runners.set(email,r);
  void r.run();
  return r;
 }

 async start(body:unknown){
  this.requireBatchIdle();
  const b=StartBody.parse(body);
  const opts:GrowOptions={mode:b.mode,stopBy:b.stopBy,stopValue:b.stopValue,
   gapMin:b.gapMin,gapMax:b.gapMax,countryHour:b.countryHour,seedRules:{...DEFAULT_SEED_RULES,minFollowers:b.minFollowers,maxFollowers:b.maxFollowers}};
  return (await this.launch(b.email,opts)).status;
 }

 stop(email:string){
  this.requireBatchIdle();
  const r=this.runners.get(email);
  if(!r)throw new AppError('grow_not_running','这个窗口没有在跑',404);
  if(this.rotation?.active&&this.rotation.running().includes(email))r.stop('manual');
  else r.stopAndClose();
  return r.status;
 }

 status(email:string){
  const r=this.runners.get(email);
  if(!r)throw new AppError('grow_not_running','这个窗口还没有运行记录',404);
  return r.status;
 }

 // ---------- 24 小时批次 ----------
 private requireBatchIdle(){
  if(this.batch?.active||this.batchStarting)throw new AppError('batch_booked','批次计划正在使用浏览器窗口',409);
 }
 private batchPath(){return join(this.rotDir(),'_batch-plan.json');}
 private writeBatchJson(path:string,data:unknown){
  mkdirSync(dirname(path),{recursive:true});
  const next=path+'.tmp';
  writeFileSync(next,JSON.stringify(data),{mode:0o600});
  renameSync(next,path);
 }
 private makeBatch(plan:BatchPlan){
  return new BatchRotation({
   now:()=>Date.now(),
   name:email=>this.names.get(email)??email,
   launch:(email,opts)=>this.launch(email,opts,true),
   close:closeIdleWindow,
   canLaunch:async()=>{
    const capacity=await browserCapacity();
    return capacity.availableSlots>0&&capacity.inFlight<BATCH_WINDOWS;
   },
   save:current=>this.writeBatchJson(this.batchPath(),current),
   archive:day=>this.writeBatchJson(join(this.rotDir(),day.id+'.json'),day),
  },plan);
 }
 private loadBatch(){
  if(!existsSync(this.batchPath()))return;
  try{
   const plan=JSON.parse(readFileSync(this.batchPath(),'utf8')) as BatchPlan;
   this.batch=this.makeBatch(plan);
   this.batch.recover(turn=>this.history(turn.email).find(run=>run.id===turn.runId||
    (turn.runId.startsWith('pending-')&&Date.parse(run.startedAt)>=Date.parse(turn.startedAt))));
   if(this.batch.active)this.startBatchTimer();
  }catch(e){
   log.warn('grow_batch_recovery_failed',{message:e instanceof Error?e.name:'unknown'});
  }
 }
 private startBatchTimer(){
  if(this.batchTimer)return;
  this.batchTimer=setInterval(()=>void this.tickBatch(),3000);
  this.batchTimer.unref?.();
  void this.tickBatch();
 }
 private async tickBatch(){
  try{await this.batch?.tick();}
  catch(e){
   if(Date.now()-this.batchWarningAt>60_000){
    this.batchWarningAt=Date.now();
    log.warn('grow_batch_tick_failed',{message:e instanceof Error?e.name:'unknown'});
   }
  }
  if(!this.batch?.active&&this.batchTimer){clearInterval(this.batchTimer);this.batchTimer=null;}
 }
 batchInfo(){return this.batch?.info()??null;}
 async startBatch(body:unknown){
  this.requireBatchIdle();
  const b=BatchBody.parse(body);
  if(this.rotation?.active||this.schedule||[...this.runners.values()].some(r=>ACTIVE.includes(r.status.state))){
   throw new AppError('grow_windows_reserved','请先停止正在运行的任务或取消已定时的轮动',409);
  }
  this.batchStarting=true;
  try{
   const [windows,capacity]=await Promise.all([listWindows(),browserCapacity()]);
   const limit=Math.min(capacity.maxOpen,capacity.maxInFlight);
   if(limit<Math.min(BATCH_WINDOWS,b.emails.length)){
    throw new AppError('batch_window_capacity',`此浏览器最多可同时打开 ${limit} 个窗口，请先调整窗口上限`,409);
   }
   if(capacity.inFlight||capacity.busy.length||windows.some(w=>w.isOpen||w.isBusy)){
    throw new AppError('batch_windows_open','请先关闭已打开的浏览器窗口',409);
   }
   for(const window of windows)this.names.set(window.email,window.name||window.email);
   if(b.emails.some(email=>!windows.some(w=>w.email===email))){
    throw new AppError('window_not_found','批次中包含找不到的浏览器窗口，请刷新后重选',404);
   }
   const batch=this.makeBatch(createBatchPlan(b.emails,Date.now(),b.startBatch));
   batch.persist();
   this.batch=batch;
   this.startBatchTimer();
   return batch.info();
  }finally{this.batchStarting=false;}
 }
 stopBatch(){
  if(!this.batch?.active)throw new AppError('batch_inactive','当前没有批次计划',409);
  this.batch.stop();
  return this.batch.info();
 }
 batchAction(body:unknown){
  const {email,action}=BatchAction.parse(body);
  const batch=this.batch;
  if(!batch||batch.plan.state!=='running')throw new AppError('batch_inactive','当前没有运行中的批次计划',409);
  if(!batch.plan.groups.some(group=>group.includes(email)))throw new AppError('window_not_found','该窗口不在批次计划中',404);
  const hold=batch.plan.holds[email];
  if(action==='pause'){
   if(!hold)batch.pause(email);
  }else if(hold){
   if((action==='retry')!==(hold.kind==='failed')){
    throw new AppError('batch_action_conflict','窗口状态已更新，请刷新后重试',409);
   }
   batch.requeue(email);
  }
  return batch.info();
 }

 // ---------- 轮动 ----------
 private saveRotation(rec:RotationRecord){
  try{mkdirSync(this.rotDir(),{recursive:true});writeFileSync(join(this.rotDir(),`${rec.id}.json`),JSON.stringify(rec));}catch{/* the next tick saves again */}
 }
 private rotations():RotationRecord[]{
  const d=this.rotDir();
  const stored=existsSync(d)?(readdirSync(d).filter(f=>/^\d+\.json$/.test(f)).map(f=>{try{return JSON.parse(readFileSync(join(d,f),'utf8')) as RotationRecord;}catch{return null;}})
   .filter((rec):rec is RotationRecord=>!!rec)):[];
  const current=this.batch?.plan.day.rotation;
  if(current&&!stored.some(r=>r.id===current.id))stored.push(current);
  return stored.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
 }
 /** A rotation (and its turns) that was running when the API stopped is closed as 「服务重启中断」; its numbers stay exportable. */
 private markInterrupted(){
  try{
   for(const r of this.rotations()){
    if(r.id===this.batch?.plan.day.rotation.id||r.state!=='running'&&r.state!=='stopping')continue;
    const at=new Date().toISOString();
    for(const t of r.turns)if(!t.endedAt){t.endedAt=at;t.endReason='interrupted';t.state='stopped';}
    r.state='interrupted';r.endReason='interrupted';r.endedAt=at;r.log.push(`[${at}] 服务重启,轮动中断`);
    this.saveRotation(r);
   }
  }catch{/* no data dir yet */}
 }
 async startRotation(body:unknown){
  this.requireBatchIdle();
  const b=RotationBody.parse(body);
  if(b.startAt&&Date.parse(b.startAt)>Date.now()+30_000){
   if(this.schedule)throw new AppError('rotation_scheduled','已经有一个定时轮动了,先取消它',409);
   if(b.emails?.length){
    const list=await listWindows();
    const unknown=b.emails.filter(e=>!list.some(w=>w.email===e));
    if(unknown.length)throw new AppError('window_not_found',`找不到这些窗口:${unknown.join('、')}`,404);
   }
   this.requireBatchIdle();
   this.setSchedule({at:new Date(b.startAt).toISOString(),createdAt:new Date().toISOString(),body:b});this.scheduleNote=null;
   return {scheduled:this.scheduleInfo()};
  }
  return this.beginRotation(b);
 }
 private async beginRotation(b:RotationBodyT){
  this.requireBatchIdle();
  if(this.rotation?.active)throw new AppError('rotation_running','已经有一个轮动(采集或养号)在跑了,先停止它',409);
  const list=await listWindows();
  this.requireBatchIdle();
  if(this.rotation?.active)throw new AppError('rotation_running','已经有一个轮动在运行',409);
  for(const w of list)this.names.set(w.email,w.name||w.email);
  const emails=(b.emails?.length?b.emails:list.map(w=>w.email)).filter((e,i,a)=>a.indexOf(e)===i);
  const unknown=emails.filter(e=>!list.some(w=>w.email===e));
  if(unknown.length)throw new AppError('window_not_found',`找不到这些窗口:${unknown.join('、')}`,404);
  const warm=b.kind==='warm';
  const opts:RotationOptions={kind:b.kind,emails,concurrency:b.concurrency,perWindowMinutes:b.perWindowMinutes,totalCount:warm?0:b.totalCount,totalMinutes:warm?0:b.totalMinutes,
   warm:b.warm,countryHour:b.countryHour,minFollowers:b.minFollowers,maxFollowers:b.maxFollowers,
   ...(warm?{warmRounds:b.warmRounds,reelsMinutes:b.reelsMinutes}:{lowPages:b.lowPages,lowNew:b.lowNew})};
  const rot=new Rotation({
   launch:(email,o)=>this.launch(email,o),
   busy:e=>this.busy(e),
   name:e=>this.names.get(e)??e,
   save:r=>this.saveRotation(r),
   now:()=>Date.now(),
   close:e=>this.busy(e)?Promise.resolve(false):closeWindow(e),
  },opts);
  this.rotation=rot;this.saveRotation(rot.rec);
  // queued windows that are open and idle are closed now; each one is opened again on its turn
  const idle=list.filter(w=>emails.includes(w.email)&&w.isOpen&&!this.busy(w.email));
  void (async()=>{for(const w of idle){try{await closeWindow(w.email);}catch{/* opened on its turn anyway */}}})();
  if(this.timer)clearInterval(this.timer);
  this.timer=setInterval(()=>void this.tick(),3000);this.timer.unref?.();
  void this.tick();
  return rot.rec;
 }
 private async tick(){
  if(this.ticking||!this.rotation)return;this.ticking=true;
  try{await this.rotation.tick();}catch{/* next tick */}finally{this.ticking=false;}
  if(this.rotation&&!this.rotation.active&&this.timer){clearInterval(this.timer);this.timer=null;}
 }
 // ---------- 定时启动 ----------
 private schedPath(){return join(this.rotDir(),'scheduled.json');}
 private setSchedule(s:RotationSchedule|null){
  this.schedule=s;
  try{if(s){mkdirSync(this.rotDir(),{recursive:true});writeFileSync(this.schedPath(),JSON.stringify(s));}else rmSync(this.schedPath(),{force:true});}catch{/* memory still has it */}
  if(s&&!this.schedTimer){this.schedTimer=setInterval(()=>void this.checkSchedule(),15_000);this.schedTimer.unref?.();}
  if(!s&&this.schedTimer){clearInterval(this.schedTimer);this.schedTimer=null;}
 }
 private loadSchedule(){
  try{
   if(!existsSync(this.schedPath()))return;
   const s=JSON.parse(readFileSync(this.schedPath(),'utf8')) as RotationSchedule;
   const late=Date.now()-Date.parse(s.at);
   if(late>SCHEDULE_GRACE_MS){this.setSchedule(null);this.scheduleNote=`定时轮动(${s.at})错过了:到点时服务没在运行,已取消`;return;}
   this.setSchedule(s);
  }catch{/* unreadable: no schedule */}
 }
 private async checkSchedule(){
  const s=this.schedule;if(!s||Date.now()<Date.parse(s.at))return;
  this.setSchedule(null);
  try{const {startAt:_,...b}=s.body;await this.beginRotation(b);this.scheduleNote=null;}
  catch(e:any){this.scheduleNote=`定时轮动到点没能启动:${String(e?.message??e).split('\n')[0].slice(0,200)}`;}
 }
 private scheduleInfo(){
  const s=this.schedule;if(!s)return null;const b=s.body;
  return {at:s.at,createdAt:s.createdAt,kind:b.kind,windows:b.emails?.length??null,concurrency:b.concurrency,perWindowMinutes:b.perWindowMinutes,
   totalMinutes:b.kind==='warm'?0:b.totalMinutes,warmRounds:b.kind==='warm'?b.warmRounds:null};
 }
 cancelSchedule(){
  if(!this.schedule)throw new AppError('rotation_not_scheduled','没有定时轮动',404);
  this.setSchedule(null);this.scheduleNote=null;return {ok:true};
 }
 stopRotation(){
  if(!this.rotation?.active)throw new AppError('rotation_not_running','没有正在跑的轮动',404);
  this.rotation.stop();return this.rotation.rec;
 }
 /** The current (or last) rotation with per-window totals, plus every earlier one (summaries). */
 rotationInfo(){
  const all=this.rotations();
  const cur=this.rotation?.active?this.rotation.rec:this.batch?.active?this.batch.plan.day.rotation:all[0]??null;
  const running=this.rotation&&cur&&this.rotation.rec.id===cur.id&&this.rotation.active?this.rotation.running():[];
  // 历史轮动 (user request 2026-11-13): every rotation, the current / last one included, each exportable on its own
  const list=cur&&!all.some(r=>r.id===cur.id)?[cur,...all]:all;
  return {scheduled:this.scheduleInfo(),scheduleNote:this.scheduleNote,current:cur?{...cur,totals:rotationTotals(cur),running}:null,
   history:list.map(r=>{const x=this.rotation?.rec.id===r.id?this.rotation.rec:r;return {id:x.id,kind:x.opts.kind??'collect',state:x.state,startedAt:x.startedAt,endedAt:x.endedAt,endReason:x.endReason,
    collected:x.collected,batch:x.batch,windows:x.opts.emails.length,turns:x.turns.length,concurrency:x.opts.concurrency,perWindowMinutes:x.opts.perWindowMinutes,warmRounds:x.opts.warmRounds??null};})};
 }
 /** One rotation in full (per-window totals, turns, log) — 历史轮动 详情. */
 rotationDetail(id:string){
  const r=this.rotationById(id);
  const running=this.rotation?.rec.id===r.id&&this.rotation.active?this.rotation.running():[];
  return {...r,totals:rotationTotals(r),running};
 }
 private rotationById(id:string):RotationRecord{
  if(this.rotation?.rec.id===id)return this.rotation.rec;
  const r=this.rotations().find(x=>x.id===id);
  if(!r)throw new AppError('rotation_not_found','找不到这次轮动',404);
  return r;
 }
 /** 轮动 export: every author collected in its turns (window, country, …), or the per-window counts. */
 rotationCsv(id:string,kind:'authors'|'counts'){
  const r=this.rotationById(id);
  if(kind==='counts'){
   const t=rotationTotals(r);
   return csvText([['窗口','邮箱','国家','轮数','采集博主数'],...t.map(x=>[x.name,x.email,x.country,x.turns,x.collected]),['合计','','',r.turns.length,t.reduce((a,x)=>a+x.collected,0)]]);
  }
  const out:(string|number)[][]=[['序号','窗口','国家','博主ID','用户名','主页链接']];
  const cache=new Map<string,Row[]>();let n=0;
  for(const t of r.turns){
   if(t.lastNo<t.firstNo)continue;
   const rows=cache.get(t.email)??this.rowsOf(t.email);cache.set(t.email,rows);
   for(const x of rows)if(x.no>=t.firstNo&&x.no<=t.lastNo)out.push([++n,t.name,t.country,x.pk,x.username,`https://www.instagram.com/${x.username}/`]);
  }
  return csvText(out);
 }
 /** Everything collected on every window of the list (one table, with the window and its country). */
 async allCsv(){
  let list:{email:string;name:string;country:string}[]=[];
  try{list=(await listWindows()).map(w=>({email:w.email,name:w.name||w.email,country:w.lastEgressCountry}));}catch{/* engine down: use the folders */}
  const base=join(config.dataDir,'grow');
  if(existsSync(base))for(const f of readdirSync(base))if(f.includes('@')&&!list.some(w=>this.dir(w.email)===join(base,f)))list.push({email:f,name:f,country:''});
  const out:(string|number)[][]=[['窗口','国家','窗口内序号','博主ID','用户名','主页链接']];
  for(const w of list){
   const country=this.history(w.email).find(x=>x.country)?.country||w.country;
   for(const x of this.rowsOf(w.email))out.push([w.name,country,x.no,x.pk,x.username,`https://www.instagram.com/${x.username}/`]);
  }
  return csvText(out);
 }

 // ---------- history / collected ----------
 private lines(email:string,f:string){const p=join(this.dir(email),f);try{return existsSync(p)?readFileSync(p,'utf8').split('\n').filter(Boolean):[];}catch{return [];}}
 private rowsOf(email:string):Row[]{
  return this.lines(email,'collected.jsonl').map(l=>{try{return JSON.parse(l);}catch{return null;}}).filter((r:any)=>r&&r.no&&r.pk).sort((a:any,b:any)=>a.no-b.no);
 }
 /** Every run of this window, newest first (finished runs from runs.jsonl + the live one). */
 history(email:string):GrowRunSummary[]{
  const runs=this.lines(email,'runs.jsonl').map(l=>{try{return JSON.parse(l) as GrowRunSummary;}catch{return null;}}).filter(Boolean) as GrowRunSummary[];
  const live=this.runners.get(email);
  if(live&&!runs.some(r=>r.id===live.runId))runs.push(live.summary());
  return runs.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
 }
 private filter(email:string,run?:string,q?:string){
  let rows=this.rowsOf(email);
  if(run){const r=this.history(email).find(x=>x.id===run);if(!r)throw new AppError('grow_run_not_found','找不到这次运行',404);rows=rows.filter(x=>x.no>=r.firstNo&&x.no<=r.lastNo);}
  const k=(q??'').trim().toLowerCase();
  if(k)rows=rows.filter(x=>x.username.toLowerCase().includes(k)||x.pk.includes(k));
  return rows;
 }
 /** Collected authors (one run, or all), searchable by username / id, one page at a time. */
 collected(email:string,o:{run?:string;q?:string;page?:number;size?:number}){
  const rows=this.filter(email,o.run,o.q);
  const size=Math.min(500,Math.max(10,Number(o.size)||50)),page=Math.max(1,Number(o.page)||1);
  return {total:rows.length,page,size,rows:rows.slice((page-1)*size,page*size).map(r=>({...r,url:`https://www.instagram.com/${r.username}/`}))};
 }
 /** 序号, 博主ID, 用户名, 主页链接 — everything collected on this window, or one run (`run`). */
 csv(email:string,run?:string){return collectedCsv(this.filter(email,run));}
}
