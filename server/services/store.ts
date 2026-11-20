import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {config} from '../config';
import {DbService,type Sql} from '../core/db';
import {Vault} from '../core/security';
import {canTransition,type AccountStatus} from '../domain/account-state';
import {AppError} from '../core/errors';
import type {HostRef} from '../infra/cloud-pc-client';
import type {Credentials} from '../instagram/login';
import type {BitProxy} from '../infra/bitbrowser-client';

export type AccountRow={id:string;username:string;status:AccountStatus;status_reason:string;country:string|null;timezone:string|null;locale:string|null;registration_country:string|null;
 topic:any;topic_key:string|null;plan:any;topic_samples?:any;topic_run_id?:string|null;login_hold?:string|null;proxy_id:string|null;host_id:string|null;bit_profile_id:string|null;profile_created_on:string|null;ever_logged_in:boolean;
 warmup_started_on:string|null;ready_at:string|null;cooldown_until:string|null;status_before_cooling:string|null;last_login_at:string|null;session_saved_at:string|null;source:string;order_id?:string|null;created_at:string};
export type ProxyRow={id:string;label:string;protocol:'socks5'|'http'|'https';country:string;timezone:string;locale:string;exit_ip:string|null;expires_at:string|null;status:string;account_id:string|null;burned:boolean;available_from:string|null};
export type HostRow={id:string;name:string;ssh_host:string;ssh_port:number;ssh_user:string;key_path:string;known_hosts_path:string;bit_api_port:number;public_ip:string|null;max_open:number;max_concurrent:number;daily_open_limit:number;open_tz:string;enabled:boolean;status:string};

const toDate=(v:unknown)=>v instanceof Date?v.toISOString().slice(0,10):typeof v==='string'?v.slice(0,10):null;

/** Shared data access + Vault. Small typed helpers only; business rules live in the services. */
@Injectable()
export class Store{
 readonly vault=new Vault(config.encryptionKey);
 constructor(@Inject(DbService) readonly db:DbService){}
 query<T extends Record<string,any>=Record<string,any>>(sql:string,params:any[]=[]){return this.db.query<T>(sql,params);}
 tx<T>(fn:(sql:Sql)=>Promise<T>){return this.db.transaction(fn);}

 // settings
 async getSetting<T>(key:string):Promise<T|null>{const [r]=await this.query('SELECT value FROM settings WHERE key=$1',[key]);if(!r)return null;return r.value?.cipher?this.vault.open<T>(r.value.cipher):r.value as T;}
 async setSetting(key:string,value:unknown,secret=false){await this.query('INSERT INTO settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()',[key,JSON.stringify(secret?{cipher:this.vault.seal(value)}:value)]);}

 // accounts
 private normalizeAccount(r:any):AccountRow{return {...r,profile_created_on:toDate(r.profile_created_on),warmup_started_on:toDate(r.warmup_started_on)};}
 async account(id:string):Promise<AccountRow>{const [r]=await this.query('SELECT * FROM accounts WHERE id=$1',[id]);if(!r)throw new AppError('account_not_found','账号不存在',404);return this.normalizeAccount(r);}
 async accounts(where='TRUE',params:any[]=[]):Promise<AccountRow[]>{return (await this.query(`SELECT * FROM accounts WHERE ${where} ORDER BY created_at`,params)).map(r=>this.normalizeAccount(r));}
 credentials(row:{credentials_cipher:string}):Credentials{return this.vault.open<Credentials>(row.credentials_cipher);}
 async accountCredentials(id:string){const [r]=await this.query('SELECT credentials_cipher FROM accounts WHERE id=$1',[id]);if(!r)throw new AppError('account_not_found','账号不存在',404);return this.credentials(r as any);}
 /** Validated status transition; reason is a machine code persisted for audit (credential_rejected included). */
 async setStatus(id:string,to:AccountStatus,reason='',extra:Record<string,unknown>={}){
  const current=await this.account(id);
  if(!canTransition(current.status,to))throw new AppError('invalid_account_transition',`账号状态不能从 ${current.status} 变为 ${to}`,409);
  const cols=Object.keys(extra),sets=cols.map((c,i)=>`${c}=$${i+4}`);
  await this.query(`UPDATE accounts SET status=$2,status_reason=$3${sets.length?','+sets.join(','):''},updated_at=now() WHERE id=$1`,[id,to,reason,...cols.map(c=>extra[c])]);
 }
 async insertAccount(input:{username:string;credentials:Credentials;source:'purchase'|'manual';orderId?:string|null;registrationCountry?:string|null;country?:string|null},sql:Sql=this.db){
  const id=randomUUID();
  await sql.query('INSERT INTO accounts(id,username,credentials_cipher,source,order_id,registration_country,country) VALUES($1,$2,$3,$4,$5,$6,$7)',
   [id,input.username.toLowerCase(),this.vault.seal(input.credentials),input.source,input.orderId??null,input.registrationCountry||null,input.country??null]);
  return id;
 }

