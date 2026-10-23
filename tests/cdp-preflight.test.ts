// Narrow startup-tab guard + no profile leak on connect failure.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isStuckStartupPage,sanitizeStartupTargets,summarizeTargets,type CdpSession,type CdpTarget} from '../server/infra/cdp-preflight';
import {CloudPcClient,type HostRef} from '../server/infra/cloud-pc-client';
import {AppError} from '../server/core/errors';

/** Fake CDP: getTargets returns successive snapshots; records create/close. */
function fakeCdp(snapshots:CdpTarget[][],opts:{createFails?:boolean}={}){
 const sent:{method:string;params?:any}[]=[];let i=0;
 const cdp:CdpSession={send:async(method,params)=>{sent.push({method,params});
  if(method==='Target.getTargets')return {targetInfos:snapshots[Math.min(i++,snapshots.length-1)]} as any;
  if(method==='Target.createTarget'){if(opts.createFails)throw new Error('nope');return {targetId:'new'} as any;}
  if(method==='Target.closeTarget')return {success:true} as any;
  throw new Error('unexpected '+method);},close:()=>{}};
 return {cdp,sent,closed:()=>sent.filter(s=>s.method==='Target.closeTarget').map(s=>s.params.targetId),created:()=>sent.filter(s=>s.method==='Target.createTarget').length};
}
const noSleep={sleep:async()=>{}};
const page=(targetId:string,url:string):CdpTarget=>({targetId,type:'page',url,title:''});

test('predicate is exact: only page targets with url "" or ":"',()=>{
 assert.equal(isStuckStartupPage(page('a','')),true);assert.equal(isStuckStartupPage(page('a',':')),true);
 for(const url of ['about:blank','chrome://newtab/','https://www.instagram.com/','chrome-extension://x/bg.html','devtools://devtools/x',' ','::'])assert.equal(isStuckStartupPage(page('a',url)),false,url);
 assert.equal(isStuckStartupPage({targetId:'w',type:'service_worker',url:''}),false);
});

test('closes only the stuck launch tab (observed BitBrowser case), never legitimate pages',async()=>{
 const targets=[page('stuck',':'),page('blank','about:blank'),page('user','https://www.instagram.com/'),page('ext','chrome-extension://abc/popup.html'),{targetId:'sw',type:'service_worker',url:''}];
 const f=fakeCdp([targets,targets]);
 const r=await sanitizeStartupTargets(f.cdp,noSleep);
 assert.deepEqual(f.closed(),['stuck']);assert.equal(f.created(),0);
 assert.deepEqual({closed:r.closed,created:r.created},{closed:1,created:0});
 assert.deepEqual(r.summary,{pages:4,emptyOrColon:1,aboutBlank:1,web:1,extension:1,other:0,nonPage:1});
});

test('a tab that is only briefly empty (navigating) is left alone',async()=>{
 const f=fakeCdp([[page('t1',''),page('blank','about:blank')],[page('t1','https://www.instagram.com/'),page('blank','about:blank')]]);
 const r=await sanitizeStartupTargets(f.cdp,noSleep);
 assert.deepEqual(f.closed(),[]);assert.equal(r.closed,0);
 const g=fakeCdp([[page('blank','about:blank')]]);// nothing suspicious: a single read, no settle wait
 assert.equal((await sanitizeStartupTargets(g.cdp,{sleep:async()=>{throw new Error('must not wait');}})).closed,0);
});

test('never leaves the browser without a page; aborts (closes nothing) when unstable',async()=>{
 const f=fakeCdp([[page('s','')],[page('s','')]]);
 const r=await sanitizeStartupTargets(f.cdp,noSleep);
 assert.equal(f.created(),1);assert.deepEqual(f.closed(),['s']);
 const createIdx=f.sent.findIndex(s=>s.method==='Target.createTarget'),closeIdx=f.sent.findIndex(s=>s.method==='Target.closeTarget');
 assert.ok(createIdx<closeIdx,'about:blank is created before closing the last page');assert.equal(r.created,1);
 const g=fakeCdp([[page('s','')],[page('s','')]],{createFails:true});
 await assert.rejects(sanitizeStartupTargets(g.cdp,noSleep),(e:any)=>e.code==='cdp_startup_target_unstable');assert.deepEqual(g.closed(),[]);
 const many=[1,2,3,4].map(i=>page('s'+i,':'));
 const h=fakeCdp([many,many]);
 await assert.rejects(sanitizeStartupTargets(h.cdp,noSleep),(e:any)=>e.code==='cdp_startup_target_unstable');assert.deepEqual(h.closed(),[]);
 assert.equal(JSON.stringify(summarizeTargets([page('x','https://www.instagram.com/secret_user/')])).includes('secret'),false);
});

// ---------- CloudPcClient wiring: guard off by default; failed connect closes only a profile it opened ----------
const host:HostRef={id:'h1',sshHost:'1.2.3.4',sshPort:22,sshUser:'a',keyPath:'/k',knownHostsPath:'/kh',bitApiPort:54345,maxOpen:3};
function client(opts:{alreadyRunning:boolean;connectFails?:boolean;preflight?:boolean}){
 const closes:string[]=[],preflights:string[]=[];const alive:Record<string,number>=opts.alreadyRunning?{p1:1}:{};
 const bit={alive:async(ids:string[])=>Object.fromEntries(ids.filter(i=>alive[i]).map(i=>[i,1])),detail:async()=>({}),open:async()=>({ws:'ws://127.0.0.1:61000/devtools/browser/x'}),close:async(id:string)=>{closes.push(id);}} as any;
 const page={url:()=>'about:blank',isClosed:()=>false};
 const pc=new CloudPcClient({tunnel:async(_h,remote)=>({localPort:40000+remote%100,remotePort:remote,alive:()=>true,close:()=>{}}),bit:()=>bit,countOpen:async()=>{},
  connect:async()=>{if(opts.connectFails)throw new Error('Timeout 20000ms exceeded');return {isConnected:()=>true,contexts:()=>[{pages:()=>[page],newPage:async()=>page}]} as any;},
  ...(opts.preflight?{preflight:async(ws:string)=>{preflights.push(ws);return {closed:1,created:0,summary:summarizeTargets([])};}}:{}),
  describeTargets:async()=>({pages:2,emptyOrColon:1,aboutBlank:1,web:0,extension:0,other:0,nonPage:0})});
 return {pc,closes,preflights};
}

test('connect failure closes a profile opened by this call, keeps a reused one, and reports target counts',async()=>{
 const fresh=client({alreadyRunning:false,connectFails:true});
 const e=await fresh.pc.acquire(host,'p1').then(()=>null,x=>x);
 assert.ok(e instanceof AppError);assert.equal(e.code,'cdp_connect_timeout');
 assert.deepEqual(e.details,{targets:{pages:2,emptyOrColon:1,aboutBlank:1,web:0,extension:0,other:0,nonPage:0}});
 assert.deepEqual(fresh.closes,['p1'],'the newly opened test profile is not leaked');
 const reused=client({alreadyRunning:true,connectFails:true});
 await assert.rejects(reused.pc.acquire(host,'p1'));
 assert.deepEqual(reused.closes,[],'an already-running profile is never closed');
});

test('preflight runs only when wired (guard off by default) and before Playwright connects',async()=>{
 const off=client({alreadyRunning:false});(await off.pc.acquire(host,'p1')).release();assert.deepEqual(off.preflights,[]);
 const on=client({alreadyRunning:false,preflight:true});(await on.pc.acquire(host,'p1')).release();
 assert.equal(on.preflights.length,1);assert.match(on.preflights[0],/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/x$/);
});
