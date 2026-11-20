// R120 (user design 2026-11-10: 养号 + Reels 边刷边采, Japan / Korea first): the pure rules — content country by text,
// seed blogger filter (at least 10k followers, no brand / official accounts, active in 30 days), the collection table
// (序号 / 博主ID / 用户名 / 主页链接) and the window list that never carries proxy credentials. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LOCALES,collectedCsv,judgeCountryName,judgeText,seedRejectReason,DEFAULT_SEED_RULES,type SeedProfile} from '../server/grow/locale';
import {toWindow} from '../server/grow/engine';

const JP=LOCALES.JP,KR=LOCALES.KR;

test('video text: own script = target, other scripts = not, English / emoji = undecided', ()=>{
 assert.equal(judgeText(JP,'今日のコーデ #ootd'),1);
 assert.equal(judgeText(JP,'오늘의 코디'),0);
 assert.equal(judgeText(JP,'Easy snack recipe 😋'),null);
 assert.equal(judgeText(JP,'東京旅行'),null,'kanji-only caption may be Japanese: undecided on a video');
 assert.equal(judgeText(JP,'東京旅行',true),0,'kanji-only profile = Chinese');
 assert.equal(judgeText(KR,'오늘의 코디'),1);
 assert.equal(judgeText(KR,'今日のコーデ'),0);
 assert.equal(judgeText(KR,'สวัสดี'),0);
 assert.equal(judgeText(KR,'Morning routine'),null);
});

test('"About this account" country in any interface language', ()=>{
 assert.equal(judgeCountryName(JP,'日本'),1);assert.equal(judgeCountryName(JP,'일본'),1);assert.equal(judgeCountryName(JP,'Japan'),1);
 assert.equal(judgeCountryName(JP,'韓国'),0);assert.equal(judgeCountryName(JP,''),null);assert.equal(judgeCountryName(JP,null),null);
 assert.equal(judgeCountryName(KR,'대한민국'),1);assert.equal(judgeCountryName(KR,'韓国'),1);assert.equal(judgeCountryName(KR,'South Korea'),1);assert.equal(judgeCountryName(KR,'米国'),0);
});

const base:SeedProfile={username:'mika_cosme',fullName:'みか｜プチプラコスメ',bio:'コスメ好き',category:'Digital creator',followers:250_000,isPrivate:false,isVerified:false,lastPostAt:Date.now()-3*86400_000};
test('seed blogger filter', ()=>{
 assert.equal(seedRejectReason(base,DEFAULT_SEED_RULES),null);
 assert.match(seedRejectReason({...base,followers:9_999},DEFAULT_SEED_RULES)!,/少于/);
 assert.equal(seedRejectReason({...base,followers:10_000},DEFAULT_SEED_RULES),null);
 assert.equal(seedRejectReason({...base,followers:12_000_000},DEFAULT_SEED_RULES),null);
 assert.match(seedRejectReason({...base,followers:12_000_000},{...DEFAULT_SEED_RULES,maxFollowers:10_000_000})!,/多于/);
 assert.match(seedRejectReason({...base,fullName:'〇〇コスメ公式'},DEFAULT_SEED_RULES)!,/官方/);
 assert.match(seedRejectReason({...base,bio:'Official account'},DEFAULT_SEED_RULES)!,/官方/);
 assert.equal(seedRejectReason({...base,bio:'公式LINEはこちら / ○○公式アンバサダー'},DEFAULT_SEED_RULES),null,'creator bio mentioning 公式LINE is fine');
 assert.match(seedRejectReason({...base,username:'brand_official'},DEFAULT_SEED_RULES)!,/官方/);
 assert.match(seedRejectReason({...base,category:'Health/beauty brand'},DEFAULT_SEED_RULES)!,/品牌/);
 assert.match(seedRejectReason({...base,category:'ショッピング・小売'},DEFAULT_SEED_RULES)!,/品牌/);
 assert.match(seedRejectReason({...base,category:'브랜드'},DEFAULT_SEED_RULES)!,/品牌/);
 assert.match(seedRejectReason({...base,isPrivate:true},DEFAULT_SEED_RULES)!,/私密/);
 assert.match(seedRejectReason({...base,lastPostAt:Date.now()-40*86400_000},DEFAULT_SEED_RULES)!,/30 天/);
 assert.match(seedRejectReason({...base,followers:null},DEFAULT_SEED_RULES)!,/未知/);
 assert.equal(seedRejectReason({...base,category:'ブロガー'},DEFAULT_SEED_RULES),null);
});

test('collection table: 序号, 博主ID, 用户名, 主页链接 only', ()=>{
 const csv=collectedCsv([{no:1,pk:'123',username:'a.b'},{no:2,pk:'456',username:'c_d'}]);
 assert.equal(csv,'﻿序号,博主ID,用户名,主页链接\n1,123,a.b,https://www.instagram.com/a.b/\n2,456,c_d,https://www.instagram.com/c_d/\n');
});

