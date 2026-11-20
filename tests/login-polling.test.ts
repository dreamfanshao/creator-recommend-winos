// Login/TOTP polling: real restrictions surface as RestrictionError (never waited out into login_unconfirmed),
// strict form failures never fall back, a single submission is kept, and an unconfirmed login is not a bad account.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {RestrictionError} from '../server/core/errors';
import {classifyLoginState,loginWithPassword,TOTP_PAGE_TEXT,INSPECT_TOTP_CONTROLS,type LoginFormInfo,type TotpControlsInfo} from '../server/instagram/login';
import {InstagramPage} from '../server/instagram/web-page';
import {Store} from '../server/services/store';
import {ProxiesService} from '../server/services/proxies.service';
import {SessionRunner} from '../server/services/sessions';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {AiService} from '../server/services/ai.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AccountsService} from '../server/services/accounts.service';

const NEW_FORM:LoginFormInfo={fields:[{name:'email',type:'text',visible:true,empty:true},{name:'pass',type:'password',visible:true,empty:true}],
 buttons:[{label:'Log In',kind:'role_button',visible:true},{label:'Log in with Facebook',kind:'button',visible:true},{label:'',kind:'submit_input',visible:false}]};
const CREDS={username:'test_acc',password:'pw-123',totpSecret:'JBSWY3DPEHPK3PXP'};
type After={text?:string;area?:string;totp?:boolean;loggedIn?:boolean;emit429?:string;url?:string;breakCookies?:boolean|string};

/**
 * Browser page double: forms, focus, keys, insertText, Backspace, submit clicks, response events, and a fake clock
 * where every remote call can cost `latency` ms (the real link was ~0.7 s per CDP round trip).
 */
type Fake={forms:LoginFormInfo[];onSubmit:(n:number)=>After;latency?:number;dropKey?:string;onInsert?:(n:number)=>void;onPress?:(sel:string)=>void;
 /** Profile already holds an Instagram session (ds_user_id 42); `identity` is what web_profile_info answers. */
 loggedIn?:boolean;identity?:{status:number;id?:string};
 /** Starting URL/text (e.g. a kept 2FA page) and what INSPECT_TOTP_CONTROLS reports on the authenticator-app page. */
 url?:string;text?:string;totpControls?:TotpControlsInfo;
 /** /accounts/onetap prompt: how many exact "Not now" matches exist, and whether clicking it fails to navigate. */
 notNowCount?:number;onetapStuck?:boolean;
 /** Where a navigation to the home page lands (e.g. the full-page onetap prompt of an existing session). */
 homeRedirect?:string;
 /** What the in-page viewer reader (VIEWER_RECORDS_SRC) reports on this page. */
 viewer?:{source:string;usernameMatches:boolean;idMatches:boolean}[];
 /** R109: values already in the fields when the page opens (BitBrowser filling in the window's stored account). */
 prefill?:Record<string,string>};
/** R113: a name pattern that accepts "Not now" (now also the Japanese wording) is keyed as the plain label */
const label=(n:unknown)=>n instanceof RegExp&&n.test('Not now')?'Not now':String(n);
function fakeBrowser(o:Fake){
 const st={url:o.url??'https://www.instagram.com/',text:o.text??'',apiCalls:0,notNowCount:o.notNowCount??1,totpControls:o.totpControls??{inputs:[{name:'',inForm:true,empty:true}],buttons:['Continue','Try another way']} as TotpControlsInfo,area:'',totp:false,loggedIn:!!o.loggedIn,cookieWrites:0,breakCookies:false,submits:0,last:'',focus:'',
  typed:{...(o.prefill??{})} as Record<string,string>,gotos:[] as string[],moves:0,inserts:0,insertTexts:0,codeKeys:0,backspaces:0,handles:0,handleEvals:0,locEvals:0,log:[] as string[]};
 const cost=async()=>{clock.t+=o.latency??0;};
 const listeners:((r:any)=>void)[]=[];
 const emit=(url:string,status:number)=>listeners.forEach(l=>l({url:()=>url,status:()=>status,headers:()=>({}),request:()=>({method:()=>'POST',resourceType:()=>'xhr'}),json:async()=>({})}));
 const loc=(sel:string):any=>{
  const l:any={sel,count:async()=>{await cost();if(sel==='role:Not now'||sel==='text:Not now')return st.notNowCount;return sel.includes('verificationCode')?(st.totp?1:0):1;},inputValue:async()=>'',isVisible:async()=>true,innerText:async()=>st.text,
   boundingBox:async()=>{st.last=sel;return {x:10,y:10,width:100,height:30};},
   // Human's in-page helpers: geometry (records the target), hit-test, focus state, value equality.
   evaluate:async(fn:any,arg?:any)=>{await cost();st.locEvals++;const src=String(fn);
    if(src.includes('getBoundingClientRect')){st.last=sel;return {connected:true,visible:true,inViewport:true,x:10,y:10,width:100,height:30};}
    if(src.includes('elementFromPoint'))return true;
    if(src.includes('expected'))return (st.typed[sel]??'')===arg;
    if(src.includes('activeElement'))return {focused:st.focus===sel,empty:!st.typed[sel]};
    return false;},
   // typeFocused holds one handle and checks connected/focused on it before every key (one round trip per key).
   // R63: the authenticator-app fill reads exactly this node: INPUT_STATE (connected, focused, value === expected prefix,
   // length) and the value-free event counter; HANDLE_STATE (no argument) for Human.typeFocused.
   // R66: Human resolves each control once and reads geometry / hit-test / focus / value on that node too.
   elementHandle:async()=>{await cost();st.handles++;return {__sel:sel,dispose:async()=>{},evaluate:async(fn:any,arg?:any)=>{await cost();st.handleEvals++;const src=String(fn);
    if(src.includes('getBoundingClientRect')){st.last=sel;return {connected:true,visible:true,inViewport:true,x:10,y:10,width:100,height:30};}
    if(src.includes('scrollIntoView'))return undefined;
    if(src.includes('elementFromPoint'))return true;
    if(src.includes('expected')&&!src.includes('focused'))return (st.typed[sel]??'')===arg;// VALUE_EQUALS (not R63 INPUT_STATE)
    if(src.includes('activeElement')&&!src.includes('isConnected'))return {focused:st.focus===sel,empty:!st.typed[sel]};
    if(src.includes('__r62Counter'))return src.includes('valueLength')?{counts:null,valueLength:(st.typed[sel]??'').length}:undefined;
    if(src.includes('value.length')&&arg===undefined)return (st.typed[sel]??'').length;
    if(!src.includes('isConnected'))throw new Error('unexpected handle evaluate');
    if(typeof arg==='string')return {connected:true,focused:st.focus===sel,ok:(st.typed[sel]??'')===arg,length:(st.typed[sel]??'').length};
    return {connected:true,focused:st.focus===sel};}};},
   nth:()=>loc(sel),first:()=>loc(sel),locator:(s:string)=>loc(s),getByRole:(_r:string,opt:any)=>loc('role:'+label(opt?.name)),getByText:(t:any)=>loc('text:'+label(t))};
  l.filter=()=>({...l,count:async()=>0});
  return l;
 };
 const page:any={
  url:()=>st.url,isClosed:()=>false,on:(_e:string,l:any)=>listeners.push(l),off:()=>{},locator:loc,getByRole:(_r:string,opt:any)=>loc('role:'+label(opt?.name)),getByText:(t:any)=>loc('text:'+label(t)),
  waitForTimeout:async(ms:number)=>{clock.t+=ms;},waitForURL:async()=>{},
  goto:async(u:string)=>{st.gotos.push(u);st.url=u==='https://www.instagram.com/'&&o.homeRedirect?o.homeRedirect:u;if(st.url===o.homeRedirect)st.log.push('home_redirect');return {ok:()=>true};},
  context:()=>context,
  mouse:{move:async()=>{await cost();st.moves++;},down:async()=>{await cost();},up:async()=>{await cost();
   if(st.last==='role:Not now'||st.last==='text:Not now'){st.log.push('not_now');if(!o.onetapStuck)st.url='https://www.instagram.com/';return;}
   if(!st.last.startsWith('role:')){st.focus=st.last;return;}
   o.onPress?.(st.last);st.log.push('press');
   st.submits++;const a=o.onSubmit(st.submits);
   if(a.text!==undefined)st.text=a.text;if(a.area!==undefined)st.area=a.area;if(a.totp!==undefined)st.totp=a.totp;if(a.loggedIn)st.loggedIn=true;if(a.url)st.url=a.url;
   if(a.emit429)emit(a.emit429,429);if(a.breakCookies)st.breakCookies=a.breakCookies;
  }},
  keyboard:{
   // R62: on the authenticator-app field the code is typed key by key; the first key into the empty field is one "fill"
   // (same invariants as one insertText: inserts counts fills), codeKeys counts those keys, insertTexts real insertText calls.
   type:async(ch:string)=>{await cost();if(ch===o.dropKey)return;
    if(/^form input:is|verificationCode/.test(st.focus)){st.codeKeys++;if(!st.typed[st.focus]){st.inserts++;st.log.push('insert');o.onInsert?.(st.inserts);}}
    st.typed[st.focus]=(st.typed[st.focus]??'')+ch;},
   insertText:async(t:string)=>{await cost();st.inserts++;st.insertTexts++;st.log.push('insert');st.typed[st.focus]=(st.typed[st.focus]??'')+t;o.onInsert?.(st.inserts);},
   press:async(k:string)=>{await cost();if(k==='Backspace'){st.backspaces++;st.typed[st.focus]=(st.typed[st.focus]??'').slice(0,-1);return;}
    // R63: without a native CDP session the code digits go through Playwright's key press (same "fill" accounting as type).
    if(/^\d$/.test(k)){if(/^form input:is|verificationCode/.test(st.focus)){st.codeKeys++;if(!st.typed[st.focus]){st.inserts++;st.log.push('insert');o.onInsert?.(st.inserts);}}st.typed[st.focus]=(st.typed[st.focus]??'')+k;}},
  },
  evaluate:async(fn:any,arg?:any)=>{
   await cost();
   if(fn===TOTP_PAGE_TEXT)return st.text;
   if(fn===INSPECT_TOTP_CONTROLS)return st.totpControls;
   if(typeof fn==='string'&&fn.includes('"PolarisViewer"'))return o.viewer??[];
   if(typeof fn==='string')return fn.includes('parentElement')?st.area:o.forms;
   const src=String(fn);
   if(src.includes('resolvedOptions'))return {timezone:'America/Chicago',language:'en-US'};
   // R66 SUBMIT_GUARD on the four held login nodes: [form, user, pass, button, username, password] → booleans.
   if(src.includes('sameForm')&&Array.isArray(arg))return {connected:true,sameForm:true,valuesOk:(st.typed[arg[1].__sel]??'')===arg[4]&&(st.typed[arg[2].__sel]??'')===arg[5]};
   // R63 PRESS_STATE on the two resolved nodes: [inputHandle, buttonHandle, code, x, y].
   if(Array.isArray(arg)&&arg[0]&&typeof arg[0]==='object'&&'__sel' in arg[0]){const i=arg[0].__sel;
    return {inputConnected:true,focused:st.focus===i,valueOk:(st.typed[i]??'')===arg[2],btnConnected:true,disabled:!!o.continueDisabled,hit:true};}
   if(Array.isArray(arg)&&typeof arg[0]==='string'&&arg[0].startsWith('/api/v1/')){st.apiCalls++;st.log.push('identity_get');}
   if(Array.isArray(arg)&&typeof arg[0]==='string'&&arg[0].startsWith('/api/v1/'))return o.identity?{status:o.identity.status,json:o.identity.id?{data:{user:{id:o.identity.id}}}:{}}:{status:200,json:{data:{user:{id:'42'}}}};
   if(Array.isArray(arg)&&typeof arg[0]==='string')return {totp:st.totp,login:!st.loggedIn&&!st.totp};
   if(src.includes('querySelectorAll'))return st.text;
   return null;
  }};
 const cookies=()=>st.loggedIn?[{name:'sessionid',value:'s',domain:'.instagram.com',path:'/',expires:-1,httpOnly:true,secure:true,sameSite:'Lax'},{name:'ds_user_id',value:'42',domain:'.instagram.com',path:'/',expires:-1,httpOnly:false,secure:true,sameSite:'Lax'}]:[];
 const probe={goto:async()=>({ok:()=>true}),locator:()=>({innerText:async()=>'{"ip":"73.1.2.3","country":"US","timezone":"America/Chicago"}'}),close:async()=>{}};
 const context:any={cookies:async()=>{if(st.breakCookies)throw new Error(typeof st.breakCookies==='string'?st.breakCookies:'Target page, context or browser has been closed');return cookies();},newPage:async()=>probe,addCookies:async()=>{st.cookieWrites++;}};
 return {page,st};
}
const clock={t:Date.UTC(2026,9,18,15,0,0)};
const realNow=Date.now;
/** Fake clock + seeded Math.random (Human's pauses advance the fake clock; unseeded, a run could randomly land at the
 *  end of a 30 s TOTP window and take the legitimate clear-and-refill branch, making counts flaky). */
