import {isTargetClosed} from '../infra/connection-watch';
import type {ElementHandle,Locator,Page} from 'playwright';
import {AppError} from '../core/errors';
import {humanBetween,randInt,type Rng} from '../core/util';

/** A control: a Locator (resolved here, exactly once per action) or an already resolved, verified element node. */
export type Control=Locator|ElementHandle;
const isLocator=(t:Control):t is Locator=>typeof (t as Locator).count==='function';

// Human-like input. Every pointer action moves the mouse along a curved path to a random point inside
// the target, every keystroke has its own delay, and every scroll is several uneven wheel ticks.
export class Human{
 private x=400;private y=300;
 /** EWMA of observed CDP round trips (ms); 0 until the first measurement. */
 private rttMs=0;
 /** R66 review: the Locator each held node was resolved from (uniqueness is re-checked through it before a press). */
 private origins=new WeakMap<ElementHandle,Locator>();
 constructor(private page:Page,private rng:Rng=Math.random){}
 get latencyMs(){return Math.round(this.rttMs);}
 /** Time one remote call and fold it into the round-trip estimate. */
 private async timed<T>(fn:()=>Promise<T>):Promise<T>{
  const t0=Date.now();try{return await fn();}finally{const d=Date.now()-t0;this.rttMs=this.rttMs?this.rttMs*0.7+d*0.3:d;}
 }
 /**
  * R66 (real 2026-10-21, login job 13af02da). Evidence: control_detached with errorName TimeoutError during the
  * typing_credentials stage, nothing submitted. NOT recorded: which control read timed out (no sub-step) and whether
  * any character had been typed. Hypothesis (code analysis; R63 reproduced that a short-timeout Locator read fails on a
  * ~1.3 s link): the control reads went through Locator.evaluate with a fixed 5 s timeout, and each such call
  * re-resolves the selector (form.nth(i) + input[name]:visible) and moves the node into the page world — several round
  * trips on a ~1–2 s link. Now a control is resolved ONCE into its node (bounded by resolveMs) and every later read is
  * one round trip on that same node, bounded by readMs — both scaled to the measured link, never below the old values.
  * A slow read is still an error; nothing is retried blindly. A node resolved from a Locator keeps that Locator: right
  * before every press the Locator must still match exactly one element (the old strict re-resolution), without
  * switching to whatever it matches now.
  */
 readMs(){return Math.min(60_000,Math.max(5000,Math.round(this.rttMs*6)+2000));}
 resolveMs(){return Math.min(90_000,Math.max(15_000,Math.round(this.rttMs*12)+5000));}
 /** An AppError of this class with safe diagnostics: control kind, sub-stage, link latency. Never a value or selector. */
 private err(code:string,message:string,control:string,subStage:string,extra:Record<string,unknown>={}){
  return new AppError(code,message,409,{control,subStage,latencyMs:this.latencyMs,...extra});
 }
 /** Run one remote step: Playwright failures become stable codes (pageCall), plain AppErrors get the diagnostics. */
 private async step<T>(control:string,subStage:string,fn:()=>Promise<T>):Promise<T>{
  try{return await pageCall(fn);}
  catch(e){
   if(e instanceof AppError&&e.constructor===AppError)throw new AppError(e.code,e.message,e.status,{...(e.details??{}),control,subStage,latencyMs:this.latencyMs,...(e.details?.errorName==='TimeoutError'?{timeoutMs:subStage==='resolve'?this.resolveMs():this.readMs()}:{})});
   throw e;
  }
 }
 /** One bounded read on the held node (one round trip, no selector). */
 private read<R,A=undefined>(h:ElementHandle,control:string,subStage:string,fn:(el:Element,arg:A)=>R,arg?:A):Promise<R>{
  return this.step(control,subStage,()=>this.timed(()=>bounded(h.evaluate(fn as any,arg) as Promise<R>,this.readMs())));
 }
 /**
  * Resolve a Locator to its one node: exactly one match (count), then that node (bounded). An element node passed in
  * is used as it is (the caller verified it). The caller disposes a node it got from here.
  */
 async hold(target:Control,control='control'):Promise<ElementHandle>{
  if(!isLocator(target))return target;
  const n=await this.step(control,'count',()=>this.timed(()=>target.count()));
  // R67: the number of matches is part of the evidence (0 = not there at that moment, >1 = really ambiguous).
  if(n!==1)throw this.err('ambiguous_control','目标控件不唯一',control,'count',{matches:n});
  const h=await this.step(control,'resolve',()=>this.timed(()=>target.elementHandle({timeout:this.resolveMs()})));
  if(!h)throw this.err('control_detached','目标控件已从页面移除，未操作',control,'resolve');
  this.origins.set(h,target);
  return h;
 }
 /**
  * R66 review: one bounded read over several held nodes at once (page.evaluate with the nodes as arguments). The
  * function must return booleans only — never a value from the page.
  */
 async readNodes<R,A>(control:string,subStage:string,fn:(arg:A)=>R,arg:A):Promise<R>{
  return this.step(control,subStage,()=>this.timed(()=>bounded(this.page.evaluate(fn as any,arg) as Promise<R>,this.readMs())));
 }
 /** Run `fn` on the control's node; a node resolved here is disposed afterwards. */
 private async held<T>(target:Control,control:string,fn:(h:ElementHandle)=>Promise<T>):Promise<T>{
  const h=await this.hold(target,control);
  try{return await fn(h);}finally{if(h!==target)await h.dispose().catch(()=>{});}
 }
 /**
  * Curve resolution adapts to latency (2026-10-18: moveTo took ~15 s and a click ~30 s on the remote page, i.e.
  * ~0.7 s per CDP call). Aim for ~1.2 s of moving: many points on a fast link, 3 points on a slow one. The path stays
  * a curve and the final hit-test before pressing is unchanged.
  */
 moveSteps(){return this.rttMs>0?Math.max(3,Math.min(28,Math.round(1200/this.rttMs))):randInt(12,28,this.rng);}
 pause(min=400,max=1400){return this.page.waitForTimeout(humanBetween(min,max,this.rng));}
 async moveTo(x:number,y:number){
  const steps=this.moveSteps(),cx=(this.x+x)/2+randInt(-60,60,this.rng),cy=(this.y+y)/2+randInt(-40,40,this.rng);
  for(let i=1;i<=steps;i++){
   const t=i/steps,u=1-t;
   await this.timed(()=>this.page.mouse.move(u*u*this.x+2*u*t*cx+t*t*x,u*u*this.y+2*u*t*cy+t*t*y));
   // Small human pauses only on a fast link; a slow link already spaces the points out.
   if(i%6===0&&this.rttMs<100)await this.page.waitForTimeout(randInt(5,25,this.rng));
  }
  this.x=x;this.y=y;
 }
 /**
  * Click a unique, visible, unobstructed element at a random interior point.
  * No Playwright actionability waits (scrollIntoViewIfNeeded / stable checks): on the BitBrowser remote page the
  * first username click timed out inside scrollIntoViewIfNeeded (2026-10-18) although the field was in view;
  * a background window can stall requestAnimationFrame-based stability checks. Instead the geometry is read
  * directly in the page and a plain element.scrollIntoView() is used only when the element is outside the viewport.
  * The safety checks stay: exactly one element, connected, visible, inside the viewport, and the element (or its
  * own <label>) is the topmost element at the click point. Nothing is ever force-clicked. R66: all of it on the
  * same resolved node.
  */
 async click(target:Control,opts:{beforePress?:()=>Promise<void>;control?:string}={}){
  const control=opts.control??'control';
  await this.held(target,control,async h=>{const point=await this.prepareOn(h,control);await this.pressOn(h,control,point,opts);});
 }
 /** Everything up to (not including) the press: uniqueness, geometry, viewport, hit-test, curved move. */
 async prepareClick(target:Control,control='control'):Promise<{x:number;y:number}>{
  return this.held(target,control,h=>this.prepareOn(h,control));
 }
 private async prepareOn(h:ElementHandle,control:string):Promise<{x:number;y:number}>{
  let geo=await this.read(h,control,'geometry',GEOMETRY);
  if(!geo.connected)throw this.err('control_detached','目标控件已从页面移除',control,'geometry');
  if(!geo.visible)throw this.err('control_hidden','目标控件不可见',control,'geometry');
  if(!geo.inViewport){
   await this.read(h,control,'scroll',SCROLL_INTO_VIEW);
   await this.page.waitForTimeout(randInt(250,500,this.rng));
   geo=await this.read(h,control,'geometry_after_scroll',GEOMETRY);
   if(!geo.connected)throw this.err('control_detached','目标控件已从页面移除',control,'geometry_after_scroll');
   if(!geo.visible||!geo.inViewport)throw this.err('control_offscreen','目标控件滚动后仍不在可视区域内',control,'geometry_after_scroll');
  }
  const x=geo.x+geo.width*(0.3+this.rng()*0.4),y=geo.y+geo.height*(0.3+this.rng()*0.4);
  const hit=await this.read(h,control,'hit_test',HIT_TEST,[x,y] as [number,number]);
  if(!hit)throw this.err('page_obstructed','目标控件被其他元素遮挡，未点击',control,'hit_test');
  await this.moveTo(x,y);
  return {x,y};
 }
 /**
  * Press at a prepared point: hit-test the same point again (layout may have changed while moving), let the caller
  * veto (beforePress), then mouse down/up. On a slow link this is three round trips.
  */
 async pressPrepared(target:Control,point:{x:number;y:number},opts:{beforePress?:()=>Promise<void>;control?:string}={}){
  const control=opts.control??'control';
  await this.held(target,control,h=>this.pressOn(h,control,point,opts));
 }
 private async pressOn(h:ElementHandle,control:string,point:{x:number;y:number},opts:{beforePress?:()=>Promise<void>}={}){
  if(this.rttMs<300)await this.page.waitForTimeout(randInt(60,220,this.rng));
  // R66 review: a Locator-origin control must still be the only match (a duplicate may have appeared while the pointer
  // moved). Bounded; the held node is kept — never replaced by what the Locator matches now.
  const origin=this.origins.get(h);
  if(origin){
   const n=await this.step(control,'press_count',()=>this.timed(()=>bounded(origin.count(),this.readMs())));
   if(n!==1)throw this.err('ambiguous_control',n>1?'移动鼠标期间出现了多个匹配的控件，未点击':'按下前原控件已不再匹配，未点击',control,'press_count',{matches:n});
  }
  const still=await this.read(h,control,'press_check',HIT_TEST,[point.x,point.y] as [number,number]);
  if(!still)throw this.err('page_changed_before_click','移动鼠标期间页面布局变化，目标已不在该位置，未点击',control,'press_check');
  // Last chance for the caller to veto (e.g. a TOTP that would expire): nothing has been pressed yet.
  await opts.beforePress?.();
  await this.page.mouse.down();await this.page.waitForTimeout(randInt(40,120,this.rng));await this.page.mouse.up();
 }
 /** Click the control, require it to be the focused empty element, then type into that SAME node. */
 async type(target:Control,text:string,control='control'){
  await this.held(target,control,async h=>{await this.focusEmptyOn(h,control);await this.typeOn(h,text,control);});
 }
 /** Click the control and require it to be the focused, still empty element (nothing is typed here). */
 async focusEmpty(target:Control,control='control'){
  await this.held(target,control,h=>this.focusEmptyOn(h,control));
 }
 private async focusEmptyOn(h:ElementHandle,control:string){
  const point=await this.prepareOn(h,control);await this.pressOn(h,control,point);await this.pause(200,600);
  const first=await this.read(h,control,'focus_check',FOCUS_STATE);
  if(!first.focused)throw this.err('control_not_focused','点击后目标控件没有获得焦点，未输入',control,'focus_check');
  if(!first.empty)throw this.err('control_not_empty','目标控件在输入前已有内容，未输入',control,'focus_check');
 }
 /** Is the control's value empty? (Boolean only; the value never leaves the page.) */
 async isEmpty(target:Control,control='control'):Promise<boolean>{
  return this.held(target,control,async h=>(await this.read(h,control,'empty_check',FOCUS_STATE)).empty);
 }
 /**
  * Type into the already focused control. Keyboard input goes to document.activeElement, so the control must still be
  * focused before EVERY key (including the first: time may have passed since focusEmpty); otherwise stop.
  * The element is resolved ONCE into a handle (2026-10-18: a username took ~120 s on the remote page; each
  * Locator.evaluate re-resolves the selector, several CDP round trips per key). Before every key the SAME element must
  * still be connected and focused: if the page replaced it (re-render) or focus moved, stop at once — never re-resolve
  * the selector and continue in a new element.
  */
 async typeFocused(target:Control,text:string,control='control'){
  await this.held(target,control,h=>this.typeOn(h,text,control));
 }
 private async typeOn(h:ElementHandle,text:string,control:string){
  for(const ch of text){
   const s=await this.read(h,control,'key_check',HANDLE_STATE);
   if(!s.connected)throw this.err('control_replaced','输入过程中目标控件被替换或移除，已停止输入',control,'key_check');
   if(!s.focused)throw this.err('control_focus_lost','输入过程中目标控件失去焦点，已停止输入',control,'key_check');
   await this.page.keyboard.type(ch,{delay:0});
   await this.page.waitForTimeout(randInt(60,180,this.rng));
   if(this.rng()<0.06)await this.page.waitForTimeout(randInt(300,900,this.rng));
  }
 }
 /**
  * One-shot text insertion for short machine values (OTP only): the control must be focused and empty right before,
  * then a single Input.insertText. Returns the in-page equality check (boolean only).
  */
 async insertTextFocused(target:Control,text:string,control='control'):Promise<boolean>{
  return this.held(target,control,async h=>{
   const state=await this.read(h,control,'focus_check',FOCUS_STATE);
   if(!state.focused)throw this.err('control_focus_lost','输入前目标控件已失去焦点，未输入',control,'focus_check');
   if(!state.empty)throw this.err('control_not_empty','目标控件在输入前已有内容，未输入',control,'focus_check');
   await this.timed(()=>this.page.keyboard.insertText(text));
   return this.read(h,control,'value_check',VALUE_EQUALS,text);
  });
 }
 /** In-page comparison of the control's value with what we typed. Only a boolean comes back; never log either value. */
 async valueEquals(target:Control,expected:string,control='control'):Promise<boolean>{
  return this.held(target,control,h=>this.read(h,control,'value_check',VALUE_EQUALS,expected));
 }
 /**
  * Remove exactly the text this run typed and never submitted: the control must still be focused and hold exactly
  * `typed`; caret to the end, one Backspace per typed character (no select-all, whose shortcut differs by OS),
  * then the control must be empty.
  */
 async clearOwnInput(target:Control,typed:string,control='control'){
  await this.held(target,control,async h=>{
   const state=await this.read(h,control,'focus_check',FOCUS_STATE);
   if(!state.focused)throw this.err('control_focus_lost','清理前目标控件已失去焦点，未清理',control,'focus_check');
   if(!await this.read(h,control,'value_check',VALUE_EQUALS,typed))throw this.err('control_value_changed','控件内容已不是本次自动输入的内容，未清理',control,'value_check');
   await this.page.keyboard.press('End');
   for(let i=0;i<typed.length;i++){
    if(!(await this.read(h,control,'clear_check',FOCUS_STATE)).focused)throw this.err('control_focus_lost','清理过程中目标控件失去焦点，已停止',control,'clear_check');
    await this.page.keyboard.press('Backspace');await this.page.waitForTimeout(randInt(40,110,this.rng));
   }
   if(!(await this.read(h,control,'clear_check',FOCUS_STATE)).empty)throw this.err('control_clear_failed','清理后控件仍有内容',control,'clear_check');
  });
 }
 /** Scroll roughly `distance` px in 3–7 uneven wheel ticks, then a short reading pause. */
 async scroll(distance=randInt(500,900)){
  const ticks=randInt(3,7,this.rng);let left=distance;
  for(let i=0;i<ticks&&left>0;i++){const d=i===ticks-1?left:Math.min(left,randInt(80,220,this.rng));await this.page.mouse.wheel(0,d);left-=d;await this.page.waitForTimeout(randInt(50,160,this.rng));}
  await this.pause(800,2200);
 }
 /** Watch the current item for `seconds`, with small idle movements. */
 async watch(seconds:number,stillAlive:()=>Promise<void>){
  const end=Date.now()+seconds*1000;
  while(Date.now()<end){
   await this.page.waitForTimeout(Math.min(end-Date.now(),randInt(2500,6000,this.rng)));
   await stillAlive();
   if(this.rng()<0.3)await this.moveTo(this.x+randInt(-40,40,this.rng),this.y+randInt(-30,30,this.rng));
  }
 }
}

