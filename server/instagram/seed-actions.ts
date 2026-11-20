import type {Locator} from 'playwright';
import {randInt,type Rng} from '../core/util';
import {profileFromHeader,waitForHeader} from './profile-reader';
import {POST,SIMILAR_BUTTON,SUGGESTED_TITLE_SRC,URLS} from './selectors';
import type {InstagramPage} from './web-page';
import {isPreClickAbort} from './human';
import {log} from '../core/logger';
import type {ProfileReadResult} from '../ai/profile-evidence';

/**
 * R35 quick mode: actions on the run's OWN reference profiles only (never on search results or suggestions).
 * Every control is bound to the one visible profile header whose H2 is exactly the seed's username (observed R29:
 * Follow is a BUTTON, "Similar accounts" a role=button DIV inside that header). No coordinates, no fuzzy first().
 */
export type SeedFollow='followed'|'already'|'unconfirmed'|'unavailable';

/** The seed's header: exactly one visible <header> with an H2 equal to the username (same rule as readProfile). */
function seedHeader(ig:InstagramPage,username:string):Locator{
 return ig.page.locator('header:visible').filter({has:ig.page.locator('h2',{hasText:new RegExp(`^${username.replace(/[.]/g,'\\.')}$`,'i')})});
}

/** Open the seed profile normally and confirm it (strict URL + unique header). Returns the visible profile read. */
export async function openSeedProfile(ig:InstagramPage,username:string):Promise<ProfileReadResult>{
 username=username.toLowerCase();
 const url=URLS.profile(username),skip=(reason:string):ProfileReadResult=>({status:'skipped',url,username,reason});
 await ig.goto(url);
 const h=await waitForHeader(ig,username);
 if(typeof h==='string')return skip(h);
 if(h.headers===0)return skip('profile_unavailable');
 if(h.headers>1)return skip('profile_header_ambiguous');
 return profileFromHeader(username,h.text,{privateText:h.privateText});
}

/** On the seed's own profile right now: fixed origin + exact path, exactly one seed header, no dialog open. */
export async function onSeedProfile(ig:InstagramPage,username:string){
 let u:URL;try{u=new URL(ig.page.url());}catch{return false;}
 if(u.origin!=='https://www.instagram.com'||u.pathname.toLowerCase()!==`/${username.toLowerCase()}/`)return false;
 if(await ig.page.locator('[role="dialog"]:visible').count())return false;
 return await seedHeader(ig,username).count()===1;
}

/**
 * Watch up to `count` real posts of THIS seed's grid. The grid may render late (bounded wait). A post counts only when
 * its dialog really opened, the URL names that tile's code and the dialog links the seed as author; after closing,
 * the page must be back on the seed profile — otherwise stop (nothing further on this profile). Never retried.
 */
