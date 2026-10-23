// R39 (2026-10-19): quick candidates come ONLY from the normal /explore/ recommendation grid (no query). Real evidence:
// opening a grid post in the SPA makes no detail request and the /explore/ page JSON holds no media record
// (.local-review/r39-explore-hydration.json), while a normal full load of /p/<code>/ carries the post's own record (R38).
// The judge screenshot timed out in Locator.screenshot at "waiting for element to be stable"
// (.local-review/r39-explore-image-diagnostic.json). Real Chrome on local pages (no network); DB in memory; no AI.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {chromium,type Browser} from 'playwright';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {WebJobHandlers} from '../server/services/handlers';
import {EXPLORE_OPENED_LABEL,EXPLORE_TILES_SCRIPT,POST_ROOT,readPostRecord,WebWarmupDriver} from '../server/instagram/warmup-driver';
import {InstagramPage} from '../server/instagram/web-page';
import {buildFeedScreen} from '../server/ai/feed-composite';
import {FeedIntelligence} from '../server/ai/feed-intelligence';
import {defaultRuleSettings,FEED_QUOTA_REASON,filterCandidates} from '../server/services/collect-pipeline';
import {ACCEPTED_ROUND_SQL,VERIFY_QUEUE_ROUND_SQL} from '../server/services/verify-pipeline';
import {QUICK_SOURCES} from '../server/services/quick-session';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;let jpeg='';
before(async()=>{
 if(!executablePath)return;
 browser=await chromium.launch({executablePath,headless:true});
 const p=await browser.newPage();
 jpeg=await p.evaluate(()=>{const c=document.createElement('canvas');c.width=320;c.height=480;const g=c.getContext('2d')!;g.fillStyle='#3a6';g.fillRect(0,0,320,480);return c.toDataURL('image/jpeg',0.8);});
 await p.close();
});
after(async()=>{await browser?.close();});

const CDN='https://scontent.cdninstagram.com/v/';
const record=(code:string,user:string,caption:string)=>({code,pk:'1',media_type:2,product_type:'clips',user:{username:user,full_name:user},caption:{text:caption},
 image_versions2:{candidates:[{url:CDN+code+'.jpg',width:640}]},organic_tracking_token:'TOKEN_SECRET'});
/** The post page's own JSON, at the R31-observed path require[*][3][*].__bbox.require[*][3][*].__bbox.result.data.<root>. */
const pageJson=(item:unknown)=>JSON.stringify({require:[['ScheduledServerJS','handle',null,[{__bbox:{require:[['RelayPrefetchedStreamCache','next',[],[{__bbox:{result:{data:{[POST_ROOT]:{items:[item]}}}}}]]]}}]]]});
/** A fully loaded post page: author link, one 325×577 video, comments by others; `main` keeps moving (never "stable"). */
const POST_HTML=(author:string,item:unknown|null)=>`<!doctype html><html><head><style>@keyframes w{from{transform:translateX(0)}to{transform:translateX(3px)}}main{animation:w .08s infinite alternate}</style></head>
<body style="margin:0"><main><header><a href="/${author}/">${author}</a></header><video style="display:block;width:325px;height:577px;background:#111"></video>
<section><a href="/commenter_x/">commenter_x</a> great gadget!</section></main>${item?`<script type="application/json">${pageJson(item)}</script>`:''}</body></html>`;
/** The /explore/ grid (no query): tiles open a SPA dialog with the author link and media; no detail request. */
const EXPLORE_HTML=(authors:Record<string,string>,extra='')=>`<!doctype html><html><body style="margin:0;height:3000px"><main><div id="grid">
${Object.keys(authors).map(c=>`<a href="/p/${c}/" style="display:inline-block;width:150px;height:150px;background:#ccc"></a>`).join('')}
<a href="/p/Hidden1/" style="display:inline-block;width:1px;height:1px"></a></div></main>
<script>const A=${JSON.stringify(authors)};${extra}
document.querySelectorAll('#grid a').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();const c=a.getAttribute('href').split('/')[2];history.pushState(null,'','/p/'+c+'/');
 document.body.insertAdjacentHTML('beforeend','<div role="dialog" style="position:fixed;top:0;left:100px;width:700px;height:600px;background:#fff"><article><a href="/'+A[c]+'/">'+A[c]+'</a><video style="width:325px;height:577px;background:#000"></video></article></div>');}));
</script></body></html>`;

