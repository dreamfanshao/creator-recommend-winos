// 未入库查询 (user design 2026-11-16): upload the collection exports → split SQL files that check the 博主ID against
// "InstagramUserInfo" without loading the database → upload the ids the database does not have → a table of their
// homepage links. Everything runs in the browser: no file is sent to the API.
// SQL shape (real 2026-11-16: one statement with 54k ids in VALUES brought the 19.3M-row database down): 1000 ids per
// statement through unnest(), so the planner looks each id up in the id index (nested-loop anti join) instead of reading
// the whole table into a hash; statement_timeout 20 s; the misses are collected in a session temp table.

export type Author={id:string;username:string};

const IG='https://www.instagram.com/';
export const linkOf=(username:string)=>`${IG}${username}/`;

// ---------- reading CSV / XLSX ----------
/** RFC 4180-ish: quotes, doubled quotes, CRLF, BOM. */
export function parseCsv(text:string):string[][]{
 const out:string[][]=[];let row:string[]=[];let cell='';let q=false;
 const s=text.replace(/^﻿/,'');
 for(let i=0;i<s.length;i++){
  const ch=s[i];
  if(q){if(ch==='"'){if(s[i+1]==='"'){cell+='"';i++;}else q=false;}else cell+=ch;continue;}
  if(ch==='"')q=true;
  else if(ch===','||ch==='\t'||ch===';'){row.push(cell);cell='';}
  else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&s[i+1]==='\n')i++;row.push(cell);out.push(row);row=[];cell='';}
  else cell+=ch;
 }
 if(cell!==''||row.length){row.push(cell);out.push(row);}
 return out.filter(r=>r.some(c=>c.trim()!==''));
}

async function inflateRaw(data:Uint8Array):Promise<Uint8Array>{
 const ds=new DecompressionStream('deflate-raw');
 const buf=await new Response(new Blob([data as BlobPart]).stream().pipeThrough(ds)).arrayBuffer();
 return new Uint8Array(buf);
}
/** The files of a zip (xlsx), read from its central directory. */
export async function unzip(buf:ArrayBuffer):Promise<Map<string,Uint8Array>>{
 const u=new Uint8Array(buf);const v=new DataView(buf);const out=new Map<string,Uint8Array>();
 let eocd=-1;for(let i=u.length-22;i>=Math.max(0,u.length-65557);i--)if(v.getUint32(i,true)===0x06054b50){eocd=i;break;}
 if(eocd<0)throw new Error('不是有效的 xlsx 文件');
 const n=v.getUint16(eocd+10,true);let p=v.getUint32(eocd+16,true);
 const dec=new TextDecoder();
 for(let k=0;k<n;k++){
  if(v.getUint32(p,true)!==0x02014b50)throw new Error('xlsx 文件目录损坏');
  const method=v.getUint16(p+10,true),csize=v.getUint32(p+20,true),nlen=v.getUint16(p+28,true),xlen=v.getUint16(p+30,true),clen=v.getUint16(p+32,true),off=v.getUint32(p+42,true);
  const name=dec.decode(u.subarray(p+46,p+46+nlen));p+=46+nlen+xlen+clen;
  const start=off+30+v.getUint16(off+26,true)+v.getUint16(off+28,true);const raw=u.subarray(start,start+csize);
  if(method===0)out.set(name,raw);else if(method===8)out.set(name,await inflateRaw(raw));
 }
 return out;
}
const unxml=(s:string)=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,d)=>String.fromCodePoint(+d)).replace(/&amp;/g,'&');
const texts=(xml:string)=>[...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m=>unxml(m[1])).join('');
const colIndex=(ref:string)=>{const l=(ref.match(/^[A-Z]+/)?.[0])??'A';let n=0;for(const c of l)n=n*26+c.charCodeAt(0)-64;return n-1;};
/** Rows of the first worksheet of an xlsx. */
export async function readXlsx(buf:ArrayBuffer):Promise<string[][]>{
 const files=await unzip(buf);const dec=new TextDecoder();
 const sheetName=[...files.keys()].filter(k=>/^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))[0];
 if(!sheetName)throw new Error('xlsx 里没有工作表');
 const ssXml=files.get('xl/sharedStrings.xml');
 const shared=ssXml?[...dec.decode(ssXml).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m=>texts(m[1])):[];
 const xml=dec.decode(files.get(sheetName)!);const out:string[][]=[];
 for(const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
  const row:string[]=[];
  for(const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
   const attrs=cm[1],body=cm[2]??'';const ref=attrs.match(/\br="([A-Z]+)\d*"/)?.[1]??String.fromCharCode(65+row.length);
   const t=attrs.match(/\bt="(\w+)"/)?.[1];const val=body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
   const text=t==='s'?shared[Number(val)]??'':t==='inlineStr'?texts(body):val!==undefined?unxml(val):'';
   row[colIndex(ref)]=text;
  }
  out.push(Array.from(row,x=>x??''));
 }
 return out.filter(r=>r.some(c=>String(c).trim()!==''));
}
export async function readTable(file:{name:string;arrayBuffer():Promise<ArrayBuffer>}):Promise<string[][]>{
 const buf=await file.arrayBuffer();
 if(/\.xlsx$/i.test(file.name))return readXlsx(buf);
 if(/\.xls$/i.test(file.name))throw new Error(`${file.name}:不支持旧版 .xls,请另存为 .xlsx 或 .csv`);
 return parseCsv(new TextDecoder().decode(buf));
}

