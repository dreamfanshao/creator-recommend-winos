import type {ApiItem,ApiPage,ApiSource} from '../instagram/api-collect-page';

/**
 * R86 (user decision 2026-10-22): collect creators from Instagram's own recommendation feed (explore or reels) through
 * its internal endpoint, no filtering — every author not seen before in this run (minus the account itself and the run's
 * seeds) is collected. Stops at the count (target) or the time (minutes counted from the run's FIRST collection start),
 * whichever comes first; when the feed has nothing new for a while the session ends (the run's next session continues).
 * Ban risk accepted by the user: no cooling — only the request pacing and the back-offs below.
 */
export const API_COLLECT={
 /** pause between two requests (random in range) */
 gapMs:[2500,5000] as [number,number],
 /** consecutive pages without a new author → this session ends (the next session continues with a fresh feed) */
 idlePages:6,
 /** network / 5xx / timeout / invalid answer: wait, then retry; after the last one the session ends */
 backoffMs:[15_000,30_000,60_000,120_000],
 /** HTTP 429 (or a "please wait" answer): wait longer, then retry; after the last one the session ends */
 rateLimitMs:[60_000,120_000,300_000,600_000],
 /** a progress line in the run's timeline at most this often */
 progressEveryMs:30_000,
};
export type ApiCollectDeps={
 source:ApiSource;
 /** null = no count limit (time only) */
 target:number|null;
 /** epoch ms; null = no time limit (count only) */
 endAt:number|null;
 /** epoch ms of the run's first collection start (the time is counted from it) */
 startedAt:number;
 /** authors already collected in this run (earlier sessions) */
 known:Set<string>;
 exclude:{self:string;seeds:Set<string>};
 request:(cursor:string|null,seen:string[])=>Promise<ApiPage>;
 save:(item:ApiItem)=>Promise<void>;
 now:()=>number;
 sleep:(ms:number)=>Promise<void>;
 /** page / cancellation / deadline checks of the session (throws to stop) */
 guard:()=>Promise<void>;
 /** a restriction answer of the endpoint (challenge / checkpoint / login_required / action_blocked) → stops the session */
 restricted:(code:string,detail:string)=>Promise<never>;
 /** reels: the page has no request tokens → reload the reels page once */
 reloadTokens?:()=>Promise<void>;
 event:(message:string,data?:Record<string,unknown>)=>Promise<void>;
 random?:()=>number;
};
export type ApiCollectReport={source:ApiSource;startedAt:string;sessionStartedAt:string;endedAt:string;elapsedMs:number;sessionMs:number;
 requests:number;pages:number;mediaSeen:number;newAuthors:number;totalAuthors:number;generations:number;stopReason:string;stop:'target'|'time'|'idle'|'error'|'rate_limited';reached:boolean};

const fmtDur=(ms:number)=>{const s=Math.max(0,Math.round(ms/1000));const h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=s%60;return h?`${h} 小时 ${m} 分 ${r} 秒`:m?`${m} 分 ${r} 秒`:`${r} 秒`;};
export const fmtBeijing=(at:number)=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
export const describeDuration=fmtDur;

