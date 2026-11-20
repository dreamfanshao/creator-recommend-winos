// Grow (养号 + Reels 采集) — per-country rules.
// Countries (user decision 2026-11-10): JP, KR first; then US, GB, DE, FR, BR, SG, SA, ID ("做一下这些国家的适配").
// Arabic is one region, not one country (user decision 2026-11-10: "阿拉伯语地区就特殊一点不单独找某个国家的博主，各个阿拉伯语
// 国家的博主都关注一些"): a window whose exit IP is in any member country (the user can only buy UAE IPs) targets ARAB;
// Arabic-script content counts. Seed bloggers (user decisions 2026-11-10): the 10 largest Arabic Instagram countries,
// each with 4 of the 9 niches at random (kept in state), one blogger each = 40 ("每个国家的赛道也减半，随机取四个");
// searched as "<niche word> <country word>"; for language-only matches the search group is separate from the known country. Recommended bloggers are looked for only on the followed bloggers of EG, SA, IQ, AE ("关注博主还是那些都要，
// 只是后面的根据关注博主主页找推荐博主只看这四个").
// Country of a window = the country of its exit IP. Content judging: 1) caption / name text, 2) profile name / bio (cheap
// PageContent query), 3) "About this account" country (rate-limited, hourly cap). Unknown after all three → not target.
// Matching non-English, non-Chinese languages are valid across countries. English and Chinese still need a local marker
// or a verified profile country. Other languages and scripts are rejected by the existing language rules.

export type GrowCountry='JP'|'KR'|'US'|'GB'|'DE'|'FR'|'BR'|'SG'|'ARAB'|'ID'|'CA'|'IT'|'ES'|'MX'|'NL'|'HK'|'MY'|'PH'|'AU'|'ZA';
export type Niche={key:string;label:string;keywords:string[]};
export type Lang='en'|'de'|'fr'|'pt'|'es'|'it'|'nl'|'id'|'tr'|'ms'|'fil'|'af'|'ca'|'zu'|'xh';

// Persian / Urdu letters that Arabic does not use (پ چ ژ گ ٹ ڈ ڑ ں ے ۓ, and the Persian forms ک ی — Arabic keyboards type
// ك ي): Arabic script but not Arabic
const FA_UR=/[\u067e\u0686\u0698\u06af\u0679\u0688\u0691\u06ba\u06d2\u06d3\u06a9\u06cc]/;
const KANA=/[\u3040-\u30ff]/,HANGUL=/[\uac00-\ud7a3]/,HAN=/[\u4e00-\u9fff]/,THAI=/[\u0e00-\u0e7f]/,CYR=/[\u0400-\u04ff]/,ARAB=/[\u0600-\u06ff]/,
 DEVA=/[\u0900-\u097f]/,HEB=/[\u0590-\u05ff]/;

export type GrowLocale={
 code:GrowCountry;name:string;
 /** a script only this country uses: proves the target (JP kana, KR Hangul) */
 script:RegExp|null;
 /** scripts that prove another country's content */
 other:(t:string)=>boolean;
 /** Han characters: ok = used here (SG) · soft = no only on a profile (JP kanji captions, KR) · no = Chinese content */
 han:'ok'|'soft'|'no';
 /** Matching Latin-script languages, detected by detectLang. English still needs geographic evidence. */
 langs:Lang[];
 /** flag / cities / currency of the country: yes, after the "another language" check */
 place:RegExp|null;
 /** "About this account" country value (the name is in the viewer's interface language) */
 countryName:RegExp;
 /** a region (ARAB): the member countries, each with its "About this account" names and place markers */
 members?:{code:string;name:string;names:RegExp;place:RegExp}[];
 /** a region's seed plan: one blogger per niche in each of these countries; `search` = the country word added to keywords */
 seedCountries?:{code:string;search:string}[];
 /** a region: how many of the 9 niches each seed country gets (picked at random once per window) */
 nichesPerCountry?:number;
 /** a region: recommended bloggers are looked for only on followed bloggers of these countries */
 recommendFrom?:string[];
 /** expected browser time zones (prefix match) and language prefixes — a mismatch is only a warning */
 tz:string[];browserLangs:string[];
 niches:Niche[];
};

export const NICHE_LABELS:[string,string][]=[['beauty','美妆护肤'],['fashion','时尚穿搭'],['food','美食 / 探店'],['parenting','母婴育儿'],['home','家居 / 生活好物'],['pet','宠物'],['fitness','健身 / 运动'],['travel','旅行'],['tech','数码 / 开箱']];
const niches=(kw:Record<string,string[]>)=>NICHE_LABELS.map(([key,label])=>({key,label,keywords:kw[key]??[]}));

const flag=(cc:string)=>String.fromCodePoint(...[...cc].map(c=>0x1f1e6+c.charCodeAt(0)-65));
/** flag + whole words (Latin words get word boundaries; Arabic words do not need them) */
const place=(cc:string|string[],words:string[],extra='')=>new RegExp([...(Array.isArray(cc)?cc:[cc]).map(flag),...(extra?[extra]:[]),...(words.length?[`(?<![\\p{L}])(?:${words.join('|')})(?![\\p{L}])`]:[])].join('|'),'iu');
const scripts=(...rs:RegExp[])=>(t:string)=>rs.some(r=>r.test(t));
const names=(...n:string[])=>new RegExp(`^(?:${n.join('|')})$`,'i');

const EN_KW={beauty:['skincare','makeup','beauty'],fashion:['ootd','outfit ideas','fashion'],food:['foodie','easy recipes','food review'],
 parenting:['mom life','toddler mom','parenting'],home:['home decor','organization','amazon finds'],pet:['dog mom','cat','puppy'],
 fitness:['workout','gym','pilates'],travel:['travel','road trip','travel tips'],tech:['tech review','unboxing','desk setup']};

