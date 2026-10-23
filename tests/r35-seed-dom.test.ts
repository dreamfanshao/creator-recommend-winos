// R35 quick mode, real Chrome on local pages (context.route, no network): seed-only actions bound to the seed's own
// header, real posts only, the seed's own "Similar accounts" container, and like/save bound to the current post's own
// action bar (evidence: many comment "Like" buttons and two visible "Save" in main). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {followSeed,similarAccounts,watchSeedPosts} from '../server/instagram/seed-actions';
import {WebWarmupDriver,POST_ROOT} from '../server/instagram/warmup-driver';
import {InstagramPage} from '../server/instagram/web-page';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const SEED='seed_x';
const HEADER=(follow:'Follow'|'Following',opts:{toggles?:boolean}={})=>`<header style="display:block;padding:12px"><section><h2>${SEED}</h2>
 <button type="button" id="follow" style="width:90px;height:30px">${follow}</button>
 <div role="button" tabindex="0" id="similar" style="width:140px;height:30px">Similar accounts</div>
 <ul><li>10 posts</li></ul><div>Tech reviews</div></section></header>
 <script>document.getElementById('follow').addEventListener('click',e=>{${opts.toggles===false?'':"e.target.textContent='Following';"}});</script>`;
/** Suggested rows OUTSIDE the header with their own Follow buttons (must never be clicked). */
const OTHER_FOLLOW='<div id="other"><a href="/random_star/">random_star</a><button type="button" style="width:80px;height:28px">Follow</button></div>';
async function open(body:string,path=`/${SEED}/`){
 const context=await browser.newContext({viewport:{width:1100,height:900}});
 const clicks:string[]=[];
 await context.exposeBinding('__recordClick',(_s,label:string)=>{clicks.push(label);});
 await context.addInitScript(()=>{document.addEventListener('click',e=>{const t=(e.target as Element).closest('button,[role=button],a') as HTMLElement|null;if(t)(window as any).__recordClick((t.id||t.getAttribute('aria-label')||t.textContent||'').trim());},true);});
 await context.route('**/*',r=>{const u=new URL(r.request().url());
  if(u.hostname==='www.instagram.com'&&(u.pathname===path||u.pathname===`/${SEED}/`))return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0"><main>${body}</main></body></html>`});
  return r.fulfill({status:204,body:''});});
 const page=await context.newPage();await page.goto('https://www.instagram.com'+path);
 return {context,page,ig:new InstagramPage(page,Date.now()+5*60_000),clicks:()=>[...clicks]};
}

test('follow: only the seed header Follow is clicked; confirmed by "Following" in that header',{skip},async()=>{
 const t=await open(HEADER('Follow')+OTHER_FOLLOW);
 try{assert.equal(await followSeed(t.ig,SEED),'followed');assert.deepEqual(t.clicks(),['follow']);}
 finally{await t.context.close();}
});

test('follow: already following → "already", nothing clicked; no state change → "unconfirmed"',{skip},async()=>{
 const a=await open(HEADER('Following')+OTHER_FOLLOW);
 try{assert.equal(await followSeed(a.ig,SEED),'already');assert.deepEqual(a.clicks(),[]);}finally{await a.context.close();}
 const b=await open(HEADER('Follow',{toggles:false}));
 try{assert.equal(await followSeed(b.ig,SEED),'unconfirmed');assert.deepEqual(b.clicks(),['follow'],'one click, never repeated');}finally{await b.context.close();}
});

test('follow: not on the seed profile (other path) or a dialog open → "unavailable", nothing clicked',{skip},async()=>{
 const a=await open(HEADER('Follow'),'/someone_else/');
 try{assert.equal(await followSeed(a.ig,SEED),'unavailable');assert.deepEqual(a.clicks(),[]);}finally{await a.context.close();}
 const b=await open(HEADER('Follow')+'<div role="dialog" style="position:fixed;top:0;left:0;width:300px;height:200px;background:#fff">post</div>');
 try{assert.equal(await followSeed(b.ig,SEED),'unavailable');assert.deepEqual(b.clicks(),[]);}finally{await b.context.close();}
});

