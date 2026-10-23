// Every log line goes through redact(): no cookies, tokens, passwords, TOTP, proxy secrets, screenshots,
// accessibility trees or raw model output may ever reach stdout or disk.
const SECRET_KEYS=/^(password|passwd|pass|secret|totp|totpsecret|twofactor|token|apikey|api_key|authorization|cookie|cookies|sessionid|session|credentials|proxypassword|proxyusername|endpoint|imagedataurl|dataurl|screenshot|snapshot|ariasnapshot|html|body|raw|content)$/i;
const SECRET_VALUE=/(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]{16,})|(sessionid=[^;\s]+)|(ck_[A-Za-z0-9_-]{20,})|(Bearer\s+[A-Za-z0-9._-]{8,})|(\b[A-Z2-7]{32,}\b)/g;

export function redact(value:unknown,depth=0):unknown{
 if(depth>6)return '[depth]';
 if(typeof value==='string')return value.length>2000?value.slice(0,2000).replace(SECRET_VALUE,'[redacted]')+'…':value.replace(SECRET_VALUE,'[redacted]');
 if(Array.isArray(value))return value.slice(0,50).map(v=>redact(v,depth+1));
 if(value&&typeof value==='object'){
  const out:Record<string,unknown>={};
  for(const [k,v] of Object.entries(value as Record<string,unknown>).slice(0,80))out[k]=SECRET_KEYS.test(k)?'[redacted]':redact(v,depth+1);
  return out;
 }
 return value;
}

type Level='info'|'warn'|'error';
export const log={
 write(level:Level,event:string,data?:Record<string,unknown>){
  const line=JSON.stringify({at:new Date().toISOString(),level,event,...(data?redact(data) as object:{})});
  (level==='error'?console.error:level==='warn'?console.warn:console.log)(line);
 },
 info(event:string,data?:Record<string,unknown>){if(process.env.LOG_LEVEL!=='warn')this.write('info',event,data);},
 warn(event:string,data?:Record<string,unknown>){this.write('warn',event,data);},
 error(event:string,data?:Record<string,unknown>){this.write('error',event,data);},
};
