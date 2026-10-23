import {validateCdpEndpoint} from './bitbrowser-client';

// Pure evaluation for scripts/bit-probe.ts (milestone M1). A required call passes only with HTTP 2xx, a JSON object
// body and success===true. Output is a redacted diagnosis: field shapes, counts and short sanitized messages —
// never tokens, full ws URLs, profile/account values or list contents.
export type ProbeStep={path:string;body:unknown;required:boolean};
export type ProbeResult={path:string;required:boolean;ok:boolean;httpStatus:number|null;reason:string|null;message:string|null;shape:unknown;extra?:Record<string,unknown>};

/** Short supplier message with anything token-like removed (long alphanumerics, ws/http URLs, JWT-ish strings). */
export function sanitizeMessage(value:unknown){
 if(typeof value!=='string')return null;
 return value.replace(/(?:wss?|https?):\/\/\S+/gi,'[url]').replace(/\b[A-Za-z0-9_\-.]{20,}\b/g,'[redacted]').replace(/\s+/g,' ').trim().slice(0,120)||null;
}

/** Keys and types only; arrays report their length and the key shape of the first element. */
export function shapeOf(value:unknown,depth=0):unknown{
 if(value===null)return 'null';
 if(Array.isArray(value))return {array:value.length,...(value.length&&depth<4?{item:shapeOf(value[0],depth+1)}:{})};
 if(typeof value!=='object')return typeof value;
 if(depth>=4)return 'object';
 const keys=Object.keys(value as object);
 // Maps keyed by profile ids (e.g. /browser/pids/alive) would leak identifiers through their keys.
 if(keys.some(k=>/^[A-Za-z0-9_-]{16,}$/.test(k)))return {map:keys.length,...(keys.length?{value:shapeOf((value as any)[keys[0]],depth+1)}:{})};
 return Object.fromEntries(keys.slice(0,40).map(k=>[k,shapeOf((value as any)[k],depth+1)]));
}

export function evaluateResponse(step:ProbeStep,httpStatus:number|null,text:string|null,networkError?:string):ProbeResult{
 const base={path:step.path,required:step.required,httpStatus};
 if(networkError!==undefined)return {...base,ok:false,reason:'network',message:sanitizeMessage(networkError),shape:null};
 if(httpStatus===null||httpStatus<200||httpStatus>299)return {...base,ok:false,reason:`http_${httpStatus}`,message:null,shape:null};
 let json:unknown;
 try{json=JSON.parse(text??'');}catch{return {...base,ok:false,reason:'invalid_json',message:null,shape:null};}
 if(!json||typeof json!=='object'||Array.isArray(json))return {...base,ok:false,reason:'not_object',message:null,shape:shapeOf(json)};
 const body=json as Record<string,unknown>;
 const shape=shapeOf(body);
 if(body.success!==true)return {...base,ok:false,reason:typeof body.success==='boolean'?'success_false':'success_missing',message:sanitizeMessage(body.msg??body.message),shape};
 const extra:Record<string,unknown>={};
 if(step.path==='/browser/open'){
  // The DevTools endpoint must be a loopback ws URL; report only that it validated and the path prefix.
  const ws=(body.data as any)?.ws;
  try{validateCdpEndpoint(String(ws));extra.ws='valid loopback /devtools/browser/[redacted]';}
  catch{return {...base,ok:false,reason:'ws_invalid',message:null,shape};}
 }
 return {...base,ok:true,reason:null,message:null,shape,...(Object.keys(extra).length?{extra}:{})};
}

export function probeSteps(profile?:string):ProbeStep[]{
 const steps:ProbeStep[]=[{path:'/health',body:{},required:true},{path:'/browser/list',body:{page:0,pageSize:5},required:true}];
 if(profile)steps.push({path:'/browser/detail',body:{id:profile},required:true},{path:'/browser/pids/alive',body:{ids:[profile]},required:true},{path:'/browser/open',body:{id:profile,args:[],queue:true},required:true});
 return steps;
}

export type ProbeTransport=(path:string,body:unknown)=>Promise<{status:number;text:string}>;
export async function runProbe(steps:ProbeStep[],transport:ProbeTransport){
 const results:ProbeResult[]=[];
 for(const step of steps){
  let r:ProbeResult;
  try{const res=await transport(step.path,step.body);r=evaluateResponse(step,res.status,res.text);}
  catch(e){r=evaluateResponse(step,null,null,e instanceof Error?e.message:'network error');}
  results.push(r);
  // Do not open a browser when the login/list calls already failed.
  if(!r.ok&&r.required&&['/health','/browser/list'].includes(step.path))break;
 }
 const failed=results.filter(r=>r.required&&!r.ok);
 const skipped=steps.filter(s=>!results.some(r=>r.path===s.path)).map(s=>s.path);
 return {pass:failed.length===0&&skipped.length===0,results,failed:failed.map(r=>r.path),skipped};
}
