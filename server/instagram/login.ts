import {log} from '../core/logger';
import {isTargetClosed} from '../infra/connection-watch';
import {AppError,RestrictionError,type RestrictionCode} from '../core/errors';
import {generateTotp} from '../core/totp';
import {randInt} from '../core/util';
import type {RejectionReason} from '../domain/account-state';
import {restrictionFromText,restrictionFromUrl,routeCategory} from './restriction';
import {LOGIN,URLS} from './selectors';
import type {Locator} from 'playwright';
import type {InstagramPage} from './web-page';
import type {Control} from './human';

export type Credentials={username:string;password:string;totpSecret:string};
/** `diag`: redacted structure of the 2FA page at a recognition failure (no text, no values) — evidence only. */
export type LoginOutcome={ok:true}|{ok:false;reason:RejectionReason;message:string;diag?:TotpDiag};
export type LoginHooks={record:(state:string)=>Promise<void>;now?:()=>number;
 /** Called once, right before the credential submit click (after typing and the final guard). Used to count
  *  real submissions separately from attempts that failed earlier. A throw here aborts without submitting. */
 beforeSubmit?:()=>Promise<void>;
 /** Called once, right before the verification-code press (after the validity and restriction checks). Used to
  *  count real code submissions per day. A throw here aborts without pressing. */
 beforeTotpSubmit?:()=>Promise<void>};
export type LoginStage='totp_resume'|'open_root'|'dismiss_dialogs'|'inspect_form'|'fallback_login_page'|'locate_form'|'type_username'|'type_password'|'verify_input'|'submit'|'await_result'|'totp';

/** Pure transition classifier used while watching the single submitted login (unit-tested). */
/** R61: the 2FA step's own path (/accounts/login/two_factor or /accounts/login/two_step_verification). */
export function isTotpUrl(url:string){try{const u=new URL(url);return u.hostname==='www.instagram.com'&&LOGIN.totpPath.test(u.pathname);}catch{return false;}}
export function classifyLoginState(input:{url:string;text:string;hasTotpInput:boolean;hasLoginForm:boolean;loggedIn:boolean}):
 'logged_in'|'totp'|'incorrect_password'|'account_not_found'|'login_information_rejected'|'checkpoint'|'email_verification'|'phone_verification'|'suspended'|'pending'{
 const url=restrictionFromUrl(input.url);
 if(url==='suspended')return 'suspended';
 if(url)return 'checkpoint';
 // Each wording keeps its own original code (evidence). All three go to IP/network review in the session runner: the
 // text alone does not prove the cause (an account reported as working elsewhere got the generic one too).
 if(LOGIN.incorrectPassword.test(input.text))return 'incorrect_password';
 if(LOGIN.noAccount.test(input.text))return 'account_not_found';
 if(LOGIN.loginInfoIncorrect.test(input.text))return 'login_information_rejected';
 // The 2FA page (input name=verificationCode, /accounts/login/two_factor) also says "Enter the code we sent to …" when
 // SMS is the default method: it is the TOTP step (switchable to the authenticator app), not a phone checkpoint.
 const text=restrictionFromText(input.text);
 // R61: the exact 2FA path counts only while the session cookies are absent — the SPA may keep the
 // two_step_verification URL after a successful code (the strict own-identity check still follows every login). It
 // stays BEFORE the email/phone wording, so the default SMS variant of the 2FA step is still the 2FA step (switchable to
 // the authenticator app); typing still requires the strict authenticator-app form.
 if(input.hasTotpInput||(!input.loggedIn&&isTotpUrl(input.url)))return 'totp';
 if(text==='email_verification'||text==='phone_verification'||text==='suspended')return text;
 if(text==='challenge')return 'checkpoint';
 if(input.loggedIn)return 'logged_in';
 // New authenticator-app page (R25): no verificationCode input, no two_factor URL — confirmed by its exact wording.
 // Checked after the session cookies: once both exist, the 2FA step is over even if its text is still on screen.
 if(LOGIN.authAppPage.test(input.text))return 'totp';
 return 'pending';
}

/**
 * R66 review: one page read on the four held login nodes right before the submit press — all still connected, both
 * fields and the button still inside the ORIGINAL form node, both fields still holding exactly the typed values.
 * Booleans only (the values never leave the page).
 */
export const SUBMIT_GUARD=([form,user,pass,btn,u,p]:[Element,Element,Element,Element,string,string])=>({
 connected:form.isConnected&&user.isConnected&&pass.isConnected&&btn.isConnected,
 sameForm:user.closest('form')===form&&pass.closest('form')===form&&btn.closest('form')===form,
 valuesOk:(user as HTMLInputElement).value===u&&(pass as HTMLInputElement).value===p});

/** Text of each form plus its parent container (where the inline credential error is rendered), bounded. */
export const LOGIN_AREA_TEXT=`(() => Array.from(document.forms).slice(0,5).map(f=>((f.parentElement||f).innerText||'')).join('\\n').slice(0,6000))()`;

async function snapshot(ig:InstagramPage){
 const page=ig.page;
 // surfaceText reads dialogs/alerts/headings (whole body only on short pages). The new root page is long (footer,
 // language list) and shows the credential error as plain text next to the form, so the login form areas are read
 // too. innerText never includes input values.
 const text=(await ig.surfaceText())+'\n'+await page.evaluate(LOGIN_AREA_TEXT).catch(()=>'');
 const fields=await page.evaluate(([t,u])=>({totp:!!document.querySelector(t),login:!!document.querySelector(u)}),[LOGIN.totpInput,LOGIN.username] as const).catch(()=>({totp:false,login:false}));
 const cookies=await page.context().cookies('https://www.instagram.com');
 const loggedIn=cookies.some(c=>c.name==='sessionid'&&c.value)&&cookies.some(c=>c.name==='ds_user_id'&&c.value);
 return {url:page.url(),text,hasTotpInput:fields.totp,hasLoginForm:fields.login,loggedIn};
}

/** Observe without acting for up to 60 s. Never types or presses Log in again. */
const BLOCKING_TEXT:RestrictionCode[]=['please_wait','action_blocked'];
/**
 * Every observation round while waiting for a login/TOTP result: a real restriction (business 429, restricted API
 * payload, challenge/checkpoint URL, cancellation/deadline, or a visible "Please wait"/"Action blocked") is raised as
 * RestrictionError instead of being waited out into login_unconfirmed. Nothing is re-typed or re-submitted.
 */
export async function pollGuard(ig:Pick<InstagramPage,'guard'|'guardian'|'page'>,text:string){
 await ig.guard(false);
 const code=restrictionFromText(text);
 if(code&&BLOCKING_TEXT.includes(code)){ig.guardian.trip(code,{source:'page_text',...routeCategory(ig.page.url())});await ig.guard(false);}
}

async function awaitTransition(ig:InstagramPage,timeoutMs=60000){
 const end=Date.now()+timeoutMs;
 for(;;){
  const s=await snapshot(ig);
  await pollGuard(ig,s.text);
  const state=classifyLoginState(s);
  if(state!=='pending')return state;
  if(Date.now()>end)return 'pending';
  await ig.page.waitForTimeout(2000);
 }
}

