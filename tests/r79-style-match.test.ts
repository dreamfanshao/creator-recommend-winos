// R79 (user decisions 2026-10-22): (1) a same-style account busy in another task → the new run waits for it (no
// purchase) and says so ("同风格账号 X 正在任务 Y 中"); (2) only runs in which the account REALLY ran a session give it a
// style — a run it was only listed in (stopped at the window open) does not; (3) seeds that differ by name are compared
// by content (one AI call, stored seed analyses as evidence, cached; unsure = not the same); (4) the account list shows
// the style from those runs too. In-memory database, fake supplier and fake AI. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {regionsConflict} from '../server/ai/explore-training-intelligence';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {RunsService} from '../server/services/runs.service';
import {AccountsService} from '../server/services/accounts.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3';
const TECH=['mkbhd','ijustine','austinnotduncan','tldtoday','saradietschy'];
const MAKEUP=['jamescharles','desiperkins','patrickta','mikaylajmakeup','jackieaina'];
const BEAUTY_OLD=['roseandben','makeupbynikkilarose','alexandra_anele','katiejanehughes','christendominique'];
const FASHION=['weworewhat','chrisellelim','blaireadiebee','ariellecharnas','songofstyle'];
type Verdict='same'|'different'|'unsure';
async function world(o:{ai?:Verdict|'fail'|null}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),s={submits:0},aiCalls:any[]=[];
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>5000,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:5000,payTypeId:'bal',quantity:qty}),
  submit:async()=>{s.submits++;return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`bought_${s.submits}:pw:JBSWY3DPEHPK3PXP`});
 const duck=new AccountDuckService(store,factory);
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:true,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:5000});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const ai=o.ai===null||o.ai===undefined?undefined:{client:async()=>({complete:async(args:any)=>{aiCalls.push(args);if(o.ai==='fail')throw new Error('provider_error');return {accounts:args.input.accounts.map((a:any)=>({id:a.id,verdict:o.ai,category:'makeup',reason:'test'}))};}})} as any;
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck,ai);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,host,s,svc,runs,aiCalls};
}
type W=Awaited<ReturnType<typeof world>>;
const url=(u:string)=>`https://www.instagram.com/${u}/`;
async function account(w:W,name:string,o:{loggedIn?:boolean;status?:string}={}){
 const id=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,$2,$3,'purchase','US',$4,'en-US',$5,$6,$7,$8,$9)",
  [id,name,w.store.vault.seal({}),LA,o.status??(o.loggedIn===false?'provisioned':'warming'),o.loggedIn!==false,P38,w.host,'bit-'+name]);
 return id;
}
/** A finished run listing the account with these seeds; `session`: the account really ran one there (job done). */
async function pastRun(w:W,acc:string,seeds:string[],o:{mode?:string;session?:'done'|'login_only'|'reached'|'profile_only';state?:string}={}){
 const id=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3,10,$4::jsonb,now()+interval '1 day')",[id,JSON.stringify({mode:o.mode??'explore',seeds:seeds.map(url)}),o.state??'failed',JSON.stringify([acc])]);
 if(o.session==='done')await w.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,payload,started_at,finished_at) VALUES($1,'warmup',$2,$3,'done','{}'::jsonb,now(),now())",[randomUUID(),acc,id]);
 if(o.session==='reached'){// R85: a real contact with the seeds' content — a seed post viewed in that run's training
  const job=randomUUID();
  await w.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,stage,payload,started_at,finished_at) VALUES($1,'explore_train',$2,$3,'failed','body:explore_train','{}'::jsonb,now(),now())",[job,acc,id]);
  await w.store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,$2,$3,'failed',$4::jsonb)",[job,id,acc,JSON.stringify({interactions:{follows:0,likes:0,saves:0},seedInjection:[{username:seeds[0],status:'visited',posts:1}]})]);
 }
 if(o.session==='profile_only'){// R85: the training stopped while only reading the seeds' profile pages
  const job=randomUUID();
  await w.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,stage,payload,started_at,finished_at) VALUES($1,'explore_train',$2,$3,'done','body:explore_train','{}'::jsonb,now(),now())",[job,acc,id]);
  await w.store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,$2,$3,'failed',$4::jsonb)",[job,id,acc,JSON.stringify({state:'failed',interactions:{follows:0,likes:0,saves:0},seedInjection:[],profiling:{seeds:[{username:seeds[0],status:'analysed'}]}})]);
  await w.store.query("INSERT INTO account_trainings(id,account_id,run_id,job_id,kind,success,state,seeds,actions,started_at,finished_at) VALUES($1,$2,$3,$4,'full',false,'failed',$5::jsonb,$6::jsonb,now(),now())",[randomUUID(),acc,id,job,JSON.stringify(seeds),JSON.stringify({follows:0,likes:0,saves:0,seedsVisited:0})]);
 }
 if(o.session==='login_only')await w.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,payload,started_at,finished_at) VALUES($1,'login',$2,$3,'failed','bit_rejected','{}'::jsonb,now(),now())",[randomUUID(),acc,id]);
 return id;
}
const trained=(w:W,acc:string,seeds:string[],style='Tech review and gadget showcase')=>w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed',$3::jsonb,$4::jsonb,now(),now())",[randomUUID(),acc,JSON.stringify(seeds),JSON.stringify({targetStyle:style,criteria:['a','b','c']})]);
const preview=(w:W,seeds:string[],request?:string)=>w.svc.preview({seeds,account:{mode:'auto'},interactions:true,recommend:{target:50},...(request?{request}:{})});
const create=(w:W,seeds:string[],request='')=>w.runs.create({request,target:50,seeds:seeds.map(url)},'ui');

