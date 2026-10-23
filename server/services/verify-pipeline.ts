import type {ProfileEvidence} from '../ai/profile-evidence';
import type {CandidateBatch,CandidateDecision} from '../ai/creator-intelligence';

/**
 * Profile verification queue (R33, 2026-10-19). Candidates whose cover already passed the feed judgement come first,
 * then other covered candidates, then people-list rows (no cover). Order only — no source is dropped and no acceptance
 * rule changes. $1 = run id, $2 = pool size.
 */
export const VERIFY_QUEUE_SQL=`SELECT id,username FROM candidates WHERE run_id=$1 AND stage='verify_pending'
 ORDER BY CASE WHEN feed_decision->>'verdict'='accepted' THEN 0 WHEN source<>'people' THEN 1 ELSE 2 END, created_at, id LIMIT $2`;

/**
 * R39 quick round: the same priority, restricted to this round's own sources (quick: 'explore' only) and to rows
 * inserted or re-judged in this round (updated_at ≥ round start). Older rows of other sources stay as history.
 */
export const VERIFY_QUEUE_ROUND_SQL=`SELECT id,username FROM candidates WHERE run_id=$1 AND stage='verify_pending' AND source=ANY($3::text[]) AND updated_at>=$4
 ORDER BY CASE WHEN feed_decision->>'verdict'='accepted' THEN 0 WHEN source<>'people' THEN 1 ELSE 2 END, created_at, id LIMIT $2`;
/** Accepted rows of the same round scope (sources + updated_at ≥ round start). */
export const ACCEPTED_ROUND_SQL="SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND verdict='accepted' AND source=ANY($2::text[]) AND updated_at>=$3";

export type VerifyRow={id:string;username:string};
export type VerifyRead={status:string;reason:string|null;evidence:ProfileEvidence|null;followers:number|null};
export type VerifyDeps={
 /** Accepted results still needed for the run (target − accepted so far); re-read before every batch. */
 remaining:()=>Promise<number>;
 /** Fresh cached read for this row, or null when a real profile read is needed. Cached reads cost no quota. */
 cached:(row:VerifyRow)=>Promise<VerifyRead|null>;
 /** One real profile read (spacing, cache write and the immediate quota count happen inside). Errors propagate. */
 read:(row:VerifyRow,index:number)=>Promise<VerifyRead>;
 /** Existing strict creator/topic/country judgement of one small batch. */
 judge:(evidence:ProfileEvidence[])=>Promise<CandidateBatch>;
 markUnreadable:(row:VerifyRow,reason:string)=>Promise<void>;
 markVerdict:(row:VerifyRow,verdict:'accepted'|'rejected'|'unknown',decision:CandidateDecision,followers:number|null)=>Promise<void>;
 /** Session time left for one more profile. */
 timeLeft:()=>boolean;
};
export const VERIFY_BATCH=3;

/**
 * Read and judge in small batches (≤ min(3, still-needed)); stop as soon as the run's target is met, the real-read
 * budget is spent or time runs out. Rows not judged in this call stay verify_pending. Restrictions/cancellation thrown
 * by `read` propagate; reads already done were counted by `read` itself.
 */
export async function runVerification(rows:VerifyRow[],readBudget:number,deps:VerifyDeps){
 let i=0,reads=0,evaluated=0,skipped=0,accepted=0,stop=false;
 while(i<rows.length&&!stop){
  const need=await deps.remaining();if(need<=0)break;
  const size=Math.min(VERIFY_BATCH,need),batch:{row:VerifyRow;ev:ProfileEvidence;followers:number|null}[]=[];
  while(batch.length<size&&i<rows.length){
   if(!deps.timeLeft()){stop=true;break;}
   const row=rows[i];
   let r=await deps.cached(row);
   if(!r){
    if(reads>=readBudget){stop=true;break;}
    r=await deps.read(row,reads);reads++;
   }
   i++;
   if(r.status==='ok'&&r.evidence)batch.push({row,ev:r.evidence,followers:r.followers});
   else{await deps.markUnreadable(row,r.reason??'profile_unavailable');skipped++;}
  }
  if(!batch.length)continue;
  const result=await deps.judge(batch.map(b=>b.ev));evaluated+=batch.length;
  const byName=new Map(batch.map(b=>[b.row.username,b]));
  for(const verdict of ['accepted','rejected','unknown'] as const)for(const d of result[verdict]){
   const b=byName.get(d.username);if(!b)continue;byName.delete(d.username);
   if(verdict==='accepted')accepted++;
   await deps.markVerdict(b.row,verdict,d,b.followers);
  }
  // A row the judge did not answer stays verify_pending (nothing is forced).
 }
 return {read:reads,evaluated,skipped,accepted};
}