const realRandom=Math.random;
function seeded(seed:number){return ()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;};}
const CLOCK_START=Date.UTC(2026,9,18,15,0,0);
/** Each test starts at the same virtual instant (start of a 30 s window): earlier tests no longer shift later ones. */
async function withClock<T>(fn:()=>Promise<T>){clock.t=CLOCK_START;Date.now=()=>clock.t;Math.random=seeded(20261019);try{return await fn();}finally{Date.now=realNow;Math.random=realRandom;}}

test('SMS-default 2FA page (code input + "we sent to …42") is the TOTP step, not a phone checkpoint',()=>{
 assert.equal(classifyLoginState({url:'https://www.instagram.com/accounts/login/two_factor?next=%2F',text:'Enter the code we sent to your number ending in 42',hasTotpInput:true,hasLoginForm:false,loggedIn:false}),'totp');
 assert.equal(classifyLoginState({url:'https://www.instagram.com/',text:'Enter the code we sent to +1 *** **42',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'phone_verification');
});

test('strict-form failures stop on the root page: no /accounts/login/ detour around a filled hidden field or an ambiguous form',async()=>{
 for(const forms of [[{...NEW_FORM,fields:[...NEW_FORM.fields,{name:'pass',type:'password',visible:false,empty:false}]}],[NEW_FORM,NEW_FORM]]){
  const b=fakeBrowser({forms,onSubmit:()=>({})});
  const ig=new InstagramPage(b.page,Date.now()+60_000);
  await assert.rejects(loginWithPassword(ig,CREDS,{record:async()=>{}}),(e:any)=>e.code==='login_form_unavailable'&&/未改用其他登录页/.test(e.message));
  assert.deepEqual(b.st.gotos,[],'already on root: no navigation at all');assert.deepEqual(b.st.typed,{});
 }
});

// R109: the window stores the account; BitBrowser may fill it into the visible fields before we look.
const FILLED_FORM:LoginFormInfo={...NEW_FORM,fields:NEW_FORM.fields.map(x=>({...x,empty:false}))};
const U='input[name="email"]:visible',P='input[name="pass"]:visible';
test('R109: fields prefilled with exactly this account\'s credentials → nothing typed, one submission',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[FILLED_FORM],prefill:{[U]:CREDS.username,[P]:CREDS.password},onSubmit:()=>({loggedIn:true})});
  const stages:string[]=[];
  await loginWithPassword(new InstagramPage(b.page,Date.now()+8*60_000),CREDS,{record:async s=>{stages.push(s);}}).catch(()=>null);
  assert.equal(b.st.submits,1,'submitted once');
  assert.deepEqual(b.st.typed,{[U]:CREDS.username,[P]:CREDS.password},'no key was typed into the fields');
  assert.ok(stages.includes('credentials_prefilled'),'the prefill is recorded');
  assert.deepEqual(b.st.gotos,[]);
 });
});
test('R109: fields prefilled with anything else (another account, a partial fill) → login_form_not_empty; nothing typed, cleared or submitted',async()=>{
 await withClock(async()=>{
  for(const prefill of [{[U]:'someone_else',[P]:CREDS.password},{[U]:CREDS.username,[P]:'other-pw'},{[U]:CREDS.username}]){
   const forms=[{...NEW_FORM,fields:[{...NEW_FORM.fields[0],empty:false},{...NEW_FORM.fields[1],empty:!prefill[P]}]}];
   const b=fakeBrowser({forms,prefill,onSubmit:()=>({loggedIn:true})});
   await assert.rejects(loginWithPassword(new InstagramPage(b.page,Date.now()+8*60_000),CREDS,{record:async()=>{}}),(e:any)=>e.code==='login_form_not_empty',JSON.stringify(Object.keys(prefill)));
   assert.equal(b.st.submits,0);assert.deepEqual(b.st.typed,prefill,'values untouched');assert.equal(b.st.backspaces,0);
  }
 });
});

test('a business 429 while waiting for the credential result is a RestrictionError, after exactly one submission',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({emit429:'https://www.instagram.com/api/v1/web/accounts/login/ajax/'})});
  const ig=new InstagramPage(b.page,Date.now()+8*60_000);
  const e=await loginWithPassword(ig,CREDS,{record:async()=>{}}).then(()=>null,x=>x);
  assert.ok(e instanceof RestrictionError,'not login_unconfirmed');assert.equal(e.restriction,'rate_limited');
  assert.equal(e.evidence.route,'api_v1/web');assert.equal(e.evidence.stage,'session');
  assert.equal(b.st.submits,1,'single submission');
  assert.equal(b.st.typed['input[name="email"]:visible'],CREDS.username);
 });
});

test('a visible "Please wait" after submitting is a RestrictionError; the app-shell 429 alone is not',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({emit429:'https://www.instagram.com/ajax/bulk-route-definitions/',text:'Please wait a few minutes before you try again.'})});
  const ig=new InstagramPage(b.page,Date.now()+8*60_000);
  const e=await loginWithPassword(ig,CREDS,{record:async()=>{}}).then(()=>null,x=>x);
  assert.ok(e instanceof RestrictionError);assert.equal(e.restriction,'please_wait');assert.equal(e.evidence.source,'page_text');
  assert.equal(ig.guardian.appShell.count,1);assert.equal(b.st.submits,1);
 });
});

test('a business 429 while waiting for the TOTP result is a RestrictionError; the code is submitted once',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:n=>n===1?{totp:true,text:'Enter the 6-digit code from your authentication app'}:{emit429:'https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/'}});
  const ig=new InstagramPage(b.page,Date.now()+8*60_000);
  const e=await loginWithPassword(ig,CREDS,{record:async()=>{}}).then(()=>null,x=>x);
  assert.ok(e instanceof RestrictionError,'not login_unconfirmed');assert.equal(e.restriction,'rate_limited');
  assert.equal(b.st.submits,2,'credentials once + code once');
  assert.match(b.st.typed['input[name="verificationCode"]:visible']??'',/^\d{6}$/);
 });
});

