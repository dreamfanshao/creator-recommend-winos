import 'dotenv/config';
import {resolve} from 'node:path';

const num=(key:string,fallback:number)=>{const raw=process.env[key];if(raw===undefined||raw==='')return fallback;const n=Number(raw);return n;};
const bool=(key:string,fallback:boolean)=>{const raw=process.env[key];return raw===undefined||raw===''?fallback:raw==='true';};
const json=(key:string)=>{const raw=process.env[key];if(!raw)return {};try{const v=JSON.parse(raw);return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};}catch{throw new Error(`${key} must be a JSON object`);}};

export const config={
 production:process.env.NODE_ENV==='production',
 host:process.env.HOST??'127.0.0.1',port:num('PORT',3100),
 dbMode:process.env.DB_MODE??'embedded',dataDir:process.env.DATA_DIR===':memory:'?':memory:':resolve(process.env.DATA_DIR??'.data'),databaseUrl:process.env.DATABASE_URL,
 adminUsername:process.env.ADMIN_USERNAME??'admin',adminPassword:process.env.ADMIN_PASSWORD??'',
 encryptionKey:process.env.COOKIE_ENCRYPTION_KEY??'',sessionSecret:process.env.SESSION_SECRET??'',
 qwen:{baseUrl:process.env.QWEN_BASE_URL??'https://dashscope.aliyuncs.com/compatible-mode/v1',model:process.env.QWEN_MODEL??'qwen3.7-flash',apiKey:process.env.QWEN_API_KEY??process.env.DASHSCOPE_API_KEY??'',enabled:true},
 accountDuck:{username:process.env.ACCOUNT_DUCK_USERNAME??'',password:process.env.ACCOUNT_DUCK_PASSWORD??'',
  allowPurchase:bool('ACCOUNT_DUCK_ALLOW_PURCHASE',false),autoPurchase:bool('AUTO_PURCHASE',false),
  maxUnitCents:num('ACCOUNT_DUCK_MAX_UNIT_CENTS',168),maxOrderCents:num('ACCOUNT_DUCK_MAX_ORDER_CENTS',1000),maxDailyCents:num('ACCOUNT_DUCK_MAX_DAILY_CENTS',1000),
  registrationCountry:(process.env.ACCOUNT_DUCK_REGISTRATION_COUNTRY??'').toUpperCase()},
 egressProbeUrl:process.env.EGRESS_PROBE_URL??'https://ipinfo.io/json',
 /** ssh ConnectTimeout (s) and local readiness deadline (ms). HK host handshakes took up to ~12 s (2026-10-18). */
 ssh:{connectTimeoutS:num('SSH_CONNECT_TIMEOUT_S',30),readyTimeoutMs:num('SSH_TUNNEL_READY_TIMEOUT_MS',35000)},
 bit:{coreVersion:process.env.BIT_CORE_VERSION??'130',fingerprintOverrides:json('BIT_FINGERPRINT_OVERRIDES'),
  /** Close only stuck launch tabs (url "" or ":") before Playwright attaches. Off until verified on the host. */
  // R73: on by default (real 2026-10-21, run 21bc0cb9: cdp_connect_timeout with exactly the stuck launch tab this guard
  // handles — url ""/":" next to about:blank, no web page). CDP_STARTUP_TARGET_GUARD=false still turns it off.
  startupTargetGuard:bool('CDP_STARTUP_TARGET_GUARD',true)},
 warmup:{followEnabled:bool('WARMUP_FOLLOW_ENABLED',true),readyAfterDays:num('READY_AFTER_DAYS',7)},
 verifyDailyProfileLimit:num('VERIFY_DAILY_PROFILE_LIMIT',25),
 collectSessionsPerDay:num('COLLECT_SESSIONS_PER_DAY',2),
 runMaxDays:num('RUN_MAX_DAYS',14),
 proxyReuseAfterRejectedFirstLogin:bool('PROXY_REUSE_AFTER_REJECTED_FIRST_LOGIN',true),
 schedulerEnabled:bool('SCHEDULER_ENABLED',true),
 skillsDir:resolve(process.env.SKILLS_DIR??'skills'),
};

export function validateConfig(){
 if(!/^[a-f0-9]{64}$/i.test(config.encryptionKey)||!/^[a-f0-9]{64}$/i.test(config.sessionSecret))throw new Error('Run pnpm setup first: private encryption/session keys are required.');
 if(config.adminPassword.length<12||/REPLACE|CHANGE_ME/.test(config.adminPassword))throw new Error('Admin password must be a private password of at least 12 characters.');
 if(config.production&&config.dbMode!=='postgres')throw new Error('Production requires PostgreSQL.');
 if(!['embedded','postgres'].includes(config.dbMode))throw new Error('Invalid DB_MODE.');
 const d=config.accountDuck;
 if([d.maxUnitCents,d.maxOrderCents,d.maxDailyCents].some(n=>!Number.isSafeInteger(n)||n<1))throw new Error('Invalid account procurement budgets.');
 if(d.registrationCountry&&!/^[A-Z]{2}$/.test(d.registrationCountry))throw new Error('ACCOUNT_DUCK_REGISTRATION_COUNTRY must be ISO2.');
 const probe=new URL(config.egressProbeUrl);if(probe.protocol!=='https:')throw new Error('EGRESS_PROBE_URL must be https.');
 for(const [key,value,min,max] of [['SSH_CONNECT_TIMEOUT_S',config.ssh.connectTimeoutS,5,120],['SSH_TUNNEL_READY_TIMEOUT_MS',config.ssh.readyTimeoutMs,5000,180000],['READY_AFTER_DAYS',config.warmup.readyAfterDays,0,30],['VERIFY_DAILY_PROFILE_LIMIT',config.verifyDailyProfileLimit,1,200],['COLLECT_SESSIONS_PER_DAY',config.collectSessionsPerDay,1,6],['RUN_MAX_DAYS',config.runMaxDays,1,60]] as const)
  if(!Number.isInteger(value)||value<min||value>max)throw new Error(`Invalid ${key}.`);
}
