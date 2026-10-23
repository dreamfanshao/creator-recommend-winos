import {type Rng,randInt,wallTime} from '../core/util';
import {MIN_SESSION_GAP_MINUTES,SESSION_WINDOW_HOURS} from './warmup-policy';

export type PlannedSession={at:string;kind:'warmup';done:boolean};

/**
 * Pick `count` session start times for `day` in the proxy timezone, uniformly inside 09:00–23:00
 * (last start leaves room for a 20 min session) with at least MIN_SESSION_GAP_MINUTES between them.
 */
export function planDay(day:string,timezone:string,count:number,rng:Rng=Math.random):PlannedSession[]{
 const start=SESSION_WINDOW_HOURS[0]*60,end=SESSION_WINDOW_HOURS[1]*60-25;
 for(let attempt=0;attempt<200;attempt++){
  const minutes=Array.from({length:count},()=>randInt(start,end,rng)).sort((a,b)=>a-b);
  if(minutes.every((m,i)=>i===0||m-minutes[i-1]>=MIN_SESSION_GAP_MINUTES))
   return minutes.map(m=>({at:wallTime(timezone,day,m).toISOString(),kind:'warmup',done:false}));
 }
 // Deterministic fallback: evenly spaced.
 const step=Math.floor((end-start)/Math.max(1,count));
 return Array.from({length:count},(_,i)=>({at:wallTime(timezone,day,start+i*step+randInt(0,20,rng)).toISOString(),kind:'warmup' as const,done:false}));
}

/** Next due, not yet done session, if its start time has passed (sessions older than 3 h are skipped, not replayed). */
export function dueSession(plan:PlannedSession[],now=new Date()){
 return plan.findIndex(s=>!s.done&&Date.parse(s.at)<=now.getTime()&&now.getTime()-Date.parse(s.at)<3*3600_000);
}

/** Cooldown after a restriction: next day 09:00 in the proxy timezone plus a random 0–3 h. */
export function cooldownUntil(timezone:string,today:string,rng:Rng=Math.random){
 const [y,m,d]=today.split('-').map(Number);
 const next=new Date(Date.UTC(y,m-1,d+1)).toISOString().slice(0,10);
 return wallTime(timezone,next,9*60+randInt(0,180,rng));
}

/** Whether `now` is inside the active window of the proxy timezone (no automation at night). */
export function inActiveWindow(timezone:string,now=new Date()){
 const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:timezone,hourCycle:'h23',hour:'2-digit'}).format(now));
 return hour>=SESSION_WINDOW_HOURS[0]&&hour<SESSION_WINDOW_HOURS[1];
}
