import {Module} from '@nestjs/common';
import {APP_GUARD} from '@nestjs/core';
import {AdminController,ExternalController,HealthController} from './api/controllers';
import {ExternalTasksService} from './services/external-tasks.service';
import {AuthGuard} from './api/auth';
import {DbService} from './core/db';
import {AccountDuckService} from './procurement/account-duck.service';
import {OnesProxyService} from './procurement/onesproxy.service';
import {AccountsService} from './services/accounts.service';
import {AccountReplacementService} from './services/account-replacement.service';
import {ProxyReuseService} from './services/proxy-reuse.service';
import {EgressRecheckService} from './services/egress-recheck.service';
import {ProxyEndpointService} from './services/proxy-endpoint.service';
import {InitializationService} from './services/initialization.service';
import {ExploreTrainingService} from './services/explore-training.service';
import {ProxySharingService} from './services/proxy-sharing.service';
import {TotpResumeService} from './services/totp-resume.service';
import {AdoptSessionService} from './services/adopt-session.service';
import {AI_FACTORY,AiService} from './services/ai.service';
import {JOB_HANDLERS,WebJobHandlers} from './services/handlers';
import {CLOUD_PC,HostsService,cloudPcFactory} from './services/hosts.service';
import {JobsService} from './services/jobs.service';
import {ProxiesService} from './services/proxies.service';
import {RunsService} from './services/runs.service';
import {SchedulerService} from './services/scheduler.service';
import {SessionRunner} from './services/sessions';
import {Store} from './services/store';
import {GrowController} from './grow/grow.controller';
import {GrowService} from './grow/grow.service';

@Module({
 controllers:[HealthController,ExternalController,AdminController,GrowController],
 providers:[DbService,Store,ExternalTasksService,AiService,{provide:AI_FACTORY,useValue:null},
  {provide:CLOUD_PC,useFactory:(store:Store)=>cloudPcFactory(store),inject:[Store]},
  HostsService,ProxiesService,SessionRunner,{provide:JOB_HANDLERS,useClass:WebJobHandlers},JobsService,
  AccountDuckService,OnesProxyService,RunsService,AccountsService,AccountReplacementService,ProxyReuseService,EgressRecheckService,ProxyEndpointService,InitializationService,ProxySharingService,ExploreTrainingService,TotpResumeService,AdoptSessionService,SchedulerService,GrowService,
  {provide:APP_GUARD,useClass:AuthGuard}],
})
export class AppModule{}
