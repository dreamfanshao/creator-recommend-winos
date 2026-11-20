import {Inject,Injectable} from '@nestjs/common';
import type {BrowserContext,Page} from 'playwright';
import {config} from '../config';
import {AppError,EgressError,RestrictionError,type RestrictionCode,type RestrictionEvidence} from '../core/errors';
import {describeEvidence,restrictionFromText,restrictionFromUrl} from '../instagram/restriction';
import {closedTargetError,ConnectionWatch,isTargetClosed,type ConnectionDiag} from '../infra/connection-watch';
import {log} from '../core/logger';
import {dayIn} from '../core/util';
import {IP_REVIEW_REASONS,NON_VERDICT_REASONS,TOTP_PENDING_REASONS} from '../domain/account-state';
import type {CloudPcClient} from '../infra/cloud-pc-client';
import {verifyEgress} from '../infra/egress';
import {exportSession,restoreSession,verifyOwnIdentity,type SessionBackup} from '../instagram/identity';
import {continueFromTotpPage,dismissSaveLoginInfo,isConfirmedTotpPage,loginWithPassword,totpDiag,type LoginOutcome} from '../instagram/login';
import {InstagramPage} from '../instagram/web-page';
import {URLS} from '../instagram/selectors';
import {CLOUD_PC} from './hosts.service';
import {ProxiesService} from './proxies.service';
import {Store,type AccountRow} from './store';

export type SessionKind='login'|'warmup'|'collect'|'verify'|'seed_read'|'quick'|'explore_train'|'adopt_session';
export type SessionContext={account:AccountRow;ig:InstagramPage;context:BrowserContext;today:string;userId:string;
 /** R40: redacted connection lifecycle of this session (page/context/CDP/SSH close times and which came first). */
 connection?:()=>Promise<ConnectionDiag>};
/**
 * R53: `jobId` lets the session record its current fixed stage on the job (page/queue visibility).
 * R54: `noPassword` — an existing session may be restored from our own encrypted cookie backup, but NO password or 2FA
 * code is ever typed: if the profile/backup cannot prove the account's identity, the session stops (explicit resample).
 */
export type SessionOptions={kind:SessionKind;minutes:number;runId?:string|null;cancelled?:()=>Promise<boolean>;jobId?:string|null;noPassword?:boolean;
 /**
  * R60 manual takeover: once the body was reached (egress + identity verified), the session ends — success, cancellation
  * or a body error that is not a restriction / closed transport — by ONE normal load of /explore/ instead of parking the
  * page, and the window is never closed by this session (not even on a shared proxy). The browser handle and the job
  * lease are released as usual, so nothing of ours keeps acting in that window.
  */
 handoff?:boolean;
 /** R60: the verified handoff outcome (null when no handoff was attempted), e.g. to put it into the training report. */
 onHandoff?:(result:HandoffResult|null)=>Promise<void>;
 /**
  * R61 explicit 2FA continuation (admin "继续原 2FA"): the session may ONLY continue a confirmed 2FA page already open in
  * this profile (today's password submission, no code pressed yet). Not on such a page → stop at once (totp_context_lost)
  * without navigating, without typing a password and without a code.
  */
 totpResume?:boolean};
/**
 * R53 review: the job stages and login states that may be recorded — a FIXED allowlist (session steps, `body:<kind>`
 * for the known session kinds, the login hooks and every credentials_<transition> of classifyLoginState). Any other
 * value becomes the fixed code 'unknown' (never the raw text, neither on the job nor in an event message).
 */
/** R56: polling interval while confirming a peer window on a shared proxy closed (tests shorten it). */
export const PEER_CLOSE_POLL={ms:1000};
const SESSION_KINDS:readonly SessionKind[]=['login','warmup','collect','verify','seed_read','quick','explore_train','adopt_session'];
const CREDENTIAL_STATES=['logged_in','totp','incorrect_password','account_not_found','login_information_rejected','checkpoint','email_verification','phone_verification','suspended','pending'];
export const JOB_STAGES:ReadonlySet<string>=new Set([
 'totp_resume','open_home','post_login','identity','login','identity_after_login',...SESSION_KINDS.map(k=>`body:${k}`),
 'typing_credentials','credentials_prefilled','submitting_credentials',...CREDENTIAL_STATES.map(s=>`credentials_${s}`),'typing_totp','submitting_totp','totp_cleared_unsubmitted',
]);
export function jobStageCode(stage:string):string{return JOB_STAGES.has(stage)?stage:'unknown';}
/**
 * R54 review: no password or 2FA code is ever typed in this session — the explicit option (the resample), or the account
 * is held after a restore from a manual pause (`restored_pause:<run>`), which also covers that job's automatic transport
 * resume (startAt collect/verify) and later verify jobs: the original session proves the identity or the session stops.
 */
export function passwordForbidden(account:{login_hold?:string|null},options:SessionOptions){return options.kind==='adopt_session'||!!options.noPassword||/^restored_pause:/.test(account.login_hold??'');}

/** R45: step errors a closed page / CDP / SSH transport can surface as (re-classified only with a close signal). */
const CLOSURE_MASKABLE=['page_changed','page_changed_before_click','control_detached','control_hidden','control_offscreen','page_obstructed','ambiguous_control','login_step_failed','login_form_unavailable'];
/** R76: restrictions that end an account (a ban or a verification wall) — retired, replaced by a new purchase. */
export const BANNED_RESTRICTIONS:readonly string[]=['checkpoint','challenge','suspended','email_verification','phone_verification'];
const ALLOWED:Record<SessionKind,string[]>={quick:['warming','ready'],explore_train:['warming','ready'],adopt_session:['cooling','provisioned','logging_in'],login:['provisioned','logging_in'],warmup:['warming','ready'],collect:['ready','warming'],verify:['ready','warming'],seed_read:['ready','warming']};

