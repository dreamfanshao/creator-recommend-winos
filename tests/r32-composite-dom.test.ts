// R32 (2026-10-19): in the real BitBrowser context the offline feed sheet timed out in page.setContent({waitUntil:
// 'load'}) and again with 'commit' (r32-composite-before/after.json, valid canvas JPEGs only). Playwright's setContent
// waits for a console.debug tag first; a fixed in-page document writer worked there (r32-composite-direct.json).
// The sheet now never uses setContent, waits for its own DOM and decodes each image with bounds. Real Chrome, offline. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type BrowserContext} from 'playwright';
import {buildFeedScreen,type CompositeCard} from '../server/ai/feed-composite';
import {filterCandidates,defaultRuleSettings} from '../server/services/collect-pipeline';
import {AppError,RestrictionError} from '../server/core/errors';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;let jpeg='',tiny='';
before(async()=>{
 if(!executablePath)return;
 browser=await chromium.launch({executablePath,headless:true});
 // Same kind of input as the server reproduction: canvas JPEGs (320×480), plus a 1×1 PNG.
 const p=await browser.newPage();
 [jpeg,tiny]=await p.evaluate(()=>{const c=document.createElement('canvas');c.width=320;c.height=480;const g=c.getContext('2d')!;g.fillStyle='#3a6';g.fillRect(0,0,320,480);
  const t=document.createElement('canvas');t.width=1;t.height=1;return [c.toDataURL('image/jpeg',0.8),t.toDataURL('image/png')];});
 await p.close();
});
after(async()=>{await browser?.close();});
const card=(username:string,cover:string):CompositeCard=>({username,label:'Suggested Reel',caption:'A caption\nsecond line',coverDataUrl:cover,observedAt:'2026-10-19T08:00:00Z'});
const BROKEN='data:image/jpeg;base64,AAAAAAAAAAAAAAAA';

/**
 * A context with a work page that must stay untouched. Every page created afterwards behaves like the real BitBrowser
 * tab (R32 before/after): page.setContent never resolves, whatever waitUntil — and each call is counted.
 */
async function ctx():Promise<{context:BrowserContext;work:import('playwright').Page;setContentCalls:()=>number}>{
 const context=await browser.newContext();const work=await context.newPage();
 await work.setContent('<main>work page</main>');
 let calls=0;const realNewPage=context.newPage.bind(context);
 (context as any).newPage=async()=>{const p=await realNewPage();(p as any).setContent=()=>{calls++;return new Promise(()=>{});};return p;};
 return {context,work,setContentCalls:()=>calls};
}

test('valid canvas JPEGs: sheet rendered with valid header/media bounds; only the sheet tab is closed; no setContent',{skip},async()=>{
 const {context,work,setContentCalls}=await ctx();
 try{
  const r=await buildFeedScreen(context,[card('a_1',jpeg),card('b_2',jpeg),card('c_3',jpeg),card('d_4',jpeg)]);
  assert.deepEqual(r.failed,[]);const s=r.screen!;
  assert.match(s.imageDataUrl,/^data:image\/jpeg;base64,/);assert.equal(s.candidates.length,4);
  for(const c of s.candidates){
   const [hx0,hy0,hx1,hy1]=c.headerBounds,[mx0,my0,mx1,my1]=c.mediaBounds;
   assert.ok(hx1>hx0&&hy1>hy0&&mx1-mx0>=32&&my1-my0>=32&&my0>=hy1-1,`${c.username} bounds`);
   assert.ok(mx1<=s.screenWidth&&my1<=s.screenHeight);
  }
  assert.deepEqual(context.pages(),[work],'the work page stays, the sheet tab is closed');
  assert.equal(await work.textContent('main'),'work page');
  assert.equal(setContentCalls(),0,'page.setContent is never used');
 }finally{await context.close();}
});

test('setContent hanging for every waitUntil (as in BitBrowser) and unrelated injected resources do not block the sheet',{skip},async()=>{
 const {context,work,setContentCalls}=await ctx();
 // Unrelated resources injected into every page (extension-like) must not matter either.
 await context.addInitScript(()=>{document.addEventListener('DOMContentLoaded',()=>{const i=document.createElement('img');i.src='https://example.invalid/slow.png';document.body?.appendChild(i);});});
 try{
  const t0=Date.now();
  const r=await buildFeedScreen(context,[card('a_1',jpeg),card('b_2',jpeg)]);
  assert.ok(r.screen&&r.screen.candidates.length===2&&r.failed.length===0);
  assert.ok(Date.now()-t0<10_000,`took ${Date.now()-t0} ms`);
  assert.equal(setContentCalls(),0);assert.deepEqual(context.pages(),[work]);
 }finally{await context.close();}
});

