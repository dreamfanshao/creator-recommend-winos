// R68 (real 2026-10-21, run 3fa20413): the first explore_training_seed call used 151 109 tokens and failed
// (invalid_schema). Code fact: analyzeSeed / evaluateCandidate passed the grid image as the image part AND inside the
// text input (QwenJson stringifies `input` as text) — the whole base64 was sent a second time as text. Here, through the
// real QwenJson with a capturing transport (no network, no key): the image appears exactly once (image_url), the text
// carries the metadata only. Also: usage(runId) keeps its totals and adds bounded, redacted recent failures per stage.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {QwenJson} from '../server/ai/qwen-json';
import {ExploreTrainingIntelligence} from '../server/ai/explore-training-intelligence';
import {encodePng} from '../server/instagram/tile-pixels';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {AiService} from '../server/services/ai.service';

/** A real (small) PNG data URL — QwenJson validates image bytes. */
function pngDataUrl(){const w=40,h=30,rgb=new Uint8Array(w*h*3);for(let i=0;i<rgb.length;i+=3){rgb[i]=200;rgb[i+1]=(i/3)%w*5;rgb[i+2]=90;}
 return 'data:image/png;base64,'+encodePng({width:w,height:h,rgb}).toString('base64');}
/** QwenJson with a transport that captures the request body and answers with JSON that fails the schema (no real call). */
function capturing(){
 const bodies:any[]=[];
 const transport=(async(_url:string,init:any)=>{bodies.push(JSON.parse(init.body));
  return new Response(JSON.stringify({choices:[{message:{content:'{}'}}],usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}}),{status:200,headers:{'content-type':'application/json'}});}) as any;
 const ai=new QwenJson({apiKey:'test',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'m',enabled:true},async()=>{},transport);
 return {bodies,intel:new ExploreTrainingIntelligence(ai)};
}
const CAPTIONS=[{index:1,code:'ArtPost001x',caption:'new oil painting on linen'},{index:2,code:'ArtPost002x',caption:'studio sketch'}];
function parts(body:any){
 const content=body.messages[1].content as any[];
 const texts=content.filter(p=>p.type==='text'),images=content.filter(p=>p.type==='image_url');
 return {texts,images,input:JSON.parse(texts[0].text).input};
}

test('analyzeSeed: the grid image only once (image_url); the text keeps username, header, numbered captions — no data URL, no gridImage',async()=>{
 const {bodies,intel}=capturing(),image=pngDataUrl();
 await assert.rejects(intel.analyzeSeed({username:'redhongyi',headerText:'Painter · Shanghai',captions:CAPTIONS,gridImage:image}),(e:any)=>e.code==='invalid_schema');
 const {texts,images,input}=parts(bodies[0]);
 assert.equal(images.length,1);assert.equal(images[0].image_url.url,image);
 assert.equal(texts.length,1);
 assert.ok(!texts[0].text.includes('data:image')&&!texts[0].text.includes(image.slice(30,90)),'no base64 in the text');
 assert.ok(!('gridImage' in input));
 assert.deepEqual(input,{username:'redhongyi',headerText:'Painter · Shanghai',captions:CAPTIONS});
 assert.equal(JSON.stringify(bodies[0]).split(image).length-1,1,'the data URL occurs exactly once in the whole request');
});

test('evaluateCandidate: the grid image only once; the text keeps the style and the account metadata — no data URL, no gridImage',async()=>{
 const {bodies,intel}=capturing(),image=pngDataUrl();
 const style={targetStyle:'hand-painted fine art',criteria:['a','b','c'],language:'English',region:'',keywords:[],hashtags:[]} as any;
 await assert.rejects(intel.evaluateCandidate(style,{username:'feigiap',headerText:'artist',captions:CAPTIONS,gridImage:image}),(e:any)=>e.code==='invalid_schema');
 const {texts,images,input}=parts(bodies[0]);
 assert.equal(images.length,1);assert.equal(images[0].image_url.url,image);
 assert.ok(!texts[0].text.includes('data:image'));
 assert.deepEqual(input.account,{username:'feigiap',headerText:'artist',captions:CAPTIONS});assert.deepEqual(input.style,style);
 assert.equal(JSON.stringify(bodies[0]).split(image).length-1,1);
});

test('usage(runId): totals unchanged; per stage at most 3 latest failures (10 in all) of THIS run with only time, error code and redacted schema issues',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const run=randomUUID(),other=randomUUID();
 const add=(runId:string,stage:string,state:string,tokens:number,error:string|null,issues:any,ageS:number)=>store.query("INSERT INTO ai_calls(id,run_id,stage,model,state,total_tokens,error,schema_issues,created_at) VALUES($1,$2,$3,'m',$4,$5,$6,$7::jsonb,now()-make_interval(secs=>$8))",[randomUUID(),runId,stage,state,tokens,error,JSON.stringify(issues),ageS]);
 await add(run,'explore_training_seed','failed',151109,'invalid_schema',[{code:'invalid_type',path:['postsVisible']},{code:'too_big',path:['hashtags',3]}],100);
 for(let i=0;i<4;i++)await add(run,'explore_training_seed','failed',1000,'timeout',null,90-i);
 await add(run,'explore_training_seed','completed',5000,null,null,50);
 for(let i=0;i<12;i++)await add(run,`stage_${String(i).padStart(2,'0')}`,'failed',10,'invalid_json',null,200+i);// older than the seed failures
 await add(other,'explore_training_seed','failed',7,'http_500',null,10);// another run: never mixed in
 await add(run,'explore_training_tiles','failed',3,'weird code with spaces',[{code:'Bad Code',path:['prompt text here','x']}],1);
 const u=await new AiService(store,null).usage(run) as any[];
 const seed=u.find(r=>r.stage==='explore_training_seed');
 assert.deepEqual({calls:seed.calls,tokens:seed.tokens,failed:seed.failed},{calls:6,tokens:151109+4000+5000,failed:5},'totals unchanged');
 assert.equal(seed.lastFailures.length,3,'at most 3 per stage');
 assert.ok(seed.lastFailures.every((f:any)=>f.error==='timeout'),'the latest three of this stage');
 const all=u.flatMap(r=>r.lastFailures);
 assert.equal(all.length,10,'at most 10 in all (more failures exist)');
 assert.ok(!all.some((f:any)=>f.error==='http_500'),'never another run');
 const tiles=u.find(r=>r.stage==='explore_training_tiles');
 assert.deepEqual(tiles.lastFailures[0].schemaIssues,[{code:'other',path:['[field]','x']}],'stored issues re-checked: no free text');
 assert.equal(tiles.lastFailures[0].error,'other');
 for(const f of all)assert.deepEqual(Object.keys(f).sort(),['at','error','schemaIssues']);
 // the invalid_schema record is reported with its schema-owned fields when it is among the latest of its stage
 await store.query("DELETE FROM ai_calls WHERE error='timeout'");
 const after=(await new AiService(store,null).usage(run) as any[]).find(r=>r.stage==='explore_training_seed');
 assert.deepEqual(after.lastFailures[0].schemaIssues,[{code:'invalid_type',path:['postsVisible']},{code:'too_big',path:['hashtags',3]}]);
 assert.equal(after.lastFailures[0].error,'invalid_schema');
 await d.close();
});