test('a run the account was only listed in (it stopped at the window open, no session) gives no style: the account is clean — first login + full training in the new run, nothing bought',async()=>{
 const w=await world();
 const euc=await account(w,'euc_left',{loggedIn:false});
 await pastRun(w,euc,FASHION,{session:'login_only'});
 const pv=await preview(w,MAKEUP);
 assert.equal(pv.plan.account.picked?.id,euc);assert.equal(pv.plan.account.picked.kind,'clean');assert.match(pv.consequences[0],/尚未登录的账号（先首登，再完整训练）/);
 const r=await create(w,MAKEUP);
 assert.equal(w.s.submits,0);
 assert.equal((await w.store.account(euc)).login_hold,`explore_training:${r.id}`);
 await w.d.close();
 // the same account after a real session in that run: another style (seeds differ, no AI configured)
 const v=await world();
 const euc2=await account(v,'euc_left',{loggedIn:false});
 await pastRun(v,euc2,FASHION,{session:'reached'});
 const pv2=await preview(v,MAKEUP);
 assert.equal(pv2.plan.account.picked,null);assert.equal(pv2.plan.account.skipped.otherStyle,1);
 assert.match(pv2.consequences[0],/1 个账号有其它风格：euc\*\*\* 种子不同；未做 AI 内容比对，只按种子用户名比对/);
 await v.d.close();
});

test('content match: an account warmed on other makeup creators is "similar" when the AI says same (full training, no purchase); "different" / "unsure" / AI failure keep it out; the verdict is cached',async()=>{
 const w=await world({ai:'same'});
 const vib=await account(w,'vib_beauty');
 await pastRun(w,vib,BEAUTY_OLD,{mode:'quick',session:'done',state:'cancelled'});
 const BRIEF='makeup tutorial creators';// R99: a 'same' needs real evidence of the seeds or the requester's brief
 const pv=await preview(w,MAKEUP,BRIEF);
 assert.equal(pv.plan.account.picked?.id,vib);assert.equal(pv.plan.account.picked.kind,'similar');assert.equal(pv.plan.account.picked.plan,'full');
 assert.match(pv.consequences[0],/AI 判断风格内容相同（种子不同，先完整训练）/);
 assert.equal(w.aiCalls.length,1);assert.equal(w.aiCalls[0].stage,'explore_style_match');
 assert.deepEqual(w.aiCalls[0].input.requested.map((x:any)=>x.username),MAKEUP);
 assert.deepEqual(w.aiCalls[0].input.accounts[0].historySeeds.map((x:any)=>x.username),BEAUTY_OLD);
 assert.equal(w.aiCalls[0].input.brief,BRIEF,'the brief goes to the AI');
 const r=await create(w,MAKEUP,BRIEF);
 assert.equal(w.aiCalls.length,1,'cached: no second AI call');
 assert.ok((await w.store.query("SELECT 1 FROM run_events WHERE run_id=$1 AND message LIKE '%被 AI 判断与本任务相同（类别：makeup；理由：test）%'",[r.id])).length,'R99: the verdict is in the timeline');assert.equal(w.s.submits,0);
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[r.id]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);
 await w.d.close();
 for(const verdict of ['different','unsure','fail'] as const){
  const v=await world({ai:verdict});
  const vib2=await account(v,'vib_beauty');
  await pastRun(v,vib2,BEAUTY_OLD,{mode:'quick',session:'done',state:'cancelled'});
  const p=await preview(v,MAKEUP);
  assert.equal(p.plan.account.picked,null,verdict);assert.equal(p.plan.account.skipped.otherStyle,1,verdict);
  assert.match(p.consequences[0],verdict==='different'?/vib\*\*\* 内容不同/:verdict==='unsure'?/vib\*\*\* AI 不确定/:/只按种子用户名比对/,verdict);
  await v.d.close();
 }
});

