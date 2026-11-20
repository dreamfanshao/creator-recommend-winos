import {Body,Controller,Get,Inject,Post,Query,Res} from '@nestjs/common';
import {GrowService} from './grow.service';

/** 养号 + Reels 采集 (admin session, same guard as every /api/admin route). Window = engine profile email (query). */
@Controller('api/admin/grow')
export class GrowController{
 constructor(@Inject(GrowService) private grow:GrowService){}
 @Get('windows') windows(){return this.grow.windows();}
 @Post('start') start(@Body() body:unknown){return this.grow.start(body);}
 @Post('stop') stop(@Body() body:any){return this.grow.stop(String(body?.email??''));}
 @Get('status') status(@Query('email') email:string){return this.grow.status(String(email??''));}
 @Get('history') history(@Query('email') email:string){return this.grow.history(String(email??''));}
 @Get('collected') collected(@Query('email') email:string,@Query('run') run?:string,@Query('q') q?:string,@Query('page') page?:string,@Query('size') size?:string){
  return this.grow.collected(String(email??''),{run:run||undefined,q:q||undefined,page:Number(page)||1,size:Number(size)||50});
 }
 @Get('batch') batch(){return {plan:this.grow.batchInfo()};}
 @Post('batch/start') batchStart(@Body() body:unknown){return this.grow.startBatch(body);}
 @Post('batch/stop') batchStop(){return this.grow.stopBatch();}
 @Post('batch/account') batchAction(@Body() body:unknown){return this.grow.batchAction(body);}
 // 轮动 (user decision 2026-11-12)
 @Get('rotation') rotation(){return this.grow.rotationInfo();}
 @Post('rotation/start') rotationStart(@Body() body:unknown){return this.grow.startRotation(body);}
 @Post('rotation/stop') rotationStop(){return this.grow.stopRotation();}
 @Post('rotation/schedule/cancel') rotationScheduleCancel(){return this.grow.cancelSchedule();}
 @Get('rotation/detail') rotationDetail(@Query('id') id:string){return this.grow.rotationDetail(String(id??'').replace(/[^0-9]/g,''));}
 @Get('rotation/export.csv') rotationExport(@Query('id') id:string,@Query('kind') kind:string|undefined,@Res({passthrough:true}) res:any){
  const i=String(id??'').replace(/[^0-9]/g,'');const k=kind==='counts'?'counts':'authors';
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="rotation-${i}-${k==='counts'?'counts':'authors'}.csv"`);
  return this.grow.rotationCsv(i,k);
 }
 @Get('export-all.csv') async exportAll(@Res({passthrough:true}) res:any){
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="reels-all-windows-${new Date().toISOString().slice(0,10)}.csv"`);
  return await this.grow.allCsv();
 }
 @Get('export.csv') export(@Query('email') email:string,@Query('run') run:string|undefined,@Res({passthrough:true}) res:any){
  const name=String(email??'').replace(/[^A-Za-z0-9._-]/g,'_').slice(0,60)||'window';
  const r=String(run??'').replace(/[^0-9]/g,'');
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="reels-${name}${r?'-'+r:''}.csv"`);
  return this.grow.csv(String(email??''),r||undefined);
 }
}
