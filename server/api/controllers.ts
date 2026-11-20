import {Body,Controller,Delete,Get,Headers,HttpCode,Inject,Param,ParseUUIDPipe,Post,Put,Query,Req,Res} from '@nestjs/common';
import {AppError} from '../core/errors';
import {AccountDuckService} from '../procurement/account-duck.service';
import {OnesProxyService} from '../procurement/onesproxy.service';
import {AccountsService} from '../services/accounts.service';
import {AccountReplacementService} from '../services/account-replacement.service';
import {ProxyReuseService} from '../services/proxy-reuse.service';
import {EgressRecheckService} from '../services/egress-recheck.service';
import {ProxyEndpointService} from '../services/proxy-endpoint.service';
import {InitializationService} from '../services/initialization.service';
import {ExploreTrainingService} from '../services/explore-training.service';
import {ExternalTasksService} from '../services/external-tasks.service';
import {ProxySharingService} from '../services/proxy-sharing.service';
import {TotpResumeService} from '../services/totp-resume.service';
import {AdoptSessionService} from '../services/adopt-session.service';
import {AiService} from '../services/ai.service';
import {HostsService} from '../services/hosts.service';
import {JobsService} from '../services/jobs.service';
import {ProxiesService} from '../services/proxies.service';
import {RunsService} from '../services/runs.service';
import {Store} from '../services/store';
import {adminLogin,SESSION_COOKIE,sessionCookie} from './auth';

const uuid=new ParseUUIDPipe({version:'4'});

@Controller('api')
export class HealthController{@Get('health') health(){return {ok:true};}}

/** External interface (docs/api.md). Bearer API key. */
@Controller('api/v1')
export class ExternalController{
 constructor(@Inject(RunsService) private runs:RunsService,@Inject(ExternalTasksService) private tasks:ExternalTasksService){}
 // R89: the get-recommendations tasks (docs/api.md「获取推荐任务」)
 @Post('tasks') @HttpCode(202) taskCreate(@Body() body:unknown,@Headers('idempotency-key') idem:string|undefined,@Req() req:any){return this.tasks.create(body,req.apiKeyId,idem);}
 @Get('tasks') taskList(@Query() q:any,@Req() req:any){return this.tasks.list(req.apiKeyId,q??{});}
 @Get('tasks/:id') task(@Param('id',uuid) id:string,@Req() req:any){return this.tasks.get(id,req.apiKeyId);}
 @Get('tasks/:id/creators') taskCreators(@Param('id',uuid) id:string,@Query() q:any,@Req() req:any){return this.tasks.creators(id,req.apiKeyId,q??{});}
 @Post('tasks/:id/cancel') taskCancel(@Param('id',uuid) id:string,@Req() req:any){return this.tasks.cancel(id,req.apiKeyId);}
 @Post('runs') create(@Body() body:unknown,@Req() req:any){return this.runs.create(body,'api',req.apiKeyId);}
 @Get('runs') list(@Req() req:any){return this.runs.list(50,req.apiKeyId);}
 @Get('runs/:id') async get(@Param('id',uuid) id:string,@Req() req:any){await this.own(id,req.apiKeyId);return this.runs.get(id);}
 @Get('runs/:id/results') async results(@Param('id',uuid) id:string,@Query('verdict') verdict:string|undefined,@Req() req:any){await this.own(id,req.apiKeyId);return this.runs.results(id,verdict&&['accepted','rejected','unknown'].includes(verdict)?verdict:undefined);}
 @Post('runs/:id/cancel') async cancel(@Param('id',uuid) id:string,@Req() req:any){await this.own(id,req.apiKeyId);return this.runs.cancel(id);}
 private async own(id:string,key:string){const list=await this.runs.list(1000,key);if(!list.some(r=>r.id===id))throw new AppError('run_not_found','任务不存在',404);}
}