test('the AI evidence: the seeds\' own stored profile analyses go with the request; a trained account is compared by its trained style',async()=>{
 const w=await world({ai:'different'});
 const thi=await account(w,'thi_tech');await trained(w,thi,TECH);
 await w.store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,NULL,$2,'completed',$3::jsonb)",[randomUUID(),thi,JSON.stringify({profiling:{seeds:[{username:'jamescharles',status:'ok',analysis:{topic:'makeup tutorials',visual:'close-up faces',format:'Reels',language:'English',region:'US'}}]}})]);
 await preview(w,MAKEUP);
 const input=w.aiCalls[0].input;
 assert.deepEqual(input.requested.find((x:any)=>x.username==='jamescharles').analysis.topic,'makeup tutorials');
 assert.equal(input.requested.find((x:any)=>x.username==='desiperkins').analysis,undefined,'no evidence → none invented');
 assert.equal(input.accounts[0].trainedStyle.targetStyle,'Tech review and gadget showcase');assert.deepEqual(input.accounts[0].historySeeds,[]);
 await w.d.close();
});

test('a same-style account busy in another task: the new run waits for it (no purchase, even with capacity and auto-purchase) and says which account and task; once free it is taken (short training)',async()=>{
 const w=await world();
 const thi=await account(w,'thi_tech');await trained(w,thi,TECH);
 const clean=await account(w,'clean_one');// a clean account exists too — still waits for the same-style one
 const busy=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',100,$3::jsonb,now()+interval '1 day')",[busy,JSON.stringify({mode:'explore',seeds:TECH.map(url)}),JSON.stringify([thi])]);
 const pv=await preview(w,TECH);
 assert.equal(pv.plan.account.picked,null);assert.deepEqual(pv.plan.account.busySame,{username:'thi***',runId:busy});
 assert.match(pv.consequences[0],new RegExp(`同风格账号 thi\\*\\*\\* 正在任务 ${busy.slice(0,8)} 中，等它空出来（不买新号）`));
 const r=await create(w,TECH);
 const st=(await w.svc.report(r.id)).run;
 assert.equal(st.state,'acquiring');assert.match(st.message,new RegExp(`同风格账号 thi\\*\\*\\* 正在任务 ${busy.slice(0,8)} 中`));
 assert.equal(w.s.submits,0,'no purchase');assert.equal((await w.store.account(clean)).login_hold,null,'the clean account is not taken');
 await w.store.query("UPDATE runs SET state='cancelled' WHERE id=$1",[busy]);
 await w.store.query("UPDATE runs SET request=jsonb_set(request,'{training,retryAfter}','\"2000-01-01T00:00:00Z\"') WHERE id=$1",[r.id]);
 await w.svc.advance(r.id);
 assert.equal((await w.store.account(thi)).login_hold,`explore_training:${r.id}`);
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[r.id]);
 assert.equal(j.payload.plan,'short');assert.equal(j.payload.minutes,3);
 await w.d.close();
});

test('account list: the style of a run with a real session is shown (mode + "未训练"); a run the account was only listed in shows none',async()=>{
 const w=await world();
 const vib=await account(w,'vib_beauty'),euc=await account(w,'euc_left',{loggedIn:false});
 await pastRun(w,vib,BEAUTY_OLD,{mode:'quick',session:'done',state:'cancelled'});
 await pastRun(w,euc,FASHION,{session:'login_only'});
 const list=await new AccountsService(w.store,null as any,null as any,null as any).list();
 const by=(n:string)=>list.find((a:any)=>a.username===n.slice(0,3)+'***');
 assert.deepEqual(by('vib_beauty').style,{label:'@roseandben @makeupbynikkilarose @alexandra_anele',trained:false,source:'run',runMode:'快速'});
 assert.equal(by('euc_left').style,null);
 await w.d.close();
 assert.ok(vib&&euc);
});

