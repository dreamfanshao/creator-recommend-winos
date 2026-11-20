import {Inject,Injectable} from '@nestjs/common';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {RunsService} from './runs.service';
import {Store} from './store';

/**
 * R89 (user decision 2026-10-23: "对外开放接口，让别的系统能够调用" — internal systems only, "就加一个访问密钥，每次请求都得带这个"):
 * the stable external contract /api/v1/tasks for the get-recommendations collection (Explore / Reels through Instagram's
 * internal endpoints, no filtering). Every request carries the access key (Authorization: Bearer ck_…, checked by the
 * AuthGuard). Only the caller's own tasks are visible; internal states, accounts, proxies and the timeline never leave.
 */
export const taskInput=z.object({
 // usernames (@name / name) or profile URLs; R101: left out = the one-sentence mode (`request`: style + country)
 seeds:z.array(z.string().trim().min(1).max(200)).max(10).default([]),
 request:z.string().trim().max(2000).optional(),
 source:z.enum(['explore','reels']).default('explore'),
 target:z.number().int().min(1).max(10000).optional(),
 minutes:z.number().int().min(1).max(10080).optional(),
 webhookUrl:z.string().url().refine(u=>u.startsWith('https://'),'webhook 仅支持 https').optional(),
 idempotencyKey:z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/).optional(),
}).strict().refine(t=>t.target!==undefined||t.minutes!==undefined,'target（人数）和 minutes（分钟）至少填一个')
 .refine(t=>t.seeds.length>=2||(!t.seeds.length&&(t.request??'').length>=3),'seeds 给 2–10 个；或者不给 seeds、用 request 一句话描述风格和国家（至少 3 个字）');

export type TaskState='queued'|'preparing'|'collecting'|'completed'|'cancelled'|'failed';
const FINAL_MAP:Record<string,TaskState>={completed:'completed',partial:'completed',cancelled:'cancelled',failed:'failed'};
/** internal run state → the six external states (collecting = the first collection has started and the run is not over) */
export function taskState(state:string,collectStartedAt:string|null):TaskState{
 if(FINAL_MAP[state])return FINAL_MAP[state];
 if(collectStartedAt)return 'collecting';
 return state==='queued'?'queued':'preparing';
}
const TASK_SQL=`SELECT r.id,r.state,r.message,r.attention,r.idempotency_key,r.created_at,r.updated_at,r.finished_at,
 r.request->'training'->'recommend' AS rec,r.request->'training'->>'collectStartedAt' AS collect_started_at,(r.webhook_url IS NOT NULL) AS webhook,
 (SELECT count(*)::int FROM candidates c WHERE c.run_id=r.id AND c.verdict='accepted') AS collected
 FROM runs r WHERE r.api_key_id=$1 AND r.request->>'mode'='explore' AND r.request->'training'->'recommend' ? 'via'`;
const cursorOf=(at:string,id:string)=>Buffer.from(`${new Date(at).toISOString()}|${id}`).toString('base64url');
function parseCursor(c:string){
 const [at,id]=Buffer.from(c,'base64url').toString().split('|');
 if(!at||!id||Number.isNaN(Date.parse(at))||!/^[0-9a-f-]{36}$/.test(id))throw new AppError('invalid_input','cursor 无效',400);
 return {at,id};
}

@Injectable()
export class ExternalTasksService{
 constructor(@Inject(Store) private store:Store,@Inject(RunsService) private runs:RunsService){}

