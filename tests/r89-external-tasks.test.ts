// R89 (user decision 2026-10-23): the external interface /api/v1/tasks for internal systems — every request carries the
// access key; the get-recommendations collection (Explore / Reels) is created, followed, read page by page and cancelled;
// only the caller's own tasks; internal states / accounts / timeline never leave. In-memory database, stub runs service.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {tokenHash} from '../server/core/security';
import {Store} from '../server/services/store';
import {AuthGuard} from '../server/api/auth';
import {ExternalTasksService,taskState} from '../server/services/external-tasks.service';

async function world(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const keyA=randomUUID(),keyB=randomUUID();
 for(const [id,tok] of [[keyA,'ck_'+'a'.repeat(30)],[keyB,'ck_'+'b'.repeat(30)]])
  await store.query("INSERT INTO api_keys(id,name,token_hash,prefix,scopes) VALUES($1,'t',$2,'ck_',$3::jsonb)",[id,tokenHash(tok),JSON.stringify(['runs:read','runs:write'])]);
 const created:any[]=[],cancelled:string[]=[];
 const run=async(key:string,o:{state?:string;via?:string;target?:number|null;minutes?:number;started?:string|null;mode?:string;idem?:string}={})=>{
  const id=randomUUID();
  const request={mode:o.mode??'explore',seeds:[],training:{...(o.via===undefined&&o.mode!==undefined?{}:{recommend:{target:o.target??null,minScore:60,collectMinutes:1440,via:o.via??'explore',...(o.minutes?{minutes:o.minutes}:{})}}),...(o.started?{collectStartedAt:o.started}:{})}};
  await store.query("INSERT INTO runs(id,source,api_key_id,request,target,deadline_at,state,message,idempotency_key) VALUES($1,'api',$2,$3::jsonb,0,now()+interval '2 days',$4,'内部说明',$5)",[id,key,JSON.stringify(request),o.state??'acquiring',o.idem??null]);
  return id;
 };
 const runs={create:async(body:any,source:string,apiKeyId:string)=>{created.push({body,source,apiKeyId});return {id:await run(apiKeyId,{via:body.via,target:body.target??null,minutes:body.minutes,state:'acquiring',idem:body.idempotencyKey})};},
  cancel:async(id:string)=>{cancelled.push(id);await store.query("UPDATE runs SET state='cancelled',finished_at=now() WHERE id=$1",[id]);}};
 const svc=new ExternalTasksService(store,runs as any);
 const cand=async(runId:string,user:string,at:string,via='explore_api')=>store.query(`INSERT INTO candidates(id,run_id,username,source,stage,verdict,score_evidence,created_at) VALUES($1,$2,$3,'explore','verified','accepted',$4::jsonb,$5)`,
  [randomUUID(),runId,user,JSON.stringify({via,postUrl:`https://www.instagram.com/p/${user}X/`}),at]);
 return {d,store,svc,keyA,keyB,created,cancelled,run,cand};
}

test('every /api/v1 request needs the access key: none / wrong / revoked → 401; a valid key passes (tasks routes included)',async()=>{
 const w=await world();const g=new AuthGuard(w.store);
 const ctx=(path:string,method:string,auth?:string)=>({switchToHttp:()=>({getRequest:()=>({path,method,headers:auth?{authorization:auth}:{}} as any)})}) as any;
 await assert.rejects(g.canActivate(ctx('/api/v1/tasks','POST')),/缺少有效的 API Key/);
 await assert.rejects(g.canActivate(ctx('/api/v1/tasks','GET','Bearer ck_'+'z'.repeat(30))),/无效或已吊销/);
 assert.equal(await g.canActivate(ctx('/api/v1/tasks','POST','Bearer ck_'+'a'.repeat(30))),true);
 await w.store.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1',[w.keyA]);
 await assert.rejects(g.canActivate(ctx('/api/v1/tasks/x/creators','GET','Bearer ck_'+'a'.repeat(30))),/无效或已吊销/);
 await w.d.close();
});

test('create: seeds + source + target and/or minutes → an explore run through the API; the Idempotency-Key header is used; bad input is refused',async()=>{
 const w=await world();
 const t=await w.svc.create({seeds:['natgeo','https://www.instagram.com/nasa/'],source:'reels',minutes:30},w.keyA,'order-0001');
 assert.deepEqual(w.created[0],{body:{mode:'explore',seeds:['natgeo','https://www.instagram.com/nasa/'],via:'reels',minutes:30,idempotencyKey:'order-0001'},source:'api',apiKeyId:w.keyA});
 assert.equal(t.state,'preparing');assert.equal(t.source,'reels');assert.equal(t.minutes,30);assert.equal(t.target,null);assert.equal(t.collected,0);assert.equal(t.idempotencyKey,'order-0001');
 await w.svc.create({seeds:['a1','b2'],target:100,idempotencyKey:'body-key-1'},w.keyA,'header-key-1');
 assert.equal(w.created[1].body.idempotencyKey,'body-key-1','the body wins over the header');assert.equal(w.created[1].body.via,'explore','explore by default');
 for(const bad of [{seeds:['a1','b2']},{seeds:['a1'],target:5},{seeds:['a1','b2'],target:0},{seeds:['a1','b2'],target:10001},{seeds:['a1','b2'],minutes:5,mode:'quick'},{seeds:['a1','b2'],target:5,source:'home'},{seeds:['a1','b2'],target:5,webhookUrl:'http://x.example/h'}])
  await assert.rejects(w.svc.create(bad,w.keyA),(e:any)=>e.name==='ZodError',JSON.stringify(bad));
 assert.equal(w.created.length,2);
 await w.d.close();
});