/** R66: a node read bounded in time (ElementHandle.evaluate has no timeout); on expiry a TimeoutError (→ control_detached). */
function bounded<T>(p:Promise<T>,ms:number):Promise<T>{
 let t:NodeJS.Timeout|undefined;
 p.catch(()=>{});// the late result of an expired read is ignored
 return Promise.race([p,new Promise<never>((_,j)=>{t=setTimeout(()=>{const e=new Error(`Timeout ${ms}ms exceeded (control read)`);e.name='TimeoutError';j(e);},ms);})]).finally(()=>clearTimeout(t));
}

export type ControlGeometry={connected:boolean;visible:boolean;inViewport:boolean;x:number;y:number;width:number;height:number};

/** In-page geometry, CSS px relative to the viewport (same space as page.mouse). Exported for real-DOM tests. */
export const GEOMETRY=(el:Element)=>{
 const r=el.getBoundingClientRect(),cs=getComputedStyle(el),vw=window.innerWidth,vh=window.innerHeight;
 const visible=r.width>=2&&r.height>=2&&cs.display!=='none'&&cs.visibility!=='hidden'&&Number(cs.opacity)>0;
 // The click region (30–70 % of each side) must be inside the viewport.
 const inViewport=r.left+r.width*0.3>=0&&r.top+r.height*0.3>=0&&r.left+r.width*0.7<=vw&&r.top+r.height*0.7<=vh;
 return {connected:el.isConnected,visible,inViewport,x:r.left,y:r.top,width:r.width,height:r.height};
};
export const SCROLL_INTO_VIEW=(el:Element)=>el.scrollIntoView({block:'center',inline:'nearest'});

