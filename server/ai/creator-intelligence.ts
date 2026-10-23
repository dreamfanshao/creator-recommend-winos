import {z} from 'zod';
import {BadRequestException} from '@nestjs/common';
import {QwenJson} from './qwen-json';
import type {ProfileEvidence} from './profile-evidence';

export const creatorThemes={consumer_technology:'消费电子与数码',software_ai:'软件与人工智能',beauty_skincare:'美妆护肤',fashion_style:'时尚穿搭',fitness_sport:'健身运动',food_cooking:'美食烹饪',travel_places:'旅行目的地',home_design:'家居设计',art_photography:'艺术摄影',parenting_family:'育儿家庭',pets_animals:'宠物动物',cars_mobility:'汽车出行',business_finance:'商业财经',education_science:'教育科普',gaming:'游戏',music_performance:'音乐表演',entertainment_comedy:'娱乐喜剧',lifestyle_daily:'日常生活',outdoor_nature:'户外自然',health_wellness:'健康生活'} as const;
export type CreatorThemeId=keyof typeof creatorThemes;
const theme=z.enum(Object.keys(creatorThemes) as [CreatorThemeId,...CreatorThemeId[]]);
const phrases=z.array(z.string().trim().min(1).max(80)).max(16),keywords=z.array(z.string().trim().min(1).max(60)).max(30),refs=z.array(z.string().min(1).max(80)).max(24);
export const creatorSubtopics=['smartphone_reviews','computer_reviews','camera_reviews','audio_reviews','gadget_reviews','software_tutorials','ai_tools','skincare_routines','makeup_tutorials','fashion_outfits','streetwear','strength_training','running','yoga','recipes','restaurants','baking','travel_guides','hotels','interior_design','home_organization','photography_tutorials','visual_art','parenting_tips','pet_care','car_reviews','personal_finance','business_education','science_education','gaming_reviews','music_creation','comedy','daily_life','hiking','wellness','product_reviews','tutorials','product_sales','personal_diary'] as const;
/** Subtopics are descriptive tags, not evidence: drop codes the model invented instead of failing the whole response. */
const knownSubtopics=new Set<string>(creatorSubtopics);
const tags=z.preprocess(v=>Array.isArray(v)?v.filter(x=>typeof x!=='string'||knownSubtopics.has(x)):v,z.array(z.enum(creatorSubtopics)).max(10));
const country=z.string().regex(/^[A-Z]{2}$/).nullable();
export type CreatorProfile={themeId:CreatorThemeId;themeLabel:string;subtopics:string[];styleTraits:string[];keywords:string[];exclusions:string[];supportingUsernames:string[];rejectedUsernames:string[];evidenceRefs:string[];evidenceScope:'text_only'};
export type SeedSample={username:string;themeId:CreatorThemeId|null;subtopics:string[];styleTraits:string[];keywords:string[];exclusions:string[];evidenceRefs:string[];confidence:'supported'|'insufficient';reason:string};
const sampleSchema=z.object({username:z.string().regex(/^[a-zA-Z0-9._]{1,30}$/),themeId:theme.nullable(),subtopics:tags,styleTraits:phrases,keywords,exclusions:phrases,evidenceRefs:refs,confidence:z.enum(['supported','insufficient']),reason:z.string().max(400)}).strict();
const parseSchema=z.object({country,target:z.number().int().min(1).max(500).nullable(),themeId:theme.nullable(),subtopics:tags,styleTraits:phrases,keywords,exclusions:phrases,needsClarification:z.array(z.string().max(300)).max(8)}).strict();
export type CandidateDecision={username:string;verdict:'accepted'|'rejected'|'unknown';reason:string;evidenceRefs:string[];countryVerified:boolean;country:string|null};
const candidateSchema=z.object({username:z.string().regex(/^[a-zA-Z0-9._]{1,30}$/),verdict:z.enum(['accepted','rejected','unknown']),reason:z.string().max(400),evidenceRefs:refs,country,countryEvidenceRefs:refs}).strict();
export type CandidateBatch={accepted:CandidateDecision[];rejected:CandidateDecision[];unknown:CandidateDecision[]};
const countryTerms:Record<string,string[]>={US:['united states','usa','u.s.a.','美国','美國'],GB:['united kingdom','uk','英国','英國'],CA:['canada','加拿大'],AU:['australia','澳大利亚','澳洲'],DE:['germany','deutschland','德国','德國'],FR:['france','法国','法國'],JP:['japan','日本'],KR:['south korea','韩国','韓國'],HK:['hong kong','香港'],SG:['singapore','新加坡'],TH:['thailand','泰国','泰國'],IN:['india','印度'],BR:['brazil','巴西'],MX:['mexico','méxico','墨西哥'],ES:['spain','españa','西班牙'],IT:['italy','italia','意大利'],NL:['netherlands','荷兰'],PH:['philippines','菲律宾'],ID:['indonesia','印度尼西亚','印尼'],MY:['malaysia','马来西亚'],VN:['vietnam','viet nam','越南'],AE:['united arab emirates','uae','阿联酋'],TW:['taiwan','台湾']};
function unique(values:string[]){return [...new Set(values.map(x=>x.trim()).filter(Boolean))];}
// Generic Instagram category labels are identities, not shared content topics.
// Filter before counting common terms so a repeated label cannot hide real topics.
const genericCreatorLabels=new Set(['creator','digital creator','content creator','reel creator','reels creator','video creator','youtuber','tech youtuber','tech nerd','influencer','blogger','father','husband','stay in the know','数字创作者','内容创作者','博主']);
function contentKeywords(values:string[]){return values.filter(value=>!genericCreatorLabels.has(value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()));}
function evidenceMap(evidence:ProfileEvidence[]){const map=new Map<string,ProfileEvidence>();for(const row of evidence){const key=row.username.toLowerCase();if(!map.has(key))map.set(key,row);}return map;}
function referencesExist(ids:string[],evidence:ProfileEvidence){const own=new Set(evidence.items.map(x=>x.id));return ids.length>0&&ids.every(id=>own.has(id));}
function common(values:string[][]){const counts=new Map<string,number>();for(const list of values)for(const value of unique(list))counts.set(value,(counts.get(value)??0)+1);const threshold=Math.max(2,Math.ceil(values.length/2));return [...counts].filter(([,n])=>n>=threshold).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([s])=>s);}
function publicInput(evidence:ProfileEvidence[]){return evidence.map(p=>({username:p.username,scope:p.evidenceScope,items:p.items.map(i=>({id:i.id,kind:i.kind,text:i.text.slice(0,1800)}))}));}
function explicitCountry(code:string,ids:string[],evidence:ProfileEvidence){
 if(!referencesExist(ids,evidence))return false;
 const texts=evidence.items.filter(i=>ids.includes(i.id)).map(i=>i.text.toLowerCase()),terms=countryTerms[code];if(!terms)return false;
 return texts.some(text=>terms.some(term=>/^[a-z. ]+$/.test(term)?new RegExp(`(?:^|[^a-z])${term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?:$|[^a-z])`,'i').test(text):text.includes(term)));
}
const taxonomyInstruction='Use exactly one principal content theme from the supplied taxonomy, or null when insufficient. Subtopics must use only these stable codes: '+creatorSubtopics.join(', ')+'. Preserve narrower details that lack a code in keywords.';
const seedEvidenceInstruction='Classify the actual supplied biography/captions, not the username, popularity or external knowledge. Style traits describe evidenced writing/content presentation only. Evidence is text-only: do not infer colors, composition, photography style or visual aesthetics. Each supported classification needs evidenceRefs belonging to that same profile. Accounts may legitimately be different; never force agreement. Exclusions must be explicit content boundaries in the evidence, not guessed preferences.';

