import {cleanText,evidenceFor,type ProfileEvidenceItem,type ProfileFacts,type ProfileReadResult} from '../ai/profile-evidence';
import {AppError,RestrictionError} from '../core/errors';
import {ABOUT,PRIVATE_TEXT_SRC,URLS} from './selectors';
import type {InstagramPage} from './web-page';

/**
 * Runs in the page (R29, observed 2026-10-19 on /ed.techsource/ and /booredatwork/): the profile header is a visible
 * <header> whose H2 text is exactly the username; it holds name, "1,559 posts", "347K followers", "2 following",
 * category, bio, links, Options / Follow / Message controls and highlights. Returns how many visible headers carry
 * that H2 and, when exactly one, its visible text (bounded). Read-only; no values other than public header text.
 */
export const PROFILE_HEADER_SRC=`(arg) => {
 const visible=(el)=>{ const r=el.getBoundingClientRect(); const cs=getComputedStyle(el); return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none'; };
 const own=Array.from(document.querySelectorAll('header')).filter(visible)
  .filter(h=>Array.from(h.querySelectorAll('h2')).some(x=>visible(x)&&(x.innerText||'').trim().toLowerCase()===arg.username));
 const main=document.querySelector('main');
 const privateText=new RegExp(arg.privateText||'this account is private','i').test(((main&&main.innerText)||'').slice(0,6000));
 return {headers:own.length,text:own.length===1?(own[0].innerText||'').slice(0,4000):'',privateText};
}`;
const headerScript=(username:string)=>`(${PROFILE_HEADER_SRC})(${JSON.stringify({username,privateText:PRIVATE_TEXT_SRC})})`;

/** Control labels inside the header that are not profile text. */
const CONTROL_LINE=/^(?:Follow|Following|Requested|Follow Back|Message|Options|Similar accounts|Highlights|フォロー|フォロー中|リクエスト済み|フォローバックする|メッセージ|オプション|同じようなアカウント|続きを読む)$/i;
/** "1,559 posts" → 1559; an abbreviated count ("347K followers") is NOT an exact number → null (display text kept). */
export function parseHeaderCount(line:string,label:'posts'|'followers'|'following'):{text:string;value:number|null}|null{
 // R116: the Japanese header writes "投稿1022件", "フォロワー115.4万人", "フォロー中422人"
 const ja={posts:/^投稿([\d.,]+万?)件$/,followers:/^フォロワー([\d.,]+万?)人$/,following:/^フォロー中([\d.,]+万?)人$/}[label];
 const m=new RegExp(`^([\\d.,]+[KMB]?)\\s+${label==='posts'?'posts?':label==='followers'?'followers?':'following'}$`,'i').exec(line.trim())??ja.exec(line.trim());
 if(!m)return null;
 const exact=/^\d{1,3}(?:,\d{3})*$|^\d+$/.test(m[1]);
 return {text:line.trim(),value:exact?Number(m[1].replace(/,/g,'')):null};
}

/** Build the read result from the one verified header's visible text. Pure; unit-tested. */
export function profileFromHeader(username:string,headerText:string,extra:{privateText?:boolean;about?:string|null}={}):ProfileReadResult{
 username=username.toLowerCase();
 const url=URLS.profile(username);
 const lines=headerText.split('\n').map(l=>l.trim()).filter(Boolean);
 const counts={posts:null as {text:string;value:number|null}|null,followers:null as {text:string;value:number|null}|null,following:null as {text:string;value:number|null}|null};
 for(const l of lines)for(const k of ['posts','followers','following'] as const)if(!counts[k])counts[k]=parseHeaderCount(l,k);
 // Name / category / bio are not split by position (unreliable): the whole visible header is the evidence.
 const facts:ProfileFacts={username,id:null,fullName:'',followers:counts.followers?.value??null,following:counts.following?.value??null,posts:counts.posts?.value??null,
  isPrivate:!!extra.privateText,isVerified:false,isBusiness:false,category:'',externalUrl:null};
 if(facts.isPrivate)return {status:'skipped',url,username,reason:'private_profile',facts};
 const items:Omit<ProfileEvidenceItem,'id'>[]=[];
 const visibleText=cleanText(lines.filter(l=>!CONTROL_LINE.test(l)).join('\n'));
 if(visibleText)items.push({kind:'ui',text:visibleText});
 for(const c of [counts.posts,counts.followers,counts.following])if(c)items.push({kind:'metadata',text:c.text});
 if(extra.about)items.push({kind:'about',text:`Account based in ${extra.about}`});
 if(!visibleText)return {status:'skipped',url,username,reason:'profile_evidence_missing',facts};
 return {status:'ok',url,username,facts,evidence:evidenceFor(username,url,items,'visible_profile_text')};
}

