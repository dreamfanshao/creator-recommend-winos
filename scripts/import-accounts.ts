// Imports Instagram accounts from a local "用户名:密码:2FA" file into the RUNNING server, in file order (top to bottom),
// through the admin import endpoint (the only writer of the database). Existing usernames are skipped.
// Prints counts only — never a username, password or 2FA secret.
// Usage: scripts/node.sh node_modules/tsx/dist/cli.mjs scripts/import-accounts.ts [file=accounts.txt] [--country=US]
import {readFileSync} from 'node:fs';
import {config} from '../server/config';

process.env.NO_PROXY='127.0.0.1,localhost';process.env.no_proxy=process.env.NO_PROXY;
const args=process.argv.slice(2),file=args.find(a=>!a.startsWith('--'))??'accounts.txt';
const country=args.find(a=>a.startsWith('--country='))?.slice('--country='.length);
const lines=readFileSync(file,'utf8').split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
const base=`http://${config.host==='0.0.0.0'?'127.0.0.1':config.host}:${config.port}`;
(async()=>{
 const login=await fetch(`${base}/api/admin/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:config.adminUsername,password:config.adminPassword})});
 if(!login.ok)throw new Error(`admin login failed (${login.status})`);
 const cookie=(login.headers.get('set-cookie')??'').split(';')[0];
 const r=await fetch(`${base}/api/admin/accounts/import`,{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({lines:lines.join('\n'),...(country?{country}:{})})});
 const body:any=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error(`import failed (${r.status} ${body?.code??''})`);
 console.log(JSON.stringify({lines:lines.length,added:body.added,skipped:body.skipped}));
})().catch(e=>{console.error(String(e instanceof Error?e.message:e).slice(0,200));process.exitCode=1;});
