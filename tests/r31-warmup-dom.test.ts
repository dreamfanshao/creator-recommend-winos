// R31 (2026-10-19, real read-only reproductions): (1) the keyword result grid renders asynchronously, the driver checked
// too early and gave up; (2) current().caption mixed other people's comments into the author's text. The post's own
// data (root xdt_api__v1__media__shortcode__web_info, items[] with code / user / caption / image_versions2) is now the
// source. Real Chrome, pages via context.route (no network); fixture shaped after the redacted observation, including
// tracking tokens and comments that must never come through. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {WebWarmupDriver,nativeWhitelist,POST_ROOT} from '../server/instagram/warmup-driver';
import {normalizeMedia} from '../server/instagram/collectors';
import {InstagramPage} from '../server/instagram/web-page';
import {RestrictionError} from '../server/core/errors';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const CODE='DVMjSD5j0nH',CDN='https://scontent-lax3-2.cdninstagram.com/v/';
const COMMENT="OMG samsung just can't stop copying apple!!";
const ITEM=(code=CODE,caption='Genuinely impressive display feature')=>({pk:'3600',id:'3600_1',code,media_type:2,product_type:'clips',
 user:{pk:'1',id:'1',username:'mkbhd',full_name:'Marques Brownlee',is_verified:true,friendship_status:{following:false},profile_pic_url:CDN+'avatar.jpg'},
 caption:{pk:'9',text:caption},image_versions2:{candidates:[{url:CDN+'cover640.jpg',width:640,height:1136},{url:CDN+'cover320.jpg',width:320,height:568}]},
 is_paid_partnership:false,sponsor_tags:[],organic_tracking_token:'TOKEN_ORGANIC_SECRET',logging_info_token:'TOKEN_LOGGING_SECRET',
 preview_comments:[{text:COMMENT,user:{username:'yourstrulytk12'}}],like_count:809000,comment_count:6810});
/** Page JSON at the observed path: require[i][3][j].__bbox.require[m][3][n].__bbox.result.data.<root>.items[k]. */
const pageJson=(items:object[])=>`<script type="application/json" data-sjs>${JSON.stringify({require:[['ScheduledServerJS','handle',null,[{__bbox:{require:[['RelayPrefetchedStreamCache','next',[],['adp_x',{__bbox:{complete:true,result:{data:{[POST_ROOT]:{items}}}}}]]]}}]]]})}</script>`;
/** The post dialog as observed: author link, the post video, the author's line, comments with avatars and a GIF. */
const DIALOG=(opts:{video:boolean})=>`<div role="dialog" style="position:fixed;left:100px;top:20px;width:800px;height:640px;background:#fff">
 <div style="display:flex">${opts.video?'<video style="width:325px;height:577px;background:#000"></video>':''}
 <div><a href="/mkbhd/"><img alt="mkbhd's profile picture" src="${CDN}avatar.jpg" style="width:32px;height:32px"></a><a href="/mkbhd/">mkbhd</a>
  <span dir="auto">Genuinely impressive display feature</span>
  <div><img alt="maxi_elmallian's profile picture" src="${CDN}a2.jpg" style="width:32px;height:32px"><a href="/maxi_elmallian/">maxi_elmallian</a><span dir="auto">Great, it will be called IPrivate Display when Apple invents it in the future.</span></div>
  <div><img alt="" src="${CDN}gif.gif" style="width:200px;height:200px"><a href="/yourstrulytk12/">yourstrulytk12</a><span dir="auto">${COMMENT}</span></div>
 </div></div></div>`;
/** Keyword page: the grid appears after `delay` ms; a tile click opens the dialog (+ optional GraphQL with the post). */
const KEYWORD=(o:{delay:number;graphql:boolean;video?:boolean;json?:string})=>`<main id="m"><div>Tech reviews</div></main>${o.json??''}
<script>
 setTimeout(()=>{document.getElementById('m').insertAdjacentHTML('beforeend','<div id="grid">'+['${CODE}','DS3JOncEwGS','DU_OYwmEbpL'].map(c=>'<a href="/p/'+c+'/" style="display:inline-block;width:150px;height:150px;background:#ccc"><img src="${CDN}t.jpg" style="width:150px;height:150px"></a>').join('')+'</div>');
  document.querySelectorAll('#grid a').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();history.pushState(null,'',a.getAttribute('href'));
   ${o.graphql?"fetch('/graphql/query',{method:'POST'});":''}
   document.body.insertAdjacentHTML('beforeend',${JSON.stringify(DIALOG({video:o.video??true}))});}));
 },${o.delay});
</script>`;