const reject=(reason:RejectionReason,message:string,diag?:TotpDiag):LoginOutcome=>({ok:false,reason,message,...(diag?{diag}:{})});
/** Minimum validity left at the moment Confirm is pressed. */
export const TOTP_SUBMIT_MARGIN_MS=5000;
/** An Instagram "wrong code" counts as a verdict only if at least this much validity was left at the press. */
export const TOTP_CONFIDENT_MS=10000;
/** Code fills per login: the first, plus one refill after clearing an unsubmitted, locally late code. One press max. */
export const TOTP_MAX_FILLS=2;

/**
 * First login with username + password + authenticator code (docs §8.3). One credential submission and at
 * most one TOTP submission; any checkpoint/email/phone verification ends with credential_rejected.
 * Credentials and codes never enter AI context, logs or events.
 */
export type LoginFieldInfo={name:string;type:string;visible:boolean;empty:boolean};
export type LoginButtonInfo={label:string;visible:boolean;kind:'button'|'role_button'|'submit_input'|'other'};
export type LoginFormInfo={fields:LoginFieldInfo[];buttons:LoginButtonInfo[]};
export type LoginFormChoice={ok:true;formIndex:number;userName:string;passName:string}|{ok:false;reason:string};

/** Runs in the page: structure only — names, types, visibility and emptiness. Field values never leave the page. */
export const INSPECT_LOGIN_FORMS=`(() => {
 const names=['username','email','password','pass'];
 const visible=(el)=>{ if(!el||el.type==='hidden') return false; const r=el.getBoundingClientRect(); const cs=getComputedStyle(el);
  return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none'&&el.offsetParent!==null; };
 return Array.from(document.forms).map(f=>({
  fields:Array.from(f.querySelectorAll('input')).filter(i=>names.includes((i.getAttribute('name')||'').toLowerCase()))
   .map(i=>({name:(i.getAttribute('name')||'').toLowerCase(),type:(i.getAttribute('type')||'text').toLowerCase(),visible:visible(i),empty:i.value===''})),
  buttons:Array.from(f.querySelectorAll('button,[role="button"],input[type="submit"]')).map(b=>({
   label:((b.getAttribute('aria-label')||b.innerText||b.value||'')+'').trim().slice(0,60),visible:visible(b),
   kind:b.tagName==='BUTTON'?'button':b.getAttribute('role')==='button'?'role_button':b.tagName==='INPUT'?'submit_input':'other'}))
 }));
})()`;

/**
 * Strict choice of the one login form (old or new layout). Exactly one form with login fields; in it exactly one
 * visible user field and one visible password field; every login field in the form (hidden duplicates included)
 * must be empty; exactly one visible "Log in" button (not "Log in with Facebook", not a hidden submit input).
 * Anything else returns a reason and nothing is typed.
 * R109: with prefilled, the chosen visible user / password fields may hold a value (the window stores the account and
 * BitBrowser may fill it in); every other login field must still be empty, and the caller proceeds only when the two
 * values are exactly this account's credentials (compared in the page, booleans only).
 */
export function chooseLoginForm(forms:LoginFormInfo[],opts:{prefilled?:boolean}={}):LoginFormChoice{
 const userNames=LOGIN.userFieldNames as readonly string[],passNames=LOGIN.passFieldNames as readonly string[];
 const isUser=(f:LoginFieldInfo)=>userNames.includes(f.name)&&['text','email','tel'].includes(f.type);
 const isPass=(f:LoginFieldInfo)=>passNames.includes(f.name)&&f.type==='password';
 const candidates=forms.map((form,formIndex)=>({form,formIndex})).filter(({form})=>form.fields.some(f=>f.visible&&isUser(f))&&form.fields.some(f=>f.visible&&isPass(f)));
 if(!candidates.length)return {ok:false,reason:'no_login_form'};
 if(candidates.length>1)return {ok:false,reason:'multiple_login_forms'};
 const {form,formIndex}=candidates[0];
 const users=form.fields.filter(f=>f.visible&&isUser(f)),passes=form.fields.filter(f=>f.visible&&isPass(f));
 if(users.length!==1)return {ok:false,reason:'ambiguous_user_field'};
 if(passes.length!==1)return {ok:false,reason:'ambiguous_password_field'};
 if(form.fields.some(f=>!f.empty&&!(opts.prefilled&&f.visible&&((isUser(f)&&f.name===users[0].name)||(isPass(f)&&f.name===passes[0].name)))))return {ok:false,reason:'non_empty_login_field'};
 const submits=form.buttons.filter(b=>b.visible&&(b.kind==='button'||b.kind==='role_button')&&LOGIN.submit.test(b.label));
 if(submits.length!==1)return {ok:false,reason:submits.length?'ambiguous_submit':'no_submit'};
 return {ok:true,formIndex,userName:users[0].name,passName:passes[0].name};
}

async function inspectLoginForms(ig:InstagramPage):Promise<LoginFormInfo[]>{
 return (await ig.page.evaluate(INSPECT_LOGIN_FORMS).catch(()=>[])) as LoginFormInfo[];
}

/**
 * Unexpected (non-AppError) failures become login_step_failed with the stage and error name only — never the raw
 * Playwright message (it can quote selectors/URLs) and never typed values. Restrictions and AppErrors pass through.
 */
export async function loginWithPassword(ig:InstagramPage,creds:Credentials,hooks:LoginHooks):Promise<LoginOutcome>{
 const at={stage:'open_root' as LoginStage};
 try{return await loginSteps(ig,creds,hooks,stage=>{at.stage=stage;});}
 catch(e){
  if(e instanceof AppError)throw e;
  // R45: a closed page/transport keeps its own error (SessionRunner classifies it with the connection diagnosis).
  if(isTargetClosed(e))throw e;
  const errorName=e instanceof Error?e.name:'Error';
  throw new AppError('login_step_failed',`登录步骤 ${at.stage} 发生异常（${errorName}）；未重复提交`,500,{stage:at.stage,errorName});
 }
}