export async function runApiCollect(d:ApiCollectDeps):Promise<ApiCollectReport>{
 const label=d.source==='explore'?'Explore':'Reels';
 const authors=new Set([...d.known].map(a=>a.toLowerCase()));
 const self=d.exclude.self.toLowerCase();
 const sessionStart=d.now();
 const r:ApiCollectReport={source:d.source,startedAt:new Date(d.startedAt).toISOString(),sessionStartedAt:new Date(sessionStart).toISOString(),endedAt:'',elapsedMs:0,sessionMs:0,
  requests:0,pages:0,mediaSeen:0,newAuthors:0,totalAuthors:authors.size,generations:1,stopReason:'',stop:'idle',reached:false};
 const limits=[d.target?`${d.target} 位`:null,d.endAt?`${Math.round((d.endAt-d.startedAt)/60_000)} 分钟`:null].filter(Boolean).join(' 或 ')||'—';
 await d.event(`开始获取（${label} 接口）：本次会话开始于 ${fmtBeijing(sessionStart)}（北京时间）；任务首次开始获取于 ${fmtBeijing(d.startedAt)}；已获取 ${authors.size} 位；终止条件：${limits}（先到为准）`,{apiCollect:{phase:'start',source:d.source,startedAt:r.startedAt,sessionStartedAt:r.sessionStartedAt,total:authors.size}});
 let cursor:string|null=null,idle=0,fail=0,limited=0,lastProgress=sessionStart,tokensReloaded=false;
 const seenMedia:string[]=[];
 const reached=()=>d.target!==null&&authors.size>=d.target;
 const timeUp=()=>d.endAt!==null&&d.now()>=d.endAt;
 const pause=async(ms:number)=>{const until=d.endAt!==null?Math.min(d.now()+ms,d.endAt):d.now()+ms;while(d.now()<until){await d.guard();await d.sleep(Math.min(1000,until-d.now()));}};
 const progress=async(force=false)=>{
  const now=d.now();if(!force&&now-lastProgress<API_COLLECT.progressEveryMs)return;lastProgress=now;
  await d.event(`获取中（${label} 接口）：已获取 ${authors.size}${d.target?`/${d.target}`:''} 位（本次会话新增 ${r.newAuthors}），从首次开始已用 ${fmtDur(now-d.startedAt)}，本次会话 ${fmtDur(now-sessionStart)}，请求 ${r.requests} 次`,{apiCollect:{phase:'progress',total:authors.size,newAuthors:r.newAuthors,requests:r.requests,elapsedMs:now-d.startedAt}});
 };
 const finish=(stop:ApiCollectReport['stop'],reason:string)=>{r.stop=stop;r.stopReason=reason;};
 for(;;){
  if(reached()){finish('target',`已获取 ${authors.size} 位，达到目标 ${d.target} 位`);break;}
  if(timeUp()){finish('time',`获取时长已到（${Math.round((d.endAt!-d.startedAt)/60_000)} 分钟）`);break;}
  await d.guard();
  r.requests++;
  const page=await d.request(cursor,seenMedia);
  if(!page.ok){
   if(page.reason==='api_restricted'&&page.detail&&page.detail!=='rate_limited')await d.restricted(page.detail,`${label} 接口返回限制（${page.detail}）`);
   if(page.reason==='api_tokens_missing'&&d.reloadTokens&&!tokensReloaded){tokensReloaded=true;await d.reloadTokens();continue;}
   if(page.reason==='rate_limited'||page.detail==='rate_limited'){
    if(limited>=API_COLLECT.rateLimitMs.length){finish('rate_limited',`${label} 接口连续限流（429），本次会话结束`);break;}
    const wait=API_COLLECT.rateLimitMs[limited++];
    await d.event(`${label} 接口限流（429），${fmtDur(wait)}后重试（第 ${limited}/${API_COLLECT.rateLimitMs.length} 次）`,{apiCollect:{phase:'rate_limited',wait}});
    await pause(wait);continue;
   }
   if(fail>=API_COLLECT.backoffMs.length||['api_shape_changed','api_tokens_missing','api_http_401','api_http_403'].includes(page.reason)){
    finish('error',`${label} 接口请求失败（${page.reason}${page.status?` HTTP ${page.status}`:''}${page.detail?`，${page.detail}`:''}），本次会话结束`);break;}
   const wait=API_COLLECT.backoffMs[fail++];
   await d.event(`${label} 接口请求失败（${page.reason}），${fmtDur(wait)}后重试`,{apiCollect:{phase:'retry',reason:page.reason,wait}});
   await pause(wait);continue;
  }
  fail=0;limited=0;r.pages++;r.mediaSeen+=page.mediaCount;
  let fresh=0;
  for(const it of page.items){
   if(it.mediaId){seenMedia.push(it.mediaId);if(seenMedia.length>200)seenMedia.shift();}
   const a=it.username.toLowerCase();
   if(a===self||d.exclude.seeds.has(a)||authors.has(a))continue;
   if(reached())break;
   authors.add(a);fresh++;r.newAuthors++;
   await d.save(it);
  }
  r.totalAuthors=authors.size;
  idle=fresh?0:idle+1;
  if(idle>=API_COLLECT.idlePages&&!reached()){finish('idle',`${label} 连续 ${idle} 页没有新博主，本次会话结束`);break;}
  // the end of the feed (or a stalled cursor) → a fresh feed from its first page
  if(!page.hasMore||!page.cursor||page.cursor===cursor){cursor=null;r.generations++;}else cursor=page.cursor;
  await progress();
  if(reached()||timeUp())continue;
  const [lo,hi]=API_COLLECT.gapMs;await pause(lo+Math.floor((d.random??Math.random)()*(hi-lo)));
 }
 const end=d.now();
 r.endedAt=new Date(end).toISOString();r.elapsedMs=end-d.startedAt;r.sessionMs=end-sessionStart;r.totalAuthors=authors.size;r.reached=r.stop==='target'||r.stop==='time';
 await d.event(`获取结束（${label} 接口）：共 ${authors.size} 位（本次会话新增 ${r.newAuthors}）；从首次开始（${fmtBeijing(d.startedAt)}）已用 ${fmtDur(r.elapsedMs)}，本次会话 ${fmtDur(r.sessionMs)}；请求 ${r.requests} 次；结束原因：${r.stopReason}`,{apiCollect:{phase:'end',...r}});
 return r;
}
