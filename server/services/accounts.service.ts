import {styleRunSql} from './style-evidence';
import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {config} from '../config';
import {AppError} from '../core/errors';
import {newApiToken,tokenHash} from '../core/security';
import {dayIn,maskUsername} from '../core/util';
import {parseDuckDelivery} from '../procurement/account-duck-client';
import {HostsService} from './hosts.service';
import {JobsService} from './jobs.service';
import {ProxiesService} from './proxies.service';
import {Store} from './store';
import {recoverFirstLogin} from './first-login-recovery';
import {parseImportedCookies} from '../instagram/identity';

@Injectable()
export class AccountsService{
 constructor(@Inject(Store) private store:Store,@Inject(JobsService) private jobs:JobsService,@Inject(HostsService) private hosts:HostsService,@Inject(ProxiesService) private proxies:ProxiesService){}
 async list(){
  const rows=await this.store.query(`SELECT a.id,a.username,a.status,a.status_reason,a.source,a.country,a.timezone,a.registration_country,a.topic->>'themeLabel' AS topic,a.bit_profile_id IS NOT NULL AS has_profile,
   a.ever_logged_in,a.login_hold IS NOT NULL AS login_hold,a.warmup_started_on,a.ready_at,a.cooldown_until,a.last_session_at,a.session_saved_at,p.label AS proxy_label,p.status AS proxy_status,p.exit_ip AS proxy_exit_ip,p.id AS proxy_ref,h.name AS host,
   j.kind AS job_kind,j.state AS job_state,j.stage AS job_stage,j.stage_at AS job_stage_at,
   EXISTS (SELECT 1 FROM account_days d WHERE d.account_id=a.id AND d.day=(now() AT TIME ZONE coalesce(a.timezone,'UTC'))::date AND d.restricted AND d.restriction='rate_limited') AS rate_limited_today,
   st.target_style AS style_label,st.seeds AS style_seeds,st.kind AS style_kind,rs.seeds AS run_seeds,rs.mode AS run_mode,
   (SELECT r.id FROM runs r WHERE r.state NOT IN ('completed','partial','failed','cancelled') AND r.account_ids ? a.id::text ORDER BY r.created_at DESC LIMIT 1) AS task_run
   FROM accounts a LEFT JOIN proxies p ON p.id=a.proxy_id LEFT JOIN hosts h ON h.id=a.host_id
   LEFT JOIN jobs j ON j.account_id=a.id AND j.state IN ('queued','running')
   LEFT JOIN LATERAL (SELECT t.style->>'targetStyle' AS target_style,t.seeds,t.kind FROM account_trainings t WHERE t.account_id=a.id AND (t.success OR t.kind='manual_evidence') ORDER BY t.success DESC,t.created_at DESC LIMIT 1) st ON true
   LEFT JOIN LATERAL (SELECT r.request->'seeds' AS seeds,r.request->>'mode' AS mode FROM runs r WHERE r.account_ids ? a.id::text AND jsonb_array_length(coalesce(r.request->'seeds','[]'::jsonb))>0
    AND ${styleRunSql('r','a.id')} ORDER BY r.created_at DESC LIMIT 1) rs ON true
   WHERE a.status NOT IN ('retired','credential_rejected') ORDER BY a.created_at DESC`);
  // R58: the proxy column falls back to the exit IP, then a short proxy reference (never the endpoint or its credentials).
  // R77 (user decision 2026-10-22): the list shows each account's style and only whether it is in a task (unavailable)
  // or not (available); retired / credential-rejected accounts are never used again and are not listed.
  // R79: without a training record the style comes from the latest run in which the account REALLY ran a session (the
  // same rule as the account selection); a run it was only listed in gives no style.
  const at=(v:unknown)=>(v as string[]).slice(0,3).map(x=>'@'+String(x).replace(/^https:\/\/www\.instagram\.com\//,'').replace(/\/$/,'')).join(' ');
  const modeLabel:Record<string,string>={explore:'获取推荐',explore_training:'探索训练',quick:'快速',long:'长周期'};
  return rows.map(({job_kind,job_state,job_stage,job_stage_at,style_label,style_seeds,style_kind,run_seeds,run_mode,task_run,...r})=>({...r,username:maskUsername(r.username),
   style:style_label?{label:String(style_label),trained:style_kind!=='manual_evidence',source:'training'}
    :Array.isArray(style_seeds)&&style_seeds.length?{label:at(style_seeds),trained:style_kind!=='manual_evidence',source:style_kind==='manual_evidence'?'manual':'training'}
    :Array.isArray(run_seeds)&&run_seeds.length?{label:at(run_seeds),trained:false,source:'run',runMode:modeLabel[String(run_mode??'long')]??String(run_mode)}:null,
   task:task_run||job_kind?{runId:task_run??null,job:job_kind??null}:null,available:!task_run&&!job_kind,
   activeJob:job_kind?{kind:job_kind,state:job_state,stage:job_stage??null,stageAt:job_stage_at?new Date(job_stage_at).toISOString():null}:null,
   loginView:loginView(r as {status:string;login_hold:boolean},job_kind?{kind:job_kind,state:job_state,stage:job_stage??null}:null)}));
 }

 /**
  * R53 read-only activity of one account: daily counters, its last jobs (no payload) and the run events tagged with this
  * account (login stages and outcomes). Nothing here contains credentials, cookies, codes or page content.
  */
 async activity(id:string){
  await this.store.account(id);
  const days=await this.days(id);
  const jobs=(await this.store.query("SELECT id,kind,state,run_id,error_code,message,stage,stage_at,started_at,finished_at,created_at FROM jobs WHERE account_id=$1 ORDER BY created_at DESC LIMIT 10",[id]))
   .map((j:any)=>({...j,message:j.message?String(j.message).slice(0,300):null}));
  const events=await this.store.query("SELECT run_id,step,level,message,at,data->>'jobId' AS job_id,data->>'stage' AS stage FROM run_events WHERE data->>'accountId'=$1 ORDER BY id DESC LIMIT 20",[id]);
  return {days,jobs,events};
 }

 /**
  * R53: the run a MANUAL account action belongs to — only when exactly one unfinished run lists the account now (and,
  * when the account carries an admin hold naming a run, it is that run). 0 or several → null (never guessed from history).
  */
 async manualRunFor(a:{id:string;login_hold?:string|null}):Promise<string|null>{
  const runs=await this.store.query("SELECT id FROM runs WHERE state NOT IN ('completed','partial','failed','cancelled') AND account_ids ? $1",[a.id]);
  if(runs.length!==1)return null;
  const held=/^[a-z_]+:([0-9a-f-]{36})$/.exec(a.login_hold??'')?.[1];
  return held&&held!==runs[0].id?null:runs[0].id;
 }
 /** Manual import: lines of 用户名:密码:2FA only. Cookies / sessionids are rejected by design. */
 async importLines(body:unknown){
  const input=z.object({lines:z.string().min(1).max(65536),registrationCountry:z.string().regex(/^[A-Z]{2}$/).optional(),country:z.string().regex(/^[A-Z]{2}$/).optional()}).strict().parse(body);
  if(/sessionid|ds_user_id|csrftoken/i.test(input.lines))throw new AppError('session_import_forbidden','不接受 sessionid/Cookie 导入，请只提供 用户名:密码:2FA');
  // File order is kept (accounts are used top to bottom: created_at order); blank / whitespace-only lines are skipped.
  const rows=input.lines.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  let creds;try{creds=parseDuckDelivery(rows.join('\n'),rows.length);}catch{throw new AppError('import_format','每行格式须为 用户名:密码:2FA密钥');}
  let added=0,skipped=0;const existing:{username:string;status:string;reason:string|null}[]=[];
  for(const c of creds){
   // R104: say WHICH account already exists and in what state (a retired one is not listed on the accounts page)
   const [had]=await this.store.query('SELECT username,status,status_reason FROM accounts WHERE username=$1',[c.username.toLowerCase()]);
   if(had){skipped++;existing.push({username:maskUsername(had.username),status:had.status,reason:had.status_reason??null});continue;}
   await this.store.insertAccount({username:c.username,credentials:{username:c.username,password:c.password,totpSecret:c.twoFactor},source:'manual',registrationCountry:input.registrationCountry??null,country:input.country??null});added++;
  }
  return {added,skipped,...(existing.length?{existing}:{})};
 }
 /**
  * R104 (user decision 2026-10-25: accounts editable on the page): a new password and / or 2FA secret for one account
  * (the username never changes — it is the identity). Refused while a job uses the account; nothing is queued, no login
  * happens, the status and the counters stay as they are (a login needs its own explicit action).
  */
 /**
  * R115 (user decision 2026-10-27: "商家会给我cookie，能用cookie去登吗"): the supplier's session of a never-logged-in
  * account, imported as cookies (JSON export or Cookie header), sealed like our own session backup. The next login of
  * the account restores it and checks the identity — no password or 2FA code is typed (see SessionRunner.recoverLogin).
  * Refused while a job runs, for a dead account, or once the account has logged in (its own backup is never replaced).
  * Audited with the cookie names only (never values).
  */
 async importCookies(id:string,body:unknown){
  const input=z.object({cookies:z.string().min(10).max(100_000),confirm:z.literal(true)}).strict().parse(body);
  const a=await this.store.account(id);
  if(['retired','credential_rejected'].includes(a.status))throw new AppError('account_state',`账号状态 ${a.status}，不能导入会话`,409);
  if(a.ever_logged_in)throw new AppError('account_logged_in','账号已登录过：保留系统自己的会话备份，不导入外部 cookie',409);
  const job=await this.jobs.active(id);
  if(job)throw new AppError('account_busy',`账号有排队或进行中的任务（${job.kind}），请先取消再导入`,409);
  const p=parseImportedCookies(input.cookies);
  if(!p.ok)throw new AppError('cookies_invalid',`Cookie 无法使用：${p.reason}`,400);
  await this.store.tx(async sql=>{
   await sql.query('UPDATE accounts SET session_cipher=$2,session_saved_at=now(),updated_at=now() WHERE id=$1',[id,this.store.vault.seal(p.backup)]);
   await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'session_imported',$3::jsonb)",[randomUUID(),id,JSON.stringify({source:'supplier',cookies:p.names,count:p.backup.cookies.length,at:new Date().toISOString()})]);
  });
  return {ok:true,cookies:p.backup.cookies.length,names:p.names,next:'下一次登录（账号页“登录”或任务首登）只恢复这份会话并核验本人，不输入密码或验证码'};
 }
 async update(id:string,body:unknown){
  const input=z.object({password:z.string().min(1).max(256).optional(),totpSecret:z.string().trim().transform(v=>v.toUpperCase().replace(/\s+/g,'')).pipe(z.string().regex(/^[A-Z2-7]{16,128}={0,6}$/,'2FA 密钥须为 Base32（A–Z、2–7）')).optional()}).strict()
   .refine(v=>v.password!==undefined||v.totpSecret!==undefined,'至少修改密码或 2FA 密钥其中一项').parse(body);
  const a=await this.store.account(id);
  const job=await this.jobs.active(id);
  if(job)throw new AppError('account_busy',`账号有排队或进行中的任务（${job.kind}），请先取消再修改`,409);
  const c=this.store.credentials(a as any);
  await this.store.query('UPDATE accounts SET credentials_cipher=$2,updated_at=now() WHERE id=$1',[id,this.store.vault.seal({...c,...(input.password!==undefined?{password:input.password}:{}),...(input.totpSecret!==undefined?{totpSecret:input.totpSecret}:{})})]);
  await this.store.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'credentials_edited',$3::jsonb)",[randomUUID(),id,JSON.stringify({password:input.password!==undefined,totpSecret:input.totpSecret!==undefined,actor:'admin'})]);
  return {ok:true};
 }
 async action(id:string,action:string){
  const a=await this.store.account(id);
  switch(action){
   // R56: never retire an account while its job runs (cancel it first); the released proxy binding is kept as history.
   case 'retire':{
    const job=await this.jobs.active(id);
    if(job)throw new AppError('account_busy',`账号有排队或进行中的任务（${job.kind}），请先取消再停用`,409);
    await this.store.setStatus(id,'retired','admin');if(a.proxy_id)await this.proxies.releaseAfterRejectedFirstLogin(id,false);return {ok:true};
   }
   case 'clear_cooldown':return this.clearCooldown(a);
   // A human finished the IP/network review: back to the status before the hold. Counters are not touched, so the
   // one-submission-per-day rule still applies to the day of the failed submit.
   // R45: only the status changes (audited on the account's unfinished runs); nothing is queued and no password is
   // typed — a login needs its own explicit action.
   case 'release_review':{
    if(a.status!=='ip_network_review')throw new AppError('not_in_review','账号不在 IP/网络排查中');
    const to=(a.status_before_cooling as any)??'provisioned';
    await this.store.setStatus(id,to,'admin_release_review',{status_before_cooling:null});
    for(const r of await this.store.query("SELECT id FROM runs WHERE state NOT IN ('completed','partial','failed','cancelled') AND account_ids ? $1",[id]))
     await this.store.event(r.id,'login',`${maskUsername(a.username)}：管理员结束 IP/网络排查，状态恢复为 ${to}（原因 ${a.status_reason||'—'}）；未排登录、未提交密码，计数保留（同一天仍只允许一次提交）`,'warn',{accountId:id,actor:'admin',action:'release_review',from:'ip_network_review',to});
    return {ok:true};
   }
   // R45: explicit human recovery of a first login stuck in "logging_in" (strict check, audited; no password typed).
   case 'recover_first_login':return recoverFirstLogin(this.store,a,'admin');
   // R53: a manual login is attributed to the account's single unfinished run (stages and outcome in its timeline).
   case 'login':if(!['provisioned','warming','ready'].includes(a.status))throw new AppError('account_state','当前状态不能登录');return {jobId:await this.jobs.enqueue('login',id,{priority:5,runId:await this.manualRunFor(a)})};
   case 'warmup':return {jobId:await this.jobs.enqueue('warmup',id,{priority:5})};
   case 'provision':return {jobId:await this.jobs.enqueue('provision',id,{priority:5,payload:{country:a.country??'US'}})};
   case 'restore_proxy':{
    if(a.status!=='proxy_lost'||!a.proxy_id)throw new AppError('account_state','仅代理异常的账号可恢复');
    // R59 review: an account stopped by a FAILED exit probe is restored only by the measured "重检出口" (never by a click).
    if(a.status_reason==='egress_unverified')throw new AppError('use_egress_recheck','该账号是出口探测失败停止的：请使用「重检出口」（实测出口通过后才恢复），未做修改',409);
    await this.store.query("UPDATE proxies SET status='bound',status_message='管理员确认出口恢复' WHERE id=$1",[a.proxy_id]);
    await this.store.setStatus(id,a.ever_logged_in?(a.ready_at?'ready':'warming'):'provisioned','admin_restore_proxy');return {ok:true};
   }
   case 'close_profile':{if(!a.host_id||!a.bit_profile_id)throw new AppError('no_profile','账号没有环境');await this.hosts.cloudPc.closeProfile(await this.store.hostRef(a.host_id),a.bit_profile_id);return {ok:true};}
  }
  throw new AppError('unknown_action','未知操作');
 }

