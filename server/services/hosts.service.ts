import {Inject,Injectable,OnModuleDestroy} from '@nestjs/common';
import {chromium} from 'playwright';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {isTimezone,safeDayIn} from '../core/util';
import {CloudPcClient,defaultTunnelFactory} from '../infra/cloud-pc-client';
import {describeTargetsForError,runStartupPreflight} from '../infra/cdp-preflight';
import {config} from '../config';
import {Store} from './store';

export const CLOUD_PC='CLOUD_PC';
const hostInput=z.object({
 name:z.string().trim().min(1).max(60),sshHost:z.string().trim().min(1).max(255),sshPort:z.number().int().min(1).max(65535).default(22),sshUser:z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
 keyPath:z.string().min(1).max(400),knownHostsPath:z.string().min(1).max(400),bitApiPort:z.number().int().min(1024).max(65535).default(54345),
 bitToken:z.object({header:z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/),value:z.string().min(1).max(4096)}).nullable().optional(),
 publicIp:z.string().max(45).nullable().optional(),maxOpen:z.number().int().min(1).max(10).default(3),maxConcurrent:z.number().int().min(1).max(5).default(2),
 dailyOpenLimit:z.number().int().min(1).max(500).default(45),openTz:z.string().max(60).refine(isTimezone,'无效的 IANA 时区，例如 Asia/Shanghai').default('Asia/Shanghai'),enabled:z.boolean().default(true),
}).strict();

/**
 * R60: windows kept for manual inspection after an Explore training (account hold explore_training:<run>).
 * R100 (real 2026-10-23, run with tas***: the holds of FINISHED runs stay on the accounts until another run takes them,
 * so their windows were never closed and the host's 5 windows were full → host_capacity): only the window of a run that
 * is not finished yet is protected; a finished run's window may be closed when room is needed.
 */
export const PROTECTED_PROFILES_SQL=`SELECT a.bit_profile_id FROM accounts a JOIN runs r ON r.id::text=substring(a.login_hold from '^explore_training:(.*)$')
 WHERE a.host_id=$1 AND a.bit_profile_id IS NOT NULL AND a.login_hold LIKE 'explore_training:%' AND r.state NOT IN ('completed','partial','failed','cancelled')`;
/** Builds the process-wide CloudPcClient with a DB-backed daily open quota (BitBrowser free plan: 50/day). */
export function cloudPcFactory(store:Store){
 return new CloudPcClient({
  tunnel:defaultTunnelFactory,
  connect:ws=>chromium.connectOverCDP(ws,{timeout:20000}),
  ...(config.bit.startupTargetGuard?{preflight:(ws:string)=>runStartupPreflight(ws)}:{}),
  describeTargets:describeTargetsForError,
  profilesOnHost:async hostId=>(await store.query("SELECT bit_profile_id FROM accounts WHERE host_id=$1 AND bit_profile_id IS NOT NULL",[hostId])).map(r=>r.bit_profile_id as string),
  protectedProfiles:async hostId=>(await store.query(PROTECTED_PROFILES_SQL,[hostId])).map(r=>r.bit_profile_id as string),
  countOpen:async hostId=>{
   const host=await store.host(hostId),day=safeDayIn(host.open_tz);
   await store.tx(async sql=>{
    await sql.query('INSERT INTO browser_opens(host_id,day,count) VALUES($1,$2,0) ON CONFLICT DO NOTHING',[hostId,day]);
    const [r]=await sql.query('UPDATE browser_opens SET count=count+1 WHERE host_id=$1 AND day=$2 AND count<$3 RETURNING count',[hostId,day,host.daily_open_limit]);
    if(!r)throw new AppError('daily_open_quota','宿主今日比特打开次数已用完（免费版每天 50 次），明天再继续',409);
   });
  },
 });
}

