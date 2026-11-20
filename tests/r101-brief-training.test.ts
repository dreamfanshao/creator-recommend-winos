// R101 (user decision 2026-10-24: "导种子博主这种方式训练出来的效果很不好…改为一句话模式，包含风格和国家，后续训练也根据这个去
// 提炼关键词"): one sentence → style card → baseline → keyword / hashtag search (target posts watched, their authors
// checked on their own grid and accepted ones used as seeds) → those seeds → Explore loop with Not interested → one
// measurement (recorded only) → keyword pool refined for the next training of the same sentence. Collection unchanged
// (API, no filter). Page / AI effects faked on a simulated clock; in-memory database. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService,trainingInput} from '../server/services/explore-training.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';
import {refineKeywords,runExploreTraining,trainingSucceeded,TRAIN,type ProfileSnapshot,type SampledTile,type TrainingDeps,type TrainingReport} from '../server/services/explore-training';
import {ExploreTrainingIntelligence,normalizeBrief,styleCardInput,type StyleCard} from '../server/ai/explore-training-intelligence';
import {trainingGivesStyle} from '../server/services/style-evidence';
import {taskInput} from '../server/services/external-tasks.service';

const BRIEF='韩国的猫狗宠物博主，以日常萌宠视频为主，不要宠物店和品牌号';
const CARD:StyleCard={brief:BRIEF,targetStyle:'Korean creators sharing daily life with their own cats and dogs',criteria:['the creator\'s own cat or dog is the main subject','casual daily-life video or photo'],
 exclusions:['pet shops','brands'],language:'Korean',region:'South Korea',keywords:['강아지 일상','고양이 브이로그','반려견','댕댕이'],hashtags:['dogstagram','catsofinstagram']};
const img='data:image/jpeg;base64,x';

function fake(o:{plan?:'full'|'short';minutes?:number;accept?:(u:string)=>boolean;emptyTerm?:string;reinforce?:{seed:string;codes:string[];source:string}}={}){
 let t=1_000_000_000_000;const start=t,minutes=o.minutes??20;
 const log={calls:[] as string[],follows:[] as string[],saves:[] as string[],likes:[] as string[],opened:[] as string[],ni:0,checked:[] as string[],ai:[] as string[]};
 let grid=0;
 const tiles=(p:string,n:number):SampledTile[]=>Array.from({length:n},(_,i)=>({code:`${p}${i}`,image:img,caption:'',author:`au_${p}${i%3}`}));
 const snap=(u:string):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:img,latestPostAt:t,posts:Array.from({length:9},(_,i)=>({index:i+1,code:`${u}_p${i}`,caption:'#dogstagram #korea_pet 오늘도',takenAt:null,pinned:false,hasImage:true,image:img}))});
 const style={targetStyle:CARD.targetStyle,criteria:CARD.criteria,language:CARD.language,region:CARD.region,keywords:CARD.keywords,hashtags:CARD.hashtags};
 const d:TrainingDeps={seeds:[],viewer:'acc_kr',minutes,startedAt:start,deadline:start+minutes*60_000,now:()=>t,rng:()=>0.5,
  plan:o.plan??'full',brief:true,presetStyle:style,reinforce:o.reinforce,finalMeasurements:o.plan==='short'?0:1,finalShot:async()=>img,
  interactionsAuthorised:true,lastLoginAt:start-3600_000,guard:async()=>{if(t>=start+minutes*60_000)throw new Error('deadline');},
  dayCounts:async()=>({follows:0,likes:0,saves:0}),profileReadsLeft:async()=>Number.MAX_SAFE_INTEGER,count:async()=>{},
  measureExplore:async max=>{log.calls.push(`measure:${max}`);t+=20_000;return tiles(`m${log.calls.length}_`,max);},
  openTag:async tag=>{log.calls.push(`tag:${tag}`);return 'tag';},
  openKeyword:async term=>{log.calls.push(`keyword:${term}`);return term===o.emptyTerm?null:'keyword';},
  sampleGrid:async max=>tiles(`g${++grid}_`,max),
  // every 3rd tile is a target; the Explore loop: the rest are clear non-targets
  judgeTiles:async(_s,ts)=>{t+=4000;log.ai.push('judge');return {verdicts:new Map(ts.map((x,i)=>[x.code,{verdict:(x.code.includes('_p')?/_p[0-3]$/.test(x.code):i%3===0)?'target' as const:'non_target' as const,reason:''}])),restricted:false};},
  openTile:async code=>{t+=3000;log.opened.push(code);return {key:code,author:'',caption:'',coverUrl:null,surface:'explore'};},closeTile:async()=>true,
  notInterested:async()=>{log.ni++;return 'confirmed';},
  profile:async u=>{t+=8000;log.calls.push(`profile:${u}`);return snap(u);},
  similar:async()=>{log.calls.push('similar');return {state:'ok',usernames:[]};},keywordAuthors:async()=>{log.calls.push('keywordAuthors');return [];},
  followProfile:async u=>{log.follows.push(u);return 'followed';},
  visitPosts:async(u,codes,visit)=>{for(const c of codes){log.opened.push(c);await visit({key:c,author:u,caption:'',coverUrl:null,surface:'home'});}return {codes};},
  watchMedia:async max=>{const s=Math.min(15,max);t+=s*1000;return {kind:'video',watchedSeconds:s,durationSeconds:15,completed:s>=15,coveredSeconds:s};},
  watch:async s=>{t+=s*1000;},like:async i=>{log.likes.push(i.key);return 'liked';},save:async i=>{log.saves.push(i.key);return 'saved';},lastFailure:()=>null,
  reels:{open:async()=>{log.calls.push('reels');return true;},current:async()=>null,next:async()=>{},back:async()=>{},image:async()=>null},
  judgeItem:async()=>null,
  analyzeSeed:async()=>{log.calls.push('analyzeSeed');return null;},synthesize:async()=>{log.calls.push('synthesize');return null;},
  evaluateCandidate:async(_s,u)=>{log.checked.push(u);t+=5000;const ok=(o.accept??(()=>true))(u);return {criteriaMet:ok,postsVisible:9,matchingPosts:ok?7:2,reason:ok?'pets':'not pets',restrictionVisible:false};},
  clearRecent:async()=>{log.calls.push('clearRecent');return 'cleared';},uiLanguage:async()=>'en',
  stopRestricted:async()=>{throw new Error('restricted');},checkpoint:async()=>{},event:async()=>{}};
 return {d,log};
}

