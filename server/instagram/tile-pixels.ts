import {crc32,deflateSync,inflateSync} from 'node:zlib';

/**
 * R68: cut tiles out of ONE viewport screenshot on our side (no extra dependency: PNG via node:zlib). The screenshot is
 * PNG (lossless, so a cut is exactly the page's own pixels); each tile is cut at its own viewport box and scaled down
 * (area average) to at most `maxSide` px — the sheet shows tiles at 250 CSS px.
 */
export type Raster={width:number;height:number;rgb:Uint8Array};

const SIGNATURE=Buffer.from([137,80,78,71,13,10,26,10]);
const MAX_PIXELS=40_000_000;

/** Decode an 8-bit, non-interlaced RGB / RGBA PNG (what Chrome's screenshot produces) to RGB; anything else → null. */
export function decodePng(buf:Buffer):Raster|null{
 if(buf.length<SIGNATURE.length+25||!buf.subarray(0,8).equals(SIGNATURE))return null;
 let pos=8,width=0,height=0,channels=0;const idat:Buffer[]=[];
 while(pos+12<=buf.length){
  const len=buf.readUInt32BE(pos),type=buf.toString('latin1',pos+4,pos+8);
  if(pos+12+len>buf.length)return null;
  const data=buf.subarray(pos+8,pos+8+len);
  if(type==='IHDR'){
   width=data.readUInt32BE(0);height=data.readUInt32BE(4);
   const depth=data[8],color=data[9],interlace=data[12];
   if(depth!==8||interlace!==0||(color!==2&&color!==6))return null;
   channels=color===6?4:3;
  }else if(type==='IDAT')idat.push(data);
  else if(type==='IEND')break;
  pos+=12+len;
 }
 if(!width||!height||!channels||width*height>MAX_PIXELS||!idat.length)return null;
 let raw:Buffer;try{raw=inflateSync(Buffer.concat(idat));}catch{return null;}
 const stride=width*channels;
 if(raw.length<(stride+1)*height)return null;
 const rgb=new Uint8Array(width*height*3);
 let prev=new Uint8Array(stride),cur=new Uint8Array(stride);
 for(let y=0;y<height;y++){
  const f=raw[y*(stride+1)],row=raw.subarray(y*(stride+1)+1,(y+1)*(stride+1));
  for(let i=0;i<stride;i++){
   const a=i>=channels?cur[i-channels]:0,b=prev[i],c=i>=channels?prev[i-channels]:0;
   let v=row[i];
   if(f===1)v+=a;else if(f===2)v+=b;else if(f===3)v+=(a+b)>>1;
   else if(f===4){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);v+=pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
   else if(f!==0)return null;
   cur[i]=v&255;
  }
  for(let x=0;x<width;x++){const s=x*channels,d=(y*width+x)*3;rgb[d]=cur[s];rgb[d+1]=cur[s+1];rgb[d+2]=cur[s+2];}
  [prev,cur]=[cur,prev];
 }
 return {width,height,rgb};
}

function chunk(type:string,data:Buffer){
 const head=Buffer.alloc(8);head.writeUInt32BE(data.length,0);head.write(type,4,'latin1');
 const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4),data]))>>>0,0);
 return Buffer.concat([head,data,crc]);
}
/** Encode RGB pixels as an 8-bit RGB PNG. */
export function encodePng(r:Raster):Buffer{
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(r.width,0);ihdr.writeUInt32BE(r.height,4);ihdr[8]=8;ihdr[9]=2;
 const stride=r.width*3,raw=Buffer.alloc((stride+1)*r.height);
 for(let y=0;y<r.height;y++)Buffer.from(r.rgb.buffer,r.rgb.byteOffset+y*stride,stride).copy(raw,y*(stride+1)+1);
 return Buffer.concat([SIGNATURE,chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}

/**
 * The pixels strictly inside `box` (image pixels; partial edge pixels are left out), scaled down by area average so the
 * longer side is at most `maxSide`. Null when the box is not fully inside the image or smaller than 2×2.
 */
export function cropScaled(img:Raster,box:{x:number;y:number;w:number;h:number},maxSide:number):Raster|null{
 const x0=Math.ceil(box.x),y0=Math.ceil(box.y),x1=Math.floor(box.x+box.w),y1=Math.floor(box.y+box.h);
 if(x0<0||y0<0||x1>img.width||y1>img.height||x1-x0<2||y1-y0<2)return null;
 const w=x1-x0,h=y1-y0,k=Math.min(1,maxSide/Math.max(w,h));
 const ow=Math.max(1,Math.round(w*k)),oh=Math.max(1,Math.round(h*k)),out=new Uint8Array(ow*oh*3);
 for(let oy=0;oy<oh;oy++){
  const sy0=y0+Math.floor(oy*h/oh),sy1=Math.max(sy0+1,y0+Math.floor((oy+1)*h/oh));
  for(let ox=0;ox<ow;ox++){
   const sx0=x0+Math.floor(ox*w/ow),sx1=Math.max(sx0+1,x0+Math.floor((ox+1)*w/ow));
   let r=0,g=0,b=0,n=0;
   for(let y=sy0;y<sy1;y++)for(let x=sx0;x<sx1;x++){const i=(y*img.width+x)*3;r+=img.rgb[i];g+=img.rgb[i+1];b+=img.rgb[i+2];n++;}
   const o=(oy*ow+ox)*3;out[o]=Math.round(r/n);out[o+1]=Math.round(g/n);out[o+2]=Math.round(b/n);
  }
 }
 return {width:ow,height:oh,rgb:out};
}