test('posts: grid appears late; only a post that really opened AND is by the seed counts; back on the seed profile after each',{skip},async()=>{
 const grid=`<div id="grid"></div><script>
  setTimeout(()=>{document.getElementById('grid').innerHTML=['c1','c2','c3'].map(c=>'<a href="/p/'+c+'/" style="display:inline-block;width:150px;height:150px;background:#ccc"></a>').join('');
   document.querySelectorAll('#grid a').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();const c=a.getAttribute('href').split('/')[2];if(c==='c3')return;// c3 never opens
    history.pushState(null,'','/p/'+c+'/');const author=c==='c2'?'another_user':'${SEED}';
    document.body.insertAdjacentHTML('beforeend','<div role="dialog" id="dlg" style="position:fixed;top:0;left:200px;width:500px;height:400px;background:#fff"><a href="/'+author+'/">'+author+'</a></div>');}));
  },1500);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){document.getElementById('dlg')?.remove();history.pushState(null,'','/${SEED}/');}});
 </script>`;
 const t=await open(HEADER('Follow')+grid);
 try{
  const r=await watchSeedPosts(t.ig,SEED,3,[1,1]);
  assert.deepEqual(r.codes,['c1'],'c2 is another author, c3 never opened');assert.equal(r.stopped,undefined);
  assert.equal(new URL(t.page.url()).pathname,`/${SEED}/`);
 }finally{await t.context.close();}
});

test('similar: only links inside the ONE new "Suggested for you" container count; async links elsewhere and seeds/viewer excluded',{skip},async()=>{
 const body=HEADER('Follow')+`<div id="feed"></div><script>
  document.getElementById('similar').addEventListener('click',()=>{
   document.getElementById('feed').insertAdjacentHTML('beforeend','<a href="/async_post_author/">late post</a>');
   document.querySelector('main').insertAdjacentHTML('beforeend','<div class="sug"><span>Suggested for you</span><a href="/explore/people/">See all</a>'+
    ['tech_one','seed_y','viewer_me','tech_two'].map(u=>'<div><a href="/'+u+'/">'+u+'</a><button type="button">Follow</button></div>').join('')+'</div>');
  });</script>`;
 const t=await open(body);
 try{
  const r=await similarAccounts(t.ig,SEED,new Set(['seed_y','viewer_me']));
  assert.deepEqual(r,{state:'ok',usernames:['tech_one','tech_two']});
  assert.ok(!t.clicks().includes('Follow'),'no Follow in the list is clicked');
 }finally{await t.context.close();}
});

test('similar: two "Suggested for you" containers → unavailable (ambiguous source)',{skip},async()=>{
 const sug='<div><span>Suggested for you</span><div><a href="/x_a/">x_a</a></div></div>';
 const t=await open(HEADER('Follow')+`<script>document.getElementById('similar').addEventListener('click',()=>{document.querySelector('main').insertAdjacentHTML('beforeend','${sug}${sug}');});</script>`);
 try{assert.deepEqual(await similarAccounts(t.ig,SEED,new Set()),{state:'unavailable',usernames:[]});}finally{await t.context.close();}
});

// ---------- like/save: the current post's own action bar only ----------
const CODE='PostCode1';
const ITEM={code:CODE,media_type:2,user:{username:'creator_z',full_name:'Z'},caption:{text:'consumer electronics review'},image_versions2:{candidates:[{url:'https://scontent.cdninstagram.com/v/c.jpg',width:640}]}};
const JSON_SCRIPT=`<script type="application/json">${JSON.stringify({require:[['S','h',null,[{__bbox:{require:[['R','n',[],['a',{__bbox:{result:{data:{[POST_ROOT]:{items:[ITEM]}}}}}]]]}}]]]})}</script>`;
const icon=(label:string,id:string)=>`<div role="button" tabindex="0" id="${id}" style="display:inline-block;width:32px;height:32px"><svg aria-label="${label}" width="24" height="24"><rect width="24" height="24"/></svg></div>`;
const DIALOG=`<div role="dialog" style="position:fixed;top:0;left:100px;width:800px;height:700px;background:#fff"><article><a href="/creator_z/">creator_z</a>
 <video style="width:300px;height:400px;background:#000"></video>
 <div class="comments">${[1,2,3].map(i=>`<div><a href="/fan_${i}/">fan_${i}</a> nice ${icon('Like','comment_like_'+i)}</div>`).join('')}</div>
 <section id="bar">${icon('Like','post_like')}${icon('Comment','post_comment')}${icon('Share','post_share')}${icon('Save','post_save')}</section></article>
 <div>${icon('Save','other_save')}</div></div>
 <script>
  const sw=(id,from,to)=>document.getElementById(id).addEventListener('click',()=>document.querySelector('#'+id+' svg').setAttribute('aria-label',to));
  sw('post_like','Like','Unlike');sw('post_save','Save','Remove');
 </script>`;

