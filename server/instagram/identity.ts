import type {BrowserContext} from 'playwright';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {InstagramPage} from './web-page';

export type ViewerSource='polaris_viewer'|'xdt_viewer';
export type ViewerRecord={source:ViewerSource;usernameMatches:boolean;idMatches:boolean};

/**
 * Runs in the page. Reads ONLY the two viewer (= logged-in user) structures observed on the real home page
 * (R28, 2026-10-19, docs/r28-observed-viewer-identity.md), in the server-rendered script[type="application/json"]:
 *  1. root.require[*][3][*].__bbox.define[*] whose [0] is "PolarisViewer" → [2].data {username, id}
 *  2. root.require[*][3][*].__bbox.require[*][3][*].__bbox.result.data.xdt_viewer.user {username, id}
 * Indices are not fixed; every level is bounded; no generic recursion (a profile/suggested user object elsewhere is
 * never read). Returns only booleans against the target username and ds_user_id — no values leave the page.
 */
export const VIEWER_RECORDS_SRC=`(arg) => {
 const out=[];
 const isObj=(v)=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const rec=(source,u)=>{
  if(!isObj(u)||typeof u.username!=='string'||typeof u.id!=='string'||out.length>=20)return;
  out.push({source,usernameMatches:u.username.toLowerCase()===arg.target,idMatches:u.id===arg.ds});
 };
 for(const s of Array.from(document.querySelectorAll('script[type="application/json"]')).slice(0,300)){
  const text=s.textContent||'';if(text.length>3000000)continue;
  const hasP=text.includes('"PolarisViewer"'),hasX=text.includes('"xdt_viewer"');if(!hasP&&!hasX)continue;
  let root;try{root=JSON.parse(text);}catch(e){continue;}
  if(!isObj(root)||!Array.isArray(root.require))continue;
  for(const entry of root.require.slice(0,500)){
   if(!Array.isArray(entry)||!Array.isArray(entry[3]))continue;
   for(const a0 of entry[3].slice(0,20)){
    const bbox=isObj(a0)&&isObj(a0.__bbox)?a0.__bbox:null;if(!bbox)continue;
    if(hasP&&Array.isArray(bbox.define))for(const d of bbox.define.slice(0,5000))
     if(Array.isArray(d)&&d[0]==='PolarisViewer'&&isObj(d[2]))rec('polaris_viewer',d[2].data);
    if(hasX&&Array.isArray(bbox.require))for(const inner of bbox.require.slice(0,500)){
     if(!Array.isArray(inner)||!Array.isArray(inner[3]))continue;
     for(const a1 of inner[3].slice(0,20)){
      const r=isObj(a1)&&isObj(a1.__bbox)&&isObj(a1.__bbox.result)&&isObj(a1.__bbox.result.data)?a1.__bbox.result.data:null;
      if(r&&isObj(r.xdt_viewer))rec('xdt_viewer',r.xdt_viewer.user);
     }
    }
   }
  }
 }
 return out;
}`;
/** The page script for one target (arguments embedded as JSON literals, never concatenated as code). */
export const viewerRecordsScript=(target:string,ds:string)=>`(${VIEWER_RECORDS_SRC})(${JSON.stringify({target,ds})})`;

async function viewerRecords(ig:InstagramPage,username:string,ds:string):Promise<ViewerRecord[]>{
 const raw=await ig.page.evaluate(viewerRecordsScript(username.toLowerCase(),ds)).catch(()=>[]);
 return (Array.isArray(raw)?raw:[]).filter((r:any)=>r&&(r.source==='polaris_viewer'||r.source==='xdt_viewer')&&typeof r.usernameMatches==='boolean'&&typeof r.idMatches==='boolean').slice(0,20) as ViewerRecord[];
}

/**
 * The account in this profile must be the one we expect: sessionid + numeric ds_user_id cookies exist, and
 *  - the page's own viewer data (VIEWER_RECORDS_SRC, real observed structure) names the target username with that id —
 *    every viewer record must agree; any disagreement stops (identity_mismatch) without an extra request; or
 *  - without any viewer record, web_profile_info of the target returns that id (apiGet refuses after a restriction).
 * Restrictions are checked first and again before a viewer-based success. Cookies or a redirect alone never count.
 */