test('session: no verdict within 60 s → no cooling (R98), reason login_unconfirmed, not credential_rejected; proxy kept',async()=>{
 await withClock(async()=>{
  const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
  const host=randomUUID(),proxy=randomUUID(),account=randomUUID();
  await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'t','1.2.3.4','a','/k','/kh')",[host]);
  await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'http',$2,'h','US','America/Chicago','en-US','bound')",[proxy,store.vault.seal({})]);
  await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,proxy_id,host_id,bit_profile_id) VALUES($1,'test_acc',$2,'manual','US','America/Chicago','en-US','provisioned',$3,$4,'bit1')",[account,store.vault.seal(CREDS),proxy,host]);
  await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,account]);
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='login_unconfirmed');
  const a=await store.account(account);
  // R98 (user decision 2026-10-23): no cooling — the account stays usable (provisioned), the reason is kept as evidence
  assert.equal(a.status,'provisioned');assert.equal(a.status_reason,'login_unconfirmed');assert.equal(a.cooldown_until,null);
  assert.equal((await store.proxy(proxy)).account_id,account,'proxy is not released');
  assert.equal(b.st.submits,1);
  const [day]=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
  assert.deepEqual({logins:day.logins,attempts:day.login_attempts},{logins:1,attempts:1},'counted once, at the submit');
  await d.close();
 });
});

async function sessionDb(status='provisioned',tz='America/Chicago'){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),proxy=randomUUID(),account=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'t','1.2.3.4','a','/k','/kh')",[host]);
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'http',$2,'h','US',$3,'en-US','bound')",[proxy,store.vault.seal({}),tz]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,proxy_id,host_id,bit_profile_id) VALUES($1,'test_acc',$2,'manual','US',$3,'en-US',$4,$5,$6,'bit1')",[account,store.vault.seal(CREDS),tz,status,proxy,host]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,account]);
 return {d,store,account};
}

test('counters: a failure before the submit counts an attempt, never a submission',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  // The username field reports itself detached (as a remote-page timeout would): the flow stops before typing.
  // Geometry reports the field detached; the empty check before typing still reads an (empty, unfocused) field.
  const detached=async(fn?:any)=>String(fn).includes('getBoundingClientRect')?{connected:false,visible:true,inViewport:true,x:1,y:1,width:10,height:10}:{focused:false,empty:true};
  const orig=b.page.locator;b.page.locator=(sel:string)=>{const l=orig(sel);return {...l,nth:()=>({...l,locator:(x:string)=>x.includes('email')?{...orig(x),evaluate:detached,elementHandle:async()=>({__sel:x,dispose:async()=>{},evaluate:detached})}:orig(x),getByRole:l.getByRole})};};
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='control_detached');
  const [day]=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
  assert.deepEqual({logins:day.logins,attempts:day.login_attempts},{logins:0,attempts:1});
  assert.equal(b.st.submits,0);assert.deepEqual(b.st.typed,{});
  await d.close();
 });
});

test('counters: once a submission happened today, a new login neither types nor counts another attempt',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  // Same day as the runner computes it (dayIn uses the real date; withClock only replaces Date.now).
  await store.bumpDay(account,dayIn('America/Chicago'),{logins:1});
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='login_submitted_today');
  assert.deepEqual(b.st.typed,{});assert.equal(b.st.submits,0);
  const [day]=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
  assert.deepEqual({logins:day.logins,attempts:day.login_attempts},{logins:1,attempts:0},'existing value kept as is');
  assert.equal((await store.account(account)).status,'provisioned','no state change');
  await d.close();
 });
});

test('orchestrator: no new login job for an account that already submitted today',async()=>{
 // A timezone whose local hour is inside 09:00–23:00 right now, so only the submission rule can block the job.
 let tz='UTC';for(let off=-12;off<=14;off++){const z=off===0?'Etc/GMT':off>0?`Etc/GMT-${off}`:`Etc/GMT+${-off}`;const h=Number(new Intl.DateTimeFormat('en-US',{timeZone:z,hourCycle:'h23',hour:'2-digit'}).format(new Date()));if(h>=11&&h<=20){tz=z;break;}}
 const {d,store,account}=await sessionDb('provisioned',tz);
 const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
 const run=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'logging_in',3,$4::jsonb,now()+interval '5 days')",[run,JSON.stringify({request:'x',country:'US',target:3,seeds:[],accountsPerRun:1,skipWarmup:false}),JSON.stringify(profile),JSON.stringify([account])]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,new AiService(store,(async()=>{throw new Error('no ai');}) as any),new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no duck');}));
 await store.bumpDay(account,new Intl.DateTimeFormat('en-CA',{timeZone:tz}).format(new Date()),{logins:1});
 await runs.advance(run);
 assert.equal((await store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login'"))[0].n,0);
 await store.query('UPDATE account_days SET logins=0 WHERE account_id=$1',[account]);
 await runs.advance(run);
 assert.equal((await store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login'"))[0].n,1,'without a submission today the job is created');
 await d.close();
});

test('counters: an exception AFTER the submit keeps logins=1 (restriction and unexpected error)',async()=>{
 await withClock(async()=>{
  for(const [label,after,check] of [
   ['business 429 after submit',{emit429:'https://www.instagram.com/api/v1/web/accounts/login/ajax/'},(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited'],
   // A genuinely unexpected (non-closure) error is wrapped as login_step_failed (stage + error name only).
   ['unexpected error after submit',{breakCookies:'Protocol error: unexpected response'},(e:any)=>e.code==='login_step_failed'&&e.details.stage==='await_result'&&!/Protocol error/.test(e.message)],
   // R45: a closed target after the submit stays a closure (no other close signal here → browser_target_closed).
   ['target closed after submit',{breakCookies:true},(e:any)=>e.code==='browser_target_closed'],
  ] as const){
   const {d,store,account}=await sessionDb();
   const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>after as any});
   const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
   const e=await runner.run(account,{kind:'login',minutes:8},async()=>({})).then(()=>null,x=>x);
   assert.ok(check(e),label);
   const [day]=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
   assert.deepEqual({logins:day.logins,attempts:day.login_attempts},{logins:1,attempts:1},label);
   assert.equal(b.st.submits,1,label);
   // Same day: the next login is blocked before anything is typed.
   const again=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
   await store.query("UPDATE accounts SET status='provisioned',cooldown_until=NULL WHERE id=$1",[account]);
   await store.query('UPDATE account_days SET restricted=false WHERE account_id=$1',[account]);
   const r2=new SessionRunner(store,{acquire:async()=>({page:again.page,context:again.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
   await assert.rejects(r2.run(account,{kind:'login',minutes:8},async()=>({})),(x:any)=>x.code==='login_submitted_today',label);
   assert.deepEqual(again.st.typed,{},label);assert.equal(again.st.submits,0,label);
   await d.close();
  }
 });
});

const NEW_ROOT_ERROR='The login information you entered is incorrect. Find your account and log in.';

test('each credential-type message keeps its own original code (generic / wrong password / unknown account)',()=>{
 const base={url:'https://www.instagram.com/',hasTotpInput:false,hasLoginForm:true,loggedIn:false};
 for(const text of [NEW_ROOT_ERROR,'Log in\n'+NEW_ROOT_ERROR.toUpperCase(),'The login information you entered is incorrect.'])
  assert.equal(classifyLoginState({...base,text}),'login_information_rejected',text);
 for(const text of ['Find your account and log in.','Forgot password?','The information you entered is being checked','Log in with Facebook'])
  assert.equal(classifyLoginState({...base,text}),'pending',text);
 assert.equal(classifyLoginState({...base,text:'Sorry, your password was incorrect. Please double-check your password.'}),'incorrect_password','explicit password wording');
 assert.equal(classifyLoginState({...base,text:"The username you entered doesn't belong to an account."}),'account_not_found','explicit unknown-username wording');
 assert.equal(classifyLoginState({...base,text:NEW_ROOT_ERROR+'\nSorry, your password was incorrect.'}),'incorrect_password','explicit evidence wins over the generic line');
});

test('the inline generic error next to the form is read even when surfaceText misses it (long root page)',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({area:'Phone number, username, or email\nPassword\nLog in\n'+NEW_ROOT_ERROR})});
  const ig=new InstagramPage(b.page,Date.now()+8*60_000);
  const events:string[]=[];
  const r=await loginWithPassword(ig,CREDS,{record:async s=>{events.push(s);}}) as any;
  assert.deepEqual({ok:r.ok,reason:r.reason,message:r.message},{ok:false,reason:'login_information_rejected',message:'Instagram 提示登录信息不正确，原因未确认，未重复提交'});
  assert.ok(events.includes('credentials_login_information_rejected'));assert.ok(!events.some(e=>/incorrect_password/.test(e)));
  assert.equal(b.st.submits,1,'single submission; no TOTP step');
 });
});

test('session: generic message → ip_network_review: account, proxy, counters kept; never released or re-submitted automatically',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const proxyBefore=(await store.account(account)).proxy_id;
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({area:NEW_ROOT_ERROR})});
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  const run=randomUUID();
  await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{}'::jsonb,'logging_in',1,$2::jsonb,now()+interval '1 day')",[run,JSON.stringify([account])]);
  await assert.rejects(runner.run(account,{kind:'login',minutes:8,runId:run},async()=>({})),(e:any)=>e.code==='login_information_rejected'&&/原因未确认/.test(e.message)&&e.details.triage==='ip_network_review');
  const a=await store.account(account);
  assert.deepEqual({status:a.status,reason:a.status_reason,back:a.status_before_cooling,until:a.cooldown_until},{status:'ip_network_review',reason:'login_information_rejected',back:'provisioned',until:null});
  assert.equal(a.proxy_id,proxyBefore,'proxy stays bound');
  const p=await store.proxy(proxyBefore!);assert.deepEqual({account:p.account_id,burned:p.burned,status:p.status},{account,burned:false,status:'bound'});
  const [day]=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
  assert.deepEqual({logins:day.logins,attempts:day.login_attempts},{logins:1,attempts:1});
  assert.equal(b.st.submits,1);
  const [ev]=await store.query("SELECT message,data FROM run_events WHERE run_id=$1 AND step='login' AND level='warn'",[run]);
  assert.match(ev.message,/优先排查 IP\/网络，原因未确认；不判为坏号，保留账号与代理，不自动重新提交/);assert.doesNotMatch(ev.message,/冷却到/);
  assert.deepEqual(ev.data,{reason:'login_information_rejected',triage:'ip_network_review'});
  // The held status is never logged in: the session runner refuses before opening anything.
  let opened=0;
  const r1=new SessionRunner(store,{acquire:async()=>{opened++;throw new Error('must not open');},closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(r1.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='account_state');
  assert.equal(opened,0);
  // Same day after a human releases the review: still refused before typing — one real submission per day.
  await new AccountsService(store,null as any,null as any,null as any).action(account,'release_review');
  assert.equal((await store.account(account)).status,'provisioned');
  const again=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  const r2=new SessionRunner(store,{acquire:async()=>({page:again.page,context:again.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(r2.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='login_submitted_today');
  assert.equal(again.st.submits,0);
  await d.close();
 });
});

for(const [reason,text] of [['incorrect_password','Sorry, your password was incorrect. Please double-check your password.'],['account_not_found',"The username you entered doesn't belong to an account. Please check your username and try again."]] as const){
 test(`session: explicit ${reason} wording → ip_network_review with its original code, account not discarded`,async()=>{
  await withClock(async()=>{
   const {d,store,account}=await sessionDb();
   const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({area:text})});
   const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
   await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code===reason&&e.details.triage==='ip_network_review');
   const a=await store.account(account);
   assert.deepEqual({status:a.status,reason:a.status_reason},{status:'ip_network_review',reason});
   assert.ok(a.proxy_id);const p=await store.proxy(a.proxy_id!);assert.deepEqual({owner:p.account_id,burned:p.burned},{owner:account,burned:false});
   assert.equal(b.st.submits,1);
   const [day]=await store.query('SELECT logins FROM account_days WHERE account_id=$1',[account]);
   assert.equal(day.logins,1,'IP triage must not reset the daily login limit');
   await d.close();
  });
 });
}