test('window list never carries proxy host / user / password', ()=>{
 const w=toWindow({email:'x@y.z',seq:4,name:'japan-1',isOpen:true,persona:{locale:'ja-JP',timezone:'Asia/Tokyo'},lastEgressCountry:'JP',
  proxy:{region:'JP',host:'1.2.3.4',port:1080,username:'user',password:'secret',type:'socks5'}});
 assert.deepEqual(w,{email:'x@y.z',seq:4,name:'japan-1',isOpen:true,isBusy:false,locale:'ja-JP',timezone:'Asia/Tokyo',lastEgressCountry:'JP',proxyRegion:'JP',hasProxyHost:true});
 assert.ok(!JSON.stringify(w).includes('secret')&&!JSON.stringify(w).includes('1.2.3.4'));
});

test('pop-ups: the Korean consent modal is consent; only required rows are ticked; never "agree to all"', async ()=>{
 const {classifyDialog,tickRow,agreeButton,dismissButton}=await import('../server/grow/dialogs');
 // text seen on 韩国环境 3, 2026-11-10
 const kr='Instagram 앱을 사용하려면 다음 항목에 동의해야 합니다\n다음은 Meta에서 서비스를 제공하기 위해 회원님의 정보를 이용할 수 있는 몇 가지 주된 방법입니다.\n개인정보의 수집 및 이용[필수]\n다른 Meta Companies와 데이터 공유[필수]';
 assert.equal(classifyDialog(kr),'consent');
 assert.equal(classifyDialog('Instagramを使用するには、以下に同意する必要があります\n個人情報の収集・利用[必須]'),'consent');
 assert.equal(classifyDialog('알림 설정\n게시물 알림을 받아보세요\n나중에 하기'),'dismiss');
 assert.equal(classifyDialog('mika_cosme\nフォローをやめる\nキャンセル'),'ours');
 assert.equal(classifyDialog('보안 확인이 필요합니다'),'unknown');
 assert.equal(tickRow('개인정보의 수집 및 이용[필수]',false),true);
 assert.equal(tickRow('개인정보의 수집 및 이용[필수]',true),false,'already ticked');
 assert.equal(tickRow('맞춤형 광고[선택]',false),false,'optional row');
 assert.equal(tickRow('모두 동의합니다 (필수 및 선택)',false),false,'agree-to-all row');
 assert.equal(agreeButton(['더 알아보기','모두 동의','동의']),2);
 assert.equal(agreeButton(['모두 동의']),-1);
 assert.equal(dismissButton(['켜기','나중에 하기']),1);
});

test('Meta ads prompts choose the free radio, continue only once selected, then keep the current preference',async()=>{
 const {classifyDialog,metaAdAction}=await import('../server/grow/dialogs');
 const scan=(text:string,labels:string[])=>({text,rows:[],btns:labels.map((label,i)=>({i,text:label}))});
 const intro=scan('Autorisez ou non le traitement de vos données à des fins publicitaires',['Démarrer']);
 const plan=scan('Voulez-vous vous abonner ou continuer à utiliser nos produits sans paiement avec des publicités ?',['Continuer']);
 const terms=scan('Pour utiliser nos produits sans frais avec des publicités, vous devez accepter que Meta traite vos données',['Accepter']);
 const prefs=scan('Vous pouvez gérer votre expérience publicitaire\nVotre choix actuel',[
  'Continuer avec des publicités personnalisées','Passer aux publicités moins personnalisées','OK',
 ]);
 const paid={i:3,text:'S’abonner pour une utilisation sans publicités',checked:true};
 const free={i:8,text:'Utiliser sans paiement avec des publicités',checked:false};
 assert.equal(classifyDialog(intro.text),'meta-ads');
 assert.equal(metaAdAction(intro)?.selector,'[data-grow-dlg="b0"]');
 assert.equal(metaAdAction({...plan,radios:[paid,free]})?.selector,'[data-grow-dlg="r8"]');
 assert.equal(metaAdAction({...plan,radios:[{...paid,checked:false},{...free,checked:true}]})?.label,'Continuer');
 assert.equal(metaAdAction({...plan,radios:[paid,{...free,checked:true}]}),null);
 assert.equal(metaAdAction({...plan,radios:[paid]}),null);
 assert.equal(metaAdAction(terms)?.label,'Accepter');
 assert.equal(metaAdAction(prefs)?.selector,'[data-grow-dlg="b2"]');
 assert.equal(metaAdAction({...prefs,text:'Vous pouvez gérer votre expérience publicitaire'}),null);
 assert.equal(metaAdAction({...prefs,btns:prefs.btns.slice(0,2)}),null);
 assert.equal(metaAdAction({...intro,btns:[{i:0,text:'Démarrer',disabled:true}]}),null);
 assert.equal(metaAdAction(scan('Please confirm the account security settings',['OK','Continue'])),null);
 const german=scan('Möchtest du ein Abo abschließen oder unsere Produkte weiterhin kostenlos mit Werbung nutzen?',['Weiter']);
 assert.equal(metaAdAction({...german,radios:[{i:1,text:'Kostenlos mit Werbung nutzen',checked:true}]})?.label,'Weiter');
});

