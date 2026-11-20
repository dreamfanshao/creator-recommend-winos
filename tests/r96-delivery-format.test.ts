// R96 (real 2026-10-23, order cbb53d38): the supplier's other product delivers "username|password|2FA|||||". Both delivery
// formats are read; anything else (extra non-empty fields, a missing field, a bad secret) is refused, never merged.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDuckDelivery} from '../server/procurement/account-duck-client';

const SECRET='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
test('both formats: "user:pass:2FA|||||" and "user|pass|2FA|||||" (also without the empty suffix)',()=>{
 assert.deepEqual(parseDuckDelivery(`old_user1:Pw1abcdefg:${SECRET}|||||`,1),[{username:'old_user1',password:'Pw1abcdefg',twoFactor:SECRET}]);
 assert.deepEqual(parseDuckDelivery(`new_user_2026_abcdefg|Pw2abcdefg|${SECRET}|||||`,1),[{username:'new_user_2026_abcdefg',password:'Pw2abcdefg',twoFactor:SECRET}]);
 assert.deepEqual(parseDuckDelivery(`new_user3|Pw3:with:colon|${SECRET}`,1),[{username:'new_user3',password:'Pw3:with:colon',twoFactor:SECRET}],'a colon inside a piped password stays in the password');
 assert.equal(parseDuckDelivery(`a_one|p1|${SECRET}|||||\nb_two:p2:${SECRET}|||||`,2).length,2);
});
// R114 (real 2026-10-27, order ae647cce): a third product delivers "username-----password-----2FA"
test('the dashed format "user-----pass-----2FA" is read; a fourth field, an empty one or a broken run of dashes is refused',()=>{
 assert.deepEqual(parseDuckDelivery(`jp_user123-----Pw4aBcDeF9-----${SECRET}`,1),[{username:'jp_user123',password:'Pw4aBcDeF9',twoFactor:SECRET}]);
 assert.deepEqual(parseDuckDelivery(`jp_user124-----Pw-with:dash-----${SECRET}`,1),[{username:'jp_user124',password:'Pw-with:dash',twoFactor:SECRET}],'single dashes and colons stay in the password');
 for(const bad of [`u1-----p1-----${SECRET}-----x`,`u1----------${SECRET}`,`u1-----p1`,`u1-----p1-----not-a-secret`])
  assert.throws(()=>parseDuckDelivery(bad,1),(e:any)=>/delivery_/.test(e.code??e.message),bad);
});
test('refused: extra non-empty field, missing field, bad secret, wrong count',()=>{
 for(const bad of [`u1|p1|${SECRET}|extra||||`,`u1|p1`,`u1|p1|not-a-secret|||||`,`u1|p1|${SECRET}||||||||`])
  assert.throws(()=>parseDuckDelivery(bad,1),(e:any)=>/delivery_/.test(e.code??e.message),bad);
 assert.throws(()=>parseDuckDelivery(`u1|p1|${SECRET}|||||`,2),(e:any)=>/delivery_count/.test(e.code??e.message));
});
