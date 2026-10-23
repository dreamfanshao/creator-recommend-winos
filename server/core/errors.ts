/** A stable machine code plus a Chinese message safe to show to administrators. Never put secrets in either. */
export class AppError extends Error{
 constructor(public readonly code:string,message?:string,public readonly status=400,public readonly details?:Record<string,unknown>){super(message??code);this.name='AppError';}
}
export function requireThat(condition:unknown,code:string,message?:string,status=400):asserts condition{
 if(!condition)throw new AppError(code,message,status);
}

/** Minimal, redacted trigger evidence: never query strings, username paths, bodies, headers or cookies. */
export type RestrictionEvidence={source:'http_status'|'api_payload'|'response_url'|'page_url'|'page_text'|'api_get'|'collector'|'app_shell_429'|'unknown';
 httpStatus:number|null;host:string|null;route:string|null;resourceType:string|null;method:string|null;stage:string|null};
/** Session-ending Instagram signals. Raising this ends the session; the account cools down for the day. */
export class RestrictionError extends AppError{
 constructor(public readonly restriction:RestrictionCode,message?:string,public readonly evidence:RestrictionEvidence|null=null){
  super(restriction,message??`Instagram 限制信号：${restriction}`,409,evidence?{evidence}:undefined);this.name='RestrictionError';
 }
}
export type RestrictionCode='rate_limited'|'please_wait'|'action_blocked'|'challenge'|'checkpoint'|'suspended'|'login_required'|'email_verification'|'phone_verification';

/** Red-line failures: the session must stop and the resource is marked for human review. */
export class EgressError extends AppError{
 constructor(code:'egress_mismatch'|'egress_unverified'|'egress_host_ip'|'fingerprint_mismatch',message:string){super(code,message,409);this.name='EgressError';}
}

export function errorCode(e:unknown){return e instanceof AppError?e.code:e instanceof Error&&/^[a-z_]{3,60}$/.test(e.message)?e.message:'internal_error';}
/**
 * R49: redacted diagnostics of an unexpected (non-AppError) failure — error class name and the first stack frame inside
 * this application's server/ code (file + line only). Never the message, model output, HTML, images, URLs or secrets.
 */
/** R49 review: only these class names are ever written (Error.name can be overwritten); everything else is UnexpectedError. */
const DIAG_NAMES=['Error','TypeError','RangeError','ReferenceError','SyntaxError','TimeoutError','AbortError','QwenJsonError','BadRequestException','HttpException','ZodError','AppError','RestrictionError','EgressError'];
export function diagName(e:unknown):string{
 const n=e instanceof Error?e.name:'';
 return DIAG_NAMES.includes(n)?n:'UnexpectedError';
}
/** R49 review: a quick phase is one of these four, else omitted. */
export function diagPhase(p:unknown):string|null{return typeof p==='string'&&['seeds','topic','collect','verify'].includes(p)?p:null;}
export function errorSite(e:unknown):{errorName:string;site:string|null}{
 const errorName=diagName(e);
 const stack=e instanceof Error&&typeof e.stack==='string'?e.stack.split('\n').slice(1,40):[];
 for(const line of stack){
  if(line.includes('node_modules'))continue;
  const m=line.match(/((?:dist\/)?server\/[A-Za-z0-9_./-]+\.(?:ts|js)):(\d+)/);
  if(m)return {errorName,site:`${m[1]}:${m[2]}`};
 }
 return {errorName,site:null};
}
export function errorMessage(e:unknown){return e instanceof AppError?e.message:'内部错误，详见服务日志的错误码';}