async function open(routes:{explore:string;posts:Record<string,string>},deadlineMs=5*60_000){
 const context=await browser.newContext({viewport:{width:1000,height:700}});
 const loads:string[]=[];let detail=0;
 await context.route('**/*',async r=>{const u=new URL(r.request().url());
  if(u.hostname!=='www.instagram.com')return r.fulfill({status:204,body:''});
  if(u.pathname==='/explore/'){loads.push('/explore/');return r.fulfill({status:200,contentType:'text/html',body:routes.explore});}
  const m=u.pathname.match(/^\/p\/([A-Za-z0-9_-]+)\/$/);
  if(m&&routes.posts[m[1]]){loads.push(u.pathname);return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:routes.posts[m[1]]});}
  if(u.pathname==='/graphql/query'||u.pathname==='/api/graphql'){detail++;
   return r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{xdt_api__v1__feed__timeline__connection:{edges:[{node:{media:record('HomeX1','home_user','home feed tech')}}]}}})});}
  return r.fulfill({status:404,body:''});});
 const page=await context.newPage();const ig=new InstagramPage(page,Date.now()+deadlineMs);
 return {context,page,ig,loads,detail:()=>detail};
}

test('EXPLORE_TILES_SCRIPT: valid page script (escaped regex); visible grid tiles only; nothing off /explore/',{skip},async()=>{
 new Function(`return ${EXPLORE_TILES_SCRIPT}`);// a broken escape would throw SyntaxError here
 assert.match(EXPLORE_TILES_SCRIPT,/\\\/\(\?:\[A-Za-z0-9\._\]\+\\\/\)\?/,'regex keeps its escaped slashes');
 const t=await open({explore:EXPLORE_HTML({PostE1:'a_one',PostE2:'a_two'}).replace('</div></main>','<a href="/someone/reel/ReelR3/" style="display:inline-block;width:150px;height:150px"></a><a href="/p/PostE1/" style="display:inline-block;width:150px;height:150px"></a></div></main>'),posts:{}});
 try{
  await t.ig.open('explore');
  assert.deepEqual(await t.page.evaluate(EXPLORE_TILES_SCRIPT),['PostE1','PostE2','ReelR3'],'1×1 tile ignored, duplicates once, /<user>/reel/ form read');
  await t.page.evaluate(`history.pushState(null,'','/p/PostE1/')`);
  assert.deepEqual(await t.page.evaluate(EXPLORE_TILES_SCRIPT),[],'not on /explore/ → no tiles');
 }finally{await t.context.close();}
});