 /**
  * Explicit human release of a cooling account. A day flagged by a restriction can only be released when that
  * restriction is rate_limited (R27: user cancelled the next-day lock for 429); any other restriction stays. Counters
  * (logins / login_attempts / totp_submits) are never touched; the original restriction event stays in run_events
  * and the release itself is audited on every active run of the account.
  */
 private async clearCooldown(a:Awaited<ReturnType<Store['account']>>){
  const today=dayIn(a.timezone??'UTC'),day=await this.store.day(a.id,today);
  const rateLimit=day.restricted&&day.restriction==='rate_limited';
  // A previous manual restoration may already have restored warming/ready while leaving today's 429 flag set.
  if(a.status!=='cooling'&&!(rateLimit&&['warming','ready','provisioned'].includes(a.status)))throw new AppError('not_cooling','账号不在冷却中，也没有可解除的今日限流');
  if(await this.jobs.active(a.id)||this.jobs.inFlight(a.id))throw new AppError('account_busy','账号任务尚未结束，请稍后解除限制',409);
  if(day.restricted&&day.restriction!=='rate_limited')throw new AppError('restriction_not_clearable',`今天的限制为 ${day.restriction}，不能人工解除`,409);
  if(rateLimit)await this.store.query('UPDATE account_days SET restricted=false WHERE account_id=$1 AND day=$2',[a.id,today]);// restriction text kept as history
  const back=a.status!=='cooling'?a.status:a.status_before_cooling==='logging_in'?'provisioned':(a.status_before_cooling as any)??'warming';
  await this.store.setStatus(a.id,back,rateLimit?'admin_clear_rate_limit':'admin_clear_cooldown',{cooldown_until:null});
  if(rateLimit){
   const runs=await this.store.query("SELECT id FROM runs WHERE account_ids @> $1::jsonb AND state NOT IN ('completed','partial','failed','cancelled')",[JSON.stringify([a.id])]);
   for(const r of runs)await this.store.event(r.id,'restriction',`${maskUsername(a.username)}：人工解除接口限流（rate_limited），可重试；今日提交计数不变，原限制记录保留`,'warn',{action:'admin_clear_rate_limit',day:today});
  }
  return {ok:true,clearedRateLimit:rateLimit};
 }
 async days(id:string){return this.store.query('SELECT day,sessions,warmup_sessions,collect_sessions,likes,follows,profile_reads,logins,restricted,restriction FROM account_days WHERE account_id=$1 ORDER BY day DESC LIMIT 30',[id]);}