async function loginSteps(ig:InstagramPage,creds:Credentials,hooks:LoginHooks,step:(s:LoginStage)=>void):Promise<LoginOutcome>{
 const page=ig.page,now=hooks.now??Date.now;
 if(!/^[A-Za-z0-9._]{1,30}$/.test(creds.username)||!/^[\x20-\x7e]{1,256}$/.test(creds.password))throw new AppError('credential_value_unsupported','凭据格式无法可靠输入，未提交');
 // The logged-out root page carries the login form (2026-10-18: direct /accounts/login/ navigation failed with
 // ERR_HTTP_RESPONSE_CODE_FAILURE while root rendered a normal form). Use root first; /accounts/login/ only as fallback.
 step('open_root');if(page.url()!==URLS.home)await ig.goto(URLS.home);
 step('dismiss_dialogs');await ig.dismissKnownDialogs();
 const already=await snapshot(ig);if(already.loggedIn)return {ok:true};
 step('inspect_form');let choice=chooseLoginForm(await inspectLoginForms(ig),{prefilled:true});
 if(!choice.ok&&choice.reason!=='no_login_form'){
  // A form exists but is ambiguous or pre-filled: stop. Navigating elsewhere must not be used to get around it.
  throw new AppError('login_form_unavailable',`首页登录表单不符合严格条件（${choice.reason}），未输入账号，也未改用其他登录页`);
 }
 if(!choice.ok){
  const rootReason=choice.reason;
  step('fallback_login_page');try{await ig.goto(URLS.login);await ig.dismissKnownDialogs();}
  catch(e){if(e instanceof RestrictionError)throw e;throw new AppError('login_form_unavailable',`首页未找到唯一的空登录表单（${rootReason}），登录页也无法打开；未输入账号`);}
  choice=chooseLoginForm(await inspectLoginForms(ig),{prefilled:true});
  if(!choice.ok)throw new AppError('login_form_unavailable',`未找到唯一的空登录表单（首页 ${rootReason}，登录页 ${choice.reason}）；未输入账号`);
 }
 step('locate_form');const form=page.locator('form').nth(choice.formIndex);
 const user=form.locator(`input[name="${choice.userName}"]:visible`),pass=form.locator(`input[name="${choice.passName}"]:visible`);
 if(await user.count()!==1||await pass.count()!==1)throw new AppError('login_form_unavailable','登录表单在定位时发生变化，未输入账号');
 const submit=form.getByRole('button',{name:LOGIN.submit});
 if(await submit.count()!==1)throw new AppError('login_form_unavailable','未找到唯一的登录按钮');
 await hooks.record('typing_credentials');
 // R66: the form, both fields and the Log in button are resolved ONCE right after the strict form check (unique match,
 // bounded by the measured link) and held until the press: the empty check, the clicks, the focus checks, every key, the
 // comparison and the submit click all use exactly these nodes — a replaced or moved control stops, never re-resolved.
 const held:import('playwright').ElementHandle[]=[];
 try{
  const formNode=await ig.human.hold(form,'login_form');held.push(formNode);
  const userNode=await ig.human.hold(user,'username');held.push(userNode);
  const passNode=await ig.human.hold(pass,'password');held.push(passNode);
  const submitNode=await ig.human.hold(submit,'login_submit');held.push(submitNode);
  if(await ig.human.isEmpty(userNode,'username')&&await ig.human.isEmpty(passNode,'password')){
   step('type_username');await ig.human.type(userNode,creds.username,'username');await ig.human.pause(400,1100);
   step('type_password');await ig.human.type(passNode,creds.password,'password');await ig.human.pause(600,1500);
  }else{
   // R109: the window's stored account was filled in by BitBrowser — accepted only when both fields hold exactly this
   // account's credentials; anything else (another account, a partial fill) stops without typing or clearing.
   if(!await ig.human.valueEquals(userNode,creds.username,'username')||!await ig.human.valueEquals(passNode,creds.password,'password'))
    throw new AppError('login_form_not_empty','登录表单里已有内容，且不是本账号的账号和密码；未输入、未清空、未提交');
   await hooks.record('credentials_prefilled');await ig.human.pause(600,1500);
  }
  // A dropped key must never produce a wrong-credential verdict: compare in the page (boolean only) before submitting.
  step('verify_input');
  if(!await ig.human.valueEquals(userNode,creds.username,'username')||!await ig.human.valueEquals(passNode,creds.password,'password'))
   throw new AppError('typed_value_mismatch','输入后的账号或密码与预期不一致（可能漏键），未提交');
  // R66: the submission is counted right before the press itself (after the button's geometry / hit-test / pointer move,
  // its uniqueness re-check and its final re-hit-test), so a control failure while preparing the click is never recorded
  // as a submission. Right before counting, the four original nodes must still be connected, the fields and the button
  // must still belong to the ORIGINAL form, and both fields must still hold exactly the typed values (booleans only).
  step('submit');await ig.guard(false);
  await ig.human.click(submitNode,{control:'login_submit',beforePress:async()=>{
   await ig.guard(false);
   const s=await ig.human.readNodes('login_submit','submit_guard',SUBMIT_GUARD,[formNode,userNode,passNode,submitNode,creds.username,creds.password] as any);
   if(!s.connected||!s.sameForm)throw new AppError('login_form_changed','提交前登录表单被替换或重排（账号框、密码框或登录按钮已不在原表单中），未点击、未提交',409,{connected:s.connected,sameForm:s.sameForm});
   if(!s.valuesOk)throw new AppError('typed_value_mismatch','提交前账号或密码已与输入不一致，未点击、未提交');
   await hooks.beforeSubmit?.();
   await hooks.record('submitting_credentials');
  }});
 }finally{for(const h of held)await h.dispose().catch(()=>{});}
 step('await_result');let state=await awaitTransition(ig);
 await hooks.record('credentials_'+state);
 if(state==='incorrect_password')return reject('incorrect_password','Instagram 提示密码错误，未重复提交');
 if(state==='account_not_found')return reject('account_not_found','Instagram 提示账号不存在，未重复提交');
 if(state==='login_information_rejected')return reject('login_information_rejected','Instagram 提示登录信息不正确，原因未确认，未重复提交');
 if(state==='checkpoint'||state==='email_verification'||state==='phone_verification')return reject(state,'首登触发验证（checkpoint/邮箱/手机），按规则换下一个号');
 if(state==='suspended')return reject('suspended','账号已被停用');
 if(state==='pending')return reject('login_unconfirmed','提交后 60 秒内页面没有明确结果，未重复提交');
 if(state==='totp'){
  step('totp');
  const result=await submitTotp(ig,creds.totpSecret,now,hooks);
  if(!result.ok)return result;
  state='logged_in';
 }
 await ig.dismissKnownDialogs();
 return {ok:true};
}

/** Whole visible page text, bounded (2FA pages are short). innerText never includes input values. */
export const TOTP_PAGE_TEXT=`(() => ((document.body&&document.body.innerText)||'').slice(0,6000))()`;
/** Runs in the page: structure only (no values) of every visible text-like input and every visible button label. */
export const INSPECT_TOTP_CONTROLS=`(() => {
 const visible=(el)=>{ if(!el||el.type==='hidden') return false; const r=el.getBoundingClientRect(); const cs=getComputedStyle(el);
  return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none'&&el.offsetParent!==null; };
 const textLike=(i)=>['text','tel','number'].includes((i.getAttribute('type')||'text').toLowerCase());
 const inputs=Array.from(document.querySelectorAll('input')).filter(i=>visible(i)&&textLike(i)&&!i.disabled&&!i.readOnly)
  .map(i=>({name:(i.getAttribute('name')||'').toLowerCase(),inForm:!!i.closest('form'),empty:i.value===''}));
 const buttons=Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"],input[type="button"]')).filter(visible)
  .map(b=>((b.getAttribute('aria-label')||b.innerText||b.value||'')+'').trim().slice(0,60));
 return {inputs,buttons};
})()`;
export type TotpControlsInfo={inputs:{name:string;inForm:boolean;empty:boolean}[];buttons:string[]};

/**
 * Strict choice on a confirmed authenticator-app page: exactly one visible, enabled text-like input on the whole page,
 * nameless (or verificationCode), inside a form and empty; exactly one visible button labelled exactly "Continue".
 * Anything else returns a reason and nothing is typed.
 */