// ---------- ids ----------
/** A numeric id as text; Excel may have written a long number as 6.5173798024E+10. */
export function idText(v:string):string|null{
 const s=String(v??'').trim().replace(/^'/,'');
 if(/^\d+$/.test(s))return s;
 if(/^\d+(\.\d+)?E\+?\d+$/i.test(s)){const n=Number(s);if(Number.isSafeInteger(n))return String(n);}
 if(/^\d+\.0+$/.test(s))return s.split('.')[0];
 return null;
}
const usernameOfLink=(s:string)=>s.match(/instagram\.com\/([A-Za-z0-9._]+)/)?.[1]??'';
/** The authors of an export (博主ID + 用户名 / 主页链接 columns, found by header). */
export function authorsOf(rows:string[][]):Author[]{
 const hi=rows.findIndex(r=>r.some(c=>/^(博主ID|博主id|用户ID|pk|user_?id)$/i.test(c.trim())));
 if(hi<0)throw new Error('找不到「博主ID」列');
 const h=rows[hi].map(c=>c.trim());
 const ci=h.findIndex(c=>/^(博主ID|博主id|用户ID|pk|user_?id)$/i.test(c));
 const ui=h.findIndex(c=>/^(用户名|username)$/i.test(c));const li=h.findIndex(c=>/^(主页链接|主页|link|url)$/i.test(c));
 if(ui<0&&li<0)throw new Error('找不到「用户名」或「主页链接」列');
 const out:Author[]=[];
 for(const r of rows.slice(hi+1)){
  const id=idText(r[ci]??'');if(!id)continue;
  const username=(ui>=0?String(r[ui]??'').trim():'')||(li>=0?usernameOfLink(String(r[li]??'')):'');
  if(username)out.push({id,username});
 }
 return out;
}
/** The ids of a 「不在库里」 result: the id column (header id / 博主ID), or the first column of numbers. */
export function idsOf(rows:string[][]):string[]{
 if(!rows.length)return [];
 const h=rows[0].map(c=>String(c).trim().toLowerCase());
 let ci=h.findIndex(c=>c==='id'||c==='博主id'||c==='pk');
 const body=ci>=0?rows.slice(1):rows;if(ci<0)ci=0;
 return body.map(r=>idText(r[ci]??'')).filter((x):x is string=>!!x);
}
/** id → username over all files (a later row wins: the newer export has the newer username). */
export function mergeAuthors(lists:Author[][]):Map<string,string>{
 const m=new Map<string,string>();for(const l of lists)for(const a of l)m.set(a.id,a.username);return m;
}

// ---------- SQL ----------
export const SQL_BATCH=1000;
export function buildSqlFiles(ids:string[],parts:number,table='InstagramUserInfo'):{name:string;sql:string;count:number}[]{
 const sorted=[...new Set(ids)].sort();const per=Math.ceil(sorted.length/Math.max(1,parts));const out=[];
 const t=`"${table.replace(/"/g,'""')}"`;
 for(let p=0;p*per<sorted.length;p++){
  const part=sorted.slice(p*per,(p+1)*per);
  const lines=[`-- 第 ${p+1} 份:${part.length} 个 ID,每 ${SQL_BATCH} 个一条。用「执行脚本」(Alt+X)整份执行,最后的结果就是这一份里不在库里的 ID。`,
   `SET statement_timeout = '20s';`,`CREATE TEMP TABLE IF NOT EXISTS grow_missing(id text);`,`TRUNCATE grow_missing;`];
  for(let i=0;i<part.length;i+=SQL_BATCH)lines.push(`INSERT INTO grow_missing SELECT x FROM unnest('{${part.slice(i,i+SQL_BATCH).join(',')}}'::text[]) x WHERE NOT EXISTS (SELECT 1 FROM ${t} u WHERE u.id = x);`);
  lines.push(`RESET statement_timeout;`,`SELECT id FROM grow_missing ORDER BY id;`);
  out.push({name:`查库-第${p+1}份.sql`,sql:lines.join('\n')+'\n',count:part.length});
 }
 return out;
}
export function explainSql(ids:string[],table='InstagramUserInfo'){
 const t=`"${table.replace(/"/g,'""')}"`;
 return `-- 只看执行计划,不真正查询。结果里有 Index Scan / Index Only Scan 才能跑正式的;出现 Seq Scan on ${t} 就不要跑。\nEXPLAIN SELECT x FROM unnest('{${[...new Set(ids)].sort().slice(0,SQL_BATCH).join(',')}}'::text[]) x WHERE NOT EXISTS (SELECT 1 FROM ${t} u WHERE u.id = x);\n`;
}

// ---------- XLSX writing (one sheet, text cells) ----------
const CRC=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
function crc32(d:Uint8Array){let c=0xffffffff;for(let i=0;i<d.length;i++)c=CRC[(c^d[i])&255]^(c>>>8);return (c^0xffffffff)>>>0;}
async function deflateRaw(d:Uint8Array):Promise<Uint8Array|null>{
 if(typeof CompressionStream==='undefined')return null;
 try{return new Uint8Array(await new Response(new Blob([d as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());}catch{return null;}
}
async function zip(files:{name:string;data:Uint8Array}[]):Promise<Uint8Array>{
 const enc=new TextEncoder();const chunks:Uint8Array[]=[];const central:Uint8Array[]=[];let off=0;
 for(const f of files){
  const name=enc.encode(f.name);const crc=crc32(f.data);const comp=await deflateRaw(f.data);const method=comp?8:0;const body=comp??f.data;
  const lh=new DataView(new ArrayBuffer(30));
  lh.setUint32(0,0x04034b50,true);lh.setUint16(4,20,true);lh.setUint16(6,0x0800,true);lh.setUint16(8,method,true);
  lh.setUint32(14,crc,true);lh.setUint32(18,body.length,true);lh.setUint32(22,f.data.length,true);lh.setUint16(26,name.length,true);
  const ch=new DataView(new ArrayBuffer(46));
  ch.setUint32(0,0x02014b50,true);ch.setUint16(4,20,true);ch.setUint16(6,20,true);ch.setUint16(8,0x0800,true);ch.setUint16(10,method,true);
  ch.setUint32(16,crc,true);ch.setUint32(20,body.length,true);ch.setUint32(24,f.data.length,true);ch.setUint16(28,name.length,true);ch.setUint32(42,off,true);
  chunks.push(new Uint8Array(lh.buffer),name,body);central.push(new Uint8Array(ch.buffer),name);off+=30+name.length+body.length;
 }
 const cdSize=central.reduce((a,c)=>a+c.length,0);const end=new DataView(new ArrayBuffer(22));
 end.setUint32(0,0x06054b50,true);end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);end.setUint32(12,cdSize,true);end.setUint32(16,off,true);
 const all=[...chunks,...central,new Uint8Array(end.buffer)];const out=new Uint8Array(all.reduce((a,c)=>a+c.length,0));let p=0;for(const c of all){out.set(c,p);p+=c.length;}
 return out;
}
const xesc=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
export async function writeXlsx(sheet:string,header:string,values:string[]):Promise<Uint8Array>{
 const enc=new TextEncoder();
 const rows=[header,...values].map((v,i)=>`<row r="${i+1}"><c r="A${i+1}" t="inlineStr"><is><t>${xesc(v)}</t></is></c></row>`).join('');
 return zip([
  {name:'[Content_Types].xml',data:enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`)},
  {name:'_rels/.rels',data:enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`)},
  {name:'xl/workbook.xml',data:enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xesc(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`)},
  {name:'xl/_rels/workbook.xml.rels',data:enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`)},
  {name:'xl/worksheets/sheet1.xml',data:enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="56" customWidth="1"/></cols><sheetData>${rows}</sheetData></worksheet>`)},
 ]);
}

// ---------- the id → username table kept between the two steps (IndexedDB: survives a reload / another day) ----------
const DB='idcheck',STORE='kv';
function idb():Promise<IDBDatabase>{
 return new Promise((res,rej)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});
}
export type SavedMap={savedAt:string;files:string[];pairs:[string,string][]};
export async function saveMap(v:SavedMap){const d=await idb();await new Promise<void>((res,rej)=>{const tx=d.transaction(STORE,'readwrite');tx.objectStore(STORE).put(v,'map');tx.oncomplete=()=>res();tx.onerror=()=>rej(tx.error);});d.close();}
export async function loadMap():Promise<SavedMap|null>{const d=await idb();const v=await new Promise<SavedMap|null>((res,rej)=>{const r=d.transaction(STORE).objectStore(STORE).get('map');r.onsuccess=()=>res((r.result as SavedMap)??null);r.onerror=()=>rej(r.error);});d.close();return v;}

export function download(name:string,data:BlobPart,type:string){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type}));a.download=name;document.body.append(a);a.click();
 setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove();},1000);
}