export class CreatorIntelligence {
 constructor(private ai:Pick<QwenJson,'complete'>){}
 async analyzeSeeds(evidence:ProfileEvidence[]):Promise<{valid:boolean;reason?:string;profile?:CreatorProfile;samples:SeedSample[]}>{
  const supplied=[...evidenceMap(evidence).values()].slice(0,10);
  if(supplied.length<2)return {valid:false,reason:'可读取且有证据的主页不足 2 个，无法提取共同风格',samples:[]};
  const result=await this.ai.complete({stage:'seed_profile_analysis',instruction:taxonomyInstruction+' '+seedEvidenceInstruction+' Return JSON {"samples":[{"username":"...","themeId":null,"subtopics":[],"styleTraits":[],"keywords":[],"exclusions":[],"evidenceRefs":[],"confidence":"supported"|"insufficient","reason":"..."}]}. Include exactly one result for each supplied profile. Use short searchable keywords, derived only from evidence.',input:{taxonomy:creatorThemes,profiles:publicInput(supplied)},schema:z.object({samples:z.array(sampleSchema).min(2).max(10)}).strict(),maxTokens:5000});
  const byUser=evidenceMap(supplied),seen=new Set<string>(),samples:SeedSample[]=[];
  for(const sample of result.samples){const username=sample.username.toLowerCase(),source=byUser.get(username);if(!source||seen.has(username))throw new BadRequestException('AI 样本响应不匹配，未采用风格结果');seen.add(username);if(sample.confidence==='supported'&&(!sample.themeId||!referencesExist(sample.evidenceRefs,source)))throw new BadRequestException('AI 风格缺少对应主页证据，未采用结果');samples.push({...sample,username});}
  if(seen.size!==supplied.length)throw new BadRequestException('AI 样本响应不完整，未采用风格结果');
  const groups=new Map<CreatorThemeId,SeedSample[]>();for(const sample of samples)if(sample.confidence==='supported'&&sample.themeId){const group=groups.get(sample.themeId)??[];group.push(sample);groups.set(sample.themeId,group);}
  const ranked=[...groups].sort((a,b)=>b[1].length-a[1].length),winner=ranked[0];
  if(!winner||winner[1].length<2)return {valid:false,reason:'主页没有至少 2 个证据充分的共同主题，请更换样本',samples};
  if(ranked[1]?.[1].length===winner[1].length)return {valid:false,reason:'出现支持数量相同的不同风格，请调整样本后重试',samples};
  const [themeId,matching]=winner,supportingUsernames=matching.map(s=>s.username),topicKeywords=matching.map(s=>contentKeywords(s.keywords)),sharedKeywords=common(topicKeywords);
  // Literal synonym differences do not justify unioning unrelated biography
  // details. Fall back only to the already-supported principal theme; narrower
  // shared subtopics and style traits remain separately evidenced constraints.
  const hasContentKeywords=topicKeywords.some(words=>words.length>0);
  const profile:CreatorProfile={themeId,themeLabel:creatorThemes[themeId],subtopics:common(matching.map(s=>s.subtopics)),styleTraits:common(matching.map(s=>s.styleTraits)),keywords:sharedKeywords.length?sharedKeywords.slice(0,30):hasContentKeywords?[creatorThemes[themeId]]:[],exclusions:unique(matching.flatMap(s=>s.exclusions)).slice(0,16),supportingUsernames,rejectedUsernames:samples.filter(s=>!supportingUsernames.includes(s.username)).map(s=>s.username),evidenceRefs:unique(matching.flatMap(s=>s.evidenceRefs)),evidenceScope:'text_only'};
  if(!profile.keywords.length)return {valid:false,reason:'共同主题缺少可用关键词，请补充可读取简介或帖子内容的主页',samples};
  return {valid:true,profile,samples};
 }
 async parseRequest(sentence:string,options:{country?:string;target?:number}={}){
  if(sentence.trim().length<3||sentence.length>5000)throw new BadRequestException('合并后的主题与需求须为 3–5000 个字符');
  const result=await this.ai.complete({stage:'request_parsing',instruction:'Interpret the user request into JSON {country:ISO2|null,target:integer|null,themeId:taxonomy|null,subtopics:snake_case[],styleTraits:string[],keywords:string[],exclusions:string[],needsClarification:string[]}. Extract the requested intent from the request text alone; no observed profiles are required at this stage. This describes desired criteria, not verified attributes of actual creators. Preserve explicit exclusions and narrow subtopics. Style traits must be explicitly requested writing/content presentation preferences; leave them empty when unspecified. Do not silently choose between contradictory directions, quantities or countries; report those in needsClarification. Country is null unless requested; the language of the request is not a country. Taxonomy and stable subtopic conventions: '+taxonomyInstruction,input:{request:sentence,taxonomy:creatorThemes},schema:parseSchema,maxTokens:1500});
  const profile:CreatorProfile|undefined=result.themeId?{themeId:result.themeId,themeLabel:creatorThemes[result.themeId],subtopics:unique(result.subtopics).sort(),styleTraits:unique(result.styleTraits),keywords:unique(result.keywords),exclusions:unique(result.exclusions),supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'}:undefined;
  return {country:options.country??result.country,target:options.target??result.target,profile,needsClarification:[...result.needsClarification,...(!profile?['主题不明确，请补充内容方向']:[])]};
 }
 async filterCandidates(profile:CreatorProfile,evidence:ProfileEvidence[],options:{country?:string;exclusions?:string[]}={}):Promise<CandidateBatch>{
  const supplied=[...evidenceMap(evidence).values()];if(!supplied.length)return {accepted:[],rejected:[],unknown:[]};if(supplied.length>15)throw new BadRequestException('请每批筛选最多 15 位博主');
  const result=await this.ai.complete({stage:'recommendation_filter',instruction:'Evaluate only the supplied observed profiles against the desired theme, subtopics, text content style and exclusions. Return JSON {"candidates":[{"username":"...","verdict":"accepted"|"rejected"|"unknown","reason":"...","evidenceRefs":[],"country":ISO2|null,"countryEvidenceRefs":[]}]}, exactly one row per profile. Accepted requires affirmative topic evidence and no evidenced excluded content; insufficient evidence is unknown, never accepted. Username or follower count alone cannot establish relevance. If target country is set, acceptance also needs explicit location evidence; language, timezone, hashtag or presumed ethnicity is not evidence of residence. Country null if unverified. All cited refs must belong to that candidate. No outside knowledge or imagined posts.',input:{desired:{themeId:profile.themeId,subtopics:profile.subtopics,styleTraits:profile.styleTraits,keywords:profile.keywords,exclusions:unique([...profile.exclusions,...(options.exclusions??[])]),country:options.country??null},candidates:publicInput(supplied)},schema:z.object({candidates:z.array(candidateSchema).min(1).max(15)}).strict(),maxTokens:4500});
  const byUser=evidenceMap(supplied),seen=new Set<string>(),output:CandidateBatch={accepted:[],rejected:[],unknown:[]};
  for(const row of result.candidates){const username=row.username.toLowerCase(),source=byUser.get(username);if(!source||seen.has(username))throw new BadRequestException('AI 推荐响应出现未观察到或重复的账号，未采用结果');seen.add(username);const validRefs=referencesExist(row.evidenceRefs,source),countryVerified=!!row.country&&explicitCountry(row.country,row.countryEvidenceRefs,source);let verdict=row.verdict,reason=row.reason;
   if(verdict!=='unknown'&&!validRefs){verdict='unknown';reason='判断缺少对应主页证据';}
   if(verdict==='accepted'&&options.country&&(!countryVerified||row.country!==options.country)){verdict='unknown';reason='所在地缺少与目标国家一致的明确证据';}
   const decision:CandidateDecision={username,verdict,reason,evidenceRefs:validRefs?row.evidenceRefs:[],countryVerified,country:countryVerified?row.country:null};output[verdict].push(decision);
  }
  for(const [username] of byUser)if(!seen.has(username))output.unknown.push({username,verdict:'unknown',reason:'AI 未返回该账号的完整判断',evidenceRefs:[],countryVerified:false,country:null});
  return output;
 }
 async matchProfiles(requested:CreatorProfile,profiles:{key:string;keywords:string[];semantic?:Partial<CreatorProfile>}[]){
  const supplied=profiles.slice(0,20);if(!supplied.length)return {equivalentKeys:[] as string[],reason:'无历史画像可比对'};
  // Reuse needs a basic match, not identical profiles: same principal theme and
  // neither side's explicit exclusions covering the other's content. Narrower
  // subtopic, keyword or style differences are acceptable.
  const norm=(v:string)=>v.normalize('NFKC').trim().replace(/^#+/,'').toLowerCase(),hits=(terms:string[],exclusions:string[])=>{const ex=new Set(exclusions.map(norm));return terms.some(t=>ex.has(norm(t)));};
  const excludedBetween=(p:typeof supplied[number])=>hits([...requested.subtopics,...requested.keywords],p.semantic?.exclusions??[])||hits([...(p.semantic?.subtopics??[]),...p.keywords],requested.exclusions);
  const semantic=supplied.filter(p=>p.semantic?.themeId),legacy=supplied.filter(p=>!p.semantic?.themeId);
  const semanticKeys=semantic.filter(p=>p.semantic!.themeId===requested.themeId&&!excludedBetween(p)).map(p=>p.key);
  if(!legacy.length)return {equivalentKeys:unique(semanticKeys),reason:semanticKeys.length?'已有画像主题一致，基本匹配':'已有画像主题不同或内容被排除'};
  const result=await this.ai.complete({stage:'account_matching',instruction:'Compare the requested content profile with existing keyword-only account topic profiles. Return exactly one JSON object with only these two required fields: {"equivalentKeys":[],"reason":"No equivalent profile is supported."}. equivalentKeys must be an array of at most 20 strings, each 1–160 characters copied exactly from a supplied key; return [] when none qualify. reason must be a string, never null, of at most 400 characters; use one short summary sentence, not an explanation per profile. Do not add any other fields. List a supplied key when it basically matches: its keywords point to the same principal content theme as the requested themeId and a compatible content direction. Exact equality is not required; narrower differences in subtopics, keywords or style are acceptable. Do not list a key whose keywords indicate a different principal theme, or whose content the requested exclusions explicitly rule out. Do not invent missing constraints or modify existing profiles. This selects reuse candidates only; never recommend buying an account.',input:{requested:{themeId:requested.themeId,themeLabel:requested.themeLabel,subtopics:requested.subtopics,styleTraits:requested.styleTraits,keywords:requested.keywords,exclusions:requested.exclusions},profiles:legacy.map(p=>({key:p.key,keywords:p.keywords.slice(0,40)}))},schema:z.object({equivalentKeys:z.array(z.string().min(1).max(160)).max(20),reason:z.string().max(400)}).strict(),maxTokens:1200});
  const allowed=new Map(legacy.map(p=>[p.key,p]));if(result.equivalentKeys.some(key=>!allowed.has(key)))throw new BadRequestException('AI 画像匹配返回未知账号画像，未采用结果');
  const equivalentKeys=unique([...semanticKeys,...result.equivalentKeys.filter(key=>!excludedBetween(allowed.get(key)!))]);
  return {equivalentKeys,reason:result.reason};
 }
 async evaluate(profile:CreatorProfile,evidence:ProfileEvidence[],progress:{target:number;acceptedCount:number;seenCount:number}){
  if(progress.acceptedCount>=progress.target)return {action:'stop' as const,keywords:profile.keywords,reason:'合格人数已达到目标',evidenceRefs:[] as string[]};
  if(!evidence.length)return {action:'continue' as const,keywords:profile.keywords,reason:'尚无可评估的主页证据',evidenceRefs:[] as string[]};
  const supplied=evidence.slice(0,8),schema=z.object({action:z.enum(['continue','adjust_keywords','stop']),keywords,evidenceRefs:refs,reason:z.string().max(400)}).strict();
  const result=await this.ai.complete({stage:'effect_evaluation',instruction:'Assess whether recent observed content matches the target theme. Return JSON {action:"continue"|"adjust_keywords"|"stop",keywords:string[],evidenceRefs:string[],reason:string}. Suggest keyword adjustment only if sample evidence supports direction drift; keep the same desired theme, narrow subtopics and exclusions. Do not broaden to unrelated topics to meet a quota. Do not stop merely because evidence is missing or claim target completion. Never recommend purchases, likes, follows, posts or account switching. Text-only evidence cannot establish visual aesthetics.',input:{profile,progress,sample:publicInput(supplied)},schema,maxTokens:1300});
  const allRefs=new Set(supplied.flatMap(p=>p.items.map(i=>i.id)));if(result.evidenceRefs.some(ref=>!allRefs.has(ref)))throw new BadRequestException('AI 效果评估引用无效，未采用调整');
  if(result.action==='adjust_keywords'&&(!result.evidenceRefs.length||!result.keywords.length))return {action:'continue' as const,keywords:profile.keywords,reason:'关键词调整证据不足，保持原方向',evidenceRefs:[] as string[]};
  // Only the application can stop after an exact accepted count; model output cannot end a still-underfilled task.
  if(result.action==='stop')return {action:'continue' as const,keywords:profile.keywords,reason:result.reason,evidenceRefs:result.evidenceRefs};
  return {...result,keywords:result.action==='continue'?profile.keywords:unique(result.keywords)};
 }
}