test('supported locations: text rules', async ()=>{
 const {LOCALES:L,detectLang,GROW_COUNTRIES}=await import('../server/grow/locale');
 assert.deepEqual([...GROW_COUNTRIES].sort(),['ARAB','AU','BR','CA','DE','ES','FR','GB','HK','ID','IT','JP','KR','MX','MY','NL','PH','SG','US','ZA']);
 for(const c of GROW_COUNTRIES)assert.equal(L[c].niches.filter(n=>n.keywords.length>=1).length,9,`${c} has keywords for all 9 niches`);
 assert.equal(detectLang('Das ist mein neues Outfit und ich liebe es'),'de');
 assert.equal(detectLang('Hoje eu vou mostrar minha rotina, muito fácil'),'pt');
 assert.equal(detectLang('Hoy les muestro mi rutina, muy fácil y todo rápido'),'es');
 assert.equal(detectLang('Aku suka banget sama skincare ini, untuk kulit kering'),'id');
 assert.equal(detectLang('Easy snack recipe'),null,'no common words → undecided');
 // English and Chinese need geography. Other matching languages can be accepted without it.
 assert.equal(judgeText(L.DE,'Das ist mein neues Outfit und ich liebe es'),1);
 assert.equal(judgeText(L.DE,'Mein Lieblingscafé in Berlin ist das hier'),1);
 assert.equal(judgeText(L.DE,'Hoje eu vou mostrar minha rotina, muito fácil'),0);
 assert.equal(judgeText(L.BR,'Hoje eu vou mostrar minha rotina, muito fácil'),1);
 assert.equal(judgeText(L.BR,'Look do dia em São Paulo 🇧🇷'),1);
 assert.equal(judgeText(L.BR,'Hoy les muestro mi rutina, muy fácil y todo rápido'),0);
 assert.equal(judgeText(L.US,'Morning routine in NYC'),1);
 assert.equal(judgeText(L.US,'Morning routine ☕'),null);
 assert.equal(judgeText(L.US,'Morning routine 🇬🇧'),0);
 assert.equal(judgeText(L.GB,'Weekend in London 🇬🇧'),1);
 assert.equal(judgeText(L.GB,'今日のコーデ'),0);
 assert.equal(judgeText(L.US,'今天的穿搭'),0,'Chinese content is not US');
 assert.equal(judgeText(L.SG,'今天的穿搭'),null,'Chinese is a Singapore language: undecided');
 assert.equal(judgeText(L.SG,'Best hawker food in Singapore'),1);
 assert.equal(judgeText(L.FR,'وصفة سهلة'),0);
 assert.equal(judgeText(L.ID,'Enak banget makanan ini'),1);
 assert.equal(judgeText(L.ID,'Kim Dong Hyun'),null,'romanized names are not Indonesian slang');
 assert.equal(judgeText(JP,'Weekend in London 🇬🇧'),0,'another country flag');
 assert.equal(judgeCountryName(L.DE,'Deutschland'),1);assert.equal(judgeCountryName(L.DE,'ドイツ'),1);assert.equal(judgeCountryName(L.DE,'Österreich'),0);
 assert.equal(judgeCountryName(L.US,'美国'),1);assert.equal(judgeCountryName(L.SG,'Malaysia'),0);
});

test('new locations still handle country names and use language evidence selectively', async ()=>{
 const {LOCALES:L,localeForIp,judgeCountryName:country,judgeText:text}=await import('../server/grow/locale');
 const cases=[
  ['CA','Toronto weekend','Canada','France'],
  ['IT','Weekend a Milano','Italia','Svizzera'],
  ['ES','Madrid food','España','México'],
  ['MX','Tijuana weekend','México','España'],
  ['NL','Looking for coffee in Amsterdam','Nederland','België'],
  ['HK','香港美食推介','香港特別行政區','台灣'],
  ['MY','jom makan di Kuala Lumpur','Malaysia','Indonesia'],
  ['PH','Manila food trip','Pilipinas','Australia'],
  ['AU','Weekend in Sydney','澳洲','New Zealand'],
  ['ZA','Weekend in Kaapstad','Suid-Afrika','Namibia'],
 ] as const;
 for(const [code,marker,local,elsewhere] of cases){
  assert.equal(localeForIp(code.toLowerCase()),L[code]);
  assert.equal(text(L[code],marker),1,code);
  assert.equal(text(L[code],'Morning routine'),null,code);
  assert.equal(country(L[code],local),1,code);
  assert.equal(country(L[code],elsewhere),0,code);
 }
 assert.equal(text(L.HK,'今天的穿搭'),null);
 assert.equal(text(L.MY,'今天的美食'),null);
 assert.equal(text(L.PH,'Ito ang mga gusto namin ngayon'),1);
});