test('full one-sentence training: baseline → search the card\'s keywords (no seed profiling / synthesis) → accepted authors become seeds (followed, their target posts) → Explore loop with Not interested → one measurement',async()=>{
 const {d,log}=fake({accept:u=>u!=='au_g2_0'});
 const r=await runExploreTraining(d);
 assert.deepEqual(r.phases.map(p=>p.name),['baseline','prep','search','seeds','loop','measure']);
 assert.equal(log.calls[0],'measure:24','baseline first, before any search');
 for(const x of ['analyzeSeed','synthesize','similar','keywordAuthors','reels'])assert.ok(!log.calls.includes(x),`${x} not used`);
 assert.ok(log.calls.indexOf('clearRecent')<log.calls.findIndex(c=>c.startsWith('keyword:')),'recent searches cleared before searching');
 assert.equal(log.calls.find(c=>c.startsWith('keyword:')),`keyword:${CARD.keywords[0]}`,'keywords in the card\'s order, as they are (Korean)');
 assert.equal(r.brief,true);assert.equal(r.style?.targetStyle,CARD.targetStyle);assert.equal(r.seedOnly,undefined);
 // search rows: judged tiles, targets, a target post really opened per term
 const first=r.tags[0];
 assert.equal(first.kind,'keyword');assert.equal(first.evaluated,9);assert.equal(first.target,3);assert.equal(first.opened,1);
 // authors of target posts checked on their own grid; ≥ 6 of 9 (brief) accepted; rejected not used
 assert.ok(r.profiling.expandedSeeds.length>=1&&r.profiling.expandedSeeds.length<=TRAIN.brief.seedTarget);
 assert.ok(!r.profiling.expandedSeeds.includes('au_g2_0'));
 assert.ok(r.profiling.expansion.some(x=>x.username==='au_g2_0'&&x.status==='rejected'));
 // the seeds phase follows exactly the accepted authors and opens their judged target posts
 assert.deepEqual(log.follows.filter(u=>r.profiling.expandedSeeds.includes(u)),log.follows);
 assert.ok(r.seedInjection.some(x=>x.status==='visited'&&x.posts>0));
 // Not interested on clear non-targets in the loop (within the per-training cap)
 // R110: no Not interested / save / like caps — every clear non-target of a round gets Not interested
 assert.ok(log.ni>0);assert.equal(log.ni,r.loop.reduce((s,x)=>s+x.notInterested,0));
 assert.equal(r.final.length,1);assert.ok(r.baseline);
 assert.equal(trainingSucceeded(r),true);
 // the keyword pool for the next training: seed caption hashtags repeated ≥ 2 are added
 assert.ok(r.keywordPool);assert.ok(r.keywordPool!.keywords.length>=TRAIN.brief.keepMin);
 assert.ok(r.keywordPool!.hashtags.includes('korea_pet'));assert.ok(r.keywordPool!.added.includes('#korea_pet'));
 assert.match(r.text,/关键词搜索/);
});