const COMMON_OTHER_SCRIPTS=scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB);
const localizedNames=['en','de','fr','pt','es','it','nl','zh-Hans','zh-Hant-HK','ja','ko','ar','ms','fil','id','af','ca']
 .map(lang=>new Intl.DisplayNames(lang,{type:'region',style:'long',fallback:'none'}));
const regionNames=(cc:string)=>localizedNames.map(format=>format.of(cc)).filter((name):name is string=>!!name);
const escapePattern=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const countryLabels=(cc:string,...aliases:string[])=>names(...[...new Set([...regionNames(cc),...aliases])].map(escapePattern));

const ARAB_MEMBERS:{code:string;name:string;names:string[];words:string[]}[]=[
 {code:'SA',name:'沙特',names:['Saudi Arabia','沙特阿拉伯','沙特','沙烏地阿拉伯','サウジアラビア','사우디아라비아','المملكة العربية السعودية','السعودية'],words:['ksa','saudi','riyadh','jeddah','dammam','khobar','السعودية','الرياض','جدة','الدمام','الخبر','مكة']},
 {code:'AE',name:'阿联酋',names:['United Arab Emirates','UAE','阿联酋','阿拉伯联合酋长国','阿拉伯聯合大公國','アラブ首長国連邦','아랍에미리트','الإمارات العربية المتحدة','الإمارات'],words:['uae','dubai','abu dhabi','sharjah','ajman','الإمارات','الامارات','دبي','أبوظبي','ابوظبي','الشارقة','عجمان']},
 {code:'KW',name:'科威特',names:['Kuwait','科威特','クウェート','쿠웨이트','الكويت'],words:['kuwait','الكويت']},
 {code:'QA',name:'卡塔尔',names:['Qatar','卡塔尔','卡達','カタール','카타르','قطر'],words:['qatar','doha','قطر','الدوحة']},
 {code:'BH',name:'巴林',names:['Bahrain','巴林','バーレーン','바레인','البحرين'],words:['bahrain','manama','البحرين','المنامة']},
 {code:'OM',name:'阿曼',names:['Oman','阿曼','オマーン','오만','عمان','عُمان'],words:['oman','muscat','مسقط','سلطنة عمان']},
 {code:'YE',name:'也门',names:['Yemen','也门','葉門','イエメン','예멘','اليمن'],words:['yemen','sanaa','اليمن','صنعاء','عدن']},
 {code:'JO',name:'约旦',names:['Jordan','约旦','約旦','ヨルダン','요르단','الأردن','الاردن'],words:['jordan','amman','الأردن','الاردن','عمّان']},
 {code:'LB',name:'黎巴嫩',names:['Lebanon','黎巴嫩','レバノン','레바논','لبنان'],words:['lebanon','beirut','لبنان','بيروت']},
 {code:'PS',name:'巴勒斯坦',names:['Palestine','Palestinian Territories','巴勒斯坦','パレスチナ','팔레스타인','فلسطين'],words:['palestine','gaza','ramallah','فلسطين','غزة','رام الله']},
 {code:'SY',name:'叙利亚',names:['Syria','叙利亚','敘利亞','シリア','시리아','سوريا','سورية'],words:['syria','damascus','aleppo','سوريا','دمشق','حلب']},
 {code:'IQ',name:'伊拉克',names:['Iraq','伊拉克','イラク','이라크','العراق'],words:['iraq','baghdad','erbil','basra','العراق','بغداد','أربيل','البصرة']},
 {code:'EG',name:'埃及',names:['Egypt','埃及','エジプト','이집트','مصر'],words:['egypt','cairo','alexandria','مصر','القاهرة','الإسكندرية','اسكندرية']},
];
export const LOCALES:Record<GrowCountry,GrowLocale>={
 JP:{code:'JP',name:'日本',script:KANA,other:scripts(HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'soft',langs:['en'],place:place('JP',[]),
  countryName:names('日本','일본','Japan','日本国','Japon','Japão','Jepang','اليابان'),tz:['Asia/Tokyo'],browserLangs:['ja'],
  niches:niches({beauty:['コスメ','メイク','スキンケア'],fashion:['コーデ','ファッション','プチプラコーデ'],food:['グルメ','カフェ巡り','おうちごはん'],
   parenting:['育児','子育てママ','ママライフ'],home:['暮らし','収納','インテリア'],pet:['猫のいる暮らし','犬のいる暮らし','ペット'],
   fitness:['筋トレ','ダイエット','ヨガ'],travel:['旅行','国内旅行','絶景'],tech:['ガジェット','開封レビュー','デスクツアー']})},
 KR:{code:'KR',name:'韩国',script:HANGUL,other:scripts(KANA,THAI,CYR,ARAB,DEVA,HEB),han:'soft',langs:['en'],place:place('KR',[]),
  countryName:names('대한민국','한국','韓国','韩国','South Korea','Korea','Republic of Korea','大韩民国','大韓民国','Südkorea','Corée du Sud','Coreia do Sul','Korea Selatan','كوريا الجنوبية'),
  tz:['Asia/Seoul'],browserLangs:['ko'],
  niches:niches({beauty:['뷰티','메이크업','스킨케어'],fashion:['패션','데일리룩','코디'],food:['맛집','먹스타그램','집밥'],
   parenting:['육아','육아맘','아기'],home:['인테리어','살림','집꾸미기'],pet:['강아지','고양이','반려동물'],
   fitness:['운동','헬스','다이어트'],travel:['여행','국내여행','캠핑'],tech:['언박싱','전자기기','데스크테리어']})},
 US:{code:'US',name:'美国',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'no',langs:['en','es'],
  place:place('US',['usa','nyc','new york','los angeles','california','texas','florida','chicago','miami','atlanta','houston','seattle','brooklyn','san francisco','las vegas','boston','nashville','denver','dallas','san diego','philadelphia','new jersey','arizona','colorado','utah','ohio','georgia usa']),
  countryName:names('United States','United States of America','USA','US','美国','美國','アメリカ','アメリカ合衆国','미국','Vereinigte Staaten','États-Unis','Estados Unidos','Amerika Serikat','الولايات المتحدة','الولايات المتحدة الأمريكية'),
  tz:['America/'],browserLangs:['en'],niches:niches(EN_KW)},
 GB:{code:'GB',name:'英国',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'no',langs:['en'],
  place:place('GB',['uk','united kingdom','england','scotland','wales','london','manchester','birmingham','liverpool','leeds','glasgow','edinburgh','bristol','brighton','newcastle','cardiff','sheffield','nottingham'],'\u{1F3F4}\u{E0067}\u{E0062}'),
  countryName:names('United Kingdom','UK','英国','英國','イギリス','영국','Vereinigtes Königreich','Royaume-Uni','Reino Unido','Inggris','Britania Raya','المملكة المتحدة'),
  tz:['Europe/London'],browserLangs:['en'],
  niches:niches({beauty:['uk beauty','skincare uk','makeup'],fashion:['uk fashion','ootd uk','outfit ideas'],food:['london food','uk foodie','recipes'],
   parenting:['uk mum','mum life','toddler'],home:['uk home decor','home inspo','interiors'],pet:['uk dog','dogs of london','cat'],
   fitness:['uk fitness','gym uk','pilates'],travel:['uk travel','london','weekend away'],tech:['tech uk','unboxing','desk setup']})},
 DE:{code:'DE',name:'德国',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'no',langs:['de','en'],
  place:place('DE',['deutschland','germany','berlin','münchen','munich','hamburg','köln','cologne','frankfurt','stuttgart','düsseldorf','leipzig','dresden','hannover','nürnberg','bremen','dortmund']),
  countryName:names('Germany','Deutschland','德国','德國','ドイツ','독일','Allemagne','Alemanha','Jerman','ألمانيا'),
  tz:['Europe/Berlin'],browserLangs:['de'],
  niches:niches({beauty:['hautpflege','makeup','beauty'],fashion:['outfit','mode','ootd'],food:['rezepte','foodblogger','essen'],
   parenting:['mamaleben','mama','kleinkind'],home:['einrichtung','wohnen','haushalt'],pet:['hund','katze','hundeliebe'],
   fitness:['fitness','abnehmen','workout'],travel:['reisen','urlaub','reiseblogger'],tech:['technik','unboxing','gadgets']})},
 FR:{code:'FR',name:'法国',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'no',langs:['fr','en'],
  place:place('FR',['france','paris','lyon','marseille','bordeaux','lille','toulouse','nice','nantes','strasbourg','montpellier','rennes']),
  countryName:names('France','法国','法國','フランス','프랑스','Frankreich','França','Francia','Prancis','فرنسا'),
  tz:['Europe/Paris'],browserLangs:['fr'],
  niches:niches({beauty:['soin visage','maquillage','beauté'],fashion:['tenue du jour','mode','look du jour'],food:['recette','cuisine','restaurant paris'],
   parenting:['maman','vie de maman','bébé'],home:['déco','décoration intérieure','rangement'],pet:['chien','chat','chiot'],
   fitness:['musculation','sport','fitness'],travel:['voyage','vacances','week-end'],tech:['high-tech','unboxing','tech']})},
 BR:{code:'BR',name:'巴西',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'no',langs:['pt','en'],
  place:place('BR',['brasil','brazil','são paulo','sao paulo','rio de janeiro','belo horizonte','curitiba','brasília','brasilia','salvador','fortaleza','recife','porto alegre','goiânia','manaus','florianópolis'],'R\\$'),
  countryName:names('Brazil','Brasil','巴西','ブラジル','브라질','Brasilien','Brésil','البرازيل'),
  tz:['America/Sao_Paulo','America/Fortaleza','America/Recife','America/Bahia','America/Belem','America/Manaus','America/Cuiaba','America/Campo_Grande','America/Porto_Velho','America/Boa_Vista','America/Rio_Branco','America/Maceio','America/Araguaina','America/Noronha','America/Santarem'],
  browserLangs:['pt'],
  niches:niches({beauty:['skincare','maquiagem','beleza'],fashion:['look do dia','moda','ootd'],food:['receitas','gastronomia','comida'],
   parenting:['maternidade','mãe','bebê'],home:['decoração','organização','casa'],pet:['cachorro','gato','pet'],
   fitness:['treino','academia','fitness'],travel:['viagem','turismo','dicas de viagem'],tech:['tecnologia','unboxing','review']})},
 SG:{code:'SG',name:'新加坡',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'ok',langs:['en','id','ms'],
  place:place('SG',['singapore','sg','sgig','sgfood','sgmummy','hdb','bto','jurong','tampines','orchard road','sentosa','punggol','woodlands','新加坡','狮城'],'S\\$'),
  countryName:names('Singapore','新加坡','シンガポール','싱가포르','Singapur','Singapour','Singapura','سنغافورة'),
  tz:['Asia/Singapore'],browserLangs:['en','zh','ms'],
  niches:niches({beauty:['singapore beauty','sg skincare','makeup'],fashion:['sg fashion','singapore ootd','outfit'],food:['singapore food','sgfood','hawker'],
   parenting:['sg mum','singapore parenting','sgbaby'],home:['hdb renovation','sg home','bto'],pet:['sg dog','singapore cat','pet sg'],
   fitness:['sg fitness','singapore gym','run sg'],travel:['singapore','sg travel','staycation'],tech:['sg tech','unboxing','gadgets']})},
 ARAB:{code:'ARAB',name:'阿拉伯语地区',
  // Arabic letters = the region; Persian / Urdu letters (Arabic script, other languages) are checked first in judgeText
  script:/[\u0600-\u06ff]/,other:scripts(KANA,HANGUL,THAI,CYR,DEVA,HEB,FA_UR),han:'no',langs:['en','fr'],
  place:place(ARAB_MEMBERS.map(m=>m.code),ARAB_MEMBERS.flatMap(m=>m.words)),
  countryName:names(...ARAB_MEMBERS.flatMap(m=>m.names)),
  members:ARAB_MEMBERS.map(m=>({code:m.code,name:m.name,names:names(...m.names),place:place(m.code,m.words)})),
  // the 10 largest Arabic Instagram countries (user's list 2026-11-10, by users: EG 22M, IQ 21.7M, SA 18.3M, AE 8.9M, JO 4.7M,
  // KW 3M, LB 2.95M, OM 2.85M, YE 2.4M, PS 1.95M); Oman is searched as مسقط (عمان is also Amman, Jordan)
  seedCountries:[{code:'EG',search:'مصر'},{code:'IQ',search:'العراق'},{code:'SA',search:'السعودية'},{code:'AE',search:'الامارات'},{code:'JO',search:'الاردن'},
   {code:'KW',search:'الكويت'},{code:'LB',search:'لبنان'},{code:'OM',search:'مسقط'},{code:'YE',search:'اليمن'},{code:'PS',search:'فلسطين'}],nichesPerCountry:4,
  recommendFrom:['EG','SA','IQ','AE'],
  tz:['Asia/Dubai','Asia/Riyadh','Asia/Kuwait','Asia/Qatar','Asia/Bahrain','Asia/Muscat','Asia/Aden','Asia/Amman','Asia/Beirut','Asia/Gaza','Asia/Hebron','Asia/Damascus','Asia/Baghdad','Africa/Cairo'],browserLangs:['ar'],
  // each word is searched with a country word after it ("مكياج مصر")
  niches:niches({beauty:['مكياج','العناية بالبشرة','بيوتي بلوقر'],fashion:['موضة','عبايات','ستايل'],food:['مطاعم','اكلات','طبخ'],
   parenting:['امومة','يوميات ام','اطفال'],home:['ديكور','تنظيم المنزل','مشتريات المنزل'],pet:['قطط','كلاب','حيوانات اليفة'],
   fitness:['رياضة','لياقة بدنية','نادي'],travel:['سياحة','سفر','اماكن سياحية'],tech:['تقنية','انبوكسنق','مراجعة جوال']})},
 ID:{code:'ID',name:'印度尼西亚',script:null,other:scripts(KANA,HANGUL,THAI,CYR,ARAB,DEVA,HEB),han:'no',langs:['id','ms','en'],
  // Indonesian slang (banget / gak / nggak / aja / dong / sih / gue) is rare in Malaysian Malay: counts as a place marker
  place:place('ID',['indonesia','jakarta','bandung','surabaya','bali','yogyakarta','jogja','medan','semarang','makassar','malang','bekasi','tangerang','depok','bogor','banget','nggak','gak','aja','gue'],'Rp ?\\d'),
  countryName:names('Indonesia','印度尼西亚','印尼','印度尼西亞','インドネシア','인도네시아','Indonesien','Indonésie','Indonésia','إندونيسيا'),
  tz:['Asia/Jakarta','Asia/Makassar','Asia/Jayapura','Asia/Pontianak'],browserLangs:['id'],
  niches:niches({beauty:['skincare','makeup','racun skincare'],fashion:['ootd','outfit hijab','fashion'],food:['kuliner','resep','makanan'],
   parenting:['ibu','parenting','mpasi'],home:['rumah','dekorasi rumah','racun shopee'],pet:['kucing','anjing','kucing lucu'],
   fitness:['olahraga','diet','gym'],travel:['jalan jalan','wisata','travel'],tech:['gadget','unboxing','review hp']})},
 CA:{code:'CA',name:'加拿大',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['en','fr'],
  place:place('CA',['canada','canadian','toronto','vancouver','montréal','montreal','québec','quebec','ottawa','calgary','edmonton','winnipeg','saskatoon','halifax','ontario','alberta','british columbia'],'加拿大|CA\\$'),
  countryName:countryLabels('CA','加拿大'),tz:['America/Toronto','America/Vancouver','America/Edmonton','America/Winnipeg','America/Halifax','America/St_Johns','America/Regina','America/Moncton','America/Whitehorse','America/Iqaluit','America/Yellowknife','America/Dawson','America/Goose_Bay','America/Glace_Bay','America/Blanc-Sablon','America/Atikokan','America/Swift_Current','America/Creston','America/Fort_Nelson','America/Inuvik','America/Cambridge_Bay','America/Rankin_Inlet','America/Resolute'],browserLangs:['en','fr'],
  niches:niches({beauty:['canadian skincare','beauté québec'],fashion:['canadian fashion','mode montréal'],food:['canadian food','recettes québec'],
   parenting:['canadian mom','maman québec'],home:['home decor canada','déco montréal'],pet:['dogs canada','chien québec'],
   fitness:['canadian fitness','entraînement montréal'],travel:['travel canada','voyage québec'],tech:['tech canada','technologie québec']})},
 IT:{code:'IT',name:'意大利',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['it','en'],
  place:place('IT',['italia','italy','milano','milan','roma','rome','napoli','florence','firenze','torino','bologna','venezia','sicilia','sardegna'],'意大利|義大利'),
  countryName:countryLabels('IT','意大利','義大利'),tz:['Europe/Rome'],browserLangs:['it','en'],
  niches:niches({beauty:['cura della pelle','trucco italiano'],fashion:['moda italiana','look del giorno'],food:['ricette italiane','cucina italiana'],
   parenting:['mamme italiane','vita da mamma'],home:['arredamento casa','organizzare casa'],pet:['cani italiani','gatti italiani'],
   fitness:['allenamento a casa','palestra'],travel:['viaggi in italia','borghi italiani'],tech:['recensioni tecnologia','unboxing italiano']})},
 ES:{code:'ES',name:'西班牙',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['es','ca','en'],
  place:place('ES',['españa','espana','spain','madrid','barcelona','valencia','sevilla','málaga','bilbao','zaragoza','alicante','mallorca','tenerife','galicia','catalunya','cataluña'],'西班牙'),
  countryName:countryLabels('ES','España','西班牙'),tz:['Europe/Madrid','Atlantic/Canary','Africa/Ceuta'],browserLangs:['es','ca','eu','gl','en'],
  niches:niches({beauty:['maquillaje españa','cuidado de la piel'],fashion:['moda españa','look del día'],food:['recetas españolas','comida en madrid'],
   parenting:['maternidad españa','vida de mamá'],home:['decoración españa','orden en casa'],pet:['perros españa','gatos españa'],
   fitness:['entrenamiento españa','rutina de gimnasio'],travel:['viajar por españa','escapadas españa'],tech:['tecnología españa','reseñas móviles']})},
 MX:{code:'MX',name:'墨西哥',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['es','en'],
  place:place('MX',['méxico','mexico','mexican','mexican[oa]s?','cdmx','monterrey','tijuana','canc[úu]n','yucat[áa]n','oaxaca','jalisco','quer[ée]taro','mxn'],'墨西哥|MX\\$'),
  countryName:countryLabels('MX','México','Mexico','Estados Unidos Mexicanos','墨西哥'),
  tz:['America/Mexico_City','America/Cancun','America/Merida','America/Monterrey','America/Matamoros','America/Chihuahua',
   'America/Ciudad_Juarez','America/Ojinaga','America/Mazatlan','America/Bahia_Banderas','America/Hermosillo','America/Tijuana'],
  browserLangs:['es','en'],
  niches:niches({beauty:['maquillaje méxico','cuidado de la piel méxico'],fashion:['moda mexicana','outfits méxico'],food:['recetas mexicanas','dónde comer en cdmx'],
   parenting:['maternidad méxico','mamás mexicanas'],home:['decoración méxico','organización del hogar méxico'],pet:['perros méxico','gatos méxico'],
   fitness:['fitness méxico','rutina de gimnasio méxico'],travel:['viajar por méxico','pueblos mágicos'],tech:['tecnología méxico','reseñas de celulares méxico']})},
 NL:{code:'NL',name:'荷兰',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['nl','en'],
  place:place('NL',['nederland','netherlands','holland','amsterdam','rotterdam','utrecht','den haag','the hague','eindhoven','groningen','haarlem','delft','leiden'],'荷兰|荷蘭'),
  countryName:countryLabels('NL','Holland','The Netherlands','荷兰','荷蘭'),tz:['Europe/Amsterdam'],browserLangs:['nl','en'],
  niches:niches({beauty:['huidverzorging nederland','nederlandse make-up'],fashion:['nederlandse mode','outfit van de dag'],food:['nederlandse recepten','lekker eten amsterdam'],
   parenting:['moederleven','ouderschap nederland'],home:['nederlands interieur','huis inrichten'],pet:['honden nederland','katten nederland'],
   fitness:['thuis trainen','fitness nederland'],travel:['reizen door nederland','dagje weg'],tech:['tech nederland','nederlandse reviews']})},
 HK:{code:'HK',name:'香港',script:null,other:COMMON_OTHER_SCRIPTS,han:'ok',langs:['en'],
  place:place('HK',['hong kong','hongkong','hksar','kowloon','tsim sha tsui','causeway bay','mong kok','sha tin'],'香港|九龍|九龙|港島|尖沙咀|銅鑼灣|旺角|沙田|荃灣|HK\\$'),
  countryName:countryLabels('HK','香港','中國香港','中国香港','香港特別行政區','香港特别行政区','Hong Kong SAR, China','Hong Kong, China'),tz:['Asia/Hong_Kong'],browserLangs:['zh','yue','en'],
  niches:niches({beauty:['香港護膚','香港美妝'],fashion:['香港穿搭','香港時裝'],food:['香港美食','香港探店'],
   parenting:['香港媽媽','香港親子'],home:['香港家居','香港收納'],pet:['香港寵物','香港貓狗'],
   fitness:['香港健身','香港運動'],travel:['香港好去處','香港本地遊'],tech:['香港開箱','香港科技']})},
 MY:{code:'MY',name:'马来西亚',script:null,other:scripts(KANA,HANGUL,THAI,CYR,HEB),han:'ok',langs:['ms','id','en'],
  place:place('MY',['malaysia','kuala lumpur','klang valley','petaling jaya','penang','johor bahru','kuching','kota kinabalu','melaka','selangor','sabah','sarawak','ipoh'],'马来西亚|馬來西亞|吉隆坡|槟城|檳城'),
  countryName:countryLabels('MY','马来西亚','馬來西亞'),tz:['Asia/Kuala_Lumpur','Asia/Kuching'],browserLangs:['ms','en','zh','ta','id'],
  niches:niches({beauty:['penjagaan kulit malaysia','malaysian beauty'],fashion:['fesyen malaysia','ootd malaysia'],food:['makanan malaysia','resepi mudah'],
   parenting:['ibu malaysia','keibubapaan malaysia'],home:['dekorasi rumah malaysia','hiasan rumah'],pet:['kucing malaysia','haiwan peliharaan'],
   fitness:['senaman malaysia','malaysia fitness'],travel:['cuti malaysia','tempat menarik malaysia'],tech:['gajet malaysia','ulasan telefon']})},
 PH:{code:'PH',name:'菲律宾',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['fil','en'],
  place:place('PH',['philippines','pilipinas','pinoy','pinay','manila','metro manila','quezon city','makati','cebu','davao','iloilo','baguio','palawan','boracay'],'菲律宾|菲律賓|₱'),
  countryName:countryLabels('PH','Pilipinas','Filipinas','The Philippines','菲律宾','菲律賓'),tz:['Asia/Manila'],browserLangs:['en','fil','tl','ceb'],
  niches:niches({beauty:['pinay skincare','makeup philippines'],fashion:['pinoy ootd','filipino fashion'],food:['lutong bahay','pinoy food'],
   parenting:['pinay mom','nanay tips'],home:['philippines home decor','ayos bahay'],pet:['philippines pet care','pinoy furparent'],
   fitness:['pinoy workout','fitness philippines'],travel:['gala pilipinas','philippines travel'],tech:['pinoy tech','unboxing philippines']})},
 AU:{code:'AU',name:'澳大利亚',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['en'],
  place:place('AU',['australia','aussie','sydney','melbourne','brisbane','perth','adelaide','canberra','hobart','darwin australia','gold coast','queensland','tasmania','new south wales'],'澳大利亚|澳大利亞|澳洲|AU\\$'),
  countryName:countryLabels('AU','澳大利亚','澳大利亞','澳洲'),tz:['Australia/'],browserLangs:['en'],
  niches:niches({beauty:['australian skincare','beauty australia'],fashion:['australian fashion','aussie outfits'],food:['aussie foodie','australian recipes'],
   parenting:['aussie mum','parenting australia'],home:['australian home decor','aussie home'],pet:['australian pets','dogs australia'],
   fitness:['fitness australia','aussie workout'],travel:['australia travel','aussie road trips'],tech:['tech australia','australian unboxing']})},
 ZA:{code:'ZA',name:'南非',script:null,other:COMMON_OTHER_SCRIPTS,han:'no',langs:['en','af','zu','xh'],
  place:place('ZA',['south africa','suid-afrika','suid afrika','mzansi','cape town','kaapstad','johannesburg','jozi','pretoria','durban','soweto','gauteng','stellenbosch','gqeberha','bloemfontein'],'南非'),
  countryName:countryLabels('ZA','South Africa','Republic of South Africa','Suid-Afrika','iNingizimu Afrika','uMzantsi Afrika','南非'),tz:['Africa/Johannesburg'],browserLangs:['en','af','zu','xh','st','tn','nso','ss','ve','ts','nr'],
  niches:niches({beauty:['south african skincare','suid afrikaanse skoonheid'],fashion:['south african fashion','mzansi fashion'],food:['south african food','braai resepte'],
   parenting:['south african mom','ouerskap suid afrika'],home:['south african home decor','huis inspirasie'],pet:['south africa pets','troeteldiere suid afrika'],
   fitness:['south african fitness','oefen by die huis'],travel:['south africa travel','reis suid afrika'],tech:['south africa tech','tech reviews south africa']})},
};

export const GROW_COUNTRIES=Object.keys(LOCALES) as GrowCountry[];
export const isGrowCountry=(c:unknown):c is GrowCountry=>typeof c==='string'&&Object.hasOwn(LOCALES,c);
/** The rules for a window whose exit IP is in `cc` (an Arabic-speaking country → the ARAB region). */
export function localeForIp(cc:string):GrowLocale|null{
 cc=cc.trim().toUpperCase();
 if(isGrowCountry(cc))return LOCALES[cc];
 return LOCALES.ARAB.members!.some(m=>m.code===cc)?LOCALES.ARAB:null;
}
/** Member country of a region from text (flag / city) or an "About this account" name; null = unknown. */
export function memberOf(loc:GrowLocale,o:{text?:string;countryName?:string|null}):{code:string;name:string}|null{
 for(const m of loc.members??[]){
  if(o.countryName&&m.names.test(o.countryName.trim()))return {code:m.code,name:m.name};
  if(o.text&&m.place.test(o.text))return {code:m.code,name:m.name};
 }
 return null;
}

// ---- language of a Latin-script text: a few common words per language that the others rarely use ----
const STOP:Record<Lang,string[]>={
 en:['the','and','you','with','this','that','your','what','how','just','have','are','was','my','its',"it's","i'm","don't",'these','about','from','love'],
 de:['und','der','die','das','ist','nicht','mit','ich','für','auf','ein','eine','sich','auch','wie','mein','heute','mal','noch','oder','aber','wir','sind','habe'],
 fr:['et','le','les','des','est','une','pour','avec','pas','je','vous','dans','sur','mon','ce','qui',"c'est",'au','aux','du','très','mais','nous','sont',"j'ai"],
 pt:['não','com','uma','meu','minha','você','mais','muito','hoje','isso','essa','esse','também','vocês','aqui','até','pra','tá','né','dos','das','ele','ela'],
 es:['y','el','los','las','pero','muy','hoy','más','también','aquí','esto','esta','eso','con','una','mi','por','del','todo','qué','ella','él'],
 it:['il','che','sono','della','delle','gli','anche','molto','oggi','questo','questa','ciao','tutti','perché','mio','mia'],
 nl:['het','een','van','ik','niet','voor','zijn','maar','ook','wat','dit','deze','wij','jij','heb'],
 id:['dan','yang','di','ini','itu','untuk','dengan','aku','kamu','tidak','ada','juga','dari','ke','bisa','sudah','banget','aja','nya','gak','yg','kalau','lagi','buat','sama'],
 tr:['ve','bir','bu','için','çok','ile','ama','ben','sen','gibi','daha','değil','nasıl','var'],
 ms:['sangat','ianya','apabila','kerana','nak','korang','macam','begini','sahaja','bersama','daripada','sesuai','telefon','jom','kitaorang'],
 fil:['ang','mga','ito','iyan','ngayon','ako','ikaw','namin','ninyo','lahat','bakit','gusto','hindi','talaga','saan'],
 af:['ons','nie','baie','vandag','hierdie','asseblief','julle','sowel','sommer','darem'],
 ca:['aquest','aquesta','amb','avui','molt','dels','pels','perquè','català','nostre','només'],
 zu:['sawubona','ngiyabonga','namuhla','ngempela','lapha','kakhulu','ukuthi','kuyinto'],
 xh:['molo','enkosi','namhlanje','apha','kakhulu','ukuba','ngenene','into'],
};
const STOP_SETS=Object.fromEntries(Object.entries(STOP).map(([k,v])=>[k,new Set(v)])) as Record<Lang,Set<string>>;
const HINTS:[RegExp,Lang][]=[[/ß/,'de'],[/[ãõ]/,'pt'],[/[ñ¿¡]/,'es'],[/[ğış]/,'tr'],[/[œ]/,'fr']];
/** Language of a Latin-script text: at least 2 hits and twice the runner-up, else null. */
export function detectLang(text:string):Lang|null{
 const score:Partial<Record<Lang,number>>={};
 for(const w of (text||'').toLowerCase().split(/[^\p{L}']+/u)){if(!w)continue;for(const l in STOP_SETS)if(STOP_SETS[l as Lang].has(w))score[l as Lang]=(score[l as Lang]??0)+1;}
 for(const [re,l] of HINTS)if(re.test(text||''))score[l]=(score[l]??0)+2;
 const top=(Object.entries(score) as [Lang,number][]).sort((a,b)=>b[1]-a[1]);
 if(!top.length||top[0][1]<2)return null;
 if(top[1]&&top[0][1]<2*top[1][1])return null;
 return top[0][0];
}

const FLAGS=/[\u{1F1E6}-\u{1F1FF}]{2}/gu;
const flagCodes=(t:string)=>[...(t||'').matchAll(FLAGS)].map(m=>[...m[0]].map(c=>String.fromCharCode(c.codePointAt(0)!-0x1f1e6+65)).join(''));

/**
 * 1 = matching language or target country, 0 = non-matching evidence, null = no verdict yet.
 * `strictHan` (a profile name + bio, not a caption): JP / KR treat Han without their own script as Chinese.
 */
export function judgeText(loc:GrowLocale,text:string,strictHan=false):1|0|null{
 const t=text||'';
 if(loc.code==='ARAB'&&FA_UR.test(t))return 0;   // Persian / Urdu before the Arabic-letter rule
 if(loc.script?.test(t))return 1;
 const lang=detectLang(t);
 if(lang&&lang!=='en'&&loc.langs.includes(lang))return 1;
 if(loc.other(t))return 0;
 if(HAN.test(t)&&(loc.han==='no'||(loc.han==='soft'&&strictHan)))return 0;
 if(lang&&!loc.langs.includes(lang))return 0;
 if(loc.place?.test(t))return 1;
 if(flagCodes(t).some(c=>c!==loc.code&&!(loc.members??[]).some(m=>m.code===c)))return 0;
 return null;
}

/** "About this account" country → 1 / 0 / null (not shared). */
export function judgeCountryName(loc:GrowLocale,country:string|null|undefined):1|0|null{
 const c=(country??'').normalize('NFC').trim();
 if(!c)return null;
 return loc.countryName.test(c)?1:0;
}

// Brand / official accounts are excluded from the seed bloggers (user decision 2026-11-10: "不要品牌官方账号").
// Instagram's category is shown in the viewer's interface language, so every pattern lists en / ja / ko / zh.
// "公式" in a creator's bio is common ("公式LINE", "〇〇公式アンバサダー"), so the bio only counts with an explicit
// "official account" phrase; the username / display name count with any official word.
export const OFFICIAL_NAME=/公式|オフィシャル|official|공식|오피셜|官方|offiziell|officiel|officielle|oficial|resmi|رسمي/i;
export const OFFICIAL_BIO=/公式アカウント|オフィシャルアカウント|official (?:account|page|instagram)|공식\s?계정|官方(?:账号|帐号|账户)|offizielle[rs]? (?:account|seite|profil)|(?:compte|page) officiel(?:le)?|(?:conta|perfil|página) oficial|akun resmi|(?:الحساب|الصفحة) الرسمي(?:ة)?/i;
export const isOfficial=(p:{username:string;fullName:string;bio:string})=>OFFICIAL_NAME.test(`${p.username} ${p.fullName}`)||OFFICIAL_BIO.test(p.bio);
export const BRAND_CATEGORY=/brand|product|service|shopping|retail|store|shop\b|company|business|organization|restaurant|cafe|bakery|cosmetics store|media|news|magazine|publisher|tv (?:channel|show|network)|broadcasting|website|app page|agency|ブランド|商品|サービス|ショッピング|小売|ストア|ショップ|企業|会社|レストラン|カフェ|メディア|ニュース|雑誌|出版|テレビ|放送|ウェブサイト|アプリ|代理店|브랜드|제품|서비스|쇼핑|소매|스토어|매장|기업|회사|음식점|레스토랑|카페|미디어|뉴스|잡지|출판|방송|웹사이트|앱|에이전시|品牌|产品|服务|购物|零售|商店|公司|企业|餐厅|咖啡|媒体|新闻|杂志|出版|电视|网站|应用|代理|marke|produkt|dienstleistung|einkaufen|einzelhandel|geschäft|unternehmen|firma|medien|nachrichten|zeitschrift|verlag|fernseh|agentur|marque|produit|achats|commerce|magasin|boutique|entreprise|société|média|actualités|éditeur|télévision|site web|agence|marca|produto|serviço|compras|varejo|loja|empresa|mídia|notícias|revista|editora|televisão|agência|merek|produk|layanan|belanja|toko|perusahaan|bisnis|restoran|kafe|berita|majalah|penerbit|televisi|situs web|agensi|علامة تجارية|منتج|خدمة|تسوق|متجر|شركة|مطعم|مقهى|إعلام|أخبار|مجلة|تلفزيون|موقع|وكالة/i;

export type SeedProfile={username:string;fullName:string;bio:string;category:string;followers:number|null;isPrivate:boolean;isVerified:boolean;lastPostAt:number|null};
export type SeedRules={minFollowers:number;maxFollowers:number|null;maxIdleDays:number};
export const DEFAULT_SEED_RULES:SeedRules={minFollowers:10_000,maxFollowers:null,maxIdleDays:30};

export function seedFollowerRejectReason(followers:number|null|undefined,rules:SeedRules):string|null{
 if(followers==null)return '粉丝数未知';
 if(followers<rules.minFollowers)return `粉丝 ${followers} 少于 ${rules.minFollowers}`;
 if(rules.maxFollowers!=null&&followers>rules.maxFollowers)return `粉丝 ${followers} 多于 ${rules.maxFollowers}`;
 return null;
}

/** Why a candidate is not a usable seed blogger (null = usable, country still to be confirmed). */
export function seedRejectReason(p:SeedProfile,rules:SeedRules,now=Date.now()):string|null{
 if(p.isPrivate)return '私密账号';
 const followerReason=seedFollowerRejectReason(p.followers,rules);
 if(followerReason)return followerReason;
 if(isOfficial(p))return '官方账号';
 if(p.category&&BRAND_CATEGORY.test(p.category))return `品牌/商家分类: ${p.category}`;
 if(!p.lastPostAt||now-p.lastPostAt>rules.maxIdleDays*86400_000)return `近 ${rules.maxIdleDays} 天没有更新`;
 return null;
}

// Exact action names from the localized button text and accessibility labels.
export const UI={
 follow:/^(?:Follow|Follow back|フォロー|フォローする|フォローバック|팔로우|맞팔로우|关注|回关|追蹤|回追|回追蹤|Folgen|Zurückfolgen|Suivre|Suivre en retour|Seguir|Seguir de volta|Seguir también|Segueix|Tornar a seguir|Devolver el seguimiento|متابعة|متابعة بالمثل|Ikuti|Ikuti balik|Ikut|Ikut semula|Segui|Segui anche tu|Ricambia il follow|Volgen|Terugvolgen|Volg terug|Sundan|Sundan pabalik|Volg)$/iu,
 following:/^(?:Following|Requested|Request sent|フォロー中|リクエスト済み|팔로잉|요청됨|已关注|已请求|已追蹤|追蹤中|已要求|已傳送要求|Gefolgt|Abonniert|Angefragt|Abonné(?:e)?|Suivi(?:e)?|Demandé(?:e)?|Demande envoyée|Seguindo|Solicitado(?:a)?|Siguiendo|Seguint|Sol·licitat|Petición enviada|Solicitud enviada|تتم المتابعة|تمت المتابعة|تتابع|أتابع|متابَع|تم الطلب|Mengikuti|Diikuti|Diminta|Sedang mengikuti|Telah diminta|Segui già|Stai seguendo|Già segui|Richiesta inviata|Volgend|Gevolgd|Aangevraagd|Verzoek verzonden|Sinusundan|Hiniling|Volg tans|Versoek gestuur)(?:[\s,]+(?:Chevron down|Down arrow|Dropdown))?$/iu,
 unfollow:/^(?:Unfollow|フォローをやめる|팔로우 취소|取消关注|取消追蹤|停止追蹤|Nicht mehr folgen|Ne plus suivre|Se désabonner|Deixar de seguir|Dejar de seguir|Deixa de seguir|إلغاء المتابعة|Berhenti mengikuti|Berhenti ikut|Non seguire più|Smetti di seguire|Ontvolgen|Niet meer volgen|Huwag nang sundan|I-unfollow|Hou op volg)$/iu,
 save:['Save','保存する','저장','收藏','保存','儲存','珍藏','Speichern','Enregistrer','Salvar','Guardar','حفظ','Simpan','Salva','Opslaan','I-save','Stoor','Desa'],
 saved:['Remove','Unsave','Remove from saved','削除','削除する','保存済み','저장 취소','삭제','取消收藏','已保存','移除','移除珍藏','取消儲存','Entfernen','Supprimer','Retirer','Remover','Eliminar','Quitar','Dejar de guardar','إزالة','Hapus','Alih keluar','Rimuovi','Verwijderen','Opslaan ongedaan maken','Alisin','Verwyder','Suprimeix'],
 similar:/^(?:Similar accounts|Show similar accounts|Suggested for you|Discover people|同じようなアカウント|類似アカウント|おすすめ|비슷한 계정|추천 계정|类似账户|相似账户|为你推荐|相似帳號|類似帳戶|為你推薦|探索用戶|Ähnliche Konten|Vorschläge für dich|Comptes similaires|Suggestions pour vous|Contas semelhantes|Sugestões para você|Cuentas similares|Sugerencias para ti|Descubrir personas|حسابات مشابهة|مقترحة لك|Akun serupa|Disarankan untuk Anda|Akaun serupa|Cadangan untuk anda|Account simili|Suggeriti per te|Scopri persone|Vergelijkbare accounts|Suggesties voor jou|Mensen ontdekken|Mga katulad na account|Iminungkahi para sa iyo|Soortgelyke rekeninge|Voorstelle vir jou)$/iu,
};

export const csvCell=(v:unknown)=>{const s=v==null?'':String(v);return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""').replace(/[\r\n]+/g,' ')+'"':s;};
/** The collection table (user decision 2026-11-10): 序号, 博主ID, 用户名, 主页链接. */
export function collectedCsv(rows:{no:number;pk:string;username:string}[]){
 const lines=[['序号','博主ID','用户名','主页链接'],...rows.map(r=>[r.no,r.pk,r.username,`https://www.instagram.com/${r.username}/`])];
 return '﻿'+lines.map(l=>l.map(csvCell).join(',')).join('\n')+'\n';
}
