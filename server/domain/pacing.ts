import {type Rng} from '../core/util';

// Ported from easykol-scout-extension src/core/collection-pacing.ts: active API requests never exceed
// 4/min and slow down for larger targets (4, 2.5, 2, 1.5 rpm for 100, 500, 1000, 2000).
export function requestsPerMinute(target:number){
 const rate=4*Math.pow(100/Math.max(1,target),0.3);
 return Math.min(4,Math.max(1,Math.round(rate/0.5)*0.5));
}
export function requestDelayMs(target:number,rng:Rng=Math.random){return Math.round(60_000/requestsPerMinute(target)*(1+Math.min(1,Math.max(0,rng()))*0.2));}

/** Scout's per-source backoff for transient errors: 15/30/60/120 s by consecutive count. */
export function backoffMs(consecutive:number){return [15_000,30_000,60_000,120_000][Math.min(3,Math.max(0,consecutive-1))];}

/** Over-fetch at the feed layer: the profile check rejects some, so collect more feed-accepted than target. */
export function feedQuota(target:number){return Math.ceil(target*1.6);}
