// Real-evidence regressions (2026-10-18): new/old login forms, exact app-shell 429 route, alive() unknown.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chooseLoginForm,loginWithPassword,type LoginFormInfo} from '../server/instagram/login';
import {RestrictionGuard,isAppShellRouteDefinitions429,routeCategory} from '../server/instagram/restriction';
import {RestrictionError} from '../server/core/errors';
import {CloudPcClient,type HostRef} from '../server/infra/cloud-pc-client';

const f=(name:string,type:string,visible=true,empty=true)=>({name,type,visible,empty});
const b=(label:string,kind:'button'|'role_button'|'submit_input',visible=true)=>({label,kind,visible});
// Observed new root form: email/pass, DIV role=button aria-label "Log In", a Facebook button and a hidden submit.
const NEW_FORM:LoginFormInfo={fields:[f('email','text'),f('pass','password')],buttons:[b('Log In','role_button'),b('Log in with Facebook','button'),b('','submit_input',false)]};
const OLD_FORM:LoginFormInfo={fields:[f('username','text'),f('password','password')],buttons:[b('Log in','button')]};

test('login form: new and old layouts are accepted strictly within one form',()=>{
 assert.deepEqual(chooseLoginForm([NEW_FORM]),{ok:true,formIndex:0,userName:'email',passName:'pass'});
 assert.deepEqual(chooseLoginForm([{fields:[],buttons:[b('Search','button')]},OLD_FORM]),{ok:true,formIndex:1,userName:'username',passName:'password'});
 assert.deepEqual(chooseLoginForm([{...NEW_FORM,fields:[...NEW_FORM.fields,f('email','text',false,true)]}]).ok,true,'a hidden EMPTY duplicate is tolerated');
});

test('login form: hidden/duplicate/non-empty fields and ambiguous buttons are refused (nothing is typed)',()=>{
 const cases:[string,LoginFormInfo[],string][]=[
  ['two visible user fields',[{...NEW_FORM,fields:[f('email','text'),f('username','text'),f('pass','password')]}],'ambiguous_user_field'],
  ['two visible password fields',[{...NEW_FORM,fields:[f('email','text'),f('pass','password'),f('password','password')]}],'ambiguous_password_field'],
  ['hidden duplicate with a value',[{...NEW_FORM,fields:[...NEW_FORM.fields,f('pass','password',false,false)]}],'non_empty_login_field'],
  ['visible field prefilled',[{...NEW_FORM,fields:[f('email','text',true,false),f('pass','password')]}],'non_empty_login_field'],
  ['fields split over two forms',[{fields:[f('email','text')],buttons:[b('Log In','role_button')]},{fields:[f('pass','password')],buttons:[]}],'no_login_form'],
  ['two login forms',[NEW_FORM,OLD_FORM],'multiple_login_forms'],
  ['only the Facebook button',[{...NEW_FORM,buttons:[b('Log in with Facebook','button'),b('','submit_input',false)]}],'no_submit'],
  ['two Log in buttons',[{...NEW_FORM,buttons:[b('Log In','role_button'),b('Log in','button')]}],'ambiguous_submit'],
  ['hidden Log in only',[{...NEW_FORM,buttons:[b('Log In','role_button',false)]}],'no_submit'],
  ['password shown as text',[{...NEW_FORM,fields:[f('email','text'),f('pass','text')]}],'no_login_form'],
  ['no forms',[],'no_login_form'],
 ];
 for(const [label,forms,reason] of cases)assert.deepEqual(chooseLoginForm(forms),{ok:false,reason},label);
 // R109 prefilled: only the chosen visible user / password fields may hold a value; the values are compared afterwards
 assert.deepEqual(chooseLoginForm([{...NEW_FORM,fields:[f('email','text',true,false),f('pass','password',true,false)]}],{prefilled:true}),{ok:true,formIndex:0,userName:'email',passName:'pass'});
 assert.deepEqual(chooseLoginForm([{...NEW_FORM,fields:[...NEW_FORM.fields,f('pass','password',false,false)]}],{prefilled:true}),{ok:false,reason:'non_empty_login_field'},'a hidden duplicate with a value is still refused');
});

