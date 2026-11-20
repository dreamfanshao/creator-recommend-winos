import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sshArgs} from '../server/infra/ssh-tunnel';
import {BitBrowserClient,forwardedCdp,profilePayload,validateCdpEndpoint} from '../server/infra/bitbrowser-client';
import {judgeEgress,parseProbe} from '../server/infra/egress';
import {CloudPcClient,type HostRef} from '../server/infra/cloud-pc-client';
import {AppError} from '../server/core/errors';

const host:HostRef={id:'h1',sshHost:'47.1.2.3',sshPort:22,sshUser:'Administrator',keyPath:'/k/igcloud',knownHostsPath:'/k/known_hosts',bitApiPort:54345,maxOpen:2};

test('ssh args: loopback-only forward, pinned host key, keys only, no shell',()=>{
 const args=sshArgs(host,15434,54345);
 assert.deepEqual(args.slice(args.indexOf('-L'),args.indexOf('-L')+2),['-L','127.0.0.1:15434:127.0.0.1:54345']);
 for(const o of ['BatchMode=yes','StrictHostKeyChecking=yes','ExitOnForwardFailure=yes','IdentitiesOnly=yes'])assert.ok(args.includes(o),o);
 assert.equal(args.at(-1),'Administrator@47.1.2.3');
 assert.throws(()=>sshArgs({...host,sshHost:'a b;rm -rf'},1,2));
 assert.throws(()=>sshArgs({...host,sshUser:'x;y'},15434,54345));
});

test('CDP endpoint must be a loopback DevTools URL and is rewritten to the local tunnel port',()=>{
 assert.deepEqual(validateCdpEndpoint('ws://127.0.0.1:61234/devtools/browser/abc-123'),{remotePort:61234,path:'/devtools/browser/abc-123'});
 assert.equal(forwardedCdp('ws://127.0.0.1:61234/devtools/browser/abc-123',40001),'ws://127.0.0.1:40001/devtools/browser/abc-123');
 for(const bad of ['ws://10.0.0.1:61234/devtools/browser/x','wss://127.0.0.1:1/devtools/browser/x','ws://127.0.0.1:61234/json','ws://u:p@127.0.0.1:1/devtools/browser/x'])assert.throws(()=>validateCdpEndpoint(bad),AppError,bad);
});

test('BitBrowser profile payload pins proxy, timezone and language (never IP-derived)',()=>{
 const p=profilePayload({name:'ig',remark:'r',proxy:{protocol:'socks5',host:'1.2.3.4',port:1080,username:'u',password:'p'},timezone:'America/New_York',locale:'en-US',coreVersion:'130',overrides:{webRTC:'2'}});
 assert.equal(p.proxyMethod,2);assert.equal(p.proxyType,'socks5');assert.equal(p.port,'1080');
 assert.equal(p.browserFingerPrint.isIpCreateTimeZone,false);assert.equal(p.browserFingerPrint.timeZone,'America/New_York');
 assert.equal(p.browserFingerPrint.languages,'en-US');assert.equal(p.browserFingerPrint.webRTC,'2');
 // R109: a random fingerprint once at creation (not per launch); no platform account unless one is given
 assert.equal(p.isRandomFinger,true);assert.equal(p.randomFingerprint,false);assert.equal((p as any).platform,undefined);assert.equal((p as any).userName,undefined);
 const q=profilePayload({name:'ig',remark:'r',proxy:{protocol:'socks5',host:'1.2.3.4',port:1080,username:'u',password:'p'},timezone:'UTC',locale:'en-US',coreVersion:'130',login:{userName:'acc',password:'pw',totpSecret:'JBSWY3DPEHPK3PXP'}}) as any;
 assert.deepEqual({platform:q.platform,userName:q.userName,password:q.password,faSecretKey:q.faSecretKey},{platform:'https://www.instagram.com/',userName:'acc',password:'pw',faSecretKey:'JBSWY3DPEHPK3PXP'});
 assert.equal('faSecretKey' in (profilePayload({name:'ig',remark:'r',proxy:{protocol:'socks5',host:'h',port:1,username:'',password:''},timezone:'UTC',locale:'en-US',coreVersion:'130',login:{userName:'acc',password:'pw',totpSecret:''}}) as any),false,'no 2FA key → no field');
});

