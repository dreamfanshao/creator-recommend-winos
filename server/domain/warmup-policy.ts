import {daysBetween,type Rng,randInt} from '../core/util';

// Reference values from the cloud-server plan (docs/limits.md). They are upper bounds, not quotas:
// sessions never "top up" to reach them. Change them only after a recorded real-world measurement.
export type WarmupStage='observe'|'light'|'stable';
export type Surface='home'|'explore'|'reels'|'keyword_search';
export type StagePolicy={stage:WarmupStage;sessionsPerDay:number;sessionMinutes:[number,number];likesPerDay:number;likesPerSession:number;followsPerDay:number;followsPerSession:number;surfaces:Surface[]};

export const STAGES:Record<WarmupStage,StagePolicy>={
 observe:{stage:'observe',sessionsPerDay:2,sessionMinutes:[10,20],likesPerDay:0,likesPerSession:0,followsPerDay:0,followsPerSession:0,surfaces:['home','explore','reels']},
 light:{stage:'light',sessionsPerDay:2,sessionMinutes:[10,20],likesPerDay:10,likesPerSession:3,followsPerDay:2,followsPerSession:1,surfaces:['home','explore','reels']},
 stable:{stage:'stable',sessionsPerDay:3,sessionMinutes:[10,20],likesPerDay:20,likesPerSession:3,followsPerDay:5,followsPerSession:2,surfaces:['keyword_search','reels','home','explore']},
};
/** Every watched item lasts a random 8–30 s (replaces the old fixed 12 s). */
export const WATCH_SECONDS:[number,number]=[8,30];
/** Topic-matching captions earn a longer dwell; it is the cheapest signal and needs no AI call. */
export const WATCH_MATCHED:[number,number]=[18,30];
export const WATCH_OTHER:[number,number]=[8,14];
export const SESSION_WINDOW_HOURS:[number,number]=[9,23];
export const MIN_SESSION_GAP_MINUTES=120;

/** 1-based day of warmup in the proxy's timezone. */
export function warmupDay(startedOn:string,today:string){return daysBetween(startedOn,today)+1;}

export function stageFor(day:number):StagePolicy{return day<=3?STAGES.observe:day<=7?STAGES.light:STAGES.stable;}

/** Remaining budget for one session, given today's counters. followEnabled=false disables follows entirely. */
export function sessionBudget(policy:StagePolicy,used:{likes:number;follows:number},options:{followEnabled:boolean},rng:Rng=Math.random){
 return {
  minutes:randInt(policy.sessionMinutes[0],policy.sessionMinutes[1],rng),
  likes:Math.max(0,Math.min(policy.likesPerSession,policy.likesPerDay-used.likes)),
  follows:options.followEnabled?Math.max(0,Math.min(policy.followsPerSession,policy.followsPerDay-used.follows)):0,
 };
}

/**
 * ready after `readyAfterDays` full days of warmup, no restriction in the last two days, AND real evidence: directed
 * (topic-search) warmup on at least `readyAfterDays` distinct days (R34 — the calendar alone never makes an account ready).
 */
export function isReady(day:number,readyAfterDays:number,recentRestricted:boolean,directedDays:number){return day>readyAfterDays&&!recentRestricted&&directedDays>=readyAfterDays;}

export function watchSeconds(topicMatch:boolean,rng:Rng=Math.random){const [a,b]=topicMatch?WATCH_MATCHED:WATCH_OTHER;return randInt(a,b,rng);}

/** Cheap caption pre-filter used before any AI judgement: does visible text mention a topic keyword? */
export function captionMatches(caption:string,keywords:string[]){
 const text=caption.normalize('NFKC').toLowerCase();
 return keywords.some(k=>{const w=k.normalize('NFKC').toLowerCase().trim();return w.length>=3&&(text.includes(w)||w.split(/\s+/).filter(x=>x.length>=4).some(x=>text.includes(x)));});
}
