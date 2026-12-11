import {agent} from '../bridge/shared.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const requested=process.argv[2];
assert.ok(requested,'Pass the connection ID of an editable scratch Design file.');
const connected=(await agent('/files',{verify:true})).files;
const file=connected.find(f=>f.id===requested && f.editor==='figma' && f.verified);
assert.ok(file,'Scratch Design file unavailable');
const bytes=message=>Buffer.byteLength(JSON.stringify(message));
async function call(commands) {
  const result=await agent('/run',{file:file.id,commands});
  assert.ok(result.ok,result.error);
  return result;
}
const marker='pitch.dog 500-layer test '+randomUUID().slice(0,8);
const [{id:root}]=(await call([{op:'create',type:'FRAME',props:{name:marker,width:64,height:64}}])).results;
const report={};
try {
  const labels=[];
  for(let i=0;i<5;i++) {
    const batch=Array.from({length:100},()=>({op:'create',parent:root,type:'RECTANGLE',props:{name:'Marker',width:4,height:4}}));
    labels.push(...(await call(batch)).results.map(value=>value.id));
  }
  const update=async(value)=>{
    let input=0,output=0;
    const start=performance.now();
    for(let i=0;i<500;i+=100){
      const commands=labels.slice(i,i+100).map(id=>({op:'update',id,props:{opacity:value}}));
      input+=bytes(commands);output+=bytes(await call(commands));
    }
    return {ms:performance.now()-start,input,output};
  };
  const readAll=async(expected)=>{
    const {nodes,total}=(await call([{op:'children',id:root,limit:1000,fields:['opacity']}])).results[0];
    assert.equal(total,500);assert.ok(nodes.every(n=>n.opacity===expected));
  };
  const query={op:'query',root,where:{name:'Marker',type:'RECTANGLE'},limit:0};
  assert.equal((await call([query])).results[0].total,500);
  const bulk=async()=>{
    const plan=[{op:'plan',root,where:{name:'Marker',type:'RECTANGLE'},change:{opacity:0.5}}];
    const start=performance.now();
    const preview=await call(plan);
    const [{id,changed}]=preview.results;assert.equal(changed,500);
    const apply=[{op:'apply',id,expectCount:500}];
    const applied=await call(apply);assert.equal(applied.results[0].changed,500);
    return {ms:performance.now()-start,input:bytes(plan)+bytes(apply),output:bytes(preview)+bytes(applied),id};
  };
  const plain=[],guarded=[];
  for(let round=0;round<6;round++){
    for(const mode of (round%2===0?['explicit','bulk']:['bulk','explicit'])){
      if(mode==='explicit') {
        const m=await update(0.5);if(round)plain.push(m);
        await readAll(0.5);await update(1);
      } else {
        const m=await bulk();if(round)guarded.push(m);await readAll(0.5);
        const p=await call([{op:'revert',id:m.id}]);assert.equal(p.results[0].changed,500);
      }
      await readAll(1);
    }
  }
  const median=arr=>arr.toSorted((a,b)=>a-b)[Math.floor(arr.length/2)];
  const stats=items=>({ms:+median(items.map(v=>v.ms)).toFixed(1),input:median(items.map(v=>v.input)),output:median(items.map(v=>v.output))});
  report.explicit=stats(plain);report.bulk=stats(guarded);report.layers=labels.length;
  const planned=(await call([{op:'plan',root,where:{name:'Marker'},change:{opacity:0.25}}])).results[0];
  await call([{op:'update',id:labels[499],props:{opacity:0.75}}]);
  const refused=await agent('/run',{file:file.id,commands:[{op:'apply',id:planned.id}]});
  assert.equal(refused.ok,false);
  const seen=(await call([{op:'children',id:root,fields:['opacity'],limit:1000}])).results[0].nodes;
  assert.equal(seen.filter(n=>n.opacity===1).length,499);assert.equal(seen[499].opacity,0.75);
  report.conflict='499 untouched; concurrent value preserved';
  const p=(await call([{op:'plan',root,where:{type:'RECTANGLE'},change:{fillColor:'#38452c'}}])).results[0];
  assert.equal((await call([{op:'apply',id:p.id}])).results[0].changed,500);
  assert.equal((await call([{op:'revert',id:p.id}])).results[0].changed,500);
  const text=(await call([{op:'create',type:'TEXT',parent:root,props:{name:'Test heading',characters:'Day One / Day Two'}}])).results[0];
  const copy=(await call([{op:'plan',root,where:{type:'TEXT',name:'Test heading'},change:{replaceText:{from:'Day',to:'Week'}}}])).results[0];
  await call([{op:'apply',id:copy.id}]);
  assert.equal((await call([{op:'read',id:text.id,fields:['characters']}])).results[0].characters,'Week One / Week Two');
  await call([{op:'revert',id:copy.id}]);
  assert.equal((await call([{op:'read',id:text.id,fields:['characters']}])).results[0].characters,'Day One / Day Two');
  const renamed=labels.slice(0,10).map(id=>({op:'update',id,props:{name:'Highlight'}}));
  await call(renamed);
  const enumeration=await call([{op:'children',id:root,limit:1000}]);
  const filtered=await call([{op:'query',root,where:{type:'RECTANGLE',name:'Highlight'},limit:0}]);
  assert.equal(enumeration.results[0].nodes.filter(n=>n.name==='Highlight').length,10);
  assert.equal(filtered.results[0].total,10);
  report.discovery={enumeratedReplyBytes:bytes(enumeration),countReplyBytes:bytes(filtered),matches:10,descendants:filtered.results[0].visited};
  report.nativeExtraChecks=['fillColor apply and revert on 500 shapes','literal text replacement and revert'];
} finally {
  await call([{op:'delete',id:root,expect:{name:marker}}]);
  const read=await agent('/run',{file:file.id,commands:[{op:'read',id:root}]});
  assert.equal(read.ok,false);
  report.cleanup=true;
  console.log(JSON.stringify(report,null,2));
}
