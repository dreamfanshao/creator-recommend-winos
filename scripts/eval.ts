// Skill evaluation (docs §11.3). Usage: pnpm eval [skill-dir] [--dry]
// Runs every evals/<dir>/*.json case through the same code path as production (QwenJson + SkillRegistry),
// prints accuracy / per-verdict precision-recall and writes evals/reports/<time>-<dir>.json (no images).
import {mkdirSync,readdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {config} from '../server/config';
import {QwenJson} from '../server/ai/qwen-json';
import {SkillRegistry} from '../server/ai/skills';
import {CreatorIntelligence,creatorThemes,type CreatorProfile} from '../server/ai/creator-intelligence';
import {evidenceFor} from '../server/ai/profile-evidence';

type Case={id:string;stage:string;input:any;expected:Record<string,unknown>};
const dry=process.argv.includes('--dry'),only=process.argv.slice(2).find(a=>!a.startsWith('--'));
const dirs=readdirSync('evals',{withFileTypes:true}).filter(d=>d.isDirectory()&&!['reports','feedback-export'].includes(d.name)&&(!only||d.name===only)).map(d=>d.name);
const profileOf=(p:any):CreatorProfile=>({themeId:p.themeId,themeLabel:(creatorThemes as any)[p.themeId]??p.themeId,subtopics:p.subtopics??[],styleTraits:[],keywords:p.keywords??[],exclusions:p.exclusions??[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'});

async function runCase(ci:CreatorIntelligence,c:Case):Promise<Record<string,unknown>>{
 if(c.stage==='request_parsing'){const r=await ci.parseRequest(c.input.request);return {themeId:r.profile?.themeId??null,country:r.country??null,target:r.target??null};}
 if(c.stage==='recommendation_filter'){
  const username='eval_'+c.id.replace(/[^a-z0-9]/gi,'').toLowerCase();
  const ev=evidenceFor(username,`https://www.instagram.com/${username}/`,c.input.items,'public_profile_text');
  const b=await ci.filterCandidates(profileOf(c.input.profile),[ev],{country:c.input.country});
  const verdict=b.accepted.length?'accepted':b.rejected.length?'rejected':'unknown';return {verdict};
 }
 throw new Error('unsupported stage '+c.stage);
}

(async()=>{
 const skills=new SkillRegistry(config.skillsDir);
 for(const dir of dirs){
  const cases:Case[]=readdirSync(join('evals',dir)).filter(f=>f.endsWith('.json')).flatMap(f=>JSON.parse(readFileSync(join('evals',dir,f),'utf8')));
  for(const c of cases)if(!c.id||!c.stage||!c.expected)throw new Error(`${dir}: invalid case ${JSON.stringify(c).slice(0,80)}`);
  if(dry){console.log(`${dir}: ${cases.length} cases valid`);continue;}
  if(!config.qwen.apiKey)throw new Error('QWEN_API_KEY is required for pnpm eval (use --dry to validate files only)');
  let tokens=0;const ai=new QwenJson(config.qwen,async call=>{tokens+=call.totalTokens??0;},fetch,()=>45000,skills.guidance);
  const ci=new CreatorIntelligence(ai);const rows:{id:string;expected:any;got:any;pass:boolean;error?:string}[]=[];
  for(const c of cases){
   try{const got=await runCase(ci,c);const pass=Object.entries(c.expected).every(([k,v])=>got[k]===v);rows.push({id:c.id,expected:c.expected,got,pass});}
   catch(e:any){rows.push({id:c.id,expected:c.expected,got:null,pass:false,error:e?.code??e?.message});}
  }
  const verdicts=['accepted','rejected','unknown'],pr=Object.fromEntries(verdicts.map(v=>{
   const tp=rows.filter(r=>r.got?.verdict===v&&r.expected.verdict===v).length,fp=rows.filter(r=>r.got?.verdict===v&&r.expected.verdict!==v).length,fn=rows.filter(r=>r.got?.verdict!==v&&r.expected.verdict===v).length;
   return [v,{precision:tp+fp?tp/(tp+fp):null,recall:tp+fn?tp/(tp+fn):null}];}));
  const report={dir,skill:skills.list(),at:new Date().toISOString(),model:config.qwen.model,cases:rows.length,accuracy:rows.filter(r=>r.pass).length/Math.max(1,rows.length),tokens,byVerdict:pr,rows};
  if(!existsSync('evals/reports'))mkdirSync('evals/reports',{recursive:true});
  const file=join('evals/reports',`${report.at.replace(/[:.]/g,'-')}-${dir}.json`);writeFileSync(file,JSON.stringify(report,null,1));
  console.log(`${dir}: accuracy ${(report.accuracy*100).toFixed(1)}% (${rows.filter(r=>r.pass).length}/${rows.length}), tokens ${tokens} → ${file}`);
  for(const r of rows.filter(r=>!r.pass))console.log(`  ✗ ${r.id}: expected ${JSON.stringify(r.expected)} got ${JSON.stringify(r.got)}${r.error?' '+r.error:''}`);
 }
})().catch(e=>{console.error(e?.message??e);process.exitCode=1;});
