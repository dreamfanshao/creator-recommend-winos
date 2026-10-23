// R84 (user decision 2026-10-22): when the SSH tunnel fails or ends, the last lines ssh wrote to stderr are kept
// (paths and the user name removed, the host IP kept) in the log and the failure details; a host that cannot be reached
// before a session never ends a get-recommendations run. Fakes only; nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {openSshTunnel,SshErrorTail} from '../server/infra/ssh-tunnel';
import {SESSION_DROP} from '../server/services/explore-training.service';

const host={sshHost:'124.156.141.30',sshPort:22,sshUser:'Administrator',keyPath:'/Users/someone/.ssh/winhost_ed25519',knownHostsPath:'/Users/someone/.ssh/known_hosts_winhost'};

test('the stderr tail: last 3 lines, key / known_hosts paths and the user name removed, the IP and ssh\'s wording kept',()=>{
 const t=new SshErrorTail(host);
 t.push('debug noise\nWarning: Identity file /Users/someone/.ssh/winhost_ed25519 not accessible\n');
 t.push('Administrator@124.156.141.30: Permission denied (publickey).\nkex_exchange_identification: read: Connection reset by peer\n');
 t.push('Connection reset by 124.156.141.30 port 22\n');
 const s=t.text()!;
 assert.equal(s.split(' | ').length,3);
 assert.doesNotMatch(s,/winhost_ed25519|known_hosts_winhost|Administrator|\/Users\//);
 assert.match(s,/<user>@124\.156\.141\.30: Permission denied \(publickey\)/);assert.match(s,/Connection reset by 124\.156\.141\.30 port 22$/);
 assert.equal(new SshErrorTail(host).text(),null);
});

test('a tunnel that fails to come up reports ssh\'s own last lines in the error (details.sshError and the message)',async()=>{
 const child:any=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill(){},stderr:new EventEmitter()});
 const pending=openSshTunnel(host,54345,{reservePort:async()=>40011,spawn:()=>{setTimeout(()=>{child.stderr.emit('data',Buffer.from('ssh: connect to host 124.156.141.30 port 22: Operation timed out\r\n'));child.exitCode=255;child.emit('exit',255,null);},20);return child;},probe:async()=>false,timeoutMs:2000,connectTimeoutS:5});
 await assert.rejects(pending,(e:any)=>e.code==='ssh_unavailable'&&e.details.exitCode===255&&e.details.phase==='process_exited'
  &&e.details.sshError==='ssh: connect to host 124.156.141.30 port 22: Operation timed out'&&/ssh：ssh: connect to host 124\.156\.141\.30 port 22: Operation timed out/.test(e.message));
});

test('a ready tunnel that later ends keeps ssh\'s last lines in its end record',async()=>{
 const child:any=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill(){},stderr:new EventEmitter()});
 const t=await openSshTunnel(host,53399,{reservePort:async()=>40012,spawn:()=>child,probe:async()=>true,timeoutMs:2000,connectTimeoutS:5});
 child.stderr.emit('data','client_loop: send disconnect: Broken pipe\n');child.exitCode=255;child.emit('exit',255,null);
 assert.deepEqual({code:t.ended()?.code,byUs:t.ended()?.byUs,sshError:t.ended()?.sshError},{code:255,byUs:false,sshError:'client_loop: send disconnect: Broken pipe'});
});

test('host not reachable before a session (ssh_unavailable / bit_unreachable) is retried like a dropped session',()=>{
 for(const c of ['ssh_unavailable','bit_unreachable'])assert.ok(SESSION_DROP.errors.includes(c),c);
});
