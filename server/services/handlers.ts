import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {config} from '../config';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {dayIn,humanBetween,maskUsername,randInt} from '../core/util';
import type {CreatorProfile} from '../ai/creator-intelligence';
import {buildFeedScreen} from '../ai/feed-composite';
import type {ProfileEvidence} from '../ai/profile-evidence';
import {isReady,sessionBudget,STAGES,stageFor,warmupDay} from '../domain/warmup-policy';
import {FeedInterceptor,type WebCandidate} from '../instagram/collectors';
import {coverDataUrl} from '../instagram/media';
import {readProfile} from '../instagram/profile-reader';
import {EXPLORE_OPENED_LABEL,EXPLORE_TILES_SCRIPT,isNavTimeout,readPostRecord,WebWarmupDriver} from '../instagram/warmup-driver';
import {ACCEPTED_ROUND_SQL,runVerification,VERIFY_QUEUE_ROUND_SQL,type VerifyRow} from './verify-pipeline';
import {QUICK,QUICK_SOURCES,runQuickSession,topicTrainingOptions} from './quick-session';
import {checkAutoStep,quickCollects,type AutoStep,checkExploreResample,checkFreshExploreAccount,checkQuickRejudge,checkTrainExplore,loadCompletedSeeds,loadDirectedObservation,loadExploreObservations,loadReusableObservation,loadVerifyRound,type ReusedExplore} from './quick-resume';
import {closedTargetError,describeClosed,isTargetClosed} from '../infra/connection-watch';
import {followSeed,openSeedProfile,similarAccounts,watchSeedPosts} from '../instagram/seed-actions';
import {AiService} from './ai.service';
import {CANDIDATE_SOURCES,defaultRuleSettings,FEED_QUOTA_REASON,filterCandidates,MAX_FEED_CARDS,seedUsernames,type PipelineDeps} from './collect-pipeline';
import {HostsService} from './hosts.service';
import {ProxiesService} from './proxies.service';
import {SessionRunner,type SessionContext} from './sessions';
import {Store,type AccountRow} from './store';
import {runWarmupSession} from './warmup-session';
import type {VerticalPlan} from '../ai/warmup-intelligence';
import {TRAIN} from './explore-training';
import {runTrainingJob,saveTrainingReport,type TrainingPayload} from './explore-training-job';
import {HANDOFF_HOLD_PREFIX} from './sessions';
import {acceptAdoptedSession} from './adopt-session-accept';

export type JobRow={id:string;kind:'provision'|'login'|'warmup'|'collect'|'verify'|'seed_read'|'quick'|'explore_train'|'adopt_session';account_id:string;run_id:string|null;payload:any};
export type JobResult=Record<string,unknown>;
export const JOB_HANDLERS='JOB_HANDLERS';
export interface JobHandlers{execute(job:JobRow,cancelled:()=>Promise<boolean>):Promise<JobResult>}

