import {Inject,Injectable,Optional} from '@nestjs/common';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {config} from '../config';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {Store} from '../services/store';
import {DuckError,DuckHttpClient,duckProductId,parseDuckDelivery,type DuckClient,type DuckQuote,type DuckStorage} from './account-duck-client';

export const DUCK_FACTORY='DUCK_FACTORY';
export type DuckFactory=(state:DuckStorage|undefined,allowPurchase:boolean)=>Promise<DuckClient>;
type Settings=typeof config.accountDuck;

const messages:Record<string,string>={catalog_incomplete:'商品目录未能在时限内完整比价，没有选择（避免只看部分商品就选最低价）',purchase_disabled:'真实采购已关闭，没有发送下单请求',credentials_rejected:'账号鸭拒绝了会员登录，请核对网站账号与密码',login_required:'账号鸭会员登录未通过',human_required:'商家要求人工验证或限流，采购暂停',supplier_shape:'商家返回结构变化，请检查适配器',payment_receipt_mismatch:'支付回执与订单不匹配，保留待核对',supplier_product:'商品不存在或已下架',supplier_quantity:'购买数量不满足商家限制',supplier_fee:'余额支付出现额外费用',balance_payment_missing:'会员没有可用余额支付',supplier_transport:'商家请求失败或超时，请先核对原订单',supplier_http:'商家请求失败，请先核对原订单',purchase_rejected:'商家拒绝订单，未重复下单',delivery_adapter_required:'交付页面结构未匹配，保留订单核对',delivery_count:'交付数量与订单不符，原文已加密保存',delivery_format:'交付格式无法识别，原文已加密保存',delivery_duplicate:'交付包含重复账号，原文已加密保存',delivery_mismatch:'本单已入库的账号与交付内容不一致，原文已加密保存'};
const UNRESOLVED=['submitting','uncertain','submitted','paid','needs_review'];
/** R57: order states that never change again. */
const TERMINAL=['fulfilled','refunded','rejected'];
/**
 * R56 (user decision 2026-10-21: "one request buys one; the two requests buy two in total; no automatic extra purchase"):
 * the hard limits of THIS purchase batch, persisted (they hold across runs, concurrent ticks and restarts): accounts in
 * total, accounts per run, and the total amount (set from the admin page after a read-only quote). Every order since the
 * batch started counts except a rejected one (an uncertain/refunded order still counts — never re-bought automatically).
 * Without a batch no order is placed.
 */
export type PurchaseBatch={maxAccounts:number;maxPerRun:number;maxTotalCents:number;startedAt:string};
const BATCH_KEY='purchase_batch';
type Q={query:(sql:string,params?:unknown[])=>Promise<any[]>};

/**
 * Account Duck (账号鸭) procurement, carried over from creator-recommend-backend: quote → order → reconcile → import.
 * Real purchase stays OFF unless ACCOUNT_DUCK_ALLOW_PURCHASE (or the encrypted setting) is true. Uncertain results are
 * only reconciled, never re-sent. Delivered credentials become accounts(status=new); sessionids are never accepted.
 */
@Injectable()
export class AccountDuckService{
 private ticking=false;
 constructor(@Inject(Store) private store:Store,@Optional() @Inject(DUCK_FACTORY) private factory:DuckFactory=(s,allow)=>DuckHttpClient.open(s,allow)){}
 async settings():Promise<Settings>{return {...config.accountDuck,...(await this.store.getSetting<Partial<Settings>>('account_duck')??{})};}
 private owner(s:Settings){return createHmac('sha256',config.encryptionKey).update(s.username.trim().toLowerCase()).digest('hex');}
 private message(e:unknown){
  if(e instanceof DuckError){const base=messages[e.code]??'采购处理失败，请核对原订单';return e.detail?`${base}（${e.detail}）`:base;}
  return e instanceof AppError?e.message:'采购处理失败，请核对原订单';
 }

