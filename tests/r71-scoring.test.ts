// R71 (real 2026-10-21, run 253787af, art style): a salon haircut selfie scored 65 (accepted) from the "personal
// lifestyle" context criterion alone while its own reason said it fails the art criterion; a digital artist listing her
// tablet / software and offering her own brushes was flagged brandOrShop (excluded at 95). Scoring is now anchored on
// the style's core (coreMatch + coreEvidence; 60+ requires core "yes"), flags need their kind / marker and concrete
// exclusion evidence, and a self-contradicting result gets ONE review on the same sheet — the model's numbers are used
// as given or the tile stays not scored; the code never changes a number. These tests drive the real ExploreScoring
// with a scripted model and push its output through the real collection rules and the persisted evidence.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ExploreScoring,type TileScore} from '../server/ai/explore-training-intelligence';
import {runExploreCollect,type CollectDeps,type CollectRow,type ObservedPost} from '../server/services/explore-collect';
import {saveCandidate} from '../server/services/explore-training-job';

const STYLE={targetStyle:'Contemporary creative lifestyle and digital art vlogging that blends professional studio work, brand collaborations, and personal narrative through mixed media visuals.',
 criteria:['Showcases artistic process or final pieces with mixed media visuals.','Integrates personal lifestyle elements such as travel, family moments, or daily routines.','Highlights brand collaborations or cultural products using regional tags.'],
 language:'English + Chinese',region:'unknown',keywords:[],hashtags:[]};
const SHEET='data:image/jpeg;base64,/9j/sheet';
/** A self-consistent model answer for one tile; override what the case needs. */
const raw=(index:number,o:Record<string,unknown>={})=>({index,score:80,reason:'r',imageEvidence:'canvas with paint strokes',captionEvidence:'',criteriaMet:[1],coreMatch:'yes',coreEvidence:'a painting in progress',
 brandOrShop:false,brandOrShopKind:'none',ad:false,adMarker:'none',exclusionEvidence:'',...o});
/** Scripted model: the first call answers `first`; the review call answers `review` (or throws). Every call is recorded. */
function model(first:any[],review?:any[]|Error){
 const calls:any[]=[];
 const ai={complete:async(args:any)=>{calls.push(args);
  if(args.stage==='explore_recommend_score')return {restrictionVisible:false,tiles:first};
  if(review instanceof Error)throw review;
  return {restrictionVisible:false,tiles:review??[]};}} as any;
 return {calls,scoring:new ExploreScoring(ai)};
}
const tilesIn=(n:number)=>Array.from({length:n},(_,i)=>({index:i+1,caption:`caption ${i+1}`,author:`author${i+1}`}));
const post=(code:string,author:string):ObservedPost=>({code,image:'data:image/jpeg;base64,x',caption:`caption ${code}`,author,following:null,paid:false,coverUrl:null,mediaType:'photo'});
/** The real collection rules over scores the real ExploreScoring produced (post i ↔ index i). */
async function collect(scores:TileScore[]){
 const posts=scores.map((_,i)=>post(`c${i+1}`,`author${i+1}`)),rows:CollectRow[]=[];let t=0,round=0;
 const d:CollectDeps={target:50,now:()=>t,end:10*3600_000,guard:async()=>{},acceptedBefore:new Set(),scoredBefore:new Set(),exclude:{self:'me',seeds:new Set(),followed:new Set()},
  sample:async()=>{t+=30_000;return round++===0?posts:[];},
  score:async ps=>{t+=10_000;return {byCode:new Map(ps.map((p,k)=>[p.code,scores[k]])),restricted:false};},
  save:async r=>{rows.push(r);},stopRestricted:async()=>{throw new Error('restricted');}};
 await runExploreCollect(d);
 return (code:string)=>rows.find(r=>r.post.code===code)!;
}

test('the salon-haircut case: 65 with core "no" contradicts itself → ONE review on the same sheet for that index only → the model\'s own 18 is used (first answer kept); the real painting stays 88 → only the painter is accepted',async()=>{
 const {calls,scoring}=model([raw(1,{score:65,coreMatch:'no',coreEvidence:'stylist cutting a client\'s hair in a salon',criteriaMet:[2],imageEvidence:'mirror selfie in a salon'}),raw(2,{score:88})],
  [raw(1,{score:18,coreMatch:'no',coreEvidence:'stylist cutting a client\'s hair in a salon',criteriaMet:[2],imageEvidence:'mirror selfie in a salon'})]);
 const r=await scoring.scoreTiles(STYLE,SHEET,tilesIn(2));
 assert.equal(calls.length,2);
 assert.equal(calls[1].stage,'explore_recommend_review');
 assert.deepEqual(calls[1].images,[{id:'tiles',dataUrl:SHEET}],'the same pixels');
 assert.deepEqual(calls[1].input.tiles.map((t:any)=>t.index),[1],'only the contradictory tile');
 assert.match(calls[1].input.tiles[0].issue,/60\+.*not judged to be the core/);
 assert.equal(r.scores[0].score,18);assert.equal(r.scores[0].reviewed,true);
 assert.deepEqual(r.scores[0].firstPass,{score:65,coreMatch:'no',brandOrShop:false,ad:false,issue:'score_60_plus_without_core_match'});
 assert.equal(r.scores[1].score,88);assert.equal(r.scores[1].reviewed,undefined);
 const by=await collect(r.scores);
 assert.equal(by('c1').verdict,'below_threshold');assert.equal(by('c2').verdict,'accepted');
});

