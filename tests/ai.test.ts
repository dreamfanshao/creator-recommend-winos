import {test} from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {SkillRegistry,parseSkill} from '../server/ai/skills';
import {QwenJson} from '../server/ai/qwen-json';
import {PageRecovery} from '../server/ai/page-recovery';
import {DEFAULT_EXCLUDED_USERNAME_KEYWORDS,webRuleDecision} from '../server/ai/recommendation-rules';
import {captionItems,sheetHtml} from '../server/ai/feed-composite';
import {filterCandidates,dedupeByAuthor} from '../server/services/collect-pipeline';
import {compatibleTopic} from '../server/services/runs.service';
import {runWarmupSession} from '../server/services/warmup-session';
import {STAGES} from '../server/domain/warmup-policy';
import type {CreatorProfile} from '../server/ai/creator-intelligence';
import type {WebCandidate} from '../server/instagram/collectors';
import type {ContentItem,WarmupDriver} from '../server/instagram/warmup-driver';

const profile:CreatorProfile={themeId:'consumer_technology',themeLabel:'消费电子与数码',subtopics:['smartphone_reviews'],styleTraits:[],keywords:['smartphone','tech review'],exclusions:['gambling'],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const cand=(username:string,extra:Partial<WebCandidate>={}):WebCandidate=>({username,fullName:'',isVerified:false,following:false,source:'explore',label:'Suggested Photo',mediaCode:username+'c',mediaId:username+'m',mediaType:'photo',caption:'smartphone review',coverUrl:'https://x.cdninstagram.com/a.jpg',likes:1,comments:0,paidPartnership:false,observedAt:new Date().toISOString(),...extra});

test('skills: frontmatter, unique stage ownership, guidance text with examples and version',()=>{
 const s=parseSkill('feed-matching','---\nname: feed-matching\nversion: 3\nstages: [feed_matching]\n---\nPrefer individual creators.',[{input:{a:1},output:{verdict:'unknown'},note:'logo only'}]);
 assert.equal(s.version,'feed-matching@3');
 const reg=new SkillRegistry();reg.add(s);
 const g=reg.guidance('feed_matching')!;assert.match(g.text,/Prefer individual creators/);assert.match(g.text,/logo only/);assert.equal(g.version,'feed-matching@3');
 assert.equal(reg.guidance('other'),null);
 assert.throws(()=>reg.add(parseSkill('dup','---\nname: dup\nversion: 1\nstages: [feed_matching]\n---\nx')),/claimed by two skills/);
 assert.throws(()=>parseSkill('x','no frontmatter'));
 // The repository skills load and claim every AI stage once.
 const repo=new SkillRegistry('skills');
 for(const stage of ['request_parsing','seed_profile_analysis','feed_matching','recommendation_filter','vertical_keyword_plan','vertical_content_matching','page_recovery'])assert.ok(repo.guidance(stage),stage);
});

test('QwenJson appends skill guidance after the code-owned instruction and records its version',async()=>{
 let sent:any;const calls:any[]=[];
 const transport=(async(_url:any,init:any)=>{sent=JSON.parse(init.body);return new Response(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}),{status:200});}) as typeof fetch;
 const q=new QwenJson({apiKey:'k',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen3.7-flash',enabled:true},async c=>{calls.push(c);},transport,()=>45000,stage=>stage==='s1'?{text:'SKILL BODY',version:'x@2'}:null);
 assert.deepEqual(await q.complete({stage:'s1',instruction:'CORE RULES',input:{},schema:z.object({ok:z.boolean()})}),{ok:true});
 const system=sent.messages[0].content as string;
 assert.ok(system.indexOf('CORE RULES')<system.indexOf('SKILL BODY'));
 assert.equal(calls.at(-1).skillVersion,'x@2');
});

test('page recovery only executes whitelisted labels that are on the page',async()=>{
 const ai=(r:any)=>({complete:async(a:any)=>a.schema.parse(r)}) as any;
 const view={stage:'collect',url:'https://www.instagram.com/',pageKind:'home',dialogs:['Turn on notifications'],buttons:['Turn On','Not Now'],goal:'home feed'};
 assert.equal((await new PageRecovery(ai({action:'click_button',label:'Not Now',reason:'optional'})).decide(view)).label,'Not Now');
 assert.equal((await new PageRecovery(ai({action:'click_button',label:'Turn On',reason:'x'})).decide(view)).action,'stop');
 assert.equal((await new PageRecovery(ai({action:'click_button',label:'Log out',reason:'x'})).decide(view)).action,'stop');
});

test('web rules: self, seeds, seen, followed and paid partnerships before the shared rules',()=>{
 const settings={excludedUsernames:[],excludedUsernameKeywords:DEFAULT_EXCLUDED_USERNAME_KEYWORDS};
 const ctx={self:'me_acc',seeds:new Set(['seed1']),following:new Set<string>(),seen:new Set(['done1'])};
 const card=(username:string,extra:any={})=>({username,recommendationLabel:'Suggested Photo',captionTexts:[],...extra});
 assert.equal((webRuleDecision(card('me_acc'),settings,ctx) as any).code,'self');
 assert.equal((webRuleDecision(card('seed1'),settings,ctx) as any).code,'seed');
 assert.equal((webRuleDecision(card('done1'),settings,ctx) as any).code,'seen');
 assert.equal((webRuleDecision(card('x',{following:true}),settings,ctx) as any).code,'following');
 assert.equal((webRuleDecision(card('y',{paidPartnership:true}),settings,ctx) as any).code,'paid_partnership');
 assert.equal((webRuleDecision(card('instagram'),settings,ctx) as any).code,'blocklisted');
 assert.equal((webRuleDecision(card('gadgetshop'),settings,ctx) as any).code,'brand_keyword');
 assert.equal(webRuleDecision(card('real_creator'),settings,ctx).pass,true);
});

test('composite sheet escapes untrusted text; caption items keep the native shape',()=>{
 const html=sheetHtml([{username:'a_b',label:'Suggested Photo',caption:'<script>alert(1)</script>',coverDataUrl:'data:image/jpeg;base64,AA==',observedAt:''}]);
 assert.doesNotMatch(html,/<script>alert/);assert.match(html,/&lt;script&gt;/);assert.match(html,/default-src 'none'/);
 assert.deepEqual(captionItems('line 1\n\n line   2 '),['line 1','line 2']);
});

test('collection pipeline: rules → covers → 4-card sheets → feed verdicts; people skip to verification',async()=>{
 const items=[cand('alpha'),cand('alpha',{caption:'longer smartphone review caption'}),cand('beta'),cand('shopstore'),cand('gamma',{coverUrl:null}),cand('delta'),cand('eps'),cand('zeta'),cand('people1',{source:'people',coverUrl:null,label:'people'}),cand('nocover')];
 assert.equal(dedupeByAuthor(items).length,9);
 const sheets:number[]=[];
 const out=await filterCandidates(profile,items,{self:'me',seeds:new Set(),following:new Set(),seen:new Set()},{excludedUsernames:[],excludedUsernameKeywords:DEFAULT_EXCLUDED_USERNAME_KEYWORDS},{
  cover:async c=>c.username==='nocover'?null:'data:image/jpeg;base64,AA==',
  sheet:async cards=>{sheets.push(cards.length);return {failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))} as any};},
  feed:async(_p,screen)=>{const names=screen.candidates.map(c=>c.username);const d=(u:string,verdict:any)=>({username:u,verdict,reason:'r',excludedContent:false,authorEvidence:null,coverEvidence:null,captionEvidence:null});
   return {accepted:names.filter(n=>['alpha','delta'].includes(n)).map(n=>d(n,'accepted')),rejected:names.filter(n=>n==='beta').map(n=>d(n,'rejected')),unknown:[]};},
 },{requireCaption:false,maxFeedCards:24});
 const stage=(u:string)=>out.find(o=>o.candidate.username===u)!.stage;
 assert.equal(stage('shopstore'),'rule_rejected');assert.equal(stage('alpha'),'verify_pending');assert.equal(stage('beta'),'feed_rejected');
 assert.equal(stage('gamma'),'verify_pending');assert.equal(stage('people1'),'verify_pending');assert.equal(stage('nocover'),'feed_unknown');
 assert.equal(stage('eps'),'feed_unknown','missing verdict is unknown, never accepted');
 assert.deepEqual(sheets,[4,1]);
 assert.equal(out.find(o=>o.candidate.username==='alpha')!.candidate.caption,'longer smartphone review caption');
});