test('no author accepted → the search keeps going into the seeds\' share; the training still counts (target posts really watched on the result pages)',async()=>{
 const {d,log}=fake({accept:()=>false});
 const r=await runExploreTraining(d);
 assert.equal(r.profiling.expandedSeeds.length,0);assert.equal(log.follows.length,0);
 assert.ok(r.tags.length>=2,'several terms searched');assert.ok(r.tags.some(x=>x.opened>0));
 assert.equal(trainingSucceeded(r),true);
});

test('short one-sentence training without a history seed: one search of the best keyword, one target post, then Explore',async()=>{
 const {d,log}=fake({plan:'short',minutes:3});
 const r=await runExploreTraining(d);
 assert.deepEqual(r.phases.map(p=>p.name).slice(0,1),['search']);
 assert.equal(log.calls.filter(c=>c.startsWith('keyword:')).length,1);
 assert.equal(r.tags[0].opened,1);assert.equal(r.tags[0].checked,0,'no profile checks in a short session');
 assert.equal(trainingSucceeded(r),true);
});

test('short one-sentence training with a history seed (accepted by an earlier search): that seed\'s post first, no search',async()=>{
 const {d,log}=fake({plan:'short',minutes:3,reinforce:{seed:'au_g1_0',codes:['au_g1_0_p1'],source:'history_post:x'}});
 d.openSeed=async()=>true;
 const r=await runExploreTraining(d);
 assert.equal(r.seedInjection[0]?.username,'au_g1_0');assert.equal(r.seedInjection[0]?.status,'visited');
 assert.ok(!log.calls.some(c=>c.startsWith('keyword:')));
});

test('success rule: a search-only view counts only in the one-sentence mode',()=>{
 const base={state:'completed' as const,plan:'full' as const,style:{} as any,seedInjection:[],loop:[],views:{effective:1} as any,tags:[{term:'a',kind:'keyword' as const,page:'keyword' as const,evaluated:9,target:3,opened:1}]};
 assert.equal(trainingSucceeded({...base,brief:true}),true);
 assert.equal(trainingSucceeded(base),false,'a seed training still needs a seed post');
 assert.equal(trainingSucceeded({...base,brief:true,views:{effective:0} as any}),false);
});

test('keyword refinement: measured precision first, unmeasured after, empty terms dropped (keepMin kept), repeated caption hashtags added',()=>{
 const row=(term:string,evaluated:number,target:number,o:Partial<TrainingReport['tags'][number]>={})=>({term,kind:'keyword' as const,page:'keyword' as const,evaluated,target,opened:0,...o});
 const p=refineKeywords({keywords:['a','b','c','d','e'],hashtags:['x','y']},[row('a',9,1),row('b',9,5),row('c',9,0),row('d',0,0,{page:null})],['#y #new','#new','#once']);
 assert.deepEqual(p.keywords,['b','a','e']);assert.deepEqual(p.dropped.slice(0,2).sort(),['c','d']);
 assert.deepEqual(p.hashtags,['x','y','new']);assert.deepEqual(p.added,['#new']);
 // never fewer than keepMin when everything was empty
 const q=refineKeywords({keywords:['a','b','c','d'],hashtags:[]},[row('a',9,0),row('b',9,0),row('c',9,0),row('d',9,0)],[]);
 assert.equal(q.keywords.length,TRAIN.brief.keepMin);
 // a navigation failure is not "no result"
 const n=refineKeywords({keywords:['a','b','c','d'],hashtags:[]},[row('a',0,0,{page:null,note:'navigation_failed:x'})],[]);
 assert.ok(n.keywords.includes('a'));
});

test('inputs: no seeds = one sentence (request required); one seed refused; the card is validated; the external API accepts request',()=>{
 assert.ok(trainingInput.safeParse({account:{mode:'auto'},request:BRIEF,recommend:{target:5}}).success);
 assert.ok(!trainingInput.safeParse({account:{mode:'auto'},recommend:{target:5}}).success,'no seeds and no sentence');
 assert.ok(!trainingInput.safeParse({account:{mode:'auto'},seeds:['a'],request:BRIEF,recommend:{target:5}}).success,'one seed');
 assert.ok(trainingInput.safeParse({account:{mode:'auto'},seeds:['a','b'],recommend:{target:5}}).success,'seed mode unchanged');
 assert.ok(!trainingInput.safeParse({account:{mode:'auto'},seeds:['a','b'],styleCard:{...CARD,brief:undefined},recommend:{target:5}}).success,'card only without seeds');
 const {brief:_b,...card}=CARD;
 assert.deepEqual(styleCardInput.parse({...card,hashtags:['#dogstagram']}).hashtags,['dogstagram']);
 assert.ok(!styleCardInput.safeParse({...card,hashtags:['강아지']}).success,'hashtags are tag paths (ASCII)');
 assert.ok(!styleCardInput.safeParse({...card,criteria:['only one']}).success);
 assert.ok(taskInput.safeParse({request:BRIEF,target:10}).success);
 assert.ok(!taskInput.safeParse({target:10}).success);
});