/** Minimal InstagramPage double for loginWithPassword: records navigation and typing targets. */
function fakeIg(opts:{rootForms:LoginFormInfo[];loginPageThrows?:boolean;loginForms?:LoginFormInfo[]}){
 let url='about:blank';const gotos:string[]=[],typed:string[]=[];
 const counter=(n:number,sel='')=>({count:async()=>n,inputValue:async()=>'',sel});
 const form={locator:(sel:string)=>counter(1,sel),getByRole:()=>counter(1,'submit')};
 const page={url:()=>url,evaluate:async(fn:unknown)=>typeof fn==='string'?(url.endsWith('/accounts/login/')?opts.loginForms??[]:opts.rootForms):'',
  context:()=>({cookies:async()=>[]}),locator:()=>({nth:()=>form})};
 const ig:any={page,goto:async(u:string)=>{gotos.push(u);if(u.endsWith('/accounts/login/')&&opts.loginPageThrows)throw new Error('net::ERR_HTTP_RESPONSE_CODE_FAILURE');url=u;},
  dismissKnownDialogs:async()=>0,surfaceText:async()=>'',guard:async()=>{},
  human:{type:async(loc:any)=>{typed.push(loc.sel);throw new Error('stop_after_typing_target');},pause:async()=>{},click:async()=>{throw new Error('no click');}}};
 return {ig,gotos,typed};
}
const creds={username:'test_acc',password:'pw-123',totpSecret:'JBSWY3DPEHPK3PXP'};

test('login uses the root form when it is unique and empty; /accounts/login/ is not requested',async()=>{
 const t=fakeIg({rootForms:[NEW_FORM]});
 // An unexpected (non-AppError) failure while typing becomes a stage-tagged code without the raw message.
 await assert.rejects(loginWithPassword(t.ig,creds,{record:async()=>{}}),(e:any)=>e.code==='login_step_failed'&&e.details.stage==='type_username'&&e.details.errorName==='Error'&&!/stop_after_typing_target/.test(e.message));
 assert.deepEqual(t.gotos,['https://www.instagram.com/']);
 assert.deepEqual(t.typed,['input[name="email"]:visible'],'types into the chosen field of the chosen form');
});

test('no usable root form and a failing /accounts/login/ → login_form_unavailable, nothing typed',async()=>{
 const t=fakeIg({rootForms:[{...NEW_FORM,fields:[...NEW_FORM.fields,f('pass','password',false,false)]}],loginPageThrows:true});
 await assert.rejects(loginWithPassword(t.ig,creds,{record:async()=>{}}),(e:any)=>e.code==='login_form_unavailable'&&/non_empty_login_field/.test(e.message));
 assert.deepEqual(t.typed,[]);
 const u=fakeIg({rootForms:[],loginForms:[NEW_FORM,OLD_FORM]});
 await assert.rejects(loginWithPassword(u.ig,creds,{record:async()=>{}}),(e:any)=>e.code==='login_form_unavailable'&&/multiple_login_forms/.test(e.message));
 assert.deepEqual(u.typed,[]);
});

// ---------- exact app-shell 429 vs everything else ----------
const resp=(url:string,status:number,method='POST',resourceType='xhr')=>({url:()=>url,status:()=>status,headers:()=>({}),request:()=>({method:()=>method,resourceType:()=>resourceType}),json:async()=>({})});
function guardWith(){
 const listeners:any[]=[];let url='https://www.instagram.com/';
 const page:any={url:()=>url,on:(_:string,l:any)=>listeners.push(l),off:()=>{},evaluate:async()=>''};
 return {guard:new RestrictionGuard(page),emit:(r:any)=>listeners.forEach(l=>l(r)),setUrl:(u:string)=>{url=u;}};
}
const ROUTE='https://www.instagram.com/ajax/bulk-route-definitions/';