test('topic compatibility for account reuse: same theme, exclusions never cover each other',()=>{
 assert.equal(compatibleTopic(null,profile),true);
 assert.equal(compatibleTopic({...profile,keywords:['laptop']},profile),true);
 assert.equal(compatibleTopic({...profile,themeId:'gaming'},profile),false);
 assert.equal(compatibleTopic({...profile,exclusions:['smartphone']},profile),false);
});

function fakeDriver(items:ContentItem[],opts:{like?:'liked'|'unconfirmed'}={}){
 let i=-1,opened=0;const likes:string[]=[],follows:string[]=[];
 const d:WarmupDriver&{likes:string[];follows:string[];watched:number[]}={likes,follows,watched:[],
  openSurface:async()=>{opened++;if(i<0)i=0;return true;},current:async()=>items[i]??null,next:async()=>{i++;},
  watch:async s=>{d.watched.push(s);},like:async it=>{likes.push(it.key);return opts.like??'liked';},follow:async it=>{follows.push(it.author);return 'followed';},
  image:async()=>'data:image/jpeg;base64,AA==',guard:async()=>{},remainingMs:()=>10*60_000};
 return d;
}
const items=Array.from({length:12},(_,k)=>({key:'k'+k,author:k%4===0?'same':'author'+k,caption:'smartphone review #'+k,coverUrl:null,surface:'home' as const}));