async function setup(keywordPage:string,gql?:object,opts:{limitAfterMs?:number;cancelled?:()=>Promise<boolean>}={}){
 const context=await browser.newContext({viewport:{width:1100,height:760}});
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.pathname==='/graphql/query')return r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(gql??{data:{}})});
  if(u.pathname==='/api/v1/web/limit/')return r.fulfill({status:429,body:'{}'});
  if(u.hostname==='www.instagram.com'&&u.pathname==='/explore/search/keyword/')
   return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0">${keywordPage}${opts.limitAfterMs?`<script>setTimeout(()=>fetch('/api/v1/web/limit/'),${opts.limitAfterMs})</script>`:''}</body></html>`});
  if(u.hostname==='www.instagram.com'&&u.pathname.startsWith('/explore/tags/'))return r.fulfill({status:200,contentType:'text/html',body:'<main></main>'});
  return r.fulfill({status:204,body:''});
 });
 const page=await context.newPage();
 const ig=new InstagramPage(page,Date.now()+5*60_000,opts.cancelled);
 return {context,page,ig,driver:new WebWarmupDriver(ig)};
}
const noTokens=(v:unknown)=>!/TOKEN_|organic_tracking|logging_info|preview_comments/.test(JSON.stringify(v));

test('keyword grid rendered ~3 s later: waited for, a real tile is opened; caption is the native author text only',{skip},async()=>{
 const t=await setup(KEYWORD({delay:3000,graphql:true}),{data:{[POST_ROOT]:{items:[ITEM()]}}});
 try{
  assert.equal(await t.driver.openSurface('keyword_search','tech reviews'),true);
  const item=await t.driver.current();
  assert.deepEqual(item,{key:CODE,author:'mkbhd',caption:'Genuinely impressive display feature',coverUrl:CDN+'cover320.jpg',surface:'keyword_search'});
  assert.ok(noTokens(item));
 }finally{t.driver.detach();await t.context.close();}
});

test('native record from the page JSON (observed path) for exactly this code; another post\'s record is ignored',{skip},async()=>{
 const json=pageJson([ITEM('DS3JOncEwGS','Other post caption'),ITEM()]);
 const t=await setup(KEYWORD({delay:500,graphql:false,json}));
 try{
  assert.equal(await t.driver.openSurface('keyword_search','tech reviews'),true);
  const item=await t.driver.current();
  assert.equal(item!.caption,'Genuinely impressive display feature');assert.equal(item!.coverUrl,CDN+'cover320.jpg');assert.ok(noTokens(item));
 }finally{t.driver.detach();await t.context.close();}
});

test('no native record for this code (only another post\'s): caption EMPTY (no comments), no cover; avatar/GIF never used as image',{skip},async()=>{
 const t=await setup(KEYWORD({delay:500,graphql:true,video:false}),{data:{[POST_ROOT]:{items:[ITEM('DS3JOncEwGS','Other post caption')]}}});
 try{
  assert.equal(await t.driver.openSurface('keyword_search','tech reviews'),true);
  const item=await t.driver.current();
  assert.deepEqual({key:item!.key,author:item!.author,caption:item!.caption,coverUrl:item!.coverUrl},{key:CODE,author:'mkbhd',caption:'',coverUrl:null});
  // No main media of the post in the container (only avatars and a 200×200 comment GIF): no image at all (R31, kept in R38).
  assert.equal(await t.driver.image(item!),null,'only avatars and a comment GIF are present: no image');
 }finally{t.driver.detach();await t.context.close();}
});

test('the post video is present: the image is a real screenshot of the post view; a stale item gets none',{skip},async()=>{
 const t=await setup(KEYWORD({delay:500,graphql:false,video:true}));
 try{
  await t.driver.openSurface('keyword_search','tech reviews');
  const item=await t.driver.current();
  assert.equal(item!.caption,'');
  const img=await t.driver.image(item!);assert.match(img??'',/^data:image\/jpeg;base64,/);
  assert.equal(await t.driver.image({...item!,key:'NotCurrent'}),null,'stale item → no image');
 }finally{t.driver.detach();await t.context.close();}
});