test('only POST xhr/fetch to exactly www.instagram.com/ajax/bulk-route-definitions/ is an app-shell 429',async()=>{
 const g=guardWith();g.guard.stage='open_home';
 g.emit(resp(ROUTE,429));g.emit(resp(ROUTE+'?__a=1',429,'POST','fetch'));
 await g.guard.check(false);// not a restriction
 assert.equal(g.guard.appShell.count,2);
 assert.deepEqual(g.guard.appShell.first,{source:'app_shell_429',httpStatus:429,host:'www.instagram.com',route:'ajax/bulk-route-definitions',resourceType:'xhr',method:'POST',stage:'open_home'});
 const strict:[string,any][]=[
  ['GET same path',resp(ROUTE,429,'GET')],['document request',resp(ROUTE,429,'POST','document')],
  ['no trailing slash',resp('https://www.instagram.com/ajax/bulk-route-definitions',429)],['sub-path',resp(ROUTE+'x/',429)],
  ['other host',resp('https://i.instagram.com/ajax/bulk-route-definitions/',429)],['/ajax/bz',resp('https://www.instagram.com/ajax/bz',429)],
  ['/ajax/bootloader-endpoint/',resp('https://www.instagram.com/ajax/bootloader-endpoint/',429)],['business API',resp('https://www.instagram.com/api/v1/users/web_profile_info/?username=x',429,'GET','fetch')],
  ['graphql',resp('https://www.instagram.com/graphql/query',429)],['root document',resp('https://www.instagram.com/',429,'GET','document')],['unknown route',resp('https://www.instagram.com/foo/bar/baz/',429,'GET','fetch')],
 ];
 for(const [label,r] of strict){
  const h=guardWith();h.emit(resp(ROUTE,429));h.emit(r);
  const e=await h.guard.check(false).then(()=>null,x=>x);
  assert.ok(e instanceof RestrictionError,label);assert.equal(e.restriction,'rate_limited',label);assert.equal(h.guard.appShell.count,1,label);
 }
 assert.equal(isAppShellRouteDefinitions429({url:'http://www.instagram.com/ajax/bulk-route-definitions/',status:429,method:'POST',resourceType:'xhr'}),false,'https only');
 assert.equal(isAppShellRouteDefinitions429({url:ROUTE,status:500,method:'POST',resourceType:'xhr'}),false);
 assert.deepEqual(routeCategory('https://www.instagram.com/ajax/bz?__a=1'),{host:'www.instagram.com',route:'ajax'});
});

test('challenge URLs and visible blocking pages still stop even after app-shell 429s',async()=>{
 const g=guardWith();g.emit(resp(ROUTE,429));g.setUrl('https://www.instagram.com/challenge/AbC/');
 assert.equal((await g.guard.check(false).then(()=>null,x=>x))?.restriction,'challenge');
 const listeners:any[]=[];
 const page:any={url:()=>'https://www.instagram.com/',on:(_:string,l:any)=>listeners.push(l),off:()=>{},evaluate:async()=>'Please wait a few minutes before you try again.'};
 const t=new RestrictionGuard(page);listeners.forEach(l=>l(resp(ROUTE,429)));
 assert.equal((await t.check(true).then(()=>null,x=>x))?.restriction,'please_wait');
});

// ---------- alive() unknown: never open, never close ----------
test('alive() failure stops before /browser/open and never closes a possibly running profile',async()=>{
 const calls:string[]=[];
 const bit={alive:async()=>{calls.push('alive');throw new Error('bit api timeout');},open:async()=>{calls.push('open');return {ws:'ws://127.0.0.1:1/devtools/browser/x'};},close:async()=>{calls.push('close');}} as any;
 const host:HostRef={id:'h',sshHost:'1.2.3.4',sshPort:22,sshUser:'a',keyPath:'/k',knownHostsPath:'/kh',bitApiPort:54345,maxOpen:3};
 let counted=0;
 const pc=new CloudPcClient({tunnel:async(_h,r)=>({localPort:40001,remotePort:r,alive:()=>true,close:()=>{}}),bit:()=>bit,countOpen:async()=>{counted++;},connect:async()=>{throw new Error('no connect');}});
 await assert.rejects(pc.acquire(host,'p1'),(e:any)=>e.code==='bit_status_unknown');
 assert.deepEqual(calls,['alive']);assert.equal(counted,0,'no open counted');
});
