// R113 (user decisions 2026-10-27: "做下ins日语的适配" / "新号要去创建指纹窗口…配置好账号的账号密码和2fa…ip查询渠道选IP2Location"):
// a run that only prepares the account (window created, then it ends: no login, no training), the IP lookup service of
// every new window, and the Japanese wording accepted by the login / restriction / dialog patterns.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {randomUUID} from 'node:crypto';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService,trainingInput} from '../server/services/explore-training.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {profilePayload,BIT_IP_CHECK} from '../server/infra/bitbrowser-client';
import {classifyLoginState} from '../server/instagram/login';
import {restrictionFromText} from '../server/instagram/restriction';
import {DECLINE_LABELS,DISMISS_LABELS,LOGIN} from '../server/instagram/selectors';

test('R113: every new window uses the IP2Location lookup service (the client\'s own value)',()=>{
 const p=profilePayload({name:'ig-x',remark:'r',proxy:{protocol:'socks5',host:'1.2.3.4',port:1337,username:'u',password:'p'},timezone:'Asia/Tokyo',locale:'ja-JP',coreVersion:'130',login:{userName:'a',password:'b',totpSecret:'C'}});
 assert.equal(BIT_IP_CHECK,'ip2location');assert.equal((p as any).ipCheckService,'ip2location');
 assert.equal(p.browserFingerPrint.timeZone,'Asia/Tokyo');assert.equal(p.browserFingerPrint.languages,'ja-JP');assert.equal(p.browserFingerPrint.displayLanguages,'ja-JP');
});

test('R113: stopAfter "window" — the run ends once the bought account\'s window exists; no login is queued',async()=>{
 assert.equal(trainingInput.safeParse({request:'日本の猫や犬のペット系クリエイター',account:{mode:'purchase'},stopAfter:'window'}).success,true);
 assert.equal(trainingInput.safeParse({request:'日本の猫や犬のペット系クリエイター',account:{mode:'purchase'},stopAfter:'window',recommend:{target:10}}).success,false,'not with a collection');
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),P=randomUUID(),a=randomUUID(),run=randomUUID(),TZ='Asia/Tokyo';
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit) VALUES($1,'jp','socks5',$2,'h','JP',$3,'ja-JP','bound','103.46.204.157',1)",[P,store.vault.seal({host:'103.46.204.157',port:1337}),TZ]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'jp_new',$2,'purchase','JP',$3,'ja-JP','provisioned',false,$4,$5,'bit-jp')",[a,store.vault.seal({}),TZ,P,host]);
 const svc=new ExploreTrainingService(store,new JobsService(store,{execute:async()=>({})}),new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}),{client:async()=>{throw new Error('no AI');}} as any);
 const t={minutes:60,proxyId:P,account:{mode:'purchase' as const},interactions:false,country:'JP',stopAfter:'window' as const};
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'provisioning',1,$3::jsonb,now()+interval '1 day')",[run,JSON.stringify({mode:'explore_training',seeds:[],training:t}),JSON.stringify([a])]);
 const [r]=await store.query('SELECT * FROM runs WHERE id=$1',[run]);
 assert.equal(await (svc as any).provision(r),false);
 const [after]=await store.query('SELECT state,message FROM runs WHERE id=$1',[run]);
 assert.equal(after.state,'completed');assert.match(after.message,/比特窗口已创建；按要求不首登、不训练/);
 assert.equal((await store.query("SELECT 1 FROM jobs WHERE run_id=$1 AND kind='login'",[run])).length,0,'no login queued');
 await d.close();
});

test('R113: the login patterns accept the Japanese interface (submit, Not now, 2FA continue, credential messages)',()=>{
 assert.ok(LOGIN.submit.test('ログイン'));assert.ok(LOGIN.submit.test('Log in'));
 assert.ok(LOGIN.notNow.test('後で'));assert.ok(LOGIN.notNow.test('Not now'));assert.ok(!LOGIN.notNow.test('Not now please'));
 assert.ok(LOGIN.totpContinue.test('続行'));assert.ok(LOGIN.tryAnotherWay.test('別の方法を試す'));
 const base={url:'https://www.instagram.com/',hasTotpInput:false,hasLoginForm:true,loggedIn:false};
 assert.equal(classifyLoginState({...base,text:'パスワードが間違っています。もう一度確認してください。'}),'incorrect_password');
 assert.equal(classifyLoginState({...base,text:'入力されたログイン情報が正しくありません。'}),'login_information_rejected');
 assert.equal(classifyLoginState({...base,text:'Sorry, your password was incorrect.'}),'incorrect_password','English unchanged');
});

test('R113: restriction and dialog wording in Japanese',()=>{
 assert.equal(restrictionFromText('しばらくしてからもう一度実行してください。'),'please_wait');
 assert.equal(restrictionFromText('アクションがブロックされています'),'action_blocked');
 assert.equal(restrictionFromText('Try again later'),'please_wait','English unchanged');
 assert.equal(restrictionFromText('おすすめの投稿'),null);
 for(const l of ['後で','キャンセル','閉じる','Not now'])assert.ok(DISMISS_LABELS.test(l),l);
 assert.ok(DECLINE_LABELS.test('後で'));assert.ok(!DECLINE_LABELS.test('キャンセル'));
});