/** Bounded wait for the asynchronously rendered profile header. */
export const HEADER_WAIT_MS=12_000,HEADER_POLL_MS=500;
export type HeaderInfo={headers:number;text:string;privateText:boolean};
export async function waitForHeader(ig:InstagramPage,username:string):Promise<HeaderInfo|'login_required'|'profile_identity_unconfirmed'>{
 const end=Date.now()+HEADER_WAIT_MS;
 for(;;){
  await ig.guard(false);
  const at=new URL(ig.page.url());
  if(/^\/accounts\/login/.test(at.pathname))return 'login_required';
  if(at.hostname!=='www.instagram.com'||at.pathname.toLowerCase()!==`/${username}/`)return 'profile_identity_unconfirmed';
  const h=await ig.page.evaluate(headerScript(username)).catch(()=>null) as HeaderInfo|null;
  // A 429 / cancellation / deadline that arrived during this round must surface before ANY return (incl. the last round).
  await ig.guard(false);
  if(!h||typeof h.headers!=='number')return 'profile_identity_unconfirmed';
  if(h.headers>0||Date.now()>=end)return h;
  await ig.page.waitForTimeout(HEADER_POLL_MS);
 }
}

const mustPropagate=(e:unknown)=>e instanceof RestrictionError||(e instanceof AppError&&['cancelled','session_deadline'].includes(e.code));

/**
 * Low-frequency profile reading (docs §9.5) from the normal profile page (R29): no profile API request. The URL must
 * stay on the target profile and exactly one visible header must carry the target's H2; otherwise the profile is
 * skipped (never another account's header, the viewer's sidebar or a redirect). Optional "About this account" country
 * is read on the same page. Restrictions are never swallowed and are checked again before evidence is returned.
 */
export async function readProfile(ig:InstagramPage,username:string,options:{about:boolean}):Promise<ProfileReadResult&{about?:string|null}>{
 username=username.toLowerCase();
 const url=URLS.profile(username),skip=(reason:string):ProfileReadResult&{about?:string|null}=>({status:'skipped',url,username,reason});
 await ig.goto(url);
 // The header renders asynchronously: wait (bounded, no reload, no request) for the target's header to appear. Every
 // round re-checks restrictions / cancellation / deadline and that the URL is still the target profile.
 const h=await waitForHeader(ig,username);
 if(typeof h==='string')return skip(h);
 if(h.headers===0)return skip('profile_unavailable');
 if(h.headers>1)return skip('profile_header_ambiguous');
 let about:string|null=null;
 if(options.about&&!h.privateText){
  try{about=await readAboutCountry(ig,username);}
  catch(e){if(mustPropagate(e))throw e;about=null;}
 }
 const result=profileFromHeader(username,String(h.text??''),{privateText:h.privateText,about});
 await ig.guard(false);
 return {...result,about};
}

export function parseAboutText(text:string){
 const m=ABOUT.basedIn.exec(text);if(!m)return null;
 const value=m[1].replace(/[^\p{L}\p{M} .'-]/gu,'').trim();return value.length>=2?value.slice(0,60):null;
}

/**
 * Profile → Options → About this account → read "Account based in". Read-only (never Follow / Message); closes the
 * dialog. Stays on the profile when it is already open. Returns null when the control or the line is not found —
 * never a guess from language, IP or the requested country. Restrictions propagate.
 */
export async function readAboutCountry(ig:InstagramPage,username:string):Promise<string|null>{
 if(new URL(ig.page.url()).pathname.toLowerCase()!==`/${username.toLowerCase()}/`)await ig.goto(URLS.profile(username));
 const header=ig.page.locator('header').filter({has:ig.page.locator('h2',{hasText:new RegExp(`^${username.replace(/[.]/g,'\\.')}$`,'i')})});
 if(await header.count()!==1)return null;
 const more=header.getByRole('button',{name:/^(?:Options|More options|更多选项|オプション|その他のオプション)$/i});
 if(await more.count()!==1)return null;
 await ig.human.click(more);await ig.human.pause(800,1500);
 await ig.guard(false);
 const item=ig.page.getByRole('button',{name:ABOUT.menuItem});
 const target=await item.count()===1?item:ig.page.getByText(ABOUT.menuItem);
 if(await target.count()!==1){await ig.page.keyboard.press('Escape');return null;}
 await ig.human.click(target);await ig.human.pause(1500,2500);
 await ig.guard();
 const text=await ig.page.locator('[role="dialog"]').last().innerText({timeout:5000}).catch(()=>'');
 await ig.page.keyboard.press('Escape').catch(()=>{});await ig.human.pause(400,900);
 await ig.guard(false);
 return parseAboutText(text);
}
