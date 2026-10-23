import {ACCEPT_SCORE,type TileScore} from '../ai/explore-training-intelligence';
import {AppError} from '../core/errors';

/**
 * R64 recommendation collection from the native /explore/ grid only. Every observed post is one real grid tile (its own
 * pixels, captured from its own link) whose author comes from THAT post's own record (same shortcode) — a tile without
 * such a record has no author and is not judged. Authors are deduplicated; the account itself, the run's seeds, accounts
 * it follows, paid/ad posts and AI-flagged brand/shop posts are excluded. Each eligible post gets an AI score 0–100 (≤24
 * per batch); score ≥ 60 accepts its author (60 included, 59 not). No score (AI failure, invalid value, no image) means
 * "not judged" — never a default score, never accepted. Stops at the target, at the time limit, on cancellation /
 * restriction (guard), or when Explore keeps showing nothing new.
 */
export const COLLECT={batchMax:24,idleRounds:3,minScore:ACCEPT_SCORE};

export type ObservedPost={code:string;image:string|null;caption:string;author:string|null;following:boolean|null;paid:boolean;coverUrl:string|null;mediaType:string|null};
export type CollectVerdict='accepted'|'below_threshold'|'unscored'|'excluded'|'surplus';
export type CollectRow={post:ObservedPost;verdict:CollectVerdict;score:number|null;reason:string;evidence:TileScore|null};
export type CollectDeps={
 target:number;minScore?:number;now:()=>number;end:number;guard:()=>Promise<void>;
 /** Authors already accepted for this run (earlier sessions) and codes already scored (never scored twice). */
 acceptedBefore:Set<string>;scoredBefore:Set<string>;
 exclude:{self:string;seeds:Set<string>;followed:Set<string>};
 /** One Explore round: refresh / scroll the grid and return its posts (own pixels + own record). */
 sample:()=>Promise<ObservedPost[]>;
 /** ≤ COLLECT.batchMax posts with image and author → per code its score row; null = the judgement failed. */
 score:(posts:ObservedPost[])=>Promise<{byCode:Map<string,TileScore>;restricted:boolean}|null>;
 save:(row:CollectRow)=>Promise<void>;
 stopRestricted:(reason:string)=>Promise<never>;
 progress?:(r:CollectReport)=>Promise<void>;
 /** R74 review: the job's own cheap cancellation flag (cancel / lease lost) — checked after every await, before writes. */
 cancelled?:()=>Promise<boolean>;
};
export type CollectReport={rounds:number;postsSeen:number;scored:number;accepted:number;acceptedTotal:number;belowThreshold:number;batches:number;
 unscored:{noAuthor:number;noImage:number;aiFailed:number;invalidScore:number};excluded:{self:number;seed:number;followed:number;ad:number;brand:number;duplicate:number};
 stopReason:string;reached:boolean};

