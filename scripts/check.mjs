// Repeatable local check without pnpm (R8): typecheck ×3, tests, server build, web build.
// Uses whatever node runs this script and the binaries under ./node_modules (works with the dev symlink
// and with a normal `pnpm install --frozen-lockfile`). Usage: node scripts/check.mjs [--no-build]
import {spawnSync} from 'node:child_process';
import {existsSync,readdirSync,rmSync} from 'node:fs';
import {testReport} from './check-report.mjs';
const node=process.execPath;
const bin={tsc:'node_modules/typescript/bin/tsc',tsx:'node_modules/tsx/dist/cli.mjs',vite:'node_modules/vite/bin/vite.js'};
for(const [name,path] of Object.entries(bin))if(!existsSync(path)){console.error(`missing ${name} (${path}). Run pnpm install --frozen-lockfile first.`);process.exit(1);}
const tests=readdirSync('tests').filter(f=>f.endsWith('.test.ts')).map(f=>'tests/'+f);
const steps=[
 ['typecheck web',[bin.tsc,'--noEmit','-p','tsconfig.json']],
 ['typecheck server',[bin.tsc,'-p','tsconfig.server.json','--noEmit']],
 ['typecheck tests',[bin.tsc,'-p','tsconfig.tests.json','--noEmit']],
 ['tests',[bin.tsx,'--tsconfig','tsconfig.server.json','--test','--test-concurrency=1',...tests]],
];
if(!process.argv.includes('--no-build'))steps.push(['build server',[bin.tsc,'-p','tsconfig.server.json']],['build web',[bin.vite,'build','--logLevel','warn']]);
if(!process.argv.includes('--no-build'))rmSync('dist',{recursive:true,force:true});
for(const [name,args] of steps){
 const started=Date.now();const r=spawnSync(node,args,{stdio:name==='tests'?['inherit','pipe','inherit']:'inherit',encoding:'utf8',env:{...process.env,LOG_LEVEL:'warn'}});
 if(name==='tests')process.stdout.write(testReport(r.stdout??''));
 if(r.status!==0){console.error(`✖ ${name} failed`);process.exit(r.status??1);}
 console.log(`✔ ${name} (${((Date.now()-started)/1000).toFixed(1)}s)`);
}

