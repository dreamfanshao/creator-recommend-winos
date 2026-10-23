import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';

// Runtime skills: reviewed, versioned domain guidance per AI stage (docs §11). Code keeps the safety
// invariants; SKILL.md refines domain knowledge and examples.json adds text-only few-shot examples.
export type Skill={name:string;version:string;stages:string[];body:string;examples:{input:unknown;output:unknown;note?:string}[]};

const exampleSchema=z.array(z.object({input:z.unknown(),output:z.unknown(),note:z.string().max(300).optional()}).strict()).max(6);

export function parseSkill(name:string,markdown:string,examples:unknown=[]):Skill{
 const m=/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(markdown);
 if(!m)throw new Error(`skill ${name}: missing frontmatter`);
 const meta:Record<string,string>={};
 for(const line of m[1].split('\n')){const kv=/^([a-zA-Z_]+):\s*(.*)$/.exec(line.trim());if(kv)meta[kv[1]]=kv[2].trim();}
 const stages=(meta.stages??'').replace(/^\[|\]$/g,'').split(',').map(s=>s.trim()).filter(Boolean);
 if(meta.name!==name||!/^\d+$/.test(meta.version??'')||!stages.length)throw new Error(`skill ${name}: frontmatter needs name, numeric version and stages`);
 const body=m[2].trim();
 if(body.length>8000)throw new Error(`skill ${name}: body over 8000 characters`);
 return {name,version:`${name}@${meta.version}`,stages,body,examples:exampleSchema.parse(examples)};
}

export class SkillRegistry{
 private byStage=new Map<string,Skill>();
 readonly skills:Skill[]=[];
 constructor(dir?:string){
  if(!dir||!existsSync(dir))return;
  for(const name of readdirSync(dir).sort()){
   const file=join(dir,name,'SKILL.md');if(!existsSync(file))continue;
   const exFile=join(dir,name,'examples.json');
   const skill=parseSkill(name,readFileSync(file,'utf8'),existsSync(exFile)?JSON.parse(readFileSync(exFile,'utf8')):[]);
   this.add(skill);
  }
 }
 add(skill:Skill){
  for(const stage of skill.stages){if(this.byStage.has(stage))throw new Error(`stage ${stage} claimed by two skills`);this.byStage.set(stage,skill);}
  this.skills.push(skill);
 }
 /** Text appended to the stage's code-owned instruction (see QwenJson guidance). */
 guidance=(stage:string):{text:string;version:string}|null=>{
  const s=this.byStage.get(stage);if(!s)return null;
  const examples=s.examples.length?'\n\nExamples (illustrative; the real input always wins):\n'+s.examples.map((e,i)=>`#${i+1} input: ${JSON.stringify(e.input)}\n#${i+1} output: ${JSON.stringify(e.output)}${e.note?`\n#${i+1} why: ${e.note}`:''}`).join('\n'):'';
  return {text:s.body+examples,version:s.version};
 };
 list(){return this.skills.map(s=>({name:s.name,version:s.version,stages:s.stages,examples:s.examples.length,chars:s.body.length}));}
}