export async function runExploreCollect(d:CollectDeps):Promise<CollectReport>{
 const min=d.minScore??COLLECT.minScore,accepted=new Set([...d.acceptedBefore].map(a=>a.toLowerCase())),seen=new Set(d.scoredBefore);
 const self=d.exclude.self.toLowerCase();
 const r:CollectReport={rounds:0,postsSeen:0,scored:0,accepted:0,acceptedTotal:accepted.size,belowThreshold:0,batches:0,
  unscored:{noAuthor:0,noImage:0,aiFailed:0,invalidScore:0},excluded:{self:0,seed:0,followed:0,ad:0,brand:0,duplicate:0},stopReason:'',reached:accepted.size>=d.target};
 const done=()=>accepted.size>=d.target;
 // R74 review: a job cancelled (or whose lease was reaped) while a sample or an AI score was pending must not save rows or
 // announce progress afterwards — the flag is checked right after those awaits, before any write.
 const stopIfCancelled=async()=>{if(await d.cancelled?.())throw new AppError('cancelled','任务已取消',409);};
 // R74 review: every write (accepted, below threshold, excluded, unscored, surplus) checks the flag immediately before —
 // a cancellation arriving while an earlier row of the batch was being saved stops the remaining rows.
 const save=async(row:CollectRow)=>{await stopIfCancelled();await d.save(row);};
 let idle=0;
 // R82 (real 2026-10-22, runs facf10db / 23732671: the last batch's AI score / post read ran past the window and the whole
 // session was reported as failed "session_deadline"): reaching the end of the collection window while a step is still
 // running is the normal end of this session's collection — everything saved so far stays; the run continues later.
 try{
 while(!done()){
  if(d.now()>=d.end){r.stopReason='采集时间用完';break;}
  await d.guard();
  const posts=await d.sample();r.rounds++;
  await stopIfCancelled();
  const fresh=posts.filter(p=>!seen.has(p.code));
  for(const p of fresh)seen.add(p.code);
  r.postsSeen+=fresh.length;
  if(!fresh.length){if(++idle>=COLLECT.idleRounds){r.stopReason=`连续 ${idle} 轮 Explore 没有新的帖子`;break;}continue;}
  idle=0;
  const eligible:ObservedPost[]=[];
  for(const p of fresh){
   const a=p.author?.toLowerCase()??null;
   const skip=(verdict:CollectVerdict,reason:string)=>save({post:p,verdict,score:null,reason,evidence:null});
   if(!a){r.unscored.noAuthor++;await skip('unscored','无法从该帖自己的记录确认作者，未判断');continue;}
   if(a===self){r.excluded.self++;continue;}
   if(d.exclude.seeds.has(a)){r.excluded.seed++;continue;}
   if(p.following===true||d.exclude.followed.has(a)){r.excluded.followed++;await skip('excluded','已关注的账号，不作为推荐');continue;}
   if(p.paid){r.excluded.ad++;await skip('excluded','付费合作/广告帖');continue;}
   if(accepted.has(a)||eligible.some(e=>e.author!.toLowerCase()===a)){r.excluded.duplicate++;continue;}
   if(!p.image){r.unscored.noImage++;await skip('unscored','帖子封面截图缺失，未判断');continue;}
   eligible.push(p);
  }
  for(let i=0;i<eligible.length&&!done();i+=COLLECT.batchMax){
   if(d.now()>=d.end)break;
   await d.guard();
   const batch=eligible.slice(i,i+COLLECT.batchMax);r.batches++;
   const s=await d.score(batch);
   await stopIfCancelled();
   if(s?.restricted)await d.stopRestricted('判图画面出现限制或验证提示');
   for(const p of batch){
    const a=p.author!.toLowerCase(),t=s?.byCode.get(p.code)??null;
    if(!s||!t){r.unscored.aiFailed++;await save({post:p,verdict:'unscored',score:null,reason:'AI 判分未完成，未判断',evidence:null});continue;}
    if(t.score===null){r.unscored.invalidScore++;await save({post:p,verdict:'unscored',score:null,reason:`没有有效的 0–100 分（${t.invalid??'invalid'}），未判断`,evidence:t});continue;}
    r.scored++;
    if(t.ad||t.brandOrShop){
     // R71: the reason names the kind / marker and the concrete evidence the model gave for it.
     const why=t.exclusionEvidence?.trim()?`（${t.ad?t.adMarker??'ad':t.brandOrShopKind??'brand'}：${t.exclusionEvidence.trim().slice(0,160)}）`:'';
     t.ad?r.excluded.ad++:r.excluded.brand++;await save({post:p,verdict:'excluded',score:t.score,reason:(t.ad?'AI 判定为广告/赞助帖':'AI 判定为品牌/店铺账号的帖子')+why,evidence:t});continue;}
    if(t.score<min){r.belowThreshold++;await save({post:p,verdict:'below_threshold',score:t.score,reason:t.reason,evidence:t});continue;}
    if(!t.imageEvidence.trim()){r.unscored.invalidScore++;await save({post:p,verdict:'unscored',score:t.score,reason:'有分数但没有图片证据，未收录',evidence:t});continue;}
    if(accepted.has(a)){r.excluded.duplicate++;continue;}
    if(done()){await save({post:p,verdict:'surplus',score:t.score,reason:`达分（${t.score}），但已达到目标数，未收录`,evidence:t});continue;}
    accepted.add(a);r.accepted++;
    await save({post:p,verdict:'accepted',score:t.score,reason:t.reason,evidence:t});
   }
   r.acceptedTotal=accepted.size;
   await stopIfCancelled();
   await d.progress?.(r);
  }
 }
 }catch(e){if(e instanceof AppError&&e.code==='session_deadline')r.stopReason='采集时间用完';else throw e;}
 r.acceptedTotal=accepted.size;r.reached=done();
 if(r.reached)r.stopReason=`已收录 ${accepted.size} 位达分博主（目标 ${d.target}）`;
 else if(!r.stopReason)r.stopReason='采集结束';
 return r;
}