 async create(body:unknown,apiKeyId:string,idempotencyHeader?:string){
  const raw=body&&typeof body==='object'?{...body as object}:body;
  if(idempotencyHeader&&raw&&typeof raw==='object'&&!('idempotencyKey' in raw))(raw as any).idempotencyKey=idempotencyHeader;
  const t=taskInput.parse(raw);
  const run=await this.runs.create({mode:'explore',seeds:t.seeds,...(t.request?{request:t.request}:{}),via:t.source,
   ...(t.target!==undefined?{target:t.target}:{}),...(t.minutes!==undefined?{minutes:t.minutes}:{}),
   ...(t.webhookUrl?{webhookUrl:t.webhookUrl}:{}),...(t.idempotencyKey?{idempotencyKey:t.idempotencyKey}:{})},'api',apiKeyId);
  return this.get(String((run as {id?:unknown}).id),apiKeyId);
 }
 async get(id:string,apiKeyId:string){
  const [r]=await this.store.query(`${TASK_SQL} AND r.id=$2`,[apiKeyId,id]);
  if(!r)throw new AppError('task_not_found','任务不存在',404);
  return this.view(r);
 }
 async list(apiKeyId:string,q:{state?:string;limit?:string;cursor?:string}){
  const limit=Math.min(Math.max(Number(q.limit)||50,1),200);
  const states=q.state?q.state.split(','):null;
  if(states&&states.some(s=>!['queued','preparing','collecting','completed','cancelled','failed'].includes(s)))throw new AppError('invalid_input','state 只能是 queued / preparing / collecting / completed / cancelled / failed',400);
  const c=q.cursor?parseCursor(q.cursor):null;
  // newest first; the state filter is applied on the mapped state (a page may be shorter than limit, nextCursor continues)
  const rows=await this.store.query(`${TASK_SQL}${c?' AND (r.created_at,r.id)<($2::timestamptz,$3::uuid)':''} ORDER BY r.created_at DESC,r.id DESC LIMIT ${limit}`,c?[apiKeyId,c.at,c.id]:[apiKeyId]);
  const items=rows.map(r=>this.view(r)).filter(t=>!states||states.includes(t.state));
  const last=rows[rows.length-1];
  return {items,nextCursor:rows.length===limit&&last?cursorOf(last.created_at,last.id):null};
 }
 /** collected creators in collection order; the cursor continues after the last one returned (works while collecting) */
 async creators(id:string,apiKeyId:string,q:{limit?:string;cursor?:string}){
  const task=await this.get(id,apiKeyId);
  const limit=Math.min(Math.max(Number(q.limit)||500,1),1000);
  const c=q.cursor?parseCursor(q.cursor):null;
  const rows=await this.store.query(`SELECT c.id,c.username,c.score_evidence->>'userId' AS user_id,c.score_evidence->>'via' AS via,c.score_evidence->>'postUrl' AS post_url,c.created_at FROM candidates c
   WHERE c.run_id=$1 AND c.verdict='accepted'${c?' AND (c.created_at,c.id)>($2::timestamptz,$3::uuid)':''} ORDER BY c.created_at,c.id LIMIT ${limit}`,c?[id,c.at,c.id]:[id]);
  const last=rows[rows.length-1];
  return {taskId:id,state:task.state,total:task.collected,
   items:rows.map(r=>({userId:r.user_id??null,username:r.username,profileUrl:`https://www.instagram.com/${r.username}/`,source:String(r.via??'').startsWith('reels')?'reels':'explore',postUrl:r.post_url??null,collectedAt:new Date(r.created_at).toISOString()})),
   // null only when nothing comes after this page; while collecting keep the last cursor and poll again
   nextCursor:last?cursorOf(last.created_at,last.id):(q.cursor??null),hasMore:rows.length===limit};
 }
 async cancel(id:string,apiKeyId:string){
  await this.get(id,apiKeyId);
  await this.runs.cancel(id);
  return this.get(id,apiKeyId);
 }
 private view(r:any){
  const rec=r.rec??{},started=r.collect_started_at as string|null,state=taskState(r.state,started);
  const end=r.finished_at?Date.parse(r.finished_at):Date.now();
  return {taskId:r.id as string,state,source:(rec.via==='reels'?'reels':'explore') as 'explore'|'reels',
   target:rec.target??null,minutes:rec.minutes??null,collected:Number(r.collected),
   collectStartedAt:started?new Date(started).toISOString():null,
   elapsedSeconds:started?Math.max(0,Math.round((end-Date.parse(started))/1000)):null,
   message:String(r.message??''),needsAttention:r.state==='needs_attention',
   idempotencyKey:r.idempotency_key??null,webhook:!!r.webhook,
   createdAt:new Date(r.created_at).toISOString(),updatedAt:new Date(r.updated_at).toISOString(),finishedAt:r.finished_at?new Date(r.finished_at).toISOString():null};
 }
}