test("like/save hit ONLY the current post's action bar (not comment likes, not the other Save); a stale item is never acted on",{skip},async()=>{
 const t=await open(JSON_SCRIPT+DIALOG,`/p/${CODE}/`);
 const driver=new WebWarmupDriver(t.ig);
 try{
  const item=await driver.current();
  assert.deepEqual({key:item!.key,author:item!.author},{key:CODE,author:'creator_z'});
  assert.equal(await driver.like({...item!,key:'OtherCode'}),'unconfirmed','not the judged item → no click');
  assert.equal(await driver.save!({...item!,author:'someone_else'}),'unconfirmed');
  assert.deepEqual(t.clicks(),[]);
  assert.equal(await driver.like(item!),'liked');assert.equal(await driver.save!(item!),'saved');
  assert.deepEqual(t.clicks(),['post_like','post_save']);
  assert.equal(await driver.like(item!),'already');assert.equal(await driver.save!(item!),'already');
 }finally{driver.detach();await t.context.close();}
});

test('similar: list already expanded → read it WITHOUT clicking; other main links are not mixed in',{skip},async()=>{
 const open1='<div class="sug"><span>Suggested for you</span><a href="/explore/people/">See all</a><div><a href="/tech_one/">tech_one</a></div><div><a href="/tech_two/">tech_two</a></div></div>';
 const t=await open(HEADER('Follow')+'<div id="posts"><a href="/post_author_q/">q</a></div>'+open1+`<script>document.getElementById('similar').addEventListener('click',()=>document.querySelector('.sug').remove());</script>`);
 try{
  assert.deepEqual(await similarAccounts(t.ig,SEED,new Set()),{state:'ok',usernames:['tech_one','tech_two']});
  assert.ok(!t.clicks().includes('similar'),'not clicked (would collapse the list)');
 }finally{await t.context.close();}
});

// ---------- R36 real structures ----------
const CHEVRON='<svg aria-label="Down chevron icon" width="12" height="12"><rect width="12" height="12"/></svg>';
const HEADER36=(state:'Follow'|'Following'|'Follow Back')=>`<header style="display:block;padding:12px"><section><h2>${SEED}</h2>
 <button type="button" id="follow" style="width:120px;height:30px">${state==='Following'?'Following'+CHEVRON:state}</button>
 <div role="button" tabindex="0" id="similar" style="width:40px;height:30px"><svg aria-label="Similar accounts" width="16" height="16"><rect width="16" height="16"/></svg></div></section></header>
 <script>document.getElementById('follow').addEventListener('click',e=>{const b=e.currentTarget;if(b.textContent==='Follow')b.innerHTML='Following${CHEVRON.replace(/"/g,'\\"')}';});</script>`;

