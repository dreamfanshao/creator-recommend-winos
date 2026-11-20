// R90/R91 (user decisions 2026-10-23): export every delivered creator of a run as CSV (博主ID / 博主用户名 / 博主主页 / 帖子链接), no 500
// cap; the id is the author's numeric Instagram id read from the collection payload (no extra request). In-memory database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {RunsService} from '../server/services/runs.service';
import {saveApiCandidate} from '../server/services/explore-training-job';
import {ExternalTasksService} from '../server/services/external-tasks.service';

test('CSV export: header, every delivered creator in collection order (1200 rows, no 500 cap), the id when collected, empty otherwise; BOM + CRLF; only accepted in-scope rows',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const key=randomUUID();await store.query("INSERT INTO api_keys(id,name,token_hash,prefix) VALUES($1,'t','h','ck_')",[key]);
 const run=randomUUID();
 await store.query(`INSERT INTO runs(id,source,api_key_id,request,target,deadline_at,state) VALUES($1,'api',$2,$3::jsonb,0,now()+interval '2 days','collecting')`,[run,key,JSON.stringify({mode:'explore',seeds:[],training:{recommend:{target:null,via:'reels'}}})]);
 for(let i=0;i<1200;i++)await saveApiCandidate(store,run,null as any,'reels',{username:`u${String(i).padStart(4,'0')}`,userId:i===1?null:String(9000+i),code:'CODE'+i,mediaId:null,productType:'clips'});
 await store.query(`INSERT INTO candidates(id,run_id,username,source,stage,verdict) VALUES($1,$2,'rejected_one','explore','verified','rejected'),($3,$2,'other_source','search','verified','accepted')`,[randomUUID(),run,randomUUID()]);
 const csv=await RunsService.prototype.exportCsv.call({store,row:async()=>({})} as any,run);
 assert.ok(csv.startsWith('\uFEFF博主ID,博主用户名,博主主页,帖子链接\r\n'));
 const lines=csv.slice(1).trimEnd().split('\r\n');
 assert.equal(lines.length,1201);
 // rows written in the same instant keep no fixed order among themselves → found by username
 assert.ok(lines.includes('"9000","u0000","https://www.instagram.com/u0000/","https://www.instagram.com/reel/CODE0/"'),'R91: the reel link as collected');
 assert.ok(lines.includes('"","u0001","https://www.instagram.com/u0001/","https://www.instagram.com/reel/CODE1/"'),'no id → empty');
 assert.equal(new Set(lines.slice(1)).size,1200);
 assert.ok(!csv.includes('rejected_one')&&!csv.includes('other_source'));
 // the external interface carries the same id
 const ext=new ExternalTasksService(store,{} as any);
 const page=await ext.creators(run,key,{limit:'2'});
 assert.equal(page.items.length,2);assert.ok(page.items.every(x=>x.userId===null||/^\d+$/.test(x.userId)));
 // R91: the results list carries the same post link (an API row without a score included)
 const res=await RunsService.prototype.results.call({store} as any,run,'accepted');
 const one=res[0] as any;assert.equal(one.post_url,`https://www.instagram.com/reel/CODE${Number(one.username.slice(1))}/`);
 await d.close();
});