/** Admin console. Session cookie. */
@Controller('api/admin')
export class AdminController{
 constructor(@Inject(Store) private store:Store,@Inject(RunsService) private runs:RunsService,@Inject(AccountsService) private accounts:AccountsService,
  @Inject(ProxiesService) private proxies:ProxiesService,@Inject(HostsService) private hosts:HostsService,@Inject(AccountDuckService) private duck:AccountDuckService,@Inject(OnesProxyService) private ipSupplier:OnesProxyService,
  @Inject(AiService) private ai:AiService,@Inject(JobsService) private jobs:JobsService,@Inject(AccountReplacementService) private replacement:AccountReplacementService,@Inject(ProxyReuseService) private proxyReuse:ProxyReuseService,@Inject(EgressRecheckService) private egressRecheck:EgressRecheckService,@Inject(ProxyEndpointService) private proxyEndpoint:ProxyEndpointService,
  @Inject(ProxySharingService) private sharing:ProxySharingService,@Inject(ExploreTrainingService) private training:ExploreTrainingService,@Inject(TotpResumeService) private totpResume:TotpResumeService,@Inject(AdoptSessionService) private adopt:AdoptSessionService,@Inject(InitializationService) private initialization:InitializationService){}
 @Post('login') login(@Body() body:any,@Res({passthrough:true}) res:any){const token=adminLogin(body?.username,body?.password);res.setHeader('Set-Cookie',sessionCookie(token));return {ok:true};}
 @Post('logout') logout(@Res({passthrough:true}) res:any){res.setHeader('Set-Cookie',`${SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0`);return {ok:true};}
 @Get('me') me(){return {ok:true};}
 @Get('dashboard') dashboard(){return this.accounts.dashboard();}