/** Is the control the focused element, and is its value still empty? (Values themselves never leave the page.) */
/** R66 review: a held node must still be in the document — a detached old field can keep its old value. */
export const VALUE_EQUALS=(el:Element,expected:string)=>el.isConnected&&'value' in el&&(el as HTMLInputElement).value===expected;
export const FOCUS_STATE=(el:Element)=>({focused:document.activeElement===el,empty:!('value' in el)||(el as HTMLInputElement).value===''});
/** Per-key check on a held handle: still in the document, and still the focused element. */
export const HANDLE_STATE=(el:Element)=>({connected:el.isConnected,focused:el.isConnected&&document.activeElement===el});

/** Topmost element at the point must be the control, inside it, or a <label> bound to it (placeholder labels). */
export const HIT_TEST=(el:Element,[px,py]:[number,number])=>{
 const top=document.elementFromPoint(px,py);if(!top)return false;
 if(top===el||el.contains(top))return true;
 const label=top.closest('label');
 return !!label&&((label as HTMLLabelElement).control===el||label.contains(el));
};

/**
 * Playwright failures while reading/acting on a control become stable codes (the raw message is kept short and
 * never contains typed values): navigation tore the page down → page_changed; element vanished/timeout → control_detached.
 */
/**
 * R47: Human.click failures that happen BEFORE the mouse is pressed (prepareClick / the pre-press hit-test): the control
 * was ambiguous, gone, hidden, off-screen, covered, or the layout/page changed while the pointer moved. No click was
 * performed. Restrictions and closed targets are never in this set (they keep propagating).
 */
