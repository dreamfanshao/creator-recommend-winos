import {UI} from './locale';

// Pop-ups that cover the Instagram page during a grow run (user decision 2026-11-10: "下次遇到能不能系统去处理").
// Seen 2026-11-10 on 韩国环境 3 (interface ko): a Meta consent modal "Instagram 앱을 사용하려면 다음 항목에 동의해야 합니다"
// with [필수] items (개인정보의 수집 및 이용 / 다른 Meta Companies와 데이터 공유). It covered every follow / save button
// for ~70 minutes. Its exact controls were NOT captured (it was gone when inspected), so the handler works by text.
//  consent → tick only the rows marked required, never "agree to all" / optional rows, then press the agree button
//  dismiss → harmless prompts (notifications, save login info): "Not now"
//  ours    → dialogs the run itself opened (unfollow menu): leave alone
//  unknown → never touched; a click it blocks stops the run for a person to look (challenges are handled by the guard)

export type DialogKind='meta-ads'|'consent'|'dismiss'|'ours'|'unknown';

const AGREE_WORD=/동의|同意|agree|consent|accept/i;
export const REQUIRED_MARK=/필수|必須|必需|必选|必選|\brequired\b/i;
export const OPTIONAL_MARK=/선택|任意|可选|可選|\boptional\b/i;
export const ALL_MARK=/모두|전체|すべて|全て|全部|\ball\b/i;
const DISMISS_TEXT=/알림 설정|알림 켜기|알림을 켜|通知をオン|turn on notifications|打开通知|开启通知|로그인 정보를 저장|ログイン情報を保存|save your login info|保存登录信息|儲存登入資料|開啟通知|activer les notifications|enregistrer vos informations de connexion|attiva le notifiche|salva le informazioni di accesso|activar las notificaciones|guardar (?:tus )?datos de inicio de sesión|meldingen inschakelen|aanmeldgegevens opslaan|hidupkan pemberitahuan|simpan maklumat log masuk|i-on ang mga notification|i-save ang impormasyon sa pag-log in/i;

export const AGREE_BUTTON=/^(?:동의|동의함|동의합니다|동의하고 계속하기|同意する|同意して続行|同意|同意并继续|agree|i agree|agree and continue|accept|continue|계속|계속하기|続ける|继续|다음|次へ|next|확인|ok)$/i;
export const DISMISS_BUTTON=/^(?:나중에 하기|나중에|not now|後で|今はしない|稍后|以后再说|暂不|稍後|暫不|Pas maintenant|Non ora|Ahora no|Nu niet|Bukan sekarang|Nanti sahaja|Huwag muna|Nie nou nie)$/iu;

const META_AD_HEADINGS={
 intro:/autorisez ou non le traitement de vos données à des fins publicitaires|verarbeitung deiner daten zu werbezwecken erlauben oder ablehnen|(?:allow|choose whether to allow) (?:us to process|the processing of) your data for ad(?:vertising)? purposes/iu,
 plan:/voulez-vous vous abonner ou continuer à utiliser nos produits sans paiement avec des publicités|(?:möchtest du|willst du) (?:ein abo abschließen|abonnieren) oder unsere produkte (?:weiterhin )?(?:kostenlos|ohne zahlung) mit werbung (?:nutzen|verwenden)|do you want to subscribe or continue using our products (?:for free|without paying) with ads/iu,
 terms:/pour utiliser nos produits sans frais avec des publicités,?\s+vous devez accepter que meta traite vos données|um unsere produkte (?:kostenlos|ohne zahlung) mit werbung zu nutzen,?\s+musst du (?:zustimmen|akzeptieren)|to use our products (?:for free|without paying) with ads,?\s+you (?:need to|must) agree (?:to let|that) meta/iu,
 preferences:/vous pouvez gérer votre expérience publicitaire|du kannst (?:dein werbeerlebnis|deine werbeerfahrung) verwalten|you can manage your ad experience/iu,
} as const;
type MetaAdStage=keyof typeof META_AD_HEADINGS;
function metaAdStage(text:string):MetaAdStage|undefined{
 return (Object.keys(META_AD_HEADINGS) as MetaAdStage[]).find(stage=>META_AD_HEADINGS[stage].test(text));
}
const META_AD_SURFACE=new RegExp(Object.values(META_AD_HEADINGS).map(pattern=>pattern.source).join('|'),'iu');
const META_AD_FREE=/^(?:utiliser sans paiement avec des publicités|(?:kostenlos|ohne zahlung) mit werbung (?:nutzen|verwenden)|kostenlose nutzung mit werbung|use (?:for free|without paying) with ads)$/iu;
const META_AD_START=/^(?:démarrer|loslegen|starten|get started)$/iu;
const META_AD_CONTINUE=/^(?:continuer|weiter|continue)$/iu;
const META_AD_ACCEPT=/^(?:accepter|akzeptieren|zustimmen|accept|agree)$/iu;
const META_AD_KEEP=/^ok$/iu;
const META_AD_CURRENT=/votre choix actuel|deine aktuelle (?:auswahl|einstellung)|derzeitige auswahl|your current choice/iu;