test('parseBrief: tolerant parse — # stripped, local-script hashtags dropped, duplicate keywords removed; the sentence kept',async()=>{
 let seen:any=null;
 const ai={complete:async(args:any)=>{seen=args;return args.parseSchema.parse({targetStyle:CARD.targetStyle,criteria:CARD.criteria,exclusions:['pet shops'],language:'Korean',region:'South Korea',
  keywords:['강아지 일상','강아지 일상','#반려견','고양이 브이로그'],hashtags:['#DogStagram','강아지','cats_of_instagram']});}};
 const c=await new ExploreTrainingIntelligence(ai as any).parseBrief(` ${BRIEF} `);
 assert.equal(seen.stage,'explore_training_brief');assert.deepEqual(seen.input,{brief:` ${BRIEF} `});
 assert.deepEqual(c.keywords,['강아지 일상','반려견','고양이 브이로그']);assert.deepEqual(c.hashtags,['dogstagram','cats_of_instagram']);
 assert.equal(c.brief,BRIEF);
 assert.equal(normalizeBrief('  韩国的猫狗   宠物博主 '),normalizeBrief('韩国的猫狗 宠物博主'));
});

test('style evidence: a one-sentence training that only watched search results still gives the account a style',()=>{
 assert.equal(trainingGivesStyle({kind:'full',success:false,actions:{searchOpened:1}}),true);
 assert.equal(trainingGivesStyle({kind:'full',success:false,actions:{}}),false);
});

// ---- service: preview / create / planFor / account selection / enqueued payload ----
const LA='America/Los_Angeles',P='e054527f-365e-47dd-b1e9-31ec9bb708f3';
async function world(o:{match?:'same'|'different'}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),calls:any[]=[];
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'p','socks5',$2,'h','US',$3,'en-US','bound','1.1.1.1',6,true)",[P,store.vault.seal({host:'1.1.1.1',port:1080}),LA]);
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>5000,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:5000,payTypeId:'bal',quantity:qty}),
  submit:async()=>({id:'pay',paymentId:'pay'}),lookup:async()=>({id:'ord',productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),delivery:async()=>'x:pw:JBSWY3DPEHPK3PXP'});
 const duck=new AccountDuckService(store,factory);
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:false,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:5000});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const {brief:_b,...card}=CARD;
 const ai={client:async()=>({complete:async(args:any)=>{calls.push(args);
  if(args.stage==='explore_training_brief')return args.parseSchema.parse(card);
  if(args.stage==='explore_style_match')return {accounts:args.input.accounts.map((a:any)=>({id:a.id,verdict:o.match??'different',category:'pets',reason:'test'}))};
  throw new Error('unexpected stage '+args.stage);}})} as any;
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck,ai);
 return {store,host,svc,calls};
}
type W=Awaited<ReturnType<typeof world>>;
async function account(w:W,name:string){
 const id=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,$2,$3,'purchase','US',$4,'en-US','warming',true,$5,$6,$7)",
  [id,name,w.store.vault.seal({}),LA,P,w.host,'bit-'+name]);
 return id;
}
async function trained(w:W,acc:string,style:Record<string,unknown>,o:{seeds?:string[];success?:boolean;actions?:Record<string,unknown>}={}){
 await w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,actions) VALUES($1,$2,'full',$3,'completed',$4::jsonb,$5::jsonb,$6::jsonb)",
  [randomUUID(),acc,o.success??true,JSON.stringify(o.seeds??[]),JSON.stringify(style),JSON.stringify(o.actions??{})]);
}
const briefStyle=(brief:string,kw=CARD.keywords)=>({targetStyle:CARD.targetStyle,criteria:CARD.criteria,language:'Korean',region:'South Korea',keywords:kw,hashtags:CARD.hashtags,criteriaSupport:[],brief:normalizeBrief(brief),exclusions:[]});