// ---------- TOTP on a slow link (~0.7 s per remote call): prepare before generating, one insert, one press ----------
import {Human} from '../server/instagram/human';
import {generateTotp} from '../server/core/totp';
const TOTP_PAGE={totp:true,text:'Enter the 6-digit code from your authentication app'};
const recorder=()=>{const events:{state:string;moves:number;t:number}[]=[];return {events,hooks:(b:any)=>({record:async(state:string)=>{events.push({state,moves:b.st.moves,t:clock.t});}})};};

test('TOTP: field focused and pointer parked on Confirm BEFORE the code exists; insertText once; pressed once',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],latency:700,onSubmit:n=>n===1?TOTP_PAGE:{loggedIn:true}});
  const ig=new InstagramPage(b.page,Date.now()+30*60_000);
  const rec=recorder();
  const r=await loginWithPassword(ig,CREDS,{...rec.hooks(b)});
  assert.equal(r.ok,true);
  const typing=rec.events.find(e=>e.state==='typing_totp')!,submitting=rec.events.find(e=>e.state==='submitting_totp')!;
  assert.equal(submitting.moves-typing.moves,0,'no pointer movement between generating the code and pressing');
  assert.ok(submitting.t-typing.t<15_000,`generation → press took ${submitting.t-typing.t} ms`);
  assert.equal(b.st.inserts,1);assert.equal(b.st.submits,2,'credentials once + Confirm once');
  assert.match(b.st.typed['input[name="verificationCode"]:visible'],/^\d{6}$/);
  assert.equal(b.st.typed['input[name="verificationCode"]:visible'],generateTotp(CREDS.totpSecret,submitting.t).code,'the pressed code is valid at press time');
 });
});

test('TOTP: locally late before pressing → only our unsubmitted code is removed, one refill, still one press',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],latency:700,onSubmit:n=>n===1?TOTP_PAGE:{loggedIn:true},onInsert:n=>{if(n===1)clock.t+=40_000;}});
  const ig=new InstagramPage(b.page,Date.now()+30*60_000);const rec=recorder();
  assert.equal((await loginWithPassword(ig,CREDS,rec.hooks(b))).ok,true);
  assert.equal(b.st.inserts,2);assert.equal(b.st.backspaces,6,'exactly the six typed digits');assert.equal(b.st.submits,2);
  assert.deepEqual(rec.events.filter(e=>/^(typing_totp|totp_cleared_unsubmitted|submitting_totp)$/.test(e.state)).map(e=>e.state),['typing_totp','totp_cleared_unsubmitted','typing_totp','submitting_totp']);
 });
});

test('TOTP: late twice → totp_window_missed (no Confirm press); no cooling (R98), never credential_rejected',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],latency:700,onSubmit:()=>TOTP_PAGE,onInsert:()=>{clock.t+=40_000;}});
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(runner.run(account,{kind:'login',minutes:30},async()=>({})),(e:any)=>e.code==='totp_window_missed');
  assert.equal(b.st.submits,1,'only the credential submit; the code was never pressed');assert.equal(b.st.backspaces,12);
  const a=await store.account(account);
  assert.deepEqual({status:a.status,reason:a.status_reason,cool:a.cooldown_until},{status:'provisioned',reason:'totp_window_missed',cool:null},'R98: no cooling');
  assert.equal((await store.proxy((a as any).proxy_id)).account_id,account,'proxy kept');
  await d.close();
 });
});

test('TOTP: "wrong code" is a verdict only with ≥10 s left at the press; otherwise totp_uncertain',async()=>{
 await withClock(async()=>{
  const wrong={text:'That security code isn\'t valid. Please check the code and try again.'};
  // Ample margin: the pressed code had plenty of validity left.
  const ok=fakeBrowser({forms:[NEW_FORM],latency:50,onSubmit:n=>n===1?TOTP_PAGE:wrong});
  assert.equal((await loginWithPassword(new InstagramPage(ok.page,Date.now()+30*60_000),CREDS,{record:async()=>{}}) as any).reason,'totp_rejected');
  // Thin margin: stall right before the press so ~6 s remain (≥5 s → pressed, <10 s → not a verdict).
  let gen=0;
  const thin=fakeBrowser({forms:[NEW_FORM],latency:50,onSubmit:n=>n===1?TOTP_PAGE:wrong,onInsert:()=>{gen=clock.t;const left=30_000-(clock.t%30_000);clock.t+=Math.max(0,left-6_000);}});
  const r=await loginWithPassword(new InstagramPage(thin.page,Date.now()+30*60_000),CREDS,{record:async()=>{}}) as any;
  assert.equal(r.reason,'totp_uncertain');assert.equal(thin.st.submits,2);assert.ok(gen>0);
 });
});

test('credentials: a dropped key is caught in-page before submitting (typed_value_mismatch, not a wrong-credential verdict)',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({area:'The login information you entered is incorrect.'}),dropKey:'_'});
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='typed_value_mismatch'&&!e.message.includes('test'));
  assert.equal(b.st.submits,0,'never submitted');
  const [day]=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
  assert.deepEqual({logins:day.logins,attempts:day.login_attempts},{logins:0,attempts:1});
  assert.notEqual((await store.account(account)).status,'credential_rejected');
  await d.close();
 });
});

test('adaptive pointer path: fewer points on a slow link, still a multi-point curve',async()=>{
 await withClock(async()=>{
  for(const [latency,expected] of [[700,3],[100,12],[10,28]] as const){
   const b=fakeBrowser({forms:[],latency,onSubmit:()=>({})});
   const h=new Human(b.page,()=>0.5);
   await h.click(b.page.locator('#x'));// measures count/geometry/hit-test round trips, then moves
   const first=b.st.moves;b.st.moves=0;
   await h.moveTo(300,300);
   assert.equal(b.st.moves,expected,`latency ${latency} ms`);assert.ok(first>=3);
  }
 });
});