test('R36: "Following" with the chevron icon (accessible name "Following Down chevron icon") is recognised: already / confirmed',{skip},async()=>{
 const a=await open(HEADER36('Following'));
 try{assert.equal(await followSeed(a.ig,SEED),'already');assert.deepEqual(a.clicks(),[]);}finally{await a.context.close();}
 const b=await open(HEADER36('Follow'));
 try{assert.equal(await followSeed(b.ig,SEED),'followed');assert.deepEqual(b.clicks(),['follow']);}finally{await b.context.close();}
 // Any other state is not "already" and not clickable as Follow.
 const c=await open(HEADER36('Follow Back'));
 try{assert.equal(await followSeed(c.ig,SEED),'unavailable');assert.deepEqual(c.clicks(),[]);}finally{await c.context.close();}
 // A Following button in ANOTHER user's header does not count for the seed.
 const d=await open(HEADER36('Follow').replace(`<h2>${SEED}</h2>`,'<h2>other_user</h2>')+`<header><h2>${SEED}x</h2><button type="button">Following${CHEVRON}</button></header>`);
 try{assert.equal(await followSeed(d.ig,SEED),'unavailable');assert.deepEqual(d.clicks(),[]);}finally{await d.context.close();}
});

// Observed nesting: SECTION > DIV(list) > [DIV title "Suggested for you / See all" linking ONLY to the seed] + account cards.
const LIST36=(id='sug')=>`<section id="${id}"><div><div class="title"><span>Suggested for you</span><a href="/${SEED}/">See all</a></div>
 ${['jshawn1215','slinkyfruits','thatgurl_tricey'].map(u=>`<div><a href="/${u}/"><img alt=""></a><a href="/${u}/">${u}</a><button type="button">Follow</button></div>`).join('')}</div></section>`;

test('R36: title block that only links to the seed is NOT taken; the real list (its parent) is; other main links not mixed',{skip},async()=>{
 const t=await open(HEADER36('Following')+'<div id="posts"><a href="/post_author_q/">q</a></div>'+`<script>document.getElementById('similar').addEventListener('click',()=>{document.querySelector('main').insertAdjacentHTML('beforeend',${JSON.stringify(LIST36())});document.getElementById('posts').insertAdjacentHTML('beforeend','<a href="/late_author/">late</a>');});</script>`);
 try{
  assert.deepEqual(await similarAccounts(t.ig,SEED,new Set(['viewer_me'])),{state:'ok',usernames:['jshawn1215','slinkyfruits','thatgurl_tricey']});
  assert.deepEqual(t.clicks(),['similar']);
 }finally{await t.context.close();}
});

test('R36: already expanded real list is read without clicking; two real lists → unavailable',{skip},async()=>{
 const a=await open(HEADER36('Following')+LIST36());
 try{assert.deepEqual(await similarAccounts(a.ig,SEED,new Set()),{state:'ok',usernames:['jshawn1215','slinkyfruits','thatgurl_tricey']});assert.deepEqual(a.clicks(),[]);}
 finally{await a.context.close();}
 const b=await open(HEADER36('Following')+LIST36('s1')+LIST36('s2'));
 try{assert.deepEqual(await similarAccounts(b.ig,SEED,new Set()),{state:'unavailable',usernames:[]});}finally{await b.context.close();}
});

// ---------- R37: only the seed's OWN follow BUTTON; a "Suggested for you" list nested INSIDE the header never counts ----------
/** Nested list as observed (10:13:43Z): title, 9 cards with DIV role=button Follow + DIV Dismiss, BUTTON Next. */
const NESTED=(o:{cardTag?:'div'|'button';cardFollowing?:boolean}={})=>`<div class="sug"><div><span>Suggested for you</span><a href="/${SEED}/">See all</a></div>
 ${Array.from({length:9},(_,i)=>`<div><a href="/card_${i}/">card_${i}</a>${o.cardTag==='button'?'<button type="button">Follow</button>':`<div role="button" tabindex="0">${o.cardFollowing&&i===0?'Following':'Follow'}</div>`}<div role="button" tabindex="0">Dismiss</div></div>`).join('')}
 <button type="button" aria-label="Next">›</button></div>`;
