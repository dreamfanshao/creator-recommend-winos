import {Inject,Injectable} from '@nestjs/common';
import {z} from 'zod';
import {config} from '../config';
import {AppError} from '../core/errors';
import {CreatorIntelligence} from '../ai/creator-intelligence';
import {FeedIntelligence} from '../ai/feed-intelligence';
import {PageRecovery} from '../ai/page-recovery';
import {QwenJson,type JsonAiCall,type QwenJsonSettings} from '../ai/qwen-json';
import {SkillRegistry} from '../ai/skills';
import {VerticalIntelligence} from '../ai/warmup-intelligence';
import {Store} from './store';

export const AI_FACTORY='AI_FACTORY';
/** Anything with QwenJson's complete(); tests inject a fake. */
export type AiClient=Pick<QwenJson,'complete'>;
export type AiFactory=(scope:{runId?:string|null;accountId?:string|null})=>Promise<AiClient>;

const settingsInput=z.object({model:z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/).optional(),apiKey:z.string().trim().min(1).max(512).optional(),enabled:z.boolean().optional(),requireCaption:z.boolean().optional()}).strict();

@Injectable()
export class AiService{
 readonly skills=new SkillRegistry(config.skillsDir);
 constructor(@Inject(Store) private store:Store,@Inject(AI_FACTORY) private factory:AiFactory|null){}
 async settings():Promise<QwenJsonSettings&{requireCaption:boolean}>{
  const saved=await this.store.getSetting<Partial<QwenJsonSettings&{requireCaption:boolean}>>('qwen')??{};
  return {...config.qwen,requireCaption:false,...saved};
 }
 async status(){const {apiKey,...s}=await this.settings();return {...s,configured:!!apiKey,skills:this.skills.list()};}
 async save(body:unknown){const input=settingsInput.parse(body);await this.store.setSetting('qwen',{...await this.settings(),...input},true);return this.status();}
 async client(scope:{runId?:string|null;accountId?:string|null}={}):Promise<AiClient>{
  if(this.factory)return this.factory(scope);
  const s=await this.settings();
  if(!s.enabled||!s.apiKey)throw new AppError('ai_not_configured','请在设置中配置 DashScope Qwen API Key',400);
  const record=async(call:JsonAiCall)=>{
   if(call.state==='pending')return;
   await this.store.query('INSERT INTO ai_calls(id,run_id,account_id,stage,skill_version,model,state,prompt_tokens,completion_tokens,total_tokens,latency_ms,error,schema_issues) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) ON CONFLICT(id) DO NOTHING',
    [call.id,scope.runId??null,scope.accountId??null,call.stage,call.skillVersion??null,call.model,call.state,call.promptTokens,call.completionTokens,call.totalTokens,call.latencyMs??null,call.error??null,JSON.stringify(call.schemaIssues??null)]);
  };
  return new QwenJson(s,record,fetch,()=>45000,this.skills.guidance);
 }
 async feed(scope={}){return new FeedIntelligence(await this.client(scope));}
 async creator(scope={}){return new CreatorIntelligence(await this.client(scope) as QwenJson);}
 async vertical(scope={}){return new VerticalIntelligence(await this.client(scope));}
 async recovery(scope={}){return new PageRecovery(await this.client(scope));}
 /**
  * Per stage of ONE run: calls, tokens and failed calls (unchanged), plus — R68, to diagnose stored failures such as
  * invalid_schema — `lastFailures`: the latest failed calls of that stage (at most 3 per stage, 10 in all), each only
  * with its time, the stored error code and the stored schema_issues (Zod issue codes and schema-owned field names /
  * array indices, already redacted when recorded; re-checked here). Never prompts, images, model output or secrets.
  */
 async usage(runId:string){
  const rows=await this.store.query("SELECT stage,count(*)::int AS calls,coalesce(sum(total_tokens),0)::int AS tokens,count(*) FILTER (WHERE state<>'completed')::int AS failed FROM ai_calls WHERE run_id=$1 GROUP BY stage ORDER BY stage",[runId]);
  const fails=await this.store.query("SELECT stage,error,schema_issues,created_at FROM (SELECT stage,error,schema_issues,created_at,row_number() OVER (PARTITION BY stage ORDER BY created_at DESC) AS n FROM ai_calls WHERE run_id=$1 AND state<>'completed') x WHERE n<=3 ORDER BY created_at DESC LIMIT 10",[runId]);
  return rows.map((r:any)=>({...r,lastFailures:fails.filter((f:any)=>f.stage===r.stage).map((f:any)=>({at:new Date(f.created_at).toISOString(),error:safeCode(f.error),schemaIssues:safeIssues(f.schema_issues)}))}));
 }
}

/** R68: an error code as recorded (e.g. invalid_schema, http_500, timeout); anything else → "other". */
function safeCode(v:unknown){return typeof v==='string'&&/^[a-z0-9_]{1,40}$/.test(v)?v:v==null?null:'other';}
/** R68: recorded schema issues re-checked: at most 8, each a Zod issue code and a path of indices / field names. */
function safeIssues(v:unknown){
 if(!Array.isArray(v))return null;
 return v.slice(0,8).map((i:any)=>({code:typeof i?.code==='string'&&/^[a-z_]{1,40}$/.test(i.code)?i.code:'other',
  path:Array.isArray(i?.path)?i.path.slice(0,8).map((p:unknown)=>typeof p==='number'&&Number.isSafeInteger(p)?p:typeof p==='string'&&/^(?:[A-Za-z0-9_]{1,60}|\[field\])$/.test(p)?p:'[field]'):[]}));
}
