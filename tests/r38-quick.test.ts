// R38: search results as their own 'keyword' source through the normal filter; ad facts kept through the whitelist;
// judge told to ignore comments/GIFs/avatars; quick caps are DAILY totals (follows already 5 today → no new follow).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeWhitelist} from '../server/instagram/warmup-driver';
import {normalizeMedia} from '../server/instagram/collectors';
import {VerticalIntelligence} from '../server/ai/warmup-intelligence';
import {balancedQueue,defaultRuleSettings,filterCandidates} from '../server/services/collect-pipeline';
import {QUICK,runQuickSession,type QuickDeps} from '../server/services/quick-session';

test('whitelist keeps the ad FACT of ad_metadata as is_paid_partnership (no ad payload passed on)',()=>{
 const w=nativeWhitelist({code:'Ad1',user:{username:'brand_x'},caption:{text:'buy now'},ad_metadata:{tracking:'SECRET_AD_PAYLOAD'}})!;
 assert.equal(w.is_paid_partnership,true);assert.ok(!JSON.stringify(w).includes('SECRET_AD_PAYLOAD'));
 assert.equal(normalizeMedia(w,'keyword')!.paidPartnership,true);
 assert.equal(nativeWhitelist({code:'Org1',user:{username:'u'},ad_metadata:null})!.is_paid_partnership,false);
});

test('judge instruction: only the main media and the author\'s own caption; comments, GIFs, avatars ignored',async()=>{
 let instruction='';
 const ai={complete:async(a:any)=>{instruction=a.instruction;return {author:'a',captionExcerpt:'x',visualEvidence:'v',visualMatchesTheme:false,captionSupportsTheme:false,verdict:'unknown',confidence:0.5,reason:'r',excludedContent:false,restrictionVisible:false};}};
 await new VerticalIntelligence(ai as any).judge({themeId:'consumer_technology'} as any,{key:'k',author:'a',caption:'x'},'data:image/jpeg;base64,AA');
 assert.match(instruction,/judge ONLY its main media and its author's own caption/);
 assert.match(instruction,/Ignore the comment section, comment authors, comment GIFs\/stickers, avatars/);
});

const kw=(u:string,extra:Partial<any>={})=>({username:u,fullName:'',isVerified:false,following:null,source:'keyword',label:'Keyword search: consumer electronics',mediaCode:u,mediaId:u,mediaType:'reel',caption:'consumer electronics review',coverUrl:'https://x.cdninstagram.com/'+u,likes:null,comments:null,paidPartnership:false,observedAt:'t',...extra}) as any;
test('keyword results go through the normal rules (seed / self / followed / paid excluded) and share the AI quota',async()=>{
 const items=[kw('seed_a'),kw('me_acct'),kw('followed_x',{following:true}),kw('brand_ad',{paidPartnership:true}),kw('creator_ok')];
 const sent:string[]=[];
 const out=await filterCandidates({themeId:'consumer_technology',keywords:[],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any,items,
  {self:'me_acct',seeds:new Set(['seed_a']),following:new Set(),seen:new Set()},defaultRuleSettings(),{
  cover:async c=>'data:'+c.username,sheet:async cards=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))} as any}),
  feed:async(_p,s)=>{sent.push(...s.candidates.map(c=>c.username));return {accepted:[],rejected:[],unknown:s.candidates.map(c=>({username:c.username,reason:'r'}))} as any;}},{requireCaption:false,maxFeedCards:24});
 const by=Object.fromEntries(out.map(o=>[o.candidate.username,o.ruleCode??o.stage]));
 assert.deepEqual(by,{seed_a:'seed',me_acct:'self',followed_x:'following',brand_ad:'paid_partnership',creator_ok:'feed_unknown'});
 // R39: "Keyword search: …" is not a label the real FeedIntelligence schema accepts (it would reject the whole screen):
 // the card stays unknown and is not sent. Quick no longer collects keyword results at all.
 assert.deepEqual(sent,[]);assert.equal(out.find(o=>o.candidate.username==='creator_ok')!.reason,'推荐来源标签不在判图范围，未送判');
 const [q]=balancedQueue([kw('k1'),kw('k2'),{...kw('e1'),source:'explore'},{...kw('f1'),source:'feed'}],3);
 assert.deepEqual(q.map(c=>c.source),['feed','keyword','explore'],'keyword is its own lane after home/reels');
});

test('quick caps are daily totals: 5 follows already today → no follow; likes/saves only what remains of 3/4',async()=>{
 const follows:string[]=[];let topicBudget:any=null;
 const d:QuickDeps={seeds:['s_a','s_b'],viewer:'v',interactionsAuthorised:true,lastLoginAt:0,now:Date.now,rng:()=>0.5,
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{},countFollow:async()=>{},
  dayCounts:async()=>({follows:5,likes:1,saves:0}),
  openSeed:async u=>({status:'ok',url:'',username:u}),watchPosts:async()=>({codes:[]}),dwell:async()=>{},follow:async u=>{follows.push(u);return 'followed';},
  similar:async()=>({state:'ok',usernames:[]}),topic:async b=>{topicBudget=b;return null;},collect:async()=>({}),verify:async()=>({read:0,evaluated:0,skipped:0,accepted:0}),
  event:async()=>{},stopRestricted:async()=>{throw new Error('x');}};
 const r=await runQuickSession(d);
 assert.deepEqual(follows,[]);assert.ok(r.seeds.every(s=>s.follow==='cap_reached'));
 assert.deepEqual(topicBudget,{likes:QUICK.likeMax-1,saves:QUICK.saveMax,minutes:QUICK.topicMinutes});
});
