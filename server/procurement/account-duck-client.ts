import {request,APIRequestContext} from 'playwright';
import {z} from 'zod';

export const duckProductId='1521721822754662402';
const CATALOG_MAX_BYTES=6_000_000;
/**
 * R56: the whole Instagram catalog is priced (real catalog 2026-10-21: 80 listings; maxListings only guards a broken
 * page), listing pages in parallel (bounded), one deadline for the whole comparison. Tests shorten the deadline.
 */
export const CATALOG={maxListings:200,concurrency:4,deadlineMs:45_000};
export type DuckCredentials={username:string;password:string};
export type DuckStorage=Awaited<ReturnType<APIRequestContext['storageState']>>;
export type DuckQuote={productId:string;unitCents:number;totalCents:number;stock:number;balanceCents:number;payTypeId:string;quantity:number};
export type DuckPayment={id:string;orderId:string;amountCents:number;paid:boolean;balancePayment:boolean};
export type DuckOrder={id:string;productId:string;quantity:number;amountCents:number;paid:boolean;shipped:boolean;refunded:boolean;balancePayment:boolean;payment?:DuckPayment};
export interface DuckClient {
  authenticate(credentials:DuckCredentials):Promise<void>;state():Promise<DuckStorage>;close():Promise<void>;
  balance?():Promise<number>;quote(quantity:number,productId?:string):Promise<DuckQuote>;submit(quote:DuckQuote):Promise<{id:string;paymentId?:string}>;
  lookup(id:string):Promise<DuckOrder|null>;delivery(id:string):Promise<string>;
}
export type DuckLoginDiagnostic={stage:'login_response'|'member_check';supplierCode?:number;httpStatus?:number;redirect?:'login'|'member'|'other';loginFlag?:boolean;greetingFound?:boolean;identityMatches?:boolean;loginFormDetected?:boolean};
/** detail: a fixed location tag (never supplier values) telling which adapter check failed. */
export class DuckError extends Error {constructor(public code:string,public uncertain=false,public loginDiagnostic?:DuckLoginDiagnostic,public detail?:string){super(code);}}
export function cents(value:unknown):number {
  if(typeof value!=='string'&&typeof value!=='number')throw new DuckError('supplier_shape',false,undefined,'amount:type');
  const s=String(value);if(!/^\d+(?:\.\d{1,2})?$/.test(s))throw new DuckError('supplier_shape',false,undefined,'amount:format');
  const [whole,fraction='']=s.split('.'),n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(n))throw new DuckError('supplier_shape',false,undefined,'amount:range');return n;
}
export function htmlText(s:string){return s.replace(/<br\s*\/?\s*>/gi,'\n').replace(/<\/(?:div|td|th|span|h[1-6]|p|tr)\s*>/gi,' ').replace(/<[^>]*>/g,'').replace(/&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));/gi,(raw,hex,decimal)=>{const n=Number.parseInt(hex??decimal,hex?16:10);return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):raw;}).replace(/&(?:amp|lt|gt|quot|apos|commat|nbsp);/gi,t=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&commat;':'@','&nbsp;':' '}[t.toLowerCase()]??t));}
function scalar(html:string,key:string){const match=html.match(new RegExp('\\b'+key+'\\s*:\\s*(\\d+(?:\\.\\d+)?|true|false)\\b'));if(!match)throw new DuckError('supplier_shape',false,undefined,'scalar:'+key);return match[1];}
export function parseDuckBalance(html:string):number {
  const values=[...html.matchAll(/<div\b[^>]*class=["'][^"']*\binfo-label\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class=["'][^"']*\binfo-value\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi)].filter(m=>htmlText(m[1]).trim()==='余额').map(m=>htmlText(m[2]).trim());
  if(values.length>1)throw new DuckError('supplier_shape',false,undefined,'balance:multiple');
  if(values.length===1){const amount=values[0].match(/^[￥¥]\s*(\d+(?:\.\d{1,2})?)$/)?.[1];if(!amount)throw new DuckError('supplier_shape',false,undefined,'balance:format');return cents(amount);}
  return cents(scalar(html,'balance'));
}
export function parseDuckQuote(html:string,payments:any,quantity:number,productId=duckProductId):DuckQuote {
  const product=html.match(/\bproduct\s*:\s*\{([\s\S]*?)\}/)?.[1];
  if(!product||!html.includes(`ProductId: '${productId}'`)||scalar(product,'isOnSale')!=='true')throw new DuckError('supplier_product');
  if((html.match(/productModels\s*:\s*\[([\s\S]*?)\]/)?.[1]??'').trim())throw new DuckError('supplier_shape',false,undefined,'quote:product_models');
  if(/<(?:input|el-input)[^>]*(?:VerifyCode|verify-code)/i.test(html))throw new DuckError('human_required');
  if(!payments||payments.Code!==200||!Array.isArray(payments.Data))throw new DuckError('supplier_shape',false,undefined,'quote:payments_shape');
  const balance=payments.Data.filter((p:any)=>typeof p.Text==='string'&&/^余额(?:\(|（|$)/.test(p.Text));
  if(balance.length!==1)throw new DuckError('balance_payment_missing');
  const p=balance[0],payTypeId=String(p.Value);if(p.Value==null||!/^[a-zA-Z0-9_-]{1,100}$/.test(payTypeId)||p.Disabled===true)throw new DuckError('balance_payment_missing');
  const unitCents=cents(scalar(product,'price')),stock=Number(scalar(product,'inStock')),min=Number(scalar(product,'minBuy')),max=Number(scalar(product,'maxBuy'));if(unitCents<1)throw new DuckError('supplier_shape',false,undefined,'quote:price');
  if(![stock,min,max].every(Number.isSafeInteger)||quantity<min||quantity>max)throw new DuckError('supplier_quantity');
  const fee=Number(p.AddPrice??0);if(!Number.isFinite(fee)||fee!==0)throw new DuckError('supplier_fee');
  const totalCents=unitCents*quantity;if(totalCents<cents(p.MinAmount??0))throw new DuckError('supplier_quantity');
  return {productId,unitCents,totalCents,stock,balanceCents:cents(scalar(html,'balance')),quantity,payTypeId};
}
export function parseDuckOrder(row:any):DuckOrder {
  const id=String(row.ID??''),productId=String(row.LinkId??'');
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id)||!/^\d{1,30}$/.test(productId))throw new DuckError('supplier_shape');
  const quantity=Number(row.Qty);if(!Number.isSafeInteger(quantity)||quantity<1)throw new DuckError('supplier_shape');
  // SearchV1 currently omits RefundStatus for normal paid/shipped orders.
  // Explicit refund states remain checked; unknown payment states fail closed.
  if(!['已支付','待支付'].includes(row.PayStatus)||(row.RefundStatus!==undefined&&!['未退款','已退款'].includes(row.RefundStatus)))throw new DuckError('supplier_shape');
  return {id,productId,quantity,amountCents:cents(row.Amount),paid:row.PayStatus==='已支付',shipped:['已发货','发货成功'].includes(row.ShipStatus),refunded:row.RefundStatus==='已退款',balancePayment:row.PayChannel==='余额'};
}
export function parseDuckPayment(response:any,id:string):DuckPayment {
  const row=response?.Data,orderId=String(row?.TradeNo??'');
  if(response?.Code!==200||String(row?.ID??'')!==id||row?.Use!=='订单'||!/^\d{1,30}$/.test(orderId)||!['已支付','待支付','未支付'].includes(row?.PayStatus))throw new DuckError('payment_receipt_mismatch');
  const balancePayment=row.PayTypeName==='余额'&&row.Channel==='余额';
  if(!balancePayment)throw new DuckError('payment_receipt_mismatch');
  return {id,orderId,amountCents:cents(row.Amount),paid:row.PayStatus==='已支付',balancePayment};
}
export function parseDuckCardContent(html:string):string|null {
  // Decode a string literal only; never evaluate the vendor's JavaScript.
  const literals=[...html.matchAll(/\bcardContent\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)];
  if(!literals.length)return null;if(literals.length!==1)throw new DuckError('delivery_adapter_required');
  const body=literals[0][1].slice(1,-1);let result='';
  for(let i=0;i<body.length;i++){
    if(body[i]!=='\\'){result+=body[i];continue;}
    const escaped=body[++i];
    if(escaped==='u'||escaped==='x'){const size=escaped==='u'?4:2,hex=body.slice(i+1,i+1+size);if(hex.length!==size||!/^[0-9a-f]+$/i.test(hex))throw new DuckError('delivery_adapter_required');result+=String.fromCharCode(Number.parseInt(hex,16));i+=size;continue;}
    const values:Record<string,string>={n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v',"'":"'",'"':'"','\\':'\\','/':'/'};
    if(values[escaped]===undefined)throw new DuckError('delivery_adapter_required');result+=values[escaped];
  }
  if(!result.trim()||result.length>65536)throw new DuckError('delivery_adapter_required');return result;
}
export class DuckHttpClient implements DuckClient {
  private constructor(private http:APIRequestContext,private origin:string,private allowPurchase:boolean){}
  static async open(state:DuckStorage|undefined,allowPurchase:boolean,origin='https://www.zhanghaoya.com') {
    // An alternate origin exists only for injected local test fixtures, never configuration/API input.
    if(origin!=='https://www.zhanghaoya.com'&&!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw new DuckError('invalid_origin');
    return new DuckHttpClient(await request.newContext({baseURL:origin,storageState:state,timeout:20000,ignoreHTTPSErrors:false}),origin,allowPurchase);
  }
  private async call(path:string,method='GET',body?:unknown,form=false,charge=false,maxBytes=512000):Promise<string> {
    if(charge&&!this.allowPurchase)throw new DuckError('purchase_disabled');
    let r;
    try{r=await this.http.fetch(this.origin+path,{method,maxRedirects:0,failOnStatusCode:false,...(body!==undefined?(form?{form:body as Record<string,string>}:{data:body}):{})});}catch{throw new DuckError('supplier_transport',charge);}
    if([301,302,303,307,308,401].includes(r.status())){let redirect:DuckLoginDiagnostic['redirect'];try{const u=new URL(r.headers().location??'',this.origin);redirect=/^\/user\/login\/?$/i.test(u.pathname)?'login':/^\/user\/?$/i.test(u.pathname)?'member':'other';}catch{redirect='other';}throw new DuckError('login_required',charge,{stage:path==='/api/_Account/Login'?'login_response':'member_check',httpStatus:r.status(),redirect});}
    if(r.status()===400&&path==='/api/_Account/Login')throw new DuckError('credentials_rejected',false,{stage:'login_response',httpStatus:400});
    if([403,429].includes(r.status()))throw new DuckError('human_required',charge);
    if(!r.ok())throw new DuckError(r.status()===404?'http_404':'supplier_http',charge);
    const text=await r.text();if(text.length>maxBytes)throw new DuckError('supplier_shape',charge,undefined,'response:too_large');
    if(/cf-chl-|challenge-platform|Just a moment\.\.\./i.test(text))throw new DuckError('human_required',charge);return text;
  }
  private json(text:string){try{return JSON.parse(text);}catch{throw new DuckError('supplier_shape',false,undefined,'response:not_json');}}
  async authenticate(credentials:DuckCredentials) {
    const diagnostics=(html:string):DuckLoginDiagnostic=>{
      // The vendor's Vue descriptions component renders its title attribute as
      // visible text. Stripping all tags first discards that member identity.
      const titles=[...html.matchAll(/<(?:el-descriptions|div)\b[^>]*\btitle=["']([^"']*)["'][^>]*>/gi)].map(m=>htmlText(m[1]));
      const identity=[htmlText(html),...titles].map(text=>text.match(/欢迎回来\s*[,，]\s*([^\s<]+)/)?.[1]).find(Boolean);
      return {stage:'member_check',loginFlag:/isLogin\s*:\s*true/.test(html),greetingFound:!!identity,identityMatches:identity?.toLowerCase()===credentials.username.trim().toLowerCase(),loginFormDetected:/v-model=["']loginForm\.(?:account|password)/.test(html)};
    };
    const valid=(html:string)=>{const result=diagnostics(html);return result.identityMatches&&result.loginFlag;};
    try{if(valid(await this.call('/User')))return;}catch(e){if(!(e instanceof DuckError)||e.code!=='login_required')throw e;}
    const response=await this.call('/api/_Account/Login','POST',{account:credentials.username,password:credentials.password},true);
    let data:any;try{data=JSON.parse(response);}catch{/* Verify the member page before accepting the login. */}
    if(typeof data?.Code==='number'&&data.Code!==200)throw new DuckError('credentials_rejected',false,{stage:'login_response',supplierCode:data.Code});
    const html=await this.call('/User');if(!valid(html))throw new DuckError('login_required',false,diagnostics(html));
  }
  /**
   * Read-only adapter diagnosis (R5): GET /User, product page and pay methods, then the same parsers as quote().
   * Returns booleans, counts and fixed failure tags only — never credentials, cookies, HTML or supplier values.
   * The client must be opened with allowPurchase=false; nothing here can submit an order.
   */
  async diagnose(credentials:DuckCredentials,productId=duckProductId){
   if(this.allowPurchase)throw new DuckError('diagnose_requires_purchase_disabled');
   const fail=(e:unknown)=>e instanceof DuckError?{ok:false,code:e.code,detail:e.detail??null,login:e.loginDiagnostic??null}:{ok:false,code:'transport_or_unknown',detail:null,login:null};
   const out:Record<string,unknown>={productId};
   try{await this.authenticate(credentials);out.authenticate={ok:true};}catch(e){out.authenticate=fail(e);return out;}
   try{const user=await this.call('/User');out.member={loginFlag:/isLogin\s*:\s*true/.test(user),balanceLabel:/info-label[^>]*>\s*余额/.test(user),balanceScalar:/\bbalance\s*:\s*\d/.test(user)};
    try{parseDuckBalance(user);(out.member as any).balanceParsed=true;}catch(e){(out.member as any).balanceParsed=fail(e);}}catch(e){out.member=fail(e);}
   let html='';
   try{html=await this.call(`/goods/${productId}.html`);
    const product=html.match(/\bproduct\s*:\s*\{([\s\S]*?)\}/)?.[1]??'';
    const models=(html.match(/productModels\s*:\s*\[([\s\S]*?)\]/)?.[1]??'').trim();
    out.product={loginFlag:/isLogin\s*:\s*true/.test(html),productBlock:!!product,productIdMatches:html.includes(`ProductId: '${productId}'`),
     scalars:Object.fromEntries(['price','inStock','minBuy','maxBuy','isOnSale'].map(k=>[k,new RegExp('\\b'+k+'\\s*:\\s*(?:\\d|true|false)').test(product)])),
     onSale:/\bisOnSale\s*:\s*true\b/.test(product),pageBalanceScalar:/\bbalance\s*:\s*\d/.test(html),productModelsCount:models?(models.match(/\{/g)?.length??1):0,verifyCodeInput:/<(?:input|el-input)[^>]*(?:VerifyCode|verify-code)/i.test(html)};
   }catch(e){out.product=fail(e);}
   let payments:any=null;
   try{payments=this.json(await this.call('/api/SysPayType/GetPayMethod?categoryId=08dcaea5-eb59-4b07-8f17-71d3cb05a7f7'));
    const rows=Array.isArray(payments?.Data)?payments.Data:[];
    out.payments={code:typeof payments?.Code==='number'?payments.Code:null,dataIsArray:Array.isArray(payments?.Data),methods:rows.length,balanceMethods:rows.filter((p:any)=>typeof p?.Text==='string'&&/^余额(?:\(|（|$)/.test(p.Text)).length};
   }catch(e){out.payments=fail(e);}
   if(html&&payments){try{const q=parseDuckQuote(html,payments,1,productId);out.quote={ok:true,unitCents:q.unitCents,stock:q.stock};}catch(e){out.quote=fail(e);}}
   try{const catalog=await this.call('/','GET',undefined,false,false,CATALOG_MAX_BYTES);out.catalog={instagramListings:new Set([...catalog.matchAll(/\/goods\/(\d{1,30})\.html["'][^>]*>([\s\S]*?)<\/a>/gi)].filter(m=>/instagram|\bins\b|ins账号|ins帐号/i.test(htmlText(m[2]))).map(m=>m[1])).size};}catch(e){out.catalog=fail(e);}
   // Same read-only path as preflight: primary product, then the cheapest in-stock Instagram listing.
   try{const q=await this.quote(1);out.fallbackQuote={ok:true,usedPrimary:q.productId===productId,productId:q.productId,unitCents:q.unitCents,stock:q.stock};}catch(e){out.fallbackQuote=fail(e);}
   return out;
  }
  async state(){return this.http.storageState();}async close(){await this.http.dispose();}
  async balance(){return parseDuckBalance(await this.call('/User'));}
  private async payments(){return this.json(await this.call('/api/SysPayType/GetPayMethod?categoryId=08dcaea5-eb59-4b07-8f17-71d3cb05a7f7'));}
  /** R56: `payments` (the balance pay method, the same category for every listing) is fetched once per comparison. */
  private async productQuote(quantity:number,id:string,payments?:unknown){
    const html=await this.call(`/goods/${id}.html`);
    if(!/isLogin\s*:\s*true/.test(html))throw new DuckError('login_required');
    return parseDuckQuote(html,payments??await this.payments(),quantity,id);
  }
  async quote(quantity:number,productId?:string) {
    if(productId)return this.productQuote(quantity,productId);
    // R41 (user decision 2026-10-19): the cheapest Instagram listing that is on sale and has enough stock — the former
    // primary SKU is only one of the compared listings, never preferred. Admin price/order/day caps still apply later.
    // The shop homepage is a large SSR page (>512 KB observed 2026-10-18): read-only GET with its own 6 MB cap.
    const catalog=await this.call('/','GET',undefined,false,false,CATALOG_MAX_BYTES);
    const ids=[...new Set([...catalog.matchAll(/<a\b[^>]*href=["'](?:https:\/\/www\.zhanghaoya\.com)?\/goods\/(\d{1,30})\.html["'][^>]*>([\s\S]*?)<\/a>/gi)].filter(m=>/instagram|\bins\b|ins账号|ins帐号|ins账户|ins账户/i.test(htmlText(m[2]))).map(m=>m[1]))];
    const quotes:DuckQuote[]=[];
    // Fallback catalog scan: a listing this adapter cannot price (variants, missing scalars, quantity limits)
    // is skipped, not fatal. Only session/human/transport problems abort the whole quote.
    if(!ids.includes(duckProductId))ids.unshift(duckProductId);
    // R56: EVERY listing is priced (the real catalog had 80; the old scan stopped at 41) — pay methods once, listing
    // pages with bounded concurrency, one deadline for the whole comparison. A comparison that cannot finish is an
    // error (catalog_incomplete), never a "cheapest" chosen from part of the catalog.
    if(ids.length>CATALOG.maxListings)throw new DuckError('catalog_incomplete',false,undefined,`listings:${ids.length}`);
    const payments=await this.payments(),deadline=Date.now()+CATALOG.deadlineMs;
    let next=0,fatal:unknown=null;
    const worker=async()=>{
     while(!fatal&&next<ids.length){
      if(Date.now()>deadline){fatal=new DuckError('catalog_incomplete',false,undefined,'deadline');return;}
      const id=ids[next++];
      try{const q=await this.productQuote(quantity,id,payments);if(q.stock>=quantity)quotes.push(q);}
      catch(e){if(!(e instanceof DuckError)||!['supplier_product','supplier_quantity','supplier_shape','supplier_fee','http_404'].includes(e.code))fatal=e;}
     }
    };
    await Promise.all(Array.from({length:Math.min(CATALOG.concurrency,ids.length)},worker));
    if(fatal)throw fatal;
    quotes.sort((a,b)=>a.unitCents-b.unitCents||a.productId.localeCompare(b.productId));if(!quotes.length)throw new DuckError('supplier_product');return quotes[0];
  }
  async submit(q:DuckQuote) {
    const text=await this.call('/order/buy','POST',{ProductId:q.productId,ModelId:'',Qty:String(q.quantity),Email:'',PayTypeId:q.payTypeId,visitorId:'',VerifyCode:''},true,true);
    let response:any;try{response=this.json(text);}catch{throw new DuckError('supplier_shape',true);}
    if(response.Code!==200)throw new DuckError('purchase_rejected');
    const id=String(response.Data?.Entity?.ID??'');if(response.Data?.PayType!=='余额'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw new DuckError('supplier_shape',true);
    // Entity.ID is the payment record ID, not the product order ID. Save it
    // before using read-only PayInfo to resolve the exact TradeNo.
    return {id,paymentId:id};
  }
  private async orderLookup(id:string) {
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw new DuckError('invalid_order');
    const rows=this.json(await this.call('/Order/SearchV1','POST',{keyword:id,turnstileToken:''}));
    if(!Array.isArray(rows))throw new DuckError('supplier_shape',false,undefined,'order_search:shape');const exact=rows.filter(r=>String(r.ID)===id);if(exact.length>1)throw new DuckError('supplier_shape',false,undefined,'order_search:duplicate');
    return exact.length?parseDuckOrder(exact[0]):null;
  }
  async lookup(id:string) {
    const direct=await this.orderLookup(id);if(direct)return direct;
    let response:any;try{response=this.json(await this.call(`/api/SysPay/PayInfo?id=${encodeURIComponent(id)}`));}catch(e){if(e instanceof DuckError&&e.code==='http_404')return null;throw e;}
    if(response?.Code!==200)return null;
    const payment=parseDuckPayment(response,id),order=await this.orderLookup(payment.orderId);
    if(!order)return null;
    if(order.amountCents!==payment.amountCents||order.balancePayment!==payment.balancePayment||(!order.refunded&&order.paid!==payment.paid))throw new DuckError('payment_receipt_mismatch');
    return {...order,payment};
  }
  async delivery(id:string) {
    const html=await this.call(`/order/${encodeURIComponent(id)}`);
    const content=parseDuckCardContent(html);if(content!==null)return content;
    const boxes=[...html.matchAll(/<textarea\b[^>]*>([\s\S]*?)<\/textarea>/gi)].map(m=>htmlText(m[1]).trim()).filter(Boolean);
    if(boxes.length===1)return boxes[0];
    const links=[...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].filter(m=>/下载(?:卡密|账号)|下载卡密/.test(htmlText(m[2])));
    if(links.length!==1)throw new DuckError('delivery_adapter_required');
    const url=new URL(htmlText(links[0][1]),this.origin);
    if(url.origin!==this.origin||!url.pathname.startsWith('/order/')||!url.pathname.includes(id))throw new DuckError('delivery_adapter_required');
    return this.call(url.pathname+url.search);
  }
}
export function parseDuckDelivery(raw:string,expected:number) {
  const lines=raw.trim().split(/\r?\n/).filter(Boolean);if(lines.length!==expected||raw.length>65536)throw new DuckError('delivery_count');
  const usernames=new Set<string>();return lines.map(line=>{
    // R96 (real 2026-10-23, order cbb53d38, product 1541698268705089538): another product delivers
    // "username|password|2FA|||||" — exactly three non-empty fields, then only empty ones; never anything merged.
    const piped=line.split('|');
    const pipedOk=piped.length>=3&&piped.length<=8&&piped.slice(0,3).every(Boolean)&&piped.slice(3).every(x=>x==='');
    // R114 (real 2026-10-27, order ae647cce, product 1468513946108454914): "username-----password-----2FA" — exactly three
    // non-empty fields between two runs of five dashes; anything else with such a run is refused.
    const dashed=line.split('-----');
    const parts=pipedOk?piped.slice(0,3):line.includes('-----')?(dashed.length===3&&dashed.every(Boolean)?dashed:[]):line.split(':');
    if(parts.length!==3)throw new DuckError('delivery_format');
    let username:string,password:string,twoFactor:string;
    // This supplier appends five empty optional fields after the 2FA secret.
    // Accept that exact suffix, never merge non-empty extra credential fields.
    try{username=z.string().regex(/^[a-zA-Z0-9._]{1,30}$/).parse(parts[0]);password=z.string().min(1).max(256).parse(parts[1]);twoFactor=z.string().regex(/^[A-Z2-7]{16,128}={0,6}$/).parse(parts[2].toUpperCase().replace(/\|{5}$/, ''));}catch{throw new DuckError('delivery_format');}
    const key=username.toLowerCase();if(usernames.has(key))throw new DuckError('delivery_duplicate');usernames.add(key);return {username,password,twoFactor};
  });
}
