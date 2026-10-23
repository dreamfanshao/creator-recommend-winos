// Recheck the running isolated review server after fixes; no external requests or purchases.
const assert=require('node:assert/strict'),fs=require('node:fs');
const env=require('dotenv').parse(fs.readFileSync('.env'));
let cookie='';
async function api(path,body,method=body===undefined?'GET':'POST'){
 const r=await fetch('http://127.0.0.1:3110/api/admin'+path,{method,headers:{...(cookie?{cookie}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
 if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
 return {status:r.status,data:await r.json()};
}
(async()=>{
 assert.equal((await api('/login',{username:env.ADMIN_USERNAME||'admin',password:env.ADMIN_PASSWORD})).status,201);
 const host={name:'regression-host',sshHost:'192.0.2.100',sshUser:'Administrator',keyPath:'/tmp/review-key',knownHostsPath:'/tmp/review-known',enabled:false};
 assert.equal((await api('/hosts',{...host,openTz:'Not/A_Timezone'})).status,400);
 const legacy=await api('/hosts');assert.equal(legacy.status,200);assert.ok(legacy.data.some(h=>h.open_tz==='Not/A_Timezone'&&h.tz_valid===false));
 console.log('PASS R1: reject invalid timezone; legacy bad host does not break listing');
 const p={country:'US',timezone:'America/Chicago',locale:'en-US',protocol:'http'};
 const port=20000+Math.floor(Math.random()*20000);
 const blank=await api('/proxies/bulk',{...p,lines:`192.0.2.101:${port}:review:dummy`,expiresAt:''});assert.equal(blank.status,201);assert.equal(blank.data[0].ok,true);
 console.log('PASS R2: cleared optional expiry imports successfully');
 const mixed=await api('/proxies/bulk',{...p,lines:`socks5://user:%ZZ@192.0.2.102:${port}\nhttp://user:dummy@192.0.2.103:${port}`});assert.equal(mixed.status,201);assert.equal(mixed.data[0].ok,false);assert.equal(mixed.data[1].ok,true);
 console.log('PASS R3: invalid encoding is a row error, next row imports');
 const h=await api('/hosts',{...host,bitToken:{header:'x-review-key',value:'review-placeholder-secret'}});assert.equal(h.status,201);
 const list=await api('/hosts');const saved=list.data.find(v=>v.id===h.data.id);assert.equal(saved.has_token,true);assert.equal(saved.key_path,host.keyPath);assert.ok(!JSON.stringify(list).includes('review-placeholder-secret'));
 assert.equal((await api('/hosts/'+h.data.id,{...host,name:'edited regression-host'},'PUT')).status,200);
 assert.equal((await api('/hosts')).data.find(v=>v.id===h.data.id).has_token,true);
 assert.equal((await api('/hosts/'+h.data.id,{...host,bitToken:null},'PUT')).status,200);
 assert.equal((await api('/hosts')).data.find(v=>v.id===h.data.id).has_token,false);
 console.log('PASS R7: host edit preserves token, explicit clear works, no token disclosure');
 const duck=await api('/procurement');assert.equal(duck.data.purchaseEnabled,false);assert.equal(duck.data.autoPurchase,false);
 assert.equal((await api('/procurement/orders')).data.length,0);
 console.log('PASS: real/automatic purchases disabled and no orders created');
 const run=await api('/runs/afa91bd7-2065-46e3-9e4b-45c238e3ead2');assert.equal(run.data.state,'cancelled');assert.ok(run.data.profile?.themeId);
 const usage=await api('/runs/afa91bd7-2065-46e3-9e4b-45c238e3ead2/usage');console.log('Real Qwen prior smoke evidence',usage.data);
})().catch(e=>{console.error('FAIL',e.message);process.exitCode=1;});