test('a real 429 while waiting for the keyword grid stops (RestrictionError), no fallback page',{skip},async()=>{
 const t=await setup(KEYWORD({delay:60_000,graphql:false}),undefined,{limitAfterMs:1000});
 const loads:string[]=[];t.page.on('framenavigated',f=>{if(f===t.page.mainFrame())loads.push(new URL(f.url()).pathname);});
 try{
  await assert.rejects(t.driver.openSurface('keyword_search','tech reviews'),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
  assert.deepEqual(loads,['/explore/search/keyword/'],'no tag-page fallback after the restriction');
 }finally{t.driver.detach();await t.context.close();}
});

test('cancellation while waiting for the keyword grid stops',{skip},async()=>{
 let stop=false;
 const t=await setup(KEYWORD({delay:60_000,graphql:false}),undefined,{cancelled:async()=>stop});
 try{
  setTimeout(()=>{stop=true;},3500);
  await assert.rejects(t.driver.openSurface('keyword_search','tech reviews'),(e:any)=>e.code==='cancelled');
 }finally{t.driver.detach();await t.context.close();}
});

test('whitelist: only public fields reach normalizeMedia; tokens and comments never do',()=>{
 const w=nativeWhitelist(ITEM())!;
 assert.ok(noTokens(w));assert.deepEqual(Object.keys(w).sort(),['caption','carousel_media','code','comment_count','image_versions2','is_paid_partnership','like_count','media_type','product_type','user'].sort());
 const c=normalizeMedia(w,'explore')!;
 assert.deepEqual({u:c.username,cap:c.caption,code:c.mediaCode,cover:c.coverUrl,paid:c.paidPartnership},{u:'mkbhd',cap:'Genuinely impressive display feature',code:CODE,cover:CDN+'cover320.jpg',paid:false});
 assert.equal(nativeWhitelist({user:{username:'x'}}),null,'no code → nothing');
 assert.equal(normalizeMedia(nativeWhitelist({code:'X1',caption:{text:'t'}}),'explore'),null,'no author → nothing');
});

// ---------- R38: main-media proof before the post screenshot (image posts) ----------
const IMG_DIALOG=(src:string,extra='')=>`<div role="dialog" style="position:fixed;left:100px;top:20px;width:800px;height:640px;background:#fff">
 <div style="display:flex"><img src="${src}" style="width:360px;height:450px">${extra}
 <div><a href="/mkbhd/"><img alt="mkbhd's profile picture" src="${CDN}avatar.jpg" style="width:32px;height:32px"></a><a href="/mkbhd/">mkbhd</a><span dir="auto">Genuinely impressive display feature</span>
  <div><img alt="" src="${CDN}gif.gif" style="width:200px;height:200px"><span dir="auto">${COMMENT}</span></div></div></div></div>`;
const IMG_KEYWORD=(dialog:string)=>KEYWORD({delay:300,graphql:true,video:false}).replace(JSON.stringify(DIALOG({video:false})),JSON.stringify(dialog));
for(const [label,dialog,expectImage] of [
 ['large image with the native cover pathname (different signed query)',IMG_DIALOG(CDN+'cover320.jpg?stp=dst-jpg_e35&_nc_sig=OTHER'),true],
 ['large image on a different pathname (not the post cover)',IMG_DIALOG(CDN+'something_else.jpg'),false],
 ['two large videos (ambiguous main media)',IMG_DIALOG(CDN+'x.jpg','<video style="width:300px;height:300px"></video><video style="width:300px;height:300px"></video>'),false],
] as const){
 test(`R38 image: ${label} → ${expectImage?'post screenshot':'null'}`,{skip},async()=>{
  const t=await setup(IMG_KEYWORD(dialog),{data:{[POST_ROOT]:{items:[ITEM()]}}});
  try{
   assert.equal(await t.driver.openSurface('keyword_search','tech reviews'),true);
   const item=await t.driver.current();assert.equal(item!.coverUrl,CDN+'cover320.jpg');
   const img=await t.driver.image(item!);
   if(expectImage)assert.match(img??'',/^data:image\/jpeg;base64,/);else assert.equal(img,null);
  }finally{t.driver.detach();await t.context.close();}
 });
}