test('matching languages override a foreign location, except English and Chinese',()=>{
 assert.equal(judgeText(LOCALES.ES,'Hoy les muestro mi rutina, muy fácil y todo rápido · México 🇲🇽',true),1);
 assert.equal(judgeText(LOCALES.MX,'Hoy les muestro mi rutina, muy fácil y todo rápido · Colombia 🇨🇴',true),1);
 assert.equal(judgeText(LOCALES.MX,'The best coffee I had this weekend',true),null);
 assert.equal(judgeText(LOCALES.ES,'日常 · Hoy les muestro mi rutina, muy fácil y todo rápido',true),1);
 assert.equal(judgeText(LOCALES.CA,'Je vous montre mon quartier avec mes amis 🇫🇷',true),1);
 assert.equal(judgeText(LOCALES.DE,'Das ist mein neues Outfit und ich liebe es · Wien 🇦🇹'),1);
 assert.equal(judgeText(LOCALES.BR,'Hoje eu vou mostrar minha rotina, muito fácil 🇵🇹'),1);
 assert.equal(judgeText(LOCALES.NL,'Dit is een plek waar wij graag komen 🇧🇪'),1);
 assert.equal(judgeText(LOCALES.NL,'Hoy les muestro mi rutina, muy fácil y todo rápido'),0);
 assert.equal(judgeText(LOCALES.AU,'This is my favourite place 🇬🇧'),0);
 assert.equal(judgeText(LOCALES.AU,'This is my favourite place'),null);
 assert.equal(judgeText(LOCALES.HK,'今天分享我的日常 🇹🇼',true),0);
 assert.equal(judgeText(LOCALES.HK,'今天分享我的日常',true),null);
});

test('localized action matching keeps follow, following and unfollow distinct', async ()=>{
 const {UI}=await import('../server/grow/locale');
 const {classifyDialog,dismissButton}=await import('../server/grow/dialogs');
 for(const [follow,following,unfollow,save] of [
  ['Follow','Following','Unfollow','Save'],
  ['Suivre','Abonnée','Ne plus suivre','Enregistrer'],
  ['Segui','Segui già','Non seguire più','Salva'],
  ['Seguir','Siguiendo','Dejar de seguir','Guardar'],
  ['Volgen','Volgend','Niet meer volgen','Opslaan'],
  ['追蹤','追蹤中','取消追蹤','儲存'],
  ['Ikut','Sedang mengikuti','Berhenti ikut','Simpan'],
  ['Sundan','Sinusundan','Huwag nang sundan','I-save'],
  ['Volg','Volg tans','Hou op volg','Stoor'],
  ['متابعة','تمت المتابعة','إلغاء المتابعة','حفظ'],
 ]){
  assert.ok(UI.follow.test(follow),follow);
  assert.ok(UI.following.test(following),following);
  assert.ok(UI.unfollow.test(unfollow),unfollow);
  assert.ok(UI.save.includes(save),save);
  assert.equal(UI.follow.test(following),false,following);
  assert.equal(UI.following.test(unfollow),false,unfollow);
  assert.equal(classifyDialog(`${unfollow}
Cancel`),'ours');
 }
 assert.equal(UI.following.test('Following are suggested accounts'),false);
 assert.equal(classifyDialog('Attiva le notifiche\nNon ora'),'dismiss');
 assert.equal(dismissButton(['Activer les notifications','Pas maintenant']),1);
 assert.equal(classifyDialog('Confirma que eres tú'), 'unknown');
});