const HEADER37=(own:string,o:{nestedBefore?:string;onClick?:'expand'|'expand_card_following'|'nothing'|'two_following'}={})=>`<header style="display:block;padding:12px"><section><h2>${SEED}</h2>
 ${own}<div role="button" tabindex="0">Message</div>
 <div role="button" tabindex="0" id="similar" style="width:40px;height:30px"><svg aria-label="Similar accounts" width="16" height="16"><rect width="16" height="16"/></svg></div>
 <div id="slot">${o.nestedBefore??''}</div></section></header>
 <script>const own=document.getElementById('follow');own&&own.addEventListener('click',()=>{
  const mode=${JSON.stringify(o.onClick??'expand')};
  if(mode!=='nothing')own.innerHTML='Following${CHEVRON.replace(/"/g,'\\"')}';
  if(mode==='two_following')own.insertAdjacentHTML('afterend','<button type="button">Following</button>');
  if(mode!=='two_following')document.getElementById('slot').innerHTML=${JSON.stringify(NESTED())}${"+(mode==='expand_card_following'?'':'')"};
  if(mode==='expand_card_following')document.getElementById('slot').innerHTML=${JSON.stringify(NESTED({cardFollowing:true}))};
 });</script>`;
const OWN_FOLLOW='<button type="button" id="follow" style="width:120px;height:30px">Follow</button>';
const OWN_FOLLOWING=`<button type="button" id="follow" style="width:120px;height:30px">Following${CHEVRON}</button>`;
const cardClicks=(c:string[])=>c.filter(x=>x!=='follow');

test('R37: click → Instagram expands 9 nested cards in the header → "followed" (old code: unconfirmed); no card clicked',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOW));
 try{assert.equal(await followSeed(t.ig,SEED),'followed');assert.deepEqual(t.clicks(),['follow']);}finally{await t.context.close();}
});

test('R37: list already expanded before the click (9 DIV Follow) → own button clicked once → "followed" (old code: unavailable)',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOW,{nestedBefore:NESTED(),onClick:'expand'}));
 try{assert.equal(await followSeed(t.ig,SEED),'followed');assert.deepEqual(cardClicks(t.clicks()),[]);assert.deepEqual(t.clicks(),['follow']);}finally{await t.context.close();}
});

test('R37: a card showing "Following" is NOT the seed being followed → own Follow clicked → "followed"; after-click card Following ignored',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOW,{nestedBefore:NESTED({cardFollowing:true}),onClick:'expand_card_following'}));
 try{assert.equal(await followSeed(t.ig,SEED),'followed');assert.deepEqual(t.clicks(),['follow']);}finally{await t.context.close();}
});

test('R37: own "Following" + chevron with 9 card Follows → "already", nothing clicked',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOWING,{nestedBefore:NESTED()}));
 try{assert.equal(await followSeed(t.ig,SEED),'already');assert.deepEqual(t.clicks(),[]);}finally{await t.context.close();}
});

test('R37: card Follow rendered as a BUTTON is still excluded (inside the nested list) → own Follow unique → "followed"',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOW,{nestedBefore:NESTED({cardTag:'button'})}));
 try{assert.equal(await followSeed(t.ig,SEED),'followed');assert.deepEqual(t.clicks(),['follow']);}finally{await t.context.close();}
});

test('R37: two own Follow BUTTONs outside the list → "unavailable", nothing clicked',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOW+'<button type="button">Follow</button>'));
 try{assert.equal(await followSeed(t.ig,SEED),'unavailable');assert.deepEqual(t.clicks(),[]);}finally{await t.context.close();}
});

test('R37: own button never changes → "unconfirmed" after one click; two own "Following" after the click → strict → "unconfirmed"',{skip},async()=>{
 const a=await open(HEADER37(OWN_FOLLOW,{onClick:'nothing'}));
 try{assert.equal(await followSeed(a.ig,SEED),'unconfirmed');assert.deepEqual(a.clicks(),['follow']);}finally{await a.context.close();}
 const b=await open(HEADER37(OWN_FOLLOW,{onClick:'two_following'}));
 try{assert.equal(await followSeed(b.ig,SEED),'unconfirmed');assert.deepEqual(b.clicks(),['follow']);}finally{await b.context.close();}
});