test('BitBrowser client: envelope, rejections, auth header and open receipt validation',async()=>{
 const calls:{url:string;body:any;headers:any}[]=[];
 const reply=(data:any)=>new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
 const fake=(async(url:any,init:any)=>{calls.push({url,body:JSON.parse(init.body),headers:init.headers});
  if(url.endsWith('/browser/update'))return reply({success:true,data:{id:'2c9c29a28a1b2c3d'}});
  if(url.endsWith('/browser/open'))return reply({success:true,data:{ws:'ws://127.0.0.1:62000/devtools/browser/zz',http:'127.0.0.1:62000',pid:4242}});
  if(url.endsWith('/checkagent'))return reply({success:true,data:{success:true,data:{ip:'8.8.4.4',countryCode:'us',timeZone:'America/Chicago'}}});
  if(url.endsWith('/browser/close'))return reply({success:false,msg:'browser not open'});
  return reply({success:true,data:{}});
 }) as typeof fetch;
 const bit=new BitBrowserClient(40000,{header:'x-api-key',value:'secret'},fake);
 assert.equal(await bit.createProfile({name:'n',remark:'r',proxy:{protocol:'socks5',host:'h',port:1,username:'',password:''},timezone:'UTC',locale:'en-US',coreVersion:'130'}),'2c9c29a28a1b2c3d');
 assert.equal((await bit.open('2c9c29a28a1b2c3d')).ws,'ws://127.0.0.1:62000/devtools/browser/zz');
 assert.deepEqual(await bit.checkProxy({protocol:'socks5',host:'h',port:1,username:'',password:''}),{ip:'8.8.4.4',country:'US',timezone:'America/Chicago',raw:{}});
 await assert.rejects(bit.close('x'),(e:any)=>e.code==='bit_rejected');
 assert.equal(calls[0].url,'http://127.0.0.1:40000/browser/update');assert.equal(calls[0].headers['x-api-key'],'secret');
 const broken=new BitBrowserClient(1,undefined,(async()=>new Response('{"success":true,"data":{"ws":"ws://8.8.8.8:1/devtools/browser/x"}}'))as any);
 await assert.rejects(broken.open('x'),(e:any)=>e.code==='bit_contract_mismatch');
});

test('egress judgement: host IP, country, changed static IP, timezone and language all stop the session',()=>{
 const want={country:'US',timezone:'America/New_York',locale:'en-US',exitIp:null,hostPublicIp:'47.1.2.3'};
 const browser={timezone:'America/New_York',language:'en-US'};
 assert.deepEqual(parseProbe('{"ip":"73.1.2.3","country":"US","timezone":"America/New_York"}'),{ip:'73.1.2.3',country:'US',timezone:'America/New_York'});
 assert.deepEqual(parseProbe('{"query":"73.1.2.3","countryCode":"US"}'),{ip:'73.1.2.3',country:'US',timezone:null});
 assert.throws(()=>parseProbe('<html>'),(e:any)=>e.code==='egress_unverified');
 assert.equal(judgeEgress({ip:'73.1.2.3',country:'US',timezone:null},browser,want).firstExitIp,true);
 assert.throws(()=>judgeEgress({ip:'47.1.2.3',country:'HK',timezone:null},browser,want),(e:any)=>e.code==='egress_host_ip');
 assert.throws(()=>judgeEgress({ip:'73.1.2.3',country:'HK',timezone:null},browser,want),(e:any)=>e.code==='egress_mismatch');
 assert.throws(()=>judgeEgress({ip:'73.9.9.9',country:'US',timezone:null},browser,{...want,exitIp:'73.1.2.3'}),(e:any)=>e.code==='egress_mismatch');
 assert.throws(()=>judgeEgress({ip:'73.1.2.3',country:'US',timezone:null},{timezone:'Asia/Hong_Kong',language:'en-US'},want),(e:any)=>e.code==='fingerprint_mismatch');
 assert.throws(()=>judgeEgress({ip:'73.1.2.3',country:'US',timezone:null},{timezone:'America/New_York',language:'zh-CN'},want),(e:any)=>e.code==='fingerprint_mismatch');
});