/**
 * The only path into a browser (docs §8.2). Enforces, in order: account state and cooldown, daily restriction
 * flag, BitBrowser open quota, egress verification, restriction guard, identity, cookie backup.
 */
@Injectable()
export class SessionRunner{
 constructor(@Inject(Store) private store:Store,@Inject(CLOUD_PC) private cloudPc:CloudPcClient,@Inject(ProxiesService) private proxies:ProxiesService){}

 async run<T>(accountId:string,options:SessionOptions,body:(ctx:SessionContext)=>Promise<T>):Promise<T>{
  let account=await this.store.account(accountId);
  if(!ALLOWED[options.kind].includes(account.status))throw new AppError('account_state',`账号状态 ${account.status} 不能执行 ${options.kind}`,409);
  // R64: only the adoption of a manually restored session may open an account whose cooling is a "2FA pending" (non-verdict)
  // one — to VERIFY it read-only; it never types credentials (noPassword, and a never-logged-in account stops at not_logged_in).
  const adoptable=options.kind==='adopt_session'&&(account.status!=='cooling'||TOTP_PENDING_REASONS.includes(account.status_reason));
  if(options.kind==='adopt_session'&&!adoptable)throw new AppError('account_state',`冷却原因 ${account.status_reason} 不能接纳手动会话`,409);
  if(account.cooldown_until&&Date.parse(account.cooldown_until)>Date.now()&&!adoptable)throw new AppError('account_cooling','账号冷却中',409);
  if(!account.proxy_id||!account.bit_profile_id||!account.host_id||!account.timezone||!account.locale||!account.country)throw new AppError('account_unprovisioned','账号未绑定代理或环境',409);
  const today=dayIn(account.timezone),day=await this.store.day(accountId,today);
  // R76 (user decision 2026-10-21: no cooling): only a ban / verification wall today stops new sessions; a temporary
  // restriction ended its own session and does not hold the account for the rest of the day.
  if(day.restricted&&BANNED_RESTRICTIONS.includes(day.restriction??''))throw new AppError('restricted_today',`账号今天被封或需人工验证（${day.restriction}），不再开会话`,409);
  const host=await this.store.hostRef(account.host_id),proxy=await this.store.proxy(account.proxy_id),hostRow=await this.store.host(account.host_id);
  // R60: a proxy explicitly configured for parallel sessions (ProxySharingService) runs different accounts at once; it never
  // waits for, nor closes, a peer window. Every other proxy keeps the R56 rules below.
  const parallel=(proxy as any).parallel_sessions===true;
  // R56: never two browser sessions on one proxy (shared proxy): the job claim keeps them serial; checked again here.
  if(!parallel){
   const [peer]=await this.store.query("SELECT 1 FROM jobs j JOIN accounts x ON x.id=j.account_id WHERE j.state='running' AND j.kind<>'provision' AND x.proxy_id=$1 AND j.account_id<>$2 AND j.lease_until>now() LIMIT 1",[account.proxy_id,accountId]);
   if(peer)throw new AppError('proxy_busy','同一代理上另一个账号的会话正在进行，未打开浏览器',409);
  }
  // R56: on a SHARED proxy no other account's window may be open while this one runs (an expired lease can leave one):
  // an idle peer window is closed and its exit confirmed (strict); anything unconfirmed waits (proxy_busy).
  const shared=Number((proxy as any).share_limit??1)>1;
  if(shared&&!parallel)await this.closePeerWindows(account.proxy_id,accountId);
  const handle=await this.cloudPc.acquire(host,account.bit_profile_id);
  const ig=new InstagramPage(handle.page,Date.now()+options.minutes*60_000,options.cancelled);
  const watch=new ConnectionWatch(handle.page,handle.context,handle.browser,handle.tunnel),connection=()=>watch.settled();
  let egressFailed=false;
  // Set when a login ends on a confirmed 2FA page without a code press: that page is kept (not parked) for a continue.
  const keep={totpPage:false};
  // R60 handoff: the body was reached (identity verified) and nothing ended the session as a restriction / closure.
  const end={body:false,blocked:false};
  try{
   // 1. Red line: verify egress before any Instagram request of this session.
   try{
    const egress=await verifyEgress(handle.context,handle.page,{country:proxy.country,timezone:proxy.timezone,locale:proxy.locale,exitIp:proxy.exit_ip,hostPublicIp:hostRow.public_ip},config.egressProbeUrl);
    await this.proxies.markEgress(proxy.id,'bound','出口核验通过',egress.ip);
   }catch(e){
    if(e instanceof EgressError){
     egressFailed=true;
     await this.egressFailure(e,proxy.id,account,options);
    }
    throw e;
   }
   await this.store.bumpDay(accountId,today,{sessions:1});
   await this.store.query('UPDATE accounts SET last_session_at=now() WHERE id=$1',[accountId]);
   // 2. Instagram, identity and (re)login.
   let userId:string;
   if(options.kind==='login'&&await isConfirmedTotpPage(ig)){
    // R54 review: a held/resample session never presses a 2FA code either.
    if(passwordForbidden(account,options))throw new AppError('session_not_restored','原会话无法确认本人，已停止；未输入密码或验证码',409);
    // The profile still shows the confirmed 2FA page of today's password submission: continue there. Navigating
    // home would lose that context; the password is never typed again.
    this.stage(ig,options,'totp_resume');
    userId=await this.resumeTotp(ig,handle.context,account,options,today,keep);
    account=await this.store.account(accountId);
    this.stage(ig,options,'body:'+options.kind);end.body=true;
    const result=await body({account,ig,context:handle.context,today,userId,connection});
    await this.backup(handle.context,accountId,userId);
    return result;
   }
   if(options.kind==='adopt_session'){
    // R64 verify-only adoption of a manually restored session: the current page is checked AS IT IS — a login / 2FA /
    // onetap page stops here and stays untouched (a challenge URL stops through the guard as a restriction). Only a tab
    // that is not on Instagram at all is taken to /explore/. Identity is verified on the current page (viewer data, else
    // one read-only profile request). Never: loginWithPassword, continueFromTotpPage, restoreSession, cookie changes.
    this.stage(ig,options,'adopt_check');
    const at=(()=>{try{return new URL(ig.page.url());}catch{return null;}})();
    if(!at||at.hostname!=='www.instagram.com'){await ig.goto(URLS.explore);}
    await ig.guard(false);
    const path=new URL(ig.page.url()).pathname;
    if(/^\/accounts\/(?:login|onetap)/.test(path)||await isConfirmedTotpPage(ig))
     throw new AppError('session_not_adoptable','当前窗口停在登录/2FA/保存登录信息页面，未接纳；页面保持原样，未输入任何凭据',409,{page:/two_factor|two_step_verification/.test(path)?'totp':/onetap/.test(path)?'onetap':'login'});
    let verified:string;
    try{verified=(await verifyOwnIdentity(ig,account.username)).userId;}
    catch(e){
     if(e instanceof AppError&&e.code==='logged_out')throw new AppError('session_not_adoptable','窗口内没有 Instagram 登录会话，未接纳；页面保持原样，未输入任何凭据',409);
     throw e;
    }
    this.stage(ig,options,'body:'+options.kind);end.body=true;
    const result=await body({account,ig,context:handle.context,today,userId:verified,connection});
    await this.backup(handle.context,accountId,verified);
    return result;
   }
   if(options.kind==='login'&&options.totpResume){
    const diag=await totpDiag(ig);
    if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：继续原 2FA：窗口不在已确认的 2FA 页面，已停止；未导航、未输入密码或验证码`,'warn',{accountId,jobId:options.jobId??null,stage:'totp_context_lost',diag});
    throw new AppError('totp_context_lost','继续原 2FA：窗口不在已确认的 2FA 页面；未导航、未输入密码或验证码，今日计数保留',409,{diag});
   }
   this.stage(ig,options,'open_home');await ig.goto(URLS.home);await ig.dismissKnownDialogs();
   // An existing session can also land on the full-page "Save your login info?" prompt: same rule as after a login.
   this.stage(ig,options,'post_login');
   const prompt=await dismissSaveLoginInfo(ig);
   if(prompt.state==='unresolved')await this.stopOnUnresolvedPrompt(account,today,prompt.reason,options,null);
   this.stage(ig,options,'identity');
   try{userId=(await verifyOwnIdentity(ig,account.username)).userId;}
   catch(e){
    // Only a profile WITHOUT an Instagram session may be logged in (cookie restore or password). A present session
    // whose identity cannot be confirmed (identity_unverified) or belongs to someone else (identity_mismatch) stops
    // here: its cookies are never overwritten and no credentials are typed into it.
    if(e instanceof AppError&&e.code==='identity_unverified')throw new AppError('identity_unverified','环境内已有 Instagram 会话但无法确认是该账号，已停止；未覆盖会话、未输入账号',409);
    if(!(e instanceof AppError)||e.code!=='logged_out')throw e;
    this.stage(ig,options,'login');
    userId=await this.recoverLogin(ig,handle.context,account,options,today,keep);
    account=await this.store.account(accountId);
   }
   this.stage(ig,options,'body:'+options.kind);end.body=true;
   const result=await body({account,ig,context:handle.context,today,userId,connection});
   await this.backup(handle.context,accountId,userId);
   return result;
  }catch(e){
   if(e instanceof RestrictionError||e instanceof EgressError||isTargetClosed(e)||ig.page.isClosed())end.blocked=true;
   if(e instanceof RestrictionError)await this.restrict(account,today,e.restriction,options.runId,e.evidence);
   // R40: a closed page/CDP/SSH transport is reported as such (transport_closed / browser_target_closed), never as a
   // restriction, with redacted close times. The profile window is not closed by us; nothing is retried.
   let err:unknown=e;
   if(isTargetClosed(e)){const d=await watch.settled();log.warn('session_target_closed',{accountId,stage:ig.guardian.stage,...d});err=closedTargetError(d);}
   // R45: an operational step error (page changed, control gone, login step…) raised while the page / CDP / SSH
   // connection had actually closed IS that closure (real case 05:28:02: SSH tunnel exit 255, "page_changed" 3 ms
   // later). Only with an observed close signal; an ordinary navigation error keeps its own code.
   else if(e instanceof AppError&&!(e instanceof RestrictionError)&&CLOSURE_MASKABLE.includes(e.code)){
    const d=await watch.settled();
    if(d.verdict!=='unknown'){log.warn('session_target_closed',{accountId,stage:ig.guardian.stage,originalCode:e.code,...d});err=closedTargetError(d,{details:{originalCode:e.code}});}
   }
   if(options.kind==='login'&&!(err instanceof RestrictionError))await this.afterFirstLoginFailure(account,err,options).catch(x=>log.warn('first_login_release_failed',{accountId,error:x instanceof Error?x.name:'Error'}));
   throw err;
  }finally{
   watch.detach();
   // Never an extra Instagram request after the body: success, failure, restriction and cancellation all
   // park the work page on about:blank, so an idle open profile cannot keep talking to Instagram (e.g. if the
   // proxy drops between sessions). A failed egress check also closes the profile through BitBrowser.
   ig.detach();
   if(ig.guardian.appShell.count){
    const {count,first}=ig.guardian.appShell;
    log.warn('app_shell_429',{accountId,count,evidence:first});
    if(options.runId)await this.store.event(options.runId,'app_shell',`Instagram 页面框架请求 /ajax/bulk-route-definitions/ 返回 429 共 ${count} 次（${describeEvidence(first)}）；属于静态路由定义，不视为账号限制`,'warn',{count,evidence:first}).catch(()=>{});
   }
   // R60 review: a handoff counts only when /explore/ really shows a grid; login / restriction / blank pages do not.
   const handoff=options.handoff&&end.body&&!end.blocked&&!egressFailed&&!keep.totpPage?await handoffPage(handle.page):null;
   const handedOff=!!handoff?.ok;
   if(handoff&&!handoff.ok){
    log.warn('session_handoff_failed',{accountId,reason:handoff.reason});
    if(handoff.restriction)await this.restrict(account,today,handoff.restriction,options.runId,{source:'page_url',httpStatus:null,host:'www.instagram.com',route:'explore',resourceType:'document',method:'GET',stage:'handoff'}).catch(()=>{});
    if(options.runId)await this.store.event(options.runId,options.kind,`${account.username.slice(0,3)}***：未能把窗口交接在 /explore/（${handoff.reason}），未显示为已交接；页面已停放，窗口未关闭`,'warn',{jobId:options.jobId??null,handoff:false,reason:handoff.reason}).catch(()=>{});
   }
   if(options.onHandoff)await options.onHandoff(handoff).catch(()=>{});
   if(keep.totpPage){
    log.warn('totp_page_kept',{accountId});
    if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：停在已确认的 2FA 页面（未提交验证码），页面保留以便继续；不重输密码`,'warn').catch(()=>{});
   }else if(handedOff){
    log.info('session_handoff',{accountId});
    if(options.runId)await this.store.event(options.runId,options.kind,`${account.username.slice(0,3)}***：会话结束，窗口保留在 /explore/ 供人工检查（后台已停止操作，任务租约随任务结束释放）`,'info',{jobId:options.jobId??null,handoff:true}).catch(()=>{});
   }else if(options.kind!=='adopt_session')await parkPage(handle.page);// R64: an adoption never parks the user's page
   handle.release();
   if(egressFailed)await this.cloudPc.closeProfile(host,account.bit_profile_id!).catch(()=>log.warn('egress_close_failed',{accountId}));
   // R56: a session on a shared proxy closes its own window before the job ends (the serial lock is released only after
   // the browser stopped — never an idle window of one account next to the next account's session). R60: not on a proxy
   // configured for parallel sessions, and never a window handed off for manual inspection.
   else if(shared&&!parallel&&!keep.totpPage&&!handedOff&&options.kind!=='adopt_session')await this.cloudPc.closeProfile(host,account.bit_profile_id!).catch(()=>log.warn('shared_proxy_close_failed',{accountId}));
  }
 }

 /** Logged out: restore our own cookie backup first; password login only for the first login or once per day. */
 private async recoverLogin(ig:InstagramPage,context:BrowserContext,account:AccountRow,options:SessionOptions,today:string,keep:{totpPage:boolean}):Promise<string>{
  // R115 (user decision 2026-10-27: "能用cookie去登吗"): a never-logged-in account with a saved session can only hold the
  // session imported from its supplier (our own backup is made after a login). It is logged in by restoring that session
  // and the same identity check (viewer data / own profile id) — never a password or 2FA code, also not when it fails.
  if(!account.ever_logged_in&&account.session_saved_at){
   const [row]=await this.store.query('SELECT session_cipher FROM accounts WHERE id=$1',[account.id]);
   let userId:string;
   try{
    if(!row?.session_cipher)throw new AppError('logged_out','没有导入的会话',409);
    await restoreSession(context,this.store.vault.open<SessionBackup>(row.session_cipher));
    await ig.goto(URLS.home);await ig.dismissKnownDialogs();
    const prompt=await dismissSaveLoginInfo(ig);
    if(prompt.state==='unresolved')await this.stopOnUnresolvedPrompt(account,today,prompt.reason,options,null);
    userId=(await verifyOwnIdentity(ig,account.username)).userId;
   }catch(e){
    if(e instanceof RestrictionError||!(e instanceof AppError)||!['logged_out','identity_unverified','identity_mismatch'].includes(e.code))throw e;
    if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：导入的商家会话没能登录（${e.code}），已停止；未输入密码或验证码`,'warn',{accountId:account.id,jobId:options.jobId??null,stage:'imported_session_rejected',code:e.code});
    throw new AppError('imported_session_rejected',`导入的商家会话没能登录（${e.code}）：cookie 可能已失效或不是这个账号；未输入密码或验证码`,409,{code:e.code});
   }
   await this.store.query("UPDATE accounts SET ever_logged_in=true,last_login_at=now(),warmup_started_on=coalesce(warmup_started_on,$2::date),login_hold=CASE WHEN login_hold LIKE 'explore_training:%' THEN login_hold ELSE NULL END WHERE id=$1",[account.id,today]);
   await this.store.setStatus(account.id,'warming','supplier_session_ok');
   log.info('imported_session_login',{accountId:account.id});
   return userId;
  }
  if(account.ever_logged_in){
   // Red line 3: an account never logs in from two profiles on the same day. A profile rebuilt today waits.
   if(account.profile_created_on===today&&account.last_login_at&&dayIn(account.timezone!,new Date(account.last_login_at))===today)throw new AppError('profile_new_today','该账号今天已在旧环境登录过，新环境明天再登录',409);
   const [row]=await this.store.query('SELECT session_cipher FROM accounts WHERE id=$1',[account.id]);
   if(row?.session_cipher){
    try{await restoreSession(context,this.store.vault.open<SessionBackup>(row.session_cipher));await ig.goto(URLS.home);return (await verifyOwnIdentity(ig,account.username)).userId;}
    catch(e){if(e instanceof RestrictionError)throw e;log.warn('session_restore_failed',{accountId:account.id});}
   }
  }else if(options.kind!=='login')throw new AppError('not_logged_in','账号尚未完成首登',409);
  // R54: the explicit resample never types a password or 2FA code: no identity from the profile or our backup → stop.
  if(passwordForbidden(account,options)){
   if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：原会话无法确认本人（环境与保存的会话都未通过身份核验），已停止；未输入密码或验证码`,'warn',{accountId:account.id,jobId:options.jobId??null,stage:'session_not_restored'});
   throw new AppError('session_not_restored','原会话无法确认本人，已停止；未输入密码或验证码',409);
  }
  // At most one real credential submission per account and proxy-local day — first logins included.
  const day=await this.store.day(account.id,today);
  if(day.logins>=1&&day.totp_pending)throw new AppError('totp_context_lost','该账号今天的密码已提交并到达 2FA 页面，但窗口已不在该页面：需要恢复登录上下文；未重输密码，未清除今日提交计数',409);
  if(day.logins>=1)throw new AppError('login_submitted_today','该账号今天已提交过一次登录，明天再试',409);
  if(account.status==='provisioned')await this.store.setStatus(account.id,'logging_in');
  await this.store.bumpDay(account.id,today,{login_attempts:1});
  const creds=await this.store.accountCredentials(account.id);
  const outcome=await loginWithPassword(ig,creds,{...this.loginHooks(account,options,today),beforeSubmit:()=>this.store.bumpDay(account.id,today,{logins:1})});
  return this.finishLogin(ig,context,account,options,today,outcome,keep);
 }

 /**
  * R45: a FIRST login that ended in an exception (verdict paths have already set their own status). Still "logging_in"
  * and no password or code was ever submitted for the account (all days: logins=0, totp_submits=0, no 2FA pending) →
  * back to "provisioned" (待首登); proxy, browser profile and counters untouched; a human may retry from the accounts
  * page (the orchestrator's own retry keeps its 6 h gap and 09–23 window). A password/code already submitted or a
  * pending 2FA page → kept as is, never re-submitted automatically, recorded for a human.
  */
 private async afterFirstLoginFailure(account:AccountRow,err:unknown,options:SessionOptions){
  const fresh=await this.store.account(account.id);
  if(fresh.ever_logged_in||fresh.status!=='logging_in')return;
  const code=err instanceof AppError?err.code:'error';
  const [d]=await this.store.query('SELECT coalesce(sum(logins),0)::int AS logins,coalesce(sum(totp_submits),0)::int AS totp,coalesce(bool_or(totp_pending),false) AS pending FROM account_days WHERE account_id=$1',[account.id]);
  const who=`${account.username.slice(0,3)}***`;
  if(d.logins===0&&d.totp===0&&!d.pending){
   await this.store.setStatus(account.id,'provisioned',`login_interrupted_before_submit:${code}`);
   if(options.runId)await this.store.event(options.runId,'login',`${who}：首登在提交密码前中断（${code}），未提交密码；账号回到“待首登”，代理、环境与计数保留；可在账号页人工重试，系统自动重试仍需间隔 6 小时且在代理时区 9–23 点`,'warn',{reason:code,submitted:false});
   return;
  }
  if(options.runId)await this.store.event(options.runId,'login',`${who}：首登中断（${code}）且此前已提交${d.totp?'密码和验证码':d.pending?'密码（停在 2FA 页面）':'密码'}，结果不明确：不自动重复提交，账号保持“登录中”，需人工核对`,'warn',{reason:code,submitted:true});
 }

 /**
  * R59: a failed probe (egress_unverified: the exit could not be measured) is NOT a confirmed mismatch — the proxy keeps
  * its status (the failure is noted); the account still stops (proxy_lost / egress_unverified: no login, no Instagram
  * request) until an explicit recheck measures the exit again. Confirmed mismatches are handled as before.
  */
 private async egressFailure(e:EgressError,proxyId:string,account:AccountRow,options:SessionOptions){
  if(e.code==='egress_unverified')await this.store.query('UPDATE proxies SET status_message=$2 WHERE id=$1',[proxyId,`出口探测失败（未能测得出口，非已确认不匹配）：${e.message}`.slice(0,300)]);
  else await this.proxies.markEgress(proxyId,'egress_mismatch',e.message);
  await this.store.setStatus(account.id,'proxy_lost',e.code);
  if(options.runId)await this.store.event(options.runId,'egress',`${account.username.slice(0,3)}***：${e.message}${e.code==='egress_unverified'?'（未确认不匹配；需在账号页「重检出口」）':''}`,'error');
 }
 /** R56: close (and confirm) the windows of the OTHER accounts on this shared proxy; unconfirmed → proxy_busy. */
 private async closePeerWindows(proxyId:string,accountId:string){
  for(const p of await this.store.query('SELECT bit_profile_id,host_id,login_hold FROM accounts WHERE proxy_id=$1 AND id<>$2 AND bit_profile_id IS NOT NULL AND host_id IS NOT NULL',[proxyId,accountId])){
   const ref=await this.store.hostRef(p.host_id);
   let running:boolean;
   try{running=await this.cloudPc.profileRunning(ref,p.bit_profile_id);}catch{throw new AppError('proxy_busy','无法确认共用代理的另一个账号窗口已关闭，未打开浏览器',409);}
   if(!running)continue;
   // R60: a window kept for manual inspection after a training is never closed automatically: wait instead.
   if(isHandoffHold(p.login_hold))throw new AppError('proxy_busy','共用代理的另一个账号窗口正保留供人工检查（训练后接管），未关闭、未打开浏览器',409);
   try{await this.cloudPc.closeProfile(ref,p.bit_profile_id);}catch{throw new AppError('proxy_busy','共用代理的另一个账号窗口仍在运行且无法关闭，未打开浏览器',409);}
   let closed=false;
   for(let i=0;i<6&&!closed;i++){try{closed=!await this.cloudPc.profileRunning(ref,p.bit_profile_id);}catch{break;}if(!closed)await new Promise(r=>setTimeout(r,PEER_CLOSE_POLL.ms));}
   if(!closed)throw new AppError('proxy_busy','共用代理的另一个账号窗口关闭后仍未确认退出，未打开浏览器',409);
  }
 }
 /** R53: the page stage (unchanged guardian behaviour) plus the job's fixed stage code. */
 private stage(ig:InstagramPage,options:SessionOptions,stage:string){ig.setStage(stage);void this.jobStage(options,stage);}
 private async jobStage(options:SessionOptions,stage:string){
  if(!options.jobId)return;
  await this.store.query('UPDATE jobs SET stage=$2,stage_at=now() WHERE id=$1',[options.jobId,jobStageCode(stage)]).catch(()=>{});
 }
 private loginHooks(account:AccountRow,options:SessionOptions,today:string){
  // R53: each login state is also the job's stage; run events carry {accountId, jobId, stage} (typing states: stage only).
  return {record:async(state:string)=>{
   const code=jobStageCode(state);await this.jobStage(options,code);
   if(options.runId&&!/^typing_/.test(code))await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：${code}`,'info',{accountId:account.id,jobId:options.jobId??null,stage:code});},
   // A real code press: count it and close the pending 2FA marker (never a second press the same day).
   beforeTotpSubmit:async()=>{await this.store.bumpDay(account.id,today,{totp_submits:1});await this.store.setTotpPending(account.id,today,false);}};
 }

 /**
  * Continue a confirmed 2FA page left by today's password submission. Requires that submission (logins>=1) and no code
  * press yet today (totp_submits=0). Counters are never reset; credentials are not typed.
  */
 private async resumeTotp(ig:InstagramPage,context:BrowserContext,account:AccountRow,options:SessionOptions,today:string,keep:{totpPage:boolean}):Promise<string>{
  const day=await this.store.day(account.id,today);
  if(day.logins<1)throw new AppError('totp_page_without_submit','窗口停在 2FA 页面，但今天没有本系统的密码提交记录；未输入验证码',409);
  if(day.totp_submits>=1)throw new AppError('totp_submitted_today','该账号今天已提交过一次验证码，未再次提交',409);
  if(account.status==='provisioned')await this.store.setStatus(account.id,'logging_in');
  const creds=await this.store.accountCredentials(account.id);
  if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：从已确认的 2FA 页面继续（不重输密码）`);
  const outcome=await continueFromTotpPage(ig,creds.totpSecret,this.loginHooks(account,options,today));
  return this.finishLogin(ig,context,account,options,today,outcome,keep);
 }

 private async finishLogin(ig:InstagramPage,context:BrowserContext,account:AccountRow,options:SessionOptions,today:string,outcome:LoginOutcome,keep:{totpPage:boolean}):Promise<string>{
  // Ended on a confirmed 2FA page without pressing a code: keep the page and mark the day, so a later login job
  // continues there instead of typing the password again.
  if(!outcome.ok&&TOTP_PENDING_REASONS.includes(outcome.reason)&&await isConfirmedTotpPage(ig)){
   keep.totpPage=true;await this.store.setTotpPending(account.id,today,true);
  }
  const back=account.ever_logged_in?(account.status==='logging_in'?'warming':account.status):'provisioned';
  if(!outcome.ok&&IP_REVIEW_REASONS.includes(outcome.reason)){
   // Wrong-password / unknown-account / generic "login information" text: IP/network review first. The original
   // code stays in status_reason (evidence); the cause is NOT confirmed. Account, proxy and the day's submission
   // counter are kept. The status is held for a human (no scheduler release), so the password is never re-submitted
   // automatically; a run replaces the account meanwhile.
   const message=`${outcome.message}；按测试规则优先排查 IP/网络，原因未确认`;
   await this.store.setStatus(account.id,'ip_network_review',outcome.reason,{cooldown_until:null,status_before_cooling:back});
   if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：${message}；不判为坏号，保留账号与代理，不自动重新提交，等待人工排查`,'warn',{reason:outcome.reason,triage:'ip_network_review'});
   throw new AppError(outcome.reason,message,409,{reason:outcome.reason,triage:'ip_network_review'});
  }
  if(!outcome.ok&&NON_VERDICT_REASONS.includes(outcome.reason)){
   // No explicit verdict (unconfirmed result, local TOTP timing): keep account and proxy. R98 (user decision 2026-10-23:
   // "把这个今天不能登录的冷却去掉"): no cooling until tomorrow — the account keeps its usable status (the reason stays as
   // evidence); a kept 2FA page is continued by the next first login (no password again).
   await this.store.setStatus(account.id,back as any,outcome.reason,{cooldown_until:null,status_before_cooling:null});
   // R61: a 2FA recognition failure carries the page's redacted structure (evidence for a precise fix).
   const diag=outcome.diag?{diag:outcome.diag}:{};
   if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：${outcome.message}；不判为坏号，不冷却${keep.totpPage?'；2FA 页面已保留，下次首登直接接着这个页面（不重输密码）':''}`,'warn',{reason:outcome.reason,triage:'login_unconfirmed',totpPageKept:keep.totpPage,...diag});
   throw new AppError(outcome.reason,outcome.message,409,{reason:outcome.reason,totpPageKept:keep.totpPage,...diag});
  }
  if(!outcome.ok){
   // Extra verification (email/phone/checkpoint after the credentials or the 2FA code), TOTP rejected, suspended:
   // this account is no longer used; the run takes the next account. Never "cooling until tomorrow".
   await this.store.setStatus(account.id,'credential_rejected',outcome.reason);
   if(!account.ever_logged_in)await this.proxies.releaseAfterRejectedFirstLogin(account.id,config.proxyReuseAfterRejectedFirstLogin);
   if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：${outcome.message}；该账号已停止使用，等待替换账号`,'warn',{reason:outcome.reason});
   throw new AppError('credential_rejected',outcome.message,409,{reason:outcome.reason});
  }
  // Logged in (password, or password + 2FA). First decline the "Save your login info?" page like a person, then
  // verify the identity. Until it is verified nothing is backed up and nothing is collected; a restriction here (e.g.
  // a real 429 on the identity lookup) still stops the session and is recorded by run()'s handler — never retried.
  let userId:string;
  try{
   this.stage(ig,options,'post_login');
   const prompt=await dismissSaveLoginInfo(ig);
   if(prompt.state==='unresolved')await this.stopOnUnresolvedPrompt(account,today,prompt.reason,options,back);
   this.stage(ig,options,'identity_after_login');
   userId=(await verifyOwnIdentity(ig,account.username)).userId;
  }catch(e){
   const code=e instanceof RestrictionError?e.restriction:e instanceof AppError?e.code:'error';
   const totp=(await this.store.day(account.id,today)).totp_submits>0;
   log.warn('identity_pending_after_login',{accountId:account.id,code,totp});
   if(options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：登录已通过${totp?'（2FA 已通过）':''}，身份待核验（${code}），已停止；未备份会话、未采集，不重放密码或验证码`,'warn',{identity:'pending',code,totp});
   throw e;
  }
  await this.backup(context,account.id,userId);
  const first=!account.ever_logged_in;
  // R46: a successful login ends any explicit login hold (the run may then continue normally).
  // R60: a training hold (explore_training:<run>) survives the login — it keeps automatic warmups and other runs away.
  await this.store.query("UPDATE accounts SET ever_logged_in=true,last_login_at=now(),warmup_started_on=coalesce(warmup_started_on,$2::date),login_hold=CASE WHEN login_hold LIKE 'explore_training:%' THEN login_hold ELSE NULL END WHERE id=$1",[account.id,today]);
  if(first||account.status==='logging_in')await this.store.setStatus(account.id,'warming','first_login_ok');
  return userId;
 }