export async function watchSeedPosts(ig:InstagramPage,username:string,count:number,watch:[number,number],rng:Rng=Math.random):Promise<{codes:string[];stopped?:string}>{
 const page=ig.page,done:string[]=[];
 const tiles=page.locator('main a[href*="/p/"]:visible, main a[href*="/reel/"]:visible');
 for(let i=0;i<20&&!(await tiles.count());i++){await ig.guard(false);await page.waitForTimeout(500);}
 for(let i=0;i<Math.min(await tiles.count(),12)&&done.length<count;i++){
  await ig.guard(false);
  if(!await onSeedProfile(ig,username))return {codes:done,stopped:'not_on_seed_profile'};
  const tile=tiles.nth(i);
  if(await tile.evaluate(el=>!!el.closest('header')).catch(()=>true))continue;
  const code=(await tile.getAttribute('href',{timeout:2000}).catch(()=>null))?.match(/\/(?:p|reels?)\/([A-Za-z0-9_-]+)/)?.[1];
  if(!code||done.includes(code))continue;
  // R47: a tile click aborted before the press (layout changed) stops watching this seed — no click, no retry.
  try{await ig.human.click(tile);}
  catch(e){if(!isPreClickAbort(e)||page.isClosed())throw e;log.warn('seed_post_pre_click_aborted',{code:e.code,stage:ig.guardian.stage});return {codes:done,stopped:`layout_changed_before_click:${e.code}`};}
  const opened=await page.waitForFunction(c=>location.pathname.includes('/'+c+'/')&&!!document.querySelector('[role="dialog"]'),code,{timeout:10_000}).then(()=>true,()=>false);
  const byAuthor=opened&&await page.locator(`[role="dialog"]:visible a[href="/${username}/"]`).count()>0;
  if(opened&&byAuthor){await ig.human.watch(randInt(watch[0],watch[1],rng),()=>ig.guard(false));done.push(code);}
  if(opened){await page.keyboard.press('Escape').catch(()=>{});}
  // Back on the seed profile (bounded); otherwise stop here.
  let back=false;
  for(let k=0;k<10&&!back;k++){await page.waitForTimeout(500);await ig.guard(false);back=await onSeedProfile(ig,username);}
  if(!back)return {codes:done,stopped:opened?'did_not_return_to_seed':'post_not_opened'};
  await ig.human.pause(800,1600);
 }
 return {codes:done};
}

/**
 * The seed's OWN follow controls (R37): BUTTON elements inside the seed's header that are NOT inside a nested
 * "Suggested for you" block (Instagram expands that list inside the header after a follow; its cards carry their own
 * "Follow"/"Dismiss" controls — observed 2026-10-19: 9 DIV role=button "Follow"), with the accessible name checked on the
 * same element. Counts and strict locators only — never nth()/first().
 */
// R116: the Japanese list starts with "おすすめ" (title) then "すべて見る"
const IN_SUGGESTED=`ancestor::*[ancestor::header and (starts-with(normalize-space(string(.)),"Suggested for you") or starts-with(normalize-space(string(.)),"おすすめ"))]`;
function ownButtons(ig:InstagramPage,username:string,name:RegExp){
 const header=seedHeader(ig,username);
 return header.locator(`xpath=.//button[not(${IN_SUGGESTED})]`).and(header.getByRole('button',{name}));
}

/**
 * Follow THIS seed with its own button; state and confirmation are judged on the seed's own controls only.
 * Already following (accessible name "Following Down chevron icon", R36) → 'already', never clicked or unfollowed.
 * Confirmation: ONE browser-side wait (≤5 s) for the own "Following" — no polling over the ~1–2 s/round-trip link;
 * the locator is strict, so two own "Following" throw → 'unconfirmed' — then the own "Follow" must be gone.
 */
export async function followSeed(ig:InstagramPage,username:string):Promise<SeedFollow>{
 await ig.guard(false);
 if(!await onSeedProfile(ig,username))return 'unavailable';
 if(await seedHeader(ig,username).count()!==1)return 'unavailable';
 const following=ownButtons(ig,username,POST.following),follow=ownButtons(ig,username,POST.follow);
 const nFollowing=await following.count(),nFollow=await follow.count();
 if(nFollowing===1&&nFollow===0)return 'already';
 if(nFollow!==1||nFollowing!==0)return 'unavailable';
 // R47: aborted before the press → no click happened: unconfirmed (the session stops ALL interactions; never retried).
 try{await ig.human.click(follow);}// exactly one element by construction
 catch(e){if(!isPreClickAbort(e)||ig.page.isClosed())throw e;log.warn('seed_follow_pre_click_aborted',{code:e.code,stage:ig.guardian.stage});return 'unconfirmed';}
 try{await following.waitFor({state:'visible',timeout:5000});}catch{return 'unconfirmed';}
 if(await follow.count()!==0)return 'unconfirmed';// the seed's own Follow must be gone (cards are out of scope)
 await ig.guard(false);
 return 'followed';
}