test('topic on /explore/: grid post without a record → one full post-page load gives its own caption/cover; page-clip judge image; next() back to the grid',{skip},async()=>{
 const t=await open({explore:EXPLORE_HTML({PostE1:'tech_e1',PostE2:'tech_e2'}),posts:{
  PostE1:POST_HTML('tech_e1',record('PostE1','tech_e1','Nothing Headphone 1 Pro review — consumer audio')),
  PostE2:POST_HTML('tech_e2',record('PostE2','someone_else','not this author'))}});// record of another author
 try{
  const driver=new WebWarmupDriver(t.ig);
  assert.equal(await driver.openSurface('explore'),true);
  const it=await driver.current();
  assert.deepEqual({key:it!.key,author:it!.author,caption:it!.caption,cover:it!.coverUrl,surface:it!.surface},
   {key:'PostE1',author:'tech_e1',caption:'Nothing Headphone 1 Pro review — consumer audio',cover:CDN+'PostE1.jpg',surface:'explore'});
  assert.deepEqual(t.loads,['/explore/','/p/PostE1/'],'exactly one read-only full load of that post');
  // The real cause: Locator.screenshot waits for a stable element and times out on this moving container ...
  await assert.rejects(t.page.locator('main').screenshot({timeout:1500}),(e:any)=>e.name==='TimeoutError'&&/stable/.test(e.message));
  // ... the judge image is a page screenshot clipped to the same container (media + identity guards unchanged).
  const img=await driver.image(it!);assert.match(img??'',/^data:image\/jpeg;base64,/);
  assert.equal(await driver.image({...it!,key:'Other'}),null,'stale item → no image');
  assert.equal(await driver.current().then(c=>c?.caption),it!.caption,'no second load for the same post');
  assert.equal(t.loads.length,2);
  await driver.next();
  assert.deepEqual(t.loads.slice(2),['/explore/'],'back to the normal grid by one load');
  assert.equal(new URL(t.page.url()).pathname,'/p/PostE2/','the next unseen grid tile is opened');
  assert.equal(await driver.current(),null,'record of another author → not used, no item');
  assert.deepEqual(t.loads.slice(3),['/p/PostE2/']);
  const res=driver.exploreResults();
  assert.deepEqual(res.map(r=>({u:r.username,code:r.mediaCode,cap:r.caption,cover:r.coverUrl,src:r.source,label:r.label})),[
   {u:'tech_e1',code:'PostE1',cap:'Nothing Headphone 1 Pro review — consumer audio',cover:CDN+'PostE1.jpg',src:'explore',label:EXPLORE_OPENED_LABEL},
   {u:'tech_e2',code:'PostE2',cap:'',cover:null,src:'explore',label:EXPLORE_OPENED_LABEL}]);
  assert.ok(!JSON.stringify(res).includes('TOKEN_SECRET'));
  // A record arriving later for the same code AND author fills the empty entry; another author's never does.
  (driver as any).native.set('PostE2',{...res[1],username:'intruder',caption:'x',coverUrl:CDN+'x.jpg'});
  assert.equal(driver.exploreResults()[1].caption,'');
  (driver as any).native.set('PostE2',{...res[1],caption:'late own caption',coverUrl:CDN+'PostE2.jpg'});
  assert.deepEqual([driver.exploreResults()[1].caption,driver.exploreResults()[1].coverUrl],['late own caption',CDN+'PostE2.jpg']);
  driver.detach();
 }finally{await t.context.close();}
});

test('readPostRecord: exact code only; author must be linked on the page and equal the grid-dialog author',{skip},async()=>{
 const t=await open({explore:'',posts:{
  PostOk:POST_HTML('tech_ok',record('PostOk','tech_ok','gadget review')),
  PostGhost:POST_HTML('tech_ok',record('PostGhost','ghost_author','x')),// record author not linked on the page
  PostOther:POST_HTML('tech_ok',record('Different','tech_ok','x')),// record of another code
  PostNone:POST_HTML('tech_ok',null)}});
 try{
  assert.equal((await readPostRecord(t.ig,'PostOk'))?.caption,'gadget review');
  assert.equal(await readPostRecord(t.ig,'PostOk','someone_else'),null);
  assert.equal(await readPostRecord(t.ig,'PostGhost'),null);
  assert.equal(await readPostRecord(t.ig,'PostOther'),null);
  assert.equal(await readPostRecord(t.ig,'PostNone'),null);
  await assert.rejects(readPostRecord(t.ig,'../x'));
 }finally{await t.context.close();}
});