// ---------- SSH tunnel: configurable deadlines and classified logs ----------
import {openSshTunnel,sshArgs,durationBucket} from '../server/infra/ssh-tunnel';
import {EventEmitter} from 'node:events';
test('ssh: ConnectTimeout and readiness deadline are configurable; failures carry phase and elapsed time',async()=>{
 const host={sshHost:'124.156.141.30',sshPort:22,sshUser:'Administrator',keyPath:'/k',knownHostsPath:'/kh'};
 assert.ok(sshArgs(host,40000,54345).includes('ConnectTimeout=30'),'default 30 s');
 assert.ok(sshArgs(host,40000,54345,20).includes('ConnectTimeout=20'));
 assert.throws(()=>sshArgs(host,40000,54345,0));
 let t=0;const child=()=>Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill(){}}) as any;
 // Becomes ready after 13 s: would have failed with the old 12 s deadline, succeeds with the 35 s default.
 let probes=0;
 const tun=await openSshTunnel(host,54345,{reservePort:async()=>40001,spawn:()=>child(),now:()=>t,probe:async()=>{t+=1000;return ++probes>13;}});
 assert.equal(tun.localPort,40001);
 const exited=child();
 const e=await openSshTunnel(host,54345,{reservePort:async()=>40002,spawn:()=>exited,now:()=>t,timeoutMs:5000,probe:async()=>{t+=1000;exited.exitCode=255;exited.emit('exit',255);return false;}}).then(()=>null,x=>x);
 assert.equal(e.code,'ssh_unavailable');assert.equal(e.details.phase,'process_exited');assert.equal(e.details.exitCode,255);
 const slow=await openSshTunnel(host,54345,{reservePort:async()=>40003,spawn:()=>child(),now:()=>t,timeoutMs:3000,probe:async()=>{t+=1500;return false;}}).then(()=>null,x=>x);
 assert.equal(slow.details.phase,'not_listening');assert.ok(slow.details.elapsedMs>=3000);
 assert.deepEqual([4000,6000,20000,40000].map(durationBucket),['lt5s','5to12s','12to35s','ge35s']);
});

test('typing on a slow link: one element handle per field, one round trip per key, no per-key locator re-resolution',async()=>{
 await withClock(async()=>{
  const b=fakeBrowser({forms:[NEW_FORM],latency:700,onSubmit:()=>({area:NEW_ROOT_ERROR})});
  const h=new Human(b.page,()=>0.5);
  const field=b.page.locator('form').nth(0).locator('input[name="email"]:visible');
  const loc0=b.st.locEvals;
  await h.focusEmpty(field);
  assert.equal(b.st.locEvals-loc0,0,'R66: the click checks (geometry, hit-test, focus) read the resolved node, not the Locator');
  const before=b.st.locEvals,handles0=b.st.handles,evals0=b.st.handleEvals,t0=clock.t;
  await h.typeFocused(field,'test_acc');
  assert.equal(b.st.handles-handles0,1);assert.equal(b.st.handleEvals-evals0,8,'one connected/focused check per key');
  assert.equal(b.st.locEvals-before,0,'no Locator.evaluate while typing');
  assert.equal(await h.valueEquals(field,'test_acc'),true);
  // 8 keys × (check + key) at 700 ms ≈ 11 s plus human gaps; the old path re-resolved the locator before every key.
  assert.ok(clock.t-t0<20_000,`typing took ${clock.t-t0} ms`);
 });
});

for(const [reason,text] of [['email_verification','Confirm your email'],['phone_verification','Confirm your phone']] as const){
 test(`session: after TOTP, ${reason} stops the account without further submissions`,async()=>{
  await withClock(async()=>{
   const {d,store,account}=await sessionDb();
   const b=fakeBrowser({forms:[NEW_FORM],onSubmit:n=>n===1?TOTP_PAGE:{totp:false,text}});
   const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
   await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code===reason||(e.code==='credential_rejected'&&e.details.reason===reason));
   const a=await store.account(account);
   assert.deepEqual({status:a.status,reason:a.status_reason,ever:a.ever_logged_in},{status:'credential_rejected',reason,ever:false});
   assert.equal(b.st.submits,2,'one credential submission and one OTP submission only');
   assertOneTotpPress(b.st,[]);assert.equal(b.st.gotos.at(-1),'about:blank');
   await d.close();
  });
 });
}

// ---------- existing sessions: reuse only after the identity matches; otherwise stop without touching the session ----------
test('existing session of the target account is reused: no typing, no submission, counters untouched',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({}),loggedIn:true,identity:{status:200,id:'42'}});
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  const r=await runner.run(account,{kind:'login',minutes:8},async ctx=>({userId:ctx.userId}));
  assert.deepEqual(r,{userId:'42'});
  assert.deepEqual(b.st.typed,{});assert.equal(b.st.submits,0);assert.equal(b.st.cookieWrites,0);
  const rows=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
  assert.deepEqual(rows.map((x:any)=>({logins:x.logins,attempts:x.login_attempts})),[{logins:0,attempts:0}]);
  await d.close();
 });
});

for(const [label,identity,code] of [['identity cannot be confirmed',{status:404},'identity_unverified'],['another account is logged in',{status:200,id:'99'},'identity_mismatch']] as const){
 for(const ever of [false,true]){
  test(`existing session, ${label} (${ever?'logged in before':'first login'}): stop; no cookie restore, no typing, no counters`,async()=>{
   await withClock(async()=>{
    const {d,store,account}=await sessionDb(ever?'warming':'provisioned');
    if(ever)await store.query("UPDATE accounts SET ever_logged_in=true,session_cipher=$2 WHERE id=$1",[account,store.vault.seal({savedAt:'x',userId:'42',cookies:[]})]);
    const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({loggedIn:true}),loggedIn:true,identity});
    const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
    await assert.rejects(runner.run(account,{kind:ever?'warmup':'login',minutes:8},async()=>({})),(e:any)=>e.code===code);
    assert.deepEqual(b.st.typed,{});assert.equal(b.st.submits,0);assert.equal(b.st.cookieWrites,0,'existing session not overwritten');
    const rows=await store.query('SELECT logins,login_attempts FROM account_days WHERE account_id=$1',[account]);
    assert.deepEqual(rows.map((x:any)=>({logins:x.logins,attempts:x.login_attempts})),[{logins:0,attempts:0}]);
    assert.equal((await store.account(account)).status,ever?'warming':'provisioned','status unchanged');
    await d.close();
   });
  });
 }
}

// ---------- R25: authenticator-app 2FA page; continue from a kept 2FA page without re-typing the password ----------
const AUTH_TEXT='Phawulothando • Instagram\nGo to your authentication app\nEnter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).\nCode\nTrust this device and skip this step from now on\nContinue\nTry another way';
const runnerFor=(store:Store,b:any)=>new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
const dayRow=async(store:Store,account:string)=>(await store.query('SELECT logins,login_attempts,totp_submits,totp_pending FROM account_days WHERE account_id=$1',[account]))[0];

test('classifier: the authenticator-app wording is the TOTP step (was login_unconfirmed); an email code page is not',()=>{
 const base={url:'https://www.instagram.com/accounts/login/',hasTotpInput:false,hasLoginForm:false,loggedIn:false};
 assert.equal(classifyLoginState({...base,text:AUTH_TEXT}),'totp');
 assert.equal(classifyLoginState({...base,text:'Check your email\nEnter the code we sent to j***@gmail.com\nCode\nContinue'}),'email_verification');
 assert.equal(classifyLoginState({...base,text:'Code\nContinue'}),'pending','a bare "Code" + Continue is not 2FA');
});

test('first login reaching the new 2FA page: one password submit, one code press via Continue, logged in',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:n=>n===1?{text:AUTH_TEXT}:{loggedIn:true}});
  await runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({}));
  assert.equal(b.st.submits,2);assert.equal(b.st.inserts,1);
  assert.deepEqual({insertTexts:b.st.insertTexts,codeKeys:b.st.codeKeys},{insertTexts:0,codeKeys:6},'R62: the authenticator-app code is typed key by key');
  assert.deepEqual(await dayRow(store,account),{logins:1,login_attempts:1,totp_submits:1,totp_pending:false});
  assert.equal((await store.account(account)).status,'warming');
  await d.close();
 });
});

test('unrecognised 2FA controls: no code typed, page KEPT (not parked), day marked pending; a later job continues there without the password',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:n=>n===1?{text:AUTH_TEXT}:{loggedIn:true},
   totpControls:{inputs:[{name:'',inForm:true,empty:true},{name:'',inForm:true,empty:true}],buttons:['Continue']}});
  await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='totp_form_unrecognized'&&/totp_input_ambiguous/.test(e.message));
  assert.equal(b.st.submits,1,'password only');assert.equal(b.st.inserts,0);
  assert.ok(!b.st.gotos.includes('about:blank'),'the confirmed 2FA page is kept');
  assert.deepEqual(await dayRow(store,account),{logins:1,login_attempts:1,totp_submits:0,totp_pending:true});
  const a=await store.account(account);assert.deepEqual({status:a.status,reason:a.status_reason,cool:a.cooldown_until},{status:'provisioned',reason:'totp_form_unrecognized',cool:null},'R98: no cooling');
  // The page is now recognisable. A later job continues there — no navigation, no credentials (no cool-down to clear).
  b.st.totpControls={inputs:[{name:'',inForm:true,empty:true}],buttons:['Continue','Try another way']};
  const typedBefore=JSON.stringify(Object.keys(b.st.typed)),gotosBefore=b.st.gotos.length;
  await runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({}));
  assert.equal(b.st.submits,2,'one code press, password never re-submitted');assert.equal(b.st.inserts,1);
  assert.equal(b.st.gotos.length-gotosBefore,1,'only the final park to about:blank, no home navigation');
  assert.equal(JSON.stringify(Object.keys(b.st.typed).filter(k=>!/form input:is/.test(k))),typedBefore.replace(/,?"form input:is[^"]*"/,''),'no credential field typed again');
  assert.deepEqual(await dayRow(store,account),{logins:1,login_attempts:1,totp_submits:1,totp_pending:false},'counters kept, never reset');
  assert.equal((await store.account(account)).status,'warming');
  await d.close();
 });
});