@Injectable()
export class HostsService implements OnModuleDestroy{
 constructor(@Inject(Store) private store:Store,@Inject(CLOUD_PC) readonly cloudPc:CloudPcClient){}
 async list(){
  const rows=await this.store.query('SELECT h.id,h.name,h.ssh_host,h.ssh_port,h.ssh_user,h.key_path,h.known_hosts_path,h.bit_api_port,h.public_ip,h.max_open,h.max_concurrent,h.daily_open_limit,h.open_tz,h.enabled,h.status,h.status_message,h.last_checked_at,(h.bit_token_cipher IS NOT NULL) AS has_token FROM hosts h ORDER BY created_at');
  // One bad legacy row must not break the whole list: invalid timezones are reported, counted in UTC.
  return Promise.all(rows.map(async r=>{const tzValid=isTimezone(r.open_tz);const [o]=await this.store.query('SELECT count FROM browser_opens WHERE host_id=$1 AND day=$2',[r.id,safeDayIn(r.open_tz)]);return {...r,tz_valid:tzValid,opens_today:o?.count??0};}));
 }
 async save(body:unknown,id?:string){
  const h=hostInput.parse(body),hostId=id??randomUUID();
  const token=h.bitToken?this.store.vault.seal(h.bitToken):null;
  if(id)await this.store.query('UPDATE hosts SET name=$2,ssh_host=$3,ssh_port=$4,ssh_user=$5,key_path=$6,known_hosts_path=$7,bit_api_port=$8,bit_token_cipher=CASE WHEN $9::boolean THEN $10 ELSE bit_token_cipher END,public_ip=$11,max_open=$12,max_concurrent=$13,daily_open_limit=$14,open_tz=$15,enabled=$16 WHERE id=$1',
   [id,h.name,h.sshHost,h.sshPort,h.sshUser,h.keyPath,h.knownHostsPath,h.bitApiPort,h.bitToken!==undefined,token,h.publicIp??null,h.maxOpen,h.maxConcurrent,h.dailyOpenLimit,h.openTz,h.enabled]);
  else await this.store.query('INSERT INTO hosts(id,name,ssh_host,ssh_port,ssh_user,key_path,known_hosts_path,bit_api_port,bit_token_cipher,public_ip,max_open,max_concurrent,daily_open_limit,open_tz,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)',
   [hostId,h.name,h.sshHost,h.sshPort,h.sshUser,h.keyPath,h.knownHostsPath,h.bitApiPort,token,h.publicIp??null,h.maxOpen,h.maxConcurrent,h.dailyOpenLimit,h.openTz,h.enabled]);
  return {id:hostId};
 }
 /** SSH tunnel + BitBrowser /health + logged-in check (/browser/list success). Never opens a profile. */
 async test(id:string){
  const ref=await this.store.hostRef(id);
  const fail=async(message:string)=>{await this.store.query("UPDATE hosts SET status='error',status_message=$2,last_checked_at=now() WHERE id=$1",[id,message.slice(0,300)]);return {ok:false,message};};
  let bit;
  try{bit=await this.cloudPc.api(ref);await bit.health();}
  catch(e){return fail(e instanceof AppError?e.message:'连接失败');}
  try{await bit.loginCheck();}
  catch(e){
   // Only an explicit success:false from BitBrowser means "signed out"; transport/HTTP/shape errors are not a login verdict.
   if(e instanceof AppError&&e.code==='bit_rejected')return fail(`比特本地 API 可达，但未登录或登录已失效：${e.message.replace(/^比特拒绝请求：/,'')}`);
   return fail(`比特本地 API 可达，但登录状态校验失败：${e instanceof AppError?e.message:'未知错误'}`);
  }
  await this.store.query("UPDATE hosts SET status='ok',status_message='隧道、比特本地 API 与登录状态正常',last_checked_at=now() WHERE id=$1",[id]);
  return {ok:true};
 }
 /** Pick the enabled host with the fewest bound accounts (each profile lives on exactly one host). */
 async pickHost(){
  const [r]=await this.store.query("SELECT h.id FROM hosts h LEFT JOIN accounts a ON a.host_id=h.id AND a.status NOT IN ('credential_rejected','retired') WHERE h.enabled GROUP BY h.id ORDER BY count(a.id),h.created_at LIMIT 1");
  if(!r)throw new AppError('no_host','没有可用的 Windows 宿主，请先在「宿主」页添加并测试',409);
  return r.id as string;
 }
 onModuleDestroy(){this.cloudPc.shutdown();}
}
