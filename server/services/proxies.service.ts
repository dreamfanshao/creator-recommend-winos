import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {dayIn,isTimezone} from '../core/util';
import type {Sql} from '../core/db';
import {Store} from './store';

const blankToNull=(v:unknown)=>typeof v==='string'&&v.trim()===''?null:v;
const proxyInput=z.object({
 label:z.string().trim().max(80).default(''),protocol:z.enum(['socks5','http','https']),
 host:z.string().trim().min(1).max(255),port:z.number().int().min(1).max(65535),username:z.string().max(256).default(''),password:z.string().max(256).default(''),
 country:z.string().regex(/^[A-Z]{2}$/,'国家须为两位大写代码，如 US'),timezone:z.string().min(3).max(60).refine(isTimezone,'无效的 IANA 时区，如 America/New_York'),locale:z.string().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/,'语言须形如 en-US'),
 exitIp:z.preprocess(blankToNull,z.string().max(45).nullable().optional()),
 expiresAt:z.preprocess(blankToNull,z.string().datetime({offset:true,message:'到期时间须为带时区的 ISO 时间，如 2026-11-18T00:00:00+08:00'}).nullable().optional()),
}).strict();

/** One short line per invalid field instead of a raw Zod dump. */
export function shortIssues(e:unknown){
 if(e instanceof z.ZodError)return e.issues.slice(0,4).map(i=>`${i.path.join('.')||'输入'}：${i.message}`).join('；');
 return e instanceof Error?e.message:'失败';
}

/**
 * Parse one bulk line: "scheme://user:pass@host:port" or "host:port[:user:pass]". Lines without a scheme need an
 * explicit protocol from the form (IPRoyal sells HTTP/HTTPS; the port never decides the protocol).
 * Returns an error string instead of throwing, so one bad line never aborts the batch.
 */