test('the digital-artist case: brandOrShop without a seller kind (tools / own brushes listed) → reviewed → not a shop, 95 → accepted; a flag without exclusion evidence is reviewed too',async()=>{
 for(const flagged of [
  {brandOrShop:true,brandOrShopKind:'none',exclusionEvidence:'Materials used: XPPen tablet, Clip Studio Paint; offers her brushes'},
  {brandOrShop:true,brandOrShopKind:'company_brand',exclusionEvidence:'  '},
 ]){
  const {calls,scoring}=model([raw(1,{score:95,...flagged})],[raw(1,{score:95,coreEvidence:'digital rendering close-up with her process notes'})]);
  const r=await scoring.scoreTiles(STYLE,SHEET,tilesIn(1));
  assert.equal(calls.length,2,JSON.stringify(flagged));
  assert.equal(r.scores[0].score,95);assert.equal(r.scores[0].brandOrShop,false);assert.equal(r.scores[0].firstPass?.brandOrShop,true);
  const by=await collect(r.scores);
  assert.equal(by('c1').verdict,'accepted');
 }
});

test('a real shop and a real ad, consistent with kind / marker and evidence: no review, excluded, and the reason names the kind and the evidence',async()=>{
 const {calls,scoring}=model([raw(1,{score:90,brandOrShop:true,brandOrShopKind:'retail_store',exclusionEvidence:'store banner "Art Supply Outlet — 30% off all brands", price tags on third-party paints'}),
  raw(2,{score:85,ad:true,adMarker:'paid_partnership_label',exclusionEvidence:'"Paid partnership with Acme" label above the post'})]);
 const r=await scoring.scoreTiles(STYLE,SHEET,tilesIn(2));
 assert.equal(calls.length,1,'nothing to review');
 const by=await collect(r.scores);
 assert.equal(by('c1').verdict,'excluded');assert.match(by('c1').reason,/retail_store：store banner/);
 assert.equal(by('c2').verdict,'excluded');assert.match(by('c2').reason,/paid_partnership_label：.*Paid partnership/);
});

test('no silent override: still contradictory after the review, review failed, or the index missing in the review → NOT scored (never accepted, never excluded)',async()=>{
 const bad=raw(1,{score:72,coreMatch:'partial'});
 const cases:[any[]|Error,string][]=[[[raw(1,{score:70,coreMatch:'partial'})],'inconsistent_after_review:score_60_plus_without_core_match'],[new Error('invalid_schema'),'review_unavailable'],[[raw(2)],'review_missing']];
 for(const [review,invalid] of cases){
  const {scoring}=model([bad,raw(2,{score:61})],review);
  const r=await scoring.scoreTiles(STYLE,SHEET,tilesIn(2));
  assert.equal(r.scores[0].score,null,invalid);assert.equal(r.scores[0].invalid,invalid);assert.equal(r.scores[0].firstPass?.score,72);
  assert.equal(r.scores[1].score,61,'the consistent tile is untouched');
  const by=await collect(r.scores);
  assert.equal(by('c1').verdict,'unscored',invalid);assert.equal(by('c2').verdict,'accepted');
 }
});

test('60 is accepted with core "yes" and only ONE of three criteria listed — no majority-criteria veto; several contradictions → still exactly one review call with exactly those indices',async()=>{
 const {calls,scoring}=model([raw(1,{score:60,criteriaMet:[1]})]);
 const r=await scoring.scoreTiles(STYLE,SHEET,tilesIn(1));
 assert.equal(calls.length,1);assert.equal(r.scores[0].score,60);
 assert.equal((await collect(r.scores))('c1').verdict,'accepted');
 const m=model([raw(1,{score:66,coreMatch:'no'}),raw(2),raw(3,{ad:true,adMarker:'none',exclusionEvidence:'x'}),raw(4,{score:75,coreEvidence:''})],[raw(1,{score:10,coreMatch:'no'}),raw(3),raw(4)]);
 await m.scoring.scoreTiles(STYLE,SHEET,tilesIn(4));
 assert.equal(m.calls.length,2);assert.deepEqual(m.calls[1].input.tiles.map((t:any)=>t.index),[1,3,4]);
});

test('persisted evidence carries the core judgement, the exclusion kind / evidence and, after a review, the first answer',async()=>{
 const params:any[][]=[];
 const store={query:async(_sql:string,p:any[])=>{params.push(p);return [];}};
 const {scoring}=model([raw(1,{score:65,coreMatch:'no',coreEvidence:'salon haircut'})],[raw(1,{score:20,coreMatch:'no',coreEvidence:'salon haircut'})]);
 const [s]=(await scoring.scoreTiles(STYLE,SHEET,tilesIn(1))).scores;
 await saveCandidate(store,'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',{post:post('c1','author1'),verdict:'below_threshold',score:s.score,reason:s.reason,evidence:s});
 const ev=JSON.parse(params[0][12]);
 assert.equal(ev.coreMatch,'no');assert.equal(ev.coreEvidence,'salon haircut');assert.equal(ev.reviewed,true);
 assert.deepEqual(ev.firstPass,{score:65,coreMatch:'no',brandOrShop:false,ad:false,issue:'score_60_plus_without_core_match'});
 assert.equal(ev.brandOrShopKind,'none');assert.equal(ev.adMarker,'none');assert.equal(ev.exclusionEvidence,'');
});
