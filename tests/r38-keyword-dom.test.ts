// R38 (2026-10-19, real evidence .local-review/r38-keyword-native-observation.json): on the keyword search page the
// result posts' native records arrive in POST /api/graphql at data.xdt_fbsearch__top_serp_graphql.edges[*].node.items[*];
// opening one is a SPA dialog with no detail request. Real Chrome on local pages (no network). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {WebWarmupDriver,SERP_ROOT,serpItems} from '../server/instagram/warmup-driver';
import {InstagramPage} from '../server/instagram/web-page';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const CDN='https://scontent.cdninstagram.com/v/';
const item=(code:string,user:string,caption:string)=>({code,pk:'1',media_type:2,product_type:'clips',user:{username:user,full_name:user},caption:{text:caption},
 image_versions2:{candidates:[{url:CDN+code+'.jpg',width:640}]},organic_tracking_token:'TOKEN_SECRET'});
/** Observed shape: edges[*].node.items[*]. */
const SERP={data:{xdt_viewer:{user:{username:'viewer_me'}},[SERP_ROOT]:{edges:[{node:{items:[item('PostA1','tech_author_a','Nothing Headphone 1 Pro review: consumer electronics audio'),item('PostB2','tech_author_b','gadget technology unboxing')]}},{node:{items:[item('PostC3','tech_author_c','smartphone camera test')]}}]}},extensions:{}};
const PAGE=(dialogAuthor:string)=>`<main id="m"><div>tech reviews</div></main>
<script>
 fetch('/api/graphql',{method:'POST'});// the page's own search request (answered with the observed shape)
 setTimeout(()=>{document.getElementById('m').insertAdjacentHTML('beforeend','<div id="grid">'+['PostA1','PostB2'].map(c=>'<a href="/p/'+c+'/" style="display:inline-block;width:150px;height:150px;background:#ccc"></a>').join('')+'</div>');
  document.querySelectorAll('#grid a').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();history.pushState(null,'',a.getAttribute('href'));
   document.body.insertAdjacentHTML('beforeend','<div role="dialog" style="position:fixed;top:0;left:100px;width:700px;height:500px;background:#fff"><article><a href="/${dialogAuthor}/">${dialogAuthor}</a><video style="width:300px;height:400px;background:#000"></video><span>Nothing Headphone 1 Pro review</span></article></div>');}));
 },400);
</script>`;

async function open(page:string,serpDelayMs=0){
 const context=await browser.newContext({viewport:{width:1000,height:700}});
 let detail=0;
 await context.route('**/*',async r=>{const u=new URL(r.request().url());
  if(u.pathname==='/api/graphql'){if(serpDelayMs)await new Promise(x=>setTimeout(x,serpDelayMs));return r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(SERP)});}
  if(u.pathname==='/graphql/query'){detail++;return r.fulfill({status:200,contentType:'application/json',body:'{}'});}
  if(u.hostname==='www.instagram.com'&&u.pathname==='/explore/search/keyword/')return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0">${page}</body></html>`});
  return r.fulfill({status:204,body:''});});
 const pg=await context.newPage();const ig=new InstagramPage(pg,Date.now()+5*60_000);
 return {context,driver:new WebWarmupDriver(ig),detail:()=>detail};
}

test('serpItems: exact observed path only; other roots and malformed shapes give nothing',()=>{
 assert.deepEqual(serpItems(SERP).map((i:any)=>i.code),['PostA1','PostB2','PostC3']);
 assert.deepEqual(serpItems({data:{other:{edges:[{node:{items:[item('X','y','z')]}}]}}}),[]);
 assert.deepEqual(serpItems({data:{[SERP_ROOT]:{edges:'x'}}}),[]);assert.deepEqual(serpItems(null),[]);
});

test('keyword dialog (no detail request): caption and cover come from the search response for exactly this code',{skip},async()=>{
 const t=await open(PAGE('tech_author_a'),1500);// the search response arrives late → bounded wait
 try{
  assert.equal(await t.driver.openSurface('keyword_search','consumer electronics'),true);
  const it=await t.driver.current();
  assert.deepEqual({key:it!.key,author:it!.author,caption:it!.caption,cover:it!.coverUrl},{key:'PostA1',author:'tech_author_a',caption:'Nothing Headphone 1 Pro review: consumer electronics audio',cover:CDN+'PostA1.jpg'});
  assert.equal(t.detail(),0,'no extra detail request');
  // The judge image is a real screenshot of the current item's own dialog (author + media + caption), not a bare cover.
  const img=await t.driver.image(it!);assert.match(img??'',/^data:image\/jpeg;base64,/);
  assert.equal(await t.driver.image({...it!,key:'Other'}),null,'stale item → no image');
  // The real search results are available as their own source, labelled with the term; no tokens.
  const k=t.driver.keywordResults();
  assert.deepEqual(k.map(c=>[c.username,c.source,c.label]),[['tech_author_a','keyword','Keyword search: consumer electronics'],['tech_author_b','keyword','Keyword search: consumer electronics'],['tech_author_c','keyword','Keyword search: consumer electronics']]);
  assert.ok(!JSON.stringify(k).includes('TOKEN_SECRET'));
 }finally{t.driver.detach();await t.context.close();}
});

test('author consistency: a native record whose author is not the dialog author is not used (caption stays empty)',{skip},async()=>{
 const t=await open(PAGE('someone_else'));
 try{
  await t.driver.openSurface('keyword_search','consumer electronics');
  const it=await t.driver.current();
  assert.deepEqual({key:it!.key,author:it!.author,caption:it!.caption,cover:it!.coverUrl},{key:'PostA1',author:'someone_else',caption:'',cover:null});
 }finally{t.driver.detach();await t.context.close();}
});