test('task view: six external states, collected count, elapsed time from the first collection start; nothing internal; other keys see nothing',async()=>{
 const w=await world();
 assert.deepEqual(['queued','acquiring','waiting_purchase','logging_in','warming','needs_attention','completed','partial','failed','cancelled'].map(s=>taskState(s,null)),
  ['queued','preparing','preparing','preparing','preparing','preparing','completed','completed','failed','cancelled']);
 assert.equal(taskState('warming','2026-10-23T00:00:00Z'),'collecting');
 const started=new Date(Date.now()-125_000).toISOString();
 const id=await w.run(w.keyA,{state:'collecting',target:1000,started});
 await w.cand(id,'u1',new Date().toISOString());await w.cand(id,'u2',new Date().toISOString());
 const t=await w.svc.get(id,w.keyA);
 assert.equal(t.state,'collecting');assert.equal(t.collected,2);assert.equal(t.target,1000);assert.ok(t.elapsedSeconds!>=124&&t.elapsedSeconds!<=130);
 assert.deepEqual(Object.keys(t).sort(),['collectStartedAt','collected','createdAt','elapsedSeconds','finishedAt','idempotencyKey','message','minutes','needsAttention','source','state','target','taskId','updatedAt','webhook']);
 await assert.rejects(w.svc.get(id,w.keyB),/任务不存在/);
 await assert.rejects(w.svc.creators(id,w.keyB,{}),/任务不存在/);
 await assert.rejects(w.svc.cancel(id,w.keyB),/任务不存在/);
 assert.equal(w.cancelled.length,0);
 const old=await w.run(w.keyA,{mode:'quick'});
 await assert.rejects(w.svc.get(old,w.keyA),/任务不存在/,'old modes are not tasks');
 await w.d.close();
});

test('creators: collection order, cursor paging without gaps or repeats, more rows later continue from the same cursor; no 500 cap',async()=>{
 const w=await world();
 const id=await w.run(w.keyA,{state:'collecting',target:2000,started:new Date().toISOString()});
 const base=Date.parse('2026-10-23T01:00:00Z');
 for(let i=0;i<1200;i++)await w.cand(id,`user${String(i).padStart(4,'0')}`,new Date(base+Math.floor(i/3)*1000).toISOString(),i%2?'reels_api':'explore_api');
 const seen:string[]=[];let cursor:string|undefined;
 for(;;){const p=await w.svc.creators(id,w.keyA,{limit:'500',...(cursor?{cursor}:{})});seen.push(...p.items.map(x=>x.username));cursor=p.nextCursor??undefined;if(!p.hasMore)break;}
 assert.equal(seen.length,1200);assert.equal(new Set(seen).size,1200);
 // the first three share one second (ties are ordered by id, still without gaps or repeats)
 const first=(await w.svc.creators(id,w.keyA,{limit:'2'})).items[0];const u=first.username;
 assert.ok(['user0000','user0001','user0002'].includes(u));
 assert.deepEqual(first,{userId:null,username:u,profileUrl:`https://www.instagram.com/${u}/`,source:u==='user0001'?'reels':'explore',postUrl:`https://www.instagram.com/p/${u}X/`,collectedAt:'2026-10-23T01:00:00.000Z'});
 const empty=await w.svc.creators(id,w.keyA,{cursor});
 assert.equal(empty.items.length,0);assert.equal(empty.nextCursor,cursor,'nothing new yet → same cursor to poll with');
 await w.cand(id,'late_one',new Date(base+3_600_000).toISOString());
 assert.deepEqual((await w.svc.creators(id,w.keyA,{cursor})).items.map(x=>x.username),['late_one']);
 await assert.rejects(w.svc.creators(id,w.keyA,{cursor:'bad'}),/cursor 无效/);
 await w.d.close();
});

test('list (own tasks only, newest first, state filter, cursor) and cancel',async()=>{
 const w=await world();
 const a=await w.run(w.keyA,{state:'completed'});const b=await w.run(w.keyA,{state:'acquiring'});await w.run(w.keyB,{state:'acquiring'});
 const all=await w.svc.list(w.keyA,{});
 assert.deepEqual(new Set(all.items.map(x=>x.taskId)),new Set([a,b]));
 assert.deepEqual((await w.svc.list(w.keyA,{state:'completed'})).items.map(x=>x.taskId),[a]);
 await assert.rejects(w.svc.list(w.keyA,{state:'warming'}),/state 只能是/);
 const p1=await w.svc.list(w.keyA,{limit:'1'});assert.equal(p1.items.length,1);assert.ok(p1.nextCursor);
 const p2=await w.svc.list(w.keyA,{limit:'1',cursor:p1.nextCursor!});assert.equal(p2.items.length,1);assert.notEqual(p2.items[0].taskId,p1.items[0].taskId);
 const c=await w.svc.cancel(b,w.keyA);
 assert.deepEqual(w.cancelled,[b]);assert.equal(c.state,'cancelled');assert.ok(c.finishedAt);
 await w.d.close();
});
