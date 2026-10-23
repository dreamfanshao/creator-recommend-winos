export type Rng=()=>number;

export const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,Math.max(0,ms)));

/** Uniform integer in [min,max]. */
export function randInt(min:number,max:number,rng:Rng=Math.random){return Math.floor(min+rng()*(max-min+1));}

/** Roughly bell-shaped value in [min,max] (mean of three uniforms) — human pauses cluster in the middle. */
export function humanBetween(min:number,max:number,rng:Rng=Math.random){return Math.round(min+((rng()+rng()+rng())/3)*(max-min));}

export function shuffle<T>(items:T[],rng:Rng=Math.random){const out=[...items];for(let i=out.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[out[i],out[j]]=[out[j],out[i]];}return out;}

/** YYYY-MM-DD of an instant in an IANA timezone. */
export function dayIn(timezone:string,at=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);
 const get=(t:string)=>parts.find(p=>p.type===t)!.value;
 return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Offset (ms) of `timezone` at `at`: local wall time minus UTC. */
export function tzOffsetMs(timezone:string,at:Date){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:timezone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(at);
 const get=(t:string)=>Number(parts.find(p=>p.type===t)!.value);
 const asUtc=Date.UTC(get('year'),get('month')-1,get('day'),get('hour'),get('minute'),get('second'));
 return asUtc-Math.floor(at.getTime()/1000)*1000;
}

/** The UTC instant of wall-clock `day` + minutes-after-midnight in `timezone`. */
export function wallTime(timezone:string,day:string,minutes:number){
 const [y,m,d]=day.split('-').map(Number);
 const guess=new Date(Date.UTC(y,m-1,d,0,0,0)+minutes*60_000);
 const first=new Date(guess.getTime()-tzOffsetMs(timezone,guess));
 return new Date(guess.getTime()-tzOffsetMs(timezone,first));
}

export function daysBetween(fromDay:string,toDay:string){
 const a=Date.parse(fromDay+'T00:00:00Z'),b=Date.parse(toDay+'T00:00:00Z');return Math.round((b-a)/86_400_000);
}

export function addDays(day:string,n:number){const t=new Date(Date.parse(day+'T00:00:00Z')+n*86_400_000);return t.toISOString().slice(0,10);}

export function maskUsername(username:string){return username.length<=3?username[0]+'**':username.slice(0,3)+'***';}

export function isUsername(value:unknown):value is string{return typeof value==='string'&&/^[a-z0-9._]{1,30}$/.test(value)&&!value.startsWith('.')&&!value.endsWith('.')&&!value.includes('..');}

/** True for a timezone Intl accepts (IANA names such as America/New_York, or UTC). */
export function isTimezone(value:unknown):value is string{
 if(typeof value!=='string'||!value||value.length>60)return false;
 try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true;}catch{return false;}
}
/** dayIn() that never throws: an invalid stored timezone falls back to UTC (callers flag it separately). */
export function safeDayIn(timezone:string,at=new Date()){return dayIn(isTimezone(timezone)?timezone:'UTC',at);}
