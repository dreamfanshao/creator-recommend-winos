// R121 未入库查询 (user design 2026-11-16): exports → split low-load SQL → missing ids → homepage links. Pure, no files.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {authorsOf,buildSqlFiles,idText,idsOf,linkOf,mergeAuthors,parseCsv,readXlsx,writeXlsx} from '../web/idcheck';

test('CSV: BOM, quotes, CRLF; ids from Excel notation', ()=>{
 assert.deepEqual(parseCsv('﻿a,"b,c"\r\n"x""y",2\n'),[['a','b,c'],['x"y','2']]);
 assert.equal(idText('6.5173798024E+10'),'65173798024');assert.equal(idText('123.0'),'123');assert.equal(idText('abc'),null);
});
test('exports: rotation and per-window columns, username from the link; later file wins', ()=>{
 const a=authorsOf(parseCsv('序号,窗口,国家,博主ID,用户名,主页链接\n1,韩国,KR,111,old_name,https://www.instagram.com/old_name/\n'));
 const b=authorsOf(parseCsv('序号,博主ID,主页链接\n1,111,https://www.instagram.com/new_name/\n2,222,https://www.instagram.com/b.b_/\n'));
 const m=mergeAuthors([a,b]);assert.equal(m.get('111'),'new_name');assert.equal(m.get('222'),'b.b_');
 assert.throws(()=>authorsOf([['x','y']]),/博主ID/);
 assert.deepEqual(idsOf([['id'],['"5"'.replace(/"/g,'')],['6']]),['5','6']);
 assert.deepEqual(idsOf([['7'],['8']]),['7','8'],'no header: first column');
});
test('SQL: 1000 ids per statement through unnest, timeout, temp table, split into parts without overlap', ()=>{
 const ids=Array.from({length:2500},(_,i)=>String(100000+i));
 const f=buildSqlFiles([...ids,...ids.slice(0,10)],2);
 assert.deepEqual(f.map(x=>x.count),[1250,1250]);
 const ins=f[0].sql.split('\n').filter(l=>l.startsWith('INSERT'));assert.equal(ins.length,2);
 assert.match(f[0].sql,/SET statement_timeout = '20s'/);assert.match(ins[0],/unnest\('\{100000,/);assert.match(ins[0],/NOT EXISTS \(SELECT 1 FROM "InstagramUserInfo" u WHERE u\.id = x\)/);
 assert.ok(!/VALUES/.test(f[0].sql),'never one big VALUES list');
});
test('XLSX written by us reads back', async ()=>{
 const links=['a','b&c'].map(linkOf);const z=await writeXlsx('s','主页链接',links);
 const rows=await readXlsx(z.buffer.slice(z.byteOffset,z.byteOffset+z.byteLength) as ArrayBuffer);
 assert.deepEqual(rows,[['主页链接'],[links[0]],[links[1]]]);
});