test('Arabic region: any Arabic-speaking country, Persian / Urdu excluded, 10 countries × 4 random niches, recommendations from 4', async ()=>{
 const {LOCALES:L,localeForIp,memberOf}=await import('../server/grow/locale');
 const A=L.ARAB;
 assert.equal(localeForIp('AE')?.code,'ARAB');assert.equal(localeForIp('SA')?.code,'ARAB');assert.equal(localeForIp('EG')?.code,'ARAB');
 assert.equal(localeForIp('JP')?.code,'JP');assert.equal(localeForIp('IR'),null);assert.equal(localeForIp('TR'),null);
 assert.equal(judgeText(A,'وصفة سهلة'),1,'Arabic text = the region');
 assert.equal(judgeText(A,'آج کا دن بہت اچھا ہے'),0,'Urdu (Arabic script) is not Arabic');
 assert.equal(judgeText(A,'روز خوب پارک'),0,'Persian with پ is not Arabic');
 assert.equal(judgeText(A,'یک روز خوب با دوستان'),0,'Persian ی / ک are not Arabic');
 assert.equal(judgeText(A,'يوم جميل مع الأصدقاء في الحديقة'),1,'Arabic ي / ك stay Arabic');
 assert.equal(judgeText(A,'Brunch spots in Dubai 🇦🇪'),1);
 assert.equal(judgeText(A,'Weekend in Cairo 🇪🇬'),1);
 assert.equal(judgeText(A,'Morning routine 🇺🇸'),0);
 assert.equal(judgeText(A,'Morning routine'),null);
 assert.equal(judgeCountryName(A,'الإمارات العربية المتحدة'),1);assert.equal(judgeCountryName(A,'مصر'),1);assert.equal(judgeCountryName(A,'Saudi Arabia'),1);
 assert.equal(judgeCountryName(A,'إيران'),0);assert.equal(judgeCountryName(A,'India'),0);
 assert.deepEqual(memberOf(A,{text:'مطاعم الرياض 🇸🇦'}),{code:'SA',name:'沙特'});
 assert.deepEqual(memberOf(A,{countryName:'مصر'}),{code:'EG',name:'埃及'});
 assert.equal(memberOf(A,{text:'وصفة سهلة'}),null);
 assert.deepEqual(A.seedCountries!.map(c=>c.code),['EG','IQ','SA','AE','JO','KW','LB','OM','YE','PS'],'10 countries');
 assert.equal(A.nichesPerCountry,4,'4 random niches per country, 1 blogger each = 40');
 assert.deepEqual(A.recommendFrom,['EG','SA','IQ','AE'],'recommended bloggers only from these 4 countries\' followed bloggers');
 for(const c of A.seedCountries!)assert.ok(A.members!.some(m=>m.code===c.code)&&judgeText(A,c.search)===1&&memberOf(A,{text:c.search})?.code===c.code,`${c.code}: search word is Arabic and names the country`);
 for(const n of A.niches)assert.ok(n.keywords.length>=3,n.key);
});

// 轮动 (user decision 2026-11-12): queue, N at a time, each window one turn of N minutes, 3 failed pages → next window,
// total time / count end everything; windows are opened one by one.
test('rotation: queue order, concurrency, turn options, limits, exclusions', async ()=>{
 const {Rotation,turnOptions,rotationTotals}=await import('../server/grow/rotation');
 let t=Date.parse('2026-11-12T00:00:00Z');
 type Fake={runId:string;status:any;stop():void;summary():any};
 const runs:Record<string,Fake>={};let seq=0;const saved:any[]=[];const closed:string[]=[];const launched:{email:string;mode:string;gap:number;switchOnFail:boolean}[]=[];
 const mk=(email:string):Fake=>{const f:Fake={runId:String(++seq),status:{state:'running',country:'DE',counts:{collectedRun:0},endReason:null,error:null},
  stop(){f.status.state='stopped';f.status.endReason??='manual';},summary(){return {firstNo:1,lastNo:f.status.counts.collectedRun};}};return f;};
 const opts={emails:['a','b','c'],concurrency:2,perWindowMinutes:120,totalCount:1000,totalMinutes:600,warm:'first' as const,countryHour:40,minFollowers:100000,maxFollowers:10000000};
 const rot=new Rotation({launch:async(e,o)=>{launched.push({email:e,mode:o.mode,gap:o.gapMax,switchOnFail:!!o.switchOnFail});return runs[e]=mk(e);},
  busy:()=>false,name:e=>e.toUpperCase(),save:r=>saved.push(r.state),now:()=>t,close:async e=>{closed.push(e);return true;}},opts);
 assert.deepEqual(turnOptions(opts,true),{mode:'full',stopBy:'minutes',stopValue:120,gapMin:0,gapMax:0,countryHour:40,seedRules:{...turnOptions(opts,true).seedRules},switchOnFail:true});
 assert.equal(turnOptions(opts,false).mode,'collect');
 await rot.tick();assert.deepEqual(rot.running(),['a']);
 await rot.tick();assert.deepEqual(rot.running(),['a'],'one launch per 20 s');
 t+=21_000;await rot.tick();assert.deepEqual(rot.running(),['a','b']);
 t+=21_000;await rot.tick();assert.deepEqual(rot.running(),['a','b'],'never more than the concurrency');
 assert.ok(launched.every(l=>l.gap===0&&l.switchOnFail&&l.mode==='full'),'first turns warm up, no gap, switch on 3 fails');
 // a's turn ends on 3 failed pages → c starts (queue order), a waits for its rest
 runs.a.status.counts.collectedRun=300;runs.a.status.state='stopped';runs.a.status.endReason='paging_failed';
 t+=21_000;await rot.tick();assert.deepEqual(rot.running(),['b','c']);
 assert.equal(rot.rec.turns[0].endReason,'paging_failed');assert.equal(rot.rec.turns[0].collected,300);
 assert.deepEqual(closed,['a'],'a window is closed when its turn ends');
 // b restricted → leaves the rotation; a comes back (collect only: its second turn)
 runs.b.status.state='restricted';runs.b.status.error='challenge';
 t+=3*60_000;await rot.tick();
 assert.ok(rot.rec.excluded.b);assert.deepEqual(rot.running(),['c','a']);assert.equal(launched.at(-1)!.mode,'collect');
 // total count reached → every window stopped, record done
 runs.c.status.counts.collectedRun=800;
 t+=21_000;await rot.tick();
 assert.equal(rot.rec.state,'done');assert.equal(rot.rec.endReason,'count');assert.equal(rot.rec.collected,1100);
 assert.deepEqual(rotationTotals(rot.rec).map(x=>[x.email,x.turns,x.collected]),[['a',2,300],['b',1,0],['c',1,800]]);
 assert.ok(saved.length>0);
 assert.deepEqual(closed.sort(),['a','a','b','c'],'every ended turn closes its window');
});