 async status(){
  const s=await this.settings();
  return {configured:!!s.username&&!!s.password,username:s.username,purchaseEnabled:s.allowPurchase,autoPurchase:s.autoPurchase,registrationCountry:s.registrationCountry||null,
   productId:duckProductId,sku:'2836',maxUnitCents:s.maxUnitCents,maxOrderCents:s.maxOrderCents,maxDailyCents:s.maxDailyCents};
 }
 async configure(body:unknown){
  const input=z.object({username:z.string().trim().min(1).max(100),password:z.string().min(1).max(256).optional(),allowPurchase:z.boolean(),autoPurchase:z.boolean(),
   registrationCountry:z.string().regex(/^[A-Z]{2}$/).or(z.literal('')),maxUnitCents:z.number().int().positive(),maxOrderCents:z.number().int().positive(),maxDailyCents:z.number().int().positive()}).strict().parse(body);
  const cur=await this.settings();
  if(input.username!==cur.username&&!input.password)throw new AppError('password_required','更换会员账号时请填写密码');
  if((await this.store.query(`SELECT 1 FROM purchase_orders WHERE state = ANY($1)`,[UNRESOLVED])).length)throw new AppError('orders_unresolved','先核对未结束订单，再更新配置',409);
  await this.store.setSetting('account_duck',{...cur,...input,password:input.password??cur.password},true);
  return this.status();
 }
 private async client<T>(fn:(c:DuckClient)=>Promise<T>):Promise<T>{
  const s=await this.settings();if(!s.username||!s.password)throw new AppError('duck_not_configured','请先配置账号鸭会员账号',400);
  const key=`duck_session:${this.owner(s)}`,state=await this.store.getSetting<DuckStorage>(key);
  const c=await this.factory(state??undefined,s.allowPurchase);
  try{await c.authenticate({username:s.username,password:s.password});const result=await fn(c);await this.store.setSetting(key,await c.state(),true);return result;}
  finally{await c.close().catch(()=>{});}
 }
 /** Read-only supplier diagnosis (R5). Never purchases; output has no credentials, cookies or HTML. */
 async diagnose(){
  const s=await this.settings();if(!s.username||!s.password)throw new AppError('duck_not_configured','请先配置账号鸭会员账号',400);
  const key=`duck_session:${this.owner(s)}`,state=await this.store.getSetting<DuckStorage>(key);
  const c=await this.factory(state??undefined,false);
  try{
   if(!('diagnose' in c)||typeof (c as any).diagnose!=='function')throw new AppError('diagnose_unavailable','当前供应商客户端不支持诊断');
   const report=await (c as DuckHttpClient).diagnose({username:s.username,password:s.password});
   if((report.authenticate as any)?.ok)await this.store.setSetting(key,await c.state(),true);
   return {at:new Date().toISOString(),purchaseEnabled:false,report};
  }finally{await c.close().catch(()=>{});}
 }
 async balance(){try{return {balanceCents:await this.client(c=>c.balance?c.balance():c.quote(1).then(q=>q.balanceCents))};}catch(e){throw new AppError('duck_error',this.message(e));}}

 async batch(){return this.store.getSetting<PurchaseBatch>(BATCH_KEY);}
 /** R56: the batch read through `sql` — inside a transaction it MUST be the transaction's own connection (PGlite
  *  serialises queries: a query outside the open transaction would wait for it forever). */
 private async batchIn(sql:Q):Promise<PurchaseBatch|null>{
  const [r]=await sql.query('SELECT value FROM settings WHERE key=$1',[BATCH_KEY]);
  if(!r)return null;
  return (r.value?.cipher?this.store.vault.open<PurchaseBatch>(r.value.cipher):r.value) as PurchaseBatch;
 }
 private async batchUsage(sql:Q,b:PurchaseBatch,runId?:string|null){
  const [u]=await sql.query("SELECT coalesce(sum(quantity),0)::int AS accounts,coalesce(sum(total_cents),0)::int AS cents FROM purchase_orders WHERE created_at>=$1::timestamptz AND state<>'rejected'",[b.startedAt]);
  const [r]=runId?await sql.query("SELECT coalesce(sum(quantity),0)::int AS n FROM purchase_orders WHERE run_id=$1 AND state<>'rejected'",[runId]):[{n:0}];
  return {accounts:u.accounts as number,cents:u.cents as number,run:r.n as number};
 }
 /** R56: how many accounts this run may still buy (null: no batch set, nothing may be bought). */
 async remainingFor(runId:string|null){
  const b=await this.batch();if(!b)return null;
  const u=await this.batchUsage(this.store,b,runId);
  return {batch:b,used:u,accounts:Math.max(0,Math.min(b.maxAccounts-u.accounts,runId?b.maxPerRun-u.run:Infinity)),cents:Math.max(0,b.maxTotalCents-u.cents)};
 }
 /** R64: what today's orders already spent (the same day window and states as the daily budget check in purchase()). */
 async todaySpentCents(){
  const [sum]=await this.store.query("SELECT coalesce(sum(total_cents),0)::int AS amount FROM purchase_orders WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AND state<>'rejected'");
  return sum.amount as number;
 }
 /** R64: any order still being reconciled (no new order is placed while one is open). */
 async unresolvedOrder(){return (await this.store.query('SELECT 1 FROM purchase_orders WHERE state = ANY($1) LIMIT 1',[UNRESOLVED])).length>0;}
 async batchStatus(){
  const b=await this.batch();if(!b)return {batch:null};
  const u=await this.batchUsage(this.store,b);
  return {batch:b,used:{accounts:u.accounts,cents:u.cents},remaining:{accounts:Math.max(0,b.maxAccounts-u.accounts),cents:Math.max(0,b.maxTotalCents-u.cents)}};
 }
 /** R56: set (and start) this purchase batch — explicit; refused while an order is unresolved. */
 async setBatch(body:unknown){
  const input=z.object({maxAccounts:z.number().int().min(1).max(10),maxPerRun:z.number().int().min(1).max(10),maxTotalCents:z.number().int().min(1).max(10_000_000),confirm:z.literal(true)}).strict().parse(body);
  // The same lock as the order insert: a batch is never set while an order is being placed, and never with an open order.
  await this.store.tx(async sql=>{
   await sql.query('SELECT pg_advisory_xact_lock(510004)');
   if((await sql.query('SELECT 1 FROM purchase_orders WHERE state = ANY($1)',[UNRESOLVED])).length)throw new AppError('orders_unresolved','先核对未结束订单，再设置本次采购上限',409);
   const value:PurchaseBatch={maxAccounts:input.maxAccounts,maxPerRun:input.maxPerRun,maxTotalCents:input.maxTotalCents,startedAt:new Date().toISOString()};
   await sql.query('INSERT INTO settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()',[BATCH_KEY,JSON.stringify(value)]);
  });
  log.info('purchase_batch_set',{maxAccounts:input.maxAccounts,maxPerRun:input.maxPerRun,maxTotalCents:input.maxTotalCents});
  return this.batchStatus();
 }