export async function verifyOwnIdentity(ig:InstagramPage,username:string):Promise<{userId:string;source:ViewerSource|'web_profile_info'}>{
 await ig.guard(false);
 const cookies=await ig.page.context().cookies('https://www.instagram.com');
 const session=cookies.find(c=>c.name==='sessionid'&&c.value),dsUser=cookies.find(c=>c.name==='ds_user_id'&&/^\d+$/.test(c.value));
 if(!session||!dsUser)throw new AppError('logged_out','环境内未登录 Instagram',409);
 const viewer=await viewerRecords(ig,username,dsUser.value);
 if(viewer.some(r=>!r.usernameMatches||!r.idMatches))throw new AppError('identity_mismatch','页面当前登录用户（viewer）与目标账号不一致，已停止',409,{sources:viewer.map(r=>r.source)});
 if(viewer.length){await ig.guard(false);return {userId:dsUser.value,source:viewer[0].source};}
 const info=await ig.apiGet<any>(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
 const id=info.json?.data?.user?.id;
 if(info.status!==200||typeof id!=='string')throw new AppError('identity_unverified','无法读取本人主页信息',409);
 if(id!==dsUser.value)throw new AppError('identity_mismatch','环境内登录的不是该账号，已停止',409);
 return {userId:id,source:'web_profile_info'};
}

const cookieSchema=z.object({name:z.string().max(256),value:z.string().max(20000),domain:z.string().max(100),path:z.string().max(200),expires:z.number(),httpOnly:z.boolean(),secure:z.boolean(),sameSite:z.enum(['Strict','Lax','None'])}).strip();
export const sessionBackupSchema=z.object({savedAt:z.string(),userId:z.string(),cookies:z.array(cookieSchema).max(200)}).strict();
export type SessionBackup=z.infer<typeof sessionBackupSchema>;

/** Instagram-domain cookies only; must contain sessionid. Sealed by the caller, never written in plaintext. */
export async function exportSession(context:BrowserContext,userId:string):Promise<SessionBackup>{
 const cookies=(await context.cookies('https://www.instagram.com')).filter(c=>/(^|\.)instagram\.com$/.test(c.domain.replace(/^\./,''))||c.domain==='.instagram.com');
 if(!cookies.some(c=>c.name==='sessionid'&&c.value))throw new AppError('session_backup_incomplete','Cookie 中没有 sessionid，未备份');
 return sessionBackupSchema.parse({savedAt:new Date().toISOString(),userId,cookies:cookies.map(c=>({name:c.name,value:c.value,domain:c.domain,path:c.path,expires:c.expires,httpOnly:c.httpOnly,secure:c.secure,sameSite:c.sameSite}))});
}

/**
 * R115 (user decision 2026-10-27: "商家会给我cookie，能用cookie去登吗，被风控的概率小"): the session the account's supplier
 * delivered, pasted as a cookie export (a JSON array: Cookie-Editor / EditThisCookie / browser format) or as a Cookie
 * header ("name=value; …"). Only Instagram-domain cookies are kept; sessionid and a numeric ds_user_id must be there
 * (ds_user_id is the account id the identity check compares later). Values are never logged; the result is sealed by
 * the caller. Anything unreadable → null with a reason.
 */
export function parseImportedCookies(text:string,now=Date.now()):{ok:true;backup:SessionBackup;names:string[]}|{ok:false;reason:string}{
 const s=text.trim();if(!s||s.length>100_000)return {ok:false,reason:'Cookie 内容为空或过长'};
 const yearOn=Math.floor(now/1000)+365*86400;
 const same=(v:unknown):'Strict'|'Lax'|'None'=>{const x=String(v??'').toLowerCase();return x==='strict'?'Strict':x==='lax'?'Lax':'None';};
 let rows:{name:string;value:string;domain:string;path:string;expires:number;httpOnly:boolean;secure:boolean;sameSite:'Strict'|'Lax'|'None'}[]=[];
 if(s.startsWith('[')||s.startsWith('{')){
  let raw:unknown;try{raw=JSON.parse(s);}catch{return {ok:false,reason:'JSON 无法解析'};}
  const list=Array.isArray(raw)?raw:Array.isArray((raw as any)?.cookies)?(raw as any).cookies:null;
  if(!list)return {ok:false,reason:'JSON 里没有 cookie 列表'};
  for(const c of list.slice(0,300)){
   if(!c||typeof c.name!=='string'||typeof c.value!=='string')continue;
   const domain=typeof c.domain==='string'&&c.domain?c.domain:'.instagram.com';
   const exp=Number(c.expirationDate??c.expires??c.expiry);
   rows.push({name:c.name,value:c.value,domain,path:typeof c.path==='string'&&c.path?c.path:'/',expires:Number.isFinite(exp)&&exp>0?Math.floor(exp):yearOn,
    httpOnly:c.httpOnly===true,secure:c.secure!==false,sameSite:same(c.sameSite)});
  }
 }else{
  for(const part of s.replace(/^cookie:\s*/i,'').split(/;\s*/)){
   const i=part.indexOf('=');if(i<=0)continue;
   const name=part.slice(0,i).trim(),value=part.slice(i+1).trim();
   if(!/^[A-Za-z0-9_.-]{1,64}$/.test(name))return {ok:false,reason:'Cookie 字符串里有无法识别的名字'};
   rows.push({name,value,domain:'.instagram.com',path:'/',expires:yearOn,httpOnly:['sessionid','ds_user_id'].includes(name),secure:true,sameSite:'None'});
  }
 }
 rows=rows.filter(c=>/(^|\.)instagram\.com$/.test(c.domain.replace(/^\./,'')));
 const ds=rows.find(c=>c.name==='ds_user_id')?.value??'';
 if(!rows.some(c=>c.name==='sessionid'&&c.value))return {ok:false,reason:'没有 sessionid'};
 if(!/^\d{1,30}$/.test(ds))return {ok:false,reason:'没有数字形式的 ds_user_id'};
 const parsed=sessionBackupSchema.safeParse({savedAt:new Date(now).toISOString(),userId:ds,cookies:rows});
 if(!parsed.success)return {ok:false,reason:'Cookie 字段格式不符合要求'};
 return {ok:true,backup:parsed.data,names:[...new Set(rows.map(c=>c.name))].sort()};
}

/** Restore a backup made in this same profile — or (R115) the supplier session imported for this never-logged-in account. */
export async function restoreSession(context:BrowserContext,backup:SessionBackup){
 const parsed=sessionBackupSchema.parse(backup);
 await context.addCookies(parsed.cookies.filter(c=>c.domain.endsWith('instagram.com')));
}