 // API keys
 async keys(){return this.store.query('SELECT id,name,prefix,scopes,created_at,last_used_at,revoked_at FROM api_keys ORDER BY created_at DESC');}
 async createKey(body:unknown){
  const input=z.object({name:z.string().trim().min(1).max(60),scopes:z.array(z.enum(['runs:read','runs:write'])).min(1).default(['runs:read','runs:write'])}).strict().parse(body);
  const token=newApiToken(),secret=newApiToken().replace('ck_','whsec_'),id=randomUUID();
  await this.store.query('INSERT INTO api_keys(id,name,token_hash,prefix,scopes,webhook_secret_cipher) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[id,input.name,tokenHash(token),token.slice(0,10),JSON.stringify(input.scopes),this.store.vault.seal(secret)]);
  return {id,token,webhookSecret:secret,note:'明文只显示这一次'};
 }
 async revokeKey(id:string){await this.store.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1',[id]);return {ok:true};}

 // AI feedback (docs §11.4)
 async feedback(body:unknown){
  const input=z.object({candidateId:z.string().uuid(),expected:z.enum(['accepted','rejected','correct']),note:z.string().max(500).default('')}).strict().parse(body);
  const [c]=await this.store.query('SELECT id,run_id,username,source,label,caption,stage,verdict,reason,feed_decision,verify_decision,country FROM candidates WHERE id=$1',[input.candidateId]);
  if(!c)throw new AppError('candidate_not_found','候选不存在',404);
  const [run]=await this.store.query('SELECT profile,request FROM runs WHERE id=$1',[c.run_id]);
  const stage=c.verify_decision?'recommendation_filter':'feed_matching';
  await this.store.query('INSERT INTO ai_feedback(id,candidate_id,run_id,stage,expected,note,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',
   [randomUUID(),c.id,c.run_id,stage,input.expected,input.note,JSON.stringify({candidate:c,profile:run?.profile,country:run?.request?.country??null})]);
  return {ok:true};
 }
 async dashboard(){
  const [accounts,proxies,runs,jobs]=await Promise.all([
   this.store.query('SELECT status,count(*)::int AS n FROM accounts GROUP BY status'),
   this.store.query('SELECT status,country,count(*)::int AS n FROM proxies GROUP BY status,country'),
   this.store.query('SELECT state,count(*)::int AS n FROM runs GROUP BY state'),
   this.store.query("SELECT kind,state,count(*)::int AS n FROM jobs WHERE created_at>now()-interval '1 day' GROUP BY kind,state")]);
  return {accounts,proxies,runs,jobs,flags:{scheduler:config.schedulerEnabled,followEnabled:config.warmup.followEnabled,readyAfterDays:config.warmup.readyAfterDays}};
 }
}

/**
 * R53 page view of the login state: an active login job wins ("登录进行中 · 阶段"); the admin hold shows "等待人工登录"
 * only while the account is provisioned and no job runs (after a failed login the status and its reason say what happened).
 */
export function loginView(a:{status:string;login_hold:boolean},job:{kind:string;state:string;stage:string|null}|null){
 if(job?.kind==='login')return {state:'login_active' as const,jobState:job.state,stage:job.stage};
 if(a.login_hold&&a.status==='provisioned'&&!job)return {state:'waiting_manual' as const};
 return null;
}
