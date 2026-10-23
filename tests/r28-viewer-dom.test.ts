// R28 (2026-10-19): the real home page carries the logged-in user ("viewer") in two server-rendered JSON structures
// (docs/r28-observed-viewer-identity.md). Real Chrome, pages served through context.route (no network). The fixture
// rebuilds ONLY the observed paths, at other script positions / array indices (nothing is hard-coded). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {verifyOwnIdentity} from '../server/instagram/identity';
import {InstagramPage} from '../server/instagram/web-page';
import {RestrictionError} from '../server/core/errors';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const TARGET='target_user',DS='4242424242';
const json=(o:unknown)=>`<script type="application/json" data-sjs>${JSON.stringify(o)}</script>`;
const filler=(n:number)=>Array.from({length:n},(_,i)=>['Mod'+i,[],{x:i},i]);
/** Source 1: require[i][3][j].__bbox.define[k] = ["PolarisViewer", [], {data:{...}}, n] */
const polaris=(user:object,k=7)=>json({require:[['ScheduledServerJS','handle',null,[{__bbox:{define:[...filler(k),['PolarisViewer',[],{data:{biography:'',full_name:'x',...user}},3561],...filler(3)]}}]]]});
/** Source 2: require[i][3][j].__bbox.require[m][3][n].__bbox.result.data.xdt_viewer.user */
const xdt=(user:object)=>json({require:[['ScheduledServerJS','handle',null,[{__bbox:{require:[['RelayPrefetchedStreamCache','next',[],['adp_x',{__bbox:{complete:true,result:{data:{xdt_viewer:{user:{...user,profile_pic_url:'p'}}}}}}]]]}}]]]});
/** Someone else's profile user with the target's name/id elsewhere: must never count as the viewer. */
const unrelated=json({require:[['ScheduledServerJS','handle',null,[{__bbox:{require:[['X','next',[],['q',{__bbox:{result:{data:{user:{username:TARGET,id:DS}}}}}]]],define:[['PolarisProfileUser',[],{data:{username:TARGET,id:DS}},1]]}}]]]});
const OK={username:TARGET,id:DS};

async function home(body:string,api:{status:number}={status:200}){
 const context=await browser.newContext();
 let calls=0;
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.pathname.startsWith('/api/v1/users/web_profile_info/')){calls++;return r.fulfill({status:api.status,contentType:'application/json',body:api.status===200?JSON.stringify({data:{user:{id:DS}}}):'{"status":"fail"}'});}
  if(u.hostname==='www.instagram.com'&&u.pathname==='/')return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><head>${body}</head><body><main>Home</main></body></html>`});
  return r.fulfill({status:204,body:''});
 });
 await context.addCookies([{name:'sessionid',value:'s1',domain:'.instagram.com',path:'/',secure:true,httpOnly:true,sameSite:'Lax'},{name:'ds_user_id',value:DS,domain:'.instagram.com',path:'/',secure:true,httpOnly:false,sameSite:'Lax'}]);
 const page=await context.newPage();await page.goto('https://www.instagram.com/');
 return {context,page,ig:new InstagramPage(page,Date.now()+60_000),apiCalls:()=>calls};
}
const pad=(n:number)=>Array.from({length:n},(_,i)=>json({require:[['Noise'+i,'x',null,[{}]]]})).join('');

test('PolarisViewer define row (any script position / define index) confirms the identity — no identity request',{skip},async()=>{
 const {context,ig,apiCalls}=await home(pad(5)+polaris(OK,41)+pad(2));
 try{assert.deepEqual(await verifyOwnIdentity(ig,TARGET),{userId:DS,source:'polaris_viewer'});assert.equal(apiCalls(),0);}
 finally{await context.close();}
});

test('xdt_viewer.user confirms the identity — no identity request',{skip},async()=>{
 const {context,ig,apiCalls}=await home(pad(9)+xdt(OK));
 try{assert.deepEqual(await verifyOwnIdentity(ig,TARGET),{userId:DS,source:'xdt_viewer'});assert.equal(apiCalls(),0);}
 finally{await context.close();}
});

test('both viewer sources agreeing: confirmed; username compared case-insensitively',{skip},async()=>{
 const {context,ig,apiCalls}=await home(polaris({username:'Target_User',id:DS},2)+xdt(OK));
 try{const r=await verifyOwnIdentity(ig,TARGET);assert.equal(r.userId,DS);assert.equal(apiCalls(),0);}
 finally{await context.close();}
});

test('a matching {username,id} OUTSIDE the viewer paths is ignored (falls back to the guarded lookup)',{skip},async()=>{
 const {context,ig,apiCalls}=await home(unrelated);
 try{assert.deepEqual(await verifyOwnIdentity(ig,TARGET),{userId:DS,source:'web_profile_info'});assert.equal(apiCalls(),1);}
 finally{await context.close();}
});

for(const [label,body] of [
 ['viewer username differs',polaris({username:'someone_else',id:DS})],
 ['viewer id differs',xdt({username:TARGET,id:'999'})],
 ['the two viewer sources conflict',polaris(OK)+xdt({username:'someone_else',id:'777'})],
] as const){
 test(`${label}: identity_mismatch, no identity request`,{skip},async()=>{
  const {context,ig,apiCalls}=await home(body);
  try{await assert.rejects(verifyOwnIdentity(ig,TARGET),(e:any)=>e.code==='identity_mismatch');assert.equal(apiCalls(),0);}
  finally{await context.close();}
 });
}

test('a restriction seen before (real 429) stops even with valid viewer data; nothing is requested',{skip},async()=>{
 const {context,page,ig,apiCalls}=await home(polaris(OK)+xdt(OK),{status:429});
 try{
  // The page itself hits the profile API and gets a 429 → the guard trips from the response listener.
  await page.evaluate(()=>fetch('/api/v1/users/web_profile_info/?username=x').then(r=>r.status));
  await page.waitForTimeout(200);
  assert.equal(apiCalls(),1);
  await assert.rejects(verifyOwnIdentity(ig,TARGET),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
  assert.equal(apiCalls(),1,'no identity request after the restriction');
 }finally{await context.close();}
});

test('malformed JSON, wrong shapes and non-string ids do not crash and are not trusted',{skip},async()=>{
 const bad='<script type="application/json">{"PolarisViewer": not json</script>'+
  json({require:'PolarisViewer'})+json({require:[['A','b',null,[{__bbox:{define:[['PolarisViewer',[],{data:{username:TARGET,id:Number(DS)}},1]]}}]]]})+
  json({require:[['A','b',null,[{__bbox:{define:[['PolarisViewer',[],{nodata:OK},1]],require:[['R','n',[],['x',{__bbox:{result:{data:{xdt_viewer:'x'}}}}]]]}}]]]});
 const {context,ig,apiCalls}=await home(bad);
 try{assert.deepEqual(await verifyOwnIdentity(ig,TARGET),{userId:DS,source:'web_profile_info'});assert.equal(apiCalls(),1);}
 finally{await context.close();}
});