 // proxies
 async proxy(id:string):Promise<ProxyRow>{const [r]=await this.query('SELECT * FROM proxies WHERE id=$1',[id]);if(!r)throw new AppError('proxy_not_found','代理不存在',404);return {...r,available_from:toDate(r.available_from)} as ProxyRow;}
 async proxyEndpoint(id:string):Promise<BitProxy>{const [r]=await this.query('SELECT protocol,endpoint_cipher FROM proxies WHERE id=$1',[id]);if(!r)throw new AppError('proxy_not_found','代理不存在',404);return {...this.vault.open<Omit<BitProxy,'protocol'>>(r.endpoint_cipher),protocol:r.protocol};}

 // hosts
 async host(id:string):Promise<HostRow>{const [r]=await this.query('SELECT * FROM hosts WHERE id=$1',[id]);if(!r)throw new AppError('host_not_found','宿主不存在',404);return r as HostRow;}
 async hostRef(id:string):Promise<HostRef>{
  const [r]=await this.query('SELECT * FROM hosts WHERE id=$1',[id]);if(!r)throw new AppError('host_not_found','宿主不存在',404);
  return {id:r.id,sshHost:r.ssh_host,sshPort:r.ssh_port,sshUser:r.ssh_user,keyPath:r.key_path,knownHostsPath:r.known_hosts_path,bitApiPort:r.bit_api_port,maxOpen:r.max_open,
   ...(r.bit_token_cipher?{bitToken:this.vault.open<{header:string;value:string}>(r.bit_token_cipher)}:{})};
 }

 // account day counters
 async day(accountId:string,day:string){
  await this.query('INSERT INTO account_days(account_id,day) VALUES($1,$2) ON CONFLICT DO NOTHING',[accountId,day]);
  const [r]=await this.query('SELECT * FROM account_days WHERE account_id=$1 AND day=$2',[accountId,day]);return r as {sessions:number;warmup_sessions:number;collect_sessions:number;likes:number;follows:number;profile_reads:number;logins:number;login_attempts:number;totp_submits:number;totp_pending:boolean;directed_warmup_sessions:number;saves:number;restricted:boolean;restriction:string|null;plan:any[]};
 }
 async bumpDay(accountId:string,day:string,deltas:Partial<Record<'sessions'|'warmup_sessions'|'collect_sessions'|'likes'|'follows'|'profile_reads'|'logins'|'login_attempts'|'totp_submits'|'directed_warmup_sessions'|'saves',number>>){
  await this.day(accountId,day);
  const cols=Object.entries(deltas).filter(([,v])=>v);if(!cols.length)return;
  await this.query(`UPDATE account_days SET ${cols.map(([k],i)=>`${k}=${k}+$${i+3}`).join(',')} WHERE account_id=$1 AND day=$2`,[accountId,day,...cols.map(([,v])=>v)]);
 }
 async setTotpPending(accountId:string,day:string,pending:boolean){
  await this.day(accountId,day);
  await this.query('UPDATE account_days SET totp_pending=$3 WHERE account_id=$1 AND day=$2',[accountId,day,pending]);
 }

 // run events
 async event(runId:string,step:string,message:string,level:'info'|'warn'|'error'='info',data:Record<string,unknown>={}){
  await this.query('INSERT INTO run_events(run_id,step,message,level,data) VALUES($1,$2,$3,$4,$5::jsonb)',[runId,step,message.slice(0,500),level,JSON.stringify(data)]);
 }
}
