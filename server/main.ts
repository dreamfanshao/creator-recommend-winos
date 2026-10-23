import 'reflect-metadata';
import {NestFactory} from '@nestjs/core';
import {json,static as serveStatic} from 'express';
import helmet from 'helmet';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {AppModule} from './app.module';
import {config,validateConfig} from './config';
import {ErrorFilter} from './api/auth';
import {log} from './core/logger';

async function main(){
 validateConfig();
 const app=await NestFactory.create(AppModule,{bodyParser:false,logger:['error','warn']});
 const express=app.getHttpAdapter().getInstance();express.disable('x-powered-by');
 app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'","data:","https://*.cdninstagram.com","https://*.fbcdn.net"],connectSrc:["'self'"],objectSrc:["'none'"],frameAncestors:["'none'"]}}}));
 app.use(json({limit:'256kb'}));app.useGlobalFilters(new ErrorFilter());app.enableShutdownHooks();
 const web=resolve(__dirname,'../web');
 // R65: the page has no icon; answer the browser's automatic request instead of an unhandled 500.
 express.get('/favicon.ico',(_req:any,res:any)=>res.status(204).end());
 if(existsSync(resolve(web,'index.html'))){app.use(serveStatic(web));express.get(/^\/(?!api\/).*/,(_req:any,res:any)=>res.sendFile(resolve(web,'index.html')));}
 await app.listen(config.port,config.host);
 log.info('started',{url:`http://${config.host}:${config.port}`});
}
void main().catch(e=>{console.error('Startup failed:',e instanceof Error?e.message:'unknown');process.exitCode=1;});