/**
  * Still on the "Save your login info?" prompt: not a credential verdict. No identity request, no backup, no
  * collection; keep account and proxy and cool down like any unconfirmed result (the browser keeps its session).
  */
 private async stopOnUnresolvedPrompt(account:AccountRow,today:string,reason:string,options:SessionOptions,back:string|null):Promise<never>{
  // R76 (user decision 2026-10-21): no cooling — this session stops; the account keeps its status.
  if(back===null&&options.runId)await this.store.event(options.runId,'login',`${account.username.slice(0,3)}***：已有会话停在“保存登录信息”页面（${reason}），身份待核验，已停止；未请求身份信息、未采集；不冷却`,'warn',{identity:'pending',code:'save_login_prompt_unresolved'});
  throw new AppError('save_login_prompt_unresolved',`“保存登录信息”页面未能关闭（${reason}），未请求身份信息；不是凭据结论，本次会话停止（不冷却）`,409,{reason});
 }

 private async backup(context:BrowserContext,accountId:string,userId:string){
  try{const backup=await exportSession(context,userId);await this.store.query('UPDATE accounts SET session_cipher=$2,session_saved_at=now() WHERE id=$1',[accountId,this.store.vault.seal(backup)]);}
  catch{log.warn('session_backup_skipped',{accountId});}
 }

 /**
  * Restriction: stop the session now and flag the day (red line 7: nothing continues in a restricted session).
  * R76 (user decision 2026-10-21: no cooling — a banned account is replaced by a new purchase and a new training):
  * a ban / verification wall (checkpoint, challenge, suspended, e-mail / phone verification) retires a logged-in account
  * (its proxy slot is freed; the next task buys and trains a new one when no account fits); before the first login it
  * stays credential_rejected as before. A temporary one (rate_limited, please_wait, action_blocked, login_required) only
  * stops this session: no cooling, no pause — the account keeps its status and the next task may use it.
  */
 private async restrict(account:AccountRow,today:string,code:string,runId?:string|null,evidence:RestrictionEvidence|null=null){
  await this.store.query('UPDATE account_days SET restricted=true,restriction=$3 WHERE account_id=$1 AND day=$2',[account.id,today,code]);
  const fresh=await this.store.account(account.id);
  const banned=BANNED_RESTRICTIONS.includes(code);
  if(banned&&!fresh.ever_logged_in){
   await this.store.setStatus(account.id,'credential_rejected',code);await this.proxies.releaseAfterRejectedFirstLogin(account.id,config.proxyReuseAfterRejectedFirstLogin);
  }else if(banned&&!['credential_rejected','retired'].includes(fresh.status)){
   await this.store.setStatus(account.id,'retired',`restricted:${code}`,{cooldown_until:null,status_before_cooling:null});
  }
  log.warn('restriction',{accountId:account.id,code,evidence});
  if(runId){
   const now=(await this.store.account(account.id)).status;
   const after=now==='credential_rejected'?'已停止使用，等待替换账号':now==='retired'?'账号被封或需人工验证：已停用（不冷却）；之后的任务没有合适账号时会自动买新号重新训练':'本次会话已停止；不冷却，之后的任务可继续使用该账号';
   await this.store.event(runId,'restriction',`${account.username.slice(0,3)}*** 触发 ${code}（${describeEvidence(evidence)}），${after}`,'warn',{code,evidence});
  }
 }
}

