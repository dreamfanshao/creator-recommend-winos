// docs §11.4: turn administrator labels (ai_feedback) into eval cases under evals/feedback-export/.
// Usage: pnpm skills:export-feedback   (reads the configured database; stop the API first in embedded mode)
import {mkdirSync,writeFileSync} from 'node:fs';
import {config} from '../server/config';
import {Database} from '../server/core/db';

(async()=>{
 const db=new Database(config.dbMode,config.dataDir,config.databaseUrl);await db.init();
 try{
  const rows=await db.query("SELECT f.id,f.stage,f.expected,f.note,f.snapshot,c.evidence FROM ai_feedback f LEFT JOIN creator_cache c ON c.username=f.snapshot->'candidate'->>'username' ORDER BY f.created_at");
  const verify:any[]=[],feed:any[]=[];
  for(const r of rows){
   const cand=r.snapshot.candidate,expected=r.expected==='correct'?cand.verdict:r.expected;
   if(r.stage==='recommendation_filter'&&r.evidence?.items)verify.push({id:'fb-'+r.id.slice(0,8),stage:'recommendation_filter',input:{country:r.snapshot.country,profile:r.snapshot.profile,items:r.evidence.items.map((i:any)=>({kind:i.kind,text:i.text}))},expected:{verdict:expected},note:r.note});
   else feed.push({id:'fb-'+r.id.slice(0,8),stage:'feed_matching',textOnly:true,input:{profile:r.snapshot.profile,caption:cand.caption,coverEvidence:cand.feed_decision?.coverEvidence?.description??null,label:cand.label},expected:{verdict:expected},note:r.note});
  }
  mkdirSync('evals/feedback-export',{recursive:true});
  writeFileSync('evals/feedback-export/creator-verification.json',JSON.stringify(verify,null,1));
  writeFileSync('evals/feedback-export/feed-matching.text.json',JSON.stringify(feed,null,1));
  console.log(`exported ${verify.length} verification cases and ${feed.length} feed text cases. Review, then move good ones into evals/<skill>/.`);
 }finally{await db.close();}
})().catch(e=>{console.error(e?.message??e);process.exitCode=1;});