test('rotation: total time ends it; manual stop; start failures exclude after 2', async ()=>{
 const {Rotation}=await import('../server/grow/rotation');
 let t=0;const live:any[]=[];
 const base={concurrency:1,perWindowMinutes:120,totalCount:0,totalMinutes:60,warm:'never' as const,countryHour:40,minFollowers:1,maxFollowers:2};
 const ok=new Rotation({launch:async()=>{const f:any={runId:'1',status:{state:'running',country:'',counts:{collectedRun:5},endReason:null},stop(){f.status.state='stopped';},summary:()=>({firstNo:1,lastNo:5})};live.push(f);return f;},
  busy:()=>false,name:e=>e,save:()=>{},now:()=>t,close:async()=>true},{...base,emails:['x']});
 await ok.tick();t+=61*60_000;await ok.tick();
 assert.equal(ok.rec.state,'done');assert.equal(ok.rec.endReason,'time');assert.equal(live[0].status.state,'stopped');
 const bad=new Rotation({launch:async()=>{throw new Error('打开窗口失败');},busy:()=>false,name:e=>e,save:()=>{},now:()=>t,close:async()=>true},{...base,emails:['y'],totalMinutes:600});
 await bad.tick();t+=31*60_000;await bad.tick();
 assert.ok(bad.rec.excluded.y);t+=21_000;await bad.tick();assert.equal(bad.rec.state,'done');assert.equal(bad.rec.endReason,'no_window');
 const man=new Rotation({launch:async()=>({runId:'2',status:{state:'running',country:'',counts:{collectedRun:0},endReason:null},stop(){},summary:()=>({firstNo:1,lastNo:0})}) as any,
  busy:()=>false,name:e=>e,save:()=>{},now:()=>t,close:async()=>true},{...base,emails:['z'],totalMinutes:600});
 await man.tick();man.stop();assert.equal(man.rec.state,'stopping');
});

test('rotation 2026-11-13: fresh first turn, low-yield options, 轮动养号 ends after its rounds (no total time)', async ()=>{
 const {Rotation,turnOptions}=await import('../server/grow/rotation');
 const {NET_RETRY_S}=await import('../server/grow/runner');
 assert.ok(NET_RETRY_S.reduce((a,b)=>a+b,0)>=10*60&&NET_RETRY_S.reduce((a,b)=>a+b,0)<=15*60,'network retries last 10–15 min');
 const base={emails:['a','b'],concurrency:1,perWindowMinutes:120,totalCount:0,totalMinutes:600,countryHour:40,minFollowers:1,maxFollowers:2};
 const fresh={...base,warm:'fresh' as const,lowPages:3,lowNew:2};
 assert.equal(turnOptions(fresh,true).mode,'fresh');assert.equal(turnOptions(fresh,false).mode,'collect');
 assert.deepEqual(turnOptions(fresh,false).lowYield,{pages:3,minNew:2});
 assert.equal(turnOptions({...fresh,lowPages:0},false).lowYield,undefined,'0 = off');
 const w={...base,kind:'warm' as const,warm:'never' as const,totalMinutes:0,warmRounds:2,reelsMinutes:30};
 const wo=turnOptions(w,false);
 assert.equal(wo.mode,'fresh');assert.equal(wo.paging,false);assert.equal(wo.stopBy,'minutes');assert.equal(wo.stopValue,30);assert.equal(wo.switchOnFail,undefined);
 let t=0;let seq=0;const runs:any[]=[];const modes:string[]=[];
 const rot=new Rotation({launch:async(e,o)=>{modes.push(o.mode);const f:any={runId:String(++seq),email:e,status:{state:'running',country:'GB',counts:{collectedRun:0},endReason:null,error:null},stop(){f.status.state='stopped';},summary:()=>({firstNo:1,lastNo:0})};runs.push(f);return f;},
  busy:()=>false,name:e=>e,save:()=>{},now:()=>t,close:async()=>true},w);
 assert.equal(rot.rec.endsAt,null,'轮动养号 has no total time');
 const finish=()=>{for(const r of runs)if(r.status.state==='running'){r.status.state='stopped';r.status.endReason='time';}};
 for(let i=0;i<12&&rot.rec.state==='running';i++){await rot.tick();t+=3*60_000;finish();}
 await rot.tick();
 assert.equal(rot.rec.state,'done');assert.equal(rot.rec.endReason,'rounds');
 assert.deepEqual(rot.rec.turns.map(x=>x.email),['a','b','a','b'],'2 rounds each, in queue order');
 assert.ok(modes.every(m=>m==='fresh'));
 // a failed warm turn does not count as a round
 t=0;seq=0;runs.length=0;
 const rot2=new Rotation({launch:async(e)=>{const f:any={runId:String(++seq),status:{state:'running',country:'',counts:{collectedRun:0},endReason:null,error:null},stop(){},summary:()=>({firstNo:1,lastNo:0})};runs.push(f);return f;},
  busy:()=>false,name:e=>e,save:()=>{},now:()=>t,close:async()=>true},{...w,emails:['a'],warmRounds:1});
 await rot2.tick();runs[0].status.state='failed';runs[0].status.error='网络';t+=3000;await rot2.tick();t+=31*60_000;await rot2.tick();
 assert.equal(rot2.rec.state,'running');assert.equal(rot2.rec.turns.length,2,'tried again after the failure rest');
 runs[1].status.state='stopped';runs[1].status.endReason='time';t+=60_000;await rot2.tick();
 assert.equal(rot2.rec.state,'done');assert.equal(rot2.rec.endReason,'rounds');
});