test('R37: with ~1 s per CDP round trip the confirmation is ONE wait + ONE count (no polling) and fits the 5 s rule',{skip},async()=>{
 const t=await open(HEADER37(OWN_FOLLOW));
 try{
  // Count Playwright calls on the seed controls after the click and add 1 s to each (as on the real SSH link).
  const proto=Object.getPrototypeOf(t.page.locator('body'));const orig={count:proto.count,waitFor:proto.waitFor};let after=false;const calls:string[]=[];
  proto.count=async function(this:any,...a:any[]){if(after){calls.push('count');await new Promise(r=>setTimeout(r,1000));}return orig.count.apply(this,a);};
  proto.waitFor=async function(this:any,...a:any[]){if(after)calls.push('waitFor');return orig.waitFor.apply(this,a);};
  const human=t.ig.human as any,click=human.click.bind(human);human.click=async(...a:any[])=>{await click(...a);after=true;};
  try{assert.equal(await followSeed(t.ig,SEED),'followed');}finally{proto.count=orig.count;proto.waitFor=orig.waitFor;}
  assert.deepEqual(calls,['waitFor','count']);
 }finally{await t.context.close();}
});

test('R41 diagnostics: like/save name the step where they stopped (not current / two action bars / clicked without Unlike)',{skip},async()=>{
 const t=await open(JSON_SCRIPT+DIALOG,`/p/${CODE}/`);
 const driver=new WebWarmupDriver(t.ig);
 try{
  const item=await driver.current();
  assert.equal(await driver.like({...item!,key:'OtherCode'}),'unconfirmed');assert.equal(driver.lastFailure(),'not_current');
  assert.deepEqual(t.clicks(),[]);
 }finally{driver.detach();await t.context.close();}
 // The same post rendered with TWO action bars (ambiguous) → no click.
 const two=DIALOG.replace('</article>',`<section id="bar2">${icon('Like','dup_like')}${icon('Comment','dup_c')}${icon('Share','dup_s')}${icon('Save','dup_save')}</section></article>`);
 const u=await open(JSON_SCRIPT+two,`/p/${CODE}/`);const d2=new WebWarmupDriver(u.ig);
 try{
  const item=await d2.current();
  assert.equal(await d2.like(item!),'unconfirmed');assert.equal(d2.lastFailure(),'action_bar_count_2');
  assert.equal(await d2.save!(item!),'unconfirmed');assert.equal(d2.lastFailure(),'action_bar_count_2');
  assert.deepEqual(u.clicks(),[]);
 }finally{d2.detach();await u.context.close();}
 // The like control does not change after the click → one click, then "clicked_no_unlike_5s".
 const frozen=DIALOG.replace("sw('post_like','Like','Unlike');",'');
 const w=await open(JSON_SCRIPT+frozen,`/p/${CODE}/`);const d3=new WebWarmupDriver(w.ig);
 try{
  const item=await d3.current();
  assert.equal(await d3.like(item!),'unconfirmed');assert.equal(d3.lastFailure(),'clicked_no_unlike_5s');
  assert.deepEqual(w.clicks(),['post_like']);
  assert.equal(await d3.save!(item!),'saved');assert.equal(d3.lastFailure(),null,'reset on each action');
 }finally{d3.detach();await w.context.close();}
});

// ---------- R42: the SPA post dialog labels the share icon "Share Post" (.local-review/r42-spa-actionbar-readonly.json) ----------
/** As observed on DeOKKmMhDNT: one visible dialog; article with header (More options), media, comment rows (Like +
 *  Comment Options each), the post's own SECTION Like/Comment/Repost/Share Post/Save, and a hidden "Share Post". */
const SPA=(o:{share?:string;dupBar?:boolean;likeToggles?:boolean}={})=>{
 const share=o.share??'Share Post';
 const bar=(p:string)=>`<section id="${p}bar">${icon('Like',p+'like')}${icon('Comment',p+'comment')}${icon('Repost',p+'repost')}${icon(share,p+'share')}${icon('Save',p+'save')}</section>`;
 return `<div role="dialog" style="position:fixed;top:0;left:100px;width:820px;height:780px;background:#fff"><article>
 <header><a href="/creator_z/">creator_z</a>${icon('More options','more')}</header>
 <video style="width:300px;height:360px;background:#000"></video>
 <div class="comments">${[1,2,3].map(i=>`<div><a href="/fan_${i}/">fan_${i}</a> nice ${icon('Like','comment_like_'+i)}${icon('Comment Options','copt_'+i)}</div>`).join('')}</div>
 ${bar('post_')}${o.dupBar?bar('dup_'):''}
 <div style="display:none">${icon('Share Post','hidden_share')}</div></article></div>
 <script>
  const sw=(id,to)=>{const el=document.getElementById(id);if(el)el.addEventListener('click',()=>el.querySelector('svg').setAttribute('aria-label',to));};
  ${o.likeToggles===false?'':"sw('post_like','Unlike');"}sw('post_save','Remove');
 </script>`;
};

