import {spawn,type ChildProcess} from 'node:child_process';
import {createServer,createConnection} from 'node:net';
import {config} from '../config';
import {AppError} from '../core/errors';
import {log} from '../core/logger';

export type SshHost={sshHost:string;sshPort:number;sshUser:string;keyPath:string;knownHostsPath:string};

const hostPattern=/^(?:[a-zA-Z0-9-]{1,63}\.)*[a-zA-Z0-9-]{1,63}$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const pathPattern=/^[^\0\r\n]{1,400}$/;

/** Fixed argument vector, never a shell string: only loopback→loopback forwards, keys only, pinned host key. */
export function sshArgs(host:SshHost,localPort:number,remotePort:number,connectTimeoutS=config.ssh.connectTimeoutS){
 if(!hostPattern.test(host.sshHost)||!/^[a-zA-Z0-9._-]{1,64}$/.test(host.sshUser)||!pathPattern.test(host.keyPath)||!pathPattern.test(host.knownHostsPath))throw new AppError('invalid_host','宿主 SSH 配置格式无效');
 for(const port of [localPort,remotePort,host.sshPort])if(!Number.isInteger(port)||port<1||port>65535)throw new AppError('invalid_port','端口无效');
 if(!Number.isInteger(connectTimeoutS)||connectTimeoutS<1||connectTimeoutS>300)throw new AppError('invalid_timeout','SSH 连接超时无效');
 return ['-N','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o',`UserKnownHostsFile=${host.knownHostsPath}`,'-o','IdentitiesOnly=yes',
  '-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3','-o',`ConnectTimeout=${connectTimeoutS}`,
  '-p',String(host.sshPort),'-L',`127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,'-i',host.keyPath,`${host.sshUser}@${host.sshHost}`];
}

export async function reservePort(){
 return new Promise<number>((resolve,reject)=>{
  const server=createServer();server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>{const a=server.address();if(!a||typeof a==='string')return reject(new AppError('port_unavailable'));const port=a.port;server.close(e=>e?reject(e):resolve(port));});
 });
}

export async function probePort(port:number){
 return new Promise<boolean>(resolve=>{
  const socket=createConnection({host:'127.0.0.1',port});const done=(ok:boolean)=>{socket.destroy();resolve(ok);};
  socket.setTimeout(300);socket.once('connect',()=>done(true));socket.once('error',()=>done(false));socket.once('timeout',()=>done(false));
 });
}

/** How a tunnel ended after it was up (R40): by our close(), or on its own (ssh exited / errored). Redacted. */
export type TunnelEnd={at:number;byUs:boolean;kind:'exit'|'error';code:number|null;signal:string|null;sshError?:string|null};
/**
 * R84 (real 2026-10-22: tunnels ended with exit 255 and nobody could tell why — ssh's stderr was discarded): the last
 * lines ssh wrote to stderr, kept in a small buffer (always drained), with the key / known_hosts paths and the user name
 * removed; the host IP and ssh's own wording stay (e.g. "Connection reset by peer", "Operation timed out").
 */
export class SshErrorTail{
 private buf='';
 constructor(private host?:SshHost,private max=4000){}
 push(chunk:Buffer|string){this.buf=(this.buf+String(chunk)).slice(-this.max);}
 text(){
  let t=this.buf;
  for(const secret of [this.host?.keyPath,this.host?.knownHostsPath].filter((x):x is string=>!!x))t=t.split(secret).join('<path>');
  if(this.host?.sshUser)t=t.split(`${this.host.sshUser}@`).join('<user>@');
  t=t.replace(/(?:[A-Za-z]:)?(?:[\\/][^\s'"]+){2,}/g,'<path>');
  const lines=t.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).slice(-3).map(l=>l.slice(0,200));
  return lines.length?lines.join(' | '):null;
 }
}
export interface Tunnel{readonly localPort:number;readonly remotePort:number;alive():boolean;close():void;ended?():TunnelEnd|null}
export type TunnelFactory=(host:SshHost,remotePort:number)=>Promise<Tunnel>;
export type TunnelDeps={reservePort:()=>Promise<number>;spawn:(args:string[])=>ChildProcess;probe:(port:number)=>Promise<boolean>;timeoutMs:number;connectTimeoutS:number;now:()=>number};

class SshTunnel implements Tunnel{
 private broken=false;
 private closing=false;
 private readyAt:number|null=null;
 private end:TunnelEnd|null=null;
 constructor(readonly localPort:number,readonly remotePort:number,private child:ChildProcess,private now:()=>number=Date.now,private errors:SshErrorTail=new SshErrorTail()){
  child.on('error',()=>{this.broken=true;this.ended_('error',null,null);});
  child.once('exit',(code,signal)=>{this.broken=true;this.ended_('exit',typeof code==='number'?code:null,signal??null);});
 }
 /** R40 lifecycle: logged once, only for a tunnel that was ready — an unexpected end vs our own close. */
 private ended_(kind:'exit'|'error',code:number|null,signal:string|null){
  if(this.end)return;
  const sshError=this.errors.text();
  this.end={at:this.now(),byUs:this.closing,kind,code,signal,...(sshError?{sshError}:{})};
  if(this.readyAt===null)return;
  const aliveMs=this.end.at-this.readyAt;
  if(this.closing)log.info('ssh_tunnel_closed',{remotePort:this.remotePort,aliveMs});
  else log.warn('ssh_tunnel_down',{remotePort:this.remotePort,aliveMs,kind,exitCode:code,signal,sshError:this.end.sshError});
 }
 markReady(){this.readyAt=this.now();}
 ended(){return this.end;}
 alive(){return !this.broken&&this.child.exitCode===null&&this.child.signalCode===null;}
 close(){this.closing=true;if(this.alive())this.child.kill('SIGTERM');}
}

/** Coarse duration bucket for logs/diagnostics. */
export function durationBucket(ms:number){return ms<5000?'lt5s':ms<12000?'5to12s':ms<35000?'12to35s':'ge35s';}

/**
 * Opens `ssh -N -L`; ready only after two consecutive successful TCP probes of the local listener.
 * Logs ssh_tunnel_ready / ssh_tunnel_failed with elapsed ms, a bucket and the failure phase
 * (spawn_error | process_exited | not_listening). No host key, key path or credentials are logged.
 */
export async function openSshTunnel(host:SshHost,remotePort:number,overrides:Partial<TunnelDeps>={}):Promise<Tunnel>{
 const deps:TunnelDeps={reservePort,spawn:args=>spawn('ssh',args,{shell:false,stdio:['ignore','ignore','pipe']}),probe:probePort,
  timeoutMs:config.ssh.readyTimeoutMs,connectTimeoutS:config.ssh.connectTimeoutS,now:Date.now,...overrides};
 const started=deps.now();
 const port=await deps.reservePort();
 let phase:'spawn_error'|'process_exited'|'not_listening'='not_listening',exitCode:number|null=null;
 const child=deps.spawn(sshArgs(host,port,remotePort,deps.connectTimeoutS));
 const errors=new SshErrorTail(host);child.stderr?.on('data',c=>errors.push(c));child.stderr?.on('error',()=>{});
 child.on('error',()=>{phase='spawn_error';});child.once('exit',code=>{if(phase!=='spawn_error')phase='process_exited';exitCode=typeof code==='number'?code:null;});
 const tunnel=new SshTunnel(port,remotePort,child,deps.now,errors);
 try{
  const until=started+deps.timeoutMs;let ready=0;
  while(deps.now()<until){
   if(!tunnel.alive())break;
   ready=await deps.probe(port)?ready+1:0;
   if(ready>=2&&tunnel.alive()){tunnel.markReady();const elapsedMs=deps.now()-started;log.info('ssh_tunnel_ready',{remotePort,elapsedMs,bucket:durationBucket(elapsedMs)});return tunnel;}
   await new Promise(r=>setTimeout(r,150));
  }
 }catch{/* fall through */}
 tunnel.close();
 const elapsedMs=deps.now()-started;
 // the exit (and its last stderr lines) may arrive a moment after the probes gave up
 await new Promise(r=>setTimeout(r,200));
 const sshError=errors.text();
 log.warn('ssh_tunnel_failed',{remotePort,elapsedMs,bucket:durationBucket(elapsedMs),phase,exitCode,sshError});
 throw new AppError('ssh_unavailable',`SSH 隧道未建立（${phase}，${Math.round(elapsedMs/1000)} 秒${sshError?`；ssh：${sshError}`:''}）：检查宿主地址、密钥、known_hosts 与安全组`,502,{phase,elapsedMs,exitCode,sshError});
}
