import type {BrowserContext,Page} from 'playwright';

const MAX_SIDE=640;

/**
 * Download a CDN cover inside the profile's browser (so the bytes travel through the residential proxy, never
 * the control plane), downscale to ≤640 px and return a JPEG data URL. Falls back to opening the image in a
 * temporary tab and screenshotting it. Nothing is written to disk.
 */
export async function coverDataUrl(context:BrowserContext,workPage:Page,url:string):Promise<string|null>{
 let parsed:URL;try{parsed=new URL(url);}catch{return null;}
 if(parsed.protocol!=='https:'||!/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(parsed.hostname))return null;
 const inPage=await workPage.evaluate(async([src,max])=>{
  try{
   const c=new AbortController();const t=setTimeout(()=>c.abort(),15000);
   const r=await fetch(src,{mode:'cors',credentials:'omit',signal:c.signal});clearTimeout(t);
   if(!r.ok)return null;const blob=await r.blob();if(blob.size>8*1024*1024)return null;
   const bmp=await createImageBitmap(blob);const scale=Math.min(1,max/Math.max(bmp.width,bmp.height));
   const canvas=new OffscreenCanvas(Math.max(1,Math.round(bmp.width*scale)),Math.max(1,Math.round(bmp.height*scale)));
   canvas.getContext('2d')!.drawImage(bmp,0,0,canvas.width,canvas.height);
   const out=await canvas.convertToBlob({type:'image/jpeg',quality:0.85});
   const buf=new Uint8Array(await out.arrayBuffer());let bin='';for(let i=0;i<buf.length;i+=0x8000)bin+=String.fromCharCode(...buf.subarray(i,i+0x8000));
   return 'data:image/jpeg;base64,'+btoa(bin);
  }catch{return null;}
 },[parsed.toString(),MAX_SIDE] as const).catch(()=>null);
 if(inPage)return inPage;
 const tab=await context.newPage();
 try{
  const response=await tab.goto(parsed.toString(),{waitUntil:'load',timeout:20000});
  if(!response||!response.ok()||!/^image\//.test(response.headers()['content-type']??''))return null;
  const box=await tab.locator('img').first().boundingBox();if(!box)return null;
  const scale=Math.min(1,MAX_SIDE/Math.max(box.width,box.height));
  await tab.setViewportSize({width:Math.max(64,Math.round(box.width*scale)+16),height:Math.max(64,Math.round(box.height*scale)+16)});
  await tab.evaluate(s=>{const img=document.querySelector('img');if(img){img.style.width=`${img.naturalWidth*s}px`;img.style.height='auto';}},scale);
  const shot=await tab.locator('img').first().screenshot({type:'jpeg',quality:85,timeout:10000});
  return 'data:image/jpeg;base64,'+shot.toString('base64');
 }catch{return null;}
 finally{await tab.close().catch(()=>{});}
}
