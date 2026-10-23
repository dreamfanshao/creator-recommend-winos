// Local isolated smoke checks. Requires review server with scheduler disabled on :3110.
const fs=require('node:fs');
const env=require('dotenv').parse(fs.readFileSync('.env'));
const base='http://127.0.0.1:3110';
let cookie='';
async function call(path,body,method=body===undefined?'GET':'POST'){
 const r=await fetch(base+path,{method,headers:{...(cookie?{cookie}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
 if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
 const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={html:text.includes('<html')};}
 return {status:r.status,data};
}
(async()=>{
 console.log('unauthenticated',await call('/api/admin/dashboard'));
 console.log('login',await call('/api/admin/login',{username:env.ADMIN_USERNAME||'admin',password:env.ADMIN_PASSWORD}));
 for(const path of ['dashboard','runs','accounts','proxies','hosts','procurement','jobs','ai','keys','feedback']){
  const r=await call('/api/admin/'+path);console.log('GET '+path,r.status,Array.isArray(r.data)?{rows:r.data.length}:{keys:Object.keys(r.data)});
 }
 const common={country:'US',timezone:'America/New_York',locale:'en-US'};
 console.log('bulk blank optional expiry',await call('/api/admin/proxies/bulk',{...common,lines:'192.0.2.10:1080:u:dummy',expiresAt:''}));
 console.log('bulk malformed encoding',await call('/api/admin/proxies/bulk',{...common,lines:'socks5://user:%ZZ@192.0.2.11:1080'}));
 console.log('bulk explicit HTTP',await call('/api/admin/proxies/bulk',{...common,lines:'http://user:dummy@192.0.2.12:1080'}));
 console.log('invalid host timezone save',await call('/api/admin/hosts',{name:'review-bad-tz',sshHost:'192.0.2.1',sshUser:'Administrator',keyPath:'/tmp/test-key',knownHostsPath:'/tmp/test-known',openTz:'Not/A_Timezone'}));
 console.log('hosts after invalid timezone',await call('/api/admin/hosts'));
 const recovered=JSON.parse(fs.readFileSync('.local-review/recovered-config.json'));
 const qwen=recovered.qwen_ui_config;
 if(qwen?.apiKey){const r=await call('/api/admin/ai',{apiKey:qwen.apiKey,model:qwen.model,enabled:true});console.log('Qwen imported',r.status,r.data.configured);}
 const duck=recovered.account_duck_config;
 if(duck?.password){const r=await call('/api/admin/procurement',{username:duck.username,password:duck.password,allowPurchase:false,autoPurchase:false,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:1000});console.log('supplier imported purchases disabled',r.status,r.data.allowPurchase);}
 const run=await call('/api/admin/runs',{request:'找美国做手机测评的个人博主',country:'US',target:1,skipWarmup:true});
 console.log('create real AI test',run.status,run.data.id);
 if(run.data.id){const r=await call('/api/admin/runs/'+run.data.id+'/advance',{});console.log('real Qwen planning',{status:r.status,state:r.data.state,message:r.data.message,attention:r.data.attention});console.log('cancel test',(await call('/api/admin/runs/'+run.data.id+'/cancel',{})).status);}
})().catch(e=>{console.error(e.name,e.message);process.exitCode=1;});