test('R85: a training that failed / was cancelled while only reading the seeds\' profiles gives no style (account selectable for any style, list shows no style); a seed post viewed or a follow / like / save does',async()=>{
 const w=await world();
 const tik=await account(w,'tik_parent'),euc=await account(w,'euc_left');
 await pastRun(w,tik,['biglittlefeelings','drbeckyatgoodinside','busytoddler'],{session:'profile_only'});
 await pastRun(w,euc,FASHION,{session:'profile_only'});await pastRun(w,euc,['biglittlefeelings','drbeckyatgoodinside','busytoddler'],{session:'profile_only'});
 const pv=await preview(w,MAKEUP);
 assert.equal(pv.plan.account.skipped.otherStyle,0,'no style from profile-only runs');assert.ok([tik,euc].includes(pv.plan.account.picked?.id));assert.equal(pv.plan.account.picked.kind,'clean');
 const list=await new AccountsService(w.store,null as any,null as any,null as any).list();
 for(const a of list)assert.equal(a.style,null,a.username);
 await w.d.close();
 // a follow in that run's training, or a failed training record that viewed a seed post → a style again
 const v=await world();
 const acc=await account(v,'tik_parent');
 const id=await pastRun(v,acc,FASHION,{session:'profile_only'});
 await v.store.query("UPDATE training_reports SET report=jsonb_set(report,'{interactions,follows}','1') WHERE run_id=$1",[id]);
 assert.equal((await preview(v,MAKEUP)).plan.account.skipped.otherStyle,1,'a follow → style');
 await v.store.query("UPDATE training_reports SET report=jsonb_set(report,'{interactions,follows}','0') WHERE run_id=$1",[id]);
 assert.equal((await preview(v,MAKEUP)).plan.account.skipped.otherStyle,0);
 await v.store.query("UPDATE account_trainings SET actions=jsonb_set(actions,'{seedsVisited}','1') WHERE account_id=$1",[acc]);
 assert.equal((await preview(v,MAKEUP)).plan.account.skipped.otherStyle,1,'a failed training that viewed a seed post → style');
 await v.d.close();
});

test('R95: regions — Korea vs Hong Kong conflict; the same country written differently, several regions, or an unknown side do not',()=>{
 assert.equal(regionsConflict(['South Korea','South Korea (Seoul, Daegu)'],['Hong Kong']).conflict,true);
 assert.equal(regionsConflict(['South Korea (Seoul)'],['Korea']).conflict,false);
 assert.equal(regionsConflict(['United States (New York), United Kingdom (London)'],['US']).conflict,false);
 assert.equal(regionsConflict(['Hong Kong'],['unknown']).conflict,false);
 assert.equal(regionsConflict([undefined,'Hong Kong'],[]).conflict,false);
 assert.equal(regionsConflict(['Japan'],['United States (Los Angeles)']).conflict,true);
});

test('R95: the AI says "same" but the seeds are from another country than the account\'s style → not the same style (the account is kept out, labelled 国家地区不同); the AI is told region / language',async()=>{
 const w=await world({ai:'same'});
 const KR=['cacao_kr','pocket_kr','baby_kr'],HK=['fullhk','officehk','slashhk'];
 const tik=await account(w,'tik_hk');
 await w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed',$3::jsonb,$4::jsonb,now(),now())",
  [randomUUID(),tik,JSON.stringify(HK),JSON.stringify({targetStyle:'Hong Kong workplace commentary and career advice',criteria:['a','b'],region:'Hong Kong',language:'Traditional Chinese + English'})]);
 await w.store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,NULL,$2,'completed',$3::jsonb)",[randomUUID(),tik,JSON.stringify({profiling:{seeds:KR.map(u=>({username:u,status:'analysed',analysis:{topic:'Korean workplace webtoons',region:'South Korea',language:'Korean'}}))}})]);
 const pv=await preview(w,KR);
 assert.equal(w.aiCalls[0].input.accounts[0].trainedStyle.region,'Hong Kong');assert.equal(w.aiCalls[0].input.accounts[0].trainedStyle.language,'Traditional Chinese + English');
 assert.match(w.aiCalls[0].instruction,/country\/region and language are part of the style/);
 assert.equal(pv.plan.account.picked,null);assert.equal(pv.plan.account.skipped.otherStyle,1);
 assert.match(pv.consequences[0],/tik\*\*\* 国家地区不同/);
 // the same field in the same country is still a match
 const hk2=['hkcareer1','hkcareer2','hkcareer3'];
 await w.store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,NULL,$2,'completed',$3::jsonb)",[randomUUID(),tik,JSON.stringify({profiling:{seeds:hk2.map(u=>({username:u,status:'analysed',analysis:{topic:'HK career tips',region:'Hong Kong'}}))}})]);
 const pv2=await preview(w,hk2);
 assert.equal(pv2.plan.account.picked?.id,tik);assert.equal(pv2.plan.account.picked.kind,'similar');
 await w.d.close();
});

test('R99: seeds without any stored analysis and no brief — an AI "same" is a guess from usernames → unsure (the beauty account is not taken for Korean pet creators)',async()=>{
 const w=await world({ai:'same'});
 const vib=await account(w,'vib_beauty');await trained(w,vib,MAKEUP,'High-energy beauty influencer content');
 const PETS=['1room1cat','zzangjeolmi','arang2o_o','milkyboki','som_vvely'];
 const pv=await preview(w,PETS);
 assert.equal(pv.plan.account.picked,null);assert.equal(pv.plan.account.skipped.otherStyle,1);
 assert.match(pv.consequences[0],/vib\*\*\* AI 不确定/);
 await w.d.close();
});