test('warmup session: ≤3 likes per session, one per author, only matched content, follows within budget',async()=>{
 const driver=fakeDriver(items);let judged=0;
 const brain={judge:async()=>{judged++;return {author:'',captionExcerpt:'',visualEvidence:'',visualMatchesTheme:true,captionSupportsTheme:true,verdict:'matched' as const,confidence:0.9,reason:'r',excludedContent:false,restrictionVisible:false};}};
 const p=await runWarmupSession({profile,plan:null,policy:{...STAGES.light,surfaces:['home']},budget:{minutes:0.02,likes:3,follows:1},driver,brain});
 assert.ok(p.likeAttempts<=3);assert.equal(new Set(driver.likes).size,driver.likes.length);
 assert.ok(driver.follows.length<=1);assert.ok(judged>0);
 assert.ok(driver.watched.every(s=>s>=8&&s<=30));
});

test('warmup session: unconfirmed like stops liking; restriction ends the session; observe stage never calls AI',async()=>{
 const brain={judge:async()=>({author:'',captionExcerpt:'',visualEvidence:'',visualMatchesTheme:true,captionSupportsTheme:true,verdict:'matched' as const,confidence:0.9,reason:'r',excludedContent:false,restrictionVisible:false})};
 const d1=fakeDriver(items,{like:'unconfirmed'});
 const p1=await runWarmupSession({profile,plan:null,policy:{...STAGES.light,surfaces:['home']},budget:{minutes:0.02,likes:3,follows:0},driver:d1,brain});
 assert.equal(d1.likes.length,1);assert.match(p1.likesStopped!,/未确认/);
 const restricted={judge:async()=>({...(await brain.judge()),restrictionVisible:true})};
 const p2=await runWarmupSession({profile,plan:null,policy:{...STAGES.light,surfaces:['home']},budget:{minutes:0.02,likes:3,follows:0},driver:fakeDriver(items),brain:restricted});
 assert.equal(p2.state,'restricted');assert.equal(p2.likeAttempts,0);
 let called=0;const d3=fakeDriver(items);
 await runWarmupSession({profile,plan:null,policy:{...STAGES.observe,surfaces:['home']},budget:{minutes:0.02,likes:0,follows:0},driver:d3,brain:{judge:async()=>{called++;return brain.judge();}}});
 assert.equal(called,0);assert.equal(d3.likes.length,0);
});