type MetaAdAction={stage:MetaAdStage;selector:string;label:string};
export function metaAdAction(dialog:DialogScan):MetaAdAction|null{
 const stage=metaAdStage(dialog.text);
 if(!stage)return null;
 const buttons=(label:RegExp)=>{
  const matches=dialog.btns.filter(button=>label.test(button.text.trim()));
  return matches.length===1&&!matches[0].disabled
   ?{stage,selector:`[data-grow-dlg="b${matches[0].i}"]`,label:matches[0].text}:null;
 };
 switch(stage){
  case 'intro':return buttons(META_AD_START);
  case 'terms':return buttons(META_AD_ACCEPT);
  case 'preferences':return META_AD_CURRENT.test(dialog.text)?buttons(META_AD_KEEP):null;
  case 'plan':{
   const radios=dialog.radios??[];
   const free=radios.filter(radio=>radio.text.split(/\r?\n/).some(line=>META_AD_FREE.test(line.trim())));
   if(free.length!==1||free[0].disabled)return null;
   if(free[0].checked&&radios.some(radio=>radio!==free[0]&&radio.checked))return null;
   return free[0].checked?buttons(META_AD_CONTINUE):{stage,selector:`[data-grow-dlg="r${free[0].i}"]`,label:'免费使用（有广告）'};
  }
 }
}

export function classifyDialog(text:string):DialogKind{
 const t=(text||'').trim();
 if(!t)return 'unknown';
 if(metaAdStage(t))return 'meta-ads';
 if(t.split(/\r?\n/).some(line=>UI.unfollow.test(line.trim())))return 'ours';
 if(AGREE_WORD.test(t)&&REQUIRED_MARK.test(t))return 'consent';
 if(DISMISS_TEXT.test(t))return 'dismiss';
 return 'unknown';
}

/** A consent row: tick it only when it is marked required, not optional, and is not an "agree to all" row. */
export const tickRow=(rowText:string,checked:boolean)=>!checked&&REQUIRED_MARK.test(rowText)&&!OPTIONAL_MARK.test(rowText)&&!ALL_MARK.test(rowText);
/** The button that confirms a consent step (never "agree to all"). */
export const agreeButton=(texts:string[])=>texts.findIndex(t=>AGREE_BUTTON.test(t.trim())&&!ALL_MARK.test(t));
export const dismissButton=(texts:string[])=>texts.findIndex(t=>DISMISS_BUTTON.test(t.trim()));

/**
 * In-page (string script: no named functions, see docs/grow.md): the top visible dialog, its checkbox rows and its
 * buttons. Each control is tagged data-grow-dlg="c<i>" / "b<i>" so the runner can click it with the human pointer.
 * A row = the highest ancestor of a checkbox that holds no other checkbox (so "agree to all" never borrows the text
 * of the rows under it).
 */