test('2FA context lost (page no longer 2FA): totp_context_lost — no password re-typed, counters kept',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  await store.bumpDay(account,dayIn('America/Chicago'),{logins:1,login_attempts:1});await store.setTotpPending(account,dayIn('America/Chicago'),true);
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({}),url:'about:blank'});
  await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='totp_context_lost'&&/需要恢复登录上下文/.test(e.message));
  assert.deepEqual(b.st.typed,{});assert.equal(b.st.submits,0);
  assert.deepEqual(await dayRow(store,account),{logins:1,login_attempts:1,totp_submits:0,totp_pending:true});
  await d.close();
 });
});

for(const [label,setup,code] of [
 ['a code was already pressed today',{logins:1,totp_submits:1},'totp_submitted_today'],
 ['no password submission today',{logins:0,totp_submits:0},'totp_page_without_submit'],
] as const){
 test(`kept 2FA page but ${label}: ${code}, nothing typed or pressed`,async()=>{
  await withClock(async()=>{
   const {d,store,account}=await sessionDb();
   await store.bumpDay(account,dayIn('America/Chicago'),setup);
   const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({loggedIn:true}),url:'https://www.instagram.com/accounts/login/',text:AUTH_TEXT});
   await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code===code);
   assert.deepEqual(b.st.typed,{});assert.equal(b.st.submits,0);
   const row=await dayRow(store,account);assert.deepEqual({logins:row.logins,totp:row.totp_submits},{logins:setup.logins,totp:setup.totp_submits});
   await d.close();
  });
 });
}

// ---------- R26: after the 2FA Continue → /accounts/onetap → identity; real 429 stops, unresolved prompt stops earlier ----------
/** TOTP evidence: exactly one real press; at most TOTP_MAX_FILLS local fills, each extra fill preceded by removing exactly
 *  the six unsubmitted digits; nothing pressed before the last fill. */
function assertOneTotpPress(st:{log:string[];inserts:number;backspaces:number},after:string[]){
 // From the first code fill on (a password submit before it is logged as 'press' too and is not a code press).
 const all=st.log.filter(x=>['insert','press',...after].includes(x)),seq=all.slice(all.indexOf('insert'));
 assert.ok(all.indexOf('insert')>=0,'a code was filled');
 assert.equal(seq.filter(x=>x==='press').length,1,'exactly one real code press');
 assert.ok(st.inserts>=1&&st.inserts<=2,`local fills ${st.inserts}`);
 assert.equal(st.backspaces,6*(st.inserts-1),'only our unsubmitted code was removed before a refill');
 assert.deepEqual(seq.slice(st.inserts-1),['insert','press',...after],'order after the last fill');
 assert.deepEqual(seq.slice(0,st.inserts-1),Array(st.inserts-1).fill('insert'),'nothing pressed before the last fill');
}
const ONETAP_URL='https://www.instagram.com/accounts/onetap/?next=%2F';
const ONETAP_TEXT="Save your login info?\nWe can save your login info on this browser so you don't need to enter it again.\nSave info\nNot now";
async function resumeFixture(extra:Partial<Parameters<typeof fakeBrowser>[0]>){
 const {d,store,account}=await sessionDb();
 const today=dayIn('America/Chicago');
 await store.bumpDay(account,today,{logins:1});// today's password submission already happened (counted, never replayed)
 const run=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{}'::jsonb,'logging_in',1,$2::jsonb,now()+interval '1 day')",[run,JSON.stringify([account])]);
 const b=fakeBrowser({forms:[NEW_FORM],url:'https://www.instagram.com/accounts/login/two_step_verification/',text:AUTH_TEXT,
  onSubmit:()=>({loggedIn:true,url:ONETAP_URL,text:ONETAP_TEXT}),...extra});
 return {d,store,account,run,today,b};
}
const accountRow=async(store:Store,account:string)=>(await store.query('SELECT status,status_reason,ever_logged_in,session_cipher FROM accounts WHERE id=$1',[account]))[0];

test('after 2FA: "Not now" on onetap BEFORE the identity GET; a real 429 there stops — counters kept, restricted, no backup, "身份待核验"',async()=>{
 await withClock(async()=>{
  const {d,store,account,run,today,b}=await resumeFixture({identity:{status:429}});
  const before=(await store.account(account)).status;
  await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8,runId:run},async()=>{throw new Error('body must not run');}),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
  assertOneTotpPress(b.st,['not_now','identity_get']);// order: code, one Continue, decline prompt, one identity request
  assert.equal(b.st.apiCalls,1);assert.equal(b.st.submits,1,'one code press; password never re-submitted');
  const day=(await store.query('SELECT logins,login_attempts,totp_submits,restricted,restriction FROM account_days WHERE account_id=$1 AND day=$2',[account,today]))[0];
  assert.deepEqual(day,{logins:1,login_attempts:0,totp_submits:1,restricted:true,restriction:'rate_limited'});
  const a=await accountRow(store,account);
  // R76 (user decision 2026-10-21): no cooling — a temporary restriction only ends the session; the status is kept.
  assert.notEqual(a.status,'cooling');assert.equal((await store.account(account)).cooldown_until,null);
  assert.deepEqual({ever:a.ever_logged_in,backup:a.session_cipher},{ever:false,backup:null});
  assert.ok(['logging_in',before].includes(a.status),a.status);
  const msgs=(await store.query('SELECT message FROM run_events WHERE run_id=$1',[run])).map((e:any)=>e.message as string);
  assert.ok(msgs.some(m=>/登录已通过（2FA 已通过），身份待核验（rate_limited），已停止；未备份会话、未采集，不重放密码或验证码/.test(m)),msgs.join(' | '));
  // R76: a temporary restriction no longer refuses the next session; the day keeps the record (above).
  await d.close();
 });
});

for(const [label,extra,reason] of [
 ['no unique "Not now"',{notNowCount:0},'not_now_missing'],
 ['two "Not now"',{notNowCount:2},'not_now_ambiguous'],
 ['"Not now" does not navigate',{onetapStuck:true},'still_on_onetap'],
] as const){
 test(`after 2FA, onetap prompt unresolved (${label}): stop with a non-credential result — NO identity GET, no backup`,async()=>{
  await withClock(async()=>{
   const {d,store,account,run,today,b}=await resumeFixture(extra);
   await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8,runId:run},async()=>{throw new Error('body must not run');}),(e:any)=>e.code==='save_login_prompt_unresolved'&&e.details.reason===reason);
   assert.equal(b.st.apiCalls,0,'no identity request');assert.equal(b.st.submits,1);
   const a=await accountRow(store,account);
   // R76: no cooling — the session stops, the account is not cooled (no next-day time).
   assert.notEqual(a.status,'cooling');assert.equal((await store.account(account)).cooldown_until,null);
   assert.deepEqual({ever:a.ever_logged_in,backup:a.session_cipher},{ever:false,backup:null});
   assert.ok(a.status!=='credential_rejected'&&a.status!=='ip_network_review');
   const day=(await store.query('SELECT logins,totp_submits,restricted FROM account_days WHERE account_id=$1 AND day=$2',[account,today]))[0];
   assert.deepEqual(day,{logins:1,totp_submits:1,restricted:false});
   const msgs=(await store.query('SELECT message FROM run_events WHERE run_id=$1',[run])).map((e:any)=>e.message as string);
   assert.ok(msgs.some(m=>/身份待核验（save_login_prompt_unresolved）/.test(m)),msgs.join(' | '));
   await d.close();
  });
 });
}

test('not on onetap after the login: identity check proceeds as before (prompt step is a no-op)',async()=>{
 await withClock(async()=>{
  const {d,store,account,b}=await resumeFixture({onSubmit:()=>({loggedIn:true,url:'https://www.instagram.com/',text:'Home'})});
  await runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({}));
  assert.ok(!b.st.log.includes('not_now'));assert.equal(b.st.apiCalls,1);
  assert.equal((await accountRow(store,account)).status,'warming');
  await d.close();
 });
});

// ---------- R27: a 429 pauses (no next-day lock), only a human clears it; existing sessions also decline onetap ----------
import {SchedulerService} from '../server/services/scheduler.service';
import {coolingMessage} from '../server/services/runs.service';
const existingSession=(extra:Partial<Parameters<typeof fakeBrowser>[0]>={})=>fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({}),loggedIn:true,...extra});
async function withRun(store:Store,account:string){const run=randomUUID();await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{}'::jsonb,'collecting',1,$2::jsonb,now()+interval '1 day')",[run,JSON.stringify([account])]);return run;}

test('existing logged-in session landing on onetap: "Not now" BEFORE the identity GET; unresolved → no identity GET',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb('warming');
  await store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[account]);
  const b=existingSession({homeRedirect:ONETAP_URL,identity:{status:200,id:'42'}});
  const r=await runnerFor(store,b).run(account,{kind:'warmup',minutes:8},async ctx=>({userId:ctx.userId}));
  assert.deepEqual(r,{userId:'42'});
  assert.deepEqual(b.st.log.filter(x=>['home_redirect','not_now','identity_get'].includes(x)),['home_redirect','not_now','identity_get']);
  assert.deepEqual(b.st.typed,{});assert.equal(b.st.submits,0);
  // Unresolved prompt on the same path: stop, no identity request, no state verdict beyond the cool-down.
  const run=await withRun(store,account);
  const c=existingSession({homeRedirect:ONETAP_URL,notNowCount:0});
  await assert.rejects(runnerFor(store,c).run(account,{kind:'warmup',minutes:8,runId:run},async()=>{throw new Error('body must not run');}),(e:any)=>e.code==='save_login_prompt_unresolved'&&e.details.reason==='not_now_missing');
  assert.equal(c.st.apiCalls,0);
  const a=await store.account(account);assert.deepEqual({status:a.status,until:a.cooldown_until},{status:'warming',until:null},'R76: not cooled');
  assert.ok((await store.query('SELECT message FROM run_events WHERE run_id=$1',[run])).some((e:any)=>/身份待核验/.test(e.message)));
  await d.close();
 });
});

