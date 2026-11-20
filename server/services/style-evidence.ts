/**
 * R85 (user decision 2026-10-22): an account HAS a style only from real contact with the seeds' content.
 * - get-recommendations / training runs (mode explore / explore_training): the run's training report shows a seed post
 *   really viewed (seedInjection visited with posts > 0) or a follow / like / save; a training that failed or was
 *   cancelled while only reading the seeds' profile pages gives no style;
 * - older runs (quick / long …): a session that really ran (warmup, quick, collect, verify, seed_read done or a stage
 *   reached) — those sessions work on the seeds' content;
 * - training records: a successful one, a manual_evidence record, or a failed / cancelled one that interacted or viewed a
 *   seed post.
 * - R101 one-sentence trainings: a target post really watched on a keyword / hashtag result page counts as well
 *   (report tags[].opened > 0, actions.searchOpened > 0).
 * Shared by the account selection and the account list so both say the same.
 */
/** SQL condition on a row of `runs` aliased `run`; `acc` is the SQL expression of the account id (uuid). */
export function styleRunSql(run:string,acc:string){
 return `(CASE WHEN coalesce(${run}.request->>'mode','') IN ('explore','explore_training') THEN EXISTS (
   SELECT 1 FROM training_reports tr WHERE tr.run_id=${run}.id AND tr.account_id=${acc} AND (
    coalesce((tr.report->'interactions'->>'follows')::int,0)+coalesce((tr.report->'interactions'->>'likes')::int,0)+coalesce((tr.report->'interactions'->>'saves')::int,0)>0
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(tr.report->'seedInjection')='array' THEN tr.report->'seedInjection' ELSE '[]'::jsonb END) si WHERE si->>'status'='visited' AND coalesce((si->>'posts')::int,0)>0)
    OR (tr.report->>'brief'='true' AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(tr.report->'tags')='array' THEN tr.report->'tags' ELSE '[]'::jsonb END) tg WHERE coalesce((tg->>'opened')::int,0)>0))))
  ELSE EXISTS (SELECT 1 FROM jobs j WHERE j.run_id=${run}.id AND j.account_id=${acc} AND j.kind IN ('explore_train','warmup','quick','collect','verify','seed_read') AND (j.state='done' OR j.stage IS NOT NULL)) END)`;
}
/** A training record that gives a style (see above). `actions` is account_trainings.actions. */
export function trainingGivesStyle(t:{kind:string;success:boolean;actions?:any}){
 if(t.kind==='manual_evidence'||t.success)return true;
 const a=t.actions??{};const n=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:0;
 return n(a.follows)+n(a.likes)+n(a.saves)>0||n(a.seedsVisited)>0||n(a.searchOpened)>0;
}
