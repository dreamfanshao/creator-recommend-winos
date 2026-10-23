import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateResponse,probeSteps,runProbe,sanitizeMessage,type ProbeTransport} from '../server/infra/bit-probe';

const reply=(map:Record<string,{status:number;body:unknown}|Error>):ProbeTransport=>async path=>{
 const r=map[path];if(!r)throw new Error('unexpected '+path);if(r instanceof Error)throw r;
 return {status:r.status,text:typeof r.body==='string'?r.body:JSON.stringify(r.body)};
};

test('real not-logged-in remote responses fail the probe (HTTP 200 + success:false is not M1 success)',async()=>{
 const calls:string[]=[];
 const transport:ProbeTransport=async(path,body)=>{calls.push(path);return reply({
  '/health':{status:200,body:{success:true,data:'ok'}},
  '/browser/list':{status:200,body:{success:false,msg:'token 失效，请检查登录状态'}},
 })(path,body);};
 const s=await runProbe(probeSteps('2c9c29a28a1b2c3d4e5f'),transport);
 assert.equal(s.pass,false);assert.deepEqual(s.failed,['/browser/list']);
 assert.equal(s.results[0].ok,true);
 assert.deepEqual({reason:s.results[1].reason,message:s.results[1].message,http:s.results[1].httpStatus},{reason:'success_false',message:'token 失效，请检查登录状态',http:200});
 assert.deepEqual(calls,['/health','/browser/list'],'no detail/open after a failed required call');
 assert.deepEqual(s.skipped,['/browser/detail','/browser/pids/alive','/browser/open']);
});

test('logged-in success passes; output has shapes and counts only, never list values or the full ws URL',async()=>{
 const ws='ws://127.0.0.1:61234/devtools/browser/0f6c2a11-secret-browser-id';
 const s=await runProbe(probeSteps('2c9c29a28a1b2c3d4e5f'),reply({
  '/health':{status:200,body:{success:true,data:'ok'}},
  '/browser/list':{status:200,body:{success:true,data:{list:[{id:'2c9c29a28a1b2c3d4e5f',name:'ig-acc-secret',proxyPassword:'p@ss'}],totalNum:1}}},
  '/browser/detail':{status:200,body:{success:true,data:{id:'2c9c29a28a1b2c3d4e5f',proxyUserName:'user-secret'}}},
  '/browser/pids/alive':{status:200,body:{success:true,data:{'2c9c29a28a1b2c3d4e5f':4242}}},
  '/browser/open':{status:200,body:{success:true,data:{ws,http:'127.0.0.1:61234',pid:4242}}},
 }));
 assert.equal(s.pass,true);assert.deepEqual(s.failed,[]);
 const printed=JSON.stringify(s.results);
 for(const secret of ['ig-acc-secret','p@ss','user-secret','61234','0f6c2a11','2c9c29a28a1b2c3d4e5f',ws])assert.equal(printed.includes(secret),false,secret);
 assert.deepEqual((s.results[1].shape as any).data.list,{array:1,item:{id:'string',name:'string',proxyPassword:'string'}});
 assert.deepEqual((s.results[3].shape as any).data,{map:1,value:'number'});
 assert.equal(s.results[4].extra!.ws,'valid loopback /devtools/browser/[redacted]');
});

test('each failure mode is a non-pass with a reason code',()=>{
 const step={path:'/health',body:{},required:true};
 assert.equal(evaluateResponse(step,500,'{"success":true}').reason,'http_500');
 assert.equal(evaluateResponse(step,200,'<html>').reason,'invalid_json');
 assert.equal(evaluateResponse(step,200,'[1,2]').reason,'not_object');
 assert.equal(evaluateResponse(step,200,'{"data":"x"}').reason,'success_missing');
 assert.equal(evaluateResponse(step,200,'{"success":"true"}').reason,'success_missing','string "true" is not success');
 assert.equal(evaluateResponse(step,null,null,'connect ECONNREFUSED 127.0.0.1:40001').reason,'network');
 const open={path:'/browser/open',body:{},required:true};
 assert.equal(evaluateResponse(open,200,JSON.stringify({success:true,data:{ws:'ws://10.0.0.5:61234/devtools/browser/x'}})).reason,'ws_invalid');
 assert.equal(evaluateResponse(open,200,JSON.stringify({success:true,data:{}})).reason,'ws_invalid');
});

test('messages are sanitized: tokens and URLs never printed',()=>{
 assert.equal(sanitizeMessage('token 失效，请检查登录状态'),'token 失效，请检查登录状态');
 const m=sanitizeMessage('bad token eyJhbGciOiJIUzI1NiJ9abcdefghijk at ws://127.0.0.1:61234/devtools/browser/abc')!;
 assert.doesNotMatch(m,/eyJhbGci|61234|devtools/);assert.match(m,/\[redacted\]/);assert.match(m,/\[url\]/);
 assert.equal(sanitizeMessage(42),null);assert.ok(sanitizeMessage('x'.repeat(500))!.length<=120);
});