/** R60: the account hold that marks a training's window as kept for manual inspection. */
export const HANDOFF_HOLD_PREFIX='explore_training:';
export function isHandoffHold(hold:string|null|undefined){return typeof hold==='string'&&hold.startsWith(HANDOFF_HOLD_PREFIX);}

export type HandoffResult={ok:boolean;reason:string;url:string|null;tiles:number;restriction?:RestrictionCode;
 /** Time the handoff itself took (separate from the training time). */
 ms:number;at:string};
/** R60: how long the handoff waits for the /explore/ grid to render after the page load. */
export const HANDOFF_GRID_WAIT={ms:15_000,pollMs:500};
/**
 * R60 review: ONE normal load of /explore/ for manual inspection, then verified: the final URL must be exactly
 * https://www.instagram.com/explore/ (not login / challenge / checkpoint / anything else), the visible text must not be a
 * restriction or verification surface, and real post tiles must be visible within HANDOFF_GRID_WAIT. Anything else is a
 * failed handoff with its reason (a restriction code when the URL or text shows one) — never reported as handed off.
 */
export async function handoffPage(page:Page):Promise<HandoffResult>{
 const started=Date.now(),at=new Date(started).toISOString();
 const fail=(reason:string,extra:Partial<HandoffResult>={}):HandoffResult=>({ok:false,reason,url:page.isClosed()?null:safeUrl(page.url()),tiles:0,...extra,ms:Date.now()-started,at});
 if(page.isClosed())return fail('page_closed');
 try{await page.goto(URLS.explore,{waitUntil:'domcontentloaded',timeout:30000});}catch{return fail('navigation_failed');}
 const end=Date.now()+HANDOFF_GRID_WAIT.ms;
 for(;;){
  if(page.isClosed())return fail('page_closed');
  const url=page.url(),r=restrictionFromUrl(url);
  if(r)return fail(`restriction_${r}`,{restriction:r});
  let u:URL|null=null;try{u=new URL(url);}catch{u=null;}
  if(!u||u.hostname!=='www.instagram.com')return fail('not_instagram');
  if(/^\/accounts\/login/.test(u.pathname))return fail('login_required');
  if(u.pathname!=='/explore/')return fail('not_explore');
  const text=await page.locator('body').innerText({timeout:3000}).catch(()=>'');
  const t=restrictionFromText(text.slice(0,4000));
  if(t)return fail(`restriction_${t}`,{restriction:t});
  const tiles=await page.locator('main a[href*="/p/"]:visible, main a[href*="/reel/"]:visible').count().catch(()=>0);
  if(tiles>0)return {ok:true,reason:'explore_grid_visible',url:safeUrl(url),tiles,ms:Date.now()-started,at};
  if(Date.now()>=end)return fail('grid_not_loaded');
  await page.waitForTimeout(HANDOFF_GRID_WAIT.pollMs).catch(()=>{});
 }
}
const safeUrl=(url:string)=>{try{const u=new URL(url);return u.origin+u.pathname;}catch{return null;}};

/** Leave the page on about:blank (no network). Exported for tests. */
export async function parkPage(page:{isClosed():boolean;url():string;goto(url:string,opts?:any):Promise<unknown>}){
 if(page.isClosed()||page.url()==='about:blank')return;
 await page.goto('about:blank',{timeout:10000}).catch(()=>{});
}