test('R42 SPA dialog with "Share Post": like/save hit only the post\'s own bar (not comment likes, not the hidden share); wrong post/author → nothing',{skip},async()=>{
 const t=await open(JSON_SCRIPT+SPA(),`/p/${CODE}/`);
 const driver=new WebWarmupDriver(t.ig);
 try{
  const item=await driver.current();
  assert.deepEqual({key:item!.key,author:item!.author},{key:CODE,author:'creator_z'});
  assert.equal(await driver.like({...item!,key:'OtherCode'}),'unconfirmed');assert.equal(driver.lastFailure(),'not_current');
  assert.equal(await driver.save!({...item!,author:'someone_else'}),'unconfirmed');assert.equal(driver.lastFailure(),'not_current');
  assert.deepEqual(t.clicks(),[]);
  assert.equal(await driver.like(item!),'liked');assert.equal(driver.lastFailure(),null);
  assert.equal(await driver.save!(item!),'saved');
  assert.deepEqual(t.clicks(),['post_like','post_save'],'only the post bar; no comment Like, no share');
  assert.equal(await driver.like(item!),'already');assert.equal(await driver.save!(item!),'already');
 }finally{driver.detach();await t.context.close();}
});

test('R42 SPA: two "Share Post" action bars (ambiguous) → no click; a share label never observed ("Send") is NOT accepted',{skip},async()=>{
 for(const [body,step] of [[SPA({dupBar:true}),'action_bar_count_2'],[SPA({share:'Send'}),'action_bar_count_0']] as const){
  const t=await open(JSON_SCRIPT+body,`/p/${CODE}/`);const driver=new WebWarmupDriver(t.ig);
  try{
   const item=await driver.current();
   assert.equal(await driver.like(item!),'unconfirmed');assert.equal(driver.lastFailure(),step);
   assert.equal(await driver.save!(item!),'unconfirmed');assert.equal(driver.lastFailure(),step);
   assert.deepEqual(t.clicks(),[],step);
  }finally{driver.detach();await t.context.close();}
 }
});

test('R42 SPA: the like icon does not change after the click → one click, "clicked_no_unlike_5s" (never retried)',{skip},async()=>{
 const t=await open(JSON_SCRIPT+SPA({likeToggles:false}),`/p/${CODE}/`);const driver=new WebWarmupDriver(t.ig);
 try{
  const item=await driver.current();
  assert.equal(await driver.like(item!),'unconfirmed');assert.equal(driver.lastFailure(),'clicked_no_unlike_5s');
  assert.deepEqual(t.clicks(),['post_like']);
 }finally{driver.detach();await t.context.close();}
});

test('R42 full post page ("Share", bar outside the article inside main, 4 Like icons): the bar is unique and its Like is the post\'s own',{skip},async()=>{
 // Observed on /p/DeOKKmMhDNT/: Comment/Repost/Share/Save in a SECTION inside main but not inside the article.
 const FULL=`<article><header><a href="/creator_z/">creator_z</a></header><video style="width:300px;height:300px"></video>
  ${[1,2,3].map(i=>`<div>${icon('Like','comment_like_'+i)}</div>`).join('')}</article>
  <section id="bar">${icon('Like','post_like')}${icon('Comment','post_comment')}${icon('Repost','post_repost')}${icon('Share','post_share')}${icon('Save','post_save')}</section>
  <div>${[1,2,3].map(i=>`<a href="/p/Clip${i}/">${icon('Clip','clip_'+i)}</a>`).join('')}</div>`;
 const t=await open(FULL,`/p/${CODE}/`);const driver=new WebWarmupDriver(t.ig);
 try{
  const main=t.page.locator('main');
  const bar=await (driver as any).actionBar(main);
  assert.ok(bar,'exactly one innermost bar with "Share"');
  const like=await (driver as any).barButton(bar,['Like']);
  assert.ok(like);assert.equal(await like.getAttribute('id'),'post_like');
  const save=await (driver as any).barButton(bar,['Save']);assert.equal(await save.getAttribute('id'),'post_save');
  assert.deepEqual(t.clicks(),[]);
 }finally{driver.detach();await t.context.close();}
});