test('planFor: the same sentence (normalised) → short; another sentence or a seed training → full; a seed run never reuses a one-sentence style',async()=>{
 const w=await world();const acc=await account(w,'kr_pets');
 await trained(w,acc,briefStyle(BRIEF),{seeds:['au_1','au_2']});
 assert.equal((await w.svc.planFor(acc,[],`  ${BRIEF}`)).plan,'short');
 assert.equal((await w.svc.planFor(acc,[],'美国的数码测评博主')).plan,'full');
 assert.equal((await w.svc.planFor(acc,['au_1','au_2'])).plan,'full','seed run: the one-sentence training is not reused');
 const rf=await w.svc.reinforceFor(acc,[],null,BRIEF);
 assert.equal(rf,null,'no viewed seed recorded → the short session searches instead');
});

test('preview: the card is made from the sentence (or the operator\'s card is used); a clean account is picked; an account trained on ANOTHER sentence is compared by the AI (with the card\'s country)',async()=>{
 const w=await world({match:'different'});
 const other=await account(w,'us_tech');await trained(w,other,briefStyle('美国的数码测评博主'));
 const clean=await account(w,'fresh');
 const p=await w.svc.preview({request:BRIEF,account:{mode:'auto'},recommend:{target:10}}) as any;
 assert.equal(p.plan.styleCard.region,'South Korea');assert.equal(p.plan.brief,BRIEF);
 assert.equal(p.plan.account.picked.id,clean);
 assert.ok(p.plan.account.other.length===1);
 const match=w.calls.find(c=>c.stage==='explore_style_match');
 assert.equal(match.input.brief,BRIEF);assert.deepEqual(match.input.requested,[]);
 assert.ok(p.consequences.some((x:string)=>x.includes('一句话模式')));
 // the operator's corrected card is used as given (no AI call for the card)
 const before=w.calls.filter(c=>c.stage==='explore_training_brief').length;
 const {brief:_b,...card}=CARD;
 const q=await w.svc.preview({request:BRIEF,styleCard:{...card,keywords:['고양이','강아지','반려동물']},account:{mode:'auto'},recommend:{target:10}}) as any;
 assert.deepEqual(q.plan.styleCard.keywords,['고양이','강아지','반려동물']);
 assert.equal(w.calls.filter(c=>c.stage==='explore_training_brief').length,before);
});

test('enqueued session of a one-sentence run: brief + the newest refined keyword pool of that sentence (any account); short on an account trained on the same sentence',async()=>{
 const w=await world();
 const a=await account(w,'kr_new'),b=await account(w,'kr_old');
 await trained(w,b,briefStyle(BRIEF,['반려견','강아지 일상','고양이']),{actions:{visitedSeeds:[{username:'au_pet',codes:['ABCDEFG']}]}});
 const run=randomUUID();
 const t={styleCard:CARD,minutes:20,proxyId:P,account:{mode:'auto' as const},interactions:true,country:'US',recommend:{target:10,minScore:60,collectMinutes:40,via:'explore' as const,minutes:null}};
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',10,'[]'::jsonb,now()+interval '1 day')",[run,JSON.stringify({mode:'explore',seeds:[],request:BRIEF,training:t})]);
 const [r]=await w.store.query('SELECT * FROM runs WHERE id=$1',[run]);
 await (w.svc as any).enqueueSession(r,t,await w.store.account(a),1);
 const [ja]=await w.store.query("SELECT payload FROM jobs WHERE account_id=$1 AND kind='explore_train'",[a]);
 assert.equal(ja.payload.plan,'full');assert.equal(ja.payload.brief,BRIEF);assert.deepEqual(ja.payload.seeds,[]);
 assert.deepEqual(ja.payload.style.keywords,['반려견','강아지 일상','고양이'],'refined pool of the same sentence');
 assert.equal(ja.payload.style.region,'South Korea');assert.deepEqual(ja.payload.style.exclusions,CARD.exclusions);
 const r2=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',10,'[]'::jsonb,now()+interval '1 day')",[r2,JSON.stringify({mode:'explore',seeds:[],request:BRIEF,training:t})]);
 const [rr]=await w.store.query('SELECT * FROM runs WHERE id=$1',[r2]);
 await (w.svc as any).enqueueSession(rr,t,await w.store.account(b),1);
 const [jb]=await w.store.query("SELECT payload FROM jobs WHERE account_id=$1 AND kind='explore_train'",[b]);
 assert.equal(jb.payload.plan,'short');assert.equal(jb.payload.minutes,TRAIN.shortMinutes);
 assert.deepEqual(jb.payload.reinforce,{seed:'au_pet',codes:['ABCDEFG'],source:jb.payload.reinforce.source});
});