test('rotation 定时启动 2026-11-14: kept on disk, started when due, missed long ago → dropped with a note, cancel', async ()=>{
 const {mkdtempSync,existsSync,writeFileSync,readFileSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {GrowService}=await import('../server/grow/grow.service');
 const dir=mkdtempSync(join(tmpdir(),'grow-sched-'));
 // no constructor (it reads the real data dir); only the schedule parts, against a temp dir
 const mk=()=>{const s:any=Object.create(GrowService.prototype);Object.assign(s,{schedule:null,scheduleNote:null,schedTimer:null,rotation:null,runners:new Map(),names:new Map()});
  s.rotDir=()=>dir;s.started=[] as any[];s.beginRotation=async(b:any)=>{s.started.push(b);return {id:'x'};};return s;};
 const svc=mk();
 const at=new Date(Date.now()+2*3600_000).toISOString();
 const r=await svc.startRotation({kind:'warm',concurrency:3,warmRounds:2,startAt:at});
 assert.equal(r.scheduled.at,at);assert.equal(r.scheduled.kind,'warm');assert.equal(svc.started.length,0);
 assert.ok(existsSync(join(dir,'scheduled.json')));
 await assert.rejects(svc.startRotation({kind:'warm',startAt:at}),/已经有一个定时轮动/);
 assert.equal(svc.rotationInfo().scheduled.at,at);
 await svc.checkSchedule();assert.equal(svc.started.length,0);        // not due yet
 // a restart (new service) picks the schedule up again
 const svc2=mk();svc2.loadSchedule();assert.equal(svc2.schedule.at,at);
 // due → started once, without startAt, schedule gone
 svc2.schedule.at=new Date(Date.now()-1000).toISOString();
 await svc2.checkSchedule();assert.equal(svc2.started.length,1);assert.equal(svc2.started[0].startAt,undefined);assert.equal(svc2.started[0].warmRounds,2);
 assert.equal(svc2.schedule,null);assert.equal(existsSync(join(dir,'scheduled.json')),false);
 // a start that fails at the time leaves a note
 const svc3=mk();svc3.beginRotation=async()=>{throw new Error('已经有一个轮动(采集或养号)在跑了');};
 svc3.setSchedule({at:new Date(Date.now()-1000).toISOString(),createdAt:new Date().toISOString(),body:{kind:'collect'}});
 await svc3.checkSchedule();assert.match(svc3.scheduleNote,/没能启动.*已经有一个轮动/);
 // missed by more than an hour while the API was down → dropped
 writeFileSync(join(dir,'scheduled.json'),JSON.stringify({at:new Date(Date.now()-2*3600_000).toISOString(),createdAt:'',body:{kind:'collect'}}));
 const svc4=mk();svc4.loadSchedule();assert.equal(svc4.schedule,null);assert.match(svc4.scheduleNote,/错过/);
 // cancel
 const svc5=mk();await svc5.startRotation({kind:'collect',totalMinutes:600,startAt:new Date(Date.now()+600_000).toISOString()});
 svc5.cancelSchedule();assert.equal(svc5.schedule,null);assert.equal(existsSync(join(dir,'scheduled.json')),false);
 assert.throws(()=>svc5.cancelSchedule(),/没有定时轮动/);
 // in the past / more than 7 days ahead
 await assert.rejects(mk().startRotation({kind:'collect',startAt:new Date(Date.now()+8*86400_000).toISOString()}),/7 天/);
 for(const s of [svc,svc2,svc3,svc4,svc5])s.setSchedule(null);
 void readFileSync;
});

test('网络/代理不通 2026-11-15: IP lookup country code; 2 windows on the network → pause, not counted; one bad window still counted', async ()=>{
 const {ipCountry}=await import('../server/grow/page-api');
 assert.equal(ipCountry({country:'Japan',country_code:'JP'}),'JP','api.ip.sb: full name in country, code in country_code');
 assert.equal(ipCountry({country:'BR'}),'BR','ipinfo');
 assert.equal(ipCountry({country:'Brazil'}),'','a name only is not a code');
 const {Rotation,isNetworkEnd,NET_PAUSE_MIN}=await import('../server/grow/rotation');
 assert.ok(isNetworkEnd('error','打开窗口失败:代理不可用,已按设置阻止开号:读响应超时'));
 assert.ok(isNetworkEnd('network',null));
 assert.ok(isNetworkEnd('error','网络持续打不开 Instagram(约 12 分钟):page.goto: net::ERR_TUNNEL_CONNECTION_FAILED'));
 assert.ok(!isNetworkEnd('paging_failed',null)&&!isNetworkEnd('error','连续 3 个账号都没点到「关注」按钮'));
 let t=0;const runs:Record<string,any>={};let n=0;
 const mk=()=>{const f:any={runId:String(++n),status:{state:'running',country:'',counts:{collectedRun:0},endReason:null,error:null},stop(){f.status.state='stopped';f.status.endReason??='manual';},summary:()=>({firstNo:1,lastNo:0})};return f;};
 const rot=new Rotation({launch:async e=>runs[e]=mk(),busy:()=>false,name:e=>e,save:()=>{},now:()=>t,close:async()=>true},
  {emails:['a','b','c','d'],concurrency:2,perWindowMinutes:120,totalCount:0,totalMinutes:6000,warm:'never',countryHour:40,minFollowers:1,maxFollowers:2});
 await rot.tick();t+=21_000;await rot.tick();assert.deepEqual(rot.running(),['a','b']);
 const fail=(e:string,msg='打开窗口失败:代理不可用,已按设置阻止开号:读响应超时')=>{runs[e].status.state='failed';runs[e].status.endReason='error';runs[e].status.error=msg;};
 // a fails on the proxy → c starts; then b's paging ends on the network → 2 windows → pause
 fail('a');t+=21_000;await rot.tick();assert.deepEqual(rot.running(),['b','c']);assert.ok(!rot.rec.pausedUntil,'one window alone does not pause');
 runs.b.status.state='stopped';runs.b.status.endReason='network';t+=21_000;await rot.tick();
 assert.equal(rot.rec.pausedUntil,new Date(t+NET_PAUSE_MIN[0]*60_000).toISOString());assert.deepEqual(rot.running(),['c'],'no new window while paused');
 assert.ok(rot.rec.log.some(l=>l.includes('2 个窗口接连因为网络/代理不通结束')));
 // during the pause: c fails on the network too → not counted, no exclusion; nothing starts
 fail('c');t+=60_000;await rot.tick();assert.deepEqual(rot.running(),[]);assert.deepEqual(rot.rec.excluded,{});
 // pause over → windows start again; a is not resting 30 min (its failure was the network's)
 t+=5*60_000;await rot.tick();assert.equal(rot.rec.pausedUntil,null);assert.equal(rot.running().length,1);
 assert.ok(rot.rec.log.some(l=>l.includes('网络暂停结束')));
 const first=rot.running()[0];t+=21_000;await rot.tick();const second=rot.running().find(e=>e!==first)!;
 // they fail again → the second pause is longer
 fail(first);fail(second);t+=21_000;await rot.tick();
 assert.equal(rot.rec.pausedUntil,new Date(t+NET_PAUSE_MIN[1]*60_000).toISOString());assert.deepEqual(rot.rec.excluded,{},'still nobody excluded');
 // network back: a turn that collects resets the pause length; a lone window with a dead proxy still leaves after 2 fails
 t+=11*60_000;await rot.tick();const w=rot.running()[0];runs[w].status.counts.collectedRun=50;runs[w].status.state='stopped';runs[w].status.endReason='time';
 t+=21_000;await rot.tick();
 const lone=rot.running()[0];fail(lone);t+=21_000;await rot.tick();
 assert.ok(!rot.rec.pausedUntil);
 t+=31*60_000;
 for(let i=0;i<8;i++){ // run the queue until the lone window gets its next turn
  await rot.tick();if(rot.running().includes(lone))break;for(const e of rot.running()){runs[e].status.counts.collectedRun=5;runs[e].status.state='stopped';runs[e].status.endReason='time';}t+=3*60_000;
 }
 assert.ok(rot.running().includes(lone));fail(lone);t+=21_000;await rot.tick();
 assert.match(rot.rec.excluded[lone]??'',/连续 2 轮出错/);
});