test('broken / 1×1 covers are not a success: reported failed, never in the sheet; the rest is rendered',{skip},async()=>{
 const {context,setContentCalls}=await ctx();
 try{
  const r=await buildFeedScreen(context,[card('good_1',jpeg),card('broken_2',BROKEN),card('tiny_3',tiny),card('good_4',jpeg)]);
  assert.deepEqual(r.failed.map(f=>f.username),['broken_2','tiny_3']);
  assert.deepEqual(r.screen!.candidates.map(c=>c.username),['good_1','good_4']);
  const none=await buildFeedScreen(context,[card('broken_1',BROKEN)]);
  assert.equal(none.screen,null);assert.deepEqual(none.failed.map(f=>f.username),['broken_1']);
  assert.equal(setContentCalls(),0);assert.equal(context.pages().length,1,'each sheet tab closed');
 }finally{await context.close();}
});

// ---------- pipeline: failed cards stay unknown, a failed chunk does not end the round, other errors propagate ----------
const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any;
const item=(u:string)=>({username:u,fullName:'',isVerified:false,following:false,source:'explore',label:'Suggested Reel',mediaCode:u,mediaId:u,mediaType:'reel',caption:'tech review',coverUrl:'https://x.cdninstagram.com/'+u,likes:null,comments:null,paidPartnership:false,observedAt:'t'}) as any;
const ctxRule=()=>({self:'me',seeds:new Set<string>(),following:new Set<string>(),seen:new Set<string>()});

test('pipeline: failed covers → feed_unknown (not sent to AI); a composite_* chunk failure keeps the other chunk',async()=>{
 const sentToAi:string[]=[];let call=0;
 const out=await filterCandidates(profile,['aa_1','bb_2','cc_3','dd_4','ee_5','ff_6'].map(item),ctxRule(),defaultRuleSettings(),{
  cover:async c=>'data:'+c.username,
  sheet:async cards=>{call++;if(call===2)throw new AppError('composite_render_failed','x',500);
   return {failed:[{username:'bb_2',reason:'封面图片无法解码或尺寸无效，未送 AI 判图'}],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.filter(c=>c.username!=='bb_2').map(c=>({username:c.username}))} as any};},
  feed:async(_p,screen)=>{sentToAi.push(...screen.candidates.map(c=>c.username));return {accepted:screen.candidates.map(c=>({username:c.username,reason:'ok'})),rejected:[],unknown:[]} as any;},
 },{requireCaption:false,maxFeedCards:20});
 const by=Object.fromEntries(out.map(o=>[o.candidate.username,o.stage]));
 assert.deepEqual(sentToAi,['aa_1','cc_3','dd_4']);
 assert.deepEqual(by,{aa_1:'verify_pending',bb_2:'feed_unknown',cc_3:'verify_pending',dd_4:'verify_pending',ee_5:'feed_unknown',ff_6:'feed_unknown'});
 assert.match(out.find(o=>o.candidate.username==='ee_5')!.reason,/composite_render_failed/);
});

test('pipeline: a restriction (or any non-composite error) from the sheet step still propagates',async()=>{
 await assert.rejects(filterCandidates(profile,['aa_1'].map(item),ctxRule(),defaultRuleSettings(),{
  cover:async()=>'data:x',sheet:async()=>{throw new RestrictionError('rate_limited');},feed:async()=>{throw new Error('unreachable');},
 },{requireCaption:false,maxFeedCards:20}),(e:any)=>e instanceof RestrictionError);
 await assert.rejects(filterCandidates(profile,['aa_1'].map(item),ctxRule(),defaultRuleSettings(),{
  cover:async()=>'data:x',sheet:async()=>{throw new AppError('cancelled','x',409);},feed:async()=>{throw new Error('unreachable');},
 },{requireCaption:false,maxFeedCards:20}),(e:any)=>e.code==='cancelled');
});