export function chooseAuthAppTotp(info:TotpControlsInfo):{ok:true}|{ok:false;reason:string}{
 if(!info.inputs.length)return {ok:false,reason:'totp_input_missing'};
 if(info.inputs.length>1)return {ok:false,reason:'totp_input_ambiguous'};
 const [i]=info.inputs;
 if(i.name&&i.name!=='verificationcode')return {ok:false,reason:'totp_input_unexpected'};
 if(!i.inForm)return {ok:false,reason:'totp_input_not_in_form'};
 if(!i.empty)return {ok:false,reason:'totp_input_not_empty'};
 const next=info.buttons.filter(l=>LOGIN.totpContinue.test(l));
 if(next.length!==1)return {ok:false,reason:next.length?'totp_continue_ambiguous':'totp_continue_missing'};
 return {ok:true};
}

/** A confirmed 2FA page: the 2FA path (two_factor / two_step_verification), the legacy verificationCode input, or the authenticator-app wording. */
export async function isConfirmedTotpPage(ig:Pick<InstagramPage,'page'>):Promise<boolean>{
 const page=ig.page;
 if(!/^https:\/\/www\.instagram\.com\//.test(page.url()))return false;
 if(isTotpUrl(page.url()))return true;
 if(await page.locator(`${LOGIN.totpInput}:visible`).count().catch(()=>0)===1)return true;
 const text=String(await page.evaluate(TOTP_PAGE_TEXT).catch(()=>''));
 const r=restrictionFromText(text);
 return LOGIN.authAppPage.test(text)&&r!=='email_verification'&&r!=='phone_verification';
}

/**
 * R61: redacted structure of the current 2FA page for a recognition failure — path category, counts, input/button
 * structure (names, types, visibility, in-form, empty boolean, known labels only), our own wording flags. Never page
 * text or values.
 */
export const TOTP_DIAG_SCRIPT=`(() => {
 const vis=(el)=>{const r=el.getBoundingClientRect();const cs=getComputedStyle(el);return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none';};
 const body=(document.body&&document.body.innerText)||'';
 const known=/^(?:Continue|Confirm|Submit|Next|Try another way|Back|继续|确认|提交|続行|確認|送信|次へ|別の方法を試す|戻る)$/i;
 return {path:${LOGIN.totpPath}.test(location.pathname)?'totp_path':/^\\/accounts\\/login/.test(location.pathname)?'login':location.pathname==='/'?'root':'other',
  readyState:document.readyState,forms:document.forms.length,dialogs:document.querySelectorAll('[role="dialog"]').length,bodyTextLength:body.length,
  inputs:Array.from(document.querySelectorAll('input')).slice(0,12).map(i=>({name:(i.getAttribute('name')||'').toLowerCase().slice(0,30),type:(i.getAttribute('type')||'text').toLowerCase(),visible:vis(i),inForm:!!i.closest('form'),empty:i.value===''})),
  buttons:Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).slice(0,12).map(b=>{const l=((b.getAttribute('aria-label')||b.innerText||b.value||'')+'').trim();return {label:known.test(l)?l:l?'other':'',visible:vis(b),inForm:!!b.closest('form'),disabled:!!b.disabled||b.getAttribute('aria-disabled')==='true'};}),
  flags:{authAppPage:${LOGIN.authAppPage}.test(body),authApp:${LOGIN.authApp}.test(body),sms:${LOGIN.smsOrWhatsapp}.test(body)}};
})()`;
export type TotpDiag=Record<string,unknown>;
export async function totpDiag(ig:Pick<InstagramPage,'page'>):Promise<TotpDiag>{return await ig.page.evaluate(TOTP_DIAG_SCRIPT).catch(()=>({unreadable:true})) as TotpDiag;}

/**
 * R61 (real 2026-10-21, job 4d323984): the 2FA step was classified and the controls were looked up ONCE right away;
 * the page itself (restored later from history, unchanged) had exactly the supported authenticator-app structure. So
 * the lookup now waits (bounded) for the page to render: only "not rendered yet" reasons are retried; anything
 * ambiguous, pre-filled or unexpected stops at once (strictness unchanged). Restrictions/cancellation every round.
 */
export const TOTP_RENDER_WAIT={ms:20_000,pollMs:1000};
const RENDER_REASONS=['totp_page_unconfirmed','totp_input_missing','totp_continue_missing'];
type TotpControls={input:Locator;confirm:Locator;kind:'legacy'|'auth_app'};
/**
 * R97 (user decision 2026-10-23, real accounts prj*** / 0fb35cbf: the 2FA URL reached, readyState complete, but the page
 * stayed completely blank for the whole wait — no text, no form, no input): a still-blank 2FA page is reloaded in place
 * ONCE (same URL; no password, no code), then waited for again. Anything rendered (even unexpected) is never reloaded.
 */
export const isBlankTotpPage=(d:TotpDiag)=>d.path==='totp_path'&&d.bodyTextLength===0&&d.forms===0&&Array.isArray(d.inputs)&&d.inputs.length===0&&Array.isArray(d.buttons)&&d.buttons.length===0;
async function locateTotpControls(ig:InstagramPage):Promise<TotpControls|{reason:string;diag?:TotpDiag}>{
 let end=Date.now()+TOTP_RENDER_WAIT.ms,reloaded=false;
 for(;;){
  const r=await locateTotpControlsOnce(ig);
  if(!('reason' in r))return r;
  if(RENDER_REASONS.includes(r.reason)&&Date.now()>=end&&!reloaded){
   const d=await totpDiag(ig);
   if(isBlankTotpPage(d)){
    reloaded=true;
    log.warn('totp_blank_reload',{waitedMs:TOTP_RENDER_WAIT.ms});
    try{await ig.page.reload({waitUntil:'domcontentloaded',timeout:30_000});}catch{return {...r,diag:{...await totpDiag(ig),blankReload:'failed'}};}
    end=Date.now()+TOTP_RENDER_WAIT.ms;
    await pollGuard(ig,String(await ig.page.evaluate(TOTP_PAGE_TEXT).catch(()=>'')));
    continue;
   }
   return {...r,diag:d};
  }
  if(!RENDER_REASONS.includes(r.reason)||Date.now()>=end)return {...r,diag:{...await totpDiag(ig),...(reloaded?{blankReload:'done'}:{})}};
  await ig.page.waitForTimeout(TOTP_RENDER_WAIT.pollMs);
  await pollGuard(ig,String(await ig.page.evaluate(TOTP_PAGE_TEXT).catch(()=>'')));
 }
}

/** The code input and its submit control: legacy form (verificationCode + Confirm in the same form) or the new page. */
async function locateTotpControlsOnce(ig:InstagramPage):Promise<TotpControls|{reason:string}>{
 const page=ig.page;
 const legacy=page.locator(`${LOGIN.totpInput}:visible`);
 if(await legacy.count()>0){
  if(await legacy.count()!==1)return {reason:'totp_input_ambiguous'};
  const confirm=page.locator('form').filter({has:legacy}).getByRole('button',{name:LOGIN.totpConfirm});
  if(await confirm.count()!==1)return {reason:'totp_confirm_ambiguous'};
  return {input:legacy,confirm,kind:'legacy'};
 }
 const text=String(await page.evaluate(TOTP_PAGE_TEXT).catch(()=>''));
 if(!LOGIN.authAppPage.test(text))return {reason:'totp_page_unconfirmed'};
 const choice=chooseAuthAppTotp(await page.evaluate(INSPECT_TOTP_CONTROLS) as TotpControlsInfo);
 if(!choice.ok)return {reason:choice.reason};
 // Same structure through Playwright: the one text-like input in a form, the one accessible "Continue" button.
 const input=page.locator('form input:is(:not([type]),[type="text"],[type="tel"],[type="number"]):visible');
 const confirm=page.getByRole('button',{name:LOGIN.totpContinue});
 if(await input.count()!==1)return {reason:'totp_input_ambiguous'};
 if(await confirm.count()!==1)return {reason:'totp_continue_ambiguous'};
 return {input,confirm,kind:'auth_app'};
}

/**
 * R67: Human control errors that can happen on a confirmed 2FA page BEFORE a code exists (resolving, focusing the empty
 * input, parking the pointer on Confirm): nothing was typed or pressed. Never in this set: page_changed (a navigation),
 * restrictions, closed targets, cancellation, the deadline — they keep propagating as they are.
 */
export const TOTP_PRECODE_CONTROL_ERRORS:readonly string[]=['ambiguous_control','control_detached','control_hidden','control_offscreen','page_obstructed','page_changed_before_click','control_not_focused','control_not_empty','control_replaced','control_focus_lost'];
/** A located control momentarily not there: 0 matches at the hold count, or gone between that count and the resolve. */
function momentarilyAbsent(e:AppError){
 return (e.code==='ambiguous_control'&&e.details?.subStage==='count'&&e.details?.matches===0)||(e.code==='control_detached'&&e.details?.subStage==='resolve');
}
type PreCode={controls:TotpControls;input:import('playwright').ElementHandle;confirm:import('playwright').ElementHandle;point:{x:number;y:number}};
/**
 * R67 (real 2026-10-21, run 3fa20413 / login job 457cdeb5): the 2FA controls were located (exactly one Continue), then
 * holding Continue failed with ambiguous_control at its count — the number of matches was not recorded (R66) — and the
 * exception parked the confirmed 2FA page on about:blank (no pending mark). Now, before any code exists:
 *  - the input and Continue are resolved once (unique, bounded), the empty input is focused, the pointer parked on
 *    Continue — all on those nodes;
 *  - a located control momentarily absent (0 matches, or gone before its resolve) → the confirmed page is identified
 *    again (the same strict locateTotpControls), bounded by TOTP_RENDER_WAIT, restriction / cancellation / deadline
 *    checked every round; a different form kind stops;
 *  - any other Human control error (>1 match, not empty, not focused, covered, replaced …), or the bound reached, while
 *    the page is still a confirmed 2FA page → totp_form_unrecognized with redacted diagnostics (no verdict): the session
 *    keeps the page and marks the day "2FA pending" for an explicit continue. Not a confirmed 2FA page any more → the
 *    original error propagates (never treated as 2FA). Nothing is ever chosen by position or pressed by force.
 */
async function preCodeControls(ig:InstagramPage,first:TotpControls):Promise<PreCode|LoginOutcome>{
 const end=Date.now()+TOTP_RENDER_WAIT.ms,changes:Record<string,unknown>[]=[];
 let controls=first;
 for(;;){
  const held:import('playwright').ElementHandle[]=[];
  try{
   const input=await ig.human.hold(controls.input,'totp_input');held.push(input);
   const confirm=await ig.human.hold(controls.confirm,'totp_confirm');held.push(confirm);
   await ig.human.focusEmpty(input,'totp_input');
   const point=await ig.human.prepareClick(confirm,'totp_confirm');
   return {controls,input,confirm,point};
  }catch(e){
   for(const h of held)await h.dispose().catch(()=>{});
   if(!(e instanceof AppError)||e.constructor!==AppError||!TOTP_PRECODE_CONTROL_ERRORS.includes(e.code))throw e;
   const change={code:e.code,control:e.details?.control??null,subStage:e.details?.subStage??null,matches:e.details?.matches??null};
   changes.push(change);
   if(!await isConfirmedTotpPage(ig))throw e;
   if(!momentarilyAbsent(e)||Date.now()>=end)
    return reject('totp_form_unrecognized',`2FA 页面控件在定位后发生变化（${change.control}/${change.subStage}：${e.code}${change.matches!==null?`，匹配 ${change.matches} 个`:''}），未生成、未输入验证码；页面保留`,{...await totpDiag(ig),phase:'pre_code',changes});
   await ig.page.waitForTimeout(TOTP_RENDER_WAIT.pollMs);
   await pollGuard(ig,String(await ig.page.evaluate(TOTP_PAGE_TEXT).catch(()=>'')));
   const again=await locateTotpControls(ig);
   if('reason' in again)return reject('totp_form_unrecognized',`2FA 页面控件在定位后发生变化，重新识别未通过（${again.reason}），未生成、未输入验证码；页面保留`,{...(again.diag??{}),phase:'pre_code',changes});
   if(again.kind!==controls.kind)return reject('totp_form_unrecognized',`2FA 页面在定位后换成了另一种表单（${controls.kind} → ${again.kind}），未生成、未输入验证码；页面保留`,{...await totpDiag(ig),phase:'pre_code',changes});
   controls=again;
  }
 }
}

/**
 * R62: value-free counters of the events the code input received while we typed (keydown/keypress/beforeinput/input/
 * keyup/change), the value LENGTH, and the Continue control's disabled state. Installed on that one input only; read
 * back for diagnostics. Never the value itself.
 */
export const INPUT_EVENT_COUNTER=(el:Element)=>{
 const w=window as any;if(w.__r62Counter&&w.__r62Counter.el===el)return;
 const c={el,counts:{keydown:0,keypress:0,beforeinput:0,input:0,keyup:0,change:0} as Record<string,number>};
 for(const t of Object.keys(c.counts))el.addEventListener(t,()=>{c.counts[t]++;},true);
 w.__r62Counter=c;
};
export const INPUT_EVENT_READ=(el:Element)=>{const c=(window as any).__r62Counter;return {counts:c&&c.el===el?{...c.counts}:null,valueLength:(el as HTMLInputElement).value.length};};


/**
 * Continue an already confirmed 2FA page in this profile (the password was submitted earlier): no navigation, no
 * credentials typed. If the page is no longer a 2FA page, the login context is lost: totp_context_lost.
 */
export async function continueFromTotpPage(ig:InstagramPage,secret:string,hooks:LoginHooks):Promise<LoginOutcome>{
 if(!await isConfirmedTotpPage(ig))throw new AppError('totp_context_lost','窗口已不在 2FA 页面：需要恢复登录上下文；未重输密码，未清除今日提交计数',409);
 try{return await submitTotp(ig,secret,hooks.now??Date.now,hooks);}
 catch(e){
  if(e instanceof AppError)throw e;
  if(isTargetClosed(e))throw e;
  const errorName=e instanceof Error?e.name:'Error';
  throw new AppError('login_step_failed',`登录步骤 totp_resume 发生异常（${errorName}）；未重复提交`,500,{stage:'totp_resume',errorName});
 }
}

/**
 * Legacy form (verificationCode + Confirm in the same form): one insertText per fill, as before R62, on the nodes held
 * since before the code existed (R66). Round trips from the code's generation to the validity check at the press:
 * focus read + insertText + value read (3), the enable read on Confirm (a Locator read: re-resolution + call, ~3
 * messages), Confirm's uniqueness re-check (1, R66) and its re-hit-test (1) ≈ 8 messages; the validity needed at
 * generation is the margin + 9 round trips. Since R66 Human's latency estimate is close to ONE message round trip
 * (its node reads are single messages; before, multi-message Locator reads inflated it), so the multi-message Locator
 * read is counted as such.
 */
async function legacyFill(ig:InstagramPage,nodes:{input:Control;confirm:Control;confirmLocator:Locator},point:{x:number;y:number},secret:string,now:()=>number,hooks:LoginHooks):Promise<{clickRemainingMs:number}|LoginOutcome>{
 const page=ig.page,{input,confirm,confirmLocator}=nodes;
 let clickRemainingMs=0;
 for(let fill=0;fill<TOTP_MAX_FILLS;fill++){
  const lat=ig.human.latencyMs,pressMs=lat*7;
  const needMs=Math.min(28_000,TOTP_SUBMIT_MARGIN_MS+pressMs+lat*2);
  let otp=generateTotp(secret,now());
  if(otp.expiresAt-now()<needMs){await page.waitForTimeout(otp.expiresAt-now()+300);otp=generateTotp(secret,now());}
  await hooks.record('typing_totp');
  if(!await ig.human.insertTextFocused(input,otp.code))return reject('totp_input_mismatch','验证码输入后与预期不一致，未提交；不是凭据结论');
  const enableStart=now();
  const st=await enabledWithin(confirmLocator,Math.max(1000,Math.min(3000,otp.expiresAt-now()-TOTP_SUBMIT_MARGIN_MS-pressMs)),page);
  if(st!=='enabled'){
   const diag={...await totpDiag(ig),typing:'insert_text',enableState:st,enableWaitMs:now()-enableStart,latencyMs:lat};
   await ig.human.clearOwnInput(input,otp.code);await hooks.record('totp_cleared_unsubmitted');
   return st==='unreadable'?reject('totp_state_unreadable','填入验证码后无法读取“确认”按钮状态（不是禁用结论），已清除本次未提交的验证码，未按下；不是凭据结论',diag)
    :reject('totp_continue_disabled','填入验证码后“确认”按钮仍为禁用，已清除本次未提交的验证码，未按下；不是凭据结论',diag);
  }
  try{
   await ig.human.pressPrepared(confirm,point,{beforePress:async()=>{
    await ig.guard(false);
    clickRemainingMs=otp.expiresAt-now();
    if(clickRemainingMs<TOTP_SUBMIT_MARGIN_MS)throw new AppError('totp_window_late','验证码剩余有效期不足，未按下确认');
    await hooks.beforeTotpSubmit?.();
    await hooks.record('submitting_totp');
   }});
   return {clickRemainingMs};
  }catch(e){
   if(!(e instanceof AppError)||e.code!=='totp_window_late')throw e;
   await ig.human.clearOwnInput(input,otp.code);
   await hooks.record('totp_cleared_unsubmitted');
  }
 }
 return reject('totp_window_missed','验证码在本地准备期间过期，未提交；不是凭据结论');
}

/**
 * R63 (real 2026-10-21, job 32972338, ~1.3 s per remote call): all six real key events reached the code input (keydown/
 * keypress/beforeinput/input/keyup ×6, value length 6) and right after the wait a page read showed Continue ENABLED —
 * yet the enable wait reported "disabled" for its whole 7.8 s budget. Its Locator.evaluate (selector resolution + call,
 * 3 s timeout) on that link, with read errors swallowed as "disabled", fits this evidence (not directly observed).
 * Now: both nodes are resolved ONCE before a code exists; every later read is on exactly those nodes (one round trip, no
 * selector); a read error is "unreadable", never "disabled"; a replaced node stops (never a new, unverified node).
 */
export type PressState={inputConnected:boolean;focused:boolean;valueOk:boolean;btnConnected:boolean;disabled:boolean;hit:boolean};
/** One page read on the two verified nodes: input still connected, focused and holding exactly `code`; the button
 *  connected, enabled and the topmost element at the prepared point. Booleans only (values never leave the page). */
export const PRESS_STATE=([input,btn,code,x,y]:[Element,Element,string,number,number])=>{
 const top=document.elementFromPoint(x,y);
 const label=top&&top.closest('label');
 return {inputConnected:input.isConnected,focused:input.isConnected&&document.activeElement===input,valueOk:(input as HTMLInputElement).value===code,
  btnConnected:btn.isConnected,disabled:(btn as HTMLButtonElement).disabled===true||btn.getAttribute('aria-disabled')==='true',
  hit:!!top&&(top===btn||btn.contains(top)||(!!label&&((label as HTMLLabelElement).control===btn||label.contains(btn))))};
};
/** Per-key / clear check on the verified input node: connected, focused, and its value equals `expected`. */
export const INPUT_STATE=(el:Element,expected:string)=>({connected:el.isConnected,focused:el.isConnected&&document.activeElement===el,ok:(el as HTMLInputElement).value===expected,length:(el as HTMLInputElement).value.length});
/** Remote round trips of one authenticator-app fill: pre-check, 6 × (key pair + check), state read, mouse down + up. */
export const AUTH_APP_ROUND_TRIPS=1+6*2+1+2;
/** Longest wait for the page to enable Continue after our typed code (bounded again by the code's validity). */
export const TOTP_ENABLE_WAIT_MS=8000;

type KeySender={pair:(key:string)=>Promise<void>;close:()=>Promise<void>;native:boolean};
/** Real key events: keydown (with text) + keyup sent back to back on a native CDP session of this page (ordered, one
 *  round trip per key); without such a session, Playwright's own key press. Never synthetic JS events. */
async function keySender(page:import('playwright').Page):Promise<KeySender>{
 const ctx:any=page.context();
 const cdp=typeof ctx.newCDPSession==='function'?await ctx.newCDPSession(page).catch(()=>null):null;
 if(!cdp)return {native:false,pair:k=>page.keyboard.press(k),close:async()=>{}};
 return {native:true,close:()=>cdp.detach().catch(()=>{}),pair:async k=>{
  // Clearing is not time-critical: Backspace goes through Playwright (it adds the platform's editing command itself).
  if(k==='Backspace')return page.keyboard.press('Backspace');
  if(!/^\d$/.test(k))throw new AppError('totp_key_unsupported','验证码只允许数字键');
  const d={key:k,code:'Digit'+k,windowsVirtualKeyCode:k.charCodeAt(0),nativeVirtualKeyCode:k.charCodeAt(0)};
  const down=cdp.send('Input.dispatchKeyEvent',{type:'keyDown',...d,text:k,unmodifiedText:k});
  const up=cdp.send('Input.dispatchKeyEvent',{type:'keyUp',...d});
  await Promise.all([down,up]);
 }};
}
const withTimeout=<T>(p:Promise<T>,ms:number)=>{let t:NodeJS.Timeout|undefined;return Promise.race([p,new Promise<never>((_,j)=>{t=setTimeout(()=>j(new Error('read_timeout')),ms);})]).finally(()=>clearTimeout(t));};

/**
 * Remove exactly our own unsubmitted digits from the verified node: the field must hold an exact prefix of our code
 * (however many digits were typed before a stop); focus and that prefix are checked before every Backspace; at the end
 * the field must be empty. Anything else → false (nothing that is not ours is touched).
 */
async function clearCode(input:import('playwright').ElementHandle,keys:KeySender,code:string,readMs:number):Promise<boolean>{
 const read=(expected:string)=>withTimeout(input.evaluate(INPUT_STATE,expected),readMs).catch(()=>null);
 const first=await read('');
 if(!first||!first.connected||!first.focused||first.length>code.length)return false;
 for(let n=first.length;;n--){
  const s=await read(code.slice(0,n));
  if(!s||!s.connected||!s.focused||!s.ok)return false;
  if(n===0)return true;
  await keys.pair('Backspace');
 }
}

/**
 * R63 strict fill + press on the authenticator-app page. Before a code exists: resolve the input and Continue nodes
 * (exactly the ones located), install the value-free event counter. Per fill: a fresh code only when the validity left
 * covers AUTH_APP_ROUND_TRIPS on this link plus the margin; each digit as one native key pair, then the SAME node must
 * still be connected, focused and hold exactly the typed prefix before the next key; then one combined read until the
 * page itself enabled Continue at the prepared point (bounded); then the press. Read errors are reported as such.
 */
async function authAppFill(ig:InstagramPage,controls:TotpControls,point:{x:number;y:number},secret:string,now:()=>number,hooks:LoginHooks):Promise<{clickRemainingMs:number}|LoginOutcome>{
 const page=ig.page;
 const input=await controls.input.elementHandle({timeout:15_000}).catch(()=>null),btn=await controls.confirm.elementHandle({timeout:15_000}).catch(()=>null);
 if(!input||!btn)return reject('totp_form_unrecognized','2FA 页面控件节点无法解析，未输入验证码',await totpDiag(ig));
 const keys=await keySender(page);
 const counted=await input.evaluate(INPUT_EVENT_COUNTER).then(()=>true,()=>false);
 try{
  for(let fill=0;fill<TOTP_MAX_FILLS;fill++){
   const lat=Math.max(ig.human.latencyMs,20),readMs=Math.max(6000,lat*4);
   const needMs=Math.min(28_000,TOTP_SUBMIT_MARGIN_MS+AUTH_APP_ROUND_TRIPS*lat+1500);
   let otp=generateTotp(secret,now());
   if(otp.expiresAt-now()<needMs){await page.waitForTimeout(otp.expiresAt-now()+300);otp=generateTotp(secret,now());}
   const fillStart=now();
   await hooks.record('typing_totp');
   const stop=async(reason:RejectionReason,message:string,extra:Record<string,unknown>={})=>{
    const events=counted?await withTimeout(input.evaluate(INPUT_EVENT_READ),readMs).catch(()=>null):null;
    const diag={...await totpDiag(ig),typing:keys.native?'per_key_native':'per_key',events,latencyMs:lat,fillMs:now()-fillStart,...extra};
    const cleared=await clearCode(input,keys,otp.code,readMs);
    await hooks.record(cleared?'totp_cleared_unsubmitted':'totp_clear_unconfirmed');
    return reject(reason,`${message}${cleared?'，已清除本次未提交的验证码':'，未能确认清除（未提交）'}，未按下；不是凭据结论`,{...diag,cleared});
   };
   // a. typing: one native key pair per digit; the same node is checked before every next key.
   const pre=await withTimeout(input.evaluate(INPUT_STATE,''),readMs).catch(()=>null);
   if(!pre||!pre.connected||!pre.focused||!pre.ok)return reject('totp_input_mismatch','输入前验证码输入框不是已聚焦的空控件，未输入、未提交；不是凭据结论');
   for(let i=0;i<otp.code.length;i++){
    await keys.pair(otp.code[i]);
    const s=await withTimeout(input.evaluate(INPUT_STATE,otp.code.slice(0,i+1)),readMs).catch(()=>null);
    if(!s)return await stop('totp_state_unreadable',`第 ${i+1} 位输入后无法读取输入框状态（不是禁用结论），已停止输入`,{key:i+1});
    if(!s.connected||!s.focused||!s.ok)return await stop('totp_input_mismatch',`第 ${i+1} 位输入后输入框${!s.connected?'被替换':!s.focused?'失去焦点':'内容与预期不一致'}，已停止输入`,{key:i+1});
   }
   // b. the page itself must enable Continue (bounded by the wait cap and by the validity still needed to press).
   const enableStart=now(),budget=Math.max(1000,Math.min(TOTP_ENABLE_WAIT_MS,otp.expiresAt-now()-TOTP_SUBMIT_MARGIN_MS-2*lat));
   let reads=0,unreadable=0,last:PressState|null=null;
   for(;;){
    const r=await withTimeout(page.evaluate(PRESS_STATE,[input,btn,otp.code,point.x,point.y] as any),readMs).catch(()=>null) as PressState|null;
    if(!r)unreadable++;else{reads++;last=r;}
    if(r&&(!r.inputConnected||!r.focused||!r.valueOk))return await stop('totp_input_mismatch','等待“继续”启用时输入框已变化',{reads,unreadable});
    if(r&&!r.btnConnected)return await stop('totp_continue_replaced','“继续”按钮节点已被替换（不点击新的未核验节点）',{reads,unreadable});
    if(r&&!r.disabled&&r.hit)break;
    if(now()-enableStart>=budget){
     const extra={reads,unreadable,enableWaitMs:now()-enableStart,lastDisabled:last?.disabled??null,lastHit:last?.hit??null};
     if(!last)return await stop('totp_state_unreadable','填入验证码后无法读取“继续”按钮状态（不是禁用结论）',extra);
     if(last.disabled)return await stop('totp_continue_disabled','填入验证码后“继续”按钮仍为禁用（逐键原生输入）',extra);
     return await stop('totp_continue_obstructed','“继续”按钮已启用但在点击位置被遮挡',extra);
    }
    await page.waitForTimeout(250);
   }
   // c. press — only with enough validity left and no restriction; else clear our code and refill once.
   await ig.guard(false);
   const clickRemainingMs=otp.expiresAt-now();
   if(clickRemainingMs<TOTP_SUBMIT_MARGIN_MS){
    if(!await clearCode(input,keys,otp.code,readMs)){await hooks.record('totp_clear_unconfirmed');return reject('totp_window_missed','验证码剩余有效期不足且未能确认清除（未提交）；不是凭据结论');}
    await hooks.record('totp_cleared_unsubmitted');continue;
   }
   await hooks.beforeTotpSubmit?.();
   await hooks.record('submitting_totp');
   await page.mouse.down();await page.waitForTimeout(randInt(40,120));await page.mouse.up();
   return {clickRemainingMs};
  }
  return reject('totp_window_missed','验证码在本地准备期间过期，未提交；不是凭据结论');
 }finally{await keys.close();await input.dispose().catch(()=>{});await btn.dispose().catch(()=>{});}
}

/** The control is not disabled (disabled property or aria-disabled="true") within `ms` (polled in the page). */
export async function enabledWithin(control:Locator,ms:number,page:{waitForTimeout(ms:number):Promise<void>}):Promise<'enabled'|'disabled'|'unreadable'>{
 // R63: a read error (e.g. a selector/evaluate timeout on a slow link) is "unreadable" — never taken as "disabled".
 const end=Date.now()+ms;let seen:'disabled'|null=null;
 for(;;){
  const disabled=await control.evaluate((el:Element)=>(el as HTMLButtonElement).disabled===true||el.getAttribute('aria-disabled')==='true',undefined,{timeout:Math.max(3000,ms)}).catch(()=>null);
  if(disabled===false)return 'enabled';
  if(disabled===true)seen='disabled';
  if(Date.now()>=end)return seen??'unreadable';
  await page.waitForTimeout(150);
 }
}

async function submitTotp(ig:InstagramPage,secret:string,now:()=>number,hooks:LoginHooks):Promise<LoginOutcome>{
 const page=ig.page;
 // SMS / WhatsApp page: switch to the authenticator app only through the observed "Try another way".
 for(let step=0;step<2;step++){
  // R61: on the 2FA path, wait (bounded) until its text rendered before deciding SMS vs authenticator app.
  let text='';
  for(const end=Date.now()+TOTP_RENDER_WAIT.ms;;){
   text=await ig.surfaceText()+'\n'+await page.locator('main, form').first().innerText({timeout:3000}).catch(()=>'');
   if(LOGIN.authApp.test(text)||LOGIN.smsOrWhatsapp.test(text)||!isTotpUrl(page.url())||Date.now()>=end)break;
   await page.waitForTimeout(TOTP_RENDER_WAIT.pollMs);await pollGuard(ig,text);
  }
  if(LOGIN.authApp.test(text)||!LOGIN.smsOrWhatsapp.test(text))break;
  const another=page.getByRole('button',{name:LOGIN.tryAnotherWay});
  if(await another.count()!==1)return reject('totp_unavailable','2FA 页面不是验证器应用，且没有“换一种方式”，未提交验证码');
  await ig.human.click(another);await ig.human.pause(1200,2500);
  const app=page.getByText(LOGIN.authApp).first();
  if(!await app.isVisible().catch(()=>false))return reject('totp_unavailable','未找到“身份验证应用”选项');
  await ig.human.click(app);await ig.human.pause(600,1200);
  const next=page.getByRole('button',{name:/^(?:Continue|Next|继续|下一步|続行|次へ)$/i});
  if(await next.count()===1){await ig.human.click(next);await ig.human.pause(1200,2500);}
 }
 const controls=await locateTotpControls(ig);
 // Unrecognised structure is OUR problem, not an account verdict: nothing typed, the page is left for a later continue.
 if('reason' in controls)return reject('totp_form_unrecognized',`2FA 页面控件不符合严格条件（${controls.reason}），未输入验证码`,controls.diag);
 // R66: both controls are resolved ONCE before a code exists (unique match, bounded) and held until the fill ends; the
 // focus click, the pointer parking, the legacy code insertion / clearing and the Confirm press all use these nodes,
 // so no selector is resolved after the code exists; Confirm's uniqueness is still re-checked right before the press.
 // 1. All slow pointer work happens BEFORE a code exists (R67: with a bounded re-identification of the confirmed page
 //    when a located control is momentarily absent; any other control change stops with the page kept).
 const pre=await preCodeControls(ig,controls);
 if('ok' in pre)return pre;
 let filled:{clickRemainingMs:number}|LoginOutcome;
 try{
  // 2–4. Fill and press: the authenticator-app page through its verified nodes (R63), the legacy form on the held nodes.
  filled=pre.controls.kind==='auth_app'?await authAppFill(ig,pre.controls,pre.point,secret,now,hooks)
   :await legacyFill(ig,{input:pre.input,confirm:pre.confirm,confirmLocator:pre.controls.confirm},pre.point,secret,now,hooks);
 }finally{await pre.confirm.dispose().catch(()=>{});await pre.input.dispose().catch(()=>{});}
 if('ok' in filled)return filled;
 const clickRemainingMs=filled.clickRemainingMs;
 const deadline=Date.now()+60000;
 for(;;){
  const s=await snapshot(ig);
  await pollGuard(ig,s.text);
  if(LOGIN.totpExpired.test(s.text))return reject('totp_uncertain','Instagram 提示验证码或登录会话已过期（提交时验证码是新的）；不判为坏号，未重复提交');
  if(LOGIN.totpWrong.test(s.text)){
   // A rejection right at the edge of the window may be our latency, not the secret: not a verdict then.
   if(clickRemainingMs<TOTP_CONFIDENT_MS)return reject('totp_uncertain','提交时验证码余量不足 10 秒，Instagram 未接受；不判为坏号');
   return reject('totp_rejected','Instagram 未接受验证码，未重复提交');
  }
  const state=classifyLoginState({...s,hasTotpInput:false});
  if(state==='logged_in')return {ok:true};
  if(state==='checkpoint'||state==='email_verification'||state==='phone_verification')return reject(state,'验证码后仍要求额外验证');
  if(state==='suspended')return reject('suspended','账号已被停用');
  if(Date.now()>deadline)return reject('login_unconfirmed','验证码提交后 60 秒内没有进入首页，未重复提交');
  await page.waitForTimeout(2000);
 }
}

/**
 * "Save your login info?" page right after a successful login (observed 2026-10-19, R26: /accounts/onetap with a
 * BUTTON "Save info" and a DIV "Not now"). A person declines it before doing anything else. Only on that URL, only an
 * element whose whole text is exactly "Not now" and only if it is unique; "Save info" is never clicked.
 * not_shown: the page is not onetap (continue). dismissed: it left onetap after the click. unresolved: still on onetap
 * (no unique "Not now", or no navigation within 15 s) — the caller must stop. Restrictions are checked before/after.
 */
export type SavePromptResult={state:'not_shown'|'dismissed'}|{state:'unresolved';reason:'not_now_missing'|'not_now_ambiguous'|'still_on_onetap'};
export async function dismissSaveLoginInfo(ig:InstagramPage):Promise<SavePromptResult>{
 const onetap=()=>/^https:\/\/www\.instagram\.com\/accounts\/onetap(?:[/?#]|$)/.test(ig.page.url());
 if(!onetap())return {state:'not_shown'};
 await ig.guard(false);
 let target=ig.page.getByRole('button',{name:LOGIN.notNow});
 let count=await target.count();
 if(count!==1){
  const byText=ig.page.getByText(LOGIN.notNow);const n=await byText.count();
  if(n!==1)return {state:'unresolved',reason:count>1||n>1?'not_now_ambiguous':'not_now_missing'};
  target=byText;count=n;
 }
 await ig.human.click(target);
 await ig.page.waitForURL(u=>!/\/accounts\/onetap/.test(u.toString()),{timeout:15000}).catch(()=>{});
 await ig.human.pause(1200,2500);
 await ig.guard(false);
 return onetap()?{state:'unresolved',reason:'still_on_onetap'}:{state:'dismissed'};
}

export function isRestriction(e:unknown):e is RestrictionError{return e instanceof RestrictionError;}