 @Get('runs') runList(){return this.runs.list(100);}
 @Post('runs') runCreate(@Body() body:unknown){return this.runs.create(body,'ui');}
 @Get('runs/:id') run(@Param('id',uuid) id:string){return this.runs.get(id);}
 @Get('runs/:id/results') runResults(@Param('id',uuid) id:string,@Query('verdict') v?:string){return this.runs.results(id,v||undefined);}
 @Get('runs/:id/export.csv') async runExport(@Param('id',uuid) id:string,@Res({passthrough:true}) res:any){
  const csv=await this.runs.exportCsv(id);
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="creators-${id.slice(0,8)}.csv"`);
  return csv;
 }
 @Get('runs/:id/usage') runUsage(@Param('id',uuid) id:string){return this.ai.usage(id);}
 @Post('runs/:id/cancel') runCancel(@Param('id',uuid) id:string){return this.runs.cancel(id);}
 @Post('runs/:id/confirm-purchase') runConfirm(@Param('id',uuid) id:string){return this.runs.confirmPurchase(id);}
 /** R36: explicit operator resume of a quick run, reusing a finished quick job's recorded seed observation. */
 // R46 explicit admin account replacement for a run: preview (read-only) and apply (requires confirm:true).
 @Get('runs/:id/replace-account/sources') runReplaceSources(@Param('id',uuid) id:string){return this.replacement.sources(id);}
 @Post('runs/:id/replace-account/preview') runReplacePreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.replacement.preview(id,body);}
 @Post('runs/:id/replace-account') runReplace(@Param('id',uuid) id:string,@Body() body:unknown){return this.replacement.apply(id,body);}
 // R47 page action: fresh Explore collection from a validated directed observation (preview, then confirm).
 @Get('runs/:id/fresh-explore/sources') runFreshSources(@Param('id',uuid) id:string){return this.runs.freshExploreSources(id);}
 @Post('runs/:id/fresh-explore/preview') runFreshPreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.freshExplorePreview(id,body);}
 @Post('runs/:id/fresh-explore') runFresh(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.freshExplore(id,body);}
 // R48 page action: supplementary directed training, then a fresh Explore collection (preview, then confirm).
 @Post('runs/:id/train-explore/preview') runTrainPreview(@Param('id',uuid) id:string){return this.runs.trainExplorePreview(id);}
 @Post('runs/:id/train-explore') runTrain(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.trainExplore(id,body);}
 // R49 page preview for the existing explicit resume from the collection (start=collect, R40).
 @Post('runs/:id/collect-resume/preview') runCollectResumePreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.collectResumePreview(id,body);}
 @Post('runs/:id/quick-resume') runQuickResume(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.resumeQuick(id,body);}
 /** R37: explicit operator re-judgement of quota-skipped candidates from stored covers (no new collection). */
 @Post('runs/:id/rejudge-feed/preview') runRejudgeFeedPreview(@Param('id',uuid) id:string){return this.runs.rejudgeFeedPreview(id);}
 @Post('runs/:id/rejudge-feed') runRejudgeFeed(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.rejudgeFeedQuota(id,body);}
 // R54: restore the run's manually paused account (same profile/session, same proxy) and the explicit delayed re-sample.
 @Get('runs/:id/restore-paused/sources') runRestoreSources(@Param('id',uuid) id:string){return this.replacement.restoreSources(id);}
 @Post('runs/:id/restore-paused/preview') runRestorePreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.replacement.restorePreview(id,body);}
 @Post('runs/:id/restore-paused') runRestore(@Param('id',uuid) id:string,@Body() body:unknown){return this.replacement.restoreApply(id,body);}
 @Post('runs/:id/explore-resample/preview') runResamplePreview(@Param('id',uuid) id:string){return this.runs.exploreResamplePreview(id);}
 @Post('runs/:id/explore-resample') runResample(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.exploreResample(id,body);}
 // R55: explicit resume of a stopped automatic continuation (quick mode).
 @Post('runs/:id/auto-continue/resume') runAutoResume(@Param('id',uuid) id:string,@Body() body:unknown){return this.runs.resumeAutoContinue(id,body);}
 @Post('runs/:id/advance') async runAdvance(@Param('id',uuid) id:string){await this.runs.advance(id);return this.runs.get(id);}

 // R60 one-off Explore training (dedicated run: ≤1 purchased or 1 named account, given proxy, seeds and minutes).
 @Post('explore-training/preview') trainingPreview(@Body() body:unknown){return this.training.preview(body);}
 @Post('explore-training') trainingCreate(@Body() body:unknown){return this.training.create(body);}
 @Get('explore-training/:runId') trainingReport(@Param('runId',uuid) id:string){return this.training.report(id);}
 @Post('explore-training/:runId/advance') async trainingAdvance(@Param('runId',uuid) id:string){await this.training.advance(id);return this.training.report(id);}
 @Post('explore-training/:runId/cancel') trainingCancel(@Param('runId',uuid) id:string){return this.training.cancel(id);}
 @Post('accounts/:id/release-training-hold') trainingRelease(@Param('id',uuid) id:string){return this.training.releaseHold(id);}
 // R61 explicit continuation of an account's original 2FA (same window, no password) and of a stopped training run.
 // R64: accept a manually restored session (verify egress + own identity without credentials; preview, then confirm).
 @Post('accounts/:id/adopt-session/preview') adoptPreview(@Param('id',uuid) id:string){return this.adopt.preview(id);}
 @Post('accounts/:id/adopt-session') adoptApply(@Param('id',uuid) id:string,@Body() body:unknown){return this.adopt.apply(id,body);}
 // R107: move a never-logged-in account's window to another never-logged-in account of the same proxy (preview, then confirm).
 @Post('accounts/:id/take-window/preview') takeWindowPreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.adopt.moveWindowPreview(id,body);}
 @Post('accounts/:id/take-window') takeWindow(@Param('id',uuid) id:string,@Body() body:unknown){return this.adopt.moveWindow(id,body);}
 @Post('accounts/:id/totp-resume/preview') totpResumePreview(@Param('id',uuid) id:string){return this.totpResume.preview(id);}
 @Post('accounts/:id/totp-resume') totpResumeApply(@Param('id',uuid) id:string,@Body() body:unknown){return this.totpResume.apply(id,body);}
 @Post('explore-training/:runId/resume/preview') trainingResumePreview(@Param('runId',uuid) id:string){return this.training.resumePreview(id);}
 @Post('explore-training/:runId/resume') trainingResume(@Param('runId',uuid) id:string,@Body() body:unknown){return this.training.resume(id,body);}

 @Get('accounts') accountList(){return this.accounts.list();}
 @Post('accounts/import') accountImport(@Body() body:unknown){return this.accounts.importLines(body);}
 // R53: read-only activity of one account (counters, last jobs with their stage, tagged run events).
 @Get('accounts/:id/activity') accountActivity(@Param('id',uuid) id:string){return this.accounts.activity(id);}
 // R59: explicit exit recheck of an account stopped by a failed exit probe (preview, then confirm).
 @Post('accounts/:id/egress-recheck/preview') accountRecheckPreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.egressRecheck.preview(id,body);}
 @Post('accounts/:id/egress-recheck/confirm') accountRecheck(@Param('id',uuid) id:string,@Body() body:unknown){return this.egressRecheck.apply(id,body);}
 // R104: edit an account's password / 2FA secret (never the username; refused while a job uses the account).
 @Put('accounts/:id') accountUpdate(@Param('id',uuid) id:string,@Body() body:unknown){return this.accounts.update(id,body);}
 @Post('accounts/:id/reset/preview') accountResetPreview(@Param('id',uuid) id:string){return this.initialization.preview('accounts',id);}
 @Post('accounts/:id/reset') accountReset(@Param('id',uuid) id:string,@Body() body:unknown){return this.initialization.apply('accounts',id,body);}
 // R108: register an existing BitBrowser window (known to no account, same proxy) as a never-logged-in account's window.
 // R115: the supplier's session (cookies) of a never-logged-in account
 @Post('accounts/:id/import-cookies') accountImportCookies(@Param('id',uuid) id:string,@Body() body:unknown){return this.accounts.importCookies(id,body);}
 @Post('accounts/:id/attach-window/preview') attachWindowPreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.initialization.attachWindowPreview(id,body);}
 @Post('accounts/:id/attach-window') attachWindow(@Param('id',uuid) id:string,@Body() body:unknown){return this.initialization.attachWindow(id,body);}
 @Post('accounts/:id/:action') accountAction(@Param('id',uuid) id:string,@Param('action') action:string){return this.accounts.action(id,action);}
 @Get('accounts/:id/days') accountDays(@Param('id',uuid) id:string){return this.accounts.days(id);}

 @Get('proxies') proxyList(){return this.proxies.list();}
 @Post('proxies') proxyAdd(@Body() body:unknown){return this.proxies.add(body);}
 @Post('proxies/bulk') proxyBulk(@Body() body:unknown){return this.proxies.bulk(body);}
 @Post('proxies/:id/reset/preview') proxyResetPreview(@Param('id',uuid) id:string){return this.initialization.preview('proxies',id);}
 @Post('proxies/:id/reset') proxyReset(@Param('id',uuid) id:string,@Body() body:unknown){return this.initialization.apply('proxies',id,body);}
 // R56: explicit admin re-qualification of one proxy (preview, then confirm).
 // R60: explicit capacity (1–5) and parallel-session policy of ONE proxy (preview, then confirm).
 @Post('proxies/:id/sharing/preview') proxySharingPreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.sharing.preview(id,body);}
 @Post('proxies/:id/sharing') proxySharing(@Param('id',uuid) id:string,@Body() body:unknown){return this.sharing.apply(id,body);}
 @Post('proxies/:id/reuse/preview') proxyReusePreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.proxyReuse.preview(id,body);}
 @Post('proxies/:id/reuse') proxyReuse_(@Param('id',uuid) id:string,@Body() body:unknown){return this.proxyReuse.apply(id,body);}
 // R104: change the address of one proxy in place (measured from the host first; preview, then confirm).
 @Post('proxies/:id/endpoint/preview') proxyEndpointPreview(@Param('id',uuid) id:string,@Body() body:unknown){return this.proxyEndpoint.preview(id,body);}
 @Post('proxies/:id/endpoint') proxyEndpointApply(@Param('id',uuid) id:string,@Body() body:unknown){return this.proxyEndpoint.apply(id,body);}
 @Put('proxies/:id') proxyUpdate(@Param('id',uuid) id:string,@Body() body:unknown){return this.proxies.update(id,body);}

 @Get('hosts') hostList(){return this.hosts.list();}
 @Post('hosts') hostAdd(@Body() body:unknown){return this.hosts.save(body);}
 @Put('hosts/:id') hostUpdate(@Param('id',uuid) id:string,@Body() body:unknown){return this.hosts.save(body,id);}
 @Post('hosts/:id/test') hostTest(@Param('id',uuid) id:string){return this.hosts.test(id);}

 // R87: automatic static IP purchases (OnesProxy) — status / settings (credentials never returned) / price list / balance / import
 @Get('ip-supplier') ipSupplierStatus(){return this.ipSupplier.status();}
 @Post('ip-supplier') ipSupplierConfigure(@Body() body:unknown){return this.ipSupplier.configure(body);}
 @Get('ip-supplier/prices') ipSupplierPrices(){return this.ipSupplier.prices();}
 @Get('ip-supplier/labels') ipSupplierLabels(){return this.ipSupplier.labels();}
 @Get('ip-supplier/bandwidths') ipSupplierBandwidths(){return this.ipSupplier.bandwidths();}
 @Get('ip-supplier/balance') ipSupplierBalance(){return this.ipSupplier.balance();}
 @Post('ip-supplier/reconcile') async ipSupplierReconcile(){await this.ipSupplier.reconcile();return this.ipSupplier.status();}
 @Get('procurement') duckStatus(){return this.duck.status();}
 @Post('procurement') duckConfigure(@Body() body:unknown){return this.duck.configure(body);}
 @Post('procurement/balance') duckBalance(){return this.duck.balance();}
 @Post('procurement/diagnose') duckDiagnose(){return this.duck.diagnose();}
 // R56: the hard limits of this purchase batch (accounts, per run, amount) — persisted, across runs and restarts.
 @Get('procurement/batch') duckBatch(){return this.duck.batchStatus();}
 @Post('procurement/batch') duckBatchSet(@Body() body:unknown){return this.duck.setBatch(body);}
 @Get('procurement/orders') duckOrders(){return this.duck.orders();}
 @Post('procurement/orders/:id/reconcile') duckReconcile(@Param('id',uuid) id:string){return this.duck.reconcile(id);}

 @Get('jobs') jobList(){return this.jobs.list(200);}
 @Post('jobs/:id/cancel') async jobCancel(@Param('id',uuid) id:string){await this.jobs.cancel(id);return {ok:true};}

 @Get('ai') aiStatus(){return this.ai.status();}
 @Post('ai') aiSave(@Body() body:unknown){return this.ai.save(body);}
 @Post('feedback') feedback(@Body() body:unknown){return this.accounts.feedback(body);}
 @Get('feedback') feedbackList(){return this.store.query('SELECT id,stage,expected,note,created_at,snapshot->\'candidate\'->>\'username\' AS username,snapshot->\'candidate\'->>\'verdict\' AS verdict FROM ai_feedback ORDER BY created_at DESC LIMIT 200');}

 @Get('keys') keys(){return this.accounts.keys();}
 @Post('keys') keyCreate(@Body() body:unknown){return this.accounts.createKey(body);}
 @Delete('keys/:id') keyRevoke(@Param('id',uuid) id:string){return this.accounts.revokeKey(id);}
}