function fakeBrowser(){
 const page={url:()=>'about:blank',isClosed:()=>false,close:async()=>{}};
 const context={pages:()=>[page],newPage:async()=>page};
 return {isConnected:()=>true,contexts:()=>[context],close:async()=>{throw new Error('browser.close must never be called');}} as any;
}

test('CloudPcClient: one API tunnel, one CDP tunnel per profile, open quota, reuse, LRU eviction',async()=>{
 const tunnels:{remote:number;closed:boolean}[]=[];let port=41000;
 const alive:Record<string,number>={};const opens:string[]=[],closes:string[]=[];let quota=0;
 const bit={alive:async(ids:string[])=>Object.fromEntries(ids.filter(i=>alive[i]).map(i=>[i,alive[i]])),detail:async()=>({}),
  open:async(id:string)=>{opens.push(id);alive[id]=1;return {ws:`ws://127.0.0.1:${60000+opens.length}/devtools/browser/${id}`};},
  close:async(id:string)=>{closes.push(id);delete alive[id];}} as any;
 const pc=new CloudPcClient({tunnel:async(_h,remote)=>{const t={remote,closed:false};tunnels.push(t);return {localPort:port++,remotePort:remote,alive:()=>!t.closed,close:()=>{t.closed=true;}};},
  connect:async()=>fakeBrowser(),bit:()=>bit,countOpen:async()=>{if(++quota>3)throw new AppError('daily_open_quota','x');}});
 const a=await pc.acquire(host,'profileA');
 await assert.rejects(pc.acquire(host,'profileA'),(e:any)=>e.code==='profile_busy');
 a.release();
 const again=await pc.acquire(host,'profileA');again.release();
 assert.deepEqual(opens,['profileA']);assert.equal(quota,1);
 assert.equal(tunnels.filter(t=>t.remote===54345).length,1,'single API tunnel');
 const b=await pc.acquire(host,'profileB');b.release();
 const c=await pc.acquire(host,'profileC');// maxOpen=2 → evicts LRU profileA through Bit /browser/close
 assert.deepEqual(closes,['profileA']);c.release();
 await assert.rejects(pc.acquire(host,'profileA'),(e:any)=>e.code==='daily_open_quota');
 pc.shutdown();assert.ok(tunnels.every(t=>t.closed));
});

test('CloudPcClient: a binding to a deleted BitBrowser window stops before evicting, counting or opening anything',async()=>{
 const calls:string[]=[];let counted=0;
 const host:HostRef={id:'h',sshHost:'1.2.3.4',sshPort:22,sshUser:'a',keyPath:'/k',knownHostsPath:'/kh',bitApiPort:54345,maxOpen:1};
 const mk=(signedIn:boolean)=>{
  const bit={alive:async(ids:string[])=>{calls.push('alive:'+ids.join(','));return {};},
   detail:async()=>{calls.push('detail');throw new AppError('bit_rejected','比特拒绝请求：x',502);},
   loginCheck:async()=>{calls.push('loginCheck');if(!signedIn)throw new AppError('bit_rejected','token 失效',502);return {profiles:1};},
   open:async()=>{calls.push('open');return {ws:'ws://127.0.0.1:1/devtools/browser/x'};},close:async(id:string)=>{calls.push('close:'+id);}} as any;
  return new CloudPcClient({tunnel:async(_h,r)=>({localPort:40001,remotePort:r,alive:()=>true,close:()=>{}}),bit:()=>bit,countOpen:async()=>{counted++;},connect:async()=>{throw new Error('no connect');}});
 };
 await assert.rejects(mk(true).acquire(host,'old-deleted'),(e:any)=>e.code==='bit_profile_missing'&&/未新建环境/.test(e.message));
 assert.deepEqual(calls,['alive:old-deleted','detail','loginCheck']);assert.equal(counted,0);
 // Signed-out client: every call is refused, so "missing" is not claimed; the original refusal surfaces, still nothing opened.
 calls.length=0;
 await assert.rejects(mk(false).acquire(host,'old-deleted'),(e:any)=>e.code==='bit_rejected');
 assert.deepEqual(calls,['alive:old-deleted','detail','loginCheck']);assert.equal(counted,0);
});
