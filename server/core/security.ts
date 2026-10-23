import {createCipheriv,createDecipheriv,randomBytes,createHmac,timingSafeEqual,createHash,scryptSync} from 'node:crypto';

const AAD=Buffer.from('winos:v2');

/** AES-256-GCM. v2 binds an AAD; v1 (creator-recommend-backend format, no AAD) stays readable for migration. */
export class Vault{
 private key:Buffer;
 constructor(hexKey:string){if(!/^[a-f0-9]{64}$/i.test(hexKey))throw new Error('Invalid encryption key');this.key=Buffer.from(hexKey,'hex');}
 seal(value:unknown):string{
  const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',this.key,iv);c.setAAD(AAD);
  const data=Buffer.concat([c.update(JSON.stringify(value)),c.final()]);
  return ['v2',iv.toString('base64url'),c.getAuthTag().toString('base64url'),data.toString('base64url')].join('.');
 }
 open<T>(sealed:string):T{
  try{
   const [v,iv,tag,data,...rest]=sealed.split('.');
   if(rest.length||(v!=='v1'&&v!=='v2'))throw new Error();
   const ivb=Buffer.from(iv,'base64url'),tagb=Buffer.from(tag,'base64url');
   if(ivb.length!==12||tagb.length!==16)throw new Error();
   const c=createDecipheriv('aes-256-gcm',this.key,ivb);if(v==='v2')c.setAAD(AAD);c.setAuthTag(tagb);
   return JSON.parse(Buffer.concat([c.update(Buffer.from(data,'base64url')),c.final()]).toString());
  }catch{throw new Error('vault_decryption_failed');}
 }
 /** Keyed lookup hash (dedup without storing plaintext). */
 lookup(value:string){return createHmac('sha256',this.key).update('lookup\n'+value).digest('hex');}
}

export function equalSecret(a:string,b:string){return timingSafeEqual(scryptSync(a,'creator-admin',32),scryptSync(b,'creator-admin',32));}
export function tokenHash(token:string){return createHash('sha256').update(token).digest('hex');}
export function newApiToken(){return 'ck_'+randomBytes(32).toString('base64url');}
export function signSession(secret:string,ttlMs=12*3600_000){
 const data=Buffer.from(JSON.stringify({exp:Date.now()+ttlMs,nonce:randomBytes(16).toString('hex')})).toString('base64url');
 return `${data}.${createHmac('sha256',secret).update(data).digest('base64url')}`;
}
export function verifySession(token:string,secret:string){
 try{
  const [data,sig,...extra]=token.split('.');if(extra.length||!data||!sig)return false;
  const expected=createHmac('sha256',secret).update(data).digest('base64url');
  if(!equalSecret(sig,expected))return false;
  return JSON.parse(Buffer.from(data,'base64url').toString()).exp>Date.now();
 }catch{return false;}
}
export function webhookSignature(secret:string,body:string){return 'sha256='+createHmac('sha256',secret).update(body).digest('hex');}
