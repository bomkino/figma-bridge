// Opt-in native benchmark. Supply an editable scratch Design connection ID.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {agent, atLeast} from '../bridge/shared.mjs';
const file=process.argv[2];
const target=(await agent('/files',{verify:true})).files.find(f=>f.id===file && f.editor==='figma' && f.verified);
assert.ok(target && atLeast(target.version,'4.0.0'),'Supply a verified v4 or later scratch Design connection ID');
async function run(...commands) {
  const r=await agent('/run',{file,commands,actor:'Audit benchmark'});
  assert.ok(r.ok,r.error);
  return r;
}
const marker='pitch.dog audit benchmark '+randomUUID().slice(0,8);
const root=(await run({op:'create',type:'FRAME',props:{name:marker,width:64,height:64}})).results[0].id;
try {
  for (let i=0;i<1000;i+=100) {
    await run(...Array.from({length:100},(_,j)=>({op:'create',parent:root,type:'RECTANGLE',props:{
      name:'Brand swatch '+(i+j),width:4,height:4,fills:[{type:'SOLID',color:{r:0.6,g:0.4,b:0.2}}]
    }})));
  }
  const where={type:'RECTANGLE'},q={op:'query',root,where,fields:['fills'],limit:500};
  const pages=[await run(q),await run({...q,offset:500})];
  const nodes=pages.flatMap(r=>r.results[0].nodes);
  const violations=nodes.filter(n=>n.fills.some(p=>p.type==='SOLID' && p.visible!==false && !p.boundVariables?.color)).length;
  const compact=await run({op:'audit',root,rules:[{kind:'solidFillToken',where}],limit:0});
  assert.equal(violations,1000);assert.equal(compact.results[0].total,violations);
  const bytes=v=>Buffer.byteLength(JSON.stringify(v));
  const queryBytes=pages.reduce((n,p)=>n+bytes(p),0),auditBytes=bytes(compact);
  console.log(JSON.stringify({violations,queryBytes,auditBytes,ratio:queryBytes/auditBytes},null,2));
} finally {await run({op:'delete',id:root,expect:{name:marker}});}
