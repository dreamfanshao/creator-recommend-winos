import {isNetworkEnd,turnOptions,type RotationOptions,type RotationRecord,type RotationTurn,type RunnerLike} from './rotation';
import {DEFAULT_OPTIONS,type GrowOptions,type GrowRunSummary} from './runner';
import {DEFAULT_SEED_RULES} from './locale';

export const BATCH_SIZE=10;
export const BATCH_WINDOWS=4;
export const BATCH_HOURS=24;
const MINUTE=60_000;
const DAY=BATCH_HOURS*60*MINUTE;
const LAUNCH_GAP=20_000;
const CLOSE_RETRY=15_000;
const statesInProgress=new Set(['starting','running','stopping']);

type Hold={kind:'paused'|'review'|'failed';reason:string};
type Member={warmed:boolean};
type Day={
 ordinal:number;
 rotation:RotationRecord;
 members:Record<string,Member>;
 queue:string[];
 closing:string[];
};
export type BatchPlan={
 id:string;
 state:'running'|'stopping'|'stopped';
 startedAt:string;
 endedAt:string|null;
 startBatch?:number;
 groups:string[][];
 holds:Record<string,Hold>;
 day:Day;
};
type Phase='warm'|'collect';
type Deps={
 now():number;
 name(email:string):string;
 launch(email:string,options:GrowOptions):Promise<RunnerLike>;
 close(email:string):Promise<boolean>;
 canLaunch():Promise<boolean>;
 save(plan:BatchPlan):void;
 archive(day:RotationRecord):void;
};

const time=(at:number)=>new Date(at).toISOString();
const hasWarmEnd=(reason?:string|null)=>reason==='warm_done'||reason==='warm_timeout';

export function groupBatchWindows(emails:string[]){
 return Array.from({length:Math.ceil(emails.length/BATCH_SIZE)},(_,i)=>emails.slice(i*BATCH_SIZE,(i+1)*BATCH_SIZE));
}
function newDay(groups:string[][],firstStart:number,ordinal:number,startBatch:number):Day{
 const index=(startBatch-1+ordinal)%groups.length;
 const emails=groups[index];
 const start=firstStart+ordinal*DAY;
 const opts:RotationOptions={kind:'collect',emails,concurrency:BATCH_WINDOWS,perWindowMinutes:120,totalCount:0,totalMinutes:BATCH_HOURS*60,
  warm:'fresh',lowPages:5,lowNew:1,countryHour:DEFAULT_OPTIONS.countryHour,minFollowers:DEFAULT_SEED_RULES.minFollowers,maxFollowers:DEFAULT_SEED_RULES.maxFollowers};
 const rotation:RotationRecord={id:String(start),state:'running',phase:'warm',startedAt:time(start),endsAt:time(start+DAY),endedAt:null,
  endReason:null,opts,collected:0,turns:[],excluded:{},log:[],batch:{number:index+1,total:groups.length}};
 return {ordinal,rotation,members:Object.fromEntries(emails.map(email=>[email,{warmed:false}])),queue:[...emails],closing:[]};
}
export function createBatchPlan(emails:string[],now:number,startBatch=1):BatchPlan{
 const groups=groupBatchWindows(emails);
 return {id:String(now),state:'running',startedAt:time(now),endedAt:null,groups,startBatch,holds:{},day:newDay(groups,now,0,startBatch)};
}

export class BatchRotation{
 private live=new Map<string,{runner:RunnerLike;turn:RotationTurn}>();
 private closeAttempts=new Map<string,number>();
 private closingNow=new Set<string>();
 private lastLaunch=-Infinity;
 private ticking=false;
 private lastSaved='';