test('Explore labels go through the REAL sheet + REAL FeedIntelligence schema (no mocked feed result); unknown labels are not sent',{skip},async()=>{
 const context=await browser.newContext();await context.newPage();
 try{
  const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:['audio'],styleTraits:[],keywords:['headphone'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any;
  const mk=(u:string,label:string)=>({username:u,fullName:'',isVerified:false,following:null,source:'explore',label,mediaCode:'C'+u,mediaId:null,mediaType:'reel',caption:'Headphone review',coverUrl:CDN+u+'.jpg',likes:null,comments:null,paidPartnership:false,observedAt:'2026-10-19T08:00:00.000Z'}) as any;
  const seen:any[]=[];
  // The AI double only answers; parsing/ownership checks are FeedIntelligence's own. It reads the real sheet input.
  const ai={complete:async(args:any)=>{const inp=args.input;seen.push(...inp.candidates.map((c:any)=>c.recommendationLabel));
   return args.schema.parse({candidates:inp.candidates.map((c:any)=>({username:c.username,authorEvidence:{username:c.username,readable:true},
    coverEvidence:{imageId:inp.screen.id,bounds:c.mediaBounds,description:'headphones on a desk',readable:true,matchesProfile:true},
    captionEvidence:{source:'visible_text',text:c.captionTexts[0].text,captionIndexes:[0],imageId:null,bounds:null,readable:true,matchesProfile:true},
    excludedContent:false,brandAccount:false,verdict:'accepted',reason:'headphone review cover and copy'}))});}} as any;
  const feed=new FeedIntelligence(ai);
  const out=await filterCandidates(profile,[mk('ex_grid','Explore grid post'),mk('ex_open',EXPLORE_OPENED_LABEL),mk('kw_old','Keyword search: headphone')],
   {self:'me',seeds:new Set(),following:new Set(),seen:new Set()},defaultRuleSettings(),
   {cover:async()=>jpeg,sheet:cards=>buildFeedScreen(context,cards),feed:(p,s,o)=>feed.filter(p,s,o)},{requireCaption:false,maxFeedCards:24});
  const by=(u:string)=>out.find(o=>o.candidate.username===u)!;
  assert.deepEqual(seen.sort(),['Explore grid post',EXPLORE_OPENED_LABEL].sort(),'Explore labels sent as themselves (no "Suggested …")');
  assert.equal(by('ex_grid').stage,'verify_pending');assert.equal(by('ex_open').stage,'verify_pending');
  assert.deepEqual([by('kw_old').stage,by('kw_old').reason],['feed_unknown','推荐来源标签不在判图范围，未送判']);
 }finally{await context.close();}
});

// ---------- quick collection = /explore/ grid only; this round's verification scope ----------
async function db(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'seh_acct',$2,'manual','warming',true,'America/Chicago','US')",[account,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'applied','collecting',3,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:3,seeds:['https://www.instagram.com/seed_a/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify({themeId:'consumer_technology',keywords:['k'],subtopics:[],styleTraits:[],exclusions:[]}),JSON.stringify([account])]);
 // History of earlier rounds (kept): other sources and an old explore row, some already accepted.
 const old=(u:string,source:string,stage:string,verdict:string|null=null)=>store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason,cover_url,created_at,updated_at) VALUES($1,$2,$3,$4,$9,$5,$6,$7,$8,now()-interval '2 hours',now()-interval '2 hours')",
  [randomUUID(),run,u,source,stage,verdict,stage==='feed_unknown'?FEED_QUOTA_REASON:'old','https://x.cdninstagram.com/'+u,source==='explore'?'Explore grid post':'Suggested Reel']);
 await old('old_home','feed','verify_pending');await old('old_similar','similar','verify_pending');await old('old_kw','keyword','verify_pending');
 await old('old_explore','explore','verify_pending');await old('old_acc','feed','verified','accepted');
 await old('q_reel','reels','feed_unknown');await old('q_explore','explore','feed_unknown');
 return {d,store,account,run};
}

