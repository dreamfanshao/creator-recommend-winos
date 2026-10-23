import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { mkdir, chmod, open, readFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { schema } from './schema';
export type Row = Record<string,any>;
export interface Sql { query<T extends Row=Row>(sql:string, params?:any[]):Promise<T[]> }
export class Database implements Sql {
  private pg?: Pool; private embedded?: PGlite; private lock?:{path:string;token:string};
  constructor(private mode=config.dbMode, private location=config.dataDir, private url=config.databaseUrl) {}
  private async acquireLock(){
    if(this.location===':memory:')return;
    const path=resolve(this.location)+'.creator-db.lock',token=randomUUID();
    let file;try{file=await open(path,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new Error('本项目数据库已有服务进程持有锁；确认旧进程退出后再启动，禁止同时打开');throw e;}
    try{await file.writeFile(JSON.stringify({pid:process.pid,token}));this.lock={path,token};}finally{await file.close();}
  }
  private async releaseLock(){const lock=this.lock;if(!lock)return;const saved=JSON.parse(await readFile(lock.path,'utf8'));if(saved.token===lock.token)await unlink(lock.path);this.lock=undefined;}
  async init() {
    if (this.mode === 'postgres') { this.pg = new Pool({connectionString:this.url,max:5,connectionTimeoutMillis:10_000}); await this.pg.query(schema); }
    else { if (this.location !== ':memory:') { await mkdir(this.location,{recursive:true,mode:0o700}); await chmod(this.location,0o700); } await this.acquireLock();try{this.embedded = new PGlite(this.location === ':memory:' ? undefined : this.location); await this.embedded.waitReady; await this.embedded.exec(schema);}catch(e){await this.embedded?.close().catch(()=>{});await this.releaseLock();throw e;} }
  }
  async query<T extends Row=Row>(sql:string,params:any[]=[]):Promise<T[]> { if (this.pg) return (await this.pg.query(sql,params)).rows; if (this.embedded) return (await this.embedded.query<T>(sql,params)).rows; throw new Error('DB not initialized'); }
  async transaction<T>(fn:(db:Sql)=>Promise<T>):Promise<T> {
    if (this.pg) { const c = await this.pg.connect(); try { await c.query('BEGIN'); const result = await fn({query:async(s,p=[])=>(await c.query(s,p)).rows}); await c.query('COMMIT'); return result; } catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } }
    return this.embedded!.transaction(tx=>fn({query:async<T extends Row>(s:string,p:any[]=[]) => (await tx.query<T>(s,p)).rows}));
  }
  async close() { await this.pg?.end(); await this.embedded?.close(); await this.releaseLock(); }
}
@Injectable()
export class DbService extends Database implements OnModuleInit,OnModuleDestroy {
  private resolveReady!:()=>void;
  private rejectReady!:(error:unknown)=>void;
  readonly ready = new Promise<void>((resolve,reject)=>{this.resolveReady=resolve;this.rejectReady=reject;});
  async onModuleInit() {try {await this.init();this.resolveReady();} catch(error) {this.rejectReady(error);throw error;} }
  async onModuleDestroy() { await this.close(); }
}
