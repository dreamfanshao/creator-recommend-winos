import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,randomBytes} from 'node:crypto';
import {Vault,signSession,verifySession,webhookSignature} from '../server/core/security';
import {generateTotp} from '../server/core/totp';
import {redact} from '../server/core/logger';
import {addDays,dayIn,daysBetween,wallTime} from '../server/core/util';

const key='a'.repeat(64);

test('vault seals v2 with AAD and still opens legacy v1 blobs',()=>{
 const v=new Vault(key);
 const sealed=v.seal({password:'p@ss',n:1});
 assert.match(sealed,/^v2\./);assert.deepEqual(v.open(sealed),{password:'p@ss',n:1});
 // legacy creator-recommend-backend format: v1.<iv>.<tag>.<data>, no AAD
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);const data=Buffer.concat([c.update(JSON.stringify({old:true})),c.final()]);
 assert.deepEqual(v.open(['v1',iv.toString('base64url'),c.getAuthTag().toString('base64url'),data.toString('base64url')].join('.')),{old:true});
 const parts=sealed.split('.'),tag=Buffer.from(parts[2],'base64url');tag[0]^=1;parts[2]=tag.toString('base64url');
 assert.throws(()=>v.open(parts.join('.')),/vault_decryption_failed/);
 assert.throws(()=>new Vault('a'.repeat(63)));
 assert.notEqual(v.lookup('x'),v.lookup('y'));
});

test('RFC 6238 vectors (six digits) and exclusive 30 s expiry',()=>{
 const secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
 for(const [s,code] of [[59,'287082'],[1_111_111_109,'081804'],[2_000_000_000,'279037']] as const)assert.equal(generateTotp(secret,s*1000).code,code);
 assert.deepEqual(generateTotp(secret,29_999),{code:'755224',expiresAt:30_000});
 assert.throws(()=>generateTotp('not-base32'));
});

test('admin sessions verify, expire and reject tampering; webhook signature is stable',()=>{
 const secret='b'.repeat(64),token=signSession(secret);
 assert.equal(verifySession(token,secret),true);
 assert.equal(verifySession(token+'x',secret),false);
 assert.equal(verifySession(signSession(secret,-1000),secret),false);
 assert.equal(webhookSignature('s','{}'),webhookSignature('s','{}'));assert.match(webhookSignature('s','{}'),/^sha256=[a-f0-9]{64}$/);
});

test('logger redaction removes secrets, cookies, images and API keys',()=>{
 const out=JSON.stringify(redact({password:'x',nested:{cookie:'sessionid=abc',note:'token ck_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 and data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA'},totpSecret:'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',ok:'fine'}));
 assert.doesNotMatch(out,/sessionid=abc|ck_ABC|base64,AAAA|GEZDGNBV|"x"/);assert.match(out,/fine/);
});

test('timezone helpers: proxy-local day and wall clock',()=>{
 const at=new Date('2026-10-18T03:00:00Z');
 assert.equal(dayIn('America/New_York',at),'2026-10-17');assert.equal(dayIn('Asia/Shanghai',at),'2026-10-18');
 assert.equal(wallTime('America/New_York','2026-10-18',9*60).toISOString(),'2026-10-18T13:00:00.000Z');
 assert.equal(wallTime('America/Los_Angeles','2026-11-02',9*60).toISOString(),'2026-11-02T17:00:00.000Z');// after DST end
 assert.equal(daysBetween('2026-10-01','2026-10-08'),7);assert.equal(addDays('2026-12-31',1),'2027-01-01');
});