test('collectExplore: candidates only from visible /explore/ tiles with their own records (+ topic-opened); no home/timeline items; history untouched',{skip},async()=>{
 const t0=await db();
 const t=await open({explore:EXPLORE_HTML({PostE1:'tech_e1',PostE2:'tech_e2',PostE4:'tech_e4'},"fetch('/graphql/query',{method:'POST'});"),posts:{
  PostE2:POST_HTML('tech_e2',record('PostE2','tech_e2','smartphone camera test')),
  PostE4:POST_HTML('tech_e4',record('PostE4','ghost_author','x'))}},60*60_000);
 try{
  const h=new WebJobHandlers(t0.store,null as any,null as any,null as any,null as any);
  const sent:string[]=[];
  (h as any).feedDeps=async()=>({requireCaption:false,deps:{cover:async()=>'data:x',
   sheet:async(cards:any[])=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username,label:c.label}))}}),
   feed:async(_p:any,s:any)=>{sent.push(...s.candidates.map((c:any)=>`${c.username}|${c.label}`));return {accepted:s.candidates.map((c:any)=>({username:c.username,reason:'ok'})),rejected:[],unknown:[]};}}});
  const [{t:since}]=await t0.store.query('SELECT now() AS t');
  const opened=[{username:'tech_e1',fullName:'',isVerified:false,following:null,source:'explore',label:EXPLORE_OPENED_LABEL,mediaCode:'PostE1',mediaId:null,mediaType:'reel',caption:'headphone review',coverUrl:CDN+'PostE1.jpg',likes:null,comments:null,paidPartnership:false,observedAt:'2026-10-19T08:00:00.000Z'}] as any;
  const account=await t0.store.account(t0.account);
  const r=await (h as any).collectExplore({account,ig:t.ig,context:t.context,today:'2026-10-19'},(await t0.store.query('SELECT * FROM runs WHERE id=$1',[t0.run]))[0],opened,{jobId:randomUUID()});
  assert.ok(t.detail()>0,'the page did make its own timeline request');
  assert.deepEqual(sent.sort(),['tech_e1|'+EXPLORE_OPENED_LABEL,'tech_e2|Explore grid post']);
  assert.deepEqual(t.loads.filter(l=>l.startsWith('/p/')),['/p/PostE2/','/p/PostE4/'],'opened post with a record is not reloaded');
  assert.deepEqual(r.perSurface,{exploreOpenTimeout:0,exploreTiles:3,exploreOpened:1,exploreGridRecords:0,postPageReads:2,postRecordMissing:1,notRead:0,candidates:2,withCover:2,withCaption:2,reusedRecords:0,reusedFrom:null});
  const rows=await t0.store.query("SELECT username,source,label,stage FROM candidates WHERE run_id=$1 AND updated_at>=$2 ORDER BY username",[t0.run,since]);
  assert.deepEqual(rows.map((x:any)=>`${x.username}|${x.source}|${x.stage}`),['tech_e1|explore|verify_pending','tech_e2|explore|verify_pending']);
  assert.equal((await t0.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND username IN ('home_user','ghost_author')",[t0.run]))[0].n,0);
  assert.equal((await t0.store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[t0.run]))[0].n,9,'7 history rows kept + 2 new');
  // This round's verification queue / accepted count: only its Explore rows, never the older rows of any source.
  const q=await t0.store.query(VERIFY_QUEUE_ROUND_SQL,[t0.run,60,[...QUICK_SOURCES],since]);
  assert.deepEqual(q.map((x:any)=>x.username).sort(),['tech_e1','tech_e2']);
  assert.equal((await t0.store.query(ACCEPTED_ROUND_SQL,[t0.run,[...QUICK_SOURCES],since]))[0].n,0,'old accepted (feed) does not count for this round');
  // Re-judge in quick: Explore quota rows only.
  const rj=await (h as any).rejudgeFeedQuota({account,ig:t.ig,context:t.context,today:'2026-10-19'},(await t0.store.query('SELECT * FROM runs WHERE id=$1',[t0.run]))[0],QUICK_SOURCES);
  assert.equal(rj.rejudged,1);assert.ok(sent.includes('q_explore|Explore grid post')&&!sent.some(s=>s.startsWith('q_reel')));
  assert.deepEqual((await t0.store.query(VERIFY_QUEUE_ROUND_SQL,[t0.run,60,[...QUICK_SOURCES],since])).map((x:any)=>x.username).sort(),['q_explore','tech_e1','tech_e2'],'re-judged this round → in scope');
 }finally{await t.context.close();await t0.d.close();}
});
