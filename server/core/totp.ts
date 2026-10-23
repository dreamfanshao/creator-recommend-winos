import {createHmac} from 'node:crypto';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const stepMs=30_000n;

function decodeSecret(secret:string):Buffer{
 if(typeof secret!=='string'||secret.length>128)throw new Error('Invalid TOTP secret');
 const match=/^([A-Z2-7]{16,128})(={0,6})$/.exec(secret);
 if(!match||match[0]!==secret)throw new Error('Invalid TOTP secret');
 const encoded=match[1],padding=match[2].length;
 const expectedPadding:Record<number,number>={0:0,2:6,4:4,5:3,7:1};
 const required=expectedPadding[encoded.length%8];
 if(required===undefined||(padding!==0&&padding!==required))throw new Error('Invalid TOTP secret');
 const bytes=Buffer.alloc(Math.floor(encoded.length*5/8));
 let value=0,bits=0,index=0;
 for(const char of encoded){
  value=(value<<5)|alphabet.indexOf(char);bits+=5;
  if(bits>=8){bits-=8;bytes[index++]=value>>>bits;value&=(1<<bits)-1;}
 }
 if(value!==0){bytes.fill(0);throw new Error('Invalid TOTP secret');}
 return bytes;
}

/** RFC 6238 / SHA-1, six digits, 30-second steps; expiry is Unix milliseconds. */
export function generateTotp(secret:string,nowMs=Date.now()):{code:string;expiresAt:number}{
 if(!Number.isSafeInteger(nowMs)||nowMs<0)throw new Error('Invalid TOTP timestamp');
 const counter=BigInt(nowMs)/stepMs;
 const expiresAt=(counter+1n)*stepMs;
 if(expiresAt>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Invalid TOTP timestamp');
 const key=decodeSecret(secret),message=Buffer.alloc(8);
 let digest:Buffer|undefined;
 try{
  message.writeBigUInt64BE(counter);
  digest=createHmac('sha1',key).update(message).digest();
  const offset=digest[digest.length-1]&15;
  const code=String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
  return {code,expiresAt:Number(expiresAt)};
 }finally{key.fill(0);digest?.fill(0);}
}