/**
 * The expanded similar-accounts list. Observed 2026-10-19: "Suggested for you / See all / <username, name, Follow>…".
 * R36: the innermost TITLE block ("Suggested for you\nSee all") links only to the seed itself, while the real list is
 * its parent. So a candidate container must start with "Suggested for you" AND hold at least one valid profile link that
 * is not excluded (seed, other seeds, viewer, reserved paths); among those candidates the innermost one wins. Returns how
 * many such containers exist and, when exactly one, its valid usernames (bounded). No \b after "you": textContent joins
 * sibling texts without a space ("Suggested for youSee all…"). Arguments are embedded as JSON data.
 */
export const similarScript=(exclude:string[])=>`((arg) => {
 const main=document.querySelector('main');if(!main)return {n:-1,usernames:[]};
 const reserved=['explore','reels','direct','accounts','stories','p','reel','about','legal'];
 function valid(el){const out=[];el.querySelectorAll('a[href]').forEach(function(a){const m=(a.getAttribute('href')||'').match(/^\\/([A-Za-z0-9._]{1,30})\\/$/);const u=m&&m[1].toLowerCase();if(u&&reserved.indexOf(u)<0&&arg.exclude.indexOf(u)<0&&out.indexOf(u)<0)out.push(u);});return out;}
 const title=new RegExp(arg.title,'i');
 const c=Array.from(main.querySelectorAll('div,section,aside,ul')).filter(function(el){return title.test(el.textContent||'')&&valid(el).length>0;});
 const inner=c.filter(function(el){return !c.some(function(o){return o!==el&&el.contains(o);});});
 return {n:inner.length,usernames:inner.length===1?valid(inner[0]).slice(0,200):[]};
})(${JSON.stringify({exclude:exclude.map(e=>e.toLowerCase()),title:SUGGESTED_TITLE_SRC})})`;

/**
 * The seed's own "Similar accounts" list. Exactly ONE valid "Suggested for you" container (see similarScript) must
 * exist: already open → read it without clicking (a click would collapse it); none → click the unique button in the
 * seed header and wait for it. Only usernames INSIDE that container count (links elsewhere in main never do). More than
 * one valid container → unavailable; an open list with no valid account → empty.
 * Excludes the seed, the other seeds and the viewer. Not assumed on-topic (observed: random people); all are verified.
 */
export async function similarAccounts(ig:InstagramPage,username:string,exclude:Set<string>,max=20):Promise<{state:'ok'|'unavailable'|'empty';usernames:string[]}>{
 await ig.guard(false);
 if(!await onSeedProfile(ig,username))return {state:'unavailable',usernames:[]};
 const header=seedHeader(ig,username);
 if(await header.count()!==1)return {state:'unavailable',usernames:[]};
 const btn=header.getByRole('button',{name:SIMILAR_BUTTON});
 if(await btn.count()!==1)return {state:'unavailable',usernames:[]};
 const script=similarScript([...exclude,username]);
 const pre=await ig.page.evaluate(script) as {n:number;usernames:string[]};
 if(pre.n>1)return {state:'unavailable',usernames:[]};
 let found:string[]=[],n=pre.n;
 if(pre.n===1)found=pre.usernames;// already expanded: read it as is — clicking again would collapse it
 else{
  try{await ig.human.click(btn);}
  catch(e){if(!isPreClickAbort(e)||ig.page.isClosed())throw e;log.warn('seed_similar_pre_click_aborted',{code:e.code,stage:ig.guardian.stage});return {state:'unavailable',usernames:[]};}
  for(let i=0;i<12;i++){
   await ig.page.waitForTimeout(500);await ig.guard(false);
   const now=await ig.page.evaluate(script) as {n:number;usernames:string[]};n=now.n;
   if(n!==0)break;
  }
  if(n===1)found=(await ig.page.evaluate(script) as {n:number;usernames:string[]}).usernames;
 }
 if(n>1)return {state:'unavailable',usernames:[]};
 const out=found.slice(0,max);
 return {state:out.length?'ok':'empty',usernames:out};
}