test('a real 429 stops the session; R76: the account is not paused or cooled (a legacy paused row stays explained and is never auto-released)',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb('warming');
  await store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[account]);
  const today=dayIn('America/Chicago');await store.bumpDay(account,today,{logins:1,login_attempts:1,totp_submits:1});
  const run=await withRun(store,account);
  const b=existingSession({identity:{status:429}});
  await assert.rejects(runnerFor(store,b).run(account,{kind:'warmup',minutes:8,runId:run},async()=>{throw new Error('body must not run');}),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
  assert.equal(b.st.apiCalls,1,'one identity request, no retry');
  const a=await store.account(account);
  // R76 (user decision 2026-10-21, replaces R27's pause): no cooling, no pause — the session stopped; the account keeps
  // its status and the day keeps the record.
  assert.deepEqual({status:a.status,until:a.cooldown_until,back:a.status_before_cooling},{status:'warming',until:null,back:null});
  const day=(await store.query('SELECT restricted,restriction FROM account_days WHERE account_id=$1 AND day=$2',[account,today]))[0];
  assert.deepEqual(day,{restricted:true,restriction:'rate_limited'});
  const [ev]=await store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='restriction'",[run]);
  assert.match(ev.message,/本次会话已停止；不冷却/);assert.doesNotMatch(ev.message,/冷却到|暂停该账号/);
  // A legacy paused row (created before R76) is still explained without a fake date, and never released by the scheduler.
  await store.query("UPDATE accounts SET status='cooling',status_reason='rate_limited',cooldown_until=NULL,status_before_cooling='warming' WHERE id=$1",[account]);
  const sched=new SchedulerService(store,null as any,null as any,null as any,null as any,null as any);
  for(let i=0;i<5;i++)await sched.releaseCooldowns();
  assert.equal((await store.account(account)).status,'cooling');
  const msg=coolingMessage([await store.account(account)])!;
  assert.match(msg,/sec\*\*\*|tes\*\*\*/);assert.match(msg,/本次接口限流已暂停，可人工解除后重试/);assert.match(msg,/调度不会自动重试/);
  assert.doesNotMatch(msg,/未知时间|到期|次日|明天/);
  await d.close();
 });
});

test('manual clear: only a rate_limited day is released; counters unchanged; original evidence kept and the release audited',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb('provisioned');
  const today=dayIn('America/Chicago');await store.bumpDay(account,today,{logins:1,login_attempts:1,totp_submits:1});
  const run=await withRun(store,account);
  const b=existingSession({identity:{status:429}});
  await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8,runId:run},async()=>({})),(e:any)=>e instanceof RestrictionError);
  // R76: a 429 no longer pauses the account; the manual release still serves a paused row from before R76.
  assert.equal((await store.account(account)).status,'provisioned');
  await store.query("UPDATE accounts SET status='cooling',status_reason='rate_limited',cooldown_until=NULL,status_before_cooling='provisioned' WHERE id=$1",[account]);
  const accounts=new AccountsService(store,null as any,null as any,null as any);
  assert.deepEqual(await accounts.action(account,'clear_cooldown'),{ok:true,clearedRateLimit:true});
  const a=await store.account(account);
  assert.deepEqual({status:a.status,reason:a.status_reason,until:a.cooldown_until},{status:'provisioned',reason:'admin_clear_rate_limit',until:null});
  const day=(await store.query('SELECT logins,login_attempts,totp_submits,restricted,restriction FROM account_days WHERE account_id=$1 AND day=$2',[account,today]))[0];
  assert.deepEqual(day,{logins:1,login_attempts:1,totp_submits:1,restricted:false,restriction:'rate_limited'},'counters never decrease; restriction text kept as history');
  const events=(await store.query("SELECT message,data FROM run_events WHERE run_id=$1 AND step='restriction' ORDER BY id",[run]));
  assert.equal(events.length,2);assert.match(events[0].message,/触发 rate_limited/);
  assert.match(events[1].message,/人工解除接口限流（rate_limited），可重试；今日提交计数不变，原限制记录保留/);assert.equal(events[1].data.action,'admin_clear_rate_limit');
  // Retry after the release: the existing session is reused — no password, no code.
  const again=existingSession({identity:{status:200,id:'42'}});
  await runnerFor(store,again).run(account,{kind:'login',minutes:8},async()=>({}));
  assert.equal(again.st.submits,0);assert.deepEqual(again.st.typed,{});
  await d.close();
 });
});

test('R76: other restrictions no longer lock the account; a legacy next-day lock still cannot be cleared by the manual 429 release',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb('warming');
  await store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[account]);
  const today=dayIn('America/Chicago');
  const b=existingSession({homeRedirect:'https://www.instagram.com/',text:'Please wait a few minutes before you try again.'});
  await assert.rejects(runnerFor(store,b).run(account,{kind:'warmup',minutes:8},async()=>({})),(e:any)=>e instanceof RestrictionError&&e.restriction==='please_wait');
  // R76: no next-day lock any more — the account is not cooled; the day keeps the record.
  const a=await store.account(account);
  assert.deepEqual({status:a.status,until:a.cooldown_until},{status:'warming',until:null});
  const day=(await store.query('SELECT restricted,restriction FROM account_days WHERE account_id=$1 AND day=$2',[account,today]))[0];
  assert.deepEqual(day,{restricted:true,restriction:'please_wait'});
  // A legacy next-day lock (before R76) of another restriction still cannot be cleared by the manual 429 release.
  await store.query("UPDATE accounts SET status='cooling',status_reason='please_wait',cooldown_until=now()+interval '1 day',status_before_cooling='warming' WHERE id=$1",[account]);
  await assert.rejects(new AccountsService(store,null as any,null as any,null as any).action(account,'clear_cooldown'),(e:any)=>e.code==='restriction_not_clearable');
  assert.equal((await store.account(account)).status,'cooling');
  await d.close();
 });
});

// ---------- R28: the page's own viewer data confirms the identity; the rate-limited profile API is not called ----------
test('existing session: viewer data matches → identity confirmed without the (429-prone) profile request',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb('warming');
  await store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[account]);
  const b=existingSession({identity:{status:429},viewer:[{source:'polaris_viewer',usernameMatches:true,idMatches:true},{source:'xdt_viewer',usernameMatches:true,idMatches:true}]});
  const r=await runnerFor(store,b).run(account,{kind:'warmup',minutes:8},async ctx=>({userId:ctx.userId}));
  assert.deepEqual(r,{userId:'42'});assert.equal(b.st.apiCalls,0,'no identity request at all');
  const day=(await store.query('SELECT restricted FROM account_days WHERE account_id=$1',[account]))[0];assert.equal(day.restricted,false);
  // A disagreeing viewer record stops the session — no request, no fallback.
  const c=existingSession({identity:{status:200,id:'42'},viewer:[{source:'polaris_viewer',usernameMatches:true,idMatches:false}]});
  await assert.rejects(runnerFor(store,c).run(account,{kind:'warmup',minutes:8},async()=>({})),(e:any)=>e.code==='identity_mismatch');
  assert.equal(c.st.apiCalls,0);assert.deepEqual(c.st.typed,{});
  await d.close();
 });
});

// ---------- R45: a closed page / CDP / SSH transport keeps its classification through Human → login → SessionRunner ----------
// Real case 2026-10-20 05:28:02: the CDP SSH tunnel exited (255) during a FIRST login before any password was typed; the
// job failed 3 ms later as "page_changed" and the account stayed "logging_in" forever (no retry, no manual login).
const CLOSED='Target page, context or browser has been closed';
/** A tunnel that ended on its own (not our close) shortly before — what the CDP SSH tunnel reported at 05:28:02. */
const droppedTunnel=()=>({localPort:1,remotePort:56631,alive:()=>false,close:()=>{},ended:()=>({at:Date.now()-3,byUs:false,kind:'exit',code:255,signal:null})});
/** The form's username field (reached as form.nth(i).locator('input[name="email"]…')) fails with `err` on every in-page call. */
function failUsernameField(b:any,err:()=>Error){
 const orig=b.page.locator;const boom=async()=>{throw err();};
 b.page.locator=(sel:string)=>{const l=orig(sel);return {...l,nth:()=>({...l,locator:(x:string)=>x.includes('email')?{...orig(x),evaluate:boom,elementHandle:boom}:orig(x),getByRole:l.getByRole})};};
}
const runnerWith=(store:Store,b:any,tunnel?:any)=>new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{},...(tunnel?{tunnel}:{})}),closeProfile:async()=>{}} as any,new ProxiesService(store));
const dayOf=async(store:Store,account:string)=>(await store.query('SELECT logins,login_attempts,totp_submits FROM account_days WHERE account_id=$1',[account]))[0];

test('R45 Human→login→SessionRunner: the target closes while typing the username (SSH tunnel down) → transport_closed, not page_changed/login_step_failed; 0 submitted → back to 待首登',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});failUsernameField(b,()=>new Error(CLOSED));
  const e=await runnerWith(store,b,droppedTunnel()).run(account,{kind:'login',minutes:8},async()=>({})).then(()=>null,x=>x);
  assert.equal(e?.code,'transport_closed');assert.equal(e.details.connection.verdict,'ssh_tunnel_down');
  assert.equal(b.st.submits,0);assert.deepEqual(await dayOf(store,account),{logins:0,login_attempts:1,totp_submits:0});
  const a=await store.account(account);
  assert.deepEqual({status:a.status,reason:a.status_reason,proxy:a.proxy_id!==null,profile:a.bit_profile_id},{status:'provisioned',reason:'login_interrupted_before_submit:transport_closed',proxy:true,profile:'bit1'});
  await d.close();
 });
});

