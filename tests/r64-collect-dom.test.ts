// R64 collection sampling on real Chrome (local pages, no network): an /explore/ page with ONLY its grid (no passive
// Explore JSON) — authors come from each post's own page (readPostRecord: same code, author linked there); a post
// without its own record stays without author (never guessed). Later rounds continue below already-seen tiles instead
// of re-capturing the top, and refresh /explore/ only when nothing new is left. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {sampleExploreRound,TrainingRecords} from '../server/instagram/explore-training-page';
import {InstagramPage} from '../server/instagram/web-page';
import {POST_ROOT} from '../server/instagram/warmup-driver';

const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(p=>existsSync(p!)) as string|undefined;
const skip=chrome?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(chrome)browser=await chromium.launch({executablePath:chrome,headless:true});});
after(async()=>{await browser?.close();});

const PX='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#a46"/></svg>').toString('base64');
const code=(i:number)=>`ArtPost${String(i).padStart(3,'0')}x`;
const grid=(n:number)=>`<div style="display:grid;grid-template-columns:repeat(3,300px);gap:4px">${Array.from({length:n},(_,i)=>`<a href="/p/${code(i)}/" style="display:block;width:300px;height:300px"><img src="${PX}" alt="tile ${i}" style="width:300px;height:300px"></a>`).join('')}</div>`;
/** A post's own page with the observed embedded record (xdt_api__v1__media__shortcode__web_info) and its author link. */
const postPage=(c:string,author:string)=>{
 const item={code:c,user:{username:author,full_name:''},caption:{text:`new painting ${c}`},image_versions2:{candidates:[{url:'https://scontent.cdninstagram.com/v/x.jpg',width:640}]}};
 const json={require:[[null,null,null,[{__bbox:{require:[[null,null,null,[{__bbox:{result:{data:{[POST_ROOT]:{items:[item]}}}}}]]]}}]]]};
 return `<main><a href="/${author}/">${author}</a><img src="${PX}" style="width:300px"></main><script type="application/json">${JSON.stringify(json)}</script>`;
};
async function site(n:number,noRecord:Set<number>){
 const context=await browser.newContext({viewport:{width:1100,height:900}});
 await context.route('**/*',r=>{const u=new URL(r.request().url());
  if(u.protocol==='data:')return r.continue();
  const html=(b:string)=>r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html lang="en"><body style="margin:0">${b}</body></html>`});
  if(u.hostname==='www.instagram.com'&&u.pathname==='/explore/')return html(`<main>${grid(n)}</main>`);
  const m=u.pathname.match(/^\/p\/(ArtPost(\d{3})x)\/$/);
  if(u.hostname==='www.instagram.com'&&m)return html(noRecord.has(Number(m[2]))?'<main><p>post</p></main>':postPage(m[1],`artist_${Number(m[2])%5}`));
  return r.fulfill({status:204,body:''});});
 const page=await context.newPage();await page.goto('https://www.instagram.com/explore/');
 return {context,page,ig:new InstagramPage(page,Date.now()+10*60_000)};
}

test('grid only, no passive Explore JSON: authors from each post\'s own page (same code); a post without a record stays without author',{skip,timeout:180_000},async()=>{
 const s=await site(8,new Set([7]));
 const records=new TrainingRecords(s.page);
 try{
  const reads={left:20,done:0};
  const r=await sampleExploreRound(s.ig,records,{seen:new Set(),max:8,reads,perRound:10,gapMs:[10,20]});
  assert.equal(r.tiles.length,8);assert.ok(r.tiles.every(t=>t.image));
  assert.equal(reads.done,8,'one own-page read per tile without a record');
  for(let i=0;i<7;i++){const rec=records.byCode.get(code(i));assert.equal(rec?.username,`artist_${i%5}`);assert.equal(rec?.code,code(i));}
  assert.equal(records.byCode.get(code(7)),undefined,'no record on its page → no author (honest "no author")');
  // the per-round / per-session bounds hold
  const s2=await site(8,new Set());const rec2=new TrainingRecords(s2.page);
  const reads2={left:3,done:0};
  await sampleExploreRound(s2.ig,rec2,{seen:new Set(),max:8,reads:reads2,perRound:10,gapMs:[10,20]});
  assert.equal(reads2.done,3);assert.equal(reads2.left,0);assert.equal(rec2.byCode.size,3);
  rec2.detach();await s2.context.close();
 }finally{records.detach();await s.context.close();}
});

test('later rounds continue below the tiles already seen (no re-capture of the top); a fresh /explore/ only when nothing new is left',{skip,timeout:180_000},async()=>{
 const s=await site(30,new Set());
 const records=new TrainingRecords(s.page);
 try{
  const seen=new Set<string>(),reads={left:0,done:0};// no own-page reads here: the grid stays where it is
  const round=async()=>{const r=await sampleExploreRound(s.ig,records,{seen,max:9,reads,perRound:0,gapMs:[10,20]});r.tiles.forEach(t=>seen.add(t.code));return r;};
  const a=await round(),b=await round(),c=await round();
  assert.deepEqual(a.tiles.map(t=>t.code),Array.from({length:9},(_,i)=>code(i)));
  assert.equal(a.refreshed,false);assert.equal(b.refreshed,false);
  const all=[...a.tiles,...b.tiles,...c.tiles].map(t=>t.code);
  assert.equal(new Set(all).size,all.length,'no tile captured twice');
  assert.ok(b.tiles.every(t=>Number(t.code.slice(7,10))>=9),'round 2 starts below round 1');
  while(seen.size<30){const r=await round();if(!r.tiles.length)break;}
  assert.equal(seen.size,30,'the whole grid was covered once');
  const z=await round();
  assert.equal(z.refreshed,true,'nothing new → one fresh load');assert.equal(z.tiles.length,0,'the same 30 tiles are not new');
 }finally{records.detach();await s.context.close();}
});