 constructor(private deps:Deps,readonly plan:BatchPlan){
  if(plan.state!=='stopped'){
   plan.day.rotation.opts.minFollowers=DEFAULT_SEED_RULES.minFollowers;
   plan.day.rotation.opts.maxFollowers=DEFAULT_SEED_RULES.maxFollowers;
  }
 }
 get active(){return this.plan.state!=='stopped';}
 private get day(){return this.plan.day;}
 private get rotation(){return this.day.rotation;}
 private moveToTail(email:string){
  this.day.queue=this.day.queue.filter(x=>x!==email).concat(email);
 }
 private lastTurn(email:string){
  for(let i=this.rotation.turns.length-1;i>=0;i--){
   const turn=this.rotation.turns[i];
   if(turn.email===email)return turn;
  }
  return undefined;
 }
 private note(message:string){
  this.rotation.log.push(`[${time(this.deps.now())}] ${message}`);
  if(this.rotation.log.length>500)this.rotation.log.shift();
 }
 persist(){
  const next=JSON.stringify(this.plan);
  if(next===this.lastSaved)return;
  this.deps.save(this.plan);
  this.lastSaved=next;
 }
 /** The runner writes independently of the scheduler. Reconcile its last saved result before closing orphaned windows. */
 recover(findRun:(turn:RotationTurn)=>GrowRunSummary|undefined){
  if(!this.active)return;
  for(const turn of this.rotation.turns.filter(t=>!t.endedAt)){
   const run=findRun(turn);
   turn.endedAt=run?.endedAt??time(this.deps.now());
   turn.endReason=run?.endReason??'interrupted';
   turn.state=run?.state??'stopped';
   turn.error=run?.error??null;
   if(run){
    turn.country=run.country||turn.country;
    turn.firstNo=run.firstNo;
    turn.lastNo=run.lastNo;
    turn.collected=run.counts.collectedRun??turn.collected;
   }
   this.finish(turn);
  }
  this.rotation.collected=this.rotation.turns.reduce((count,turn)=>count+turn.collected,0);
  this.persist();
 }
 pause(email:string){
  this.plan.holds[email]={kind:'paused',reason:'手动暂停'};
  if(this.day.members[email])this.rotation.excluded[email]='手动暂停';
  this.live.get(email)?.runner.stop('manual');
  this.note(`${this.deps.name(email)} 已暂停`);
  this.persist();
 }
 requeue(email:string){
  delete this.plan.holds[email];
  delete this.rotation.excluded[email];
  if(this.day.members[email])this.moveToTail(email);
  this.note(`${this.deps.name(email)} 已重新加入批次队列`);
  this.persist();
 }
 stop(){
  if(this.plan.state!=='running')return;
  this.plan.state='stopping';
  this.rotation.state='stopping';
  this.rotation.endReason='manual';
  for(const {runner} of this.live.values())runner.stop('manual');
  this.note('正在停止批次计划并关闭窗口');
  this.persist();
 }
 info(){
  const accounts=this.plan.groups.flatMap((group,index)=>group.map(email=>{
   const member=this.day.members[email];
   const hold=this.plan.holds[email];
   const live=this.live.get(email);
   const last=this.lastTurn(email);
   const closing=this.day.closing.includes(email);
   const status=closing?'closing':hold?.kind??(live?.runner.status.state==='starting'?'starting':live?.turn.phase==='warm'?'warming':live?'collecting':
     last&&!last.endedAt?'starting':!this.active?'idle':!member?'waiting_batch':'queued');
   return {email,name:this.deps.name(email),batch:index+1,status,hold:hold?.kind??null,reason:hold?.reason??null,warmed:member?.warmed??false,
    endsAt:live?.runner.status.endsAt??null,
    collected:live?.runner.status.counts.collectedRun??last?.collected??0,
    closeRetry:closing&&this.closeAttempts.has(email)&&!this.closingNow.has(email)};
  }));
  return {id:this.plan.id,state:this.plan.state,startedAt:this.plan.startedAt,endedAt:this.plan.endedAt,
   batch:this.rotation.batch!.number,totalBatches:this.plan.groups.length,phase:this.rotation.phase,rotationId:this.rotation.id,
   batchStartedAt:this.rotation.startedAt,batchEndsAt:this.rotation.endsAt,concurrency:BATCH_WINDOWS,
   collected:this.rotation.collected,turns:this.rotation.turns.length,usedSlots:this.live.size+this.day.closing.length,accounts};
 }
 private finish(turn:RotationTurn){
  const {email,endReason,error}=turn;
  if(turn.phase==='warm'&&hasWarmEnd(endReason))this.day.members[email].warmed=true;
  if(!this.plan.holds[email]){
   if(endReason==='restricted'||endReason==='needs_human'){
    this.plan.holds[email]={kind:'review',reason:error||'需要手动确认'};
   }else if(turn.state==='failed'||endReason==='paging_failed'||isNetworkEnd(endReason,error)){
    this.plan.holds[email]={kind:'failed',reason:error||(endReason==='paging_failed'?'连续 3 次翻页失败':'网络或代理连接失败')};
   }
  }
  const hold=this.plan.holds[email];
  if(hold)this.rotation.excluded[email]=hold.reason;
  if(!this.day.closing.includes(email))this.day.closing.push(email);
 }
 private follow(now:number,deadlineReached:boolean){
  let collected=0;
  for(const [email,{runner,turn}] of this.live){
   const status=runner.status;
   const summary=runner.summary();
   turn.state=status.state;
   turn.country=status.country||turn.country;
   turn.collected=status.counts.collectedRun;
   turn.firstNo=summary.firstNo;
   turn.lastNo=summary.lastNo;
   if(statesInProgress.has(status.state)){
    const outOfTime=turn.phase==='collect'&&status.endsAt&&Date.parse(status.endsAt)<=now;
    if(this.plan.state==='stopping'||this.plan.holds[email]?.kind==='paused')runner.stop('manual');
    else if(deadlineReached||outOfTime)runner.stop('time');
    continue;
   }
   this.live.delete(email);
   turn.endedAt=summary.endedAt??time(now);
   turn.endReason=status.endReason??(status.state==='stopped'?'manual':'error');
   turn.error=status.error;
   this.finish(turn);
  }
  for(const turn of this.rotation.turns)collected+=turn.collected;
  this.rotation.collected=collected;
 }
 private requestCloses(now:number){
  for(const email of this.day.closing){
   if(this.closingNow.has(email)||now<(this.closeAttempts.get(email)??0))continue;
   this.closingNow.add(email);
   void this.deps.close(email).catch(()=>false).then(closed=>{
    this.closingNow.delete(email);
    if(!closed){this.closeAttempts.set(email,this.deps.now()+CLOSE_RETRY);return;}
    this.closeAttempts.delete(email);
    this.day.closing=this.day.closing.filter(e=>e!==email);
    this.moveToTail(email);
    this.persist();
   }).catch(()=>{/* The next tick persists and retries unresolved closures. */});
  }
 }
 private endDay(now:number,manual:boolean){
  this.rotation.state=manual?'stopped':'done';
  this.rotation.endReason=manual?'manual':'time';
  this.rotation.endedAt=time(now);
  this.persist();
  this.deps.archive(this.rotation);
  if(manual){this.plan.state='stopped';this.plan.endedAt=time(now);this.persist();return;}
  const firstStart=Date.parse(this.plan.startedAt);
  const ordinal=Math.floor((now-firstStart)/DAY);
  this.plan.day=newDay(this.plan.groups,firstStart,ordinal,this.plan.startBatch??1);
  this.lastLaunch=-Infinity;
  this.note(`第 ${this.rotation.batch!.number} 批开始`);
  this.persist();
 }
 private choose():{email:string;phase:Phase}|undefined{
  const eligible=this.day.queue.filter(e=>!this.plan.holds[e]);
  const needsWarm=eligible.filter(e=>!this.day.members[e].warmed);
  if(needsWarm.length){
   // A previously paused account may rejoin during collection. Drain the active collection turns before warming it.
   if(this.rotation.phase==='collect'&&(this.live.size||this.day.closing.length))return;
   this.rotation.phase='warm';
  }else{
   if(this.rotation.phase==='warm'&&(this.live.size||this.day.closing.length))return;
   this.rotation.phase='collect';
  }
  const phase=this.rotation.phase;
  const queue=phase==='warm'?needsWarm:eligible;
  const email=queue.find(e=>!this.live.has(e)&&!this.day.closing.includes(e));
  return email?{email,phase}:undefined;
 }
 private async launch(email:string,phase:Phase,now:number){
  const opts=turnOptions(this.rotation.opts,phase==='warm');
  const turn:RotationTurn={email,name:this.deps.name(email),runId:`pending-${now}`,mode:opts.mode,phase,country:'',
   startedAt:time(now),endedAt:null,state:'starting',endReason:null,error:null,collected:0,firstNo:1,lastNo:0};
  this.rotation.turns.push(turn);
  try{this.persist();}catch(e){this.rotation.turns.pop();throw e;}
  this.moveToTail(email);
  this.lastLaunch=now;
  try{
   const runner=await this.deps.launch(email,opts);
   turn.runId=runner.runId;
   this.live.set(email,{runner,turn});
   if(this.plan.state==='stopping'||this.plan.holds[email])runner.stop('manual');
   else if(this.deps.now()>=Date.parse(this.rotation.endsAt!))runner.stop('time');
  }catch(e){
   const message=(e instanceof Error?e.message:String(e)).split('\n')[0].slice(0,200);
   turn.state='failed';turn.endedAt=time(this.deps.now());turn.endReason='error';turn.error=message;
   this.plan.holds[email]??={kind:'failed',reason:message};
   this.rotation.excluded[email]=this.plan.holds[email].reason;
  }
  this.persist();
 }
 async tick(){
  if(!this.active||this.ticking)return;
  this.ticking=true;
  try{
   const now=this.deps.now();
   const deadlineReached=now>=Date.parse(this.rotation.endsAt!);
   this.follow(now,deadlineReached);
   this.persist();
   this.requestCloses(now);
   if(this.plan.state==='stopping'||deadlineReached){
    if(!this.live.size&&!this.day.closing.length)this.endDay(now,this.plan.state==='stopping');
    return;
   }
   if(this.live.size+this.day.closing.length>=BATCH_WINDOWS||now-this.lastLaunch<LAUNCH_GAP)return;
   const next=this.choose();
   if(next&&await this.deps.canLaunch()&&this.plan.state==='running'){
    const ready=this.deps.now();
    const candidate=this.choose();
    if(candidate&&ready<Date.parse(this.rotation.endsAt!))await this.launch(candidate.email,candidate.phase,ready);
   }
   this.persist();
  }finally{this.ticking=false;}
 }
}