 /** Quote valid 5 minutes; blockers explain why an order cannot be placed. */
 /**
  * R76 (user decision 2026-10-21: automatic purchases need no batch): `opts.autoOne` — ONLY the get-recommendations auto
  * purchase passes it (never read from `input`, so a stored quote request spread back in can never turn it on): exactly
  * one account for a run that has no order yet, without a purchase batch; the unit price, single-order and daily budget
  * limits still apply, and the order insert checks the daily budget and "one per run" again under the lock.
  */
 async preflight(input:{quantity:number;country:string;runId?:string|null},opts:{autoOne?:boolean;maxPerRun?:number}={}){
  const s=await this.settings();
  const autoOne=opts.autoOne===true;
  // R77: the automatic purchase may retry — at most maxPerRun orders per run (default 1), never while one is unresolved.
  const autoMax=autoOne?Math.max(1,Math.min(5,Math.floor(opts.maxPerRun??1))):0;
  if(autoOne&&(input.quantity!==1||!input.runId))throw new AppError('invalid_request','自动采购只能为一个任务买 1 个账号',400);
  let q:DuckQuote;try{q=await this.client(c=>c.quote(input.quantity));}catch(e){throw new AppError('duck_error',this.message(e));}
  const blockers:string[]=[];
  if(q.stock<input.quantity)blockers.push('商品库存不足');if(q.balanceCents<q.totalCents)blockers.push('会员余额不足');
  if(q.unitCents>s.maxUnitCents)blockers.push('单价超过采购上限');if(q.totalCents>s.maxOrderCents)blockers.push('总金额超过单笔上限');
  if(autoOne){
   const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM purchase_orders WHERE run_id=$1 AND state<>'rejected'",[input.runId]);
   if(n>=autoMax)blockers.push(`本任务已下 ${n} 单（每个任务最多 ${autoMax} 单）`);
   const [{u}]=await this.store.query("SELECT count(*)::int AS u FROM purchase_orders WHERE run_id=$1 AND state = ANY($2)",[input.runId,UNRESOLVED]);
   if(u>0)blockers.push('本任务有未核对完的订单');
   const spent=await this.todaySpentCents();
   if(spent+q.totalCents>s.maxDailyCents)blockers.push(`超过当日采购预算（已用 ¥${(spent/100).toFixed(2)}/¥${(s.maxDailyCents/100).toFixed(2)}）`);
  }
  // R56: this purchase batch (accounts in total / per run, amount) — not for the R76 automatic one-account purchase.
  const rem=autoOne?null:await this.remainingFor(input.runId??null);
  if(!autoOne&&!rem)blockers.push('未设置本次采购上限（数量与金额）');
  else if(rem){
   if(input.quantity>rem.accounts)blockers.push(`超过本次采购剩余数量（总计已购 ${rem.used.accounts}/${rem.batch.maxAccounts}${input.runId?`，本任务已购 ${rem.used.run}/${rem.batch.maxPerRun}`:''}）`);
   if(q.totalCents>rem.cents)blockers.push(`超过本次采购剩余金额（剩 ¥${(rem.cents/100).toFixed(2)}）`);
  }
  const id=randomUUID();
  await this.store.query('INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,blockers,run_id,expires_at) VALUES($1,$2,$3::jsonb,$4::jsonb,$5,$6::jsonb,$7,now()+interval \'5 minutes\')',
   [id,this.owner(s),JSON.stringify({quantity:input.quantity,country:input.country,runId:input.runId??null,...(autoOne?{autoOne:true,autoMax}:{})}),JSON.stringify(q),!blockers.length,JSON.stringify(blockers),input.runId??null]);
  return {quoteId:id,eligible:!blockers.length,blockers,quote:q,purchaseEnabled:s.allowPurchase};
 }

