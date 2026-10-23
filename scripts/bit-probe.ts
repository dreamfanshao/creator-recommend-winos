// Milestone M1: verify the installed BitBrowser Local API contract through the SSH tunnel.
// Usage: pnpm bit:probe -- --host 124.156.141.30 --user Administrator --key ~/.ssh/igcloud --known ~/.ssh/igcloud_known_hosts [--profile <id>]
// Required calls must return HTTP 2xx, a JSON object and success===true; otherwise the exit code is 1.
// Output is redacted (shapes, counts, sanitized messages): no tokens, no full ws URL, no profile/account lists.
// Read-only unless --profile is given (then it opens that profile once; this counts toward the daily open quota).
import {openSshTunnel} from '../server/infra/ssh-tunnel';
import {probeSteps,runProbe} from '../server/infra/bit-probe';

const arg=(k:string,d='')=>{const i=process.argv.indexOf('--'+k);return i>0?process.argv[i+1]:d;};

(async()=>{
 const tunnel=await openSshTunnel({sshHost:arg('host'),sshPort:Number(arg('port','22')),sshUser:arg('user','Administrator'),keyPath:arg('key'),knownHostsPath:arg('known')},Number(arg('bit-port','54345')));
 try{
  const headers:Record<string,string>={'content-type':'application/json'};
  if(process.env.BIT_TOKEN)headers[process.env.BIT_TOKEN_HEADER??'x-api-key']=process.env.BIT_TOKEN;
  const summary=await runProbe(probeSteps(arg('profile')||undefined),async(path,body)=>{
   const r=await fetch(`http://127.0.0.1:${tunnel.localPort}${path}`,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(path==='/browser/open'?60000:15000)});
   return {status:r.status,text:await r.text()};
  });
  for(const r of summary.results)console.log(JSON.stringify({path:r.path,ok:r.ok,http:r.httpStatus,reason:r.reason,message:r.message,shape:r.shape,...(r.extra?{extra:r.extra}:{})}));
  if(summary.skipped.length)console.log(JSON.stringify({skipped:summary.skipped,why:'earlier required call failed'}));
  console.log(summary.pass?'M1 probe: PASS':`M1 probe: FAIL (${summary.failed.join(', ')})`);
  if(!summary.pass)process.exitCode=1;
 }finally{tunnel.close();}
})().catch(e=>{console.error('probe failed:',e?.code??'',String(e?.message??e).slice(0,200));process.exitCode=1;});