test('R45 login wrapper: a closed target while checking the username field is NOT "page_changed"/"login_step_failed" (a closure → browser_target_closed without other signals)',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  failUsernameField(b,()=>new Error(CLOSED));
  const e=await runnerWith(store,b).run(account,{kind:'login',minutes:8},async()=>({})).then(()=>null,x=>x);
  assert.notEqual(e?.code,'page_changed');assert.equal(e?.code,'browser_target_closed');
  assert.equal((await store.account(account)).status,'provisioned');
  await d.close();
 });
});

test('R45 an ordinary navigation ("Execution context was destroyed") stays page_changed without a close signal; with the tunnel down it is the closure',async()=>{
 for(const tunnel of [undefined,droppedTunnel()]){
  await withClock(async()=>{
   const {d,store,account}=await sessionDb();
   const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
   failUsernameField(b,()=>new Error('Execution context was destroyed, most likely because of a navigation'));
   const e=await runnerWith(store,b,tunnel).run(account,{kind:'login',minutes:8},async()=>({})).then(()=>null,x=>x);
   if(tunnel){assert.equal(e?.code,'transport_closed');assert.equal(e.details.originalCode,'page_changed');}
   else assert.equal(e?.code,'page_changed','a real page change is not called a transport problem');
   assert.equal((await store.account(account)).status,'provisioned','0 submitted → 待首登 either way');
   await d.close();
  });
 }
});

test('R45 closure AFTER the password was submitted → transport_closed, logins=1, the account stays "logging_in" (never re-submitted automatically)',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>{throw new Error(CLOSED);}});
  const e=await runnerWith(store,b,droppedTunnel()).run(account,{kind:'login',minutes:8},async()=>({})).then(()=>null,x=>x);
  assert.equal(e?.code,'transport_closed');
  assert.equal(b.st.submits,1);assert.equal((await dayOf(store,account)).logins,1);
  assert.equal((await store.account(account)).status,'logging_in');
  // A new login the same day is refused before anything is typed (one submission per day).
  const b2=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  await store.query("UPDATE accounts SET status='provisioned' WHERE id=$1",[account]);
  await assert.rejects(runnerWith(store,b2).run(account,{kind:'login',minutes:8},async()=>({})),(x:any)=>x.code==='login_submitted_today');
  assert.equal(b2.st.submits,0);assert.deepEqual(b2.st.typed,{});
  await d.close();
 });
});

test('R45 a real restriction during the first login stays a restriction (cooling), never released to 待首登',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({emit429:'https://www.instagram.com/api/v1/web/accounts/login/ajax/'})});
  const e=await runnerWith(store,b).run(account,{kind:'login',minutes:8},async()=>({})).then(()=>null,x=>x);
  assert.ok(e instanceof RestrictionError);
  assert.notEqual((await store.account(account)).status,'provisioned');
  await d.close();
 });
});

test('R46: a successful (explicit) first login ends the admin login hold, so the run may continue normally; a failed one keeps it',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  await store.query("UPDATE accounts SET login_hold='admin_reassign:test' WHERE id=$1",[account]);
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:n=>n===1?{text:AUTH_TEXT}:{loggedIn:true}});
  await runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({}));
  const a=await store.account(account);assert.equal(a.status,'warming');assert.equal(a.login_hold,null);
  await d.close();
 });
 await withClock(async()=>{
  const {d,store,account}=await sessionDb();
  await store.query("UPDATE accounts SET login_hold='admin_reassign:test' WHERE id=$1",[account]);
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});
  await assert.rejects(runnerFor(store,b).run(account,{kind:'login',minutes:8},async()=>({})));
  assert.equal((await store.account(account)).login_hold,'admin_reassign:test','no successful login → the hold stays');
  await d.close();
 });
});

// ---------- R115 (user decision 2026-10-27: "商家会给我cookie，能用cookie去登吗"): the supplier's session ----------
import {parseImportedCookies} from '../server/instagram/identity';
test('R115: supplier cookies are read from a JSON export or a Cookie header; sessionid and a numeric ds_user_id are required',()=>{
 const now=Date.parse('2026-10-27T06:00:00Z');
 const json=JSON.stringify([{name:'sessionid',value:'42%3Aabc',domain:'.instagram.com',path:'/',expirationDate:1800000000,httpOnly:true,secure:true,sameSite:'no_restriction'},
  {name:'ds_user_id',value:'42',domain:'.instagram.com'},{name:'csrftoken',value:'tok',domain:'.instagram.com',sameSite:'lax'},{name:'c_user',value:'9',domain:'.facebook.com'}]);
 const a=parseImportedCookies(json,now);assert.ok(a.ok);
 if(a.ok){assert.equal(a.backup.userId,'42');assert.deepEqual(a.names,['csrftoken','ds_user_id','sessionid'],'other domains dropped');
  const s=a.backup.cookies.find(c=>c.name==='sessionid')!;assert.equal(s.expires,1800000000);assert.equal(s.sameSite,'None');assert.equal(s.httpOnly,true);
  assert.equal(a.backup.cookies.find(c=>c.name==='csrftoken')!.sameSite,'Lax');}
 const h=parseImportedCookies('Cookie: sessionid=42%3Aabc; ds_user_id=42; csrftoken=tok; mid=xyz',now);assert.ok(h.ok);
 if(h.ok){assert.equal(h.backup.cookies.length,4);assert.ok(h.backup.cookies.every(c=>c.domain==='.instagram.com'&&c.secure));}
 for(const [bad,why] of [['ds_user_id=42; csrftoken=t','没有 sessionid'],['sessionid=x; ds_user_id=abc','ds_user_id'],['[{"oops"','JSON'],['{"x":1}','cookie 列表']] as const){
  const r=parseImportedCookies(bad,now);assert.equal(r.ok,false,bad);if(!r.ok)assert.match(r.reason,new RegExp(why));}
});

async function importedDb(){
 const db=await sessionDb();
 const p=parseImportedCookies('sessionid=42%3Aabc; ds_user_id=42; csrftoken=tok');assert.ok(p.ok);
 if(p.ok)await db.store.query('UPDATE accounts SET session_cipher=$2,session_saved_at=now() WHERE id=$1',[db.account,db.store.vault.seal(p.backup)]);
 return db;
}
test('R115: a never-logged-in account with the imported session logs in by restoring it and checking the identity — no password, no code',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await importedDb();
  const b=fakeBrowser({forms:[NEW_FORM],viewer:[{source:'polaris_viewer',usernameMatches:true,idMatches:true}],onSubmit:()=>({})});
  const ctx=b.page.context();ctx.addCookies=async()=>{b.st.cookieWrites++;b.st.loggedIn=true;};
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:ctx,release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await runner.run(account,{kind:'login',minutes:8},async()=>({}));
  assert.equal(b.st.cookieWrites,1,'the imported session restored once');
  assert.equal(b.st.submits,0);assert.deepEqual(b.st.typed,{},'nothing typed');
  const a=await store.account(account);assert.equal(a.ever_logged_in,true);assert.equal(a.status,'warming');assert.equal(a.status_reason,'supplier_session_ok');
  const [day]=await store.query('SELECT coalesce(sum(logins),0)::int AS logins FROM account_days WHERE account_id=$1',[account]);assert.equal(day.logins,0,'no password submission counted');
  await d.close();
 });
});
test('R115: an imported session that does not log in stops — never a fallback to the password',async()=>{
 await withClock(async()=>{
  const {d,store,account}=await importedDb();
  const b=fakeBrowser({forms:[NEW_FORM],onSubmit:()=>({})});// addCookies does not log in (expired cookie)
  const runner=new SessionRunner(store,{acquire:async()=>({page:b.page,context:b.page.context(),release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(store));
  await assert.rejects(runner.run(account,{kind:'login',minutes:8},async()=>({})),(e:any)=>e.code==='imported_session_rejected');
  assert.equal(b.st.submits,0);assert.deepEqual(b.st.typed,{});
  const a=await store.account(account);assert.equal(a.ever_logged_in,false);
  await d.close();
 });
});
test('R115: import refused for an account that logged in before or has a job; audited with cookie names only',async()=>{
 const {d,store,account}=await sessionDb('provisioned','Asia/Tokyo');
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new AccountsService(store,jobs,{} as any,new ProxiesService(store));
 const r=await svc.importCookies(account,{cookies:'sessionid=42%3Aabc; ds_user_id=42',confirm:true});
 assert.deepEqual(r.names,['ds_user_id','sessionid']);
 const [h]=await store.query("SELECT snapshot FROM account_history WHERE account_id=$1 AND action='session_imported'",[account]);
 assert.deepEqual(h.snapshot.cookies,['ds_user_id','sessionid']);assert.ok(!JSON.stringify(h.snapshot).includes('abc'),'no values in the audit');
 await assert.rejects(svc.importCookies(account,{cookies:'ds_user_id=42; x=1',confirm:true}),(e:any)=>e.code==='cookies_invalid');
 await store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[account]);
 await assert.rejects(svc.importCookies(account,{cookies:'sessionid=42%3Aabc; ds_user_id=42',confirm:true}),(e:any)=>e.code==='account_logged_in');
 await d.close();
});