 async purchase(quoteId:string,idempotencyKey=randomBytes(16).toString('base64url')){
  const s=await this.settings(),owner=this.owner(s);
  const [existing]=await this.store.query('SELECT id FROM purchase_orders WHERE owner_hash=$1 AND (quote_id=$2 OR idempotency_key=$3)',[owner,quoteId,idempotencyKey]);
  if(existing)return this.order(existing.id);
  if(!s.allowPurchase)throw new AppError('purchase_disabled',messages.purchase_disabled,409);
  const [quote]=await this.store.query('SELECT * FROM purchase_quotes WHERE id=$1 AND owner_hash=$2',[quoteId,owner]);
  if(!quote||!quote.eligible||Date.parse(quote.expires_at)<=Date.now())throw new AppError('quote_invalid','报价未通过或已过期，请重新预检');
  let current:DuckQuote;try{current=await this.client(c=>c.quote(quote.request.quantity,quote.snapshot.productId));}catch(e){throw new AppError('duck_error',this.message(e));}
  if(current.unitCents!==quote.snapshot.unitCents||current.totalCents!==quote.snapshot.totalCents||current.payTypeId!==quote.snapshot.payTypeId||current.stock<current.quantity||current.balanceCents<current.totalCents)throw new AppError('quote_changed','价格、库存、余额或支付方式变化，请重新预检');
  const id=randomUUID();
  await this.store.tx(async sql=>{
   await sql.query('SELECT pg_advisory_xact_lock(510004)');
   if((await sql.query('SELECT 1 FROM purchase_orders WHERE owner_hash=$1 AND state = ANY($2)',[owner,UNRESOLVED])).length)throw new AppError('order_unresolved','存在未核对完的订单，避免重复扣款',409);
   const [sum]=await sql.query("SELECT coalesce(sum(total_cents),0)::int AS amount FROM purchase_orders WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AND state<>'rejected'");
   if(sum.amount+current.totalCents>s.maxDailyCents)throw new AppError('daily_budget','超过当天采购预算',409);
   if(quote.request?.autoOne===true){
    // R76: the automatic one-account purchase — no batch; one per run, checked again under the lock.
    if(!quote.run_id||current.quantity!==1)throw new AppError('invalid_request','自动采购只能为一个任务买 1 个账号，没有下单',409);
    const max=Number(quote.request?.autoMax??1);
    const [{n}]=await sql.query("SELECT count(*)::int AS n FROM purchase_orders WHERE run_id=$1 AND state<>'rejected'",[quote.run_id]);
    if(n>=max)throw new AppError('run_quantity_limit',`本任务已下 ${n} 单（每个任务最多 ${max} 单），没有下单`,409);
   }else{
   // R56: the batch limits, checked again under the same lock as the order insert (no concurrent or repeated excess).
   const b=await this.batchIn(sql);
   if(!b)throw new AppError('purchase_batch_required','未设置本次采购上限（数量与金额），没有下单',409);
   const u=await this.batchUsage(sql,b,quote.run_id);
   if(u.accounts+current.quantity>b.maxAccounts)throw new AppError('batch_quantity_limit',`超过本次采购数量上限（已购 ${u.accounts}/${b.maxAccounts}），没有下单`,409);
   if(quote.run_id&&u.run+current.quantity>b.maxPerRun)throw new AppError('run_quantity_limit',`超过每个任务的采购数量上限（本任务已购 ${u.run}/${b.maxPerRun}），没有下单`,409);
   if(u.cents+current.totalCents>b.maxTotalCents)throw new AppError('batch_amount_limit',`超过本次采购金额上限（已用 ¥${(u.cents/100).toFixed(2)}/¥${(b.maxTotalCents/100).toFixed(2)}），没有下单`,409);
   }
   await sql.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,run_id,state,message) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'submitting','提交中；结果未知时只核对，不重发')",
    [id,owner,idempotencyKey,quoteId,current.productId,current.quantity,current.totalCents,quote.request.country,quote.run_id]);
  });
  try{
   const r=await this.client(c=>c.submit(current));
   await this.store.query("UPDATE purchase_orders SET state='submitted',supplier_payment_id=$2,message='已收到商家回执，等待支付与交付核对',updated_at=now() WHERE id=$1",[id,r.paymentId??r.id]);
  }catch(e){
   const safe=e instanceof DuckError?e:new DuckError('supplier_shape',true);
   await this.store.query('UPDATE purchase_orders SET state=$2,message=$3,updated_at=now() WHERE id=$1',[id,safe.uncertain?'uncertain':'rejected',this.message(safe)]);
  }
  if((await this.order(id)).state==='submitted')await this.reconcile(id).catch(()=>{});
  return this.order(id);
 }

 async order(id:string){const [r]=await this.store.query('SELECT id,product_id,quantity,total_cents,country,run_id,state,supplier_order_id,supplier_payment_id,message,created_at,updated_at FROM purchase_orders WHERE id=$1',[id]);if(!r)throw new AppError('order_not_found','订单不存在',404);return r;}
 async orders(){return this.store.query('SELECT id,product_id,quantity,total_cents,country,run_id,state,message,created_at,updated_at FROM purchase_orders ORDER BY created_at DESC LIMIT 100');}

 /**
  * Read-only reconciliation; imports delivered credentials exactly once.
  * R57 (real 2026-10-21, order 87e90254): two reconciles of one order overlapped (the one after submit and the scheduler
  * tick); the first imported the account and set fulfilled, the second — after its own network lookup — wrote state
  * 'paid' over it and then met "its own" account as a duplicate → needs_review. Now:
  *  - one reconcile per order at a time in this process (per-order lock);
  *  - order states are monotonic in the database: fulfilled/refunded/rejected never change again, paid never goes back
  *    to submitted, message-only updates never touch a terminal order (also safe across processes);
  *  - the import is idempotent under the order row lock: an account that already exists counts as imported ONLY when it
  *    belongs to THIS order and its stored credentials equal the delivered ones exactly — it is left untouched (status,
  *    history, counters); the order's existing accounts must all be part of this delivery. Anything else (another order,
  *    different credentials, a retired account of another order) stays needs_review — never re-created or revived.
  */
 async reconcile(id:string){return this.withOrderLock(id,()=>this.reconcileOnce(id));}
 private orderLocks=new Map<string,Promise<void>>();
 private async withOrderLock<T>(id:string,fn:()=>Promise<T>):Promise<T>{
  const prev=this.orderLocks.get(id)??Promise.resolve();
  let release!:()=>void;const mine=new Promise<void>(r=>{release=r;});
  const chained=prev.then(()=>mine);this.orderLocks.set(id,chained);
  await prev;
  try{return await fn();}
  finally{release();if(this.orderLocks.get(id)===chained)this.orderLocks.delete(id);}
 }
 private async reconcileOnce(id:string){
  const [o]=await this.store.query('SELECT * FROM purchase_orders WHERE id=$1',[id]);if(!o)throw new AppError('order_not_found','订单不存在',404);
  if(TERMINAL.includes(o.state))return this.order(id);
  const note=(message:string)=>this.store.query('UPDATE purchase_orders SET message=$2,updated_at=now() WHERE id=$1 AND state <> ALL($3)',[id,message,TERMINAL]);
  const ref=o.supplier_payment_id??o.supplier_order_id;
  if(!ref){await this.store.query("UPDATE purchase_orders SET state='uncertain',message='未收到商家编号；请人工查找原订单，不能重发',updated_at=now() WHERE id=$1 AND state <> ALL($2)",[id,TERMINAL]);return this.order(id);}
  let seen;try{seen=await this.client(c=>c.lookup(ref));}catch(e){await note(this.message(e));return this.order(id);}
  if(!seen)return this.order(id);
  const problems=[...(seen.productId!==o.product_id?['商品不匹配']:[]),...(seen.quantity!==o.quantity?['数量不匹配']:[]),...(seen.amountCents!==o.total_cents?['金额不匹配']:[]),...(!seen.balancePayment?['支付方式不匹配']:[])];
  if(problems.length){await this.store.query("UPDATE purchase_orders SET state='needs_review',message=$2,updated_at=now() WHERE id=$1 AND state <> ALL($3)",[id,problems.join('；'),TERMINAL]);return this.order(id);}
  const state=seen.refunded?'refunded':seen.paid?'paid':'submitted';
  // Monotonic: never over a terminal state (e.g. another reconcile's fulfilled), never paid → submitted.
  await this.store.query("UPDATE purchase_orders SET supplier_order_id=$2,state=$3,updated_at=now() WHERE id=$1 AND state <> ALL($4) AND NOT (state='paid' AND $3='submitted')",[id,seen.id,state,TERMINAL]);
  const [now]=await this.store.query('SELECT state,delivery_cipher FROM purchase_orders WHERE id=$1',[id]);
  // Import only on a FRESH supplier answer of paid + shipped (and the stored order still paid, not terminal).
  if(TERMINAL.includes(now.state)||now.state!=='paid'||state!=='paid'||!seen.shipped)return this.order(id);
  let raw:string;try{raw=now.delivery_cipher?this.store.vault.open<string>(now.delivery_cipher):await this.client(c=>c.delivery(seen.id));}catch(e){await note(this.message(e));return this.order(id);}
  await this.store.query('UPDATE purchase_orders SET delivery_cipher=$2 WHERE id=$1 AND delivery_cipher IS NULL',[id,this.store.vault.seal(raw)]);
  try{
   const creds=parseDuckDelivery(raw,o.quantity),s=await this.settings();
   await this.store.tx(async sql=>{
    const [latest]=await sql.query('SELECT state FROM purchase_orders WHERE id=$1 FOR UPDATE',[id]);if(TERMINAL.includes(latest.state))return;
    // The accounts this order already imported must all be part of this very delivery.
    const delivered=new Set(creds.map(c=>c.username.toLowerCase()));
    const own=await sql.query('SELECT username FROM accounts WHERE order_id=$1',[id]);
    if(own.some((a:any)=>!delivered.has(a.username)))throw new DuckError('delivery_mismatch');
    let kept=0;
    for(const c of creds){
     const [ex]=await sql.query('SELECT order_id,credentials_cipher FROM accounts WHERE username=$1',[c.username.toLowerCase()]);
     if(ex){
      // Already imported by THIS order with exactly these credentials → confirm it, change nothing; otherwise a duplicate.
      if(ex.order_id!==id)throw new DuckError('delivery_duplicate');
      const saved=this.store.vault.open<{username?:string;password?:string;totpSecret?:string}>(ex.credentials_cipher);
      if(saved.username!==c.username||saved.password!==c.password||(saved.totpSecret??'')!==c.twoFactor)throw new DuckError('delivery_duplicate');
      kept++;continue;
     }
     await this.store.insertAccount({username:c.username,credentials:{username:c.username,password:c.password,totpSecret:c.twoFactor},source:'purchase',orderId:id,registrationCountry:s.registrationCountry||null,country:o.country},sql);
    }
    await sql.query("UPDATE purchase_orders SET state='fulfilled',message=$2,updated_at=now() WHERE id=$1",[id,kept?`支付、发货、数量已核对；本单账号此前已入库（凭据一致，${kept} 个），确认原入库，未新建或修改账号`:'支付、发货、数量已核对，账号已加密入库']);
   });
  }catch(e){await this.store.query("UPDATE purchase_orders SET state='needs_review',message=$2,updated_at=now() WHERE id=$1 AND state <> ALL($3)",[id,this.message(e),TERMINAL]);}
  return this.order(id);
 }
 async tick(){
  if(this.ticking)return;this.ticking=true;
  try{const rows=await this.store.query("SELECT id FROM purchase_orders WHERE state IN ('submitted','paid') OR (state='submitting' AND updated_at<now()-interval '1 minute') ORDER BY updated_at LIMIT 5");
   for(const r of rows)await this.reconcile(r.id).catch(e=>log.warn('purchase_reconcile_failed',{id:r.id,code:e?.code}));}
  finally{this.ticking=false;}
 }
}