export const DIALOG_SCAN=`(() => {
 document.querySelectorAll('[data-grow-dlg]').forEach(e => e.removeAttribute('data-grow-dlg'));
 const vis = e => { const r = e.getBoundingClientRect(); const style = getComputedStyle(e); return r.width > 0 && r.height > 0 && style.visibility !== 'hidden'; };
 const disabled = e => e.matches(':disabled') || !!e.closest('[aria-disabled=true]');
 const metaAds = ${META_AD_SURFACE};
 const ds = [...document.querySelectorAll('[role=dialog],[aria-modal=true]')].filter(vis);
 const heading = !ds.length && [...document.querySelectorAll('h1,h2,h3,[role=heading]')].find(e => metaAds.test(e.innerText || '') && vis(e) && !e.closest('article'));
 const main = document.querySelector('main,[role=main]');
 const fullPageAd = !ds.length && (heading || (!document.querySelector('article') && metaAds.test((main || document.body)?.innerText || '')));
 const d = ds[ds.length - 1] || (fullPageAd && (heading?.closest('main,[role=main]') || main || document.body));
 if (!d) return null;
 const text = [heading && heading.innerText, (d.innerText || '').trim()].filter(Boolean).join('\\n').slice(0, 1500);
 const isMetaAds = !!fullPageAd || metaAds.test(text);
 const boxes = [...d.querySelectorAll('[role=checkbox],input[type=checkbox]')];
 const rows = boxes.map((b, i) => {
  let row = b;
  while (row.parentElement && row.parentElement !== d && row.parentElement.querySelectorAll('[role=checkbox],input[type=checkbox]').length === 1) row = row.parentElement;
  let target = b;
  if (!vis(target)) target = b.closest('label') || b.parentElement || b;
  target.setAttribute('data-grow-dlg', 'c' + i);
  return { i, text: (row.innerText || '').trim().slice(0, 200), checked: b.getAttribute('aria-checked') === 'true' || b.checked === true };
 });
 const radioSelector = '[role=radio],input[type=radio]';
 const radios = isMetaAds ? [...d.querySelectorAll(radioSelector)].filter(e => !e.parentElement?.closest(radioSelector)).map((r, i) => {
  let row = r;
  while (row.parentElement && row.parentElement !== d && row.parentElement.querySelectorAll(radioSelector).length === 1) row = row.parentElement;
  const label = r.labels?.[0] || r.closest('label');
  const labelled = (r.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map(id => document.getElementById(id)?.innerText || '').join(' ');
  const target = label && vis(label) ? label : vis(r) ? r : row;
  target.setAttribute('data-grow-dlg', 'r' + i);
  const text = [r.getAttribute('aria-label'),labelled,label?.innerText,row.innerText].filter(Boolean).join('\\n');
  return {i,text:text.trim().slice(0,500),checked:r.getAttribute('aria-checked') === 'true' || r.checked === true,disabled:!vis(target) || disabled(r)};
 }) : [];
 const selector = isMetaAds ? 'button,[role=button],a[href],[role=link]' : 'button,[role=button]';
 const btns = [...d.querySelectorAll(selector)].filter(vis).filter(b => !b.querySelector('[role=checkbox],input[type=checkbox]')
  && (!isMetaAds || (!b.closest(radioSelector) && !b.querySelector(radioSelector)))).map((b, i) => {
  b.setAttribute('data-grow-dlg', 'b' + i);
  return { i, text: (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 100), disabled:disabled(b) };
 });
 return { text, rows, btns, radios };
})()`;
export type DialogScan={text:string;rows:{i:number;text:string;checked:boolean}[];btns:{i:number;text:string;disabled?:boolean}[];
 radios?:{i:number;text:string;checked:boolean;disabled?:boolean}[]};