export const PRE_CLICK_ABORTS=['ambiguous_control','control_detached','control_hidden','control_offscreen','page_obstructed','page_changed_before_click','page_changed'];
export function isPreClickAbort(e:unknown):e is AppError{
 return e instanceof AppError&&e.constructor===AppError&&PRE_CLICK_ABORTS.includes(e.code);
}

export async function pageCall<T>(fn:()=>Promise<T>):Promise<T>{
 try{return await fn();}
 catch(e){
  if(e instanceof AppError)throw e;
  // R45: a closed page / CDP connection / SSH transport ("Target page, context or browser has been closed") is NOT a
  // page change: it stays itself so SessionRunner can classify it (transport_closed / browser_target_closed).
  if(isTargetClosed(e))throw e;
  const m=e instanceof Error?e.message:String(e);
  if(/Execution context was destroyed|navigat|Target frame.*closed|frame was detached/i.test(m))throw new AppError('page_changed','页面在操作控件时发生变化，未点击',409,{errorName:e instanceof Error?e.name:'Error'});
  // R66: a strict Locator that matched more than one element while resolving (a duplicate appeared after the count).
  if(/strict mode violation/i.test(m))throw new AppError('ambiguous_control','目标控件不唯一',409,{errorName:e instanceof Error?e.name:'Error'});
  if(/Timeout|not attached|detached|Element is not/i.test(m))throw new AppError('control_detached','目标控件在操作时不可用（超时或已移除），未点击',409,{errorName:e instanceof Error?e.name:'Error'});
  throw e;
 }
}