// ---------- R47: a click aborted BEFORE the press (layout changed while the pointer moved) — no click, no retry ----------
import {AppError as R47AppError,RestrictionError as R47Restriction} from '../server/core/errors';
const abortClick=(ig:any,err:()=>Error)=>{let calls=0;ig.human.click=async()=>{calls++;throw err();};return ()=>calls;};

test('R47 like/save: page_changed_before_click → "unconfirmed" with the step recorded; the click is attempted once, nothing pressed',{skip},async()=>{
 const t=await open(JSON_SCRIPT+SPA(),`/p/${CODE}/`);const driver=new WebWarmupDriver(t.ig);
 try{
  const item=await driver.current();
  const calls=abortClick(t.ig,()=>new R47AppError('page_changed_before_click','x'));
  assert.equal(await driver.like(item!),'unconfirmed');assert.equal(driver.lastFailure(),'pre_click_page_changed_before_click');
  assert.equal(await driver.save!(item!),'unconfirmed');assert.equal(driver.lastFailure(),'pre_click_page_changed_before_click');
  assert.equal(calls(),2,'one attempt each, never retried');assert.deepEqual(t.clicks(),[],'nothing pressed');
 }finally{driver.detach();await t.context.close();}
});

test('R47 like: a restriction or a closed target from the click still propagates (not swallowed as unconfirmed)',{skip},async()=>{
 for(const err of [()=>new R47Restriction('rate_limited' as any,{} as any),()=>new Error('Target page, context or browser has been closed')]){
  const t=await open(JSON_SCRIPT+SPA(),`/p/${CODE}/`);const driver=new WebWarmupDriver(t.ig);
  try{
   const item=await driver.current();abortClick(t.ig,err);
   const e=await driver.like(item!).then(()=>null,x=>x);
   assert.ok(e&&!(e instanceof R47AppError&&e.code==='page_changed_before_click'));assert.notEqual(e,'unconfirmed');
  }finally{driver.detach();await t.context.close();}
 }
});

test('R47 grid tile: a pre-click abort while opening the next tile → browse_layout_changed (op, code) — the tile is not clicked or retried',{skip},async()=>{
 const t=await open('<div>'+['AAAAA1','BBBBB2'].map(c=>`<a href="/p/${c}/" style="display:inline-block;width:120px;height:120px;background:#ccc"></a>`).join('')+'</div>','/explore/');
 const driver=new WebWarmupDriver(t.ig);
 try{
  const calls=abortClick(t.ig,()=>new R47AppError('page_obstructed','x'));
  const e=await (driver as any).openNextTile().then(()=>null,(x:any)=>x);
  assert.equal(e?.code,'browse_layout_changed');assert.deepEqual(e.details,{op:'open_grid_tile',code:'page_obstructed'});
  assert.equal(calls(),1);assert.deepEqual(t.clicks(),[]);
 }finally{driver.detach();await t.context.close();}
});

test('R47 seed follow: a pre-click abort → "unconfirmed" (the session stops all interactions); one attempt, nothing pressed',{skip},async()=>{
 const t=await open(HEADER('Follow'));
 try{
  const calls=abortClick(t.ig,()=>new R47AppError('page_changed_before_click','x'));
  assert.equal(await followSeed(t.ig,SEED),'unconfirmed');
  assert.equal(calls(),1);assert.deepEqual(t.clicks(),[]);
 }finally{await t.context.close();}
});
