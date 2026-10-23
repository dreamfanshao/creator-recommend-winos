// R80 (real 2026-10-22, run b7ffba13): two seed analyses were discarded only because "region" / "visual" came back longer
// than allowed (invalid_schema too_big), leaving 2/5 seeds — the training stopped. Now the answer is parsed tolerantly
// (over-long free text trimmed, lists cut); the model is still told the strict schema; missing fields still fail.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {QwenJson} from '../server/ai/qwen-json';
import {ExploreTrainingIntelligence} from '../server/ai/explore-training-intelligence';

function client(answer:unknown){
 const sent:any[]=[];
 const transport=(async(_url:string,init:any)=>{sent.push(JSON.parse(init.body));
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}),{status:200,headers:{'content-type':'application/json'}});}) as any;
 const q=new QwenJson({apiKey:'k',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-vl-max',enabled:true},async()=>{},transport);
 return {intel:new ExploreTrainingIntelligence(q),sent};
}
const base={topic:'parenting tips',visual:'warm tones, talking head',format:'Reels, tutorials',language:'English',region:'US',regionEvidence:'US spelling',
 frequentWords:['toddler'],hashtags:['parenting'],postsVisible:9,evidence:'header and captions',restrictionVisible:false};
const input={username:'drbeckyatgoodinside',headerText:'Dr. Becky',captions:[],gridImage:null};

test('an over-long region / visual is trimmed to its limit instead of discarding the whole seed analysis',async()=>{
 const long={...base,region:'United States, most likely the New York metropolitan area based on several location tags and US spelling in every caption',visual:'x'.repeat(400),frequentWords:Array.from({length:20},(_,i)=>`word${i}`),hashtags:['ok','y'.repeat(80)]};
 const {intel,sent}=client(long);
 const a=await intel.analyzeSeed(input);
 assert.equal(a.region.length,80);assert.ok(long.region.startsWith(a.region));
 assert.equal(a.visual.length,240);assert.equal(a.frequentWords.length,12);assert.deepEqual(a.hashtags,['ok']);
 assert.equal(a.topic,'parenting tips');
 // the model is still told the strict limits
 const system=sent[0].messages[0].content as string;
 assert.match(system,/"region":\{"type":"string","minLength":1,"maxLength":80\}/);
});

test('a missing or empty field still fails (nothing invented)',async()=>{
 const {region:_r,...noRegion}=base;
 await assert.rejects(client(noRegion).intel.analyzeSeed(input),(e:any)=>e.code==='invalid_schema');
 await assert.rejects(client({...base,topic:'  '}).intel.analyzeSeed(input),(e:any)=>e.code==='invalid_schema');
 const ok=await client(base).intel.analyzeSeed(input);assert.deepEqual(ok,base);
});
