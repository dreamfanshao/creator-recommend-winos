import {type ArgumentsHost,Catch,type CanActivate,type ExceptionFilter,type ExecutionContext,HttpException,Inject,Injectable} from '@nestjs/common';
import {ZodError} from 'zod';
import {config} from '../config';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {equalSecret,signSession,tokenHash,verifySession} from '../core/security';
import {Store} from '../services/store';

export const SESSION_COOKIE='winos_session';
const cookie=(header:string|undefined,name:string)=>header?.split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1);

export function adminLogin(username:string,password:string){
 if(typeof username!=='string'||typeof password!=='string'||!equalSecret(username,config.adminUsername)||!equalSecret(password,config.adminPassword))throw new AppError('login_failed','用户名或密码错误',401);
 return signSession(config.sessionSecret);
}
export function sessionCookie(token:string){return `${SESSION_COOKIE}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=43200${config.production?'; Secure':''}`;}

const windows=new Map<string,{start:number;count:number}>();
function rateLimit(key:string,perMinute=30){
 const now=Date.now(),w=windows.get(key);
 if(!w||now-w.start>60_000){windows.set(key,{start:now,count:1});return;}
 if(++w.count>perMinute)throw new AppError('rate_limited','请求过于频繁，请稍后再试',429);
}

/** /api/admin/* needs the admin session cookie; /api/v1/* needs a Bearer API key with the route's scope. */
@Injectable()
export class AuthGuard implements CanActivate{
 constructor(@Inject(Store) private store:Store){}
 async canActivate(ctx:ExecutionContext){
  const req=ctx.switchToHttp().getRequest();
  const path:string=req.path??req.url??'';
  if(path==='/api/health'||path==='/api/admin/login')return true;
  if(path.startsWith('/api/admin/')){
   const token=cookie(req.headers.cookie,SESSION_COOKIE);
   if(!token||!verifySession(token,config.sessionSecret))throw new AppError('unauthorized','请先登录管理台',401);
   return true;
  }
  if(path.startsWith('/api/v1/')){
   const auth=String(req.headers.authorization??'');const m=/^Bearer (ck_[A-Za-z0-9_-]{20,100})$/.exec(auth);
   if(!m)throw new AppError('unauthorized','缺少有效的 API Key',401);
   const [key]=await this.store.query('SELECT id,scopes FROM api_keys WHERE token_hash=$1 AND revoked_at IS NULL',[tokenHash(m[1])]);
   if(!key)throw new AppError('unauthorized','API Key 无效或已吊销',401);
   const scope=req.method==='GET'?'runs:read':'runs:write';
   if(!key.scopes.includes(scope))throw new AppError('forbidden',`API Key 缺少 ${scope} 权限`,403);
   rateLimit(key.id);
   void this.store.query('UPDATE api_keys SET last_used_at=now() WHERE id=$1',[key.id]).catch(()=>{});
   req.apiKeyId=key.id;return true;
  }
  throw new AppError('not_found','接口不存在',404);
 }
}

@Catch()
export class ErrorFilter implements ExceptionFilter{
 catch(e:unknown,host:ArgumentsHost){
  const res=host.switchToHttp().getResponse();
  if(e instanceof AppError)return res.status(e.status).json({code:e.code,message:e.message,...(e.details?{details:e.details}:{})});
  if(e instanceof ZodError)return res.status(400).json({code:'invalid_input',message:'参数格式不正确',issues:e.issues.slice(0,10).map(i=>({path:i.path.join('.'),message:i.message}))});
  if(e instanceof HttpException)return res.status(e.getStatus()).json({code:'http_error',message:e.message});
  log.error('unhandled_error',{name:e instanceof Error?e.name:'unknown'});
  return res.status(500).json({code:'internal_error',message:'内部错误'});
 }
}
