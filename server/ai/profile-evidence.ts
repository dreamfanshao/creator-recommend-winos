import {createHash} from 'node:crypto';

// Evidence types and link validation are carried over from creator-recommend-backend.
// The data source changes: web_profile_info JSON and "About this account" read inside the
// proxy-bound browser replace Android UI nodes. No profile is fetched from the control plane.
export type ProfileEvidenceItem={id:string;kind:'name'|'bio'|'category'|'caption'|'metadata'|'ui'|'about'|'location'|'business_address';text:string};
export type ProfileEvidence={id:string;username:string;url:string;items:ProfileEvidenceItem[];evidenceScope:'public_profile_text'|'visible_profile_text';observedAt:string};
export type ProfileFacts={username:string;id:string|null;fullName:string;followers:number|null;following:number|null;posts:number|null;isPrivate:boolean;isVerified:boolean;isBusiness:boolean;category:string;externalUrl:string|null};
export type ProfileReadResult={status:'ok'|'skipped';url:string;username?:string;reason?:string;evidence?:ProfileEvidence;facts?:ProfileFacts};
export type SeedLink={input:string;url?:string;username?:string;status:'valid'|'invalid'|'duplicate';reason?:string};

const reserved=new Set(['accounts','p','reel','reels','explore','stories','direct','about','developer','developers','legal','privacy','terms','web','challenge','checkpoint','oauth','api','graphql','static','download','directory','emails','session','your_activity']);

export function instagramProfileLink(value:string):{url:string;username:string}|null{
 try{
  if(/\/(?:\.{1,2}|%2e(?:%2e)?)(?:\/|[?#]|$)/i.test(value))return null;
  const u=new URL(value.trim());
  if(u.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(u.hostname)||u.port||u.username||u.password)return null;
  const m=u.pathname.match(/^\/([a-zA-Z0-9._]{1,30})\/?$/);
  if(!m||reserved.has(m[1].toLowerCase())||m[1].startsWith('.')||m[1].endsWith('.')||m[1].includes('..'))return null;
  const username=m[1].toLowerCase();
  return {url:`https://www.instagram.com/${username}/`,username};
 }catch{return null;}
}

/** Seeds are optional for a run; when given, 2–10 links with at least 2 valid profiles. */
export function validateSeedLinks(rawUrls:string[]){
 const seen=new Set<string>();
 const links:SeedLink[]=rawUrls.map(input=>{
  const parsed=instagramProfileLink(input);
  if(!parsed)return {input,status:'invalid',reason:'仅接受 Instagram 个人主页 HTTPS 链接'};
  if(seen.has(parsed.username))return {input,...parsed,status:'duplicate',reason:'重复主页'};
  seen.add(parsed.username);return {input,...parsed,status:'valid'};
 });
 const problems:string[]=[];
 if(rawUrls.length>10)problems.push('参考主页最多 10 个');
 if(rawUrls.length&&links.filter(x=>x.status==='valid').length<2)problems.push('至少需要 2 个有效且不重复的 Instagram 主页');
 return {links,valid:problems.length===0,problems};
}

export function cleanText(value:unknown,max=1800){
 return typeof value==='string'?value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/\s+/g,' ').trim().slice(0,max):'';
}

export function evidenceFor(username:string,url:string,items:Omit<ProfileEvidenceItem,'id'>[],scope:ProfileEvidence['evidenceScope']):ProfileEvidence{
 const unique=[...new Map(items.filter(x=>x.text).map(x=>[x.kind+'\n'+x.text,x])).values()].slice(0,24);
 const id=createHash('sha256').update(username+'\n'+JSON.stringify(unique)).digest('hex').slice(0,20);
 return {id,username,url,evidenceScope:scope,observedAt:new Date().toISOString(),items:unique.map((item,i)=>({...item,id:`${id}:${i}`}))};
}

const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;

/** Parse the JSON of GET /api/v1/users/web_profile_info/?username=… (read inside the account's browser). */
export function profileEvidenceFromWebInfo(username:string,payload:any,extra:{about?:string|null}={}):ProfileReadResult{
 username=username.toLowerCase();
 const url=`https://www.instagram.com/${username}/`,skip=(reason:string):ProfileReadResult=>({status:'skipped',url,username,reason});
 const user=payload?.data?.user;
 if(payload?.status&&payload.status!=='ok')return skip(/login/i.test(String(payload?.message??''))?'login_required':'profile_unavailable');
 if(!user||typeof user!=='object')return skip('profile_unavailable');
 if(String(user.username??'').toLowerCase()!==username)return skip('profile_identity_unconfirmed');
 const facts:ProfileFacts={username,id:typeof user.id==='string'?user.id:null,fullName:cleanText(user.full_name,200),
  followers:num(user.edge_followed_by?.count),following:num(user.edge_follow?.count),posts:num(user.edge_owner_to_timeline_media?.count),
  isPrivate:user.is_private===true,isVerified:user.is_verified===true,isBusiness:user.is_business_account===true||user.is_professional_account===true,
  category:cleanText(user.category_name??user.business_category_name,120),externalUrl:typeof user.external_url==='string'?user.external_url.slice(0,300):null};
 if(facts.isPrivate)return {...skip('private_profile'),facts};
 const items:Omit<ProfileEvidenceItem,'id'>[]=[];
 const push=(kind:ProfileEvidenceItem['kind'],text:unknown,max?:number)=>{const t=cleanText(text,max);if(t)items.push({kind,text:t});};
 push('name',user.full_name,200);push('bio',user.biography);push('category',user.category_name??user.business_category_name,120);
 if(typeof user.business_address_json==='string'&&user.business_address_json.length<2000){
  try{const a=JSON.parse(user.business_address_json);push('business_address',[a.city_name,a.region_name,a.country_code].filter(Boolean).join(', '),200);}catch{/* optional */}
 }
 const edges=user.edge_owner_to_timeline_media?.edges;
 if(Array.isArray(edges))for(const edge of edges.slice(0,8)){
  const caption=edge?.node?.edge_media_to_caption?.edges?.[0]?.node?.text;push('caption',caption);
  push('location',edge?.node?.location?.name,160);
 }
 if(extra.about)push('about',`Account based in ${extra.about}`,160);
 if(!items.length)return {...skip('profile_evidence_missing'),facts};
 return {status:'ok',url,username,facts,evidence:evidenceFor(username,url,items,'public_profile_text')};
}