export function parseProxyLine(line:string,defaultProtocol?:'socks5'|'http'|'https'):{ok:true;value:{protocol:'socks5'|'http'|'https';host:string;port:number;username:string;password:string}}|{ok:false;error:string}{
 const s=line.trim();if(!s)return {ok:false,error:'空行'};
 const decode=(v:string|undefined)=>{if(v===undefined)return '';try{return decodeURIComponent(v);}catch{return null;}};
 const url=/^(socks5h?|https?):\/\/(?:([^:@\s]*):([^@\s]*)@)?([^:\s/@]+):(\d{1,5})\/?$/i.exec(s);
 if(url){
  const username=decode(url[2]),password=decode(url[3]);
  if(username===null||password===null)return {ok:false,error:'用户名或密码的 % 编码无效'};
  const port=Number(url[5]);if(port<1||port>65535)return {ok:false,error:'端口无效'};
  const scheme=url[1].toLowerCase();
  return {ok:true,value:{protocol:(scheme==='socks5h'?'socks5':scheme) as 'socks5'|'http'|'https',host:url[4],port,username,password}};
 }
 if(/^[a-z0-9]+:\/\//i.test(s))return {ok:false,error:'仅支持 socks5:// http:// https://'};
 const parts=s.split(':');
 if(parts.length!==2&&parts.length!==4)return {ok:false,error:'格式应为 主机:端口 或 主机:端口:用户:密码'};
 const port=Number(parts[1]);if(!Number.isInteger(port)||port<1||port>65535)return {ok:false,error:'端口无效'};
 if(!defaultProtocol)return {ok:false,error:'该行没有协议前缀，请在表单中选择协议（HTTP/HTTPS/SOCKS5）'};
 return {ok:true,value:{protocol:defaultProtocol,host:parts[0],port,username:parts[2]??'',password:parts[3]??''}};
}

@Injectable()
export class ProxiesService{
 constructor(@Inject(Store) private store:Store){}
 async list(){return this.store.query("SELECT p.id,p.label,p.protocol,p.country,p.timezone,p.locale,p.exit_ip,p.exit_verified_at,p.expires_at,p.status,p.status_message,p.burned,p.available_from,p.account_id,p.share_limit,p.parallel_sessions,(SELECT count(*)::int FROM accounts x WHERE x.proxy_id=p.id AND x.status<>'retired') AS accounts_bound,a.username FROM proxies p LEFT JOIN accounts a ON a.id=p.account_id ORDER BY p.created_at");}
 async add(body:unknown){
  const p=proxyInput.parse(body),endpoint={host:p.host,port:p.port,username:p.username,password:p.password};
  const hash=this.store.vault.lookup(`${p.protocol}://${p.host}:${p.port}:${p.username}`);
  const id=randomUUID();
  try{await this.store.query('INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,exit_ip,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
   [id,p.label,p.protocol,this.store.vault.seal(endpoint),hash,p.country,p.timezone,p.locale,p.exitIp??null,p.expiresAt??null]);}
  catch{throw new AppError('proxy_duplicate','该代理已存在',409);}
  return {id};
 }
 /** Bulk add: each line is validated and reported on its own; a bad line never returns 500. */
 async bulk(body:unknown){
  const input=z.object({lines:z.string().max(20000),protocol:z.preprocess(blankToNull,z.enum(['socks5','http','https']).nullable().optional()),
   country:z.unknown(),timezone:z.unknown(),locale:z.unknown(),label:z.unknown().optional(),expiresAt:z.unknown().optional()}).strict().safeParse(body);
  if(!input.success)throw new AppError('invalid_input',shortIssues(input.error));
  const {lines,protocol,...shared}=input.data;
  const rows=lines.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).slice(0,100),out:{line:number;ok:boolean;message?:string}[]=[];
  for(const [i,line] of rows.entries()){
   const parsed=parseProxyLine(line,protocol??undefined);
   if(!parsed.ok){out.push({line:i+1,ok:false,message:parsed.error});continue;}
   try{await this.add({...parsed.value,country:shared.country,timezone:shared.timezone,locale:shared.locale,label:shared.label??'',expiresAt:shared.expiresAt??null});out.push({line:i+1,ok:true});}
   catch(e){out.push({line:i+1,ok:false,message:shortIssues(e)});}
  }
  return out;
 }
 async update(id:string,body:unknown){
  const input=z.object({label:z.string().max(80).optional(),expiresAt:z.string().datetime({offset:true}).nullable().optional(),status:z.enum(['available','retired']).optional()}).strict().parse(body);
  const p=await this.store.proxy(id);
  if(input.status==='available'&&p.status==='egress_mismatch'&&p.account_id)throw new AppError('proxy_bound','异常代理仍绑定账号：先确认出口恢复，再在账号页恢复账号',409);
  await this.store.query('UPDATE proxies SET label=coalesce($2,label),expires_at=CASE WHEN $3::boolean THEN $4::timestamptz ELSE expires_at END,status=coalesce($5,status) WHERE id=$1',[id,input.label??null,input.expiresAt!==undefined,input.expiresAt??null,input.status??null]);
  return {ok:true};
 }
 /** Proxies bindable today. freeCount and bind share this exact condition (a proxy released today with
  *  available_from=tomorrow must not be counted as free today). $1=country, $2=today (UTC).
  *  R56: a proxy re-qualified for sharing (share_limit>1) stays bindable while it serves fewer non-retired accounts. */
 private static readonly USED="(SELECT count(*) FROM accounts x WHERE x.proxy_id=proxies.id AND x.status<>'retired')";
 private static readonly BINDABLE=`NOT burned AND country=$1 AND (expires_at IS NULL OR expires_at>now()+interval '3 days') AND (available_from IS NULL OR available_from<=$2::date)
  AND ((status='available' AND account_id IS NULL AND ${ProxiesService.USED}=0) OR (status IN ('available','bound') AND share_limit>1 AND ${ProxiesService.USED}<share_limit))`;
 /** R56: free account SLOTS of `country` (one per free proxy, share_limit minus its accounts for a shared one). */
 async freeCount(country:string){
  const [r]=await this.store.query(`SELECT coalesce(sum(share_limit-${ProxiesService.USED}),0)::int AS n FROM proxies WHERE ${ProxiesService.BINDABLE}`,[country,dayIn('UTC')]);return r.n as number;
 }
 /** Bind one free proxy of `country` to the account inside a transaction (one proxy ↔ one account). */
 /** `identity`: only a proxy with exactly this timezone and locale (rebinding an existing profile, whose fingerprint
  *  keeps its timezone/languages). */
 async bind(accountId:string,country:string,sql:Sql,identity?:{timezone:string;locale:string}){
  const [p]=identity
   ?await sql.query(`SELECT id,timezone,locale FROM proxies WHERE ${ProxiesService.BINDABLE} AND timezone=$3 AND locale=$4 ORDER BY created_at LIMIT 1 FOR UPDATE`,[country,dayIn('UTC'),identity.timezone,identity.locale])
   :await sql.query(`SELECT id,timezone,locale FROM proxies WHERE ${ProxiesService.BINDABLE} ORDER BY created_at LIMIT 1 FOR UPDATE`,[country,dayIn('UTC')]);
  if(!p)return null;
  // R56: a shared proxy keeps its primary account; the slot limit was checked under the row lock above.
  await sql.query("UPDATE proxies SET status='bound',account_id=coalesce(account_id,$2) WHERE id=$1",[p.id,accountId]);
  await sql.query('UPDATE accounts SET proxy_id=$2,country=$3,timezone=$4,locale=$5,updated_at=now() WHERE id=$1',[accountId,p.id,country,p.timezone,p.locale]);
  return p.id as string;
 }
 /**
  * R60: bind the account to exactly this proxy (an explicit training choice), under the proxy row lock: not burned,
  * available/bound, not expiring within 3 days, available today, and a free slot (share_limit minus its non-retired
  * accounts). The account takes the proxy's country / timezone / locale. Returns the refusal reason, or null when bound.
  */
 async bindTo(accountId:string,proxyId:string,sql:Sql):Promise<string|null>{
  const [p]=await sql.query('SELECT * FROM proxies WHERE id=$1 FOR UPDATE',[proxyId]);
  if(!p)return '代理不存在';
  if(p.burned)return '代理已烧毁';
  if(!['available','bound'].includes(p.status))return `代理状态为 ${p.status}`;
  if(p.expires_at&&Date.parse(p.expires_at)<=Date.now()+3*86400_000)return '代理 3 天内到期';
  if(p.available_from&&String(p.available_from).slice(0,10)>dayIn('UTC'))return '代理今天还不可绑定';
  const [u]=await sql.query("SELECT count(*)::int AS n FROM accounts WHERE proxy_id=$1 AND id<>$2 AND status<>'retired'",[proxyId,accountId]);
  if(u.n>=Number(p.share_limit??1))return `代理容量已满（${u.n}/${p.share_limit??1}）`;
  await sql.query("UPDATE proxies SET status='bound',account_id=coalesce(account_id,$2) WHERE id=$1",[proxyId,accountId]);
  await sql.query('UPDATE accounts SET proxy_id=$2,country=$3,timezone=$4,locale=$5,updated_at=now() WHERE id=$1',[accountId,proxyId,p.country,p.timezone,p.locale]);
  return null;
 }
 /**
  * docs §6.4: a proxy whose account was rejected at first login (never logged in) can serve the next account,
  * but not on the same day. Proxies of accounts that ever logged in are never reused.
  */
 async releaseAfterRejectedFirstLogin(accountId:string,reuse:boolean){
  const a=await this.store.account(accountId);if(!a.proxy_id)return;
  await this.store.tx(async sql=>{
   // R56: the released binding is kept as history (an explicit proxy reuse checks every account that ever used it).
   await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'proxy_released',$3::jsonb)",[randomUUID(),accountId,JSON.stringify({proxy_id:a.proxy_id,ever_logged_in:a.ever_logged_in,status:a.status,reuse})]);
   await sql.query('UPDATE accounts SET proxy_id=NULL WHERE id=$1',[accountId]);
   // R56: a proxy still serving another (shared) account keeps working for it; only this binding goes.
   const [other]=await sql.query("SELECT id FROM accounts WHERE proxy_id=$1 AND id<>$2 AND status<>'retired' ORDER BY created_at LIMIT 1",[a.proxy_id,accountId]);
   if(other){await sql.query('UPDATE proxies SET account_id=$2 WHERE id=$1 AND account_id=$3',[a.proxy_id,other.id,accountId]);return;}
   if(!a.ever_logged_in&&reuse)await sql.query("UPDATE proxies SET account_id=NULL,status='available',available_from=(now() AT TIME ZONE 'UTC')::date+1 WHERE id=$1",[a.proxy_id]);
   else await sql.query("UPDATE proxies SET account_id=NULL,status='retired',burned=true,status_message='绑定账号已登录过，不再复用' WHERE id=$1",[a.proxy_id]);
  });
 }
 async markEgress(id:string,status:'egress_mismatch'|'bound',message:string,exitIp?:string){
  await this.store.query('UPDATE proxies SET status=$2,status_message=$3,exit_ip=coalesce(exit_ip,$4),exit_verified_at=CASE WHEN $2=\'bound\' THEN now() ELSE exit_verified_at END WHERE id=$1',[id,status,message.slice(0,300),exitIp??null]);
 }
 async expireDue(){
  const rows=await this.store.query("UPDATE proxies SET status='expired' WHERE expires_at IS NOT NULL AND expires_at<now() AND status IN ('available','bound') RETURNING id");
  // R56: every account on the proxy (a shared one serves several).
  for(const r of rows)await this.store.query("UPDATE accounts SET status='proxy_expired',status_reason='proxy_expired',updated_at=now() WHERE proxy_id=$1 AND status NOT IN ('credential_rejected','retired','ip_network_review')",[r.id]);
  return rows.length;
 }
}