const GENERIC_PROFILE:CreatorProfile={themeId:'lifestyle_daily',themeLabel:'日常生活',subtopics:[],styleTraits:[],keywords:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
/** R41: a long-mode collection session keeps this much time at the end (no verification in the same session). */
const LONG_COLLECT_RESERVE_MS=3*60_000;
const EXPLORE_GRID_LABEL='Explore grid post';

@Injectable()
export class WebJobHandlers implements JobHandlers{
 constructor(@Inject(Store) private store:Store,@Inject(SessionRunner) private sessions:SessionRunner,@Inject(AiService) private ai:AiService,
  @Inject(HostsService) private hosts:HostsService,@Inject(ProxiesService) private proxies:ProxiesService){}

 execute(job:JobRow,cancelled:()=>Promise<boolean>):Promise<JobResult>{
  switch(job.kind){
   case 'provision':return this.provision(job);
   case 'login':return this.sessions.run(job.account_id,{jobId:job.id,kind:'login',minutes:8,runId:job.run_id,cancelled,totpResume:job.payload?.totpResume===true},ctx=>this.afterLogin(ctx));
   case 'warmup':return this.warmupPreflight(job).then(skip=>skip??this.sessions.run(job.account_id,{jobId:job.id,kind:'warmup',minutes:24,runId:job.run_id,cancelled},ctx=>this.warmup(ctx,job)));
   case 'collect':return this.autoPreflight(job,'collect').then(skip=>skip??this.sessions.run(job.account_id,{jobId:job.id,noPassword:job.payload?.noPassword===true||job.payload?.auto===true,kind:'collect',minutes:25,runId:job.run_id,cancelled},ctx=>this.collect(ctx,job)));
   case 'verify':return this.autoPreflight(job,'verify').then(skip=>skip??this.sessions.run(job.account_id,{jobId:job.id,noPassword:job.payload?.noPassword===true||job.payload?.auto===true,kind:'verify',minutes:40,runId:job.run_id,cancelled},ctx=>this.verify(ctx,job)));
   case 'seed_read':return this.sessions.run(job.account_id,{jobId:job.id,kind:'seed_read',minutes:20,runId:job.run_id,cancelled},ctx=>this.seedRead(ctx,job));
   case 'explore_train':return this.exploreTrain(job,cancelled);
   // R64: verify a manually restored session (egress + own identity, no credentials) and only then accept it.
   case 'adopt_session':return this.sessions.run(job.account_id,{jobId:job.id,kind:'adopt_session',minutes:6,runId:job.run_id,cancelled,noPassword:true,handoff:true},
    ctx=>acceptAdoptedSession(this.store,ctx.account.id,job.run_id,ctx.today));
   case 'quick':return this.quickPreflight(job).then(skip=>skip??this.sessions.run(job.account_id,{jobId:job.id,kind:'quick',minutes:QUICK.sessionMinutes,runId:job.run_id,cancelled,noPassword:job.payload?.startAt==='explore_resample'||job.payload?.noPassword===true},ctx=>this.quick(ctx,job)));
  }
 }

 /**
  * R60 one explore_train session: training body (bounded by its own deadline) then the verified /explore/ handoff. The
  * report is saved as it goes (training_reports); a start later than payload.notAfter is skipped before any browser.
  * The account keeps (or gets back) the training hold afterwards — no automatic warmup ever uses that window.
  */
 private async exploreTrain(job:JobRow,cancelled:()=>Promise<boolean>):Promise<JobResult>{
  const p=job.payload as TrainingPayload;
  if(p.notAfter&&Date.now()>Date.parse(p.notAfter)){
   await saveTrainingReport(this.store,job.id,job.run_id,job.account_id,'skipped',{skipped:'start_window_passed',notAfter:p.notAfter});
   return {skipped:'start_window_passed',notAfter:p.notAfter};
  }
  const merge=(patch:Record<string,unknown>)=>this.store.query('UPDATE training_reports SET report=report||$2::jsonb,updated_at=now() WHERE job_id=$1',[job.id,JSON.stringify(patch)]).catch(()=>{});
  try{
   const r=await this.sessions.run(job.account_id,{jobId:job.id,kind:'explore_train',minutes:p.minutes+(p.recommend?.collectMinutes??0)+TRAIN.sessionMarginMinutes,runId:job.run_id,cancelled,handoff:true,
    onHandoff:async h=>{await merge({handoff:h});}},
    ctx=>runTrainingJob(ctx,{id:job.id,run_id:job.run_id,payload:p},{store:this.store,ai:this.ai,cancelled}));
   const t=r.training;
   return {state:t.state,plan:t.plan,trainingSuccess:r.trainingRecorded.success,stopReason:t.stopReason,conclusion:t.conclusion,baseline:t.baseline?.hitRate??null,final:t.final.map(m=>m.hitRate),finalAverage:t.finalAverage,finalPartial:t.finalPartial,
    startedAt:t.startedAt,deadlineAt:t.deadlineAt,finishedAt:t.finishedAt,text:t.text,
    collect:r.collect?{acceptedTotal:r.collect.acceptedTotal,accepted:r.collect.accepted,scored:r.collect.scored,belowThreshold:r.collect.belowThreshold,unscored:r.collect.unscored,excluded:r.collect.excluded,rounds:r.collect.rounds,reached:r.collect.reached,stopReason:r.collect.stopReason}:null,
    // R86: the API collection's own record (start, time used, how many, why it ended)
    apiCollect:r.apiCollect??null};
  }catch(e){
   // Before/without a body report (egress, identity, login…): record the error; a body report keeps its own state.
   const code=e instanceof AppError?e.code:'error';
   await this.store.query(`INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,$2,$3,'failed',$4::jsonb)
    ON CONFLICT(job_id) DO UPDATE SET report=training_reports.report||EXCLUDED.report,state=CASE WHEN training_reports.state IN ('queued','running') THEN 'failed' ELSE training_reports.state END,updated_at=now()`,
    [job.id,job.run_id,job.account_id,JSON.stringify({error:{code,message:e instanceof AppError?e.message.slice(0,300):'内部错误'}})]).catch(()=>{});
   throw e;
  }finally{
   // A successful password login inside the session never clears this hold (SessionRunner), but keep it explicit.
   await this.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1 AND login_hold IS NULL',[job.account_id,HANDOFF_HOLD_PREFIX+(job.run_id??job.id)]).catch(()=>{});
  }
 }

 /**
  * R59: an automatic warmup (no run) queued before the account was assigned to a quick run — or surviving a restart —
  * never runs on an account that an unfinished quick run owns: skipped before any browser is opened.
  */
 private async warmupPreflight(job:JobRow):Promise<JobResult|null>{
  if(job.run_id)return null;
  const [owner]=await this.store.query("SELECT id FROM runs WHERE state NOT IN ('completed','partial','failed','cancelled') AND request->>'mode'='quick' AND account_ids ? $1 LIMIT 1",[job.account_id]);
  if(!owner)return null;
  log.warn('warmup_skipped_quick_run_owned',{jobId:job.id});
  return {skipped:'quick_run_owned',runId:owner.id};
 }

 /**
  * R55 review: a quick that collects (anything but a verification-only resume or a re-judgement) respects the account's
  * daily collect-session limit before its browser opens. It ends done with skipped='collect_limit' — such a job is not a
  * session (workQuick ignores it), so the first session is queued again once the limit is back; nothing is trained now.
  */
 private async quickPreflight(job:JobRow):Promise<JobResult|null>{
  if(!quickCollects(job.payload))return null;
  const a=await this.store.account(job.account_id);
  if(!a.timezone)return null;
  const day=await this.store.day(a.id,dayIn(a.timezone));
  if(day.collect_sessions<config.collectSessionsPerDay)return null;
  if(job.run_id)await this.store.event(job.run_id,'quick',`${maskUsername(a.username)}：今日采集会话额度已用完（${day.collect_sessions}/${config.collectSessionsPerDay}），快速会话开始前停止，未打开浏览器、未训练`,'info',{jobId:job.id});
  return {skipped:'collect_limit',collectSessions:day.collect_sessions,limit:config.collectSessionsPerDay};
 }

 /**
  * R55: an automatic step re-checks everything BEFORE any browser is opened (terminal run / target reached, account
  * still listed and healthy, same topic, daily limits, host opens, window and collection gap). A wait or stop ends the
  * job as done with skipped='auto_preflight' (no failure, no retry loop); the scheduler shows the same reason.
  */
 private async autoPreflight(job:JobRow,kind:'collect'|'verify'):Promise<JobResult|null>{
  if(!job.payload?.auto||!job.run_id)return null;
  const step:AutoStep=kind==='verify'?'verify':job.payload?.rejudgeFeedQuota?'rejudge':'collect';
  const c=await checkAutoStep(this.store,{runId:job.run_id,accountId:job.account_id,step,exceptJob:job.id,resume:!!job.payload?.autoResumeOf,limits:{collectSessions:config.collectSessionsPerDay,profileReads:config.verifyDailyProfileLimit}});
  if(!c)return null;
  const reason=c.stop??c.wait!.reason;
  await this.store.event(job.run_id,'collect',`自动续采：${step==='verify'?'主页核验':step==='rejudge'?'补判':'采集'}任务开始前复核未通过，未打开浏览器（${reason}）`,'info',{jobId:job.id,autoPreflight:c.stop?'stop':'wait'});
  return {skipped:'auto_preflight',...(c.stop?{stop:c.stop}:{wait:reason,at:c.wait!.at?.toISOString()??null})};
 }

 /** Bind a proxy and create the BitBrowser profile whose proxy, timezone and language follow that proxy. */
 private async provision(job:JobRow):Promise<JobResult>{
  let a=await this.store.account(job.account_id);
  const country=job.payload?.country??a.country??'US';
  const rebind=!!a.bit_profile_id&&!a.proxy_id;
  // A logged-in account keeps its IP: changing it is a human decision, never an automatic rebind.
  if(rebind&&a.ever_logged_in)throw new AppError('proxy_rebind_requires_review','已登录过的账号没有绑定代理：更换出口需人工确认，未自动绑定',409);
  // The existing profile's fingerprint keeps its timezone/languages (only the proxy is rewritten), so a rebind may
  // only take a proxy with the same timezone and locale; without a recorded identity it is not rebound at all.
  if(rebind&&(!a.timezone||!a.locale))throw new AppError('profile_identity_unknown','原环境的时区/语言未记录，无法安全更换代理，未绑定',409);
  if(!a.proxy_id){
   const bound=await this.store.tx(sql=>this.proxies.bind(a.id,country,sql,rebind?{timezone:a.timezone!,locale:a.locale!}:undefined));
   if(!bound&&rebind)throw new AppError('no_matching_proxy',`缺少与原环境时区（${a.timezone}）和语言（${a.locale}）相同的空闲 ${country} 代理，未绑定`,409);
   if(!bound)throw new AppError('no_free_proxy',`缺少空闲的 ${country} 住宅代理`,409);
   a=await this.store.account(a.id);
  }
  if(rebind)return this.rebindProfileProxy(a);
  if(a.bit_profile_id)return {profileId:a.bit_profile_id,reused:true};
  const hostId=a.host_id??await this.hosts.pickHost(),host=await this.store.hostRef(hostId),proxy=await this.store.proxy(a.proxy_id!),endpoint=await this.store.proxyEndpoint(a.proxy_id!);
  const bit=await this.hosts.cloudPc.api(host);
  // Pre-check from the host through the proxy; a country mismatch never gets bound to a profile.
  const check=await bit.checkProxy(endpoint).catch(()=>null);
  if(check?.country&&check.country!==proxy.country){
   await this.proxies.markEgress(proxy.id,'egress_mismatch',`比特代理检测国家 ${check.country} ≠ ${proxy.country}`);
   throw new AppError('egress_mismatch','代理检测国家与登记国家不一致，未创建环境',409);
  }
  const profileId=await bit.createProfile({name:`ig-${a.username.slice(0,3)}-${randomUUID().slice(0,6)}`,remark:'creator-recommend-winos',proxy:endpoint,timezone:proxy.timezone,locale:proxy.locale,coreVersion:config.bit.coreVersion,overrides:config.bit.fingerprintOverrides});
  await this.store.query('UPDATE accounts SET host_id=$2,bit_profile_id=$3,profile_created_on=$4::date,updated_at=now() WHERE id=$1',[a.id,hostId,profileId,new Intl.DateTimeFormat('en-CA',{timeZone:proxy.timezone}).format(new Date())]);
  if(check?.ip)await this.store.query('UPDATE proxies SET exit_ip=coalesce(exit_ip,$2) WHERE id=$1',[proxy.id,check.ip]);
  if(a.status==='new')await this.store.setStatus(a.id,'provisioned','profile_created');
  return {profileId,checkedCountry:check?.country??null};
 }

 /**
  * An existing, never-logged-in profile whose proxy was released (e.g. a run stopped by hand) gets the newly bound
  * proxy written into the SAME profile (one account ↔ one profile). Only the proxy fields change (no fingerprint edit);
  * the bound proxy has the profile's timezone and locale (see provision). The new proxy's exit IP must be measured from the
  * host first and is stored before the profile is touched, so the per-session egress check compares strictly against
  * it (if the update did not take effect, the old exit is refused). Any failure releases the new binding again.
  */
 private async rebindProfileProxy(a:AccountRow):Promise<JobResult>{
  const proxyId=a.proxy_id!,profileId=a.bit_profile_id!;
  try{
   if(!a.host_id)throw new AppError('no_host','环境没有记录宿主，无法更换代理',409);
   const host=await this.store.hostRef(a.host_id),proxy=await this.store.proxy(proxyId),endpoint=await this.store.proxyEndpoint(proxyId);
   const bit=await this.hosts.cloudPc.api(host);
   const check=await bit.checkProxy(endpoint).catch(()=>null);
   if(check?.country&&check.country!==proxy.country){
    await this.proxies.markEgress(proxy.id,'egress_mismatch',`比特代理检测国家 ${check.country} ≠ ${proxy.country}`);
    throw new AppError('egress_mismatch','代理检测国家与登记国家不一致，未更换环境代理',409);
   }
   if(!check?.ip)throw new AppError('proxy_check_required','更换环境代理前须从宿主测得新代理的出口 IP；检测失败，未修改环境',409);
   await this.store.query('UPDATE proxies SET exit_ip=coalesce(exit_ip,$2) WHERE id=$1',[proxy.id,check.ip]);
   await bit.updateProxy(profileId,endpoint);
   return {profileId,rebound:true,checkedCountry:check.country};
  }catch(e){
   await this.store.tx(async sql=>{
    await sql.query("UPDATE proxies SET account_id=NULL,status=CASE WHEN status='bound' THEN 'available' ELSE status END WHERE id=$1 AND account_id=$2",[proxyId,a.id]);
    await sql.query('UPDATE accounts SET proxy_id=NULL,updated_at=now() WHERE id=$1 AND proxy_id=$2',[a.id,proxyId]);
   });
   throw e;
  }
 }

 private async afterLogin(ctx:SessionContext):Promise<JobResult>{
  const a=await this.store.account(ctx.account.id);
  // The profile may already hold a valid session (BitBrowser keeps cookies); still the first verified login.
  if(!a.ever_logged_in||a.status==='provisioned'||a.status==='logging_in'){
   await this.store.query('UPDATE accounts SET ever_logged_in=true,last_login_at=coalesce(last_login_at,now()),warmup_started_on=coalesce(warmup_started_on,$2::date) WHERE id=$1',[a.id,ctx.today]);
   if(a.status==='provisioned')await this.store.setStatus(a.id,'logging_in');
   if(['provisioned','logging_in'].includes(a.status))await this.store.setStatus(a.id,'warming','first_login_ok');
  }
  return {loggedIn:true};
 }

 private async warmup(ctx:SessionContext,job:JobRow):Promise<JobResult>{
  const a=ctx.account,day=warmupDay(a.warmup_started_on??ctx.today,ctx.today),policy=stageFor(day),used=await this.store.day(a.id,ctx.today);
  if(used.warmup_sessions>=policy.sessionsPerDay)return {skipped:'daily_sessions_reached'};
  const budget=sessionBudget(policy,used,{followEnabled:config.warmup.followEnabled});
  const profile:CreatorProfile=a.topic??GENERIC_PROFILE;
  // R34: the keyword plan is built from the account's topic WITH its real per-seed samples, in every stage (observe
  // included). A seed topic without enough per-seed support is refused by VerticalIntelligence.plan — recorded, never
  // replaced by a fake "no seeds" topic.
  let plan=a.plan??null,planError:string|null=null;
  if(a.topic&&!plan){
   try{plan=await (await this.ai.vertical({runId:job.run_id,accountId:a.id})).plan(a.topic,Array.isArray(a.topic_samples)?a.topic_samples:[]);await this.store.query('UPDATE accounts SET plan=$2::jsonb WHERE id=$1',[a.id,JSON.stringify(plan)]);}
   catch(e){plan=null;planError=(e instanceof Error?e.message:String(e)).slice(0,200);}
  }else if(!a.topic)planError='账号没有主题画像';
  const brain=a.topic&&policy.stage!=='observe'?await this.ai.vertical({runId:job.run_id,accountId:a.id}):null;
  const driver=new WebWarmupDriver(ctx.ig);
  try{
   const progress=await runWarmupSession({profile,plan,policy,budget,driver,brain});
   await this.store.bumpDay(a.id,ctx.today,{warmup_sessions:1,likes:progress.likesConfirmed,follows:progress.follows,directed_warmup_sessions:progress.directed?1:0});
   if(a.status==='warming'){
    const [recent]=await this.store.query("SELECT bool_or(restricted) AS r FROM account_days WHERE account_id=$1 AND day>=($2::date-1)",[a.id,ctx.today]);
    const [directed]=await this.store.query('SELECT count(*)::int AS n FROM account_days WHERE account_id=$1 AND directed_warmup_sessions>0',[a.id]);
    if(isReady(day,config.warmup.readyAfterDays,!!recent?.r,directed.n))await this.store.setStatus(a.id,'ready','warmup_complete',{ready_at:new Date().toISOString()});
   }
   return {day,stage:policy.stage,state:progress.state,directed:progress.directed,planBasis:progress.plan?.basis??null,keywords:progress.plan?.keywords??[],planError,
    observed:progress.observed,keywordObserved:progress.keywordObserved,topicalObserved:progress.topicalObserved,
    likes:progress.likesConfirmed,follows:progress.follows,matched:progress.matched,stopReason:progress.stopReason,interactionFailures:progress.interactionFailures??[]};
  }finally{driver.detach();}
 }

 private async collect(ctx:SessionContext,job:JobRow):Promise<JobResult>{
  if(!job.run_id)throw new AppError('collect_without_run','采集任务必须属于一个推荐任务');
  const [run]=await this.store.query('SELECT * FROM runs WHERE id=$1',[job.run_id]);
  if(!run?.profile)throw new AppError('run_profile_missing','推荐任务缺少主题画像');
  // R41: the long mode collects ONLY from the normal /explore/ grid too, with the same per-observation checkpoint; an
  // automatic resume after a transport drop (once) continues from the source job's persisted observations.
  if(job.payload?.rejudgeFeedQuota){
   // R50: the page operation's account checks again at job start (same rules as preview/confirmation).
   const failures=[...await checkQuickRejudge(this.store,{runId:run.id}),...await checkFreshExploreAccount(this.store,{runId:run.id,accountId:ctx.account.id,exceptJob:job.id})];
   if(failures.length)throw new AppError('rejudge_refused',`不能补判：${failures.join('；')}`,409,{failures});
   return this.rejudgeFeedQuota(ctx,run,CANDIDATE_SOURCES);
  }
  // R55: an automatic read-only continuation of a quick run re-checks the account at job start (listed, logged in, not
  // cooling/restricted, idle); a refusal stops the continuation for a human (non-retryable code).
  if(job.payload?.auto){
   const failures=await checkFreshExploreAccount(this.store,{runId:run.id,accountId:ctx.account.id,exceptJob:job.id});
   if(failures.length)throw new AppError('auto_collect_refused',`不能自动续采：${failures.join('；')}`,409,{failures});
  }
  const reused=job.payload?.exploreFrom?await loadExploreObservations(this.store,{sourceJobId:String(job.payload.exploreFrom),runId:run.id,accountId:ctx.account.id,kind:'collect'}):undefined;
  const who=ctx.account.username.slice(0,3)+'***';
  if(job.payload?.autoResumeOf)await this.store.event(run.id,'collect',`${who}：采集断开后自动续跑（仅一次）：来源任务 ${String(job.payload.autoResumeOf).slice(0,8)}${reused?`，复用已保存的 Explore 原生记录 ${reused.records.length} 条，待读网格帖 ${reused.pending.length} 个`:'（来源没有已保存记录，重新打开 /explore/）'}`,'info',{autoResumeOf:job.payload.autoResumeOf,jobId:job.id});
  const r=await this.collectExplore(ctx,run,[],{jobId:job.id,reused,reserveMs:LONG_COLLECT_RESERVE_MS});
  const ps=r.perSurface as Record<string,number>;
  await this.store.event(run.id,'collect',`${who}：采集（长期模式）推荐入口仅 /explore/ 空查询推荐网格${ps.exploreOpenTimeout?'（打开 /explore/ 超时，未重试）':''}；网格帖 ${ps.exploreTiles}，读取帖子页 ${ps.postPageReads}（无原生记录 ${ps.postRecordMissing}，未读 ${ps.notRead}），复用记录 ${ps.reusedRecords}；候选 ${ps.candidates}（有封面 ${ps.withCover}，有文案 ${ps.withCaption}），待主页核验 ${r.verifyPending}`,'info',{collect:r,entry:'explore_grid',jobId:job.id});
  return r;
 }

 /** Cover download, offline sheet and AI feed judgement for this session (shared by collect and re-judge). */
 async feedDeps(ctx:SessionContext,runId:string){
  const [aiSettings,feed]=[await this.ai.settings(),await this.ai.feed({runId,accountId:ctx.account.id})];
  const deps:PipelineDeps={cover:c=>coverDataUrl(ctx.context,ctx.ig.page,c.coverUrl!),sheet:cards=>buildFeedScreen(ctx.context,cards),feed:(p,s,o)=>feed.filter(p,s,o)};
  return {deps,requireCaption:aiSettings.requireCaption};
 }

 /**
  * R37 explicit re-judgement (operator entry only): candidates of THIS run that never reached the AI cover judgement
  * because the quota was used up are judged now from their stored cover URL and caption — no new collection. Same
  * rules, same quota (balanced across sources), same AI; their rows are updated in place (never new candidates, never
  * accepted by default — accepted covers still go through strict profile verification).
  */
 private async rejudgeFeedQuota(ctx:SessionContext,run:any,sources?:readonly string[]):Promise<JobResult>{
  // R39: quick passes sources=['explore'] (other sources are never this flow's candidates).
  const rows=await this.store.query(`SELECT * FROM candidates WHERE run_id=$1 AND stage='feed_unknown' AND reason=$2 AND cover_url IS NOT NULL${sources?' AND source=ANY($3::text[])':''} ORDER BY created_at`,sources?[run.id,FEED_QUOTA_REASON,[...sources]]:[run.id,FEED_QUOTA_REASON]);
  if(!rows.length)return {rejudged:0};
  const items:WebCandidate[]=rows.map((r:any)=>({username:r.username,fullName:r.full_name??'',isVerified:false,following:null,source:r.source,label:r.label??'',mediaCode:r.media_code,mediaId:null,mediaType:r.media_type,
   caption:r.caption??'',coverUrl:r.cover_url,likes:r.likes==null?null:Number(r.likes),comments:r.comments==null?null:Number(r.comments),paidPartnership:false,observedAt:new Date(r.created_at).toISOString()}));
  const names=new Set(items.map(i=>i.username));
  const known=(await this.store.query('SELECT username FROM candidates WHERE run_id=$1',[run.id])).map((k:any)=>k.username).filter((u:string)=>!names.has(u));
  const {deps,requireCaption}=await this.feedDeps(ctx,run.id);
  const outcomes=await filterCandidates(run.profile,items,{self:ctx.account.username,seeds:seedUsernames(run.request.seeds??[]),following:new Set(),seen:new Set(known)},defaultRuleSettings(run.request.rules??{}),
   deps,{requireCaption,maxFeedCards:MAX_FEED_CARDS});
  for(const o of outcomes){
   const reason=o.reason===FEED_QUOTA_REASON?FEED_QUOTA_REASON:`重判：${o.reason}`.slice(0,400);
   await this.store.query("UPDATE candidates SET stage=$3,rule_code=$4,feed_decision=$5::jsonb,reason=$6,updated_at=now() WHERE run_id=$1 AND username=$2 AND stage='feed_unknown' AND reason=$7",
    [run.id,o.candidate.username,o.stage,o.ruleCode??null,JSON.stringify(o.decision??null),reason,FEED_QUOTA_REASON]);
  }
  const count=(s:string)=>outcomes.filter(o=>o.stage===s&&o.reason!==FEED_QUOTA_REASON).length;
  await this.store.event(run.id,'collect',`重判超额未判断的候选 ${rows.length} 位：送判 ${outcomes.filter(o=>o.reason!==FEED_QUOTA_REASON).length}，图片通过 ${count('verify_pending')}，拒绝 ${count('feed_rejected')}，仍未知 ${count('feed_unknown')}（未重新采集）`,'info');
  return {rejudged:rows.length,verifyPending:count('verify_pending'),feedRejected:count('feed_rejected'),feedUnknown:count('feed_unknown')};
 }

 /** The three filter layers over collected items, insert (existing usernames of the run untouched), count the session. */
 private async storeCandidates(ctx:SessionContext,run:any,items:WebCandidate[]){
  const known=await this.store.query('SELECT username FROM candidates WHERE run_id=$1',[run.id]);
  const self=ctx.account.username,seeds=seedUsernames(run.request.seeds??[]);
  const {deps,requireCaption}=await this.feedDeps(ctx,run.id);
  const outcomes=await filterCandidates(run.profile,items,{self,seeds,following:new Set(),seen:new Set(known.map(k=>k.username))},defaultRuleSettings(run.request.rules??{}),
   deps,{requireCaption,maxFeedCards:MAX_FEED_CARDS});
  for(const o of outcomes){
   const c=o.candidate;
   await this.store.query(`INSERT INTO candidates(id,run_id,username,source,label,full_name,caption,cover_url,media_code,media_type,likes,comments,account_id,stage,rule_code,feed_decision,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17) ON CONFLICT(run_id,username) DO NOTHING`,
    [randomUUID(),run.id,c.username,c.source,c.label,c.fullName,c.caption,c.coverUrl,c.mediaCode,c.mediaType,c.likes,c.comments,ctx.account.id,o.stage,o.ruleCode??null,JSON.stringify(o.decision??null),o.reason.slice(0,400)]);
  }
  await this.store.bumpDay(ctx.account.id,ctx.today,{collect_sessions:1});
  const count=(s:string)=>outcomes.filter(o=>o.stage===s).length;
  return {ruleRejected:count('rule_rejected'),feedRejected:count('feed_rejected'),feedUnknown:count('feed_unknown'),verifyPending:count('verify_pending')};
 }

 /**
  * R39 quick collection: ONLY the normal /explore/ recommendation grid (no query, nothing typed). The grid is scrolled
  * like a person and its visible post tiles are noted; candidates are those grid posts (first the ones opened from the
  * grid in the topic phase) with author/caption/cover from the post's OWN record: a passive explore grid response if
  * the page made one, else the read-only full load of that post's page (readPostRecord, strict code + author). Bounded
  * by count and by the time kept for verification. No home/reels/people/keyword/similar source, no apiGet.
  */
 private async collectExplore(ctx:SessionContext,run:any,opened:WebCandidate[],o:{jobId:string;reused?:ReusedExplore;reserveMs?:number;progress?:(message:string,data:Record<string,unknown>)=>Promise<unknown>}):Promise<JobResult>{
  const reserveMs=o.reserveMs??QUICK.exploreReadReserveMs;
  const progress=async(m:string,d:Record<string,unknown>)=>{await o.progress?.(m,d).catch(()=>{});};
  const {ig}=ctx,grid=new Map<string,WebCandidate>(),tiles:string[]=[];let exploreOpenTimeout=false;
  const saved={tiles:0,records:0,noRecord:0,reused:0};
  // R40 checkpoint: every observation is persisted as it is made (server-side evidence of this job/run/account).
  const keep=async(code:string,state:'tile'|'record'|'no_record',username:string|null,rec:WebCandidate|null,reusedFrom:string|null=null)=>{
   const record=rec?{username:rec.username,fullName:rec.fullName,isVerified:rec.isVerified,following:rec.following,label:rec.label,mediaCode:rec.mediaCode,mediaId:rec.mediaId,mediaType:rec.mediaType,
    caption:rec.caption,coverUrl:rec.coverUrl,likes:rec.likes,comments:rec.comments,paidPartnership:rec.paidPartnership,observedAt:rec.observedAt}:null;
   const r=await this.store.query(`INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,username,record,reused_from) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
    ON CONFLICT(job_id,code) DO UPDATE SET state=EXCLUDED.state,username=COALESCE(EXCLUDED.username,explore_observations.username),record=EXCLUDED.record,observed_at=now()
    WHERE explore_observations.state='tile' AND EXCLUDED.state<>'tile' RETURNING state`,[randomUUID(),run.id,ctx.account.id,o.jobId,code,state,username,JSON.stringify(record),reusedFrom]);
   if(r.length)saved[state==='tile'?'tiles':state==='record'?'records':'noRecord']++;
  };
  const items:WebCandidate[]=[];let pageReads=0,readFailed=0,unresolved=0;
  try{
   const work:{code:string;author?:string;have?:WebCandidate}[]=[];
   let readBudget:number=QUICK.explorePostReads;
   if(o.reused){
    // Explicit resume: the source job's own records are used as they were read (no page load again); its unread grid
    // codes are read now; codes whose page had no record are not read again. No new /explore/ scroll.
    for(const c of o.reused.records){await keep(c.mediaCode!,'record',c.username,c,o.reused.fromJob);items.push(c);saved.reused++;}
    for(const code of o.reused.noRecord)await keep(code,'no_record',null,null,o.reused.fromJob);
    for(const p of o.reused.pending){await keep(p.code,'tile',p.author??null,null,o.reused.fromJob);work.push({code:p.code,author:p.author});}
    readBudget=Math.max(0,QUICK.explorePostReads-o.reused.records.length);
   }else{
    const interceptor=new FeedInterceptor(c=>{if(c.source==='explore'&&c.mediaCode&&!grid.has(c.mediaCode))grid.set(c.mediaCode,c);});
    const readTiles=async()=>{for(const c of await ig.page.evaluate(EXPLORE_TILES_SCRIPT).catch(e=>{if(isTargetClosed(e))throw e;return [];}) as string[])if(!tiles.includes(c)&&tiles.length<300){tiles.push(c);await keep(c,'tile',null,null);}};
    ig.page.on('response',interceptor.handle);
    try{
     if(ig.remainingMs()>=reserveMs){
      // A load timeout of /explore/ is recorded (not retried); the posts opened from the grid in the topic phase remain.
      let open=true;try{await ig.open('explore');}catch(e){if(!isNavTimeout(e))throw e;open=false;exploreOpenTimeout=true;}
      if(open){
       await readTiles();
       const steps=randInt(4,8);
       for(let i=0;i<steps;i++){await ig.human.scroll();await ig.guard();await readTiles();}
      }
      await interceptor.flush();
      if(interceptor.stats.restricted){ig.guardian.trip(interceptor.stats.restricted as any,{source:'collector',route:'explore'});await ig.guard();}
     }
    }finally{ig.page.off('response',interceptor.handle);}
    // Work list: opened-from-grid posts first (author already seen), then the noted grid tiles; one entry per code.
    for(const c of opened)if(c.source==='explore'&&c.mediaCode&&!work.some(w=>w.code===c.mediaCode)){
     const have=c.coverUrl||c.caption?c:undefined;
     await keep(c.mediaCode,have?'record':'tile',c.username,have??null);
     work.push({code:c.mediaCode,author:c.username,have});
    }
    for(const code of tiles)if(!work.some(w=>w.code===code))work.push({code});
   }
   await progress(`Explore 网格帖 ${tiles.length}，待读取帖子 ${work.length}${o.reused?`（复用记录 ${saved.reused}）`:''}`,{stage:'grid',tiles:tiles.length,work:work.length});
   let reportedReads=0;
   for(const w of work){
    if(pageReads>=reportedReads+5){reportedReads=pageReads;await progress(`已读取帖子页 ${pageReads}，得到原生记录 ${items.length}`,{stage:'posts',pageReads,items:items.length});}
    const rec=w.have??grid.get(w.code);
    if(rec&&(!w.author||rec.username===w.author)){const c={...rec,source:'explore' as const,label:w.have?rec.label:EXPLORE_GRID_LABEL};if(!w.have)await keep(w.code,'record',c.username,c);items.push(c);continue;}
    if(pageReads>=readBudget||ig.remainingMs()<reserveMs){unresolved++;continue;}
    if(pageReads)await ig.human.pause(QUICK.explorePostGapMs[0],QUICK.explorePostGapMs[1]);
    pageReads++;
    const r=await readPostRecord(ig,w.code,w.author);
    if(r){const c={...r,source:'explore' as const,label:w.author?EXPLORE_OPENED_LABEL:EXPLORE_GRID_LABEL};await keep(w.code,'record',c.username,c);items.push(c);}
    else{readFailed++;await keep(w.code,'no_record',null,null);}
   }
   await progress(`送判：Explore 候选 ${items.length}（有封面 ${items.filter(c=>c.coverUrl).length}）`,{stage:'judge',items:items.length});
   const stored=await this.storeCandidates(ctx,run,items);
   const perSurface={exploreOpenTimeout:exploreOpenTimeout?1:0,exploreTiles:tiles.length,exploreOpened:opened.length,exploreGridRecords:grid.size,postPageReads:pageReads,postRecordMissing:readFailed,notRead:unresolved,
    candidates:items.length,withCover:items.filter(c=>c.coverUrl).length,withCaption:items.filter(c=>c.caption).length,reusedRecords:saved.reused,reusedFrom:o.reused?.fromJob??null};
   return {observed:items.length,perSurface,...stored};
  }catch(e){
   // R40: the page / CDP / SSH transport closed mid-collection → explicit error with the persisted progress and the
   // redacted close times. Not a restriction; never retried; candidates are NOT inserted from this partial batch here —
   // an admin may resume this job's collection explicitly (start=collect).
   if(!isTargetClosed(e))throw e;
   const d=ctx.connection?await ctx.connection():null;
   const progress={jobId:o.jobId,persisted:{...saved},pageReads,inMemoryItems:items.length};
   log.warn('explore_collect_interrupted',{runId:run.id,...progress,verdict:d?.verdict??'unknown'});
   const message=`Explore 采集中途中断（${describeClosed(d)}）：已保存网格帖 ${saved.tiles}、原生记录 ${saved.records}${saved.reused?`（含复用 ${saved.reused}）`:''}、无记录 ${saved.noRecord}；本批未入库为候选，可由管理员显式续跑 start=collect；未自动重试，不是账号限制`;
   await this.store.event(run.id,'quick',message,'error',{...progress,connection:d,jobId:o.jobId}).catch(()=>{});
   throw closedTargetError(d,{message,details:progress});
  }
 }

 private async verify(ctx:SessionContext,job:JobRow):Promise<JobResult>{
  if(!job.run_id)throw new AppError('verify_without_run','核验任务必须属于一个推荐任务');
  const [run]=await this.store.query('SELECT * FROM runs WHERE id=$1',[job.run_id]);
  const used=await this.store.day(ctx.account.id,ctx.today),left=Math.max(0,config.verifyDailyProfileLimit-used.profile_reads);
  if(!left)return {skipped:'daily_profile_limit'};
  return this.verifyWith(ctx,run,left);
 }

 /** R33 prioritised small-batch verification for `run` (shared by verify and quick). */
 private async verifyWith(ctx:SessionContext,run:any,left:number,round?:{sources:readonly string[];since:string}){
  // R33: feed-accepted candidates first; small batches; stop at the target; each real read counted at once.
  // R39: a quick round verifies only its own Explore candidates (round scope); other sources' rows never count.
  // R41: without a round (long mode / verify jobs) the scope is every Explore candidate of the run.
  const scope=round??{sources:CANDIDATE_SOURCES,since:'1970-01-01T00:00:00.000Z'};
  const rows=await this.store.query(VERIFY_QUEUE_ROUND_SQL,[run.id,60,[...scope.sources],scope.since]) as VerifyRow[];
  const country:string|null=run.request.country??null;
  const creator=await this.ai.creator({runId:run.id,accountId:ctx.account.id});
  return runVerification(rows,Math.min(15,left),{
   remaining:async()=>{const [r]=await this.store.query(ACCEPTED_ROUND_SQL,[run.id,[...scope.sources],scope.since]);return Number(run.target)-r.n;},
   cached:async row=>{
    const [c]=await this.store.query("SELECT * FROM creator_cache WHERE username=$1 AND fetched_at>now()-interval '30 days'",[row.username]);
    return c&&(!country||c.about!==null||c.status!=='ok')?{status:c.status,reason:c.reason,evidence:c.evidence,followers:c.facts?.followers??null}:null;
   },
   read:async(row,index)=>{
    if(index>0)await ctx.ig.page.waitForTimeout(humanBetween(40_000,90_000));
    const r=await readProfile(ctx.ig,row.username,{about:!!country});
    await this.store.bumpDay(ctx.account.id,ctx.today,{profile_reads:1});
    await this.store.query('INSERT INTO creator_cache(username,evidence,facts,about,status,reason) VALUES($1,$2::jsonb,$3::jsonb,$4,$5,$6) ON CONFLICT(username) DO UPDATE SET evidence=EXCLUDED.evidence,facts=EXCLUDED.facts,about=EXCLUDED.about,status=EXCLUDED.status,reason=EXCLUDED.reason,fetched_at=now()',
     [row.username,JSON.stringify(r.evidence??null),JSON.stringify(r.facts??null),r.about??null,r.status,r.reason??null]);
    return {status:r.status,reason:r.reason??null,evidence:r.evidence??null,followers:r.facts?.followers??null};
   },
   judge:evidence=>creator.filterCandidates(run.profile,evidence,{country:country??undefined}),
   markUnreadable:async(row,reason)=>{await this.store.query("UPDATE candidates SET stage='verified',verdict='unknown',reason=$2,updated_at=now() WHERE id=$1",[row.id,`主页不可核验：${reason}`]);},
   markVerdict:async(row,verdict,d,followers)=>{await this.store.query("UPDATE candidates SET stage='verified',verdict=$2,reason=$3,verify_decision=$4::jsonb,country=$5,followers=$6,updated_at=now() WHERE id=$1",[row.id,verdict,d.reason.slice(0,400),JSON.stringify(d),d.country,followers]);},
   timeLeft:()=>ctx.ig.remainingMs()>=3*60_000,
  });
 }

 /**
  * R35 quick single-session mode: everything below runs inside ONE SessionRunner session (egress + identity once).
  * Seed follows / likes / saves only when the run explicitly authorises them (request.quickInteractions).
  */
 private async quick(ctx:SessionContext,job:JobRow):Promise<JobResult>{
  if(!job.run_id)throw new AppError('quick_without_run','快速模式任务必须属于一个推荐任务');
  const [run]=await this.store.query('SELECT * FROM runs WHERE id=$1',[job.run_id]);
  if(!run?.profile)throw new AppError('run_profile_missing','推荐任务缺少主题画像');
  const a=ctx.account,ig=ctx.ig,seeds=[...seedUsernames(run.request.seeds??[])];
  // Every quick event carries this job's id (R36: resume validation reads only the source job's own events).
  const event=(message:string,data:Record<string,unknown>={})=>this.store.event(run.id,'quick',`${a.username.slice(0,3)}***：${message}`,'info',{...data,jobId:job.id});
  // R36 operator resume: reuse the seed observation recorded by an earlier quick job — validated again here.
  // R38 admin "continue from topic": validated again here (all seeds visited + already/followed in the source job).
  const seedsCompletedBy=job.payload?.startAt==='topic'&&job.payload?.seedsCompletedBy?String(job.payload.seedsCompletedBy):undefined;
  // R40 admin "continue from collection": the source job's persisted /explore/ observations — validated again here.
  const reusedExplore=job.payload?.startAt==='collect'&&job.payload?.exploreFrom?await loadExploreObservations(this.store,{sourceJobId:String(job.payload.exploreFrom),runId:run.id,accountId:a.id}):undefined;
  // R49: the same account checks as the page preview / confirmation (the running job itself excepted).
  if(reusedExplore){
   const failures=await checkFreshExploreAccount(this.store,{runId:run.id,accountId:a.id,exceptJob:job.id});
   if(failures.length)throw new AppError('collect_resume_refused',`不能从采集阶段续跑：${failures.join('；')}`,409,{failures});
  }
  if(reusedExplore)await event(`快速模式·运维续跑（从采集阶段）：复用任务 ${reusedExplore.fromJob.slice(0,8)} 已保存的 Explore 原生记录 ${reusedExplore.records.length} 条，未读网格帖 ${reusedExplore.pending.length} 个待读取，无记录 ${reusedExplore.noRecord.length} 个不再读取；不打开参考主页、不训练、不关注`,{exploreFrom:reusedExplore.fromJob,records:reusedExplore.records.length,pending:reusedExplore.pending.length,noRecord:reusedExplore.noRecord.length});
  if(seedsCompletedBy)await loadCompletedSeeds(this.store,{sourceJobId:seedsCompletedBy,runId:run.id,accountId:a.id,seeds});
  // R41 "verification only" (automatic resume after a transport drop that happened after the collection was stored).
  // R47 fresh Explore collection from a validated directed observation — the same loader and account checks again here.
  const directed=job.payload?.startAt==='explore_fresh'&&job.payload?.directedFrom?await loadDirectedObservation(this.store,{sourceJobId:String(job.payload.directedFrom),runId:run.id,accountId:a.id,seeds}):undefined;
  if(directed){
   const failures=await checkFreshExploreAccount(this.store,{runId:run.id,accountId:a.id,exceptJob:job.id});
   if(failures.length)throw new AppError('fresh_explore_refused',`不能直接采集：${failures.join('；')}`,409,{failures});
   await event(`快速模式·基于定向观看直接采集：来源任务 ${directed.fromJob.slice(0,8)}（参考主页 ${directed.seeds.length}/${directed.seeds.length}，${directed.posts} 帖，每位≥${directed.minDwell} 秒，关注 ${directed.follows}）；本次只做全新 /explore/ 采集与核验`,{directedFrom:directed.fromJob});
  }
  // R48 supplementary directed training then a fresh Explore collection — the same checks again at job start.
  const trainThenExplore=job.payload?.startAt==='topic_explore';
  if(trainThenExplore){
   const failures=await checkTrainExplore(this.store,{runId:run.id,accountId:a.id,exceptJob:job.id});
   if(failures.length)throw new AppError('train_explore_refused',`不能执行：${failures.join('；')}`,409,{failures});
   await event(`快速模式·补充定向训练后重新采集：训练 ${QUICK.trainExplore.minutes} 分钟（关键词×2 + Explore 网格），之后全新 Explore 采集与严格核验`,{action:'train_explore'});
  }
  // R54 explicit delayed re-sample: the same checks again at job start; no seeds, no training, no interaction.
  const resample=job.payload?.startAt==='explore_resample';
  if(resample){
   const {failures,evidence}=await checkExploreResample(this.store,{runId:run.id,accountId:a.id,exceptJob:job.id});
   if(failures.length||!evidence)throw new AppError('explore_resample_refused',`不能重采样：${failures.join('；')}`,409,{failures});
   await event(`快速模式·延时重采样：原会话已核验本人；最后定向训练 ${evidence.lastDirectedAt}（距今约 ${evidence.hoursSince} 小时，任务 ${evidence.fromJob.slice(0,8)}；参考主页完整记录 ${evidence.seedsComplete?'有':'无'}）。本次不训练、不互动，只做全新 /explore/ 采集与严格核验；只是一次延时样本，不代表兴趣已改变`,{action:'explore_resample',resampleOf:evidence.fromJob,lastDirectedAt:evidence.lastDirectedAt,hoursSince:evidence.hoursSince});
  }
  const verifyRound=job.payload?.startAt==='verify'&&job.payload?.verifyFrom?await loadVerifyRound(this.store,{sourceJobId:String(job.payload.verifyFrom),runId:run.id,accountId:a.id}):undefined;
  if(job.payload?.autoResumeOf)await event(`快速模式·断开后自动续跑（仅一次）：来源任务 ${String(job.payload.autoResumeOf).slice(0,8)} 因传输断开（transport_closed）结束；本次从${job.payload.startAt==='collect'?'采集':job.payload.startAt==='verify'?'核验':job.payload.startAt==='topic'?'主题训练':'参考主页（复用已观看记录）'}阶段继续`,{autoResumeOf:job.payload.autoResumeOf,startAt:job.payload.startAt??'seeds'});
  if(verifyRound)await event(`快速模式·续跑（只核验）：来源任务 ${verifyRound.fromJob.slice(0,8)} 已完成 Explore 采集入库，本次只核验该轮 Explore 候选`,{verifyFrom:verifyRound.fromJob});
  const reused=!seedsCompletedBy&&job.payload?.reuseObservationFrom?await loadReusableObservation(this.store,{sourceJobId:String(job.payload.reuseObservationFrom),runId:run.id,accountId:a.id,seeds}):undefined;
  if(reused)await event(`快速模式·运维续跑：复用任务 ${String(job.payload.reuseObservationFrom).slice(0,8)} 的参考主页观看 ${reused.size} 位（主页仍会实际打开并计数，不重复观看）`,{reusedFrom:job.payload.reuseObservationFrom,reused:Object.fromEntries(reused)});
  const day=()=>this.store.day(a.id,ctx.today);
  // R40: a resume from collection has no topic phase — no keyword plan is requested (candidate AI filtering unchanged).
  const {plan,planError}=reusedExplore||verifyRound||directed||resample?{plan:null,planError:null}:await this.quickPlan(run,a.id);
  // R39: this round's scope (DB clock): only Explore candidates inserted/re-judged from now on are verified and reported.
  const [{t:roundStart}]=await this.store.query('SELECT now() AS t');
  // A verification-only resume keeps the source round (its candidates were stored by that job).
  const round={sources:QUICK_SOURCES,since:verifyRound?.since??new Date(roundStart).toISOString()};
  let exploreItems:WebCandidate[]=[];
  const report=await runQuickSession({
   seeds,viewer:a.username,interactionsAuthorised:!resample&&run.request.quickInteractions===true,reused,seedsCompletedBy,collectOnlyFrom:reusedExplore?.fromJob,verifyOnlyFrom:verifyRound?.fromJob,freshCollectFrom:directed?.fromJob,trainThenExplore,
   resampleFrom:resample?String(job.payload?.resampleOf??'resample'):undefined,
   lastLoginAt:a.last_login_at?Date.parse(a.last_login_at):null,now:Date.now,
   remainingMs:()=>ig.remainingMs(),guard:()=>ig.guard(),
   profileReadsLeft:async()=>Math.max(0,config.verifyDailyProfileLimit-(await day()).profile_reads),
   countProfileRead:()=>this.store.bumpDay(a.id,ctx.today,{profile_reads:1}),
   countFollow:()=>this.store.bumpDay(a.id,ctx.today,{follows:1}),
   dayCounts:async()=>{const t=await day();return {follows:t.follows,likes:t.likes,saves:t.saves};},
   openSeed:u=>openSeedProfile(ig,u),
   watchPosts:(u,n,w)=>watchSeedPosts(ig,u,n,w),
   dwell:s=>ig.human.watch(s,()=>ig.guard(false)),
   follow:u=>followSeed(ig,u),
   similar:(u,ex)=>similarAccounts(ig,u,ex,QUICK.similarPerSeed),
   topic:async(budget,stopped)=>{
    if(!plan)return null;
    const driver=new WebWarmupDriver(ig),brain=await this.ai.vertical({runId:run.id,accountId:a.id});
    let liked=0,saved=0,reported=0;
    // R39/R48: keyword training (results are NEVER candidates) — plus, for the supplementary training, the /explore/ grid.
    const t=topicTrainingOptions(trainThenExplore);
    try{
     return await runWarmupSession({profile:run.profile,plan,policy:STAGES.light,budget:{minutes:budget.minutes,likes:budget.likes,follows:0,saves:budget.saves},driver,brain,
      // Counters are recorded as each action is confirmed (never at the end only). R48: a progress event every 10 items.
      onProgress:async p=>{
       const dl=p.likesConfirmed-liked,ds=p.saves-saved;if(dl||ds){liked=p.likesConfirmed;saved=p.saves;await this.store.bumpDay(a.id,ctx.today,{likes:dl,saves:ds});}
       if(p.observed-reported>=10){reported=p.observed;await event(`快速模式·主题训练进行中：观察 ${p.observed}，主题相关 ${p.topicalObserved}，判图 ${p.judged}，匹配 ${p.matched}，点赞确认 ${p.likesConfirmed}，收藏确认 ${p.saves}${p.interactionsStopped?'（互动已停止）':''}`,{progress:'topic',observed:p.observed});}
      },
      options:{surfaces:[...t.surfaces],offTopicSeconds:QUICK.offTopic,stopAllOnUnconfirmed:true,interactionsStopped:stopped,
       enough:p=>p.topicalObserved>=t.enough.topical&&p.observed>=t.enough.observed}});
    }finally{exploreItems=driver.exploreResults();driver.detach();}// only posts opened from the /explore/ grid (none on keyword pages)
   },
   collect:async(similar,o)=>{
    // R37 admin resume option: re-judge the run's existing quota-skipped candidates instead of collecting again.
    if((job.payload?.reuseObservationFrom||job.payload?.seedsCompletedBy)&&job.payload?.collectMode==='rejudge_quota'){
     await event(`快速模式·采集阶段：补判已有的 Explore 来源超额度未判真实候选（不重新采集，不新增候选；其它来源不补判；相似账号 ${similar.length} 个不作为候选）`);
     return this.rejudgeFeedQuota(ctx,run,round.sources);
    }
    // R39: candidates ONLY from the normal /explore/ recommendation grid (no query). Home/reels/people/keyword/similar are
    // not candidate sources of this flow; reels are never added (includeReels is not used here).
    const r=await this.collectExplore(ctx,run,exploreItems,{jobId:job.id,reused:reusedExplore,progress:(m,d)=>event(`快速模式·采集进行中：${m}`,{progress:'collect',...d})});
    const ps=r.perSurface as Record<string,number>;
    await event(`快速模式·采集阶段：推荐入口仅 /explore/ 空查询推荐网格${ps.exploreOpenTimeout?'（本次打开 /explore/ 超时，未重试）':''}；网格帖 ${ps.exploreTiles}，主题浏览中从网格打开 ${ps.exploreOpened}，读取帖子页 ${ps.postPageReads}（无原生记录 ${ps.postRecordMissing}，未读 ${ps.notRead}）；候选 ${ps.candidates}（有封面 ${ps.withCover}，有文案 ${ps.withCaption}），待主页核验 ${r.verifyPending}；不使用首页/Reels/People/关键词/相似账号候选（相似账号 ${similar.length} 个未入库）`,{collect:r,entry:'explore_grid'});
    return r;
   },
   stopRestricted:async reason=>{ig.guardian.trip('action_blocked',{source:'page_text',stage:'quick_topic'});await ig.guard(false);throw new AppError('quick_restricted',reason,409);},
   verify:async()=>{
    const left=Math.max(0,config.verifyDailyProfileLimit-(await day()).profile_reads);
    const [q]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='verify_pending' AND source=ANY($2::text[]) AND updated_at>=$3",[run.id,[...round.sources],round.since]);
    await event(`快速模式·核验阶段：只核验本轮 Explore 推荐网格候选 ${q.n} 位（旧的其它来源候选保留为历史，不计入本轮）`,{round});
    return left?this.verifyWith(ctx,run,left,round):{read:0,evaluated:0,skipped:0,accepted:0};
   },
   event,
  });
  return {...report,planError};
 }

 /**
  * Quick-mode keyword plan from THIS run's applied profile and its per-seed samples (R34 backfill included) — never
  * from the account's own topic/plan/samples, which may belong to an earlier run. Refused → recorded, topic skipped.
  */
 async quickPlan(run:any,accountId:string):Promise<{plan:VerticalPlan|null;planError:string|null}>{
  if(!run?.profile)return {plan:null,planError:'任务缺少主题画像'};
  try{return {plan:await (await this.ai.vertical({runId:run.id,accountId})).plan(run.profile,Array.isArray(run.seed_samples)?run.seed_samples:[]),planError:null};}
  catch(e){return {plan:null,planError:(e instanceof Error?e.message:String(e)).slice(0,200)};}
 }

 private async seedRead(ctx:SessionContext,job:JobRow):Promise<JobResult>{
  const [run]=await this.store.query('SELECT request FROM runs WHERE id=$1',[job.run_id]);
  const seeds=(run?.request?.seeds??[]) as string[];
  const evidence:ProfileEvidence[]=[],skipped:Record<string,number>={};let reads=0;
  // R44: the seed reads share the account's daily profile-read budget with verification. Each real read is counted at
  // once; without budget for ALL seeds nothing is read; a stop part-way (budget race, restriction, interruption) never
  // writes seed_evidence — a partial read is never presented as the complete seed evidence.
  const left=async()=>Math.max(0,config.verifyDailyProfileLimit-(await this.store.day(ctx.account.id,ctx.today)).profile_reads);
  if(await left()<seeds.length)throw new AppError('seed_read_budget',`该账号今日主页读取额度不足（需 ${seeds.length} 次），未读取参考主页`,409);
  for(const url of seeds){
   const username=url.toLowerCase().replace(/^https:\/\/(?:www\.)?instagram\.com\//,'').replace(/\/$/,'');
   if(reads)await ctx.ig.page.waitForTimeout(humanBetween(20_000,45_000));
   if(await left()<=0)throw new AppError('seed_read_budget',`读取 ${reads}/${seeds.length} 个参考主页后今日额度用完；未写入参考证据`,409);
   const r=await readProfile(ctx.ig,username,{about:false});reads++;
   await this.store.bumpDay(ctx.account.id,ctx.today,{profile_reads:1});
   if(r.status==='ok'&&r.evidence)evidence.push(r.evidence);else skipped[r.reason??'unknown']=(skipped[r.reason??'unknown']??0)+1;
  }
  await this.store.query('UPDATE runs SET seed_evidence=$2::jsonb,updated_at=now() WHERE id=$1',[job.run_id,JSON.stringify(evidence)]);
  return {seeds:evidence.length,read:reads,skipped};
 }
}
